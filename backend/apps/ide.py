"""AI IDE app: an autonomous coding agent (think -> act -> observe -> repeat) working inside the project's E2B sandbox."""
from __future__ import annotations

import asyncio
import base64
import functools
import json
import re
import shlex
import logging
import uuid

from apps import ide_support as sup
from apps.ide_prompt import SYSTEM_PROMPT
from apps.ide_scaffolds import KITS, build_theme
from runtime import gitops
from runtime.codeedit import apply_edit, detect_server, normalize_timeout
from runtime.registry import AppDefinition
from runtime.sandbox import IGNORED, SNAPSHOT_MAX_BYTES, SandboxPathError, SandboxUnavailable, clean_path
from runtime.tools import ToolContext, ToolDefinition

logger = logging.getLogger(__name__)

SEARCHABLE = (".py", ".ts", ".tsx", ".js", ".jsx", ".mjs", ".json", ".md", ".css", ".html", ".txt", ".yml", ".yaml",
              ".toml", ".sh", ".sql", ".vue", ".svelte")
SERVER_WAIT = 12.0  # max seconds to wait for a freshly started server to answer (tests set 0 to skip the probe)
MAX_READ_CHARS = 24_000  # one read_file result; bigger files are read in line ranges
URL_PATH = re.compile(r"^/[A-Za-z0-9._~/%?&=#:@!$()*+,;-]*$")  # no quotes/spaces: safe inside a shell string
PKG_NAME = re.compile(r"^[A-Za-z0-9@/._~=<>^*-]+$")
NOT_VERIFICATION = re.compile(r"^\s*((npm|pnpm|yarn|bun|pip3?|uv)\s+(i|install|add|ci)\b|(ls|cat|echo|mkdir|cd|pwd|rm|mv|cp|touch|head|tail|find|grep|rg|sleep)\b)")
NOTES_FILE = ".lumia/AGENTS.md"  # project notes the agent keeps (read into context every turn)
LEGACY_NOTES = "LUMIA.md"
PLAN_FILE = ".lumia/plan.md"
AGENT_FILES = (NOTES_FILE, LEGACY_NOTES, PLAN_FILE)  # exempt from the per-file churn limit
CHECK_TIMEOUT = 240
MAX_TOUCHES = 7  # changes to one file per turn before the agent is told to stop
CODE_EXT = (".html", ".htm", ".css", ".scss", ".js", ".mjs", ".cjs", ".jsx", ".ts", ".tsx", ".py", ".vue", ".svelte", ".sh", ".sql")
PRUNE = " -o ".join(f"-name {d}" for d in sorted(IGNORED))

# One round trip that describes the project: tree, manifests, dependency state, listening ports, project notes.
PROBE = (
    "echo '##TREE'; find . -maxdepth 3 \\( " + PRUNE + " \\) -prune -o -printf '%y %P\\n' 2>/dev/null | sort -k2 | head -160; "
    "echo '##PKG'; [ -f package.json ] && head -c 1800 package.json; "
    "echo; echo '##REQ'; [ -f requirements.txt ] && head -c 500 requirements.txt; "
    "echo '##DEPS'; if [ -f package.json ]; then [ -d node_modules ] && echo installed || echo missing; fi; "
    "echo '##PORTS'; ss -ltn 2>/dev/null | awk 'NR>1{print $4}' | grep -oE '[0-9]+$' | sort -un | tr '\\n' ' '; "
    "echo; echo '##NOTES'; if [ -f " + NOTES_FILE + " ]; then head -c 3000 " + NOTES_FILE + "; elif [ -f " + LEGACY_NOTES + " ]; then head -c 3000 " + LEGACY_NOTES + "; fi; "
    "echo '##PLAN'; [ -f " + PLAN_FILE + " ] && head -c 1500 " + PLAN_FILE + "; true"  # exit 0 even without notes
)
SYSTEM_PORTS = {22, 111, 49982, 49983}

