"""AI IDE endpoints for the human UI (the agent uses the same SandboxManager through its tools)."""
from __future__ import annotations

import asyncio
import io
import logging
import zipfile
from typing import Literal, Optional

from fastapi import APIRouter, Depends, HTTPException, Query, WebSocket, WebSocketDisconnect
from fastapi.responses import Response
from pydantic import BaseModel, Field

from api.auth import current_user, get_ctx, ws_user
from runtime import gitops
from runtime.context import RuntimeContext
from runtime.sandbox import (IGNORED, TEMPLATES, SandboxBackend, SandboxPathError, SandboxUnavailable,
                             clean_path, snapshot_entries)

logger = logging.getLogger(__name__)

router = APIRouter(prefix="/ide", tags=["ide"])

MAX_FILE_BYTES = 2_000_000
MAX_ZIP_BYTES = 100_000_000


class CreateProject(BaseModel):
    name: str = Field(min_length=1, max_length=80)
    template: str = "blank"


class WriteFile(BaseModel):
    path: str = Field(min_length=1, max_length=500)
    content: str = Field(max_length=MAX_FILE_BYTES)


class FsOp(BaseModel):
    op: Literal["mkdir", "rename", "delete"]
    path: str = Field(min_length=1, max_length=500)
    new_path: Optional[str] = None


class RestoreBody(BaseModel):
    commit: str = Field(min_length=4, max_length=40)


class RunCommand(BaseModel):
    command: str = Field(min_length=1, max_length=2000)
    cwd: str = ""
    timeout: float = Field(default=60, gt=0, le=600)


async def _owned_project(ctx: RuntimeContext, user: dict, project_id: str) -> dict:
    project = await ctx.data.get_ide_project(user["_id"], project_id)
    if project is None:
        raise HTTPException(404, "Project not found")
    return project


async def live_backend(ctx: RuntimeContext, user: dict, project_id: str) -> SandboxBackend:
    """The running sandbox for an owned project. Never boots one: a stopped sandbox is a 409."""
    await _owned_project(ctx, user, project_id)
    if not ctx.sandbox.is_live(project_id):
        raise HTTPException(409, "sandbox_stopped")
    return await backend_for(ctx, user, project_id)  # also refreshes the idle timer


async def backend_for(ctx: RuntimeContext, user: dict, project_id: str) -> SandboxBackend:
    """Resolve (creating if needed) the project's sandbox, translating domain errors into HTTP errors."""
    try:
        return await ctx.sandbox.get(user["_id"], project_id)
    except PermissionError:
        raise HTTPException(404, "Project not found")
    except SandboxUnavailable as exc:
        raise HTTPException(503, f"Sandbox unavailable: {exc}")


def _fs_error(exc: Exception) -> HTTPException:
    if isinstance(exc, SandboxPathError):
        return HTTPException(400, str(exc))
    if isinstance(exc, FileNotFoundError):
        return HTTPException(404, f"Not found: {exc}")
    return HTTPException(500, "Sandbox operation failed")


@router.get("/templates")
async def list_templates(user: dict = Depends(current_user)):
    return [{"id": k, "files": sorted(v)} for k, v in TEMPLATES.items()]


@router.get("/projects")
async def list_projects(user: dict = Depends(current_user), ctx: RuntimeContext = Depends(get_ctx)):
    return await ctx.data.list_ide_projects(user["_id"])


@router.post("/projects", status_code=201)
async def create_project(body: CreateProject, user: dict = Depends(current_user),
                         ctx: RuntimeContext = Depends(get_ctx)):
    if body.template not in TEMPLATES:
        raise HTTPException(400, f"Unknown template. Choose one of: {', '.join(TEMPLATES)}")
    project = await ctx.data.create_ide_project(user["_id"], body.name, body.template)
    for path, content in TEMPLATES[body.template].items():  # written to the sandbox on first open
        await ctx.data.upsert_snapshot(project["id"], path, content)
    return project


@router.get("/projects/{project_id}")
async def get_project(project_id: str, user: dict = Depends(current_user), ctx: RuntimeContext = Depends(get_ctx)):
    project = await ctx.data.get_ide_project(user["_id"], project_id)
    if project is None:
        raise HTTPException(404, "Project not found")
    return project


