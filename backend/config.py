from __future__ import annotations

import os
from pathlib import Path
from typing import List
from pydantic import Field
from pydantic_settings import BaseSettings, SettingsConfigDict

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

    # Provider selection: "cloudflare", "groq", or "openai"
    llm_provider: str = Field(default="cloudflare", alias="LLM_PROVIDER")

    # Cloudflare Workers AI configuration (Primary LLM Provider)
    cf_account_id: str = Field(default="", alias="CF_ACCOUNT_ID")
    cf_api_token: str = Field(default="", alias="CF_API_TOKEN")
    cf_model: str = Field(
        default="@cf/zai-org/glm-4.7-flash",
        alias="CF_MODEL",
    )

    # Groq Cloud configuration (Whisper STT & optional ultra-fast LLM)
    groq_api_key: str = Field(default="", alias="GROQ_API_KEY")
    groq_whisper_model: str = Field(
        default="whisper-large-v3-turbo",
        alias="GROQ_WHISPER_MODEL",
    )
    groq_chat_model: str = Field(
        default="llama-3.3-70b-versatile",
        alias="GROQ_CHAT_MODEL",
    )

    # OpenAI-compatible configuration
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
    auth_rate_limit_per_min: int = Field(default=10, alias="AUTH_RATE_LIMIT_PER_MIN")

    # Sandboxes ("e2b" = E2B cloud sandboxes; "local" = host subprocess, DEV ONLY, not isolated)
    sandbox_provider: str = Field(default="e2b", alias="SANDBOX_PROVIDER")
    e2b_api_key: str = Field(default="", alias="E2B_API_KEY")
    e2b_template: str = Field(default="lumia-os", alias="E2B_TEMPLATE")  # 4 GB template built by lumia_template.py
    e2b_template_node: str = Field(default="", alias="E2B_TEMPLATE_NODE")  # optional per-kind overrides
    e2b_template_python: str = Field(default="", alias="E2B_TEMPLATE_PYTHON")
    # Real browser (Chromium in an E2B sandbox): template built by browser_template.py; missing -> base template + install
    e2b_template_browser: str = Field(default="lumia-browser", alias="E2B_TEMPLATE_BROWSER")
    sandbox_idle_sec: int = Field(default=900, alias="SANDBOX_IDLE_SEC")
    max_sandboxes_per_user: int = Field(default=2, alias="MAX_SANDBOXES_PER_USER")

    # Storage & media
    data_dir: str = Field(default="data", alias="DATA_DIR")
    max_upload_mb: int = Field(default=500, alias="MAX_UPLOAD_MB")
    public_base_url: str = Field(default="http://localhost:8000", alias="PUBLIC_BASE_URL")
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

    # Per-app-group model routing: "provider:model" (cloudflare|groq|openai) or just "model" on the active provider.
    # Empty = the provider's own default model.
    default_model: str = Field(default="", alias="DEFAULT_MODEL")
    assistant_model: str = Field(default="", alias="ASSISTANT_MODEL")
    ide_model: str = Field(default="", alias="IDE_MODEL")
    video_model: str = Field(default="", alias="VIDEO_MODEL")
    memory_model: str = Field(default="", alias="MEMORY_MODEL")
    # Learn durable facts about the user automatically after each conversation turn (one extra LLM call).
    memory_autolearn: bool = Field(default=True, alias="MEMORY_AUTOLEARN")

    # CORS Allowed Origins
    cors_origins: List[str] = Field(
        default=["http://localhost:3000", "http://localhost:3001", "http://127.0.0.1:3000"],
        alias="CORS_ORIGINS",
    )


def get_settings() -> Settings:
    return Settings()
