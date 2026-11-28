"""Real Chromium for the Browser app, running in a per-user E2B sandbox and streamed to the client.

Layout: ``BrowserManager`` keeps one ``_Entry`` per user. An entry owns the user's WebSocket subscribers (the
Browser window, possibly several tabs of it), and, while running, one sandbox with the in-sandbox daemon
(runtime/browserd.py) reached over a token-protected WebSocket. Agent tools talk to the same daemon via RPC,
so the user watches the assistant work. Idle policy is the IDE's: killed after SANDBOX_IDLE_SEC (15 min) of
no input/agent action, warned 2 minutes before, restartable at any time.
"""
from __future__ import annotations

import asyncio
import json
import logging
import secrets
import time
from collections import deque
from dataclasses import dataclass, field
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Awaitable, Callable, Deque, Dict, List, Optional

from runtime.browserd import DEFAULT_PORT, is_blocked_url, normalize_url
from runtime.sandbox import SandboxUnavailable, idle_kill_after, spawn_reaper

logger = logging.getLogger(__name__)

WARN_BEFORE_SEC = 120
RPC_TIMEOUT = 45.0
START_TIMEOUT = 150.0
PW_PATH = "/opt/pw-browsers"
DAEMON_SRC = Path(__file__).with_name("browserd.py")
MOUSE_TYPES = ("move", "down", "up", "wheel")
BUTTONS = ("left", "right", "middle")


class BrowserError(Exception):
    """A browser action failed (timeout, blocked URL, daemon error)."""


@dataclass
class Launched:
    """A started browser endpoint: where the daemon listens and how to stop its sandbox."""
    url: str
    kill: Callable[[], Awaitable[None]]
    keepalive: Optional[Callable[[int], Awaitable[None]]] = None
    sandbox_id: str = ""


Launcher = Callable[[str, Callable[[str], None]], Awaitable[Launched]]


# ── E2B launcher ─────────────────────────────────────────────────────────────

class E2BLauncher:
    """Create the sandbox (custom template, else base + install), ship the daemon, start it."""

    def __init__(self, settings: Any) -> None:
        self.settings = settings

    async def __call__(self, user_id: str, progress: Callable[[str], None]) -> Launched:
        s = self.settings
        if not s.e2b_api_key:
            raise SandboxUnavailable("E2B_API_KEY is not configured")
        from e2b import AsyncSandbox
        template, fallback = (s.e2b_template_browser or None), False
        progress("Starting a secure browser...")
        try:
            sbx = await AsyncSandbox.create(template=template, timeout=s.sandbox_idle_sec, api_key=s.e2b_api_key,
                                            metadata={"user_id": user_id, "kind": "browser"})
        except Exception as exc:
            if template and "not found" in str(exc).lower():
                logger.warning("E2B template %r missing (%s); falling back to the base template", template, exc)
                fallback = True
                sbx = await AsyncSandbox.create(timeout=s.sandbox_idle_sec, api_key=s.e2b_api_key,
                                                metadata={"user_id": user_id, "kind": "browser"})
            else:
                raise SandboxUnavailable(f"could not create E2B sandbox: {exc}") from exc
        try:
            token = secrets.token_urlsafe(32)
            env = {"BROWSERD_TOKEN": token, "BROWSERD_PORT": str(DEFAULT_PORT), "PLAYWRIGHT_BROWSERS_PATH": PW_PATH,
                   "PYTHONUNBUFFERED": "1"}
            if fallback or not await self._has_playwright(sbx):
                progress("First start: installing the browser (about a minute)...")
                r = await sbx.commands.run(
                    f"pip3 install -q playwright websockets && python3 -m playwright install --with-deps chromium "
                    f"&& chmod -R a+rX {PW_PATH}", user="root", envs=env, timeout=600)
                if r.exit_code != 0:
                    raise SandboxUnavailable("browser install failed")
            await sbx.files.write("/home/user/browserd.py", DAEMON_SRC.read_bytes())
            await sbx.commands.run("python3 /home/user/browserd.py >/tmp/browserd.log 2>&1", background=True,
                                   timeout=0, envs=env)
            progress("Launching Chromium...")
            return Launched(url=f"wss://{sbx.get_host(DEFAULT_PORT)}/?k={token}", kill=sbx.kill,
                            keepalive=sbx.set_timeout, sandbox_id=getattr(sbx, "sandbox_id", ""))
        except BaseException:
            try:
                await sbx.kill()
            except Exception:
                pass
            raise

    @staticmethod
    async def _has_playwright(sbx: Any) -> bool:
        try:
            r = await sbx.commands.run("python3 -c 'import playwright, websockets'", timeout=20)
            return r.exit_code == 0
        except Exception:
            return False


