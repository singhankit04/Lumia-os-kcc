"""Sandboxed project workspaces for the AI IDE.

``SandboxBackend`` is the seam: ``E2BBackend`` talks to an E2B cloud sandbox (production),
``LocalBackend`` runs in a host directory (development/tests only — NOT isolated).
``SandboxManager`` owns one live backend per IDE project, enforces ownership and per-user
limits, and mirrors every write into MongoDB so projects survive sandbox expiry.
"""
from __future__ import annotations

import asyncio
import logging
import os
import re
import time
from abc import ABC, abstractmethod
from dataclasses import dataclass, field
from datetime import datetime, timezone
from pathlib import Path
from collections import deque
from typing import Any, Awaitable, Callable, Deque, Dict, List, Optional

logger = logging.getLogger(__name__)

PROJECT_ROOT = "/home/user/project"  # where E2BBackend keeps the project
IGNORED = {"node_modules", ".git", "dist", "__pycache__", ".next", ".venv", "venv", ".cache"}
SNAPSHOT_MAX_BYTES = 1_000_000
OUTPUT_CAP = 5000  # tail of command output returned to the model (the end is where errors are)
COMMAND_ENV = {"CI": "1", "NO_COLOR": "1", "FORCE_COLOR": "0", "NPM_CONFIG_LOGLEVEL": "error", "NPM_CONFIG_PROGRESS": "false",
               "PIP_PROGRESS_BAR": "off"}  # quiet tools: install progress is pure token waste
KEEPALIVE_EVERY = 60.0  # seconds between sandbox timeout extensions (each one is a network round trip)
OnOutput = Callable[[str], Any]


class SandboxUnavailable(Exception):
    """Sandbox provider is not configured or cannot be reached."""


class SandboxPathError(ValueError):
    """Path escapes the project root."""


def snapshot_entries(snapshots: List[dict], path: str = "") -> List[dict]:
    """Directory listing for ``path`` derived from Mongo file snapshots (used while the sandbox is stopped)."""
    base = clean_path(path)
    prefix = base + "/" if base else ""
    dirs: Dict[str, dict] = {}
    files: List[dict] = []
    for snap in snapshots:
        p = snap["path"]
        if not p.startswith(prefix):
            continue
        rest = p[len(prefix):]
        head, sep, _ = rest.partition("/")
        if sep:
            dirs[head] = {"name": head, "path": prefix + head, "type": "dir", "size": 0}
        else:
            files.append({"name": head, "path": prefix + head, "type": "file",
                          "size": len(snap.get("content", "").encode("utf-8"))})
    return sorted(list(dirs.values()) + files, key=lambda x: (x["type"] == "file", x["name"].lower()))


def clean_path(path: str) -> str:
    """Normalize a project-relative path. Returns '' for the root. Rejects traversal."""
    p = (path or "").replace("\\", "/").strip()
    if "\x00" in p or re.match(r"^[A-Za-z]:", p):
        raise SandboxPathError(f"invalid path: {path!r}")
    if p == PROJECT_ROOT or p.startswith(PROJECT_ROOT + "/"):  # models like to pass the sandbox's absolute project path
        p = p[len(PROJECT_ROOT):]
    parts = [seg for seg in p.split("/") if seg not in ("", ".")]
    if ".." in parts:
        raise SandboxPathError(f"path escapes project root: {path!r}")
    return "/".join(parts)


@dataclass
class CommandResult:
    exit_code: int
    output: str
    error: str = ""

    def to_dict(self) -> dict:
        d = {"exit_code": self.exit_code, "output": self.output[-OUTPUT_CAP:]}
        if self.error:
            d["error"] = self.error
        return d


# ── Backend interface ────────────────────────────────────────────────────────

class Terminal(ABC):
    @abstractmethod
    async def send(self, data: bytes) -> None: ...

    @abstractmethod
    async def resize(self, rows: int, cols: int) -> None: ...

    @abstractmethod
    async def close(self) -> None: ...