# Runs inside the sandbox (python3 + baked-in Playwright): loads the page at desktop and phone size and reports problems.
VERIFY_SCRIPT = r'''
import json, sys
from playwright.sync_api import sync_playwright
url = sys.argv[1]
report = {"url": url}
with sync_playwright() as p:
    browser = p.chromium.launch(args=["--no-sandbox"])
    for name, size in (("desktop", {"width": 1280, "height": 800}), ("mobile", {"width": 390, "height": 844})):
        page = browser.new_page(viewport=size)
        errors, bad = [], []
        page.on("console", lambda m: errors.append(m.text[:200]) if m.type == "error" else None)
        page.on("pageerror", lambda e: errors.append(str(e)[:200]))
        page.on("response", lambda r: bad.append("%s %s" % (r.status, r.url[-90:])) if r.status >= 400 else None)
        page.on("requestfailed", lambda r: bad.append("failed " + r.url[-90:]))
        status = None
        try:
            resp = page.goto(url, wait_until="load", timeout=20000)
            status = resp.status if resp else None
            page.wait_for_timeout(500)
            height = page.evaluate("document.documentElement.scrollHeight")
            for y in range(0, min(height, 12000), 500):  # scroll through so reveal-on-scroll content gets its chance
                page.evaluate("window.scrollTo(0, %d)" % y)
                page.wait_for_timeout(60)
            page.evaluate("window.scrollTo(0, 0)")
            page.wait_for_timeout(700)
            info = page.evaluate("""() => ({title: document.title, h1: (document.querySelector('h1') || {}).innerText || '',
                chars: document.body.innerText.length, sample: document.body.innerText.slice(0, 400).replace(/\\s+/g, ' '),
                overflow_x: document.documentElement.scrollWidth > window.innerWidth + 1,
                broken_images: [...document.images].filter(i => !i.complete || !i.naturalWidth).length,
                sections: document.querySelectorAll('section, article, .slide').length,
                hidden_blocks: [...document.querySelectorAll('section, article, main > div, h2, h3, p, li')].filter(e => { const r = e.getBoundingClientRect(), c = getComputedStyle(e);
                    return e.innerText.trim().length > 20 && r.width > 0 && r.height > 0 && (parseFloat(c.opacity) < 0.05 || c.visibility === 'hidden'); }).length,
                design: (() => {
                    const first = el => (getComputedStyle(el).fontFamily.split(',')[0] || '').replace(/["']/g, '').trim();
                    const generic = ['system-ui', '-apple-system', 'sans-serif', 'serif', 'Arial', 'Helvetica', 'Times New Roman', 'Segoe UI', 'Roboto', 'monospace', 'ui-sans-serif', 'Georgia', ''];
                    const loaded = [...document.fonts].filter(f => f.status === 'loaded').length;
                    const secs = [...document.querySelectorAll('body > section, main > section, body > main > *, .slide')].filter(e => e.offsetHeight > 150);
                    const sig = e => { const k = e.querySelector(':scope > .container, :scope > div') || e, c = getComputedStyle(k);
                        return c.display + '|' + c.gridTemplateColumns.split(' ').length + '|' + getComputedStyle(e).textAlign; };
                    const visuals = [...document.querySelectorAll('svg, img, canvas, video')].filter(e => { const r = e.getBoundingClientRect(); return r.width >= 160 && r.height >= 120; }).length;
                    const raw = [...document.querySelectorAll('button, input, select, textarea')].filter(e => { const c = getComputedStyle(e);
                        return c.backgroundColor === 'rgb(239, 239, 239)' || (c.borderTopStyle === 'inset' && c.borderTopWidth !== '0px'); }).length;
                    return {body_font: first(document.body), heading_font: first(document.querySelector('h1, h2') || document.body), web_fonts: loaded,
                            generic_body: generic.includes(first(document.body)) && loaded === 0, sections: secs.length,
                            layouts: new Set(secs.map(sig)).size, visuals: visuals, raw_controls: raw,
                            has_kit: [...document.styleSheets].some(x => /(^|\/)(styles|deck)\.css/.test(x.href || '')),
                            kit_parts: document.querySelectorAll('.hero, .stats, .split, .bento, .steps, .quotes, .plans, .faq, .cta, .footer, .marquee, .cols, .bullets, .card, .bars').length};
                })()})""")
        except Exception as exc:
            info = {"load_error": str(exc)[:300]}
        info.update(status=status, console_errors=errors[:5], bad_requests=bad[:5])
        report[name] = info if name == "desktop" else {k: info.get(k) for k in ("overflow_x", "console_errors", "load_error") if info.get(k)}
        page.close()
    browser.close()
print(json.dumps(report))
'''


def _as_list(value):
    """Some models send an array argument as a JSON-encoded string: accept both."""
    if isinstance(value, str):
        try:
            return json.loads(value)
        except ValueError:
            return value
    return value


def _schema(props: dict, required: list | None = None) -> dict:
    return {"type": "object", "properties": props, "required": required or []}


def _parse_tree(output: str, depth: int, limit: int = 400) -> str:
    """'d src' / 'f src/a.js' lines (find -printf '%y %P') -> an indented tree."""
    lines = []
    for raw in output.splitlines():
        kind, _, rel = raw.partition(" ")
        if kind not in ("d", "f", "l") or not rel or rel.count("/") >= depth:
            continue
        name = rel.rsplit("/", 1)[-1]
        lines.append("  " * rel.count("/") + name + ("/" if kind == "d" else ""))
    return "\n".join(lines[:limit])


