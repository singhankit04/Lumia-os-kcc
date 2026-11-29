"""Admin-only operational endpoints."""
from __future__ import annotations

from fastapi import APIRouter, Depends
from fastapi.responses import PlainTextResponse

from api.auth import require_admin
from runtime.obs import METRICS

router = APIRouter(prefix="/admin", tags=["admin"])


@router.get("/metrics", response_class=PlainTextResponse)
async def metrics(admin: dict = Depends(require_admin)) -> PlainTextResponse:
    """Prometheus text: turn latency, turns and errors by kind, token usage by model."""
    return PlainTextResponse(METRICS.render(), media_type="text/plain; version=0.0.4")
