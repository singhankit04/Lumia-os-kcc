"""Admin server-wide LLM settings, connection probing, and key pool management."""
from __future__ import annotations

import logging
import time
from pathlib import Path
from typing import Optional

import httpx
from fastapi import APIRouter, Depends, HTTPException, Request
from pydantic import BaseModel

from api.auth import current_user, get_ctx, require_admin
from llm.catalog.synchronizer import synchronizer
from llm.client_factory import LumiaLLMBridge, close_all_cached_clients
from llm.rotation import (
    SUPPORTED_PROVIDERS,
    format_cloudflare_key,
    normalize_provider,
    split_key_pool,
)
from runtime.audio import GroqWhisperService
from runtime.context import RuntimeContext

logger = logging.getLogger(__name__)

router = APIRouter(tags=["settings"])

PROVIDERS = {"auto", *SUPPORTED_PROVIDERS}
MODEL_GROUPS = ("default", "assistant", "ide", "video", "memory")


def _mask(secret: str) -> str:
    if not secret:
        return ""
    if len(secret) <= 8:
        return "****"
    return secret[:4] + "..." + secret[-4:]


def _mask_pool(raw_pool: str) -> list[str]:
    return [_mask(k) for k in split_key_pool(raw_pool)]


class SettingsUpdateRequest(BaseModel):
    llm_provider: Optional[str] = None
    cf_account_id: Optional[str] = None
    cf_api_token: Optional[str] = None
    cf_key_pool: Optional[str] = None
    cf_model: Optional[str] = None
    groq_api_key: Optional[str] = None
    groq_key_pool: Optional[str] = None
    groq_whisper_model: Optional[str] = None
    groq_chat_model: Optional[str] = None
    google_api_key: Optional[str] = None
    google_key_pool: Optional[str] = None
    google_model: Optional[str] = None
    nvidia_api_key: Optional[str] = None
    nvidia_key_pool: Optional[str] = None
    nvidia_model: Optional[str] = None
    default_model: Optional[str] = None
    assistant_model: Optional[str] = None
    ide_model: Optional[str] = None
    video_model: Optional[str] = None
    memory_model: Optional[str] = None


class TestConnectionRequest(BaseModel):
    provider: str  # "cloudflare", "groq_chat", "groq_whisper", "google", "nvidia"
    account_id: Optional[str] = None
    api_key: Optional[str] = None
    model: Optional[str] = None


class PoolKeyAddRequest(BaseModel):
    provider: str
    api_key: str
    account_id: Optional[str] = None
    label: str = ""


def _cloudflare_server_keys(s) -> tuple[str, list[str]]:
    """Return `(preferred_account_id, combined account_id:token pairs)` for Cloudflare server config."""
    acct_alt = (getattr(s, "cloudfare_account_id", "") or "").strip()
    acct_prim = (getattr(s, "cf_account_id", "") or "").strip()
    alt_toks = split_key_pool(getattr(s, "cloudfare_api_key", ""))
    pool_toks = split_key_pool([getattr(s, "cf_key_pool", ""), getattr(s, "cf_key_pool_alt", "")])
    prim_toks = split_key_pool(getattr(s, "cf_api_token", ""))

    pairs: list[str] = []
    if alt_toks:
        acct = acct_alt or acct_prim
        for t in alt_toks:
            pairs.append(format_cloudflare_key(acct, t) if acct else t)
    for t in pool_toks:
        acct = acct_alt or acct_prim
        pairs.append(format_cloudflare_key(acct, t) if acct else t)
    for t in prim_toks:
        acct = acct_prim or acct_alt
        pairs.append(format_cloudflare_key(acct, t) if acct else t)

    dedup = split_key_pool(pairs)
    preferred_acct = acct_alt if (acct_alt and alt_toks) else (acct_prim or acct_alt)
    return preferred_acct, dedup