def ide_tools(tc: ToolContext) -> list:
    mgr = tc.services.sandbox
    uid, pid = tc.user_id, tc.project_id
    state = tc.cache.setdefault("ide", {"wrote": False, "verified": False, "ok": None, "touches": {}, "edit_fails": {},
                                        "design_flags": [], "flags_reminded": False,
                                        "versions": {}, "written": {}, "plan": None})

    def over_limit(path: str) -> dict | None:
        p = clean_path(path)
        if p not in AGENT_FILES and state["touches"].get(p, 0) >= MAX_TOUCHES:
            return {"error": f"{p} was already changed {MAX_TOUCHES} times this turn. Stop here: summarise what is done and what is left, "
                             "and let the user ask for the rest in a follow-up."}
        return None

    def churn(path: str) -> dict:
        """Count changes per file this turn; past 3 tell the model to stop patching (the 'edits the same file again and again' loop)."""
        p = clean_path(path)
        n = state["touches"][p] = state["touches"].get(p, 0) + 1
        if n >= 4 and p not in AGENT_FILES:
            return {"warning": f"{p} has been changed {n} times this turn. Stop patching it: make one complete rewrite with write_file, or move on."}
        return {}

    async def backend():
        return await mgr.get(uid, pid)

    async def starter_text(path: str) -> str | None:
        """Original text of an untouched launcher starter file (overwriting those needs no prior read)."""
        if "starter" not in state:
            from runtime.sandbox import TEMPLATES
            project = await tc.services.data.get_ide_project(uid, pid)
            state["starter"] = TEMPLATES.get((project or {}).get("template", ""), {})
        return state["starter"].get(path)

    def note_written(path: str, text: str) -> None:
        v = sup.version_of(text)
        state["versions"][path] = v
        state["written"][path] = {"bytes": len(text.encode("utf-8")), "v": v}

    async def stale_check(b, path: str, *, require_read: bool) -> tuple:
        """(current text or None, conflict error or None). The stale-edit guard: changing a file the agent never read,
        or that changed since it read it, is refused so it cannot clobber work it has not seen."""
        try:
            current = await b.read(path)
        except FileNotFoundError:
            return None, None
        seen = state["versions"].get(path)
        if seen is None:
            if require_read and current.strip() and current != await starter_text(path):
                return current, sup.conflict(path, "already exists and you have not read it in this turn")
        elif seen != sup.version_of(current):
            return current, sup.conflict(path, "changed since you last read or wrote it (a command, the user, or another tool edited it)")
        return current, None

    async def commit(b, path: str, text: str, existed: bool) -> None:
        """Write a file. Overwrites go through a temp file + mv (atomic on POSIX), so a crash never leaves half a file."""
        path = clean_path(path)
        if existed and b.posix:
            tmp = (path.rsplit("/", 1)[0] + "/" if "/" in path else "") + f".{uuid.uuid4().hex[:8]}.lumia-tmp"
            try:
                await b.write(tmp, text)
                r = await b.run(f"mv -f {shlex.quote(tmp)} {shlex.quote(path)}", timeout=20)
                if r.exit_code == 0:
                    if len(text.encode("utf-8")) <= SNAPSHOT_MAX_BYTES:
                        await mgr.data.upsert_snapshot(pid, path, text)
                    mgr.bus.publish(pid, {"type": "file_changed", "path": path})
                    note_written(path, text)
                    return
            except Exception:
                pass
            try:
                await b.remove(tmp)
            except Exception:
                pass
        await mgr.write_file(uid, pid, path, text)
        note_written(path, text)

    def guarded(fn):
        """Tool errors become {'error': ...} results the model can react to."""
        async def wrapper(**kwargs):
            try:
                return await fn(**kwargs)
            except (SandboxPathError, FileNotFoundError, PermissionError, SandboxUnavailable, ValueError) as exc:
                return {"error": str(exc) or exc.__class__.__name__}
        return functools.wraps(fn)(wrapper)

    def wrote(path: str = "") -> None:
        if clean_path(path).lower().endswith(CODE_EXT):  # notes, text and config edits need no verification
            state.update(wrote=True, verified=False, ok=None)
            if clean_path(path).lower().endswith((".html", ".htm", ".css", ".jsx", ".tsx", ".vue", ".svelte")):
                state["ui"] = True

    def verified(ok: bool) -> None:
        if state["wrote"]:
            state.update(verified=True, ok=ok)

    @guarded
    async def list_directory(path: str = ""):
        entries = await (await backend()).list(clean_path(path))
        return [{"name": e["name"], "path": e["path"], "type": e["type"], "size": e["size"]}
                for e in entries if e["name"] not in IGNORED]

    @guarded
    async def read_file(path: str, offset: int = 0, limit: int = 0):
        """Whole file (capped), or lines [offset, offset+limit) (1-based offset) with line info for big files."""
        path = clean_path(path)
        text = await (await backend()).read(path)
        state["versions"][path] = sup.version_of(text)  # what the agent has now seen (whole file, even for a range read)
        if not offset and not limit:
            if len(text) <= MAX_READ_CHARS:
                return {"path": path, "content": text}
            total = text.count("\n") + 1
            return {"path": path, "content": text[:MAX_READ_CHARS], "truncated": True, "total_lines": total,
                    "hint": f"File is {len(text)} chars; this is the start. Use offset/limit to read other line ranges."}
        lines = text.split("\n")
        start = max(int(offset or 1), 1) - 1
        end = len(lines) if not limit else min(start + max(int(limit), 1), len(lines))
        return {"path": path, "start_line": start + 1, "end_line": end, "total_lines": len(lines),
                "content": "\n".join(lines[start:end])[:MAX_READ_CHARS]}

    @guarded
    async def write_file(path: str, content: str):
        if (stop := over_limit(path)):
            return stop
        b = await backend()
        current, bad = await stale_check(b, clean_path(path), require_read=True)
        if bad:
            return bad
        await commit(b, path, content, current is not None)
        wrote(path)
        tc.emit({"type": "file_changed", "path": clean_path(path)})
        return {"ok": True, "path": clean_path(path), "bytes": len(content.encode("utf-8")), **churn(path)}

    @guarded
    async def edit_file(path: str, old: str = "", new: str = "", edits: list | None = None):
        """One edit (old/new) or several at once (edits=[{old,new},...], applied in order, all-or-nothing)."""
        if (stop := over_limit(path)):
            return stop
        edits = _as_list(edits)
        batch = edits if edits else [{"old": old, "new": new}]
        if not isinstance(batch, list) or len(batch) > 30 or not all(isinstance(e, dict) for e in batch):
            return {"error": "edits must be a list of up to 30 {old, new} objects"}
        b = await backend()
        text, bad = await stale_check(b, clean_path(path), require_read=False)
        if bad:
            return bad
        if text is None:
            raise FileNotFoundError(clean_path(path))
        for n, e in enumerate(batch, 1):
            text, err = apply_edit(text, str(e.get("old", "")), str(e.get("new", "")))
            if err:
                fails = state["edit_fails"][clean_path(path)] = state["edit_fails"].get(clean_path(path), 0) + 1
                more = (" You are patching from memory. read_file the exact lines first, or rewrite the whole file with write_file."
                        if fails >= 2 else "")
                return {"error": f"edit {n}/{len(batch)}: {err}{more}", "applied": 0}
        await commit(b, path, text, True)
        wrote(path)
        tc.emit({"type": "file_changed", "path": clean_path(path)})
        return {"ok": True, "path": clean_path(path), "edits": len(batch), **churn(path)}

    @guarded
    async def delete_path(path: str):
        if not clean_path(path):
            return {"error": "refusing to delete the project root"}
        await mgr.delete_path(uid, pid, path)
        wrote(path)
        tc.emit({"type": "file_deleted", "path": clean_path(path)})
        return {"ok": True}

    @guarded
    async def search_code(pattern: str, path: str = ""):
        try:
            rx = re.compile(pattern, re.IGNORECASE)
        except re.error as exc:
            return {"error": f"invalid regex: {exc}"}
        b, base = await backend(), clean_path(path)
        # ripgrep searches the whole tree in one round trip; the Python scan below is the fallback (no rg / no POSIX shell)
        ignores = " ".join(f"-g {shlex.quote('!' + d)}" for d in sorted(IGNORED))
        r = b.posix and await b.run(f"set -o pipefail; rg -n --no-heading -i --max-columns 160 -m 8 {ignores} -e {shlex.quote(pattern)} "
                        f"{shlex.quote(base or '.')} | head -61", timeout=30)
        if r and r.exit_code in (0, 1, 141):  # 1 = no match, 141 = head closed the pipe early; anything else: rg missing/odd regex
            rows = [ln.removeprefix("./")[:200] for ln in r.output.splitlines() if ln.strip()]
            return {"matches": rows[:60], "truncated": len(rows) > 60}
        matches, scanned = [], 0
        for file in await b.walk(base):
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
        if not NOT_VERIFICATION.match(command):
            verified(result.exit_code == 0)
        return result.to_dict()

    @guarded
    async def install_packages(manager: str, packages: list):
        if manager not in ("npm", "pip"):
            return {"error": "manager must be 'npm' or 'pip'"}
        if not packages or not all(isinstance(p, str) and PKG_NAME.match(p) for p in packages):
            return {"error": "invalid package name(s)"}
        quoted = " ".join(shlex.quote(p) for p in packages)
        cmd = f"npm install --no-audit --no-fund {quoted}" if manager == "npm" else f"pip install -q {quoted}"
        result = await (await backend()).run(cmd, timeout=300, on_output=lambda t: mgr.log(pid, t))
        tc.emit({"type": "fs_changed"})
        return result.to_dict()

    async def _listening(b, port: int, wait: float) -> bool:
        """Poll http://127.0.0.1:<port> inside the sandbox (one round trip) until it answers or ``wait`` seconds pass."""
        tries = max(1, int(wait * 2))
        r = await b.run(f"for i in $(seq 1 {tries}); do curl -s -o /dev/null -m 1 http://127.0.0.1:{int(port)}/ && echo up && break; sleep 0.5; done",
                        timeout=wait + 15)
        return "up" in r.output

    async def _start(command: str, port: int, cwd: str = "") -> dict:
        b, port = await backend(), int(port)
        if SERVER_WAIT and await _listening(b, port, 0.5):  # a stale server (old code) would answer instead of the new one
            await b.run(f"lsof -ti tcp:{port} -sTCP:LISTEN | xargs -r kill; sleep 0.4", timeout=15)
        await b.start_background(command, cwd=clean_path(cwd), on_output=lambda t: mgr.log(pid, t))
        url = b.host_url(port)
        tc.emit({"type": "preview_ready", "url": url, "port": port})
        mgr.bus.publish(pid, {"type": "preview_ready", "url": url, "port": port})
        if not SERVER_WAIT:
            return {"url": url, "port": port, "startup_logs": mgr.tail_logs(pid, 1200)}
        up = await _listening(b, port, SERVER_WAIT)
        verified(up)
        out = {"url": url, "port": port, "up": up}
        if not up:
            out["startup_logs"] = mgr.tail_logs(pid, 1500)
            out["hint"] = "not answering yet: read startup_logs, fix the cause (host 0.0.0.0, port, missing dependency) and start again"
        return out

    @guarded
    async def start_server(command: str, port: int, cwd: str = ""):
        return await _start(command, port, cwd)

    @guarded
    async def write_files(files: list):
        """Write several files in one step (concurrently): the fast way to scaffold."""
        files = _as_list(files)
        if not isinstance(files, list) or not files or len(files) > 40:
            return {"error": "files must be a list of 1-40 {path, content} objects"}
        valid, errors = [], []
        for f in files:
            try:
                path = clean_path(f["path"])
                if not path or not isinstance(f["content"], str):
                    raise ValueError("path and string content required")
                valid.append((path, f["content"]))
            except (KeyError, TypeError):
                errors.append("each file needs 'path' and 'content'")
            except (SandboxPathError, ValueError) as exc:
                errors.append(f"{f.get('path') if isinstance(f, dict) else f}: {exc}")
        b, ok = await backend(), []
        for path, content in valid:  # stale-edit guard: skip (and report) files that exist but were never read
            _, bad = await stale_check(b, path, require_read=True)
            if bad:
                errors.append(bad["error"])
            else:
                ok.append((path, content))
        written = await mgr.write_many(uid, pid, ok) if ok else []
        for path, content in ok:
            note_written(path, content)
        for path in written:
            wrote(path)
            tc.emit({"type": "file_changed", "path": path})
        return {"written": written, **({"errors": errors} if errors else {})}

    @guarded
    async def list_tree(path: str = "", depth: int = 3):
        """Recursive file listing (skips node_modules, .git, build output)."""
        b, depth, base = await backend(), min(max(int(depth), 1), 6), clean_path(path)
        r = b.posix and await b.run(f"find . -maxdepth {depth} \\( {PRUNE} \\) -prune -o -printf '%y %P\\n' 2>/dev/null | sort -k2 | head -500",
                                    cwd=base, timeout=30)
        tree = _parse_tree(r.output, depth) if r and r.exit_code == 0 else ""
        if tree:
            return {"tree": tree}
        lines: list = []

        async def walk(p: str, level: int) -> None:
            for e in await b.list(p):
                if e["name"] in IGNORED:
                    continue
                lines.append("  " * level + e["name"] + ("/" if e["type"] == "dir" else ""))
                if e["type"] == "dir" and level + 1 < depth and len(lines) < 400:
                    await walk(e["path"], level + 1)

        await walk(base, 0)
        return {"tree": "\n".join(lines[:400])}

    @guarded
    async def check_url(port: int, path: str = "/", method: str = "GET"):
        """Request http://localhost:<port><path> from INSIDE the sandbox to verify a server is up and what it returns."""
        port = int(port)
        if not 1 <= port <= 65535 or not URL_PATH.match(str(path)) or method not in ("GET", "HEAD"):
            return {"error": "invalid port/path/method"}
        flag = "-I" if method == "HEAD" else "-i"
        cmd = f"curl -s {flag} -m 10 'http://127.0.0.1:{port}{path}' | head -c 2000"
        r = await (await backend()).run(cmd, timeout=20)
        if not r.output.strip():
            verified(False)
            return {"up": False, "hint": "nothing is listening yet; check get_logs, or wait and retry"}
        status = r.output.splitlines()[0] if r.output.startswith("HTTP") else ""
        verified(" 2" in status or " 3" in status)
        return {"up": True, "status_line": status, "response": r.output[:2000]}

    @guarded
    async def verify_page(port: int, path: str = "/"):
        """Open the running page in headless Chromium (desktop + phone) and report errors, overflow and visible text."""
        port = int(port)
        if not 1 <= port <= 65535 or not URL_PATH.match(str(path)):
            return {"error": "invalid port/path"}
        script = base64.b64encode(VERIFY_SCRIPT.encode()).decode()
        r = await (await backend()).run(f"echo {script} | base64 -d | python3 - 'http://127.0.0.1:{port}{path}'", timeout=75)
        try:
            report = json.loads(r.output.strip().splitlines()[-1])
        except (ValueError, IndexError):
            verified(False)
            return {"error": "browser check failed", "output": r.output[-800:] or r.error}
        d = report.get("desktop", {})
        problems = [k for k, bad in (("load_error", d.get("load_error")), ("console_errors", d.get("console_errors")),
                                     ("bad_requests", d.get("bad_requests")), ("broken_images", d.get("broken_images")),
                                     ("desktop_overflow_x", d.get("overflow_x")), ("invisible_content_blocks", d.get("hidden_blocks")), ("empty_page", d.get("chars") == 0),
                                     ("mobile_overflow_x", report.get("mobile", {}).get("overflow_x")),
                                     ("mobile_console_errors", report.get("mobile", {}).get("console_errors"))) if bad]
        verified(not problems)
        g = d.get("design") or {}
        flags = []
        if g.get("generic_body"):
            flags.append("default_fonts: no web font loaded, the page uses system fonts. Link two Google Fonts and set them in theme.css")
        if g.get("sections", 0) >= 3 and g.get("visuals", 0) < 2:
            flags.append("no_visuals: fewer than 2 large images/illustrations. Add inline SVG art tied to the subject (hero, one split row)")
        if g.get("sections", 0) >= 4 and g.get("layouts", 9) <= 2:
            flags.append("flat_layout: nearly every section has the same layout. Use split rows, a bento grid, steps, or a full-bleed band")
        if g.get("has_kit") and g.get("kit_parts", 9) < 4:
            flags.append("kit_ignored: the page barely uses the kit's classes (.hero .split .bento .stats .steps .quotes .plans .faq .cta .footer). Rebuild index.html with them instead of custom CSS")
        if g.get("raw_controls"):
            flags.append("default_controls: %d form control(s) still have browser-default styling" % g["raw_controls"])
        state["audits"] = state.get("audits", 0) + 1
        flags = flags if state["audits"] <= 2 else []  # report design problems twice at most: chasing them forever is the loop to avoid
        state["design_flags"] = flags
        return {**report, "problems": problems or "none", **({"design_flags": flags} if flags else {})}

    @guarded
    async def scaffold(kind: str, theme: dict | None = None):
        """Drop a ready-made starter into the project: a design-system kit (landing, deck) or a framework template."""
        from runtime.sandbox import TEMPLATES
        b = await backend()
        if kind in KITS:
            files, guide = KITS[kind]
            try:
                await b.read(next(iter(files)))
                return {"error": f"the {kind} kit is already in this project: edit its files instead"}
            except FileNotFoundError:
                pass
            for old in TEMPLATES["static-html"]:  # the untouched launcher starter is replaced by the kit
                try:
                    if (await b.read(old)) == TEMPLATES["static-html"][old] and old not in files:
                        await mgr.delete_path(uid, pid, old)
                except FileNotFoundError:
                    pass
            theme = _as_list(theme)
            kit = {**files, "theme.css": build_theme(kind, theme if isinstance(theme, dict) else None)}
            written = await mgr.write_many(uid, pid, list(kit.items()))
            for path, content in kit.items():
                note_written(clean_path(path), content)
            for path in written:
                tc.emit({"type": "file_changed", "path": path})
            return {"written": written, "next": guide}
        frameworks = {"react": "vite-react-ts", "next": "next-modern", "fastapi": "fastapi-modern"}
        if kind not in frameworks:
            return {"error": f"kind must be one of: {', '.join([*KITS, *frameworks])}"}
        existing = set(await b.walk())
        files = [(p, c) for p, c in TEMPLATES[frameworks[kind]].items() if p not in existing]
        written = await mgr.write_many(uid, pid, files)
        for path, content in files:
            note_written(clean_path(path), content)
        for path in written:
            tc.emit({"type": "file_changed", "path": path})
        return {"written": written, "next": "Template written. Run the install command from its README/package.json, then build your features on top of it."}

    async def get_logs(chars: int = 3000):
        return {"logs": mgr.tail_logs(pid, min(max(int(chars), 200), 8000))}

    async def todo_write(todos: list):
        """Replace the task list. Shown to the user as live progress; keeps the plan in context without prose."""
        todos = _as_list(todos)
        if not isinstance(todos, list) or len(todos) > 20:
            return {"error": "todos must be a list of up to 20 {content, status} objects"}
        items = []
        for t in todos:
            if isinstance(t, str):
                t = {"content": t}
            if not isinstance(t, dict) or not str(t.get("content", "")).strip():
                return {"error": "each todo needs non-empty 'content'"}
            status = t.get("status") if t.get("status") in ("pending", "in_progress", "completed") else "pending"
            items.append({"content": str(t["content"]).strip()[:160], "status": status})
        state["todos"] = items
        tc.emit({"type": "todos", "todos": items})
        return {"ok": True, "open": sum(i["status"] != "completed" for i in items)}

    async def update_plan(plan: list, explanation: str = ""):
        """Record the plan for this task (steps with status). Persisted to .lumia/plan.md so it survives turns and compaction."""
        plan = _as_list(plan)
        if not isinstance(plan, list) or not plan or len(plan) > 12:
            return {"error": "plan must be a list of 1-12 {step, status} objects"}
        steps = []
        for item in plan:
            if isinstance(item, str):
                item = {"step": item}
            if not isinstance(item, dict) or not str(item.get("step", "")).strip():
                return {"error": "each plan item needs a non-empty 'step'"}
            status = item.get("status") if item.get("status") in ("pending", "in_progress", "completed") else "pending"
            steps.append({"step": str(item["step"]).strip()[:200], "status": status})
        if sum(x["status"] == "in_progress" for x in steps) > 1:
            return {"error": "at most one step may be in_progress"}
        state["plan"] = {"steps": steps, "explanation": str(explanation or "")[:400]}
        tc.emit({"type": "plan", "steps": steps, "explanation": state["plan"]["explanation"]})
        persisted = False
        if tc.session.meta.get("permissions", "workspace-write") != "read-only":
            mark = {"pending": "[ ]", "in_progress": "[~]", "completed": "[x]"}
            body = "# Plan\n" + (f"{state['plan']['explanation']}\n\n" if explanation else "\n") + "\n".join(f"- {mark[x['status']]} {x['step']}" for x in steps) + "\n"
            try:
                await mgr.write_file(uid, pid, PLAN_FILE, body)
                persisted = True
            except Exception:
                pass
        return {"ok": True, "open": sum(x["status"] != "completed" for x in steps), "saved": persisted}

    @guarded
    async def run_checks(checks: list | None = None, detect_only: bool = False):
        """Detect and run the project's typecheck / lint / test (and optionally build) commands."""
        b = await backend()
        files = await b.walk()
        manifests = {}
        for name in ("package.json", "pyproject.toml"):
            try:
                manifests[name] = await b.read(name)
            except FileNotFoundError:
                manifests[name] = ""
        found = sup.detect_checks(files, manifests["package.json"], manifests["pyproject.toml"])
        wanted = _as_list(checks)
        wanted = [str(w).lower() for w in wanted] if isinstance(wanted, list) and wanted else ["typecheck", "lint", "test"]
        chosen = [c for c in found if c["name"] in wanted]
        if detect_only or not chosen:
            return {"detected": found, "hint": ("nothing to run: no typecheck/lint/test setup found. Verify with run_command or "
                                                "start_server + verify_page instead" if not found else "pass checks=[...] to run them")}
        if manifests["package.json"]:
            try:
                if not any(e["name"] == "node_modules" for e in await b.list("")):
                    return {"error": "dependencies are not installed: run `npm install` first", "detected": found}
            except Exception:
                pass
        results = []
        for c in chosen:
            r = await b.run(c["command"], timeout=CHECK_TIMEOUT, on_output=lambda t: mgr.log(pid, t))
            results.append({"check": c["name"], "command": c["command"], "ok": r.exit_code == 0, "exit_code": r.exit_code,
                            "output": r.output[-1500:] if r.exit_code else r.output[-300:]})
        tc.emit({"type": "fs_changed"})
        ok = all(x["ok"] for x in results)
        verified(ok)
        return {"ok": ok, "results": results,
                **({} if ok else {"hint": "fix the failures shown (first one first), then run_checks again"})}

    return [
        ToolDefinition("update_plan", "Write the plan for a multi-step task: plan=[{step, status}] (pending|in_progress|completed, at most one in_progress), "
                       "optional one-line explanation. Saved in .lumia/plan.md so it is still there next turn. Send the whole plan each time.",
                       _schema({"plan": {"type": "array", "items": _schema({"step": {"type": "string"}, "status": {"type": "string",
                                "enum": ["pending", "in_progress", "completed"]}}, ["step", "status"])}, "explanation": {"type": "string"}},
                               ["plan"]), update_plan),
        ToolDefinition("run_checks", "Detect and run the project's checks: typecheck (tsc/mypy), lint (eslint/ruff), tests (npm test/pytest). "
                       "checks=['typecheck','lint','test','build'] to pick (default: typecheck, lint, test); detect_only=true lists what exists. "
                       "Counts as verification when everything passes.",
                       _schema({"checks": {"type": "array", "items": {"type": "string", "enum": ["typecheck", "lint", "test", "build"]}},
                                "detect_only": {"type": "boolean"}}), run_checks, risk="write", timeout=900,
                       preview=lambda a: "Run project checks: " + ", ".join(a.get("checks") or ["typecheck", "lint", "test"])),
        ToolDefinition("scaffold", "Start from a prebuilt kit instead of writing boilerplate. kind: 'landing' (website design-system CSS+JS), "
                       "'deck' (slide-deck engine), 'react' (Vite+React+TS+Tailwind app), 'next', 'fastapi'. For landing/deck pass your brand tokens in `theme` "
                       "(they become theme.css): bg, surface, tint, ink, muted, line, accent, accent_ink (CSS colours), display_font, body_font (Google Font names), radius. Returns how to use it.",
                       _schema({"kind": {"type": "string", "enum": [*KITS, "react", "next", "fastapi"]}, "theme": {"type": "object"}}, ["kind"]), scaffold),
        ToolDefinition("todo_write", "Create/update the task list for multi-step work (3+ steps). Send the whole list each time; "
                       "exactly one item in_progress. Statuses: pending, in_progress, completed.",
                       _schema({"todos": {"type": "array", "items": _schema(
                           {"content": {"type": "string"}, "status": {"type": "string", "enum": ["pending", "in_progress", "completed"]}},
                           ["content", "status"])}}, ["todos"]), todo_write),
        ToolDefinition("list_directory", "List files and folders in a project directory (relative path, '' = root).",
                       _schema({"path": {"type": "string"}}), list_directory, True),
        ToolDefinition("read_file", "Read a text file (optionally only lines offset..offset+limit, 1-based) from the project. Reads in one step are parallel: batch them.",
                       _schema({"path": {"type": "string"}, "offset": {"type": "integer"}, "limit": {"type": "integer"}}, ["path"]), read_file, True),
        ToolDefinition("write_file", "Create or overwrite one file (parent folders are created automatically).",
                       _schema({"path": {"type": "string"}, "content": {"type": "string"}}, ["path", "content"]),
                       write_file, risk="write"),
        ToolDefinition("write_files", "Create/overwrite MANY files in one step: files=[{path, content}, ...]. Prefer this when scaffolding.",
                       _schema({"files": {"type": "array", "items": _schema({"path": {"type": "string"}, "content": {"type": "string"}}, ["path", "content"])}},
                               ["files"]), write_files, risk="write"),
        ToolDefinition("edit_file", "Edit a file by replacing unique text: pass old/new, or edits=[{old,new},...] for several changes at once (all-or-nothing). "
                       "Whitespace/indentation differences are tolerated.",
                       _schema({"path": {"type": "string"}, "old": {"type": "string"}, "new": {"type": "string"},
                                "edits": {"type": "array", "items": _schema({"old": {"type": "string"}, "new": {"type": "string"}}, ["old", "new"])}},
                               ["path"]), edit_file, risk="write"),
        ToolDefinition("delete_path", "Delete a file or folder.", _schema({"path": {"type": "string"}}, ["path"]),
                       delete_path, risk="destructive", preview=lambda a: f"Delete {a.get('path', '')}"),
        ToolDefinition("search_code", "Regex search (ripgrep) across the project: returns path:line: text.",
                       _schema({"pattern": {"type": "string"}, "path": {"type": "string"}}, ["pattern"]),
                       search_code, True),
        ToolDefinition("list_tree", "Recursive project tree (depth 1-6), ignoring node_modules/.git/build output.",
                       _schema({"path": {"type": "string"}, "depth": {"type": "integer"}}), list_tree, True),
        ToolDefinition("run_command", "Run a shell command in the sandbox (cwd = project root) and return exit code and the tail of the output. "
                       "Never interactive. Dev servers are started in the background automatically.",
                       _schema({"command": {"type": "string"}, "cwd": {"type": "string"},
                                "timeout": {"type": "integer", "description": "seconds, max 600"}}, ["command"]),
                       run_command, risk="write", timeout=660, preview=lambda a: f"Run: {str(a.get('command', ''))[:200]}"),
        ToolDefinition("install_packages", "Install npm or pip packages.",
                       _schema({"manager": {"type": "string", "enum": ["npm", "pip"]},
                                "packages": {"type": "array", "items": {"type": "string"}}}, ["manager", "packages"]),
                       install_packages, risk="write", timeout=660),
        ToolDefinition("start_server", "Start a long-running server in the background; waits until it answers and returns its public preview URL.",
                       _schema({"command": {"type": "string"}, "port": {"type": "integer"}, "cwd": {"type": "string"}},
                               ["command", "port"]), start_server, risk="write", timeout=300),
        ToolDefinition("check_url", "Verify a running server/API: requests http://127.0.0.1:<port><path> inside the sandbox and returns status and body.",
                       _schema({"port": {"type": "integer"}, "path": {"type": "string"}, "method": {"type": "string", "enum": ["GET", "HEAD"]}}, ["port"]),
                       check_url, True),
        ToolDefinition("verify_page", "Open a running page in headless Chromium at desktop and phone size; reports console errors, failed requests, "
                       "broken images, horizontal overflow, title, headline and visible text. Use before finishing any UI work.",
                       _schema({"port": {"type": "integer"}, "path": {"type": "string"}}, ["port"]), verify_page, timeout=240),
        ToolDefinition("get_logs", "Tail recent output of background servers and commands.",
                       _schema({"chars": {"type": "integer"}}), get_logs, True),
    ]