class SandboxBackend(ABC):
    sandbox_id: str = ""
    posix: bool = True  # commands run in a POSIX shell with GNU tools (find, rg, ss ...)

    @abstractmethod
    async def read(self, path: str) -> str: ...

    @abstractmethod
    async def write(self, path: str, content: str) -> None: ...

    @abstractmethod
    async def list(self, path: str = "") -> List[dict]:
        """Entries of one directory: {name, path, type: 'file'|'dir', size}."""

    @abstractmethod
    async def mkdir(self, path: str) -> None: ...

    @abstractmethod
    async def remove(self, path: str) -> None: ...

    @abstractmethod
    async def rename(self, old: str, new: str) -> None: ...

    @abstractmethod
    async def run(self, command: str, cwd: str = "", timeout: float = 60, on_output: Optional[OnOutput] = None) -> CommandResult: ...

    @abstractmethod
    async def start_background(self, command: str, cwd: str = "", on_output: Optional[OnOutput] = None) -> None: ...

    @abstractmethod
    def host_url(self, port: int) -> str: ...

    @abstractmethod
    async def open_terminal(self, on_data: Callable[[bytes], Awaitable[None]], rows: int = 24, cols: int = 80) -> Terminal: ...

    @abstractmethod
    async def keepalive(self, seconds: int) -> None: ...

    @abstractmethod
    async def close(self) -> None: ...

    async def walk(self, path: str = "", include_ignored: bool = False) -> List[str]:
        """All file paths under ``path`` (breadth-first), skipping IGNORED dirs."""
        files: List[str] = []
        queue = [path]
        while queue:
            current = queue.pop(0)
            for e in await self.list(current):
                if e["type"] == "dir":
                    if include_ignored or e["name"] not in IGNORED:
                        queue.append(e["path"])
                else:
                    files.append(e["path"])
        return sorted(files)


# ── Local backend (dev/tests) ────────────────────────────────────────────────

class _LocalTerminal(Terminal):
    def __init__(self, proc: asyncio.subprocess.Process, reader: asyncio.Task) -> None:
        self.proc, self.reader = proc, reader

    async def send(self, data: bytes) -> None:
        if self.proc.stdin and not self.proc.stdin.is_closing():
            self.proc.stdin.write(data)
            await self.proc.stdin.drain()

    async def resize(self, rows: int, cols: int) -> None:  # no PTY locally
        return None

    async def close(self) -> None:
        if self.proc.returncode is None:
            self.proc.kill()
        self.reader.cancel()


