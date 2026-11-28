from __future__ import annotations

import logging
from typing import Any, Dict, Optional

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel

from api.auth import current_user, get_ctx
from api.sessions import project_exists
from runtime.context import RuntimeContext
from runtime.session import Session
from runtime.tools import ToolContext, invoke_tool

logger = logging.getLogger(__name__)

router = APIRouter(tags=["tools"])


class ExecuteToolRequest(BaseModel):
    app_id: str
    tool_name: str
    args: Dict[str, Any] = {}
    project_id: Optional[str] = None


@router.post("/tools/execute")
async def execute_tool(body: ExecuteToolRequest, user: dict = Depends(current_user),
                       ctx: RuntimeContext = Depends(get_ctx)):
    """Execute one app tool directly, as the authenticated user (the same tools the agent uses)."""
    app_def = ctx.app_registry.get(body.app_id)
    if app_def is None:
        raise HTTPException(404, f"App '{body.app_id}' not found")

    meta: dict = {}
    if app_def.project_kind:
        if not body.project_id or not await project_exists(ctx, app_def.project_kind, user["_id"], body.project_id):
            raise HTTPException(404, "Project not found")
        meta["project_id"] = body.project_id

    session = Session(id="direct", app_id=app_def.app_id, user_id=user["_id"], meta=meta)
    tool_ctx = ToolContext(user_id=user["_id"], session=session, services=ctx)
    tool_def = next((t for t in app_def.resolve_tools(tool_ctx) if t.name == body.tool_name), None)
    if tool_def is None:
        raise HTTPException(404, f"Tool '{body.tool_name}' not found for app '{body.app_id}'")
    try:
        result = await invoke_tool(tool_def.fn, body.args)
        return {"success": True, "tool_name": body.tool_name, "app_id": body.app_id, "result": result,
                "events": tool_ctx.drain()}
    except Exception as exc:
        logger.error("Error executing tool %s: %s", body.tool_name, exc, exc_info=True)
        return {"success": False, "tool_name": body.tool_name, "app_id": body.app_id, "error": str(exc)}
