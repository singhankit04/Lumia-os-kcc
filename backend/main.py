from __future__ import annotations

import asyncio
import logging
import secrets
import sys
from contextlib import asynccontextmanager
from dataclasses import replace
from pathlib import Path
from typing import AsyncIterator, Optional

# Allow `uvicorn main:app` from backend/ and `pytest` alike: backend/ must be importable as top level.
BACKEND_DIR = Path(__file__).resolve().parent
if str(BACKEND_DIR) not in sys.path:
    sys.path.insert(0, str(BACKEND_DIR))

from fastapi import FastAPI, Request  # noqa: E402
from fastapi.middleware.cors import CORSMiddleware  # noqa: E402
from fastapi.responses import JSONResponse  # noqa: E402

from api import auth, apps as apps_api, audio, browser as browser_api, ide, keys, sessions, settings as settings_api, tools, userdata, video  # noqa: E402
from apps import (ASSISTANT_APP, BROWSER_APP, CODE_GENERATOR_APP, CREW_APP, DATA_APP, DESIGNER_APP, DOCS_APP,  # noqa: E402
                  FILES_APP, IDE_APP, MEMORY_APP, RESEARCH_APP, SETTINGS_APP, VIDEO_STUDIO_APP)
from apps.common import memory_tools  # noqa: E402
from config import Settings, get_settings  # noqa: E402
from db import create_client, ensure_indexes  # noqa: E402
from runtime.audio import GroqWhisperService  # noqa: E402
from runtime.context import RuntimeContext  # noqa: E402
from runtime.data import Data  # noqa: E402
from runtime.integrations import CodeRunner, MediaGenerator, RenderClient  # noqa: E402
from runtime.speech import SpeechService  # noqa: E402
from runtime.memory import MemoryService  # noqa: E402
from runtime.llm import CloudflareAdapter, GroqAdapter, LLMProvider, OpenAICompatibleAdapter  # noqa: E402
from runtime.prompt import PromptAssembler  # noqa: E402
from runtime.registry import AppRegistry  # noqa: E402
from runtime.browser import BrowserManager  # noqa: E402
from runtime.sandbox import SandboxManager  # noqa: E402
from runtime.user_keys import UserKeyStore  # noqa: E402
from runtime.session import SessionStore  # noqa: E402

logging.basicConfig(level=logging.INFO, format="%(asctime)s [%(levelname)s] %(name)s: %(message)s")
logger = logging.getLogger("lumia.backend")

ALL_APPS = [ASSISTANT_APP, IDE_APP, VIDEO_STUDIO_APP, RESEARCH_APP, DATA_APP, BROWSER_APP, DOCS_APP, DESIGNER_APP,
            FILES_APP, CREW_APP, MEMORY_APP, CODE_GENERATOR_APP, SETTINGS_APP]
UNSAFE_METHODS = {"POST", "PUT", "PATCH", "DELETE"}


def build_llm(settings: Settings) -> LLMProvider:
    name = (settings.llm_provider or "cloudflare").strip().lower()
    if name == "groq":
        return GroqAdapter(api_key=settings.groq_api_key, default_model=settings.groq_chat_model)
    if name == "openai":
        return OpenAICompatibleAdapter(base_url=settings.openai_base_url, api_key=settings.openai_api_key,
                                       default_model=settings.openai_model)
    return CloudflareAdapter(account_id=settings.cf_account_id, api_token=settings.cf_api_token,
                             default_model=settings.cf_model)


def build_registry() -> AppRegistry:
    registry = AppRegistry()
    for app_def in ALL_APPS:
        registry.register(app_def)
    # Backwards-compatible aliases used by the earlier frontend
    registry.register(replace(VIDEO_STUDIO_APP, app_id="videostudio"))
    registry.register(replace(VIDEO_STUDIO_APP, app_id="video-studio"))
    registry.register(replace(CODE_GENERATOR_APP, app_id="code-generator"))
    return registry


