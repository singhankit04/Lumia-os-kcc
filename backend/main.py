from __future__ import annotations

import asyncio
import logging
import secrets
import sys
from contextlib import asynccontextmanager
from dataclasses import replace
from pathlib import Path
from typing import AsyncIterator, Optional

BACKEND_DIR = Path(__file__).resolve().parent
if str(BACKEND_DIR) not in sys.path:
    sys.path.insert(0, str(BACKEND_DIR))

from fastapi import FastAPI, Request  # noqa: E402
from fastapi.middleware.cors import CORSMiddleware  # noqa: E402
from fastapi.responses import JSONResponse  # noqa: E402

from api import admin as admin_api, auth, apps as apps_api, audio, browser as browser_api, ide, keys, llm as llm_api, sessions, settings as settings_api, tools, userdata, video  # noqa: E402
from apps import (ASSISTANT_APP, BROWSER_APP, CODE_GENERATOR_APP, CREW_APP, DATA_APP, DESIGNER_APP, DOCS_APP,  # noqa: E402
                  FILES_APP, IDE_APP, MEMORY_APP, RESEARCH_APP, SETTINGS_APP, VIDEO_STUDIO_APP, AUTOMATION_APP)
from apps.common import memory_tools  # noqa: E402
from apps.ide import prewarm_hook as IDE_APP_PREWARM  # noqa: E402
from config import Settings, get_settings, is_origin_allowed  # noqa: E402
from connector import ConnectorService  # noqa: E402
from connector import api as connector_api  # noqa: E402
from db import create_client, ensure_indexes  # noqa: E402
from llm.catalog.store import catalog_store  # noqa: E402
from llm.catalog.synchronizer import synchronizer  # noqa: E402
from llm.client_factory import LLMProvider, LumiaLLMBridge, close_all_cached_clients  # noqa: E402
from llm.rotation import SUPPORTED_PROVIDERS, key_manager, normalize_provider, split_key_pool  # noqa: E402
from runtime import obs  # noqa: E402
from runtime.approvals import ApprovalBroker, UsageMeter  # noqa: E402
from runtime.audio import GroqWhisperService  # noqa: E402
from runtime.context import RuntimeContext  # noqa: E402
from runtime.data import Data  # noqa: E402
from runtime.integrations import CodeRunner, MediaGenerator, RenderClient  # noqa: E402
from runtime.speech import SpeechService  # noqa: E402
from runtime.memory import MemoryService  # noqa: E402
from runtime.prompt import PromptAssembler  # noqa: E402
from runtime.registry import AppRegistry  # noqa: E402
from runtime.browser import BrowserManager  # noqa: E402
from runtime.sandbox import SandboxManager  # noqa: E402
from runtime.user_keys import UserKeyStore  # noqa: E402
from runtime.session import SessionStore  # noqa: E402

obs.install_logging()  # request_id / turn_id on every log record
logging.basicConfig(level=logging.INFO, format=obs.LOG_FORMAT)
for _noisy in ("httpx", "httpcore"):  # request URLs can carry API keys in the query string (e.g. Google ?key=)
    logging.getLogger(_noisy).setLevel(logging.WARNING)
logger = logging.getLogger("lumia.backend")

ALL_APPS = [ASSISTANT_APP, IDE_APP, VIDEO_STUDIO_APP, RESEARCH_APP, DATA_APP, BROWSER_APP, DOCS_APP, DESIGNER_APP,
            FILES_APP, CREW_APP, MEMORY_APP, CODE_GENERATOR_APP, SETTINGS_APP, AUTOMATION_APP]
UNSAFE_METHODS = {"POST", "PUT", "PATCH", "DELETE"}


def build_llm(settings: Settings) -> LLMProvider:
    prov = normalize_provider(settings.llm_provider or "auto")
    if prov not in SUPPORTED_PROVIDERS:
        prov = "auto"
    default_model = (settings.default_model or "").strip() or "auto"
    if default_model == "auto" and prov in SUPPORTED_PROVIDERS:
        per_prov = {
            "cloudflare": settings.cf_model,
            "groq": settings.groq_chat_model,
            "google": settings.google_model,
            "nvidia": settings.nvidia_model,
        }.get(prov, "")
        default_model = (per_prov or "").strip() or "auto"
    return LumiaLLMBridge(
        provider=prov,
        default_model=default_model,
        pool_manager=key_manager,
        allow_provider_fallback=(prov == "auto"),
    )


