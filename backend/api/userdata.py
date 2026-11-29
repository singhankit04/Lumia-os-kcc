"""Per-user data: uploaded assets/files, documents (Docs Writer) and long-term memories."""
from __future__ import annotations

from typing import List, Optional

from fastapi import APIRouter, Depends, File, HTTPException, Query, Request, UploadFile
from fastapi.responses import FileResponse
from pydantic import BaseModel, Field

from api.auth import _bearer_or_cookie, _user_from_token, current_user, get_ctx
from runtime.context import RuntimeContext
from runtime.data import DataError

router = APIRouter(tags=["userdata"])

_INLINE_KINDS = {"video", "audio", "image"}


# ── assets ───────────────────────────────────────────────────────────────────

@router.post("/assets", status_code=201)
async def upload_asset(file: UploadFile = File(...), kind: Optional[str] = Query(None),
                       user: dict = Depends(current_user), ctx: RuntimeContext = Depends(get_ctx)):
    limit = ctx.settings.max_upload_mb * 1024 * 1024
    content = await file.read(limit + 1)
    if not content:
        raise HTTPException(400, "Uploaded file is empty")
    if kind is not None and kind not in ("video", "audio", "image", "file"):
        raise HTTPException(400, "kind must be one of video, audio, image, file")
    try:
        return await ctx.data.create_asset(user["_id"], file.filename or "file", content,
                                           file.content_type or "", kind=kind)
    except DataError as exc:
        raise HTTPException(exc.status, str(exc))


@router.get("/assets")
async def list_assets(kind: Optional[str] = Query(None), user: dict = Depends(current_user),
                      ctx: RuntimeContext = Depends(get_ctx)):
    return await ctx.data.list_assets(user["_id"], kind)


@router.get("/assets/{asset_id}/file")
async def asset_file(asset_id: str, request: Request, token: Optional[str] = Query(None),
                     ctx: RuntimeContext = Depends(get_ctx)):
    """Serve an asset to its owner (cookie/bearer) or to anyone holding a valid signed ``token``
    (used by <video>/<audio> tags and the render service)."""
    if token and ctx.data.verify_asset_token(token, asset_id):
        doc = await ctx.data.get_asset(None, asset_id)
    else:
        user = await _user_from_token(ctx, _bearer_or_cookie(request))
        doc = await ctx.data.get_asset(user["_id"], asset_id)
    if doc is None:
        raise HTTPException(404, "Asset not found")
    headers = {"X-Content-Type-Options": "nosniff", "Content-Security-Policy": "sandbox"}
    safe_inline = doc["kind"] in _INLINE_KINDS and "svg" not in doc["content_type"]
    return FileResponse(doc["path"], media_type=doc["content_type"], filename=doc["filename"], headers=headers,
                        content_disposition_type="inline" if safe_inline else "attachment")


@router.delete("/assets/{asset_id}")
async def delete_asset(asset_id: str, user: dict = Depends(current_user), ctx: RuntimeContext = Depends(get_ctx)):
    if not await ctx.data.delete_asset(user["_id"], asset_id):
        raise HTTPException(404, "Asset not found")
    return {"deleted": True}


# ── documents ────────────────────────────────────────────────────────────────

class DocBody(BaseModel):
    title: str = Field(default="Untitled", max_length=200)
    content: str = Field(default="", max_length=1_000_000)


class DocPatch(BaseModel):
    title: Optional[str] = Field(default=None, max_length=200)
    content: Optional[str] = Field(default=None, max_length=1_000_000)


@router.get("/documents")
async def list_documents(user: dict = Depends(current_user), ctx: RuntimeContext = Depends(get_ctx)):
    return await ctx.data.list_docs(user["_id"])


@router.post("/documents", status_code=201)
async def create_document(body: DocBody, user: dict = Depends(current_user), ctx: RuntimeContext = Depends(get_ctx)):
    return await ctx.data.create_doc(user["_id"], body.title, body.content)


