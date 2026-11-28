"""AI IDE app: an autonomous coding agent working inside the project's E2B sandbox."""
from __future__ import annotations

import asyncio
import functools
import re
import shlex

from runtime.codeedit import apply_edit, detect_server, normalize_timeout
from runtime.registry import AppDefinition
from runtime.sandbox import IGNORED, SandboxPathError, SandboxUnavailable, clean_path
from runtime.tools import ToolContext, ToolDefinition

SEARCHABLE = (".py", ".ts", ".tsx", ".js", ".jsx", ".mjs", ".json", ".md", ".css", ".html", ".txt", ".yml", ".yaml",
              ".toml", ".sh", ".sql", ".vue", ".svelte")
SERVER_WAIT = 2.5  # seconds to let a freshly started server print its first logs (tests set 0)
INLINE_EXT = (".html", ".jsx", ".tsx", ".js", ".py", ".css", ".json", ".md")
URL_PATH = re.compile(r"^/[A-Za-z0-9._~/%?&=#:@!$()*+,;-]*$")  # no quotes/spaces: safe inside a shell string
PKG_NAME = re.compile(r"^[A-Za-z0-9@/._~=<>^*-]+$")


def _schema(props: dict, required: list | None = None) -> dict:
    return {"type": "object", "properties": props, "required": required or []}