@router.get("/settings")
async def get_current_settings(user: dict = Depends(current_user), ctx: RuntimeContext = Depends(get_ctx)):
    """Return active provider settings with masked secret credentials."""
    s = ctx.settings
    cf_acct, cf_keys = _cloudflare_server_keys(s)
    cf_tok_only = [k.split(":", 1)[1] if ":" in k else k for k in cf_keys]
    groq_keys = split_key_pool([s.groq_key_pool, s.groq_api_key])
    google_keys = split_key_pool([s.google_key_pool, s.google_api_key])
    nvidia_keys = split_key_pool([s.nvidia_key_pool, s.nvidia_api_key])

    return {
        "llm_provider": s.llm_provider,
        "models": {k: getattr(s, f"{k}_model") for k in MODEL_GROUPS},
        "cloudflare": {
            "account_id": cf_acct,
            "api_token_preview": _mask(cf_tok_only[0]) if cf_tok_only else "",
            "pool_previews": [_mask(k) for k in cf_tok_only],
            "key_count": len(cf_tok_only),
            "is_token_set": bool(cf_tok_only),
            "model": s.cf_model,
        },
        "groq": {
            "api_key_preview": _mask(groq_keys[0]) if groq_keys else "",
            "pool_previews": [_mask(k) for k in groq_keys],
            "key_count": len(groq_keys),
            "is_key_set": bool(groq_keys),
            "whisper_model": s.groq_whisper_model,
            "chat_model": s.groq_chat_model,
        },
        "google": {
            "api_key_preview": _mask(google_keys[0]) if google_keys else "",
            "pool_previews": [_mask(k) for k in google_keys],
            "key_count": len(google_keys),
            "is_key_set": bool(google_keys),
            "model": s.google_model,
        },
        "nvidia": {
            "api_key_preview": _mask(nvidia_keys[0]) if nvidia_keys else "",
            "pool_previews": [_mask(k) for k in nvidia_keys],
            "key_count": len(nvidia_keys),
            "is_key_set": bool(nvidia_keys),
            "model": s.nvidia_model,
        },
    }


def _update_env_file(env_path: Path, updates: dict[str, str]) -> None:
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
    """Update server provider keys/pools, persist to backend/.env, and reload runtime adapters."""
    env_updates: dict[str, str] = {}
    current = ctx.settings

    if body.llm_provider is not None:
        norm_p = "auto" if body.llm_provider.strip().lower() == "auto" else normalize_provider(body.llm_provider)
        if norm_p not in PROVIDERS:
            raise HTTPException(422, f"llm_provider must be one of: {', '.join(sorted(PROVIDERS))}")
        current.llm_provider = norm_p
        env_updates["LLM_PROVIDER"] = norm_p

    for field_name, value in body.model_dump().items():
        if isinstance(value, str) and ("\n" in value or "\r" in value):
            # Allow multi-line key pools to be normalized to comma-separated before saving to .env
            if field_name.endswith(("_api_key", "_api_token", "_key_pool")):
                continue
            raise HTTPException(422, "Setting values must be single-line")

    if body.cf_account_id is not None:
        current.cf_account_id = body.cf_account_id.strip()
        env_updates["CF_ACCOUNT_ID"] = current.cf_account_id

    if body.cf_api_token is not None and body.cf_api_token.strip():
        tokens = split_key_pool(body.cf_api_token)
        current.cf_api_token = tokens[0] if len(tokens) == 1 else ",".join(tokens)
        env_updates["CF_API_TOKEN"] = current.cf_api_token

    if body.cf_key_pool is not None:
        tokens = split_key_pool(body.cf_key_pool)
        current.cf_key_pool = ",".join(tokens)
        env_updates["CLOUDFLARE_KEY_POOL"] = current.cf_key_pool

    if body.cf_model is not None:
        current.cf_model = body.cf_model.strip()
        env_updates["CF_MODEL"] = current.cf_model

    if body.groq_api_key is not None and body.groq_api_key.strip():
        keys = split_key_pool(body.groq_api_key)
        current.groq_api_key = keys[0] if len(keys) == 1 else ",".join(keys)
        env_updates["GROQ_API_KEY"] = current.groq_api_key

    if body.groq_key_pool is not None:
        keys = split_key_pool(body.groq_key_pool)
        current.groq_key_pool = ",".join(keys)
        env_updates["GROQ_KEY_POOL"] = current.groq_key_pool

    if body.groq_whisper_model is not None and body.groq_whisper_model.strip():
        current.groq_whisper_model = body.groq_whisper_model.strip()
        env_updates["GROQ_WHISPER_MODEL"] = current.groq_whisper_model

    if body.groq_chat_model is not None:
        current.groq_chat_model = body.groq_chat_model.strip()
        env_updates["GROQ_CHAT_MODEL"] = current.groq_chat_model

    if body.google_api_key is not None and body.google_api_key.strip():
        keys = split_key_pool(body.google_api_key)
        current.google_api_key = keys[0] if len(keys) == 1 else ",".join(keys)
        env_updates["GOOGLE_API_KEY"] = current.google_api_key

    if body.google_key_pool is not None:
        keys = split_key_pool(body.google_key_pool)
        current.google_key_pool = ",".join(keys)
        env_updates["GOOGLE_KEY_POOL"] = current.google_key_pool

    if body.google_model is not None:
        current.google_model = body.google_model.strip()
        env_updates["GOOGLE_MODEL"] = current.google_model

    if body.nvidia_api_key is not None and body.nvidia_api_key.strip():
        keys = split_key_pool(body.nvidia_api_key)
        current.nvidia_api_key = keys[0] if len(keys) == 1 else ",".join(keys)
        env_updates["NVIDIA_API_KEY"] = current.nvidia_api_key

    if body.nvidia_key_pool is not None:
        keys = split_key_pool(body.nvidia_key_pool)
        current.nvidia_key_pool = ",".join(keys)
        env_updates["NVIDIA_KEY_POOL"] = current.nvidia_key_pool

    if body.nvidia_model is not None:
        current.nvidia_model = body.nvidia_model.strip()
        env_updates["NVIDIA_MODEL"] = current.nvidia_model

    for group in MODEL_GROUPS:
        value = getattr(body, f"{group}_model")
        if value is not None:
            setattr(current, f"{group}_model", value.strip())
            env_updates[f"{group.upper()}_MODEL"] = value.strip()

    backend_env = Path(__file__).resolve().parent.parent / ".env"
    if env_updates:
        _update_env_file(backend_env, env_updates)

    # Reload server KeyManager pools dynamically
    _, cf_pairs = _cloudflare_server_keys(current)
    ctx.key_manager.reload_env_provider("cloudflare", [k for k in cf_pairs if ":" in k])
    ctx.key_manager.reload_env_provider("groq", split_key_pool([current.groq_key_pool, current.groq_api_key]))
    ctx.key_manager.reload_env_provider("google", split_key_pool([current.google_key_pool, current.google_api_key]))
    ctx.key_manager.reload_env_provider("nvidia", split_key_pool([current.nvidia_key_pool, current.nvidia_api_key]))

    await close_all_cached_clients()

    old_llm = ctx.llm_provider
    provider = current.llm_provider.lower().strip()
    ctx.llm_provider = LumiaLLMBridge(
        provider=provider,
        default_model=current.default_model or "auto",
        pool_manager=ctx.key_manager,
        allow_provider_fallback=(provider == "auto"),
    )

    old_whisper = ctx.whisper_service
    groq_keys = split_key_pool([current.groq_key_pool, current.groq_api_key])
    ctx.whisper_service = GroqWhisperService(
        api_key=groq_keys[0] if groq_keys else "",
        model=current.groq_whisper_model,
        pool_manager=ctx.key_manager,
    )
    request.app.state.ctx = ctx

    for old in (old_llm, old_whisper):
        try:
            await old.aclose()
        except Exception:
            pass

    # Refresh catalog dynamically for newly updated server keys
    try:
        await synchronizer.sync_all_providers()
    except Exception:
        pass

    logger.info("Lumia OS settings reloaded. Active server provider: %s", provider)
    return {"status": "ok", "message": "Settings updated and runtime pools reloaded.", "provider": provider}


