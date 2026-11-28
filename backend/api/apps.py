from __future__ import annotations

from fastapi import APIRouter, Depends, HTTPException

from api.auth import current_user, get_ctx
from runtime.context import RuntimeContext
from runtime.registry import AppDefinition

router = APIRouter(tags=["apps"])


def _app_view(app: AppDefinition, full: bool = False) -> dict:
    d = {
        "app_id": app.app_id, "name": app.name, "icon": app.icon, "description": app.description,
        "color": app.color, "model": app.model, "project_kind": app.project_kind,
        "tools": [{"name": t.name, "description": t.description, "parameters": t.parameters} for t in app.tools],
    }
    if full:
        d["system_prompt"] = app.system_prompt
    return d


@router.get("/apps")
async def list_apps(user: dict = Depends(current_user), ctx: RuntimeContext = Depends(get_ctx)):
    """Registered applications (user-bound tools are resolved per session; only static tools are listed here)."""
    return [_app_view(a) for a in ctx.app_registry.list_apps()]


@router.get("/apps/{app_id}")
async def get_app(app_id: str, user: dict = Depends(current_user), ctx: RuntimeContext = Depends(get_ctx)):
    app = ctx.app_registry.get(app_id)
    if app is None:
        raise HTTPException(404, f"App '{app_id}' not found")
    return _app_view(app, full=True)
