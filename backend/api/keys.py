"""Per-user provider API keys (encrypted at rest) and model selection. Secrets are never returned in full."""
from __future__ import annotations

from typing import List, Literal, Optional

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel

from api.auth import current_user, get_ctx
from api.settings import probe_provider
from llm.catalog.synchronizer import synchronizer
from llm.rotation import format_cloudflare_key, normalize_provider, split_key_pool
from runtime.context import RuntimeContext
from runtime.user_keys import PLAIN_FIELDS, PROVIDERS, is_configured, mask

router = APIRouter(prefix="/me/keys", tags=["keys"])

Provider = Literal["cloudflare", "groq", "google", "nvidia"]


class KeyUpdate(BaseModel):
    api_key: Optional[str] = None
    api_keys: Optional[List[str]] = None
    account_id: Optional[str] = None
    model: Optional[str] = None
    chat_model: Optional[str] = None
    whisper_model: Optional[str] = None
    make_active: bool = False
    append: bool = False


class KeyTest(BaseModel):
    provider: Literal["cloudflare", "groq", "groq_whisper", "google", "nvidia"]
    api_key: Optional[str] = None
    account_id: Optional[str] = None
    model: Optional[str] = None


def _single_line(values: dict) -> None:
    for v in values.values():
        if isinstance(v, str) and ("\n" in v or "\r" in v):
            raise HTTPException(422, "Values must be single-line")


def _defaults(ctx: RuntimeContext) -> dict:
    s = ctx.settings
    return {
        "cloudflare": {"model": s.cf_model},
        "groq": {"chat_model": s.groq_chat_model, "whisper_model": s.groq_whisper_model},
        "google": {"model": getattr(s, "google_model", "")},
        "nvidia": {"model": getattr(s, "nvidia_model", "")},
    }


def _view(ctx: RuntimeContext, stored: dict) -> dict:
    providers: dict = {}
    defaults = _defaults(ctx)
    for name in PROVIDERS:
        entry = stored["providers"].get(name) or {}
        keys = entry.get("api_keys") or ([] if not entry.get("api_key") else [entry["api_key"]])
        previews = [mask(k) for k in keys]
        item = {
            "configured": is_configured(name, entry),
            "preview": previews[0] if previews else "",
            "previews": previews,
            "key_count": len(keys),
        }
        for f in PLAIN_FIELDS[name]:
            item[f] = entry.get(f) or defaults[name].get(f, "")
        providers[name] = item
    active = stored.get("active_provider") if stored.get("active_provider") in PROVIDERS else None
    sel = stored.get("selection") or {"provider": active or "auto", "model": "auto", "credential_source": "auto"}
    return {
        "active_provider": active,
        "using_default": not (active and providers[active]["configured"]) and sel.get("credential_source") != "user",
        "selection": sel,
        "providers": providers,
    }


@router.get("")
async def get_keys(user: dict = Depends(current_user), ctx: RuntimeContext = Depends(get_ctx)):
    return _view(ctx, await ctx.user_keys.get(user["_id"]))


@router.put("/{provider}")
async def put_key(
    provider: Provider,
    body: KeyUpdate,
    user: dict = Depends(current_user),
    ctx: RuntimeContext = Depends(get_ctx),
):
    prov = normalize_provider(provider)
    raw = body.model_dump(exclude={"make_active", "append"})
    _single_line({k: v for k, v in raw.items() if k not in ("api_key", "api_keys")})

    allowed = set(PLAIN_FIELDS[prov]) | {"api_key", "api_keys"}
    values = {k: v for k, v in raw.items() if k in allowed}
    uid = user["_id"]

    if body.make_active:
        merged = (await ctx.user_keys.get(uid))["providers"].get(prov) or {}
        merged = dict(merged)
        incoming = split_key_pool(values.get("api_keys") or values.get("api_key"))
        if incoming:
            merged["api_keys"] = incoming
            merged["api_key"] = incoming[0]
        for f in PLAIN_FIELDS[prov]:
            if values.get(f) and str(values[f]).strip():
                merged[f] = str(values[f]).strip()
        if not is_configured(prov, merged):
            raise HTTPException(422, "Add the required credentials before making this provider active")

    await ctx.user_keys.save(uid, prov, values, make_active=body.make_active, append=body.append)
    await ctx.invalidate_user(uid)

    updated = await ctx.user_keys.get(uid)
    saved_entry = updated["providers"].get(prov) or {}
    if is_configured(prov, saved_entry):
        try:
            key0 = saved_entry.get("api_key", "")
            acct = saved_entry.get("account_id", "")
            await synchronizer.discover_for_credentials(
                prov,
                api_key=format_cloudflare_key(acct, key0) if prov == "cloudflare" else key0,
                account_id=acct,
                persist_to_catalog=True,
            )
        except Exception:
            pass

    return _view(ctx, updated)


@router.delete("/{provider}")
async def delete_key(
    provider: Provider,
    user: dict = Depends(current_user),
    ctx: RuntimeContext = Depends(get_ctx),
):
    await ctx.user_keys.delete(user["_id"], provider)
    await ctx.invalidate_user(user["_id"])
    return _view(ctx, await ctx.user_keys.get(user["_id"]))


@router.post("/test")
async def test_key(body: KeyTest, user: dict = Depends(current_user), ctx: RuntimeContext = Depends(get_ctx)):
    """Probe unsaved credentials (or the user's stored ones) and dynamically discover models."""
    _single_line({k: v for k, v in body.model_dump().items() if k != "api_key"})
    stored = (await ctx.user_keys.get(user["_id"]))["providers"]
    store_name = "groq" if body.provider == "groq_whisper" else normalize_provider(body.provider)
    saved = stored.get(store_name) or {}

    raw_keys = split_key_pool(body.api_key)
    api_key = raw_keys[0] if raw_keys else saved.get("api_key", "")
    defaults = _defaults(ctx)[store_name]

    if body.provider == "cloudflare":
        creds = dict(
            account_id=(body.account_id or "").strip() or saved.get("account_id", ""),
            model=body.model or saved.get("model") or defaults["model"],
        )
    elif body.provider == "groq":
        creds = dict(model=body.model or saved.get("chat_model") or defaults["chat_model"])
    elif body.provider == "groq_whisper":
        creds = dict(model=body.model or saved.get("whisper_model") or defaults["whisper_model"])
    else:
        creds = dict(model=body.model or saved.get("model") or defaults["model"])

    res = await probe_provider(body.provider, api_key=api_key, **creds)
    if res.get("success") and body.provider != "groq_whisper":
        try:
            acct = creds.get("account_id", "")
            discovered = await synchronizer.discover_for_credentials(
                store_name,
                api_key=format_cloudflare_key(acct, api_key) if store_name == "cloudflare" else api_key,
                account_id=acct,
                persist_to_catalog=True,
            )
            res["discovered_models"] = len(discovered)
        except Exception:
            pass
    return res
