from __future__ import annotations

import logging
from pathlib import Path
import time
from typing import Any, Optional

from fastapi import APIRouter, Depends, HTTPException, Request
import httpx
from pydantic import BaseModel

from api.auth import current_user, get_ctx, require_admin
from config import Settings, get_settings
from runtime.audio import GroqWhisperService
from runtime.context import RuntimeContext
from runtime.llm import CloudflareAdapter, GroqAdapter, OpenAICompatibleAdapter

logger = logging.getLogger(__name__)

router = APIRouter(tags=["settings"])

PROVIDERS = {"cloudflare", "groq", "openai"}
MODEL_GROUPS = ("default", "assistant", "ide", "video", "memory")


def _mask(secret: str) -> str:
    if not secret:
        return ""
    if len(secret) <= 8:
        return "****"
    return secret[:4] + "..." + secret[-4:]


class SettingsUpdateRequest(BaseModel):
    llm_provider: Optional[str] = None
    cf_account_id: Optional[str] = None
    cf_api_token: Optional[str] = None
    cf_model: Optional[str] = None
    groq_api_key: Optional[str] = None
    groq_whisper_model: Optional[str] = None
    groq_chat_model: Optional[str] = None
    openai_api_key: Optional[str] = None
    openai_base_url: Optional[str] = None
    openai_model: Optional[str] = None
    # model routing: "provider:model" or a bare model name; empty string clears
    default_model: Optional[str] = None
    assistant_model: Optional[str] = None
    ide_model: Optional[str] = None
    video_model: Optional[str] = None
    memory_model: Optional[str] = None


class TestConnectionRequest(BaseModel):
    provider: str  # "cloudflare", "groq_chat", "groq_whisper", "openai"
    account_id: Optional[str] = None
    api_key: Optional[str] = None
    model: Optional[str] = None
    base_url: Optional[str] = None


@router.get("/settings")
async def get_current_settings(user: dict = Depends(current_user), ctx: RuntimeContext = Depends(get_ctx)):
    """Return active provider settings with masked secret credentials."""
    s = ctx.settings
    return {
        "llm_provider": s.llm_provider,
        "models": {k: getattr(s, f"{k}_model") for k in MODEL_GROUPS},
        "cloudflare": {
            "account_id": s.cf_account_id,
            "api_token_preview": _mask(s.cf_api_token),
            "is_token_set": bool(s.cf_api_token and not s.cf_api_token.startswith("your_")),
            "model": s.cf_model,
        },
        "groq": {
            "api_key_preview": _mask(s.groq_api_key),
            "is_key_set": bool(s.groq_api_key and not s.groq_api_key.startswith("your_")),
            "whisper_model": s.groq_whisper_model,
            "chat_model": s.groq_chat_model,
        },
        "openai": {
            "api_key_preview": _mask(s.openai_api_key),
            "is_key_set": bool(s.openai_api_key and not s.openai_api_key.startswith("your_")),
            "base_url": s.openai_base_url,
            "model": s.openai_model,
        },
    }


def _update_env_file(env_path: Path, updates: dict[str, str]) -> None:
    """Safely update or add key=value pairs in .env."""
    lines: list[str] = []
    existing_keys: set[str] = set()

    if env_path.exists():
        content = env_path.read_text(encoding="utf-8", errors="replace")
        for line in content.splitlines():
            stripped = line.strip()
            if stripped and not stripped.startswith("#") and "=" in stripped:
                k, _ = stripped.split("=", 1)
                k = k.strip()
                existing_keys.add(k)
                if k in updates:
                    lines.append(f"{k}={updates[k]}")
                    continue
            lines.append(line)

    for k, v in updates.items():
        if k not in existing_keys:
            lines.append(f"{k}={v}")

    env_path.write_text("\n".join(lines) + "\n", encoding="utf-8")