def finish_check(tc: ToolContext) -> str | None:
    """Stop condition: the model may not call a turn 'done' with unverified or failing changes."""
    st = tc.cache.get("ide") or {}
    if not st.get("wrote"):
        return None
    if not st.get("verified"):
        return ("[system reminder] You changed files but have not run or checked anything since. Verify now: build/tests, "
                "or start_server + verify_page / check_url, or run the script and inspect its output. Fix what breaks, then summarise.")
    if st.get("ok") is False:
        return ("[system reminder] Your last verification failed. Fix it and verify again, or tell the user exactly what is still broken. "
                "Do not report success.")
    if st.get("design_flags") and not st.get("flags_reminded"):
        st["flags_reminded"] = True
        return ("[system reminder] The browser check passed but flagged design problems: " + "; ".join(st["design_flags"])
                + ". Fix exactly these with targeted changes (theme.css, one section, one SVG), not a rewrite, then run verify_page once more.")
    return None


async def _probe(backend) -> dict:
    """Project snapshot in ONE sandbox round trip (falls back to a file walk where there is no POSIX shell)."""
    sections: dict = {}
    try:
        r = await backend.run(PROBE, timeout=25) if backend.posix else None
        if r is not None and r.exit_code == 0 and "##TREE" in r.output:
            current = None
            for line in r.output.splitlines():
                if line.startswith("##"):
                    current = line[2:]
                    sections[current] = []
                elif current:
                    sections[current].append(line)
            return {k: "\n".join(v).strip() for k, v in sections.items()}
    except Exception:
        pass
    files = await backend.walk()
    out = {"TREE": "\n".join("f " + f for f in files[:160])}
    for key, names in (("PKG", ("package.json",)), ("NOTES", (NOTES_FILE, LEGACY_NOTES)), ("PLAN", (PLAN_FILE,))):
        for name in names:
            try:
                out[key] = (await backend.read(name))[:1800]
                break
            except Exception:
                pass
    return out