@router.get("/settings/pool")
async def get_server_key_pool(admin: dict = Depends(require_admin), ctx: RuntimeContext = Depends(get_ctx)):
    return {
        "stats": ctx.key_manager.provider_stats(),
        "metrics": {p: ctx.key_manager.get_dynamic_provider_metrics(p) for p in SUPPORTED_PROVIDERS},
    }


@router.post("/settings/pool")
async def add_server_pool_key(
    body: PoolKeyAddRequest,
    admin: dict = Depends(require_admin),
    ctx: RuntimeContext = Depends(get_ctx),
):
    prov = normalize_provider(body.provider)
    if prov not in SUPPORTED_PROVIDERS:
        raise HTTPException(422, f"Unsupported provider '{body.provider}'")
    keys = split_key_pool(body.api_key)
    if not keys:
        raise HTTPException(422, "Provide at least one valid API key")
    acct = (body.account_id or ctx.settings.cf_account_id or "").strip()
    if prov == "cloudflare" and not acct:
        raise HTTPException(422, "Cloudflare requires an Account ID")

    added = []
    for k in keys:
        formatted = format_cloudflare_key(acct, k) if prov == "cloudflare" else k
        added.append(await ctx.key_manager.add_pool_key_to_db(prov, formatted, label=body.label))
    return {"added": added, "pool": ctx.key_manager.get_dynamic_provider_metrics(prov)}


@router.delete("/settings/pool/{provider}/{key_ref}")
async def delete_server_pool_key(
    provider: str,
    key_ref: str,
    admin: dict = Depends(require_admin),
    ctx: RuntimeContext = Depends(get_ctx),
):
    prov = normalize_provider(provider)
    if prov not in SUPPORTED_PROVIDERS:
        raise HTTPException(422, f"Unsupported provider '{provider}'")
    removed = await ctx.key_manager.remove_pool_key_from_db(prov, key_ref)
    if not removed:
        raise HTTPException(404, "Pool key not found (note: .env keys are managed in Settings)")
    return {"deleted": True, "pool": ctx.key_manager.get_dynamic_provider_metrics(prov)}


