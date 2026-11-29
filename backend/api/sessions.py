from __future__ import annotations

import asyncio
import json
import logging
from typing import AsyncIterator, Optional

from fastapi import APIRouter, Depends, HTTPException, Query, WebSocket, WebSocketDisconnect
from fastapi.responses import StreamingResponse
from pydantic import BaseModel, Field

from api.auth import _limiter, current_user, get_ctx, ws_user
from llm.rotation import SUPPORTED_PROVIDERS, normalize_provider
from runtime.context import RuntimeContext
from runtime.registry import AppDefinition
from runtime.session import Session

logger = logging.getLogger(__name__)

router = APIRouter(tags=["sessions"])


class CreateSessionRequest(BaseModel):
    app_id: str
    project_id: Optional[str] = None
    provider: Optional[str] = None
    model: Optional[str] = None


class MessageRequest(BaseModel):
    content: str = Field(min_length=1, max_length=20000)
    voice: bool = False
    provider: Optional[str] = None
    model: Optional[str] = None


class ApprovalDecision(BaseModel):
    decision: str = Field(pattern="^(approve|deny|always)$")


class SessionPermissionsPatch(BaseModel):
    permissions: str = Field(pattern="^(workspace-write|read-only|full)$")


_active_turns: dict[str, int] = {}  # user_id -> turns running in this process (cap: AI_MAX_CONCURRENT_TURNS)


class SessionModelPatch(BaseModel):
    provider: str = "auto"
    model: str = "auto"


async def project_exists(ctx: RuntimeContext, kind: str, user_id: str, project_id: str) -> bool:
    if kind == "ide":
        return await ctx.data.get_ide_project(user_id, project_id) is not None
    if kind == "video":
        return await ctx.data.get_video_project(user_id, project_id) is not None
    return False


async def _owned_session(ctx: RuntimeContext, session_id: str, user: dict) -> tuple[Session, AppDefinition]:
    session = await ctx.session_store.get(session_id, user["_id"])
    if session is None:
        raise HTTPException(404, "Session not found")
    app_def = ctx.app_registry.get(session.app_id)
    if app_def is None:
        raise HTTPException(404, f"App '{session.app_id}' not found in registry")
    return session, app_def


def _apply_model_meta(meta: dict, provider: Optional[str], model: Optional[str]) -> None:
    if provider is not None:
        p = normalize_provider(provider) if provider != "auto" else "auto"
        if p == "auto":
            meta.pop("provider", None)
        elif p in SUPPORTED_PROVIDERS:
            meta["provider"] = p
        else:
            raise HTTPException(422, f"Unsupported provider '{provider}'")
    if model is not None:
        m = model.strip()
        if not m or m == "auto":
            meta.pop("model", None)
        else:
            meta["model"] = m


async def _runner(ctx: RuntimeContext, session: Session):
    """Runner bound to the session's model override, user selection/key, or Lumia pool."""
    llm, model = await ctx.route(
        session.user_id,
        session.app_id,
        override_provider=session.meta.get("provider"),
        override_model=session.meta.get("model"),
    )
    return ctx.make_runner(llm, model)


async def run_turn(ctx: RuntimeContext, session: Session, app_def: AppDefinition, content: str,
                   voice: bool = False) -> AsyncIterator[dict]:
    """Run one agent turn, serialized per session, persisting the event log when it ends."""
    async with session.lock:
        _active_turns[session.user_id] = _active_turns.get(session.user_id, 0) + 1
        try:
            async for event in (await _runner(ctx, session)).run(session, content, app_def, voice):
                yield event
        finally:
            if _active_turns.get(session.user_id, 0) <= 1:
                _active_turns.pop(session.user_id, None)
            else:
                _active_turns[session.user_id] -= 1
            try:
                await ctx.session_store.save(session)
            except Exception:
                logger.exception("failed to persist session %s", session.id)
            if app_def.after_turn is not None:
                try:
                    await app_def.after_turn(ctx, session, content)
                except Exception:
                    logger.exception("after_turn hook failed for %s", app_def.app_id)
            if getattr(ctx, "memory", None) is not None and app_def.learn_memory:
                ctx.memory.schedule(session)


