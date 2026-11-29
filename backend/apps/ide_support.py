"""Pure helpers and small sandbox routines for the IDE agent: check detection, repo map, version hashes, prewarm."""
from __future__ import annotations

import hashlib
import json
import logging
import re
import shlex
from typing import Any, Dict, Iterable, List, Optional

logger = logging.getLogger(__name__)

NPM_DEFAULT_TEST = re.compile(r"no test specified")
SYMBOL_RX = (r"^(export )?(default )?(async )?(function\*? |class |const |interface |type )[A-Za-z_]\w*"
             r"|^(async )?def [A-Za-z_]\w*|^class [A-Za-z_]\w*")
MAP_LIMIT = 110  # lines in the repo map
SYMBOLS_PER_FILE = 6


def version_of(text: str) -> str:
    """Content hash used by the stale-edit guard (what the agent last saw of a file)."""
    return hashlib.sha1(text.encode("utf-8", "replace")).hexdigest()[:12]


def conflict(path: str, why: str) -> dict:
    """FS_VERSION_CONFLICT-style tool error: the model must re-read before changing the file."""
    return {"error": f"FS_VERSION_CONFLICT: {path} {why}. read_file it, then retry with the current content in mind.",
            "code": "FS_VERSION_CONFLICT", "path": path}


def detect_checks(files: Iterable[str], pkg_text: str = "", pyproject_text: str = "") -> List[Dict[str, str]]:
    """Which typecheck / lint / test / build commands this project supports, from its manifests and files."""
    names = set(files)
    base = {n.rsplit("/", 1)[-1] for n in names}
    checks: List[Dict[str, str]] = []
    if pkg_text:
        try:
            pkg = json.loads(pkg_text)
        except ValueError:
            pkg = {}
        scripts = pkg.get("scripts") or {} if isinstance(pkg, dict) else {}
        deps = {**(pkg.get("dependencies") or {}), **(pkg.get("devDependencies") or {})} if isinstance(pkg, dict) else {}
        if "typecheck" in scripts or "type-check" in scripts:
            checks.append({"name": "typecheck", "command": "npm run --silent " + ("typecheck" if "typecheck" in scripts else "type-check")})
        elif "tsconfig.json" in base and "typescript" in deps:
            checks.append({"name": "typecheck", "command": "npx --no-install tsc --noEmit"})
        if "lint" in scripts:
            checks.append({"name": "lint", "command": "npm run --silent lint"})
        test = str(scripts.get("test", ""))
        if test and not NPM_DEFAULT_TEST.search(test):
            checks.append({"name": "test", "command": "CI=1 npm test --silent" + (" -- --run" if "vitest" in test and "--run" not in test else "")})
        if "build" in scripts:
            checks.append({"name": "build", "command": "npm run --silent build"})
    has_py = any(n.endswith(".py") for n in names)
    if has_py or pyproject_text:
        if "pytest.ini" in base or "conftest.py" in base or "pytest" in pyproject_text or any(
                re.search(r"(^|/)(tests?/|test_[^/]*\.py$|[^/]*_test\.py$)", n) for n in names):
            checks.append({"name": "test", "command": "python3 -m pytest -q -x"})
        if "ruff.toml" in base or ".ruff.toml" in base or "[tool.ruff" in pyproject_text:
            checks.append({"name": "lint", "command": "ruff check ."})
        if "mypy.ini" in base or "[tool.mypy" in pyproject_text:
            checks.append({"name": "typecheck", "command": "python3 -m mypy ."})
    seen, unique = set(), []
    for c in checks:
        if c["command"] not in seen:
            seen.add(c["command"])
            unique.append(c)
    return unique


def parse_repo_map(output: str, limit: int = MAP_LIMIT) -> str:
    """'path:line:text' rows (rg -n) -> 'path: symbol, symbol' lines, a compact map of what lives where."""
    per_file: Dict[str, List[str]] = {}
    for row in output.splitlines():
        m = re.match(r"^\.?/?([^:]+):(\d+):(.*)$", row)
        if not m:
            continue
        path, _, text = m.groups()
        sym = re.sub(r"^(export |default |async )+", "", text.strip())
        sym = re.split(r"[=({:<]", sym, maxsplit=1)[0].strip() if not sym.startswith(("def ", "class ")) else re.split(r"[(:]", sym, maxsplit=1)[0].strip()
        if sym:
            per_file.setdefault(path, [])
            if len(per_file[path]) < SYMBOLS_PER_FILE and sym not in per_file[path]:
                per_file[path].append(sym[:48])
    lines = [f"{p}: {', '.join(s)}" for p, s in sorted(per_file.items())]
    return "\n".join(lines[:limit])


async def repo_map(backend: Any, ignores: str) -> str:
    """Top-level symbols per source file in ONE ripgrep round trip ('' when there is no POSIX shell or no rg)."""
    if not getattr(backend, "posix", False):
        return ""
    try:
        r = await backend.run(
            f"rg -n --no-heading -m {SYMBOLS_PER_FILE} {ignores} -g '*.{{py,js,jsx,ts,tsx,mjs,vue,svelte}}' -e {shlex.quote(SYMBOL_RX)} . 2>/dev/null | head -400",
            timeout=20)
        return parse_repo_map(r.output) if r.exit_code in (0, 1, 141) else ""
    except Exception:
        return ""


def written_digest(written: Dict[str, dict], limit: int = 25) -> str:
    """One line per file changed this turn (path, size, short hash) so later steps need not resend bodies."""
    if not written:
        return ""
    rows = [f"- {p} ({w['bytes']} bytes, v:{w['v']})" for p, w in list(written.items())[-limit:]]
    return "Files you changed this turn (current versions; read_file for the text):\n" + "\n".join(rows)


def make_prewarm(sandbox_manager: Any):
    """on_fresh hook for SandboxManager: when a sandbox is brand new, install dependencies and init git in the
    background so the agent's first run_command finds them ready."""
    async def prewarm(project: dict, backend: Any) -> None:
        pid = project.get("id", "")
        log = lambda t: sandbox_manager.log(pid, t)  # noqa: E731
        try:
            files = set(await backend.walk())
        except Exception:
            return
        if "package.json" in files and not any(f.startswith("node_modules/") for f in files):
            lock = "package-lock.json" in files
            await backend.run("npm ci --no-audit --no-fund --prefer-offline" if lock else "npm install --no-audit --no-fund --prefer-offline",
                              timeout=300, on_output=log)
        if "requirements.txt" in files and backend.posix:
            await backend.run("pip install -q -r requirements.txt", timeout=240, on_output=log)
        try:
            from runtime import gitops
            await gitops.ensure_repo(backend)
        except Exception as exc:  # git is optional
            logger.info("git init skipped for %s: %s", pid, exc)
    return prewarm
