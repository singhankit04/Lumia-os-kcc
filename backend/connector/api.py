"""Connector REST API (PRD v3 §13 "Catalog & connections" + Inbox + OAuth callback + CIMD).

``router`` is mounted by main under ``/api``; ``root_router`` (``/.well-known/...``) at the site root. Routers exported
by sibling modules (``router`` / ``root_router``) are merged in lazily at import time.
"""
from __future__ import annotations

import json
import logging
from typing import Any, Dict, Optional
from urllib.parse import urlparse

from fastapi import APIRouter, Depends, HTTPException, Request
from fastapi.responses import HTMLResponse, JSONResponse

from api.auth import _bearer_or_cookie, _user_from_token, current_user, get_ctx
from runtime.context import RuntimeContext

from . import ConnectorError, get_service, sibling_modules

logger = logging.getLogger(__name__)

router = APIRouter(tags=["connectors"])
root_router = APIRouter(tags=["connectors"])

_STATUS = {"auth": 401, "rate_limit": 429, "not_found": 404, "bad_request": 400, "server": 502, "network": 504}


def _http_error(exc: ConnectorError) -> HTTPException:
    return HTTPException(_STATUS.get(exc.kind, 400), str(exc.args[0]) if exc.args else exc.kind)


def _svc(ctx: RuntimeContext):
    return get_service(ctx)


async def _owned(svc, user: dict, conn_id: str):
    conn = await svc.store.get(user["_id"], conn_id)
    if conn is None:
        raise HTTPException(404, "Connection not found")
    return conn


# ── catalog & connections ────────────────────────────────────────────────────

@router.get("/connectors")
async def list_connectors(user: dict = Depends(current_user), ctx: RuntimeContext = Depends(get_ctx)):
    svc = _svc(ctx)
    presets: list = []  # one-click presets published by sibling modules (MCP section 6.4)
    conns = await svc.store.list(user["_id"])
    for mod in sibling_modules():
        fn = getattr(mod, "catalog_presets", None)
        if callable(fn):
            presets.extend(fn(conns))
    return {"connectors": await svc.catalog(user["_id"]), "presets": presets}


@router.get("/connections")
async def list_connections(user: dict = Depends(current_user), ctx: RuntimeContext = Depends(get_ctx)):
    return {"connections": [c.public() for c in await _svc(ctx).store.list(user["_id"])]}


@router.post("/connections/{connector}/start")
async def start_connection(connector: str, request: Request, user: dict = Depends(current_user),
                           ctx: RuntimeContext = Depends(get_ctx)):
    try:
        body = await request.json()
    except ValueError:
        body = {}
    try:
        return await _svc(ctx).start_connect(user["_id"], connector, body if isinstance(body, dict) else {})
    except ConnectorError as exc:
        raise _http_error(exc)


@router.get("/connections/{conn_id}")
async def connection_detail(conn_id: str, user: dict = Depends(current_user), ctx: RuntimeContext = Depends(get_ctx)):
    detail = await _svc(ctx).connection_detail(user["_id"], conn_id)
    if detail is None:
        raise HTTPException(404, "Connection not found")
    return detail


@router.patch("/connections/{conn_id}")
async def patch_connection(conn_id: str, request: Request, user: dict = Depends(current_user),
                           ctx: RuntimeContext = Depends(get_ctx)):
    body = await request.json()
    if not isinstance(body, dict):
        raise HTTPException(400, "Expected a JSON object")
    svc = _svc(ctx)
    if await svc.patch_connection(user["_id"], conn_id, body) is None:
        raise HTTPException(404, "Connection not found")
    return await svc.connection_detail(user["_id"], conn_id)


@router.post("/connections/{conn_id}/test")
async def test_connection(conn_id: str, user: dict = Depends(current_user), ctx: RuntimeContext = Depends(get_ctx)):
    try:
        return await _svc(ctx).test_connection(user["_id"], conn_id)
    except ConnectorError as exc:
        raise _http_error(exc)


@router.post("/connections/{conn_id}/refresh-tools")
async def refresh_tools(conn_id: str, user: dict = Depends(current_user), ctx: RuntimeContext = Depends(get_ctx)):
    svc = _svc(ctx)
    conn = await _owned(svc, user, conn_id)
    defn = svc.registry.get(conn.connector)
    if defn is None or defn.refresh_tools is None:
        raise HTTPException(501, "This connector has a fixed tool list")
    try:
        return await defn.refresh_tools(conn, svc)
    except ConnectorError as exc:
        raise _http_error(exc)


@router.delete("/connections/{conn_id}")
async def delete_connection(conn_id: str, user: dict = Depends(current_user), ctx: RuntimeContext = Depends(get_ctx)):
    if not await _svc(ctx).disconnect(user["_id"], conn_id):
        raise HTTPException(404, "Connection not found")
    return {"ok": True}


@router.get("/connections/{conn_id}/activity")
async def connection_activity(conn_id: str, limit: int = 50, skip: int = 0, user: dict = Depends(current_user),
                              ctx: RuntimeContext = Depends(get_ctx)):
    svc = _svc(ctx)
    await _owned(svc, user, conn_id)
    return {"activity": await svc.audit.list(user["_id"], conn_id, limit=limit, skip=max(0, skip))}


# ── inbox ────────────────────────────────────────────────────────────────────