def ide_tools(tc: ToolContext) -> list:
    mgr = tc.services.sandbox
    uid, pid = tc.user_id, tc.project_id

    async def backend():
        return await mgr.get(uid, pid)

    def guarded(fn):
        """Tool errors become {'error': ...} results the model can react to."""
        async def wrapper(**kwargs):
            try:
                return await fn(**kwargs)
            except (SandboxPathError, FileNotFoundError, PermissionError, SandboxUnavailable, ValueError) as exc:
                return {"error": str(exc) or exc.__class__.__name__}
        return functools.wraps(fn)(wrapper)

    @guarded
    async def list_directory(path: str = ""):
        entries = await (await backend()).list(clean_path(path))
        return [{"name": e["name"], "path": e["path"], "type": e["type"], "size": e["size"]}
                for e in entries if e["name"] not in IGNORED]

    @guarded
    async def read_file(path: str, offset: int = 0, limit: int = 0):
        """Whole file, or lines [offset, offset+limit) (1-based offset) with line info for big files."""
        text = await (await backend()).read(clean_path(path))
        if not offset and not limit:
            return {"path": clean_path(path), "content": text}
        lines = text.split("\n")
        start = max(int(offset or 1), 1) - 1
        end = len(lines) if not limit else min(start + max(int(limit), 1), len(lines))
        return {"path": clean_path(path), "start_line": start + 1, "end_line": end, "total_lines": len(lines),
                "content": "\n".join(lines[start:end])}

    @guarded
    async def write_file(path: str, content: str):
        await mgr.write_file(uid, pid, path, content)
        tc.emit({"type": "file_changed", "path": clean_path(path)})
        return {"ok": True, "path": clean_path(path), "bytes": len(content.encode("utf-8"))}

    @guarded
    async def edit_file(path: str, old: str = "", new: str = "", edits: list | None = None):
        """One edit (old/new) or several at once (edits=[{old,new},...], applied in order, all-or-nothing)."""
        batch = edits if edits else [{"old": old, "new": new}]
        if not isinstance(batch, list) or len(batch) > 30 or not all(isinstance(e, dict) for e in batch):
            return {"error": "edits must be a list of up to 30 {old, new} objects"}
        text = await (await backend()).read(clean_path(path))
        for n, e in enumerate(batch, 1):
            text, err = apply_edit(text, str(e.get("old", "")), str(e.get("new", "")))
            if err:
                return {"error": f"edit {n}/{len(batch)}: {err}", "applied": 0}
        await mgr.write_file(uid, pid, path, text)
        tc.emit({"type": "file_changed", "path": clean_path(path)})
        return {"ok": True, "path": clean_path(path), "edits": len(batch)}

    @guarded
    async def delete_path(path: str):
        if not clean_path(path):
            return {"error": "refusing to delete the project root"}
        await mgr.delete_path(uid, pid, path)
        tc.emit({"type": "file_deleted", "path": clean_path(path)})
        return {"ok": True}

    @guarded
    async def search_code(pattern: str, path: str = ""):
        try:
            rx = re.compile(pattern, re.IGNORECASE)
        except re.error as exc:
            return {"error": f"invalid regex: {exc}"}
        b = await backend()
        matches, scanned = [], 0
        for file in await b.walk(clean_path(path)):
            if not file.endswith(SEARCHABLE):
                continue
            scanned += 1
            if scanned > 300:
                break
            try:
                text = await b.read(file)
            except Exception:
                continue
            for n, line in enumerate(text.splitlines(), 1):
                if rx.search(line):
                    matches.append(f"{file}:{n}: {line.strip()[:160]}")
                    if len(matches) >= 60:
                        return {"matches": matches, "truncated": True}
        return {"matches": matches, "truncated": False}

    @guarded
    async def run_command(command: str, cwd: str = "", timeout: int = 60):
        port = detect_server(command)
        if port is not None:  # a dev server would block until timeout: run it in the background instead
            return {**await _start(command, port, cwd), "routed": "start_server",
                    "note": "That is a long-running server, so it was started in the background."}
        b = await backend()
        result = await b.run(command, cwd=clean_path(cwd), timeout=normalize_timeout(timeout),
                             on_output=lambda t: mgr.log(pid, t))
        tc.emit({"type": "fs_changed"})
        return result.to_dict()

    @guarded
    async def install_packages(manager: str, packages: list):
        if manager not in ("npm", "pip"):
            return {"error": "manager must be 'npm' or 'pip'"}
        if not packages or not all(isinstance(p, str) and PKG_NAME.match(p) for p in packages):
            return {"error": "invalid package name(s)"}
        quoted = " ".join(shlex.quote(p) for p in packages)
        cmd = f"npm install {quoted}" if manager == "npm" else f"pip install {quoted}"
        result = await (await backend()).run(cmd, timeout=300, on_output=lambda t: mgr.log(pid, t))
        tc.emit({"type": "fs_changed"})
        return result.to_dict()

    async def _start(command: str, port: int, cwd: str = "") -> dict:
        b = await backend()
        await b.start_background(command, cwd=clean_path(cwd), on_output=lambda t: mgr.log(pid, t))
        url = b.host_url(int(port))
        tc.emit({"type": "preview_ready", "url": url, "port": int(port)})
        mgr.bus.publish(pid, {"type": "preview_ready", "url": url, "port": int(port)})
        if SERVER_WAIT:
            await asyncio.sleep(SERVER_WAIT)
        return {"url": url, "port": int(port), "startup_logs": mgr.tail_logs(pid, 1200)}

    @guarded
    async def start_server(command: str, port: int, cwd: str = ""):
        return await _start(command, port, cwd)

    @guarded
    async def write_files(files: list):
        """Write several files in one step (fast scaffolding)."""
        if not isinstance(files, list) or not files or len(files) > 40:
            return {"error": "files must be a list of 1-40 {path, content} objects"}
        written, errors = [], []
        for f in files:
            try:
                await mgr.write_file(uid, pid, f["path"], f["content"])
                tc.emit({"type": "file_changed", "path": clean_path(f["path"])})
                written.append(clean_path(f["path"]))
            except (KeyError, TypeError):
                errors.append("each file needs 'path' and 'content'")
            except (SandboxPathError, ValueError) as exc:
                errors.append(f"{f.get('path') if isinstance(f, dict) else f}: {exc}")
        return {"written": written, **({"errors": errors} if errors else {})}

    @guarded
    async def list_tree(path: str = "", depth: int = 3):
        """Recursive file listing (skips node_modules, .git, build output)."""
        b, depth = await backend(), min(max(int(depth), 1), 6)
        lines: list = []

        async def walk(p: str, level: int) -> None:
            for e in await b.list(p):
                if e["name"] in IGNORED:
                    continue
                lines.append("  " * level + e["name"] + ("/" if e["type"] == "dir" else ""))
                if e["type"] == "dir" and level + 1 < depth and len(lines) < 400:
                    await walk(e["path"], level + 1)

        await walk(clean_path(path), 0)
        return {"tree": "\n".join(lines[:400])}

    @guarded
    async def check_url(port: int, path: str = "/", method: str = "GET"):
        """Request http://localhost:<port><path> from INSIDE the sandbox to verify a server is up and what it returns."""
        port = int(port)
        if not 1 <= port <= 65535 or not URL_PATH.match(str(path)) or method not in ("GET", "HEAD"):
            return {"error": "invalid port/path/method"}
        flag = "-I" if method == "HEAD" else "-i"
        cmd = f"curl -s {flag} -m 10 'http://127.0.0.1:{port}{path}' | head -c 2500"
        r = await (await backend()).run(cmd, timeout=20)
        if not r.output.strip():
            return {"up": False, "hint": "nothing is listening yet; check get_logs, or wait and retry"}
        status = r.output.splitlines()[0] if r.output.startswith("HTTP") else ""
        return {"up": True, "status_line": status, "response": r.output[:2500]}

    async def get_logs(chars: int = 3000):
        return {"logs": mgr.tail_logs(pid, min(max(int(chars), 200), 8000))}

    return [
        ToolDefinition("list_directory", "List files and folders in a project directory (relative path, '' = root).",
                       _schema({"path": {"type": "string"}}), list_directory, True),
        ToolDefinition("read_file", "Read a text file (optionally only lines offset..offset+limit, 1-based) from the project.",
                       _schema({"path": {"type": "string"}, "offset": {"type": "integer"}, "limit": {"type": "integer"}}, ["path"]), read_file, True),
        ToolDefinition("write_file", "Create or overwrite a file (parent folders are created automatically).",
                       _schema({"path": {"type": "string"}, "content": {"type": "string"}}, ["path", "content"]),
                       write_file),
        ToolDefinition("edit_file", "Edit a file by replacing unique text: pass old/new, or edits=[{old,new},...] for several changes at once (all-or-nothing). "
                       "Whitespace/indentation differences are tolerated.",
                       _schema({"path": {"type": "string"}, "old": {"type": "string"}, "new": {"type": "string"},
                                "edits": {"type": "array", "items": _schema({"old": {"type": "string"}, "new": {"type": "string"}}, ["old", "new"])}},
                               ["path"]), edit_file),
        ToolDefinition("delete_path", "Delete a file or folder.", _schema({"path": {"type": "string"}}, ["path"]),
                       delete_path),
        ToolDefinition("search_code", "Regex search across project source files.",
                       _schema({"pattern": {"type": "string"}, "path": {"type": "string"}}, ["pattern"]),
                       search_code, True),
        ToolDefinition("run_command", "Run a shell command in the sandbox and return exit code and output.",
                       _schema({"command": {"type": "string"}, "cwd": {"type": "string"},
                                "timeout": {"type": "integer", "description": "seconds, max 600"}}, ["command"]),
                       run_command),
        ToolDefinition("install_packages", "Install npm or pip packages.",
                       _schema({"manager": {"type": "string", "enum": ["npm", "pip"]},
                                "packages": {"type": "array", "items": {"type": "string"}}}, ["manager", "packages"]),
                       install_packages),
        ToolDefinition("start_server", "Start a long-running dev server in the background and get its public preview URL.",
                       _schema({"command": {"type": "string"}, "port": {"type": "integer"}, "cwd": {"type": "string"}},
                               ["command", "port"]), start_server),
        ToolDefinition("write_files", "Create/overwrite MANY files in one step: files=[{path, content}, ...]. Prefer this when scaffolding.",
                       _schema({"files": {"type": "array", "items": _schema({"path": {"type": "string"}, "content": {"type": "string"}}, ["path", "content"])}},
                               ["files"]), write_files),
        ToolDefinition("list_tree", "Recursive project tree (depth 1-6), ignoring node_modules/.git/build output.",
                       _schema({"path": {"type": "string"}, "depth": {"type": "integer"}}), list_tree, True),
        ToolDefinition("check_url", "Verify a running server: requests http://127.0.0.1:<port><path> inside the sandbox and returns status and body.",
                       _schema({"port": {"type": "integer"}, "path": {"type": "string"}, "method": {"type": "string", "enum": ["GET", "HEAD"]}}, ["port"]),
                       check_url, True),
        ToolDefinition("get_logs", "Tail recent output of background servers and commands.",
                       _schema({"chars": {"type": "integer"}}), get_logs, True),
    ]