@router.post("/sessions")
async def create_session(body: CreateSessionRequest, user: dict = Depends(current_user),
                         ctx: RuntimeContext = Depends(get_ctx)):
    app_def = ctx.app_registry.get(body.app_id)
    if app_def is None:
        raise HTTPException(404, f"App '{body.app_id}' not found in registry")
    meta: dict = {}
    if app_def.project_kind:
        if not body.project_id:
            raise HTTPException(400, f"'{app_def.app_id}' sessions require a project_id")
        if not await project_exists(ctx, app_def.project_kind, user["_id"], body.project_id):
            raise HTTPException(404, "Project not found")
        meta["project_id"] = body.project_id
    _apply_model_meta(meta, body.provider, body.model)
    session = await ctx.session_store.create(app_def.app_id, user_id=user["_id"], meta=meta)
    return {"session_id": session.id, "app_id": session.app_id, "project_id": meta.get("project_id")}


@router.get("/sessions")
async def list_sessions(app_id: Optional[str] = Query(None), user: dict = Depends(current_user),
                        ctx: RuntimeContext = Depends(get_ctx)):
    return await ctx.session_store.list(user["_id"], app_id)


@router.get("/sessions/{session_id}")
async def get_session(session_id: str, user: dict = Depends(current_user), ctx: RuntimeContext = Depends(get_ctx)):
    session, _ = await _owned_session(ctx, session_id, user)
    return {
        "session_id": session.id, "app_id": session.app_id, "created_at": session.created_at,
        "turn_count": session.turn_count, "step_count": session.step_count, "meta": session.meta,
        "surface_nodes": session.surface_nodes,
        "events": [{"seq": e.seq, "type": e.type, "data": e.data, "timestamp": e.timestamp,
                    "surface_op": e.surface_op} for e in session.log],
    }


@router.patch("/sessions/{session_id}/model")
async def update_session_model(
    session_id: str,
    body: SessionModelPatch,
    user: dict = Depends(current_user),
    ctx: RuntimeContext = Depends(get_ctx),
):
    session, _ = await _owned_session(ctx, session_id, user)
    _apply_model_meta(session.meta, body.provider, body.model)
    await ctx.session_store.save(session)
    return {
        "session_id": session.id,
        "provider": session.meta.get("provider", "auto"),
        "model": session.meta.get("model", "auto"),
    }


@router.delete("/sessions/{session_id}")
async def delete_session(session_id: str, user: dict = Depends(current_user), ctx: RuntimeContext = Depends(get_ctx)):
    if not await ctx.session_store.delete(session_id, user["_id"]):
        raise HTTPException(404, "Session not found")
    return {"deleted": True, "session_id": session_id}


@router.post("/sessions/{session_id}/cancel")
async def cancel_turn(session_id: str, user: dict = Depends(current_user), ctx: RuntimeContext = Depends(get_ctx)):
    """Stop the running turn: interrupts the model stream or the running tool and ends the turn with reason 'cancelled'."""
    session, _ = await _owned_session(ctx, session_id, user)
    running = session.lock.locked()
    if running:
        session.cancel_event.set()
    return {"session_id": session.id, "cancelled": running}


@router.patch("/sessions/{session_id}/permissions")
async def update_session_permissions(session_id: str, body: SessionPermissionsPatch, user: dict = Depends(current_user),
                                     ctx: RuntimeContext = Depends(get_ctx)):
    """Permission preset for agent tools: workspace-write (default), read-only, or full (no destructive prompts)."""
    session, _ = await _owned_session(ctx, session_id, user)
    session.meta["permissions"] = body.permissions
    await ctx.session_store.save(session)
    return {"session_id": session.id, "permissions": body.permissions}