class LocalBackend(SandboxBackend):
    """Runs in a host directory. Commands are NOT isolated — enable only with SANDBOX_PROVIDER=local."""

    def __init__(self, root: Path) -> None:
        self.root = root.resolve()
        self.root.mkdir(parents=True, exist_ok=True)
        self.sandbox_id = f"local:{self.root.name}"
        self.posix = os.name != "nt"
        self._procs: List[asyncio.subprocess.Process] = []

    def _abs(self, rel: str) -> Path:
        p = (self.root / clean_path(rel)).resolve()
        if p != self.root and self.root not in p.parents:
            raise SandboxPathError(f"path escapes project root: {rel!r}")
        return p

    async def read(self, path: str) -> str:
        p = self._abs(path)
        if not p.is_file():
            raise FileNotFoundError(path)
        return p.read_text(encoding="utf-8", errors="replace")

    async def write(self, path: str, content: str) -> None:
        p = self._abs(path)
        if p == self.root:
            raise SandboxPathError("cannot write to project root")
        p.parent.mkdir(parents=True, exist_ok=True)
        p.write_text(content, encoding="utf-8", newline="")

    async def list(self, path: str = "") -> List[dict]:
        p = self._abs(path)
        if not p.is_dir():
            raise FileNotFoundError(path)
        out = []
        for e in sorted(p.iterdir(), key=lambda x: (x.is_file(), x.name.lower())):
            rel = e.relative_to(self.root).as_posix()
            out.append({"name": e.name, "path": rel, "type": "file" if e.is_file() else "dir",
                        "size": e.stat().st_size if e.is_file() else 0})
        return out

    async def mkdir(self, path: str) -> None:
        self._abs(path).mkdir(parents=True, exist_ok=True)

    async def remove(self, path: str) -> None:
        import shutil
        p = self._abs(path)
        if p == self.root:
            raise SandboxPathError("cannot remove project root")
        if p.is_dir():
            shutil.rmtree(p)
        elif p.exists():
            p.unlink()
        else:
            raise FileNotFoundError(path)

    async def rename(self, old: str, new: str) -> None:
        src, dst = self._abs(old), self._abs(new)
        if not src.exists():
            raise FileNotFoundError(old)
        dst.parent.mkdir(parents=True, exist_ok=True)
        src.rename(dst)

    async def run(self, command: str, cwd: str = "", timeout: float = 60, on_output: Optional[OnOutput] = None) -> CommandResult:
        proc = await asyncio.create_subprocess_shell(
            command, cwd=str(self._abs(cwd)), stdout=asyncio.subprocess.PIPE, stderr=asyncio.subprocess.STDOUT)
        chunks: List[str] = []

        async def pump() -> None:
            assert proc.stdout
            while data := await proc.stdout.read(4096):
                text = data.decode("utf-8", errors="replace")
                chunks.append(text)
                if on_output:
                    r = on_output(text)
                    if asyncio.iscoroutine(r):
                        await r

        try:
            await asyncio.wait_for(asyncio.gather(pump(), proc.wait()), timeout=timeout)
        except asyncio.TimeoutError:
            proc.kill()
            await proc.wait()
            return CommandResult(-1, "".join(chunks), f"timed out after {timeout}s")
        return CommandResult(proc.returncode or 0, "".join(chunks))

    async def start_background(self, command: str, cwd: str = "", on_output: Optional[OnOutput] = None) -> None:
        proc = await asyncio.create_subprocess_shell(
            command, cwd=str(self._abs(cwd)), stdout=asyncio.subprocess.PIPE, stderr=asyncio.subprocess.STDOUT)
        self._procs.append(proc)

        async def pump() -> None:
            assert proc.stdout
            while data := await proc.stdout.read(4096):
                if on_output:
                    r = on_output(data.decode("utf-8", errors="replace"))
                    if asyncio.iscoroutine(r):
                        await r

        asyncio.get_running_loop().create_task(pump())

    def host_url(self, port: int) -> str:
        return f"http://localhost:{port}"

    async def open_terminal(self, on_data, rows: int = 24, cols: int = 80) -> Terminal:
        proc = await asyncio.create_subprocess_shell(
            os.environ.get("COMSPEC", "cmd") if os.name == "nt" else "/bin/sh",
            cwd=str(self.root), stdin=asyncio.subprocess.PIPE,
            stdout=asyncio.subprocess.PIPE, stderr=asyncio.subprocess.STDOUT)

        async def pump() -> None:
            assert proc.stdout
            while data := await proc.stdout.read(1024):
                await on_data(data)

        return _LocalTerminal(proc, asyncio.get_running_loop().create_task(pump()))

    async def keepalive(self, seconds: int) -> None:
        return None

    async def close(self) -> None:
        for p in self._procs:
            if p.returncode is None:
                p.kill()
        self._procs.clear()


# ── E2B backend ──────────────────────────────────────────────────────────────

class _E2BTerminal(Terminal):
    def __init__(self, sbx: Any, pid: int) -> None:
        self.sbx, self.pid = sbx, pid

    async def send(self, data: bytes) -> None:
        await self.sbx.pty.send_stdin(self.pid, data)

    async def resize(self, rows: int, cols: int) -> None:
        from e2b.sandbox.commands.command_handle import PtySize
        await self.sbx.pty.resize(self.pid, PtySize(rows=rows, cols=cols))

    async def close(self) -> None:
        try:
            await self.sbx.pty.kill(self.pid)
        except Exception:  # already exited
            pass