async def probe_provider(
    provider: str,
    *,
    api_key: str = "",
    account_id: str = "",
    model: str = "",
) -> dict:
    """Live connectivity probe across Groq, Google Gemini, Cloudflare Workers AI, and NVIDIA NIM."""
    prov = (provider or "").lower().strip()
    start_time = time.monotonic()

    if prov == "cloudflare":
        acct = (account_id or "").strip()
        tok = (api_key or "").strip()
        if not acct or not tok:
            return {"success": False, "message": "Missing Cloudflare Account ID or API Token."}
        headers = {"Authorization": f"Bearer {tok}", "Content-Type": "application/json"}
        try:
            async with httpx.AsyncClient(timeout=15.0) as client:
                if model:
                    url = f"https://api.cloudflare.com/client/v4/accounts/{acct}/ai/run/{model.lstrip('/')}"
                    resp = await client.post(url, headers=headers, json={"messages": [{"role": "user", "content": "ping"}], "max_tokens": 5})
                else:
                    url = f"https://api.cloudflare.com/client/v4/accounts/{acct}/ai/models/search?task=Text%20Generation&per_page=5"
                    resp = await client.get(url, headers=headers)
                latency = int((time.monotonic() - start_time) * 1000)
                if resp.status_code == 200:
                    return {
                        "success": True,
                        "latency_ms": latency,
                        "message": f"Connected to Cloudflare Workers AI{f' ({model})' if model else ''} successfully!",
                    }
                if resp.status_code == 401:
                    return {"success": False, "latency_ms": latency, "message": "Authentication Error (401): Invalid Cloudflare API Token."}
                return {"success": False, "latency_ms": latency, "message": f"Cloudflare Error (HTTP {resp.status_code}): {resp.text[:200]}"}
        except Exception as exc:
            return {"success": False, "message": f"Connection failed: {exc}"}

    elif prov in ("groq", "groq_chat"):
        key = (api_key or "").strip()
        if not key:
            return {"success": False, "message": "Missing Groq API Key."}
        headers = {"Authorization": f"Bearer {key}", "Content-Type": "application/json"}
        try:
            async with httpx.AsyncClient(timeout=15.0) as client:
                if model:
                    resp = await client.post(
                        "https://api.groq.com/openai/v1/chat/completions",
                        headers=headers,
                        json={"model": model, "messages": [{"role": "user", "content": "ping"}], "max_tokens": 5},
                    )
                else:
                    resp = await client.get("https://api.groq.com/openai/v1/models", headers=headers)
                latency = int((time.monotonic() - start_time) * 1000)
                if resp.status_code == 200:
                    return {"success": True, "latency_ms": latency, "message": f"Connected to Groq Cloud{f' ({model})' if model else ''} successfully!"}
                if resp.status_code == 401:
                    return {"success": False, "latency_ms": latency, "message": "Authentication Error (401): Invalid Groq API Key."}
                return {"success": False, "latency_ms": latency, "message": f"Groq Error (HTTP {resp.status_code}): {resp.text[:200]}"}
        except Exception as exc:
            return {"success": False, "message": f"Connection failed: {exc}"}

    elif prov == "groq_whisper":
        key = (api_key or "").strip()
        mdl = (model or "whisper-large-v3-turbo").strip()
        if not key:
            return {"success": False, "message": "Missing Groq API Key for Whisper."}
        try:
            async with httpx.AsyncClient(timeout=12.0) as client:
                resp = await client.get(f"https://api.groq.com/openai/v1/models/{mdl}", headers={"Authorization": f"Bearer {key}"})
                latency = int((time.monotonic() - start_time) * 1000)
                if resp.status_code == 200:
                    return {"success": True, "latency_ms": latency, "message": f"Groq Whisper model '{mdl}' verified!"}
                if resp.status_code == 401:
                    return {"success": False, "latency_ms": latency, "message": "Authentication Error (401): Invalid Groq API Key."}
                return {"success": False, "latency_ms": latency, "message": f"Groq Audio Error (HTTP {resp.status_code}): {resp.text[:200]}"}
        except Exception as exc:
            return {"success": False, "message": f"Connection failed: {exc}"}

    elif prov == "google":
        key = (api_key or "").strip()
        if not key:
            return {"success": False, "message": "Missing Google Gemini API Key."}
        try:
            async with httpx.AsyncClient(timeout=15.0) as client:
                if model:
                    url = f"https://generativelanguage.googleapis.com/v1beta/models/{model}:generateContent?key={key}"
                    resp = await client.post(url, json={"contents": [{"parts": [{"text": "ping"}]}], "generationConfig": {"maxOutputTokens": 5}})
                else:
                    url = f"https://generativelanguage.googleapis.com/v1beta/models?pageSize=5&key={key}"
                    resp = await client.get(url)
                latency = int((time.monotonic() - start_time) * 1000)
                if resp.status_code == 200:
                    return {"success": True, "latency_ms": latency, "message": f"Connected to Google Gemini{f' ({model})' if model else ''} successfully!"}
                if resp.status_code in (400, 401, 403):
                    return {"success": False, "latency_ms": latency, "message": f"Google API Error (HTTP {resp.status_code}): {resp.text[:200]}"}
                return {"success": False, "latency_ms": latency, "message": f"Google Error (HTTP {resp.status_code}): {resp.text[:200]}"}
        except Exception as exc:
            return {"success": False, "message": f"Connection failed: {exc}"}

    elif prov == "nvidia":
        key = (api_key or "").strip()
        if not key:
            return {"success": False, "message": "Missing NVIDIA NIM API Key."}
        headers = {"Authorization": f"Bearer {key}", "Content-Type": "application/json"}
        try:
            async with httpx.AsyncClient(timeout=15.0) as client:
                if model:
                    resp = await client.post(
                        "https://integrate.api.nvidia.com/v1/chat/completions",
                        headers=headers,
                        json={"model": model, "messages": [{"role": "user", "content": "ping"}], "max_tokens": 5},
                    )
                else:
                    resp = await client.get("https://integrate.api.nvidia.com/v1/models", headers=headers)
                latency = int((time.monotonic() - start_time) * 1000)
                if resp.status_code == 200:
                    return {"success": True, "latency_ms": latency, "message": f"Connected to NVIDIA NIM{f' ({model})' if model else ''} successfully!"}
                if resp.status_code in (401, 403):
                    return {"success": False, "latency_ms": latency, "message": "Authentication Error: Invalid NVIDIA NIM API Key."}
                return {"success": False, "latency_ms": latency, "message": f"NVIDIA Error (HTTP {resp.status_code}): {resp.text[:200]}"}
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
    prov = body.provider.lower().strip()
    raw_keys = split_key_pool(body.api_key)
    key0 = raw_keys[0] if raw_keys else ""

    if prov == "cloudflare":
        pref_acct, cf_pairs = _cloudflare_server_keys(s)
        pool_toks = [k.split(":", 1)[1] if ":" in k else k for k in cf_pairs]
        first_acct, first_tok = (cf_pairs[0].split(":", 1) if (cf_pairs and ":" in cf_pairs[0]) else (pref_acct, pool_toks[0] if pool_toks else ""))
        creds = dict(
            api_key=key0 or first_tok,
            account_id=body.account_id or first_acct,
            model=body.model if body.model is not None else s.cf_model,
        )
    elif prov in ("groq", "groq_chat"):
        pool = split_key_pool([s.groq_key_pool, s.groq_api_key])
        creds = dict(api_key=key0 or (pool[0] if pool else ""), model=body.model if body.model is not None else s.groq_chat_model)
    elif prov == "groq_whisper":
        pool = split_key_pool([s.groq_key_pool, s.groq_api_key])
        creds = dict(api_key=key0 or (pool[0] if pool else ""), model=body.model or s.groq_whisper_model)
    elif prov == "google":
        pool = split_key_pool([s.google_key_pool, s.google_api_key])
        creds = dict(api_key=key0 or (pool[0] if pool else ""), model=body.model if body.model is not None else s.google_model)
    elif prov == "nvidia":
        pool = split_key_pool([s.nvidia_key_pool, s.nvidia_api_key])
        creds = dict(api_key=key0 or (pool[0] if pool else ""), model=body.model if body.model is not None else s.nvidia_model)
    else:
        creds = {}

    res = await probe_provider(prov, **creds)
    if res.get("success") and prov != "groq_whisper":
        norm = "groq" if prov == "groq_chat" else normalize_provider(prov)
        try:
            acct = creds.get("account_id", "")
            k = creds.get("api_key", "")
            discovered = await synchronizer.discover_for_credentials(
                norm,
                api_key=format_cloudflare_key(acct, k) if norm == "cloudflare" else k,
                account_id=acct,
                persist_to_catalog=True,
            )
            res["discovered_models"] = len(discovered)
        except Exception:
            pass
    return res
