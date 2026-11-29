"""Git checkpoints for IDE projects (Cursor-style history and undo), implemented over any SandboxBackend."""
from __future__ import annotations

import re
from typing import List, Optional

from .sandbox import SandboxBackend

GITIGNORE = "node_modules/\n.next/\ndist/\nbuild/\n.venv/\nvenv/\n__pycache__/\n*.pyc\n.env\n.env.local\n*.log\n.DS_Store\n"
IDENT = "-c user.name=Lumia -c user.email=lumia@lumia.local -c commit.gpgsign=false -c core.autocrlf=false"
HASH_RX = re.compile(r"^[0-9a-f]{4,40}$")
MAX_DIFF_CHARS = 20_000


class GitError(RuntimeError):
    pass


async def _git(backend: SandboxBackend, args: str, timeout: int = 60) -> str:
    r = await backend.run(f"git {IDENT} {args}", timeout=timeout)
    if r.exit_code != 0:
        raise GitError((r.error or r.output).strip()[-400:] or f"git {args.split()[0]} failed")
    return r.output


async def has_repo(backend: SandboxBackend) -> bool:
    r = await backend.run("git rev-parse --is-inside-work-tree", timeout=20)
    return r.exit_code == 0 and "true" in r.output


async def ensure_repo(backend: SandboxBackend) -> bool:
    """Initialise git (with a .gitignore and a baseline commit) if needed. Returns True when it created the repo."""
    if await has_repo(backend):
        return False
    await _git(backend, "init -q")
    try:  # keep build output out of history without adding a .gitignore the user never asked for
        await backend.write(".git/info/exclude", GITIGNORE)
    except Exception:
        try:
            await backend.read(".gitignore")
        except FileNotFoundError:
            await backend.write(".gitignore", GITIGNORE)
    await _git(backend, "checkout -q -b main")
    await _git(backend, "add -A")
    await _git(backend, 'commit -q --allow-empty -m "Initial project state"')
    return True


async def checkpoint(backend: SandboxBackend, message: str) -> Optional[str]:
    """Commit everything if anything changed. Returns the short hash, or None when the tree is clean."""
    await ensure_repo(backend)
    await _git(backend, "add -A")
    status = await backend.run("git status --porcelain", timeout=20)
    if not status.output.strip():
        return None
    msg = " ".join(message.split())[:72] or "Checkpoint"
    await _git(backend, "commit -q -m " + _quote(msg))
    return (await _git(backend, "rev-parse --short HEAD")).strip()


async def log(backend: SandboxBackend, limit: int = 30) -> List[dict]:
    """Recent checkpoints, newest first. Parses ``--pretty=raw`` (no '%' placeholders, so it also works under cmd.exe)."""
    if not await has_repo(backend):
        return []
    out = await _git(backend, f"log -n {min(max(int(limit), 1), 100)} --pretty=raw")
    rows: List[dict] = []
    cur: Optional[dict] = None
    for line in out.splitlines():
        if line.startswith("commit "):
            cur = {"hash": line.split()[1][:7], "time": 0, "message": ""}
            rows.append(cur)
        elif cur is not None and line.startswith("committer "):
            parts = line.split()
            cur["time"] = int(parts[-2]) if len(parts) >= 3 and parts[-2].isdigit() else 0
        elif cur is not None and line.startswith("    ") and not cur["message"]:
            cur["message"] = line.strip()
    return rows


async def diff(backend: SandboxBackend, commit: str) -> dict:
    """Files changed by ``commit`` (vs its parent) plus a size-limited unified diff."""
    if not HASH_RX.match(commit):
        raise GitError("invalid commit id")
    files = (await _git(backend, f"show --stat --pretty=format: {commit}")).strip()
    patch = await _git(backend, f"show --pretty=format: {commit}")
    return {"commit": commit, "stat": files, "patch": patch[:MAX_DIFF_CHARS], "truncated": len(patch) > MAX_DIFF_CHARS}


async def working_diff(backend: SandboxBackend) -> dict:
    """Uncommitted changes vs the last checkpoint."""
    if not await has_repo(backend):
        return {"stat": "", "patch": "", "truncated": False}
    await _git(backend, "add -N .")  # include new files in the diff without staging content
    stat = (await _git(backend, "diff --stat")).strip()
    patch = await _git(backend, "diff")
    return {"stat": stat, "patch": patch[:MAX_DIFF_CHARS], "truncated": len(patch) > MAX_DIFF_CHARS}


async def restore(backend: SandboxBackend, commit: str) -> str:
    """Make the working tree match ``commit`` and record that as a NEW commit (history is never rewritten)."""
    if not HASH_RX.match(commit):
        raise GitError("invalid commit id")
    await _git(backend, f"rev-parse --verify --quiet {commit}")
    await _git(backend, "add -A")  # unsaved edits are committed below, never silently dropped: they stay in history
    await _git(backend, 'commit -q --allow-empty -m "Before restore"') if (await backend.run("git status --porcelain", timeout=20)).output.strip() else None
    await _git(backend, f"read-tree --reset -u {commit}")  # index + tree = that commit, including removing later files
    # remove files that did not exist at that commit (ignored files such as node_modules are kept)
    await _git(backend, "clean -fdq")
    await _git(backend, "add -A")
    status = await backend.run("git status --porcelain", timeout=20)
    if status.output.strip():
        await _git(backend, "commit -q -m " + _quote(f"Restore checkpoint {commit}"))
    return (await _git(backend, "rev-parse --short HEAD")).strip()


def _quote(text: str) -> str:
    """Quote for a shell command line on both POSIX shells and cmd.exe (messages are single-line, sanitised)."""
    safe = re.sub(r'[\"`$\\\r\n]', " ", text)
    return f'"{safe}"'