@router.get("/inbox")
async def inbox(user: dict = Depends(current_user), ctx: RuntimeContext = Depends(get_ctx)):
    uid = user["_id"]
    rows = await ctx.db.approvals.find({"user_id": uid, "status": "pending"}).sort("created_at", -1).to_list(100)
    approvals = [{**{k: v for k, v in r.items() if k != "_id"}, "id": str(r["_id"])} for r in rows]
    for a in approvals:
        for k, v in list(a.items()):
            if hasattr(v, "isoformat"):
                a[k] = v.isoformat()
    notes = await _svc(ctx).notifier.list(uid, 50)
    return {"approvals": approvals, "notifications": notes,
            "unread": sum(1 for n in notes if not n.get("read")) + len(approvals)}


@router.post("/notifications/{notification_id}/read")
async def read_notification(notification_id: str, user: dict = Depends(current_user),
                            ctx: RuntimeContext = Depends(get_ctx)):
    if not await _svc(ctx).notifier.mark_read(user["_id"], notification_id):
        raise HTTPException(404, "Notification not found")
    return {"ok": True}


# ── OAuth callback (public: the signed-in popup/redirect lands here) ─────────

def _page(payload: Dict[str, Any], target_origin: str, fallback_url: str) -> HTMLResponse:
    data = json.dumps(payload).replace("<", "\\u003c")
    origin = json.dumps(target_origin).replace("<", "\\u003c")
    fb = json.dumps(fallback_url).replace("<", "\\u003c")
    title = "Connected" if payload.get("ok") else "Connection failed"
    msg = "You can close this window." if payload.get("ok") else str(payload.get("error", "Something went wrong"))
    msg = msg.replace("&", "&amp;").replace("<", "&lt;")
    html = f"""<!doctype html><html><head><meta charset="utf-8"><title>{title}</title>
<meta name="viewport" content="width=device-width,initial-scale=1">
<style>body{{font:16px system-ui;display:grid;place-items:center;height:100vh;margin:0;background:#111;color:#eee}}</style></head>
<body><div><h2>{title}</h2><p>{msg}</p></div>
<script>
(function(){{
  var data={data}, origin={origin}, fallback={fb};
  try {{
    if (window.opener && !window.opener.closed) {{
      window.opener.postMessage(Object.assign({{type:"lumia-oauth"}}, data), origin);
      window.close();
      return;
    }}
  }} catch (e) {{}}
  if (fallback) {{ location.replace(fallback + (fallback.indexOf("?")<0?"?":"&") + "oauth=" + (data.ok?"ok":"error")); }}
}})();
</script></body></html>"""
    return HTMLResponse(html, headers={"Cache-Control": "no-store", "Referrer-Policy": "no-referrer"})


def _origin_for(ctx: RuntimeContext, redirect_after: str) -> str:
    allowed = [o for o in (ctx.settings.cors_origins or [])]
    if redirect_after:
        u = urlparse(redirect_after)
        origin = f"{u.scheme}://{u.netloc}" if u.scheme and u.netloc else ""
        if origin in allowed:
            return origin
    return allowed[0] if allowed else ctx.settings.public_base_url


@router.get("/oauth/callback")
async def oauth_callback(request: Request, ctx: RuntimeContext = Depends(get_ctx), code: str = "", state: str = "",
                         error: str = "", error_description: str = ""):
    svc = _svc(ctx)
    cookie_user: Optional[str] = None
    try:  # optional: when the session cookie is present it must match the user the state was issued to
        cookie_user = (await _user_from_token(ctx, _bearer_or_cookie(request)))["_id"]
    except HTTPException:
        pass
    if error or not code or not state:
        if state:
            await svc.store.pop_state(state, cookie_user)  # burn it
        msg = (error_description or error or "authorization was not completed")[:200]
        return _page({"ok": False, "error": msg}, _origin_for(ctx, ""), "")
    try:
        conn, st = await svc.oauth.complete(state, code, user_id=cookie_user)
    except ConnectorError as exc:
        logger.info("oauth callback failed: %s", exc)
        return _page({"ok": False, "error": str(exc.args[0])[:200]}, _origin_for(ctx, ""), "")
    defn = svc.registry.get(conn.connector)
    if defn and defn.on_connect:
        try:
            await defn.on_connect(conn, svc)
        except Exception:
            logger.exception("on_connect failed for %s", conn.connector)
    after = st.get("redirect_after", "")
    return _page({"ok": True, "connector": conn.connector, "connection_id": conn.id, "label": conn.label},
                 _origin_for(ctx, after), after)


# ── Client ID Metadata Document (MCP OAuth) ──────────────────────────────────

@root_router.get("/.well-known/lumia-mcp-client.json")
async def client_metadata(ctx: RuntimeContext = Depends(get_ctx)):
    base = ctx.settings.public_base_url.rstrip("/")
    if not base.startswith("https://"):
        raise HTTPException(404, "Client ID metadata requires a public HTTPS PUBLIC_BASE_URL")
    return JSONResponse({
        "client_id": f"{base}/.well-known/lumia-mcp-client.json",
        "client_name": "Lumia OS",
        "client_uri": base,
        "redirect_uris": [f"{base}/api/oauth/callback"],
        "grant_types": ["authorization_code", "refresh_token"],
        "response_types": ["code"],
        "token_endpoint_auth_method": "none",
    })


# ── sibling routers (providers, google, mcp, automation) ─────────────────────

for _mod in sibling_modules():
    _r = getattr(_mod, "router", None)
    if _r is not None:
        router.include_router(_r)
    _rr = getattr(_mod, "root_router", None)
    if _rr is not None:
        root_router.include_router(_rr)