@router.delete("/projects/{project_id}")
async def delete_project(project_id: str, user: dict = Depends(current_user), ctx: RuntimeContext = Depends(get_ctx)):
    if await ctx.data.get_ide_project(user["_id"], project_id) is None:
        raise HTTPException(404, "Project not found")
    try:
        await ctx.sandbox.release(project_id)
    except Exception:
        logger.exception("failed to release sandbox for %s", project_id)
    await ctx.data.delete_ide_project(user["_id"], project_id)
    return {"deleted": True}


@router.get("/projects/{project_id}/tree")
async def tree(project_id: str, path: str = "", show_ignored: bool = False, user: dict = Depends(current_user),
               ctx: RuntimeContext = Depends(get_ctx)):
    await _owned_project(ctx, user, project_id)
    if ctx.sandbox.is_live(project_id):
        backend = await backend_for(ctx, user, project_id)
        try:
            entries = await backend.list(clean_path(path))
        except Exception as exc:
            raise _fs_error(exc)
    else:  # stopped: serve the Mongo snapshots (read-only), do not boot a sandbox
        try:
            entries = snapshot_entries(await ctx.data.list_snapshots(project_id), path)
        except SandboxPathError as exc:
            raise _fs_error(exc)
        if clean_path(path) and not entries:
            raise HTTPException(404, f"Not found: {clean_path(path)}")
    if not show_ignored:
        entries = [e for e in entries if e["name"] not in IGNORED]
    return {"path": clean_path(path), "entries": entries}


@router.get("/projects/{project_id}/file")
async def read_file(project_id: str, path: str = Query(..., min_length=1), user: dict = Depends(current_user),
                    ctx: RuntimeContext = Depends(get_ctx)):
    await _owned_project(ctx, user, project_id)
    try:
        if ctx.sandbox.is_live(project_id):
            content = await (await backend_for(ctx, user, project_id)).read(clean_path(path))
        else:
            snap = next((f for f in await ctx.data.list_snapshots(project_id) if f["path"] == clean_path(path)), None)
            if snap is None:
                raise FileNotFoundError(clean_path(path))
            content = snap["content"]
    except Exception as exc:
        raise _fs_error(exc)
    if len(content.encode("utf-8")) > MAX_FILE_BYTES:
        raise HTTPException(413, "File too large to open in the editor")
    return {"path": clean_path(path), "content": content}


@router.put("/projects/{project_id}/file")
async def write_file(project_id: str, body: WriteFile, user: dict = Depends(current_user),
                     ctx: RuntimeContext = Depends(get_ctx)):
    await live_backend(ctx, user, project_id)
    try:
        await ctx.sandbox.write_file(user["_id"], project_id, body.path, body.content)
    except Exception as exc:
        raise _fs_error(exc)
    return {"ok": True, "path": clean_path(body.path)}


@router.post("/projects/{project_id}/fs")
async def fs_operation(project_id: str, body: FsOp, user: dict = Depends(current_user),
                       ctx: RuntimeContext = Depends(get_ctx)):
    await live_backend(ctx, user, project_id)
    try:
        if body.op == "mkdir":
            await ctx.sandbox.make_dir(user["_id"], project_id, body.path)
        elif body.op == "delete":
            if not clean_path(body.path):
                raise SandboxPathError("cannot delete project root")
            await ctx.sandbox.delete_path(user["_id"], project_id, body.path)
        else:
            if not body.new_path:
                raise HTTPException(400, "new_path is required for rename")
            await ctx.sandbox.rename_path(user["_id"], project_id, body.path, body.new_path)
    except HTTPException:
        raise
    except Exception as exc:
        raise _fs_error(exc)
    return {"ok": True}


