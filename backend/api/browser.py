"""Real-browser endpoints: a Chromium running in the user's E2B sandbox, streamed over a WebSocket.

Protocol (JSON text frames) -- server->client: status, frame, nav, tabs, expiring (+ error);
client->server: goto, back, forward, reload, mouse, key, text, resize, tab (+ start). See runtime/browser.py.
"""
from __future__ import annotations

import asyncio
import json
import logging

from fastapi import APIRouter, Depends, HTTPException, WebSocket, WebSocketDisconnect

from api.auth import current_user, get_ctx, ws_user
from runtime.browser import BrowserError
from runtime.context import RuntimeContext
from runtime.sandbox import SandboxUnavailable

logger = logging.getLogger(__name__)

router = APIRouter(prefix="/browser", tags=["browser"])

MAX_CLIENT_MSG = 70_000
MAX_VIEWERS = 4


@router.get("/status")
async def browser_status(user: dict = Depends(current_user), ctx: RuntimeContext = Depends(get_ctx)):
    return ctx.browser.status(user["_id"])


@router.post("/start")
async def browser_start(user: dict = Depends(current_user), ctx: RuntimeContext = Depends(get_ctx)):
    """Idempotent: starts the browser sandbox, or just resets the idle timer if it is already running."""
    try:
        return await ctx.browser.start(user["_id"])
    except (BrowserError, SandboxUnavailable) as exc:
        raise HTTPException(503, f"Browser unavailable: {exc}")


@router.post("/stop")
async def browser_stop(user: dict = Depends(current_user), ctx: RuntimeContext = Depends(get_ctx)):
    await ctx.browser.stop(user["_id"], reason="stopped")
    return ctx.browser.status(user["_id"])


@router.websocket("/ws")
async def browser_ws(websocket: WebSocket):
    user = await ws_user(websocket)  # cookie auth + Origin allow-list (closes 4401 / 4403)
    if user is None:
        return
    ctx: RuntimeContext = websocket.app.state.ctx
    mgr, uid = ctx.browser, user["_id"]
    entry = mgr._entries.get(uid)
    if entry is not None and len(entry.subs) >= MAX_VIEWERS:
        await websocket.close(code=4429)
        return
    await websocket.accept()
    mgr.begin(uid)  # connecting auto-starts the browser
    sub = mgr.subscribe(uid)

    async def pump() -> None:
        while True:
            await websocket.send_text(await sub.next())

    task = asyncio.get_running_loop().create_task(pump())
    try:
        while True:
            text = await websocket.receive_text()
            if len(text) > MAX_CLIENT_MSG:
                continue
            try:
                msg = json.loads(text)
            except ValueError:
                continue
            if isinstance(msg, dict) and msg.get("t") == "start":  # restart after idle expiry
                mgr.begin(uid)
                continue
            err = await mgr.client_message(uid, msg)
            if err:
                sub.push(json.dumps(err))
    except WebSocketDisconnect:
        pass
    except Exception as exc:
        logger.warning("browser websocket error: %s", exc)
    finally:
        task.cancel()
        mgr.unsubscribe(uid, sub)