# ── per-user state ───────────────────────────────────────────────────────────

class Subscriber:
    """One client WebSocket. Control messages are queued; frames keep only the newest (drop under backpressure)."""

    def __init__(self) -> None:
        self.ctrl: Deque[str] = deque(maxlen=200)
        self.frame: Optional[str] = None
        self.event = asyncio.Event()

    def push(self, raw: str, frame: bool = False) -> None:
        if frame:
            self.frame = raw
        else:
            self.ctrl.append(raw)
        self.event.set()

    async def next(self) -> str:
        while True:
            if self.ctrl:
                return self.ctrl.popleft()
            if self.frame is not None:
                raw, self.frame = self.frame, None
                return raw
            self.event.clear()
            await self.event.wait()


@dataclass
class _Entry:
    user_id: str
    subs: List[Subscriber] = field(default_factory=list)
    state: str = "stopped"  # stopped | starting | running
    launched: Optional[Launched] = None
    conn: Any = None
    reader: Optional[asyncio.Task] = None
    start_task: Optional[asyncio.Task] = None
    last_used: float = 0.0
    last_extend: float = 0.0
    warned: bool = False
    pending: Dict[int, asyncio.Future] = field(default_factory=dict)
    rpc_id: int = 0
    last_nav: Optional[str] = None
    last_tabs: Optional[str] = None
    last_frame: Optional[str] = None
    stopping: bool = False
    error: str = ""  # why the last start failed
    keepalive_task: Optional[asyncio.Task] = None


Connector = Callable[[str], Awaitable[Any]]


async def default_connector(url: str) -> Any:
    import websockets
    return await websockets.connect(url, open_timeout=6, max_size=2 ** 24, ping_interval=20, ping_timeout=40)


