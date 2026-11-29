"""Video Studio endpoints: projects (timeline JSON), captions, and Remotion render jobs."""
from __future__ import annotations

import asyncio
import logging
from typing import Literal, Optional

from fastapi import APIRouter, Depends, HTTPException
from fastapi.responses import StreamingResponse
from pydantic import BaseModel, Field, ValidationError

from api.auth import current_user, get_ctx
from apps.video import RenderError, assert_assets_owned, launch_render, transcribe_asset
from runtime.context import RuntimeContext
from runtime.timeline import ASPECTS, Timeline, TimelineError, new_timeline

logger = logging.getLogger(__name__)

router = APIRouter(prefix="/video", tags=["video"])

RENDER_POLL_SEC = 1.0
RENDER_TIMEOUT_SEC = 30 * 60
_MIME = {"mp4": "video/mp4", "webm": "video/webm", "gif": "image/gif"}


class CreateVideoProject(BaseModel):
    name: str = Field(default="Untitled video", max_length=80)
    aspect: str = "16:9"
    fps: int = Field(default=30, ge=1, le=120)


class UpdateVideoProject(BaseModel):
    name: Optional[str] = Field(default=None, max_length=80)
    timeline: Optional[dict] = None


class RenderRequest(BaseModel):
    format: Literal["mp4", "webm", "gif"] = "mp4"
    scale: float = Field(default=1.0, ge=0.25, le=2.0)


class TranscribeRequest(BaseModel):
    asset_id: str
    language: Optional[str] = None


async def _project(ctx: RuntimeContext, user: dict, project_id: str) -> dict:
    project = await ctx.data.get_video_project(user["_id"], project_id)
    if project is None:
        raise HTTPException(404, "Project not found")
    return project


@router.get("/aspects")
async def aspects(user: dict = Depends(current_user)):
    return {k: {"width": w, "height": h} for k, (w, h) in ASPECTS.items()}


@router.get("/projects")
async def list_projects(user: dict = Depends(current_user), ctx: RuntimeContext = Depends(get_ctx)):
    return await ctx.data.list_video_projects(user["_id"])


@router.post("/projects", status_code=201)
async def create_project(body: CreateVideoProject, user: dict = Depends(current_user),
                         ctx: RuntimeContext = Depends(get_ctx)):
    if body.aspect not in ASPECTS:
        raise HTTPException(400, f"aspect must be one of {', '.join(ASPECTS)}")
    return await ctx.data.create_video_project(user["_id"], body.name, new_timeline(body.aspect, body.fps).to_dict())


@router.get("/projects/{project_id}")
async def get_project(project_id: str, user: dict = Depends(current_user), ctx: RuntimeContext = Depends(get_ctx)):
    return await _project(ctx, user, project_id)


@router.put("/projects/{project_id}")
async def update_project(project_id: str, body: UpdateVideoProject, user: dict = Depends(current_user),
                         ctx: RuntimeContext = Depends(get_ctx)):
    await _project(ctx, user, project_id)
    fields: dict = {}
    if body.name is not None:
        fields["name"] = body.name.strip() or "Untitled video"
    if body.timeline is not None:
        try:
            timeline = Timeline.from_dict(body.timeline)
        except ValidationError as exc:
            raise HTTPException(422, f"Invalid timeline: {exc.errors()[0]['msg']} at {list(exc.errors()[0]['loc'])}")
        try:
            await assert_assets_owned(ctx, user["_id"], timeline)
        except TimelineError as exc:
            raise HTTPException(400, str(exc))
        timeline.recompute_duration()
        fields["timeline"] = timeline.to_dict()
    return await ctx.data.update_video_project(user["_id"], project_id, **fields)


@router.get("/projects/{project_id}/versions")
async def list_versions(project_id: str, user: dict = Depends(current_user), ctx: RuntimeContext = Depends(get_ctx)):
    """Timeline checkpoints, newest first (one per agent turn, plus pre-restore snapshots)."""
    await _project(ctx, user, project_id)
    return await ctx.data.list_video_versions(user["_id"], project_id)


@router.post("/projects/{project_id}/undo")
async def undo(project_id: str, user: dict = Depends(current_user), ctx: RuntimeContext = Depends(get_ctx)):
    """Roll the timeline back to the newest checkpoint (consumed, so repeated calls walk further back)."""
    await _project(ctx, user, project_id)
    versions = await ctx.data.list_video_versions(user["_id"], project_id, with_timeline=True)
    if not versions:
        raise HTTPException(409, "Nothing to undo")
    latest = versions[0]
    await ctx.data.delete_video_version(latest["id"])
    return await ctx.data.update_video_project(user["_id"], project_id, timeline=latest["timeline"])


