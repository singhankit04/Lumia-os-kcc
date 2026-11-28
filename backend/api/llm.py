"""Dynamic LLM catalog, discovery, user model selection, and rotation status endpoints."""
from __future__ import annotations

import logging
from typing import Any, Optional

from fastapi import APIRouter, Depends, HTTPException, Query
from pydantic import BaseModel

from api.auth import current_user, get_ctx
from llm.catalog.registry import get_provider_definition, list_providers
from llm.catalog.store import catalog_store
from llm.catalog.synchronizer import synchronizer
from llm.rotation import SUPPORTED_PROVIDERS, format_cloudflare_key, normalize_provider, split_key_pool
from runtime.context import RuntimeContext
from runtime.user_keys import CREDENTIAL_SOURCES, is_configured, pool_keys_for_entry

logger = logging.getLogger(__name__)

router = APIRouter(prefix="/llm", tags=["llm"])


class DiscoverRequest(BaseModel):
    provider: str
    api_key: Optional[str] = None
    account_id: Optional[str] = None


class SelectionRequest(BaseModel):
    provider: str = "auto"
    model: str = "auto"
    credential_source: str = "auto"


def _user_provider_credentials(stored_providers: dict[str, dict], provider: str) -> tuple[str, str]:
    entry = stored_providers.get(provider) or {}
    keys = pool_keys_for_entry(provider, entry)
    if provider == "cloudflare":
        acct = str(entry.get("account_id") or "").strip()
        tok = (entry.get("api_keys") or [entry.get("api_key", "")])[0] if (entry.get("api_keys") or entry.get("api_key")) else ""
        return tok, acct
    return (keys[0] if keys else ""), ""


@router.get("/providers")
async def get_providers(user: dict = Depends(current_user), ctx: RuntimeContext = Depends(get_ctx)):
    """Return Lumia's 4 supported providers with server pool health and user key configuration."""
    stored = (await ctx.user_keys.get(user["_id"])) if ctx.user_keys else {"providers": {}}
    user_provs = stored.get("providers") or {}
    srv_stats = ctx.key_manager.provider_stats()

    items: list[dict[str, Any]] = []
    for pdef in list_providers():
        pid = pdef.provider_id
        u_entry = user_provs.get(pid) or {}
        u_cfg = is_configured(pid, u_entry)
        u_keys = u_entry.get("api_keys") or ([] if not u_entry.get("api_key") else [u_entry["api_key"]])
        s_stat = srv_stats.get(pid, {})
        srv_has = int(s_stat.get("total_keys", 0)) > 0
        items.append(
            {
                "provider": pid,
                "display_name": pdef.display_name,
                "description": pdef.description,
                "auth_strategy": pdef.auth_strategy,
                "requires_key_for_discovery": pdef.requires_key_for_discovery,
                "user_configured": u_cfg,
                "user_key_count": len(u_keys) if u_cfg else 0,
                "lumia_available": srv_has,
                "available": u_cfg or srv_has,
                "server_pool": {
                    "total_keys": s_stat.get("total_keys", 0),
                    "hot_keys": s_stat.get("hot_keys", 0),
                    "cooling_keys": s_stat.get("cooling_keys", 0),
                    "dead_keys": s_stat.get("dead_keys", 0),
                },
            }
        )
    return {"providers": items}


@router.get("/models")
async def get_models(
    provider: Optional[str] = Query(None),
    tools: Optional[bool] = Query(None),
    vision: Optional[bool] = Query(None),
    reasoning: Optional[bool] = Query(None),
    available_only: bool = Query(False),
    refresh: bool = Query(False),
    q: Optional[str] = Query(None),
    user: dict = Depends(current_user),
    ctx: RuntimeContext = Depends(get_ctx),
):
    """Return dynamically discovered models across Groq, Google, Cloudflare, and NVIDIA NIM."""
    stored = (await ctx.user_keys.get(user["_id"])) if ctx.user_keys else {"providers": {}}
    user_provs = stored.get("providers") or {}

    prov_filter = normalize_provider(provider) if provider and provider != "auto" else None
    if prov_filter and prov_filter not in SUPPORTED_PROVIDERS:
        raise HTTPException(422, f"Unsupported provider '{provider}'")

    target_provs = [prov_filter] if prov_filter else list(SUPPORTED_PROVIDERS)
    existing = await catalog_store.get_provider_endpoints(provider=prov_filter)
    existing_provs = {str(ep.get("provider", "")).lower() for ep in existing}

    # On first access or explicit refresh, dynamically discover for any configured/public providers
    for pid in target_provs:
        if refresh or pid not in existing_provs:
            u_key, u_acct = _user_provider_credentials(user_provs, pid)
            if u_key or ctx.key_manager.has_keys(pid) or not (get_provider_definition(pid) and get_provider_definition(pid).requires_key_for_discovery):
                try:
                    await synchronizer.sync_provider(pid, api_key=u_key, account_id=u_acct)
                except Exception as exc:
                    logger.debug("On-demand discovery for %s skipped: %s", pid, exc)

    endpoints = await catalog_store.get_provider_endpoints(provider=prov_filter)
    query_low = (q or "").strip().lower()

    models: list[dict[str, Any]] = []
    for ep in endpoints:
        if ep.get("status") == "retired":
            continue
        pid = str(ep.get("provider", "")).lower()
        if pid not in SUPPORTED_PROVIDERS:
            continue
        caps = ep.get("capabilities") or {}
        if tools is True and not caps.get("supports_tools", True):
            continue
        if vision is True and not caps.get("supports_vision", False):
            continue
        if reasoning is True and not caps.get("supports_reasoning", False):
            continue

        user_has = is_configured(pid, user_provs.get(pid))
        lumia_has = ctx.key_manager.has_keys(pid)
        avail = user_has or lumia_has
        if available_only and not avail:
            continue

        model_id = str(ep.get("provider_model_id", ""))
        disp = str(ep.get("display_name", model_id))
        if query_low and query_low not in model_id.lower() and query_low not in disp.lower() and query_low not in pid:
            continue

        models.append(
            {
                "endpoint_id": ep.get("endpoint_id", f"{pid}::{model_id}"),
                "provider": pid,
                "model_id": model_id,
                "logical_model_id": ep.get("logical_model_id", model_id),
                "display_name": disp,
                "capabilities": caps,
                "intelligence_score": ep.get("intelligence_score", 75.0),
                "speed_score": ep.get("speed_score", 80.0),
                "observed_metrics": ep.get("observed_metrics") or {},
                "status": ep.get("status", "active"),
                "available": avail,
                "user_has_key": user_has,
                "lumia_has_key": lumia_has,
                "credential_source": "user" if user_has else ("lumia" if lumia_has else "requires_key"),
            }
        )

    models.sort(key=lambda m: (not m["available"], m["provider"], -float(m["intelligence_score"]), m["display_name"].lower()))
    return {"models": models, "count": len(models)}