def _inject_snapshot(tc: ToolContext, text: str) -> None:
    """Put the project snapshot into the conversation (once per turn) instead of the system prompt.

    The system prompt stays small and stable (cacheable); the snapshot is a synthetic message that REPLACES the previous
    turn's snapshot on the surface, so the history never carries more than one copy of the tree.
    """
    session = tc.session
    prev = session.meta.get("ide_snap_seq")
    body = "[project snapshot, taken at the start of this turn; later changes are listed in the system prompt]\n" + text
    op = f"replace:{prev}:{prev}" if isinstance(prev, int) and prev in session.surface.nodes else "append"
    session.meta["ide_snap_seq"] = session.append("user/message", {"content": body, "synthetic": True, "snapshot": True}, surface_op=op).seq


async def ide_context(tc: ToolContext) -> str:
    """System-prompt addendum. The first call of a turn probes the sandbox once (tree, repo map, manifests, notes, plan) and
    injects that as a snapshot message; every step then adds only a small digest of the files changed this turn."""
    state = tc.cache.setdefault("ide", {})
    if "ctx" not in tc.cache:
        tc.cache["ctx"] = await _build_context(tc)
    digest = sup.written_digest(state.get("written") or {})
    plan = state.get("plan")
    live_plan = ("Current plan:\n" + "\n".join(f"- [{x['status']}] {x['step']}" for x in plan["steps"])) if plan else ""
    return "\n\n".join(x for x in (tc.cache["ctx"], live_plan, digest) if x)