@router.get("/documents/{doc_id}")
async def get_document(doc_id: str, user: dict = Depends(current_user), ctx: RuntimeContext = Depends(get_ctx)):
    doc = await ctx.data.get_doc(user["_id"], doc_id)
    if doc is None:
        raise HTTPException(404, "Document not found")
    return doc


@router.patch("/documents/{doc_id}")
async def update_document(doc_id: str, body: DocPatch, user: dict = Depends(current_user),
                          ctx: RuntimeContext = Depends(get_ctx)):
    if await ctx.data.get_doc(user["_id"], doc_id) is None:
        raise HTTPException(404, "Document not found")
    return await ctx.data.update_doc(user["_id"], doc_id, reason="edit", coalesce=60, title=body.title, content=body.content)


class RestoreBody(BaseModel):
    version_id: str = ""


@router.get("/documents/{doc_id}/versions")
@router.get("/docs/{doc_id}/versions")
async def list_document_versions(doc_id: str, user: dict = Depends(current_user), ctx: RuntimeContext = Depends(get_ctx)):
    if await ctx.data.get_doc(user["_id"], doc_id) is None:
        raise HTTPException(404, "Document not found")
    return await ctx.data.list_doc_versions(user["_id"], doc_id)


@router.get("/documents/{doc_id}/versions/{version_id}")
@router.get("/docs/{doc_id}/versions/{version_id}")
async def get_document_version(doc_id: str, version_id: str, user: dict = Depends(current_user),
                               ctx: RuntimeContext = Depends(get_ctx)):
    v = await ctx.data.get_doc_version(user["_id"], doc_id, version_id)
    if v is None:
        raise HTTPException(404, "Version not found")
    return v


@router.post("/documents/{doc_id}/restore")
@router.post("/docs/{doc_id}/restore")
async def restore_document_version(doc_id: str, body: RestoreBody, user: dict = Depends(current_user),
                                   ctx: RuntimeContext = Depends(get_ctx)):
    """Restore a version (empty version_id = undo the last change). The replaced state becomes a version too."""
    if await ctx.data.get_doc(user["_id"], doc_id) is None:
        raise HTTPException(404, "Document not found")
    doc = await ctx.data.restore_doc_version(user["_id"], doc_id, body.version_id)
    if doc is None:
        raise HTTPException(404, "Version not found")
    return doc


@router.delete("/documents/{doc_id}")
async def delete_document(doc_id: str, user: dict = Depends(current_user), ctx: RuntimeContext = Depends(get_ctx)):
    if not await ctx.data.delete_doc(user["_id"], doc_id):
        raise HTTPException(404, "Document not found")
    return {"deleted": True}


# ── memories ─────────────────────────────────────────────────────────────────

class MemoryBody(BaseModel):
    text: str = Field(min_length=1, max_length=2000)
    tags: List[str] = Field(default_factory=list, max_length=10)
    category: str = "general"
    importance: int = Field(default=3, ge=1, le=5)
    pinned: bool = False


class MemoryPatch(BaseModel):
    text: Optional[str] = Field(default=None, min_length=1, max_length=2000)
    tags: Optional[List[str]] = Field(default=None, max_length=10)
    category: Optional[str] = None
    importance: Optional[int] = Field(default=None, ge=1, le=5)
    pinned: Optional[bool] = None


class ProfileBody(BaseModel):
    name: Optional[str] = Field(default=None, max_length=200)
    timezone: Optional[str] = Field(default=None, max_length=64)
    role: Optional[str] = Field(default=None, max_length=200)
    stack: Optional[str] = Field(default=None, max_length=300)
    style: Optional[str] = Field(default=None, max_length=300)
    summary: Optional[str] = Field(default=None, max_length=800)
    goals: Optional[List[str]] = Field(default=None, max_length=10)