async def build_context(settings: Settings, db: Optional[object] = None, llm: Optional[LLMProvider] = None) -> RuntimeContext:
    """Wire every service. ``db``/``llm`` can be injected (tests)."""
    if not settings.jwt_secret:
        settings.jwt_secret = secrets.token_urlsafe(48)
        logger.warning("JWT_SECRET is not set: generated an ephemeral secret, logins reset on restart")
    if db is None:
        client = create_client(settings.mongodb_uri)
        db = client[settings.mongodb_db]
        if not settings.mongodb_uri.startswith("mongomock"):
            await client.admin.command("ping")  # fail fast on a bad MONGODB_URI
    await ensure_indexes(db)

    data = Data(db, settings)
    ctx = RuntimeContext(
        session_store=SessionStore(db),
        prompt_assembler=PromptAssembler(),
        llm_provider=llm or build_llm(settings),
        app_registry=build_registry(),
        settings=settings,
        whisper_service=GroqWhisperService(api_key=settings.groq_api_key, model=settings.groq_whisper_model),
        db=db,
        data=data,
        user_keys=UserKeyStore(db, settings),
        sandbox=SandboxManager(data, settings),
        browser=BrowserManager(settings),
        media=MediaGenerator(settings),
        speech=SpeechService(settings),
        render=RenderClient(settings.render_service_url, token=settings.render_service_token),
        code_runner=CodeRunner(settings),
        global_tools=lambda tc: [t for t in memory_tools(tc) if t.name in ("remember", "recall")],
    )
    ctx.memory = MemoryService(ctx)
    return ctx


@asynccontextmanager
async def lifespan(app: FastAPI) -> AsyncIterator[None]:
    settings = get_settings()
    if not hasattr(app.state, "ctx"):  # tests may pre-populate app.state.ctx
        app.state.ctx = await build_context(settings)
    ctx: RuntimeContext = app.state.ctx
    if settings.sandbox_provider == "local":
        logger.warning("SANDBOX_PROVIDER=local: IDE commands run on the host and are NOT isolated (dev only)")
    elif not settings.e2b_api_key:
        logger.warning("E2B_API_KEY is not set: AI IDE sandboxes and the Data Analyst are unavailable")
    logger.info("Lumia OS backend online: %d apps, db=%s, llm=%s", len(ctx.app_registry.list_apps()),
                "memory" if settings.mongodb_uri.startswith("mongomock") else "mongodb", settings.llm_provider)
    ctx.sandbox.start_reaper()
    ctx.browser.start_reaper()
    yield
    for task in list(ctx.tasks):
        task.cancel()
    await ctx.sandbox.close_all()
    await ctx.browser.close_all()
    await ctx.close_user_adapters()
    await ctx.code_runner.close_all()
    for closer in (ctx.llm_provider.aclose, ctx.whisper_service.aclose, ctx.media.aclose, ctx.speech.aclose, ctx.render.aclose):
        try:
            await closer()
        except Exception:
            logger.exception("shutdown step failed")
    logger.info("Lumia OS backend stopped")


def create_app(settings: Optional[Settings] = None) -> FastAPI:
    settings = settings or get_settings()
    app = FastAPI(title="Lumia OS API", version="2.0.0", lifespan=lifespan,
                  description="Backend and shared agent runtime for Lumia OS")

    app.add_middleware(CORSMiddleware, allow_origins=settings.cors_origins, allow_credentials=True,
                       allow_methods=["*"], allow_headers=["*"])

    @app.middleware("http")
    async def csrf_origin_check(request: Request, call_next):
        # Cookies are SameSite=Lax; additionally reject state-changing requests from foreign browser origins.
        origin = request.headers.get("origin")
        if request.method in UNSAFE_METHODS and origin and origin not in settings.cors_origins:
            return JSONResponse({"detail": "Origin not allowed"}, status_code=403)
        return await call_next(request)

    for module in (auth, sessions, apps_api, settings_api, keys, audio, tools, ide, video, userdata, browser_api):
        app.include_router(module.router, prefix="/api")

    @app.get("/api/health", tags=["health"])
    async def health():
        ctx: Optional[RuntimeContext] = getattr(app.state, "ctx", None)
        db_ok = False
        if ctx is not None:
            try:
                await ctx.db.users.count_documents({}, limit=1)
                db_ok = True
            except Exception:
                db_ok = False
        return {"status": "ok" if db_ok else "degraded", "os": "Lumia OS", "version": "2.0.0", "database": db_ok}

    return app


app = create_app()

if __name__ == "__main__":
    import uvicorn
    uvicorn.run("main:app", host="0.0.0.0", port=8000, reload=True)
