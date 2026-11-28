"""Per-user provider API keys (encrypted at rest). Secrets are never returned in full."""
from __future__ import annotations

from typing import Literal, Optional

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel

from api.auth import current_user, get_ctx
from api.settings import probe_provider
from runtime.context import RuntimeContext
from runtime.user_keys import PLAIN_FIELDS, PROVIDERS, is_configured, mask

router = APIRouter(prefix="/me/keys", tags=["keys"])

Provider = Literal["cloudflare", "groq", "openai"]


class KeyUpdate(BaseModel):
    api_key: Optional[str] = None
    account_id: Optional[str] = None
    model: Optional[str] = None
    base_url: Optional[str] = None
    chat_model: Optional[str] = None
    whisper_model: Optional[str] = None
    make_active: bool = False


class KeyTest(BaseModel):
    provider: Literal["cloudflare", "groq", "groq_whisper", "openai"]
    api_key: Optional[str] = None
    account_id: Optional[str] = None
    model: Optional[str] = None
    base_url: Optional[str] = None


def _single_line(values: dict) -> None:
    for v in values.values():
        if isinstance(v, str) and ("\n" in v or "\r" in v):
            raise HTTPException(422, "Values must be single-line")


def _defaults(ctx: RuntimeContext) -> dict:
    s = ctx.settings
    return {"cloudflare": {"model": s.cf_model},
            "groq": {"chat_model": s.groq_chat_model, "whisper_model": s.groq_whisper_model},
            "openai": {"base_url": s.openai_base_url, "model": s.openai_model}}


def _view(ctx: RuntimeContext, stored: dict) -> dict:
    providers: dict = {}
    for name in PROVIDERS:
        entry = stored["providers"].get(name) or {}
        item = {"configured": is_configured(name, entry), "preview": mask(entry.get("api_key", ""))}
        for f in PLAIN_FIELDS[name]:
            item[f] = entry.get(f) or _defaults(ctx)[name].get(f, "")
        providers[name] = item
    active = stored["active_provider"] if stored["active_provider"] in PROVIDERS else None
    return {"active_provider": active,
            "using_default": not (active and providers[active]["configured"]),
            "providers": providers}


@router.get("")
async def get_keys(user: dict = Depends(current_user), ctx: RuntimeContext = Depends(get_ctx)):
    return _view(ctx, await ctx.user_keys.get(user["_id"]))


@router.put("/{provider}")
async def put_key(provider: Provider, body: KeyUpdate, user: dict = Depends(current_user),
                  ctx: RuntimeContext = Depends(get_ctx)):
    values = body.model_dump(exclude={"make_active"})
    _single_line(values)
    allowed = set(PLAIN_FIELDS[provider]) | {"api_key"}
    values = {k: v for k, v in values.items() if k in allowed}
    uid = user["_id"]
    if body.make_active:
        merged = (await ctx.user_keys.get(uid))["providers"].get(provider) or {}
        merged = {**merged, **{k: v.strip() for k, v in values.items() if v and v.strip()}}
        if not is_configured(provider, merged):
            raise HTTPException(422, "Add the required credentials before making this provider active")
    await ctx.user_keys.save(uid, provider, values, make_active=body.make_active)
    await ctx.invalidate_user(uid)
    return _view(ctx, await ctx.user_keys.get(uid))


@router.delete("/{provider}")
async def delete_key(provider: Provider, user: dict = Depends(current_user),
                     ctx: RuntimeContext = Depends(get_ctx)):
    await ctx.user_keys.delete(user["_id"], provider)
    await ctx.invalidate_user(user["_id"])
    return _view(ctx, await ctx.user_keys.get(user["_id"]))


@router.post("/test")
async def test_key(body: KeyTest, user: dict = Depends(current_user), ctx: RuntimeContext = Depends(get_ctx)):
    """Probe unsaved credentials (from the body) or the user's stored ones. Never falls back to server keys."""
    _single_line(body.model_dump())
    stored = (await ctx.user_keys.get(user["_id"]))["providers"]
    store_name = "groq" if body.provider == "groq_whisper" else body.provider
    saved = stored.get(store_name) or {}
    api_key = (body.api_key or "").strip() or saved.get("api_key", "")
    defaults = _defaults(ctx)[store_name]
    if body.provider == "cloudflare":
        creds = dict(account_id=(body.account_id or "").strip() or saved.get("account_id", ""),
                     model=body.model or saved.get("model") or defaults["model"])
    elif body.provider == "groq":
        creds = dict(model=body.model or saved.get("chat_model") or defaults["chat_model"])
    elif body.provider == "groq_whisper":
        creds = dict(model=body.model or saved.get("whisper_model") or defaults["whisper_model"])
    else:
        creds = dict(base_url=body.base_url or saved.get("base_url") or defaults["base_url"],
                     model=body.model or saved.get("model") or defaults["model"])
    return await probe_provider(body.provider, api_key=api_key, **creds)