@router.post("/settings")
async def update_settings(
    body: SettingsUpdateRequest,
    request: Request,
    admin: dict = Depends(require_admin),
    ctx: RuntimeContext = Depends(get_ctx),
):
    """
    Update API keys and active LLM provider.
    Saves to backend/.env and reconfigures active runtime adapters dynamically.
    """
    env_updates: dict[str, str] = {}
    current = ctx.settings

    if body.llm_provider is not None and body.llm_provider.strip().lower() not in PROVIDERS:
        raise HTTPException(422, f"llm_provider must be one of: {', '.join(sorted(PROVIDERS))}")
    # Values are written to .env verbatim: refuse anything that could smuggle in extra lines.
    for value in body.model_dump().values():
        if isinstance(value, str) and ("\n" in value or "\r" in value):
            raise HTTPException(422, "Setting values must be single-line")

    if body.llm_provider is not None:
        current.llm_provider = body.llm_provider.strip().lower()
        env_updates["LLM_PROVIDER"] = current.llm_provider

    if body.cf_account_id is not None:
        current.cf_account_id = body.cf_account_id.strip()
        env_updates["CF_ACCOUNT_ID"] = current.cf_account_id

    if body.cf_api_token is not None and body.cf_api_token.strip():
        current.cf_api_token = body.cf_api_token.strip()
        env_updates["CF_API_TOKEN"] = current.cf_api_token

    if body.cf_model is not None and body.cf_model.strip():
        current.cf_model = body.cf_model.strip()
        env_updates["CF_MODEL"] = current.cf_model

    if body.groq_api_key is not None and body.groq_api_key.strip():
        current.groq_api_key = body.groq_api_key.strip()
        env_updates["GROQ_API_KEY"] = current.groq_api_key

    if body.groq_whisper_model is not None and body.groq_whisper_model.strip():
        current.groq_whisper_model = body.groq_whisper_model.strip()
        env_updates["GROQ_WHISPER_MODEL"] = current.groq_whisper_model

    if body.groq_chat_model is not None and body.groq_chat_model.strip():
        current.groq_chat_model = body.groq_chat_model.strip()
        env_updates["GROQ_CHAT_MODEL"] = current.groq_chat_model

    if body.openai_api_key is not None and body.openai_api_key.strip():
        current.openai_api_key = body.openai_api_key.strip()
        env_updates["OPENAI_API_KEY"] = current.openai_api_key

    if body.openai_base_url is not None and body.openai_base_url.strip():
        current.openai_base_url = body.openai_base_url.strip()
        env_updates["OPENAI_BASE_URL"] = current.openai_base_url

    if body.openai_model is not None and body.openai_model.strip():
        current.openai_model = body.openai_model.strip()
        env_updates["OPENAI_MODEL"] = current.openai_model

    for group in MODEL_GROUPS:  # per-app model routing (empty string clears the override)
        value = getattr(body, f"{group}_model")
        if value is not None:
            setattr(current, f"{group}_model", value.strip())
            env_updates[f"{group.upper()}_MODEL"] = value.strip()

    # Persist to .env
    backend_env = Path(__file__).resolve().parent.parent / ".env"
    _update_env_file(backend_env, env_updates)

    # Re-instantiate LLM provider dynamically in memory
    old_llm = ctx.llm_provider
    provider = current.llm_provider.lower().strip()
    if provider == "groq":
        new_llm = GroqAdapter(
            api_key=current.groq_api_key,
            default_model=current.groq_chat_model,
        )
    elif provider == "openai":
        new_llm = OpenAICompatibleAdapter(
            base_url=current.openai_base_url,
            api_key=current.openai_api_key,
            default_model=current.openai_model,
        )
    else:
        new_llm = CloudflareAdapter(
            account_id=current.cf_account_id,
            api_token=current.cf_api_token,
            default_model=current.cf_model,
        )

    # Re-instantiate Groq Whisper Service
    old_whisper = ctx.whisper_service
    new_whisper = GroqWhisperService(
        api_key=current.groq_api_key,
        model=current.groq_whisper_model,
    )

    ctx.llm_provider = new_llm
    ctx.whisper_service = new_whisper
    request.app.state.ctx = ctx

    # Clean up old connections in background
    try:
        await old_llm.aclose()
        await old_whisper.aclose()
    except Exception:
        pass

    logger.info("Lumia OS settings reloaded dynamically. Active provider: %s", provider)
    return {
        "status": "ok",
        "message": "Settings updated and active runtime reloaded.",
        "provider": provider,
    }


