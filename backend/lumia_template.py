"""Builds the "lumia-os" E2B sandbox template (4 GB RAM) entirely on E2B's build servers: no Docker needed locally.

    python lumia_template.py build      # build/update (idempotent, uses E2B's layer cache)
    python lumia_template.py status     # does the template exist?
    python lumia_template.py smoke      # boot a sandbox from it and print versions + memory

What is baked in (so IDE projects start fast and never OOM):
  * Node 22 LTS (Vite 7 / Next 15+ need >= 20.19, the stock base image ships 20.9), npm, pnpm
  * Python 3 + venv + pip (PEP 668 lock off: the sandbox is disposable, `pip install` just works), git, build tools, ripgrep
  * a warm npm cache and pip wheel cache for the modern templates' dependencies, so `npm install` is mostly offline
"""
from __future__ import annotations

import asyncio
import base64
import sys

from config import Settings

NAME = "lumia-os"
CPU = 4
MEMORY_MB = 4096
APT = ["git", "curl", "ca-certificates", "build-essential", "python3", "python3-pip", "python3-venv", "ripgrep", "sqlite3", "unzip"]
WARM = "/tmp/lumia-warm"


def _b64(text: str) -> str:
    return base64.b64encode(text.encode()).decode()


def warm_files() -> dict:
    """Dependency manifests of the built-in modern templates (the cache is warmed from exactly these)."""
    from runtime.templates_modern import MODERN_TEMPLATES
    return {name: {k: v for k, v in files.items() if k in ("package.json", "requirements.txt")}
            for name, files in MODERN_TEMPLATES.items()}


def build_template():
    from e2b import Template
    t = (Template()
         .from_node_image("22")                       # Debian + Node 22 LTS
         .set_user("root")
         .apt_install(APT)
         .run_cmd("npm install -g pnpm@9 --no-audit --no-fund")
         .run_cmd("id user >/dev/null 2>&1 || useradd -m -s /bin/bash user; "
                  "echo 'user ALL=(ALL) NOPASSWD:ALL' > /etc/sudoers.d/user; mkdir -p /home/user/project && chown -R user:user /home/user"))
    t = t.set_user("user").set_workdir("/home/user")
    for name, files in warm_files().items():
        d = f"{WARM}/{name}"
        cmds = [f"mkdir -p {d}"] + [f"echo {_b64(body)} | base64 -d > {d}/{fname}" for fname, body in files.items()]
        if "package.json" in files:
            cmds.append(f"cd {d} && npm install --no-audit --no-fund --loglevel=error")
        if "requirements.txt" in files:
            cmds.append(f"cd {d} && python3 -m pip download -r requirements.txt -d /home/user/.cache/lumia-wheels -q || true")
        t = t.run_cmd(" && ".join(cmds))
    t = t.run_cmd(f"rm -rf {WARM} && npm config set prefer-offline true && npm config set fund false && npm config set audit false "
                  "&& printf '[global]\\nfind-links = /home/user/.cache/lumia-wheels\\nbreak-system-packages = true\\ndisable-pip-version-check = true\\n' | sudo tee /etc/pip.conf >/dev/null")
    return t.set_start_cmd("sleep infinity", "true")


async def build(settings: Settings) -> None:
    from e2b import AsyncTemplate

    def log(entry) -> None:
        print(f"  [{getattr(entry, 'level', '')}] {getattr(entry, 'message', entry)}"[:240], flush=True)

    info = await AsyncTemplate.build(build_template(), NAME, cpu_count=CPU, memory_mb=MEMORY_MB,
                                     on_build_logs=log, api_key=settings.e2b_api_key)
    print(f"built: {info}")


async def status(settings: Settings) -> bool:
    from e2b import AsyncTemplate
    ok = await AsyncTemplate.exists(NAME, api_key=settings.e2b_api_key)
    print(f"template '{NAME}': {'exists' if ok else 'missing'}")
    return ok


async def smoke(settings: Settings) -> None:
    from e2b import AsyncSandbox
    sbx = await AsyncSandbox.create(template=NAME, timeout=300, api_key=settings.e2b_api_key)
    try:
        for cmd in ["whoami", "node -v && npm -v && pnpm -v", "python3 --version && git --version", "free -m | head -2; nproc",
                    "ls ~/.npm/_cacache >/dev/null && echo npm-cache-ok"]:
            r = await sbx.commands.run(cmd, timeout=60)
            print(f"$ {cmd}\n{(r.stdout or r.stderr).strip()}")
    finally:
        await sbx.kill()


if __name__ == "__main__":
    action = sys.argv[1] if len(sys.argv) > 1 else "status"
    cfg = Settings()
    if not cfg.e2b_api_key:
        sys.exit("E2B_API_KEY is not configured")
    asyncio.run({"build": build, "status": status, "smoke": smoke}[action](cfg))