class E2BBackend(SandboxBackend):
    ROOT = PROJECT_ROOT

    def __init__(self, sbx: Any) -> None:
        self.sbx = sbx
        self.sandbox_id = getattr(sbx, "sandbox_id", "")

    @classmethod
    async def open(cls, settings: Any, project: dict) -> tuple:
        """Reconnect to the project's sandbox if still alive, else create one. Returns (backend, fresh)."""
        if not settings.e2b_api_key:
            raise SandboxUnavailable("E2B_API_KEY is not configured")
        try:
            from e2b import AsyncSandbox
        except ImportError as exc:  # e.g. a DLL blocked by Windows Application Control in the Python that started the server
            raise SandboxUnavailable(f"the e2b SDK cannot be loaded by this Python ({exc}). Start the backend with backend\venv\Scripts\python.exe") from exc
        timeout = settings.sandbox_idle_sec
        if project.get("sandbox_id"):
            try:
                sbx = await AsyncSandbox.connect(project["sandbox_id"], timeout=timeout, api_key=settings.e2b_api_key)
                return cls(sbx), False
            except Exception as exc:  # expired/killed -> recreate
                logger.info("E2B sandbox %s unavailable (%s); creating a new one", project["sandbox_id"], exc)
        python = project.get("template") in ("python-fastapi", "fastapi-modern")
        template = ((settings.e2b_template_python if python else settings.e2b_template_node)
                    or getattr(settings, "e2b_template", "") or None)
        try:
            sbx = await AsyncSandbox.create(
                template=template, timeout=timeout, api_key=settings.e2b_api_key,
                metadata={"user_id": project["user_id"], "project_id": project["id"]})
        except Exception as exc:
            raise SandboxUnavailable(f"could not create E2B sandbox from template {template!r}: {exc}") from exc
        backend = cls(sbx)
        await sbx.files.make_dir(cls.ROOT)
        return backend, True

    def _abs(self, rel: str) -> str:
        c = clean_path(rel)
        return f"{self.ROOT}/{c}" if c else self.ROOT

    async def read(self, path: str) -> str:
        return await self.sbx.files.read(self._abs(path))

    async def write(self, path: str, content: str) -> None:
        await self.sbx.files.write(self._abs(path), content)

    async def list(self, path: str = "") -> List[dict]:
        entries = await self.sbx.files.list(self._abs(path))
        base = clean_path(path)
        out = []
        for e in entries:
            kind = getattr(e.type, "value", e.type)
            out.append({"name": e.name, "path": f"{base}/{e.name}" if base else e.name,
                        "type": "dir" if kind == "dir" else "file", "size": getattr(e, "size", 0) or 0})
        return sorted(out, key=lambda x: (x["type"] == "file", x["name"].lower()))

    async def mkdir(self, path: str) -> None:
        await self.sbx.files.make_dir(self._abs(path))

    async def remove(self, path: str) -> None:
        if not clean_path(path):
            raise SandboxPathError("cannot remove project root")
        await self.sbx.files.remove(self._abs(path))

    async def rename(self, old: str, new: str) -> None:
        await self.sbx.files.rename(self._abs(old), self._abs(new))

    async def run(self, command: str, cwd: str = "", timeout: float = 60, on_output: Optional[OnOutput] = None) -> CommandResult:
        chunks: List[str] = []

        async def collect(text: str) -> None:
            chunks.append(text)
            if on_output:
                r = on_output(text)
                if asyncio.iscoroutine(r):
                    await r

        try:
            r = await self.sbx.commands.run(command, cwd=self._abs(cwd), timeout=timeout, envs=COMMAND_ENV,
                                            on_stdout=collect, on_stderr=collect)
            return CommandResult(r.exit_code, "".join(chunks))
        except Exception as exc:  # CommandExitException (non-zero exit), timeouts, transport errors
            code = getattr(exc, "exit_code", None)
            if code is not None:
                return CommandResult(code, "".join(chunks))
            return CommandResult(-1, "".join(chunks), str(exc))

    async def start_background(self, command: str, cwd: str = "", on_output: Optional[OnOutput] = None) -> None:
        await self.sbx.commands.run(command, cwd=self._abs(cwd), background=True, timeout=0, envs=COMMAND_ENV,
                                    on_stdout=on_output, on_stderr=on_output)

    def host_url(self, port: int) -> str:
        return f"https://{self.sbx.get_host(port)}"

    async def open_terminal(self, on_data, rows: int = 24, cols: int = 80) -> Terminal:
        from e2b.sandbox.commands.command_handle import PtySize
        handle = await self.sbx.pty.create(size=PtySize(rows=rows, cols=cols), on_data=on_data, cwd=self.ROOT)
        return _E2BTerminal(self.sbx, handle.pid)

    async def keepalive(self, seconds: int) -> None:
        await self.sbx.set_timeout(seconds)

    async def close(self) -> None:
        try:
            await self.sbx.kill()
        except Exception as exc:
            logger.warning("E2B kill failed: %s", exc)