def build_registry() -> AppRegistry:
    registry = AppRegistry()
    for app_def in ALL_APPS:
        registry.register(app_def)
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
            await client.admin.command("ping")
    await ensure_indexes(db)

    catalog_store.set_db(db)
    enc_secret = settings.encryption_key or settings.jwt_secret
    key_manager.configure_persistence(db=db, encryption_secret=enc_secret, settings=settings)
    await key_manager.load_from_db(db, enc_secret)
    key_manager.load_from_settings(settings)

    groq_keys = split_key_pool([settings.groq_key_pool, settings.groq_api_key])
    whisper_key = groq_keys[0] if groq_keys else ""

    data = Data(db, settings)
    ctx = RuntimeContext(
        session_store=SessionStore(db),
        prompt_assembler=PromptAssembler(),
        llm_provider=llm or build_llm(settings),
        app_registry=build_registry(),
        settings=settings,
        whisper_service=GroqWhisperService(
            api_key=whisper_key,
            model=settings.groq_whisper_model,
            pool_manager=key_manager,
        ),
        db=db,
        data=data,
        user_keys=UserKeyStore(db, settings),
        sandbox=SandboxManager(data, settings),
        browser=BrowserManager(settings),
        media=MediaGenerator(settings),
        speech=SpeechService(settings),
        render=RenderClient(settings.render_service_url, token=settings.render_service_token),
        code_runner=CodeRunner(settings),
        key_manager=key_manager,
        global_tools=lambda tc: [t for t in memory_tools(tc) if t.name in ("remember", "recall")],
    )
    ctx.memory = MemoryService(ctx)
    ctx.connectors = ConnectorService(db, settings)
    ctx.connectors.ctx = ctx  # lets connector workers (Telegram polling) run agent turns
    ctx.connector_tools = ctx.connectors.connector_tools
    ctx.approvals = ApprovalBroker(db, ttl=settings.approval_ttl_seconds)
    ctx.usage = UsageMeter(db, settings.ai_daily_token_budget)
    if settings.sandbox_provider != "local":  # local dev/test sandboxes are the host: never run installs there unasked
        ctx.sandbox.on_fresh = IDE_APP_PREWARM(ctx.sandbox)
    return ctx


@asynccontextmanager
async def lifespan(app: FastAPI) -> AsyncIterator[None]:
    settings = getattr(app.state, "_settings", None) or get_settings()
    if not hasattr(app.state, "ctx"):
        app.state.ctx = await build_context(settings)
    ctx: RuntimeContext = app.state.ctx
    if settings.sandbox_provider == "local":
        logger.warning("SANDBOX_PROVIDER=local: IDE commands run on the host and are NOT isolated (dev only)")
    elif not settings.e2b_api_key:
        logger.warning("E2B_API_KEY is not set: AI IDE sandboxes and the Data Analyst are unavailable")
    logger.info(
        "Lumia OS backend online: %d apps, db=%s, llm=%s",
        len(ctx.app_registry.list_apps()),
        "memory" if settings.mongodb_uri.startswith("mongomock") else "mongodb",
        settings.llm_provider,
    )
    ctx.sandbox.start_reaper()
    ctx.browser.start_reaper()
    if ctx.connectors is not None:
        await ctx.connectors.start()

    # Background dynamic catalog discovery & key health probing
    for coro in (
        synchronizer.sync_all_providers(),
        synchronizer.start_periodic_sync(interval_hours=6),
        key_manager.run_health_prober(),
        key_manager.sync_stats_to_db(),
    ):
        task = asyncio.create_task(coro)
        ctx.tasks.add(task)
        task.add_done_callback(ctx.tasks.discard)

    yield
    if ctx.connectors is not None:
        await ctx.connectors.stop()
    for task in list(ctx.tasks):
        task.cancel()
    await ctx.sandbox.close_all()
    await ctx.browser.close_all()
    await ctx.close_user_adapters()
    await close_all_cached_clients()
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
    app.state._settings = settings

    app.add_middleware(
        CORSMiddleware,
        allow_origins=settings.cors_origins,
        allow_origin_regex=settings.cors_origin_regex or None,
        allow_credentials=True,
        allow_methods=["*"],
        allow_headers=["*"],
    )

    @app.middleware("http")
    async def request_ids(request: Request, call_next):
        rid = (request.headers.get("x-request-id") or "")[:64] or obs.new_id("r")
        token = obs.request_id.set(rid)
        try:
            response = await call_next(request)
        finally:
            obs.request_id.reset(token)
        response.headers["X-Request-ID"] = rid
        return response

    @app.middleware("http")
    async def csrf_origin_check(request: Request, call_next):
        origin = request.headers.get("origin")
        if request.method in UNSAFE_METHODS and not is_origin_allowed(settings, origin):
            return JSONResponse({"detail": "Origin not allowed"}, status_code=403)
        return await call_next(request)

    for module in (auth, admin_api, sessions, apps_api, settings_api, keys, llm_api, audio, tools, ide, video, userdata, browser_api):
        app.include_router(module.router, prefix="/api")
    app.include_router(connector_api.router, prefix="/api")
    app.include_router(connector_api.root_router)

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

    reload_excludes = [
        str(p.resolve())
        for p in (
            BACKEND_DIR / "venv",
            BACKEND_DIR / ".venv",
            BACKEND_DIR / "data",
            BACKEND_DIR / "tests",
            BACKEND_DIR / "__pycache__",
            BACKEND_DIR.parent / ".pytest_cache",
        )
        if p.is_dir()
    ] + ["*.pyc", "*.pyo"]
    uvicorn.run(
        "main:app",
        host="0.0.0.0",
        port=8000,
        reload=True,
        reload_excludes=reload_excludes,
    )