@router.post("/projects/{project_id}/versions/{version_id}/restore")
async def restore_version(project_id: str, version_id: str, user: dict = Depends(current_user),
                          ctx: RuntimeContext = Depends(get_ctx)):
    project = await _project(ctx, user, project_id)
    version = await ctx.data.get_video_version(user["_id"], project_id, version_id)
    if version is None:
        raise HTTPException(404, "Version not found")
    await ctx.data.add_video_version(user["_id"], project_id, project["timeline"], "before restore")
    return await ctx.data.update_video_project(user["_id"], project_id, timeline=version["timeline"])


@router.delete("/projects/{project_id}")
async def delete_project(project_id: str, user: dict = Depends(current_user), ctx: RuntimeContext = Depends(get_ctx)):
    if not await ctx.data.delete_video_project(user["_id"], project_id):
        raise HTTPException(404, "Project not found")
    return {"deleted": True}


# ── captions ─────────────────────────────────────────────────────────────────

@router.post("/transcribe")
async def transcribe(body: TranscribeRequest, user: dict = Depends(current_user),
                     ctx: RuntimeContext = Depends(get_ctx)):
    try:
        captions = await transcribe_asset(ctx, user["_id"], body.asset_id, body.language)
    except LookupError:
        raise HTTPException(404, "Asset not found")
    except ValueError as exc:
        raise HTTPException(400, str(exc))
    return {"captions": captions}


# ── rendering ────────────────────────────────────────────────────────────────

async def _render_worker(ctx: RuntimeContext, job: dict, timeline: dict) -> None:
    job_id = job["id"]
    try:
        await ctx.render.start(job_id, timeline, job["format"], job["scale"])
        await ctx.data.update_render_job(job_id, status="rendering")
        waited = 0.0
        while waited < RENDER_TIMEOUT_SEC:
            await asyncio.sleep(RENDER_POLL_SEC)
            waited += max(RENDER_POLL_SEC, 0.001)
            st = await ctx.render.status(job_id)
            status = st.get("status")
            if status == "done":
                await ctx.data.update_render_job(job_id, status="done", progress=1.0, output=st.get("output", ""))
                return
            if status == "error":
                await ctx.data.update_render_job(job_id, status="error", error=str(st.get("error", "render failed"))[:500])
                return
            await ctx.data.update_render_job(job_id, progress=float(st.get("progress", 0)))
        await ctx.data.update_render_job(job_id, status="error", error="render timed out")
    except Exception as exc:
        logger.warning("render job %s failed: %s", job_id, exc)
        await ctx.data.update_render_job(job_id, status="error", error=f"render service error: {exc}"[:500])


@router.post("/projects/{project_id}/render", status_code=202)
async def start_render(project_id: str, body: RenderRequest, user: dict = Depends(current_user),
                       ctx: RuntimeContext = Depends(get_ctx)):
    project = await _project(ctx, user, project_id)
    try:
        return await launch_render(ctx, user["_id"], project, body.format, body.scale, _render_worker)
    except RenderError as exc:
        raise HTTPException(exc.status, str(exc))


@router.get("/render/{job_id}")
async def render_status(job_id: str, user: dict = Depends(current_user), ctx: RuntimeContext = Depends(get_ctx)):
    job = await ctx.data.get_render_job(user["_id"], job_id)
    if job is None:
        raise HTTPException(404, "Render job not found")
    job["download_url"] = f"/api/video/render/{job_id}/download" if job["status"] == "done" else None
    return job


@router.get("/render/{job_id}/download")
async def render_download(job_id: str, user: dict = Depends(current_user), ctx: RuntimeContext = Depends(get_ctx)):
    job = await ctx.data.get_render_job(user["_id"], job_id)
    if job is None:
        raise HTTPException(404, "Render job not found")
    if job["status"] != "done" or not job["output"]:
        raise HTTPException(409, "Render is not finished")
    upstream = await ctx.render.open_output(job["output"])
    if upstream.status_code != 200:
        await upstream.aclose()
        raise HTTPException(502, "Rendered file is unavailable")

    async def body():
        try:
            async for chunk in upstream.aiter_bytes():
                yield chunk
        finally:
            await upstream.aclose()

    return StreamingResponse(body(), media_type=_MIME.get(job["format"], "application/octet-stream"),
                             headers={"Content-Disposition": f'attachment; filename="render-{job_id[:8]}.{job["format"]}"'})