# ── Event bus ────────────────────────────────────────────────────────────────

class EventBus:
    """In-process pub/sub keyed by project, feeding the IDE events WebSocket."""

    def __init__(self) -> None:
        self._subs: Dict[str, List[asyncio.Queue]] = {}

    def subscribe(self, project_id: str) -> asyncio.Queue:
        q: asyncio.Queue = asyncio.Queue(maxsize=500)
        self._subs.setdefault(project_id, []).append(q)
        return q

    def unsubscribe(self, project_id: str, q: asyncio.Queue) -> None:
        if q in self._subs.get(project_id, []):
            self._subs[project_id].remove(q)

    def publish(self, project_id: str, event: dict) -> None:
        for q in self._subs.get(project_id, []):
            try:
                q.put_nowait(event)
            except asyncio.QueueFull:
                pass


# ── Manager ──────────────────────────────────────────────────────────────────

@dataclass
class _Live:
    backend: SandboxBackend
    user_id: str
    last_used: float = 0.0
    tick: int = 0  # LRU order (wall clocks can tie on coarse-resolution platforms)
    warned: bool = False  # sandbox_expiring already sent for the current idle period
    keepalive_at: float = 0.0  # last time the provider-side timeout was extended


BackendFactory = Callable[[dict], Awaitable[tuple]]


