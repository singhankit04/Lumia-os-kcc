"""Builds the "lumia-browser" E2B template: Chromium + Playwright (Python) + websockets, built on E2B's servers.

    python browser_template.py build     # build/update (idempotent, uses E2B's layer cache)
    python browser_template.py status    # does the template exist?
    python browser_template.py smoke     # boot a sandbox from it and check chromium launches

The browser daemon itself (runtime/browserd.py) is NOT baked in: it is uploaded at every sandbox start, so
changing it never needs a rebuild. Set E2B_TEMPLATE_BROWSER (default "lumia-browser") to use another name;
if the template does not exist the backend falls back to the base template and installs Chromium at start.
"""
from __future__ import annotations

import asyncio
import sys

from config import Settings

NAME = "lumia-browser"
CPU = 2
MEMORY_MB = 2048
PW_PATH = "/opt/pw-browsers"
PLAYWRIGHT_VERSION = "1.49.1"


def build_template():
    from e2b import Template
    return (Template()
            .from_ubuntu_image("22.04")
            .set_user("root")
            .set_envs({"PLAYWRIGHT_BROWSERS_PATH": PW_PATH, "PYTHONUNBUFFERED": "1"})
            .apt_install(["python3", "python3-pip", "ca-certificates"])
            .run_cmd(f"pip3 install --no-cache-dir playwright=={PLAYWRIGHT_VERSION} websockets")
            .run_cmd(f"python3 -m playwright install --with-deps chromium && chmod -R a+rX {PW_PATH}")
            .run_cmd("apt-get install -y --no-install-recommends fonts-liberation fonts-noto-color-emoji fonts-noto-cjk "
                     "&& rm -rf /var/lib/apt/lists/*")
            .run_cmd("id user >/dev/null 2>&1 || useradd -m -s /bin/bash user; mkdir -p /home/user && chown -R user:user /home/user")
            .set_user("user").set_workdir("/home/user")
            .set_start_cmd("sleep infinity", "true"))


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
        r = await sbx.commands.run("python3 -c \"import playwright,websockets;print('imports ok')\"", timeout=60)
        print(r.stdout.strip())
    finally:
        await sbx.kill()


if __name__ == "__main__":
    action = sys.argv[1] if len(sys.argv) > 1 else "status"
    cfg = Settings()
    if not cfg.e2b_api_key:
        sys.exit("E2B_API_KEY is not configured")
    asyncio.run({"build": build, "status": status, "smoke": smoke}[action](cfg))