@router.get("/approvals")
async def list_approvals(status: Optional[str] = Query("pending"), user: dict = Depends(current_user),
                         ctx: RuntimeContext = Depends(get_ctx)):
    if status not in (None, "", "pending", "approved", "denied", "expired"):
        raise HTTPException(422, "Unknown status")
    return {"approvals": await ctx.approvals.list(user["_id"], status or None)}


@router.post("/approvals/{approval_id}")
async def decide_approval(approval_id: str, body: ApprovalDecision, user: dict = Depends(current_user),
                          ctx: RuntimeContext = Depends(get_ctx)):
    """approve | deny | always. Resumes the paused turn immediately."""
    res = await ctx.approvals.decide(user["_id"], approval_id, body.decision)
    if res is None:
        raise HTTPException(404, "Approval not found or already decided")
    return {"approval_id": approval_id, "status": res["status"]}


@router.get("/usage")
async def get_usage(days: int = Query(30, ge=1, le=366), user: dict = Depends(current_user),
                    ctx: RuntimeContext = Depends(get_ctx)):
    """Token usage today and per day, plus the configured daily budget (null remaining = unlimited)."""
    return await ctx.usage.summary(user["_id"], days)


@router.post("/sessions/{session_id}/message")
@router.post("/sessions/{session_id}/messages")
async def send_message(session_id: str, body: MessageRequest, user: dict = Depends(current_user),
                       ctx: RuntimeContext = Depends(get_ctx)):
    """Run a turn and stream lifecycle events, tokens, tool calls and UI events as SSE."""
    session, app_def = await _owned_session(ctx, session_id, user)
    if session.lock.locked():
        raise HTTPException(409, "A turn is already running for this session")
    _limiter.check(f"ai:{user['_id']}", ctx.settings.ai_rate_per_min)
    if ctx.settings.ai_max_concurrent_turns and _active_turns.get(user["_id"], 0) >= ctx.settings.ai_max_concurrent_turns:
        raise HTTPException(429, "Too many AI turns running at once, wait for one to finish")
    if body.provider is not None or body.model is not None:
        _apply_model_meta(session.meta, body.provider, body.model)

    async def event_stream() -> AsyncIterator[str]:
        try:
            async for event in run_turn(ctx, session, app_def, body.content, body.voice):
                yield f"data: {json.dumps(event, default=str)}\n\n"
        except Exception as exc:
            logger.error("Streaming error: %s", exc, exc_info=True)
            yield f"data: {json.dumps({'type': 'stream_end', 'reason': 'error', 'session_id': session_id})}\n\n"
        finally:
            yield "data: [DONE]\n\n"

    return StreamingResponse(event_stream(), media_type="text/event-stream", headers={
        "Cache-Control": "no-cache", "X-Accel-Buffering": "no", "Connection": "keep-alive"})


@router.websocket("/ws/{session_id}")
async def websocket_session(websocket: WebSocket, session_id: str):
    user = await ws_user(websocket)
    if user is None:
        return
    await websocket.accept()
    ctx: RuntimeContext = websocket.app.state.ctx
    session = await ctx.session_store.get(session_id, user["_id"])
    app_def = ctx.app_registry.get(session.app_id) if session else None
    if session is None or app_def is None:
        await websocket.send_json({"type": "error", "message": "Session not found"})
        await websocket.close()
        return
    try:
        while True:
            data = await websocket.receive_json()
            content = str(data.get("content") or data.get("message") or "").strip()[:20000]
            if not content:
                continue
            if session.lock.locked():
                await websocket.send_json({"type": "error", "message": "A turn is already running"})
                continue
            if data.get("provider") is not None or data.get("model") is not None:
                _apply_model_meta(session.meta, data.get("provider"), data.get("model"))
            async for event in run_turn(ctx, session, app_def, content, bool(data.get("voice"))):
                await websocket.send_json(event)
    except WebSocketDisconnect:
        logger.info("WebSocket disconnected for session %s", session_id)
    except Exception as exc:
        logger.error("WebSocket exception for session %s: %s", session_id, exc)
        try:
            await websocket.send_json({"type": "error", "message": "internal error"})
        except Exception:
            pass