async def _build_context(tc: ToolContext) -> str:
    project = await tc.services.data.get_ide_project(tc.user_id, tc.project_id)
    if project is None:
        return ""
    lines = ["## Current project\n"
             f"Name: {project['name']}  Template: {project['template']}  Root: /home/user/project"]
    snap: list = []
    try:
        backend = await tc.services.sandbox.get(tc.user_id, tc.project_id)
        info = await _probe(backend)
        files = [ln for ln in info.get("TREE", "").splitlines() if ln.startswith("f ")]
        tree = _parse_tree(info.get("TREE", ""), 3, 90)
        from runtime.sandbox import TEMPLATES
        names = {f[2:] for f in files}
        starter = set(TEMPLATES.get(project["template"], {}))
        if not names:
            lines.append("State: NEW project (empty). Treat the request as a new build.")
        elif names <= starter and not info.get("NOTES"):
            lines.append("State: NEW project (only the launcher's starter files exist; replace them). Treat the request as a new build.")
        else:
            lines.append("State: EXISTING project. Treat the request as a CHANGE/FIX/QUESTION about this code: read the relevant files, "
                         "make the smallest correct diff, leave everything else alone.")
        if tree:
            snap.append(f"Files ({len(files)}, depth 3):\n{tree}")
        ignores = " ".join(f"-g {shlex.quote('!' + d)}" for d in sorted(IGNORED))
        rmap = await sup.repo_map(backend, ignores) if len(files) > 3 else ""
        if rmap:
            snap.append("Repo map (top-level symbols per file):\n" + rmap)
        if info.get("PKG"):
            snap.append("package.json:\n" + info["PKG"])
            snap.append("node_modules: " + (info.get("DEPS") or "unknown") + (" - run npm install first" if info.get("DEPS") == "missing" else ""))
        if info.get("REQ"):
            snap.append("requirements.txt:\n" + info["REQ"])
        ports = [p for p in (info.get("PORTS") or "").split() if p.isdigit() and int(p) not in SYSTEM_PORTS]
        snap.append("Listening ports: " + (", ".join(ports) if ports else "none (no dev server running)"))
        if info.get("NOTES"):
            snap.append(f"Project notes ({NOTES_FILE}, kept by you and the user; follow them):\n" + info["NOTES"])
        elif files:
            snap.append(f"No {NOTES_FILE} yet: create it when you finish.")
        if info.get("PLAN"):
            snap.append("Saved plan from an earlier turn (.lumia/plan.md):\n" + info["PLAN"])
        try:
            await gitops.ensure_repo(backend)  # baseline commit BEFORE this turn's edits, so the checkpoint diff is the turn
        except Exception as exc:
            logger.info("git baseline skipped: %s", exc)
    except Exception as exc:
        snap.append(f"(project snapshot unavailable: {exc})")
    if snap:
        _inject_snapshot(tc, "\n".join(snap))
    return "\n".join(lines)