def idle_kill_after(idle_sec: int) -> float:
    """Idle seconds after which a reaper stops a sandbox: slightly before the provider's own timeout
    (SANDBOX_IDLE_SEC) so final cleanup always runs. Shared by the IDE and the browser sandboxes."""
    idle = max(1, int(idle_sec))
    return max(1, idle - min(60, idle // 10))


def spawn_reaper(reap_once: Callable[[], Awaitable[Any]], interval: float = 30.0,
                 name: str = "sandbox") -> "asyncio.Task":
    """Run ``reap_once`` forever every ``interval`` seconds, logging (never raising) failures."""
    async def loop() -> None:
        while True:
            await asyncio.sleep(interval)
            try:
                await reap_once()
            except Exception:
                logger.exception("%s reaper pass failed", name)

    return asyncio.get_running_loop().create_task(loop())


class SandboxManager:
    WARN_BEFORE_SEC = 120

    def __init__(self, data: Any, settings: Any, backend_factory: Optional[BackendFactory] = None,
                 clock: Callable[[], float] = time.time) -> None:
        self.data = data
        self.settings = settings
        self._clock = clock  # wall clock in seconds; injectable so idle-reaper tests run instantly
        self._reaper: Optional[asyncio.Task] = None
        self._ticks = 0
        self.bus = EventBus()
        self._factory = backend_factory or self._default_factory
        self._live: Dict[str, _Live] = {}
        self._locks: Dict[str, asyncio.Lock] = {}
        self._logs: Dict[str, Deque[str]] = {}
        # Called when a brand-new sandbox was just created and restored: (project, backend) -> awaitable.
        # Used to pre-warm dependencies in the background; the task is tracked so tools can wait for it.
        self.on_fresh: Optional[Callable[[dict, Any], Awaitable[None]]] = None
        self.prewarm_tasks: Dict[str, asyncio.Task] = {}

    def log(self, project_id: str, text: str) -> None:
        """Record dev-server/background output (ring buffer) and fan it out to the UI."""
        self._logs.setdefault(project_id, deque(maxlen=400)).append(text)
        self.bus.publish(project_id, {"type": "terminal_output", "data": text})

    def tail_logs(self, project_id: str, chars: int = 4000) -> str:
        return "".join(self._logs.get(project_id, []))[-chars:]

    async def _default_factory(self, project: dict) -> tuple:
        provider = (self.settings.sandbox_provider or "e2b").lower()
        if provider == "local":
            root = Path(self.settings.data_dir).resolve() / "sandboxes" / project["id"]
            return LocalBackend(root), not root.exists() or not any(root.iterdir())
        if provider == "e2b":
            return await E2BBackend.open(self.settings, project)
        raise SandboxUnavailable(f"unknown SANDBOX_PROVIDER {provider!r}")

    async def get(self, user_id: str, project_id: str) -> SandboxBackend:
        """Return the live backend for an owned project, creating/restoring it if needed."""
        project = await self.data.get_ide_project(user_id, project_id)
        if project is None:
            raise PermissionError("project not found")
        lock = self._locks.setdefault(project_id, asyncio.Lock())
        async with lock:
            live = self._live.get(project_id)
            if live is not None:
                live.last_used = self._clock()
                live.tick = self._next_tick()
                live.warned = False
                try:
                    if live.last_used - live.keepalive_at >= KEEPALIVE_EVERY or live.keepalive_at == 0.0:
                        await live.backend.keepalive(self.settings.sandbox_idle_sec)
                        live.keepalive_at = live.last_used
                    return live.backend
                except Exception:
                    logger.info("sandbox for %s is gone; recreating", project_id)
                    self._live.pop(project_id, None)
            await self._evict_if_needed(user_id)
            backend, fresh = await self._factory(project)
            if fresh:
                await self._restore(backend, project_id)
                if self.on_fresh is not None:
                    task = asyncio.get_running_loop().create_task(self._safe_fresh(project, backend))
                    self.prewarm_tasks[project_id] = task
            now = self._clock()
            self._live[project_id] = _Live(backend, user_id, last_used=now, tick=self._next_tick(), keepalive_at=now)
            await self.data.update_ide_project(project_id, sandbox_id=backend.sandbox_id, last_opened_at=time.time())
            return backend

    async def _safe_fresh(self, project: dict, backend: Any) -> None:
        try:
            await self.on_fresh(project, backend)
        except Exception as exc:  # pre-warming is best effort
            logger.warning("prewarm failed for %s: %s", project.get("id"), exc)

    async def wait_prewarm(self, project_id: str, timeout: float = 300) -> None:
        """Block until background dependency installation for this project is done (so installs never overlap)."""
        task = self.prewarm_tasks.get(project_id)
        if task is not None and not task.done():
            try:
                await asyncio.wait_for(asyncio.shield(task), timeout)
            except asyncio.TimeoutError:
                pass

    # -- lifecycle: status, idle reaper ---------------------------------------
    def _kill_after(self) -> float:
        """Idle seconds after which the reaper stops a sandbox: slightly before the provider's own
        timeout (SANDBOX_IDLE_SEC) so the final snapshot sync always runs."""
        return idle_kill_after(self.settings.sandbox_idle_sec)

    def _next_tick(self) -> int:
        self._ticks += 1
        return self._ticks

    def is_live(self, project_id: str) -> bool:
        return project_id in self._live

    def touch(self, project_id: str) -> None:
        live = self._live.get(project_id)
        if live is not None:
            live.last_used = self._clock()
            live.tick = self._next_tick()
            live.warned = False

    def status(self, project_id: str) -> dict:
        live = self._live.get(project_id)
        idle_sec = int(self.settings.sandbox_idle_sec)
        if live is None:
            return {"status": "stopped", "expires_at": None, "idle_sec": idle_sec}
        expires = datetime.fromtimestamp(live.last_used + self._kill_after(), tz=timezone.utc)
        return {"status": "running", "expires_at": expires.isoformat(), "idle_sec": idle_sec}

    async def stop(self, project_id: str, reason: str = "stopped") -> None:
        """Final snapshot sync, then kill the sandbox and tell the UI."""
        await self.release(project_id, reason=reason)

    async def reap_once(self) -> List[str]:
        """Warn sandboxes nearing idle expiry and stop the ones past it. Returns the stopped project ids."""
        stopped: List[str] = []
        limit = self._kill_after()
        for pid in list(self._live):
            live = self._live.get(pid)
            if live is None:
                continue
            idle = self._clock() - live.last_used
            if idle >= limit:
                async with self._locks.setdefault(pid, asyncio.Lock()):
                    live = self._live.get(pid)
                    if live is None or self._clock() - live.last_used < limit:
                        continue  # became active while waiting for the lock
                    await self.stop(pid, reason="idle")
                    stopped.append(pid)
            elif limit - idle <= self.WARN_BEFORE_SEC and not live.warned:
                live.warned = True
                self.bus.publish(pid, {"type": "sandbox_expiring", "seconds": self.WARN_BEFORE_SEC})
        return stopped

    def start_reaper(self, interval: float = 30.0) -> None:
        if self._reaper is not None and not self._reaper.done():
            return

        self._reaper = spawn_reaper(self.reap_once, interval)

    async def _restore(self, backend: SandboxBackend, project_id: str) -> None:
        sem = asyncio.Semaphore(8)  # each write is a network round trip: do them concurrently

        async def one(f: dict) -> None:
            async with sem:
                await backend.write(f["path"], f["content"])

        await asyncio.gather(*(one(f) for f in await self.data.list_snapshots(project_id)))

    async def _evict_if_needed(self, user_id: str) -> None:
        mine = sorted((pid for pid, lv in self._live.items() if lv.user_id == user_id),
                      key=lambda pid: self._live[pid].tick)
        while len(mine) >= max(1, self.settings.max_sandboxes_per_user):
            await self.release(mine.pop(0), reason="evicted")

    # -- file operations that keep Mongo snapshots + UI in sync ---------------
    async def write_file(self, user_id: str, project_id: str, path: str, content: str) -> None:
        path = clean_path(path)
        if not path:
            raise SandboxPathError("path required")
        backend = await self.get(user_id, project_id)
        await backend.write(path, content)
        if len(content.encode("utf-8")) <= SNAPSHOT_MAX_BYTES:
            await self.data.upsert_snapshot(project_id, path, content)
        self.bus.publish(project_id, {"type": "file_changed", "path": path})

    async def write_many(self, user_id: str, project_id: str, files: List[tuple]) -> List[str]:
        """Write several (path, content) files concurrently; returns the cleaned paths written. Raises on the first bad path."""
        cleaned = [(clean_path(p), c) for p, c in files]
        if any(not p for p, _ in cleaned):
            raise SandboxPathError("path required")
        backend = await self.get(user_id, project_id)
        sem = asyncio.Semaphore(8)

        async def one(path: str, content: str) -> None:
            async with sem:
                await backend.write(path, content)
                if len(content.encode("utf-8")) <= SNAPSHOT_MAX_BYTES:
                    await self.data.upsert_snapshot(project_id, path, content)
                self.bus.publish(project_id, {"type": "file_changed", "path": path})

        await asyncio.gather(*(one(p, c) for p, c in cleaned))
        return [p for p, _ in cleaned]

    async def delete_path(self, user_id: str, project_id: str, path: str) -> None:
        path = clean_path(path)
        backend = await self.get(user_id, project_id)
        await backend.remove(path)
        await self.data.delete_snapshots(project_id, path)
        self.bus.publish(project_id, {"type": "file_deleted", "path": path})

    async def rename_path(self, user_id: str, project_id: str, old: str, new: str) -> None:
        old, new = clean_path(old), clean_path(new)
        if not old or not new:
            raise SandboxPathError("path required")
        backend = await self.get(user_id, project_id)
        await backend.rename(old, new)
        await self.data.rename_snapshots(project_id, old, new)
        self.bus.publish(project_id, {"type": "file_renamed", "path": new, "old_path": old})

    async def make_dir(self, user_id: str, project_id: str, path: str) -> None:
        backend = await self.get(user_id, project_id)
        await backend.mkdir(clean_path(path))
        self.bus.publish(project_id, {"type": "file_changed", "path": clean_path(path)})

    async def sync_snapshot(self, project_id: str, backend: SandboxBackend) -> int:
        """Mirror every (small, text) project file into MongoDB. Returns number of files saved."""
        seen = set()
        for path in await backend.walk():
            try:
                content = await backend.read(path)
            except Exception:
                continue
            if len(content.encode("utf-8")) <= SNAPSHOT_MAX_BYTES:
                await self.data.upsert_snapshot(project_id, path, content)
                seen.add(path)
        return len(seen)

    async def release(self, project_id: str, reason: str = "stopped") -> None:
        live = self._live.pop(project_id, None)
        if live is None:
            return
        try:
            await self.sync_snapshot(project_id, live.backend)
        except Exception as exc:
            logger.warning("snapshot sync failed for %s: %s", project_id, exc)
        await live.backend.close()
        await self.data.update_ide_project(project_id, sandbox_id="")
        self.bus.publish(project_id, {"type": "sandbox_stopped", "reason": reason})

    async def close_all(self) -> None:
        if self._reaper is not None:
            self._reaper.cancel()
            self._reaper = None
        for pid in list(self._live):
            await self.release(pid)


# ── Project templates (seeded into MongoDB; written to the sandbox on first open) ────

TEMPLATES: Dict[str, Dict[str, str]] = {
    "blank": {"README.md": "# New project\n"},
    "static-html": {
        "index.html": '<!doctype html>\n<html lang="en">\n<head>\n<meta charset="utf-8">\n<title>My site</title>\n'
                      '<link rel="stylesheet" href="style.css">\n</head>\n<body>\n<h1>Hello, Lumia!</h1>\n'
                      '<script src="script.js"></script>\n</body>\n</html>\n',
        "style.css": "body { font-family: system-ui, sans-serif; margin: 2rem; }\n",
        "script.js": "console.log('ready');\n",
    },
    "react-vite": {
        "package.json": '{\n  "name": "app",\n  "private": true,\n  "type": "module",\n  "scripts": {"dev": "vite --host 0.0.0.0 --port 5173", "build": "vite build"},\n'
                        '  "dependencies": {"react": "^18.3.1", "react-dom": "^18.3.1"},\n'
                        '  "devDependencies": {"@vitejs/plugin-react": "^4.3.1", "vite": "^5.4.0"}\n}\n',
        "vite.config.js": "import { defineConfig } from 'vite';\nimport react from '@vitejs/plugin-react';\n"
                          "export default defineConfig({ plugins: [react()], server: { allowedHosts: true } });\n",
        "index.html": '<!doctype html>\n<html>\n<head><meta charset="utf-8"><title>App</title></head>\n'
                      '<body><div id="root"></div><script type="module" src="/src/main.jsx"></script></body>\n</html>\n',
        "src/main.jsx": "import React from 'react';\nimport { createRoot } from 'react-dom/client';\nimport App from './App';\n"
                        "import './index.css';\ncreateRoot(document.getElementById('root')).render(<App />);\n",
        "src/App.jsx": "export default function App() {\n  return <h1>Hello, Lumia!</h1>;\n}\n",
        "src/index.css": "body { font-family: system-ui, sans-serif; margin: 2rem; }\n",
    },
    "next": {
        "package.json": '{\n  "name": "app",\n  "private": true,\n  "scripts": {"dev": "next dev -H 0.0.0.0 -p 3000", "build": "next build"},\n'
                        '  "dependencies": {"next": "^14.2.0", "react": "^18.3.1", "react-dom": "^18.3.1"}\n}\n',
        "app/layout.js": "export default function RootLayout({ children }) {\n  return (<html lang=\"en\"><body>{children}</body></html>);\n}\n",
        "app/page.js": "export default function Home() {\n  return <h1>Hello, Lumia!</h1>;\n}\n",
    },
    "node-express": {
        "package.json": '{\n  "name": "api",\n  "private": true,\n  "scripts": {"dev": "node server.js"},\n  "dependencies": {"express": "^4.19.0"}\n}\n',
        "server.js": "const express = require('express');\nconst app = express();\n"
                     "app.get('/', (req, res) => res.json({ ok: true }));\napp.listen(3000, '0.0.0.0');\n",
    },
    "python-fastapi": {
        "requirements.txt": "fastapi\nuvicorn\n",
        "main.py": "from fastapi import FastAPI\n\napp = FastAPI()\n\n\n@app.get('/')\ndef root():\n    return {'ok': True}\n",
    },
}


# Modern-stack templates (Vite+React19+TS+Tailwind4, Next 15, FastAPI+SQLModel) live in their own module.
from .templates_modern import MODERN_TEMPLATES  # noqa: E402

TEMPLATES.update(MODERN_TEMPLATES)