async def probe_provider(provider: str, *, api_key: str = "", account_id: str = "", model: str = "",
                         base_url: str = "") -> dict:
    """Live connectivity probe shared by the admin settings test and the per-user keys test.

    Callers resolve credentials (stored / server default) first; this only applies final model defaults."""
    provider = (provider or "").lower().strip()
    start_time = time.monotonic()

    if provider == "cloudflare":
        account_id = (account_id or "").strip()
        api_token = (api_key or "").strip()
        model = (model or "@cf/zai-org/glm-4.7-flash").lstrip("/")

        if not account_id or not api_token:
            return {"success": False, "message": "Missing Cloudflare Account ID or API Token."}

        url = f"https://api.cloudflare.com/client/v4/accounts/{account_id}/ai/run/{model}"
        headers = {"Authorization": f"Bearer {api_token}", "Content-Type": "application/json"}
        payload = {"messages": [{"role": "user", "content": "ping"}], "max_tokens": 5}

        try:
            async with httpx.AsyncClient(timeout=12.0) as client:
                resp = await client.post(url, headers=headers, json=payload)
                latency = int((time.monotonic() - start_time) * 1000)
                if resp.status_code == 200:
                    return {
                        "success": True,
                        "latency_ms": latency,
                        "message": f"Connected to Cloudflare Workers AI ({model}) successfully!",
                    }
                if resp.status_code == 401:
                    return {
                        "success": False,
                        "latency_ms": latency,
                        "message": "Authentication Error (401): API Token was rejected. Ensure Workers AI permissions are granted.",
                    }
                err_text = resp.text[:200]
                return {
                    "success": False,
                    "latency_ms": latency,
                    "message": f"Cloudflare API Error (HTTP {resp.status_code}): {err_text}",
                }
        except Exception as exc:
            return {"success": False, "message": f"Connection failed: {exc}"}

    elif provider in ("groq", "groq_chat"):
        api_key = (api_key or "").strip()
        model = (model or "llama-3.3-70b-versatile").strip()

        if not api_key:
            return {"success": False, "message": "Missing Groq API Key."}

        url = "https://api.groq.com/openai/v1/chat/completions"
        headers = {"Authorization": f"Bearer {api_key}", "Content-Type": "application/json"}
        payload = {"model": model, "messages": [{"role": "user", "content": "ping"}], "max_tokens": 5}

        try:
            async with httpx.AsyncClient(timeout=12.0) as client:
                resp = await client.post(url, headers=headers, json=payload)
                latency = int((time.monotonic() - start_time) * 1000)
                if resp.status_code == 200:
                    return {
                        "success": True,
                        "latency_ms": latency,
                        "message": f"Connected to Groq Cloud ({model}) successfully!",
                    }
                if resp.status_code == 401:
                    return {
                        "success": False,
                        "latency_ms": latency,
                        "message": "Authentication Error (401): Invalid Groq API Key.",
                    }
                return {
                    "success": False,
                    "latency_ms": latency,
                    "message": f"Groq Error (HTTP {resp.status_code}): {resp.text[:200]}",
                }
        except Exception as exc:
            return {"success": False, "message": f"Connection failed: {exc}"}

    elif provider == "groq_whisper":
        api_key = (api_key or "").strip()
        model = (model or "whisper-large-v3-turbo").strip()

        if not api_key:
            return {"success": False, "message": "Missing Groq API Key for Whisper."}

        # Check model list via Groq API
        url = f"https://api.groq.com/openai/v1/models/{model}"
        headers = {"Authorization": f"Bearer {api_key}"}

        try:
            async with httpx.AsyncClient(timeout=12.0) as client:
                resp = await client.get(url, headers=headers)
                latency = int((time.monotonic() - start_time) * 1000)
                if resp.status_code == 200:
                    return {
                        "success": True,
                        "latency_ms": latency,
                        "message": f"Groq Whisper model '{model}' verified online and ready for audio transcription!",
                    }
                if resp.status_code == 401:
                    return {
                        "success": False,
                        "latency_ms": latency,
                        "message": "Authentication Error (401): Invalid Groq API Key.",
                    }
                return {
                    "success": False,
                    "latency_ms": latency,
                    "message": f"Groq Audio Error (HTTP {resp.status_code}): {resp.text[:200]}",
                }
        except Exception as exc:
            return {"success": False, "message": f"Connection failed: {exc}"}

    elif provider == "openai":
        api_key = (api_key or "").strip()
        base_url = (base_url or "https://api.openai.com/v1").rstrip("/")
        model = (model or "gpt-4o-mini").strip()

        if not api_key:
            return {"success": False, "message": "Missing OpenAI API Key."}

        headers = {"Authorization": f"Bearer {api_key}", "Content-Type": "application/json"}
        payload = {"model": model, "messages": [{"role": "user", "content": "ping"}], "max_tokens": 5}

        try:
            async with httpx.AsyncClient(timeout=12.0) as client:
                resp = await client.post(f"{base_url}/chat/completions", headers=headers, json=payload)
                latency = int((time.monotonic() - start_time) * 1000)
                if resp.status_code == 200:
                    return {
                        "success": True,
                        "latency_ms": latency,
                        "message": f"Connected to OpenAI-compatible provider ({model}) successfully!",
                    }
                return {
                    "success": False,
                    "latency_ms": latency,
                    "message": f"API Error (HTTP {resp.status_code}): {resp.text[:200]}",
                }
        except Exception as exc:
            return {"success": False, "message": f"Connection failed: {exc}"}

    return {"success": False, "message": f"Unsupported provider test: '{provider}'."}


@router.post("/settings/test")
async def test_provider_connection(
    body: TestConnectionRequest,
    admin: dict = Depends(require_admin),
    ctx: RuntimeContext = Depends(get_ctx),
):
    """Perform a live verification test against the chosen provider."""
    s = ctx.settings
    provider = body.provider.lower().strip()
    if provider == "cloudflare":
        creds = dict(api_key=body.api_key or s.cf_api_token, account_id=body.account_id or s.cf_account_id,
                     model=body.model or s.cf_model)
    elif provider in ("groq", "groq_chat"):
        creds = dict(api_key=body.api_key or s.groq_api_key, model=body.model or s.groq_chat_model)
    elif provider == "groq_whisper":
        creds = dict(api_key=body.api_key or s.groq_api_key, model=body.model or s.groq_whisper_model)
    elif provider == "openai":
        creds = dict(api_key=body.api_key or s.openai_api_key, base_url=body.base_url or s.openai_base_url,
                     model=body.model or s.openai_model)
    else:
        creds = {}
    return await probe_provider(provider, **creds)