def _check_category(ctx: RuntimeContext, category: Optional[str]) -> None:
    if category is not None and category not in ctx.data.MEMORY_CATEGORIES:
        raise HTTPException(422, f"category must be one of: {', '.join(ctx.data.MEMORY_CATEGORIES)}")


def _reject_secrets(*values: Optional[str]) -> None:
    from runtime.memory import has_secret
    if any(v and has_secret(v) for v in values):
        raise HTTPException(422, "That looks like a secret (key, password, token or ID number); memory is not the place for it")


@router.get("/memories")
async def list_memories(q: str = "", category: Optional[str] = Query(None), limit: int = Query(50, ge=1, le=200),
                        user: dict = Depends(current_user), ctx: RuntimeContext = Depends(get_ctx)):
    _check_category(ctx, category)
    return await ctx.data.search_memories(user["_id"], q, limit, category)


@router.post("/memories", status_code=201)
async def add_memory(body: MemoryBody, user: dict = Depends(current_user), ctx: RuntimeContext = Depends(get_ctx)):
    _check_category(ctx, body.category)
    _reject_secrets(body.text)
    return await ctx.data.add_memory(user["_id"], body.text, body.tags, category=body.category,
                                     importance=body.importance, pinned=body.pinned, source="explicit")


@router.patch("/memories/{memory_id}")
async def update_memory(memory_id: str, body: MemoryPatch, user: dict = Depends(current_user),
                        ctx: RuntimeContext = Depends(get_ctx)):
    _check_category(ctx, body.category)
    _reject_secrets(body.text)
    if await ctx.data.get_memory(user["_id"], memory_id) is None:
        raise HTTPException(404, "Memory not found")
    return await ctx.data.update_memory(user["_id"], memory_id, **body.model_dump())


@router.delete("/memories/{memory_id}")
async def delete_memory(memory_id: str, user: dict = Depends(current_user), ctx: RuntimeContext = Depends(get_ctx)):
    if not await ctx.data.delete_memory(user["_id"], memory_id):
        raise HTTPException(404, "Memory not found")
    return {"deleted": True}


@router.delete("/memories")
async def forget_everything(confirm: bool = Query(False), user: dict = Depends(current_user),
                            ctx: RuntimeContext = Depends(get_ctx)):
    """Wipe all memories, the profile and conversation summaries. Requires ``?confirm=true``."""
    if not confirm:
        raise HTTPException(400, "Pass ?confirm=true to delete all memories, the profile and conversation summaries")
    return {"deleted": await ctx.data.delete_all_memories(user["_id"])}


@router.get("/memories/export")
async def export_memories(user: dict = Depends(current_user), ctx: RuntimeContext = Depends(get_ctx)):
    uid = user["_id"]
    return {"profile": await ctx.data.get_profile(uid),
            "memories": await ctx.data.list_memories(uid, limit=1000, include_expired=True),
            "conversations": await ctx.data.list_summaries(uid, 200)}


@router.get("/profile")
async def get_profile(user: dict = Depends(current_user), ctx: RuntimeContext = Depends(get_ctx)):
    return await ctx.data.get_profile(user["_id"])


@router.put("/profile")
async def put_profile(body: ProfileBody, user: dict = Depends(current_user), ctx: RuntimeContext = Depends(get_ctx)):
    patch = body.model_dump(exclude_none=True)
    _reject_secrets(*[v for v in patch.values() if isinstance(v, str)])
    if patch.get("timezone"):
        try:
            from zoneinfo import ZoneInfo
            ZoneInfo(patch["timezone"])
        except Exception:
            raise HTTPException(422, "timezone must be an IANA name such as Asia/Kolkata")
    return await ctx.data.update_profile(user["_id"], patch)


@router.get("/conversations")
async def conversation_summaries(limit: int = Query(20, ge=1, le=100), user: dict = Depends(current_user),
                                 ctx: RuntimeContext = Depends(get_ctx)):
    return await ctx.data.list_summaries(user["_id"], limit)
