from __future__ import annotations

import json
import os
import re
from pathlib import Path
from typing import Annotated, Any, List, Literal, Optional
from pydantic import Field, field_validator
from pydantic_settings import BaseSettings, NoDecode, SettingsConfigDict

BACKEND_ENV = Path(__file__).resolve().parent / ".env"
ROOT_ENV = Path(__file__).resolve().parent.parent / ".env"
ENV_PATH = BACKEND_ENV if BACKEND_ENV.exists() else (ROOT_ENV if ROOT_ENV.exists() else Path(".env"))


class Settings(BaseSettings):
    model_config = SettingsConfigDict(
        env_file=str(ENV_PATH),
        env_file_encoding="utf-8",
        extra="ignore",
        populate_by_name=True,
    )

    # Provider selection: "auto", "cloudflare", "groq", "google", or "nvidia"
    llm_provider: str = Field(default="auto", alias="LLM_PROVIDER")

    # Cloudflare Workers AI configuration
    cf_account_id: str = Field(default="", alias="CF_ACCOUNT_ID")
    cf_api_token: str = Field(default="", alias="CF_API_TOKEN")
    cf_key_pool: str = Field(default="", alias="CLOUDFLARE_KEY_POOL")
    cf_key_pool_alt: str = Field(default="", alias="CF_KEY_POOL")
    cloudfare_api_key: str = Field(default="", alias="CLOUDFARE_API_KEY")
    cloudfare_account_id: str = Field(default="", alias="CLOUDFARE_ACCOUNT_ID")
    cf_model: str = Field(default="", alias="CF_MODEL")

    # Groq Cloud configuration (Whisper STT & LPU LLM)
    groq_api_key: str = Field(default="", alias="GROQ_API_KEY")
    groq_key_pool: str = Field(default="", alias="GROQ_KEY_POOL")
    groq_whisper_model: str = Field(
        default="whisper-large-v3-turbo",
        alias="GROQ_WHISPER_MODEL",
    )
    groq_chat_model: str = Field(default="", alias="GROQ_CHAT_MODEL")

    # Google Gemini configuration
    google_api_key: str = Field(default="", alias="GOOGLE_API_KEY")
    google_key_pool: str = Field(default="", alias="GOOGLE_KEY_POOL")
    google_model: str = Field(default="", alias="GOOGLE_MODEL")

    # NVIDIA NIM configuration
    nvidia_api_key: str = Field(default="", alias="NVIDIA_API_KEY")
    nvidia_key_pool: str = Field(default="", alias="NVIDIA_KEY_POOL")
    nvidia_model: str = Field(default="", alias="NVIDIA_MODEL")

    # Optional pool encryption hex key (falls back to HKDF derived from JWT_SECRET)
    encryption_key: str = Field(default="", alias="ENCRYPTION_KEY")

    # Legacy OpenAI-compatible TTS fields (kept for runtime/speech.py)
    openai_api_key: str = Field(default="", alias="OPENAI_API_KEY")
    openai_base_url: str = Field(default="https://api.openai.com/v1", alias="OPENAI_BASE_URL")
    openai_model: str = Field(default="gpt-4o-mini", alias="OPENAI_MODEL")

    # MongoDB ("mongomock://" = in-process memory DB for local dev/tests; data is lost on restart)
    mongodb_uri: str = Field(default="mongodb://localhost:27017", alias="MONGODB_URI")
    mongodb_db: str = Field(default="lumia_os", alias="MONGODB_DB")

    # Auth
    jwt_secret: str = Field(default="", alias="JWT_SECRET")
    access_ttl_min: int = Field(default=15, alias="ACCESS_TTL_MIN")
    refresh_ttl_days: int = Field(default=30, alias="REFRESH_TTL_DAYS")
    cookie_secure: bool = Field(default=False, alias="COOKIE_SECURE")
    cookie_samesite: Literal["lax", "strict", "none"] = Field(default="lax", alias="COOKIE_SAMESITE")
    auth_rate_limit_per_min: int = Field(default=10, alias="AUTH_RATE_LIMIT_PER_MIN")

    # Sandboxes ("e2b" = E2B cloud sandboxes; "local" = host subprocess, DEV ONLY, not isolated)
    sandbox_provider: str = Field(default="e2b", alias="SANDBOX_PROVIDER")
    e2b_api_key: str = Field(default="", alias="E2B_API_KEY")
    e2b_template: str = Field(default="w8nsi6t1fzavj1rthqok", alias="E2B_TEMPLATE")  # qbit-system: docs/sandbox/system.md
    e2b_template_node: str = Field(default="", alias="E2B_TEMPLATE_NODE")  # optional per-kind overrides
    e2b_template_python: str = Field(default="", alias="E2B_TEMPLATE_PYTHON")
    # Real browser (Chromium in an E2B sandbox): template built by browser_template.py; missing -> base template + install
    e2b_template_browser: str = Field(default="lumia-browser", alias="E2B_TEMPLATE_BROWSER")
    sandbox_idle_sec: int = Field(default=900, alias="SANDBOX_IDLE_SEC")
    max_sandboxes_per_user: int = Field(default=2, alias="MAX_SANDBOXES_PER_USER")

    # Storage & media
    data_dir: str = Field(default="data", alias="DATA_DIR")
    max_upload_mb: int = Field(default=500, alias="MAX_UPLOAD_MB")
    public_base_url: str = Field(
        default_factory=lambda: os.getenv("RENDER_EXTERNAL_URL") or "http://localhost:8000",
        alias="PUBLIC_BASE_URL",
    )
    render_service_url: str = Field(default="http://localhost:4000", alias="RENDER_SERVICE_URL")
    render_service_token: str = Field(default="", alias="RENDER_SERVICE_TOKEN")
    cf_image_model: str = Field(default="@cf/black-forest-labs/flux-1-schnell", alias="CF_IMAGE_MODEL")
    cf_tts_model: str = Field(default="@cf/myshell-ai/melotts", alias="CF_TTS_MODEL")  # video voiceover + last-resort speech

    # Assistant voice (runtime/speech.py): providers tried in order; a failing provider is skipped for 10 minutes.
    tts_providers: str = Field(default="groq,cloudflare,openai", alias="TTS_PROVIDERS")
    tts_groq_model: str = Field(default="canopylabs/orpheus-v1-english", alias="TTS_GROQ_MODEL")
    tts_groq_voice: str = Field(default="autumn", alias="TTS_GROQ_VOICE")
    tts_cf_model: str = Field(default="@cf/deepgram/aura-1", alias="TTS_CF_MODEL")
    tts_cf_voice: str = Field(default="luna", alias="TTS_CF_VOICE")
    tts_openai_model: str = Field(default="gpt-4o-mini-tts", alias="TTS_OPENAI_MODEL")
    tts_openai_voice: str = Field(default="nova", alias="TTS_OPENAI_VOICE")
    tts_rate_per_min: int = Field(default=120, alias="TTS_RATE_PER_MIN")

    # AI runtime limits (runtime/agent_runner.py, api/sessions.py); budget 0 = unlimited
    ai_daily_token_budget: int = Field(default=0, alias="AI_DAILY_TOKEN_BUDGET")
    ai_rate_per_min: int = Field(default=30, alias="AI_RATE_PER_MIN")
    ai_max_concurrent_turns: int = Field(default=3, alias="AI_MAX_CONCURRENT_TURNS")
    ai_turn_timeout_seconds: int = Field(default=900, alias="AI_TURN_TIMEOUT_SECONDS")
    approval_ttl_seconds: int = Field(default=900, alias="APPROVAL_TTL_SECONDS")

    # Per-app-group model routing: "provider:model" (cloudflare|groq|google|nvidia) or just "model" on the active provider.
    # Empty = dynamic catalog auto-selection.
    default_model: str = Field(default="", alias="DEFAULT_MODEL")
    assistant_model: str = Field(default="", alias="ASSISTANT_MODEL")
    ide_model: str = Field(default="", alias="IDE_MODEL")
    video_model: str = Field(default="", alias="VIDEO_MODEL")
    memory_model: str = Field(default="", alias="MEMORY_MODEL")
    # Learn durable facts about the user automatically after each conversation turn (one extra LLM call).
    memory_autolearn: bool = Field(default=True, alias="MEMORY_AUTOLEARN")

    # Connectors / MCP / Automation (PRD v3 §14): all optional; a connector is hidden until configured
    telegram_bot_token: str = Field(default="", alias="TELEGRAM_BOT_TOKEN")
    telegram_mode: str = Field(default="webhook", alias="TELEGRAM_MODE")  # webhook | polling (dev)
    telegram_bot_username: str = Field(default="", alias="TELEGRAM_BOT_USERNAME")
    telegram_webhook_secret: str = Field(default="", alias="TELEGRAM_WEBHOOK_SECRET")
    notion_client_id: str = Field(default="", alias="NOTION_CLIENT_ID")
    notion_client_secret: str = Field(default="", alias="NOTION_CLIENT_SECRET")
    google_client_id: str = Field(default="", alias="GOOGLE_CLIENT_ID")
    google_client_secret: str = Field(default="", alias="GOOGLE_CLIENT_SECRET")
    google_pubsub_topic: str = Field(default="", alias="GOOGLE_PUBSUB_TOPIC")
    mcp_allow_stdio: bool = Field(default=False, alias="MCP_ALLOW_STDIO")
    mcp_call_timeout_sec: int = Field(default=60, alias="MCP_CALL_TIMEOUT_SEC")
    connector_tool_budget: int = Field(default=24, alias="CONNECTOR_TOOL_BUDGET")
    automation_workers: int = Field(default=4, alias="AUTOMATION_WORKERS")
    automation_max_active_per_user: int = Field(default=50, alias="AUTOMATION_MAX_ACTIVE_PER_USER")
    automation_runs_per_day: int = Field(default=500, alias="AUTOMATION_RUNS_PER_DAY")
    automation_run_retention_days: int = Field(default=30, alias="AUTOMATION_RUN_RETENTION_DAYS")
    automation_webhook_per_min: int = Field(default=60, alias="AUTOMATION_WEBHOOK_PER_MIN")
    lumia_mcp_enabled: bool = Field(default=True, alias="LUMIA_MCP_ENABLED")
    lumia_consent_in_app: bool = Field(default=False, alias="LUMIA_CONSENT_IN_APP")  # OAuth consent in the frontend (/oauth/consent) instead of the built-in HTML page

    # CORS Allowed Origins
    cors_origins: Annotated[List[str], NoDecode] = Field(
        default=["http://localhost:3000", "http://localhost:3001", "http://127.0.0.1:3000"],
        alias="CORS_ORIGINS",
    )
    cors_origin_regex: str = Field(default="", alias="CORS_ORIGIN_REGEX")

    @field_validator("cookie_samesite", mode="before")
    @classmethod
    def _normalize_samesite(cls, value: Any) -> str:
        raw = str(value or "lax").strip().lower()
        return raw

    @field_validator("public_base_url", mode="before")
    @classmethod
    def _fallback_public_url(cls, value: Any) -> str:
        raw = str(value or "").strip().rstrip("/")
        if raw:
            return raw
        return (os.getenv("RENDER_EXTERNAL_URL") or "http://localhost:8000").strip().rstrip("/")

    @field_validator("cors_origins", mode="before")
    @classmethod
    def _parse_cors_origins(cls, value: Any) -> List[str]:
        if isinstance(value, str):
            raw = value.strip()
            if not raw:
                return ["http://localhost:3000", "http://localhost:3001", "http://127.0.0.1:3000"]
            if raw.startswith("["):
                items = json.loads(raw)
            else:
                items = [part.strip() for part in raw.split(",")]
        elif isinstance(value, (list, tuple, set)):
            items = list(value)
        else:
            return ["http://localhost:3000", "http://localhost:3001", "http://127.0.0.1:3000"]
        return [str(item).strip().rstrip("/") for item in items if str(item).strip()]


def is_origin_allowed(settings: Any, origin: Optional[str]) -> bool:
    """Match an Origin header against configured CORS_ORIGINS or optional CORS_ORIGIN_REGEX."""
    if not origin:
        return True
    normalized = origin.strip().rstrip("/")
    allowed = [str(o).strip().rstrip("/") for o in (getattr(settings, "cors_origins", None) or [])]
    if normalized in allowed:
        return True
    pattern = (getattr(settings, "cors_origin_regex", "") or "").strip()
    if pattern:
        try:
            return bool(re.fullmatch(pattern, normalized))
        except re.error:
            return False
    return False


def get_settings() -> Settings:
    return Settings()