@router.post("/projects/{project_id}/run")
async def run_command(project_id: str, body: RunCommand, user: dict = Depends(current_user),
                      ctx: RuntimeContext = Depends(get_ctx)):
    backend = await live_backend(ctx, user, project_id)
    bus = ctx.sandbox.bus
    try:
        result = await backend.run(body.command, cwd=clean_path(body.cwd), timeout=body.timeout,
                                   on_output=lambda t: bus.publish(project_id, {"type": "terminal_output", "data": t}))
    except Exception as exc:
        raise _fs_error(exc)
    bus.publish(project_id, {"type": "fs_changed"})  # a command may have created/removed files
    return result.to_dict()


# -- git checkpoints: one commit per agent turn (Cursor-style history and undo) --------------------------------
def _git_error(exc: Exception) -> HTTPException:
    if isinstance(exc, gitops.GitError):
        return HTTPException(400, str(exc))
    return _fs_error(exc)


@router.get("/projects/{project_id}/history")
async def history(project_id: str, limit: int = Query(30, ge=1, le=100), user: dict = Depends(current_user),
                  ctx: RuntimeContext = Depends(get_ctx)):
    backend = await live_backend(ctx, user, project_id)
    try:
        return {"checkpoints": await gitops.log(backend, limit)}
    except Exception as exc:
        raise _git_error(exc)


@router.get("/projects/{project_id}/diff")
async def working_diff(project_id: str, user: dict = Depends(current_user), ctx: RuntimeContext = Depends(get_ctx)):
    """Uncommitted changes since the last checkpoint."""
    backend = await live_backend(ctx, user, project_id)
    try:
        return await gitops.working_diff(backend)
    except Exception as exc:
        raise _git_error(exc)


@router.get("/projects/{project_id}/history/{commit}/diff")
async def checkpoint_diff(project_id: str, commit: str, user: dict = Depends(current_user),
                          ctx: RuntimeContext = Depends(get_ctx)):
    backend = await live_backend(ctx, user, project_id)
    try:
        return await gitops.diff(backend, commit)
    except Exception as exc:
        raise _git_error(exc)


@router.post("/projects/{project_id}/restore")
async def restore_checkpoint(project_id: str, body: RestoreBody, user: dict = Depends(current_user),
                             ctx: RuntimeContext = Depends(get_ctx)):
    """Make the project match a checkpoint. Recorded as a NEW commit, so restoring can itself be undone."""
    backend = await live_backend(ctx, user, project_id)
    try:
        head = await gitops.restore(backend, body.commit)
        try:
            present = set(await backend.walk())
            for snap in await ctx.data.list_snapshots(project_id):  # files that did not exist at that checkpoint
                if snap["path"] not in present:
                    await ctx.data.delete_snapshots(project_id, snap["path"])
            await ctx.sandbox.sync_snapshot(project_id, backend)
        except Exception:
            logger.warning("snapshot sync after restore failed for %s", project_id)
    except Exception as exc:
        raise _git_error(exc)
    ctx.sandbox.bus.publish(project_id, {"type": "fs_changed"})
    return {"restored": body.commit, "head": head}


@router.get("/projects/{project_id}/preview")
async def preview_url(project_id: str, port: int = Query(..., ge=1, le=65535), user: dict = Depends(current_user),
                      ctx: RuntimeContext = Depends(get_ctx)):
    backend = await live_backend(ctx, user, project_id)
    return {"port": port, "url": backend.host_url(port)}


@router.get("/projects/{project_id}/download")
async def download(project_id: str, user: dict = Depends(current_user), ctx: RuntimeContext = Depends(get_ctx)):
    project = await _owned_project(ctx, user, project_id)
    buf, total = io.BytesIO(), 0
    if ctx.sandbox.is_live(project_id):
        backend = await backend_for(ctx, user, project_id)

        async def files():
            for path in await backend.walk():
                try:
                    yield path, (await backend.read(path)).encode("utf-8")
                except Exception:
                    continue
    else:
        snaps = await ctx.data.list_snapshots(project_id)

        async def files():
            for f in snaps:
                if not set(f["path"].split("/")) & IGNORED:
                    yield f["path"], f["content"].encode("utf-8")
    with zipfile.ZipFile(buf, "w", zipfile.ZIP_DEFLATED) as zf:
        async for path, data in files():
            total += len(data)
            if total > MAX_ZIP_BYTES:
                raise HTTPException(413, "Project too large to download")
            zf.writestr(path, data)
    name = "".join(c if c.isalnum() or c in "-_" else "_" for c in project["name"]) or "project"
    return Response(buf.getvalue(), media_type="application/zip",
                    headers={"Content-Disposition": f'attachment; filename="{name}.zip"'})