class BrowserManager:
    def __init__(self, settings: Any, launcher: Optional[Launcher] = None, connector: Optional[Connector] = None,
                 clock: Callable[[], float] = time.time) -> None:
        self.settings = settings
        self._launcher: Launcher = launcher or E2BLauncher(settings)
        self._connector = connector or default_connector
        self._clock = clock
        self._entries: Dict[str, _Entry] = {}
        self._reaper: Optional[asyncio.Task] = None
        self.connect_deadline = 90.0

    # -- helpers ------------------------------------------------------------
    def _entry(self, user_id: str) -> _Entry:
        return self._entries.setdefault(user_id, _Entry(user_id))

    def _kill_after(self) -> float:
        return idle_kill_after(self.settings.sandbox_idle_sec)

    def _broadcast(self, e: _Entry, obj: Any, frame: bool = False) -> None:
        raw = obj if isinstance(obj, str) else json.dumps(obj, separators=(",", ":"))
        for sub in e.subs:
            sub.push(raw, frame=frame)

    def _status_msg(self, state: str, message: str = "") -> dict:
        return {"t": "status", "state": state, "message": message}

    def touch(self, user_id: str) -> None:
        e = self._entries.get(user_id)
        if e is None or e.state == "stopped":
            return
        now = self._clock()
        e.last_used, e.warned = now, False
        idle = int(self.settings.sandbox_idle_sec)
        if (e.state == "running" and e.launched and e.launched.keepalive and now - e.last_extend > idle / 3
                and (e.keepalive_task is None or e.keepalive_task.done())):
            e.last_extend = now
            e.keepalive_task = asyncio.get_running_loop().create_task(self._extend(e, idle))

    async def _extend(self, e: _Entry, idle: int) -> None:
        try:
            await e.launched.keepalive(idle)  # type: ignore[union-attr]
        except Exception as exc:
            logger.warning("browser keepalive failed: %s", exc)

    # -- status / subscribers -----------------------------------------------
    def status(self, user_id: str) -> dict:
        e = self._entries.get(user_id)
        idle_sec = int(self.settings.sandbox_idle_sec)
        if e is None or e.state == "stopped":
            return {"state": "stopped", "expires_at": None, "idle_sec": idle_sec}
        expires = None
        if e.state == "running":
            expires = datetime.fromtimestamp(e.last_used + self._kill_after(), tz=timezone.utc).isoformat()
        return {"state": e.state, "expires_at": expires, "idle_sec": idle_sec}

    def subscribe(self, user_id: str) -> Subscriber:
        e = self._entry(user_id)
        sub = Subscriber()
        e.subs.append(sub)
        text = {"stopped": "", "starting": "Starting a secure browser...", "running": "browser ready"}[e.state]
        sub.push(json.dumps(self._status_msg({"stopped": "stopped", "starting": "starting",
                                              "running": "ready"}[e.state], text), separators=(",", ":")))
        for raw in (e.last_tabs, e.last_nav):
            if raw:
                sub.push(raw)
        if e.last_frame:
            sub.push(e.last_frame, frame=True)
        return sub

    def unsubscribe(self, user_id: str, sub: Subscriber) -> None:
        e = self._entries.get(user_id)
        if e is None:
            return
        if sub in e.subs:
            e.subs.remove(sub)
        if not e.subs and e.state == "stopped":
            self._entries.pop(user_id, None)

    # -- start / stop -------------------------------------------------------
    async def start(self, user_id: str) -> dict:
        """Idempotent: start the browser (or just reset the idle timer when it is already running)."""
        await self.ensure(user_id)
        return self.status(user_id)

    def begin(self, user_id: str) -> _Entry:
        """Kick off a start without waiting for it (used by the WebSocket so it can show 'starting')."""
        e = self._entry(user_id)
        if e.state == "running":
            self.touch(user_id)
        elif e.state == "stopped":
            e.state, e.stopping, e.error = "starting", False, ""
            e.last_used = self._clock()
            self._broadcast(e, self._status_msg("starting", "Starting a secure browser..."))
            e.start_task = asyncio.get_running_loop().create_task(self._start(e))
        return e

    async def ensure(self, user_id: str) -> _Entry:
        e = self.begin(user_id)
        if e.state == "starting" and e.start_task is not None:
            try:
                await asyncio.wait_for(asyncio.shield(e.start_task), START_TIMEOUT)
            except asyncio.TimeoutError:
                raise BrowserError("the browser took too long to start")
        if e.state != "running":
            raise BrowserError(e.error or "the browser could not be started")
        self.touch(user_id)
        return e

    async def _start(self, e: _Entry) -> None:
        def progress(msg: str) -> None:
            self._broadcast(e, self._status_msg("starting", msg))

        launched: Optional[Launched] = None
        try:
            launched = await self._launcher(e.user_id, progress)
            conn = await self._connect(launched.url)
        except BaseException as exc:
            if launched is not None:
                try:
                    await launched.kill()
                except Exception:
                    pass
            e.state = "stopped"
            msg = str(exc) or exc.__class__.__name__
            e.error = msg
            logger.warning("browser start failed for %s: %s", e.user_id, msg)
            self._broadcast(e, self._status_msg("stopped", f"Browser failed to start: {msg}"[:300]))
            if isinstance(exc, asyncio.CancelledError):
                raise
            return
        e.launched, e.conn, e.last_nav, e.last_tabs, e.last_frame = launched, conn, None, None, None
        e.last_used = e.last_extend = self._clock()
        e.warned = False
        e.state = "running"
        e.reader = asyncio.get_running_loop().create_task(self._read(e, conn))
        self._broadcast(e, self._status_msg("ready", "browser ready"))

    async def _connect(self, url: str) -> Any:
        deadline = time.monotonic() + self.connect_deadline
        last: Optional[Exception] = None
        while time.monotonic() < deadline:
            try:
                return await self._connector(url)
            except Exception as exc:  # daemon not listening yet (502 from the proxy, refused, ...)
                last = exc
                await asyncio.sleep(0.4)
        raise BrowserError(f"browser did not come up ({last})")

    async def _read(self, e: _Entry, conn: Any) -> None:
        try:
            async for raw in conn:
                if isinstance(raw, bytes):
                    continue
                if raw.startswith('{"t":"frame"'):
                    e.last_frame = raw
                    self._broadcast(e, raw, frame=True)
                    continue
                try:
                    msg = json.loads(raw)
                except ValueError:
                    continue
                t = msg.get("t")
                if t == "rpc_result":
                    fut = e.pending.pop(msg.get("id"), None)
                    if fut is not None and not fut.done():
                        fut.set_result(msg)
                elif t == "frame":  # same as the fast path above, for senders that pad their JSON
                    e.last_frame = raw
                    self._broadcast(e, raw, frame=True)
                elif t in ("nav", "tabs"):
                    if t == "nav":
                        e.last_nav = raw
                    else:
                        e.last_tabs = raw
                    self._broadcast(e, raw)
                elif t == "status":
                    pass  # the manager owns status
        except Exception as exc:
            logger.info("browser connection for %s ended: %s", e.user_id, exc)
        finally:
            if e.conn is conn and not e.stopping:  # the sandbox died under us (expired, crashed)
                await self.stop(e.user_id, reason="disconnected", from_reader=True)

    async def stop(self, user_id: str, reason: str = "stopped", from_reader: bool = False) -> None:
        e = self._entries.get(user_id)
        if e is None:
            return
        if e.state == "starting" and e.start_task is not None:
            e.start_task.cancel()
            try:
                await e.start_task
            except BaseException:
                pass
        if e.state == "stopped":
            return
        e.stopping, e.state = True, "stopped"
        launched, conn, e.launched, e.conn = e.launched, e.conn, None, None
        for fut in e.pending.values():
            if not fut.done():
                fut.set_exception(BrowserError("the browser was stopped"))
        e.pending.clear()
        if e.reader is not None and not from_reader:
            e.reader.cancel()
        e.reader = None
        if conn is not None:
            try:
                await conn.close()
            except Exception:
                pass
        if launched is not None:
            try:
                await launched.kill()
            except Exception as exc:
                logger.warning("browser sandbox kill failed: %s", exc)
        e.last_nav = e.last_tabs = e.last_frame = None
        msg = {"idle": "Browser stopped after being idle.", "disconnected": "Browser connection lost."}.get(
            reason, "Browser stopped.")
        self._broadcast(e, self._status_msg("stopped", msg))
        if not e.subs:
            self._entries.pop(user_id, None)

    # -- client -> daemon ---------------------------------------------------
    @staticmethod
    def sanitize(msg: Any) -> Optional[dict]:
        """Validate/clean a client message; None = drop."""
        if not isinstance(msg, dict):
            return None
        t = msg.get("t")

        def num(k: str, lo: float = -1e6, hi: float = 1e6) -> float:
            try:
                v = float(msg.get(k, 0))
            except (TypeError, ValueError):
                return 0.0
            return v if lo <= v <= hi else 0.0

        if t in ("back", "forward", "reload"):
            return {"t": t}
        if t == "goto":
            url = msg.get("url")
            return {"t": t, "url": url[:4000]} if isinstance(url, str) else None
        if t == "mouse":
            if msg.get("type") not in MOUSE_TYPES:
                return None
            return {"t": t, "type": msg["type"], "x": num("x"), "y": num("y"),
                    "button": msg.get("button") if msg.get("button") in BUTTONS else "left",
                    "dx": num("dx", -20000, 20000), "dy": num("dy", -20000, 20000)}
        if t == "key":
            key = msg.get("key")
            if msg.get("type") not in ("down", "up") or not isinstance(key, str) or not key or len(key) > 32:
                return None
            return {"t": t, "type": msg["type"], "key": key, "code": str(msg.get("code", ""))[:32],
                    "text": str(msg.get("text", ""))[:8]}
        if t == "text":
            return {"t": t, "text": msg["text"][:10000]} if isinstance(msg.get("text"), str) else None
        if t == "resize":
            return {"t": t, "w": int(num("w", 0, 10000)), "h": int(num("h", 0, 10000))}
        if t == "tab":
            if msg.get("op") not in ("new", "close", "switch"):
                return None
            return {"t": t, "op": msg["op"], "id": int(num("id", -1, 1e9))}
        return None

    async def client_message(self, user_id: str, msg: Any) -> Optional[dict]:
        """Forward one client message. Counts as activity. Returns an error dict for the client, if any."""
        clean = self.sanitize(msg)
        if clean is None:
            return None
        e = self._entries.get(user_id)
        if e is None or e.state != "running" or e.conn is None:
            return None
        self.touch(user_id)
        if clean["t"] == "goto":
            clean["url"] = normalize_url(clean["url"])
            reason = is_blocked_url(clean["url"])
            if reason:
                return {"t": "error", "message": f"navigation blocked: {reason}"}
        try:
            await e.conn.send(json.dumps(clean, separators=(",", ":")))
        except Exception as exc:
            logger.info("browser send failed: %s", exc)
        return None

    # -- agent RPC ----------------------------------------------------------
    async def rpc(self, user_id: str, op: str, args: Optional[dict] = None, timeout: Optional[float] = None) -> dict:
        timeout = timeout or RPC_TIMEOUT
        e = await self.ensure(user_id)
        if op in ("open",) and args and isinstance(args.get("url"), str):
            args = {**args, "url": normalize_url(args["url"])}
            reason = is_blocked_url(args["url"])
            if reason:
                raise BrowserError(f"navigation blocked: {reason}")
        e.rpc_id += 1
        rid = e.rpc_id
        fut: asyncio.Future = asyncio.get_running_loop().create_future()
        e.pending[rid] = fut
        try:
            await e.conn.send(json.dumps({"t": "rpc", "id": rid, "op": op, "args": args or {}}))
            res = await asyncio.wait_for(fut, timeout)
        except asyncio.TimeoutError:
            raise BrowserError(f"browser action '{op}' timed out after {int(timeout)}s")
        except BrowserError:
            raise
        except Exception as exc:
            raise BrowserError(f"browser action failed: {exc}")
        finally:
            e.pending.pop(rid, None)
        self.touch(user_id)
        if not res.get("ok"):
            raise BrowserError(res.get("error") or "browser action failed")
        return {k: v for k, v in res.items() if k not in ("t", "id", "ok")}

    # -- idle reaper (same policy as SandboxManager) --------------------------
    async def reap_once(self) -> List[str]:
        stopped: List[str] = []
        limit = self._kill_after()
        for uid in list(self._entries):
            e = self._entries.get(uid)
            if e is None or e.state != "running":
                continue
            idle = self._clock() - e.last_used
            if idle >= limit:
                await self.stop(uid, reason="idle")
                stopped.append(uid)
            elif limit - idle <= WARN_BEFORE_SEC and not e.warned:
                e.warned = True
                self._broadcast(e, {"t": "expiring", "seconds": WARN_BEFORE_SEC})
        return stopped

    def start_reaper(self, interval: float = 30.0) -> None:
        if self._reaper is None or self._reaper.done():
            self._reaper = spawn_reaper(self.reap_once, interval, name="browser")

    async def close_all(self) -> None:
        if self._reaper is not None:
            self._reaper.cancel()
            self._reaper = None
        for uid in list(self._entries):
            await self.stop(uid)