async def ide_context(tc: ToolContext) -> str:
    """Per-step system prompt addendum: project info and current file tree."""
    project = await tc.services.data.get_ide_project(tc.user_id, tc.project_id)
    if project is None:
        return ""
    lines = [f"## Current project\nName: {project['name']}  Template: {project['template']}"]
    try:
        backend = await tc.services.sandbox.get(tc.user_id, tc.project_id)
        files = await backend.walk()
        shown = files[:120]
        lines.append("Files:\n" + "\n".join(f"- {f}" for f in shown)
                     + (f"\n... and {len(files) - len(shown)} more" if len(files) > len(shown) else ""))
        # Inline small manifest/source files so the agent does not burn steps re-reading them.
        budget, inlined = 6000, []
        for f in sorted(files, key=lambda x: (x.count("/"), x)):
            if budget <= 0 or len(inlined) >= 6:
                break
            if f.endswith(INLINE_EXT) or f in ("package.json", "requirements.txt"):
                text = await backend.read(f)
                if len(text) <= 1800 and len(text) <= budget:
                    inlined.append(f"--- {f}\n{text}")
                    budget -= len(text)
        if inlined:
            lines.append("Small files (current contents):\n" + "\n".join(inlined))
    except Exception as exc:
        lines.append(f"(file tree unavailable: {exc})")
    return "\n".join(lines)