async def ide_after_turn(ctx, session, content: str) -> None:
    """Git checkpoint after every turn that changed files (history/diff/restore live in /api/ide/projects/{id}/...)."""
    pid = session.meta.get("project_id", "")
    if not pid or not ctx.sandbox.is_live(pid):
        return
    backend = await ctx.sandbox.get(session.user_id, pid)
    message = " ".join(str(content).split())[:60] or "Agent turn"
    commit = await gitops.checkpoint(backend, f"Lumia: {message}")
    if commit:
        ctx.sandbox.bus.publish(pid, {"type": "checkpoint", "commit": commit, "message": message})


def prewarm_hook(sandbox_manager):
    """Install on SandboxManager.on_fresh: dependencies + git init in the background on a brand-new sandbox."""
    return sup.make_prewarm(sandbox_manager)


IDE_APP = AppDefinition(
    app_id="ide",
    connectors=["mcp"],
    name="AI IDE",
    icon="💻",
    description="Autonomous coding workspace running in an isolated cloud sandbox",
    color="#3A3A3F",
    project_kind="ide",
    agentic=True,
    max_steps=32,
    max_seconds=900,
    max_stalled_steps=5,
    history_chars=60_000,
    learn_memory=False,
    global_tools=False,  # remember/recall are for the assistant; here they only stored project facts as user memories
    system_prompt=SYSTEM_PROMPT,
    tool_factory=ide_tools,
    context_provider=ide_context,
    finish_check=finish_check,
    after_turn=ide_after_turn,
)
