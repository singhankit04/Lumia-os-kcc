"""Pure helpers for the AI IDE tools: robust text edits, dev-server detection, timeout normalization."""
from __future__ import annotations

import difflib
import re
from typing import Optional, Tuple

MAX_TIMEOUT = 600


def normalize_timeout(value: object, default: int = 60) -> int:
    """Seconds, 1..600. Models often pass milliseconds (e.g. 120000): values above the cap are read as ms."""
    try:
        t = int(value)  # type: ignore[arg-type]
    except (TypeError, ValueError):
        return default
    if t > MAX_TIMEOUT:
        t = t // 1000
    return min(max(t, 1), MAX_TIMEOUT)


def _indent(line: str) -> str:
    return line[: len(line) - len(line.lstrip())]


def apply_edit(text: str, old: str, new: str) -> Tuple[Optional[str], Optional[str]]:
    """Replace ``old`` with ``new`` in ``text``. Returns (new_text, None) or (None, error message).

    1. exact match that is unique -> replace
    2. otherwise a whitespace-insensitive, line-by-line match that is unique -> replace those lines,
       re-indented to the file's indentation (models often get indentation wrong)
    3. otherwise a helpful error with the closest region of the file
    """
    if not old or not old.strip():
        return None, "'old' must not be empty"
    n = text.count(old)
    if n == 1:
        return text.replace(old, new, 1), None
    if n > 1:
        return None, f"'old' matched {n} times; include more surrounding lines so it matches exactly once"

    t_lines = text.split("\n")
    o_lines = old.strip("\n").split("\n")
    stripped = [l.strip() for l in o_lines]
    span = len(o_lines)
    hits = [i for i in range(len(t_lines) - span + 1)
            if all(t_lines[i + k].strip() == stripped[k] for k in range(span))]
    if len(hits) == 1:
        i = hits[0]
        old_indent = _indent(next((l for l in o_lines if l.strip()), ""))
        real_indent = _indent(t_lines[i])
        new_lines = []
        for l in new.strip("\n").split("\n"):
            new_lines.append(real_indent + l[len(old_indent):] if old_indent and l.startswith(old_indent)
                             else (real_indent + l if not old_indent and l.strip() else l))
        return "\n".join(t_lines[:i] + new_lines + t_lines[i + span:]), None
    if len(hits) > 1:
        return None, f"'old' matched {len(hits)} places ignoring whitespace; include more surrounding lines"

    first = stripped[0] if stripped[0] else next((s for s in stripped if s), "")
    best, best_i = 0.0, -1
    for i, line in enumerate(t_lines):
        r = difflib.SequenceMatcher(None, first, line.strip()).ratio()
        if r > best:
            best, best_i = r, i
    if best >= 0.6:
        lo, hi = max(0, best_i - 1), min(len(t_lines), best_i + span + 1)
        shown = "\n".join(f"{n + 1}: {t_lines[n]}" for n in range(lo, hi))
        return None, f"no exact match; the closest region is around line {best_i + 1}:\n{shown}\nCopy 'old' exactly from the file."
    return None, "no match found; read_file the relevant lines first and copy 'old' exactly"


# ── dev servers must run in the background, never block run_command ─────────

_SERVER_PATTERNS = [
    (re.compile(r"\b(npm|pnpm|yarn|bun)\s+(run\s+)?(dev|start|serve|preview)\b"), None),
    (re.compile(r"\bnext\s+(dev|start)\b"), 3000),
    (re.compile(r"\bvite(\s+(dev|preview|serve))?(\s|$)(?!build)"), 5173),
    (re.compile(r"\b(uvicorn|gunicorn|hypercorn)\b"), 8000),
    (re.compile(r"\bflask\s+run\b"), 5000),
    (re.compile(r"-m\s+http\.server\b"), 8000),
    (re.compile(r"\b(http-server|serve|live-server|nodemon|astro\s+dev|nuxt\s+dev|ng\s+serve|webpack\s+serve)\b"), 3000),
    (re.compile(r"(^|&&|;)\s*(\w+=\S+\s+)*(node|nodemon|bun|deno\s+run)\s+(\S*/)?(server|app|index|main)\.(js|mjs|ts)\s*$"), 3000),
    (re.compile(r"(^|&&|;)\s*(\w+=\S+\s+)*python3?\s+(\S*/)?(app|main|server|run)\.py\s*$"), 8000),
]
_NOT_SERVER = re.compile(r"\b(build|install|test|lint|--version|-v|run\s+(build|test|lint|typecheck))\b")


def detect_server(command: str) -> Optional[int]:
    """Return the port a long-running dev-server command will listen on (best guess), or None if it is not one."""
    cmd = command.strip()
    if _NOT_SERVER.search(cmd) and not re.search(r"\b(npm|pnpm|yarn|bun)\s+(run\s+)?(dev|start|serve)\b", cmd):
        return None
    for pattern, default in _SERVER_PATTERNS:
        if pattern.search(cmd):
            m = (re.search(r"(?:--port|-p|--listen|PORT=)[ =]?(\d{2,5})", cmd)
                 or re.search(r"http\.server\s+(\d{2,5})", cmd)
                 or re.search(r":(\d{4,5})\b", cmd))
            if m:
                return int(m.group(1))
            return default or 3000
    return None