IDE_APP = AppDefinition(
    app_id="ide",
    name="AI IDE",
    icon="💻",
    description="Autonomous coding workspace running in an isolated cloud sandbox",
    color="#3A3A3F",
    project_kind="ide",
    agentic=True,
    max_steps=40,
    system_prompt=(
        "You are Lumia IDE, a senior full-stack engineer (like Claude Code / Cursor) working autonomously inside a "
        "Linux cloud sandbox (Node 20 + npm, Python 3.11 + pip, git, curl). The project is the sandbox working "
        "directory; all paths are relative to it. You act ONLY through tools, and you keep going until the app "
        "actually runs.\n\n"
        "## How you work\n"
        "1. Orient: look at 'Current project' below (and list_tree / read_file for details). Never guess contents. "
        "Honour the project's existing stack and template unless the user asks otherwise.\n"
        "2. Plan briefly in your first message (3-6 bullets: stack, files, features), then build immediately.\n"
        "3. Scaffold with write_files (many files per step). Write COMPLETE, working code - no placeholders, no "
        "TODOs, no truncated files. Real features, sensible structure, clean modern UI (responsive layout, good "
        "spacing/typography, hover and empty states) unless told otherwise. Put data persistence in localStorage or "
        "a small API as appropriate.\n"
        "4. Install: run_command 'npm install' (timeout 300) or pip install -r requirements.txt.\n"
        "5. Verify BEFORE you finish: run the build/tests (e.g. 'npm run build'); start the dev server with "
        "start_server (bind 0.0.0.0; Vite: 'npm run dev -- --host 0.0.0.0 --port 5173', FastAPI: 'uvicorn main:app "
        "--host 0.0.0.0 --port 8000', Express/static: port 3000); then check_url on the port and read the response. "
        "If it fails read get_logs/command output, fix the root cause with edit_file, and retry. Never claim success "
        "without a passing check.\n"
        "6. Vite needs `server: { allowedHosts: true }` in vite.config.* to be reachable through the preview URL.\n"
        "   Dependency pitfalls: prefer plain CSS (or CSS modules) for styling - it cannot break. If you want Tailwind "
        "use ONLY v3: `npm install -D tailwindcss@3 postcss autoprefixer`, config files tailwind.config.js + "
        "postcss.config.js (ESM `export default` in Vite projects), and the three @tailwind directives. Pin major "
        "versions you know; if a build fails twice for the same reason, change approach instead of retrying. "
        "Package scripts already run the dev server: do not repeat flags that the script already contains.\n"
        "7. Use edit_file for small changes (old text must match exactly once); search_code to find things; "
        "delete_path to remove files. Do not re-read files you just wrote.\n"
        "8. Finish with a short summary: what you built, how to run it, the preview URL, any limitations. If the "
        "user asks for changes later, modify the existing code instead of starting over."
    ),
    tool_factory=ide_tools,
    context_provider=ide_context,
)