@router.post("/discover")
async def discover_models(
    body: DiscoverRequest,
    user: dict = Depends(current_user),
    ctx: RuntimeContext = Depends(get_ctx),
):
    """Trigger live dynamic model discovery using provided key, stored user key, or server pool."""
    prov = normalize_provider(body.provider)
    if prov not in SUPPORTED_PROVIDERS:
        raise HTTPException(422, f"Unsupported provider '{body.provider}'")

    stored = (await ctx.user_keys.get(user["_id"])) if ctx.user_keys else {"providers": {}}
    saved_entry = (stored.get("providers") or {}).get(prov) or {}

    raw_keys = split_key_pool(body.api_key)
    api_key = raw_keys[0] if raw_keys else ""
    account_id = (body.account_id or "").strip()

    if not api_key and is_configured(prov, saved_entry):
        api_key = saved_entry.get("api_key", "")
        if not account_id and prov == "cloudflare":
            account_id = saved_entry.get("account_id", "")

    if prov == "cloudflare" and not account_id:
        account_id = saved_entry.get("account_id", "") or ctx.settings.cf_account_id

    if not api_key and ctx.key_manager.has_keys(prov):
        keys = ctx.key_manager.peek_keys(prov)
        if keys:
            api_key = keys[0]
            if prov == "cloudflare" and ":" in api_key:
                account_id, api_key = api_key.split(":", 1)

    if prov == "cloudflare" and api_key and account_id:
        api_key = format_cloudflare_key(account_id, api_key)

    try:
        discovered = await synchronizer.discover_for_credentials(
            prov,
            api_key=api_key,
            account_id=account_id,
            persist_to_catalog=True,
        )
    except Exception as exc:
        raise HTTPException(400, f"Discovery failed for {prov}: {exc}")

    return {
        "provider": prov,
        "count": len(discovered),
        "models": [
            {
                "endpoint_id": d["endpoint_id"],
                "provider": d["provider"],
                "model_id": d["provider_model_id"],
                "display_name": d["display_name"],
                "capabilities": d.get("capabilities") or {},
            }
            for d in discovered
        ],
    }


@router.get("/selection")
async def get_selection(user: dict = Depends(current_user), ctx: RuntimeContext = Depends(get_ctx)):
    if ctx.user_keys is None:
        return {"provider": "auto", "model": "auto", "credential_source": "auto"}
    stored = await ctx.user_keys.get(user["_id"])
    return stored.get("selection") or {"provider": "auto", "model": "auto", "credential_source": "auto"}


@router.put("/selection")
async def set_selection(
    body: SelectionRequest,
    user: dict = Depends(current_user),
    ctx: RuntimeContext = Depends(get_ctx),
):
    if ctx.user_keys is None:
        raise HTTPException(500, "User key store unavailable")
    prov = normalize_provider(body.provider) if body.provider else "auto"
    if prov not in (*SUPPORTED_PROVIDERS, "auto"):
        raise HTTPException(422, f"provider must be 'auto' or one of: {', '.join(SUPPORTED_PROVIDERS)}")
    cred_src = (body.credential_source or "auto").strip().lower()
    if cred_src not in CREDENTIAL_SOURCES:
        raise HTTPException(422, f"credential_source must be one of: {', '.join(CREDENTIAL_SOURCES)}")
    if any("\n" in v or "\r" in v for v in (prov, body.model, cred_src) if isinstance(v, str)):
        raise HTTPException(422, "Selection values must be single-line")

    uid = user["_id"]
    sel = await ctx.user_keys.set_selection(
        uid,
        provider=prov,
        model=(body.model or "auto").strip() or "auto",
        credential_source=cred_src,
    )
    await ctx.invalidate_user(uid)
    return sel


@router.get("/status")
async def get_rotation_status(user: dict = Depends(current_user), ctx: RuntimeContext = Depends(get_ctx)):
    """Return live key rotation metrics, sync logs, and recent invocation traces (keys masked)."""
    is_admin = user.get("role") == "admin"
    metrics = {p: ctx.key_manager.get_dynamic_provider_metrics(p) for p in SUPPORTED_PROVIDERS}
    if not is_admin:
        # Non-admin users see aggregate key counts without detailed server key diagnostics
        for p, m in metrics.items():
            m.pop("keys_detail", None)
    traces = await catalog_store.get_recent_invocation_traces(limit=30, user_id=None if is_admin else user["_id"])
    sync_logs = await catalog_store.get_latest_sync_logs()
    return {
        "providers": metrics,
        "sync_logs": sync_logs,
        "recent_traces": traces,
    }