# ── Sandbox lifecycle ────────────────────────────────────────────────────────

@router.get("/projects/{project_id}/sandbox")
async def sandbox_status(project_id: str, user: dict = Depends(current_user), ctx: RuntimeContext = Depends(get_ctx)):
    await _owned_project(ctx, user, project_id)
    return ctx.sandbox.status(project_id)


@router.post("/projects/{project_id}/sandbox/start")
async def sandbox_start(project_id: str, user: dict = Depends(current_user), ctx: RuntimeContext = Depends(get_ctx)):
    """Create the sandbox and restore files from snapshots. Idempotent; on a running sandbox it extends the timer."""
    await _owned_project(ctx, user, project_id)
    await backend_for(ctx, user, project_id)
    return ctx.sandbox.status(project_id)


@router.post("/projects/{project_id}/sandbox/stop")
async def sandbox_stop(project_id: str, user: dict = Depends(current_user), ctx: RuntimeContext = Depends(get_ctx)):
    await _owned_project(ctx, user, project_id)
    await ctx.sandbox.stop(project_id, reason="stopped")
    return ctx.sandbox.status(project_id)


# ── WebSockets ───────────────────────────────────────────────────────────────

async def _ws_project(websocket: WebSocket, project_id: str) -> Optional[tuple]:
    user = await ws_user(websocket)
    if user is None:
        return None
    ctx: RuntimeContext = websocket.app.state.ctx
    if await ctx.data.get_ide_project(user["_id"], project_id) is None:
        await websocket.close(code=4404)
        return None
    return user, ctx


@router.websocket("/projects/{project_id}/terminal")
async def terminal_ws(websocket: WebSocket, project_id: str):
    found = await _ws_project(websocket, project_id)
    if found is None:
        return
    user, ctx = found
    if not ctx.sandbox.is_live(project_id):
        await websocket.close(code=4409)  # sandbox_stopped
        return
    try:
        backend = await ctx.sandbox.get(user["_id"], project_id)
    except SandboxUnavailable as exc:
        await websocket.accept()
        await websocket.send_json({"type": "error", "message": f"Sandbox unavailable: {exc}"})
        await websocket.close()
        return
    await websocket.accept()

    async def on_data(data: bytes) -> None:
        try:
            await websocket.send_json({"type": "output", "data": data.decode("utf-8", errors="replace")})
        except Exception:
            pass

    term = await backend.open_terminal(on_data)
    try:
        while True:
            msg = await websocket.receive_json()
            ctx.sandbox.touch(project_id)
            if msg.get("type") == "input":
                await term.send(str(msg.get("data", "")).encode())
            elif msg.get("type") == "resize":
                await term.resize(int(msg.get("rows", 24)), int(msg.get("cols", 80)))
    except WebSocketDisconnect:
        pass
    except Exception as exc:
        logger.warning("terminal websocket error: %s", exc)
    finally:
        await term.close()
        ctx.sandbox.bus.publish(project_id, {"type": "fs_changed"})


@router.websocket("/projects/{project_id}/events")
async def events_ws(websocket: WebSocket, project_id: str):
    """Live project events: file_changed/deleted/renamed, fs_changed, terminal_output, preview_ready."""
    found = await _ws_project(websocket, project_id)
    if found is None:
        return
    _, ctx = found
    await websocket.accept()
    queue = ctx.sandbox.bus.subscribe(project_id)

    async def pump() -> None:
        while True:
            await websocket.send_json(await queue.get())

    task = asyncio.get_running_loop().create_task(pump())
    try:
        while True:
            await websocket.receive_text()  # keeps the connection open; client pings are ignored
    except WebSocketDisconnect:
        pass
    finally:
        task.cancel()
        ctx.sandbox.bus.unsubscribe(project_id, queue)
