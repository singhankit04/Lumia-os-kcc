"""Data-access layer. Every method takes ``user_id`` and filters on it (tenant isolation)."""
from __future__ import annotations

import mimetypes
import re
import time
import uuid
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Any, Dict, List, Optional

import jwt


def new_id() -> str:
    return uuid.uuid4().hex


def _out(doc: Optional[dict]) -> Optional[dict]:
    if doc is None:
        return None
    d = dict(doc)
    d["id"] = d.pop("_id")
    return d


def _kind_for(content_type: str, filename: str) -> str:
    ct = content_type or mimetypes.guess_type(filename)[0] or ""
    for prefix in ("video", "audio", "image"):
        if ct.startswith(prefix):
            return prefix
    return "file"


class DataError(Exception):
    """Raised for validation/limit problems (mapped to HTTP 4xx by the API layer)."""

    def __init__(self, message: str, status: int = 400) -> None:
        super().__init__(message)
        self.status = status


class Data:
    def __init__(self, db: Any, settings: Any) -> None:
        self.db = db
        self.settings = settings
        self.root = Path(settings.data_dir).resolve()

    # ── Assets (uploads, generated media, user files) ───────────────────────
    async def create_asset(
        self, user_id: str, filename: str, content: bytes, content_type: str = "",
        kind: Optional[str] = None, meta: Optional[dict] = None,
    ) -> dict:
        if len(content) > self.settings.max_upload_mb * 1024 * 1024:
            raise DataError(f"File exceeds {self.settings.max_upload_mb} MB limit", 413)
        asset_id = new_id()
        safe = re.sub(r"[^A-Za-z0-9._-]", "_", Path(filename or "file").name)[:120] or "file"
        folder = self.root / "uploads" / user_id
        folder.mkdir(parents=True, exist_ok=True)
        path = folder / f"{asset_id}_{safe}"
        path.write_bytes(content)
        ct = content_type or mimetypes.guess_type(safe)[0] or "application/octet-stream"
        doc = {
            "_id": asset_id, "user_id": user_id, "filename": safe, "content_type": ct,
            "kind": kind or _kind_for(ct, safe), "size": len(content), "path": str(path),
            "meta": meta or {}, "created_at": time.time(),
        }
        await self.db.assets.insert_one(doc)
        return self.public_asset(doc)

    def public_asset(self, doc: dict) -> dict:
        d = _out(doc)
        d.pop("path", None)
        d["url"] = self.asset_url(d["id"])
        return d

    def sign_asset(self, asset_id: str, ttl_sec: int = 86400) -> str:
        return jwt.encode(
            {"sub": asset_id, "typ": "asset", "exp": datetime.now(timezone.utc) + timedelta(seconds=ttl_sec)},
            self.settings.jwt_secret, algorithm="HS256")

    def verify_asset_token(self, token: str, asset_id: str) -> bool:
        try:
            p = jwt.decode(token, self.settings.jwt_secret, algorithms=["HS256"])
        except jwt.PyJWTError:
            return False
        return p.get("typ") == "asset" and p.get("sub") == asset_id

    def asset_url(self, asset_id: str, ttl_sec: int = 86400) -> str:
        base = self.settings.public_base_url.rstrip("/")
        return f"{base}/api/assets/{asset_id}/file?token={self.sign_asset(asset_id, ttl_sec)}"

    async def get_asset(self, user_id: Optional[str], asset_id: str) -> Optional[dict]:
        q: Dict[str, Any] = {"_id": asset_id}
        if user_id is not None:
            q["user_id"] = user_id
        return await self.db.assets.find_one(q)

    async def list_assets(self, user_id: str, kind: Optional[str] = None) -> List[dict]:
        q: Dict[str, Any] = {"user_id": user_id}
        if kind:
            q["kind"] = kind
        docs = await self.db.assets.find(q).sort("created_at", -1).to_list(500)
        return [self.public_asset(d) for d in docs]

    async def delete_asset(self, user_id: str, asset_id: str) -> bool:
        doc = await self.get_asset(user_id, asset_id)
        if doc is None:
            return False
        Path(doc["path"]).unlink(missing_ok=True)
        await self.db.assets.delete_one({"_id": asset_id})
        return True

    async def read_asset_bytes(self, user_id: str, asset_id: str) -> Optional[tuple]:
        doc = await self.get_asset(user_id, asset_id)
        if doc is None:
            return None
        return doc, Path(doc["path"]).read_bytes()

    async def search_assets(self, user_id: str, query: str, limit: int = 20) -> List[dict]:
        docs = await self.db.assets.find(
            {"user_id": user_id, "filename": {"$regex": re.escape(query), "$options": "i"}}).to_list(limit)
        return [self.public_asset(d) for d in docs]

    # ── Docs ────────────────────────────────────────────────────────────────
    async def create_doc(self, user_id: str, title: str, content: str = "") -> dict:
        now = time.time()
        doc = {"_id": new_id(), "user_id": user_id, "title": title.strip() or "Untitled",
               "content": content, "created_at": now, "updated_at": now}
        await self.db.docs.insert_one(doc)
        return _out(doc)

    async def get_doc(self, user_id: str, doc_id: str) -> Optional[dict]:
        return _out(await self.db.docs.find_one({"_id": doc_id, "user_id": user_id}))

    async def list_docs(self, user_id: str) -> List[dict]:
        docs = await self.db.docs.find({"user_id": user_id}).sort("updated_at", -1).to_list(500)
        return [{**_out(d), "content": d["content"][:200]} for d in docs]

    DOC_VERSION_CAP = 50

    async def update_doc(self, user_id: str, doc_id: str, reason: str = "edit", coalesce: float = 0,
                         **fields: Any) -> Optional[dict]:
        """Update a document; the previous title/content is kept as a version (capped, newest wins).

        ``coalesce`` (seconds): skip snapshotting when the latest version is that recent (UI autosave bursts).
        """
        fields = {k: v for k, v in fields.items() if k in ("title", "content") and v is not None}
        cur = await self.db.docs.find_one({"_id": doc_id, "user_id": user_id})
        if cur is not None and any(cur.get(k) != v for k, v in fields.items()):
            await self._snapshot_doc(cur, reason, coalesce)
        fields["updated_at"] = time.time()
        await self.db.docs.update_one({"_id": doc_id, "user_id": user_id}, {"$set": fields})
        return await self.get_doc(user_id, doc_id)

    async def _snapshot_doc(self, cur: dict, reason: str, coalesce: float = 0) -> None:
        last = await self.db.doc_versions.find({"doc_id": cur["_id"], "user_id": cur["user_id"]})             .sort("created_at", -1).to_list(1)
        now = time.time()
        if last and coalesce and now - last[0]["created_at"] < coalesce:
            return
        if last:
            now = max(now, last[0]["created_at"] + 1e-6)  # strictly increasing: coarse clocks must not reorder versions
        if last and last[0]["content"] == cur.get("content", "") and last[0]["title"] == cur.get("title", ""):
            return
        await self.db.doc_versions.insert_one({
            "_id": new_id(), "doc_id": cur["_id"], "user_id": cur["user_id"], "title": cur.get("title", ""),
            "content": cur.get("content", ""), "reason": reason, "created_at": now})
        old = await self.db.doc_versions.find({"doc_id": cur["_id"], "user_id": cur["user_id"]})             .sort("created_at", -1).to_list(1000)
        for v in old[self.DOC_VERSION_CAP:]:
            await self.db.doc_versions.delete_one({"_id": v["_id"]})

    async def list_doc_versions(self, user_id: str, doc_id: str) -> List[dict]:
        docs = await self.db.doc_versions.find({"doc_id": doc_id, "user_id": user_id}).sort("created_at", -1).to_list(200)
        return [{"id": v["_id"], "title": v["title"], "reason": v.get("reason", ""), "created_at": v["created_at"],
                 "size": len(v["content"]), "preview": v["content"][:160]} for v in docs]

    async def get_doc_version(self, user_id: str, doc_id: str, version_id: str) -> Optional[dict]:
        v = await self.db.doc_versions.find_one({"_id": version_id, "doc_id": doc_id, "user_id": user_id})
        if v is None:
            return None
        return {"id": v["_id"], "doc_id": doc_id, "title": v["title"], "content": v["content"],
                "reason": v.get("reason", ""), "created_at": v["created_at"]}

    async def restore_doc_version(self, user_id: str, doc_id: str, version_id: str = "") -> Optional[dict]:
        """Restore a version (default: the latest one = undo). The current state is snapshotted first so it can be undone."""
        if version_id:
            v = await self.get_doc_version(user_id, doc_id, version_id)
        else:
            vs = await self.list_doc_versions(user_id, doc_id)
            v = await self.get_doc_version(user_id, doc_id, vs[0]["id"]) if vs else None
        if v is None:
            return None
        return await self.update_doc(user_id, doc_id, reason="restore", title=v["title"], content=v["content"])

    async def delete_doc(self, user_id: str, doc_id: str) -> bool:
        r = await self.db.docs.delete_one({"_id": doc_id, "user_id": user_id})
        if r.deleted_count > 0:
            await self.db.doc_versions.delete_many({"doc_id": doc_id, "user_id": user_id})
        return r.deleted_count > 0

    # ── Memories, profile, conversation summaries ───────────────────────────
    MEMORY_CATEGORIES = ("identity", "preference", "project", "goal", "relationship", "routine", "context", "general")
    PROFILE_FIELDS = ("name", "timezone", "role", "stack", "style", "goals", "summary")

    @staticmethod
    def _category_query(category: str) -> dict:
        """Memories saved before categories existed have no field: they count as 'general'."""
        if category == "general":
            return {"$or": [{"category": "general"}, {"category": {"$exists": False}}]}
        return {"category": category}

    @staticmethod
    def _memory(doc: Optional[dict]) -> Optional[dict]:
        """Public view with defaults, so memories saved before the richer schema still read correctly."""
        if doc is None:
            return None
        d = _out(doc)
        d.setdefault("category", "general")
        d.setdefault("importance", 3)
        d.setdefault("pinned", False)
        d.setdefault("source", "explicit")
        d.setdefault("tags", [])
        d.setdefault("updated_at", d.get("created_at", 0))
        d.setdefault("last_used_at", None)
        d.setdefault("expires_at", None)
        return d

    async def add_memory(self, user_id: str, text: str, tags: Optional[List[str]] = None, category: str = "general",
                         importance: int = 3, pinned: bool = False, source: str = "explicit", session_id: str = "",
                         expires_at: Optional[float] = None) -> dict:
        now = time.time()
        doc = {"_id": new_id(), "user_id": user_id, "text": text.strip(),
               "tags": [t.lower() for t in (tags or [])],
               "category": category if category in self.MEMORY_CATEGORIES else "general",
               "importance": min(max(int(importance), 1), 5), "pinned": bool(pinned), "source": source,
               "session_id": session_id, "created_at": now, "updated_at": now, "last_used_at": None,
               "expires_at": expires_at}
        await self.db.memories.insert_one(doc)
        return self._memory(doc)

    async def get_memory(self, user_id: str, memory_id: str) -> Optional[dict]:
        return self._memory(await self.db.memories.find_one({"_id": memory_id, "user_id": user_id}))

    async def update_memory(self, user_id: str, memory_id: str, **fields: Any) -> Optional[dict]:
        allowed = {"text", "category", "importance", "pinned", "tags", "expires_at"}
        patch = {k: v for k, v in fields.items() if k in allowed and v is not None}
        if "text" in patch:
            patch["text"] = str(patch["text"]).strip()
        if "category" in patch and patch["category"] not in self.MEMORY_CATEGORIES:
            patch["category"] = "general"
        if "importance" in patch:
            patch["importance"] = min(max(int(patch["importance"]), 1), 5)
        if "tags" in patch:
            patch["tags"] = [str(t).lower() for t in patch["tags"]]
        patch["updated_at"] = time.time()
        await self.db.memories.update_one({"_id": memory_id, "user_id": user_id}, {"$set": patch})
        return await self.get_memory(user_id, memory_id)

    async def list_memories(self, user_id: str, category: Optional[str] = None, limit: int = 400,
                            include_expired: bool = False) -> List[dict]:
        q: Dict[str, Any] = {"user_id": user_id}
        if category:
            q.update(self._category_query(category))
        docs = await self.db.memories.find(q).sort("created_at", -1).to_list(limit)
        now = time.time()
        return [self._memory(d) for d in docs
                if include_expired or not d.get("expires_at") or d["expires_at"] > now]

    async def search_memories(self, user_id: str, query: str = "", limit: int = 10,
                              category: Optional[str] = None) -> List[dict]:
        q: Dict[str, Any] = {"user_id": user_id}
        if category:
            q.update(self._category_query(category))
        words = re.findall(r"\w+", query.lower())
        if words:  # any word may match a tag exactly; words > 2 chars may also match inside the text
            q["$and"] = [{"$or": [{"text": {"$regex": re.escape(w), "$options": "i"}} for w in words if len(w) > 2]
                                 + [{"tags": {"$in": words}}]}]
        docs = await self.db.memories.find(q).sort("created_at", -1).to_list(limit)
        return [self._memory(d) for d in docs]

    async def touch_memories(self, ids: List[str]) -> None:
        if ids:
            await self.db.memories.update_many({"_id": {"$in": ids}}, {"$set": {"last_used_at": time.time()}})

    async def delete_memory(self, user_id: str, memory_id: str) -> bool:
        r = await self.db.memories.delete_one({"_id": memory_id, "user_id": user_id})
        return r.deleted_count > 0

    async def delete_all_memories(self, user_id: str) -> int:
        r = await self.db.memories.delete_many({"user_id": user_id})
        await self.db.profiles.delete_one({"_id": user_id})
        await self.db.session_summaries.delete_many({"user_id": user_id})
        return r.deleted_count

    async def get_profile(self, user_id: str) -> dict:
        doc = await self.db.profiles.find_one({"_id": user_id}) or {}
        return {"name": doc.get("name", ""), "timezone": doc.get("timezone", ""), "role": doc.get("role", ""),
                "stack": doc.get("stack", ""), "style": doc.get("style", ""), "goals": list(doc.get("goals", [])),
                "summary": doc.get("summary", ""), "facts_since_summary": doc.get("facts_since_summary", 0),
                "updated_at": doc.get("updated_at")}

    async def update_profile(self, user_id: str, patch: dict, goals_add: Optional[List[str]] = None) -> dict:
        update: Dict[str, Any] = {k: str(v).strip()[:500] for k, v in patch.items()
                                  if k in self.PROFILE_FIELDS and k != "goals" and v is not None}
        profile = await self.get_profile(user_id)
        goals = list(patch["goals"]) if isinstance(patch.get("goals"), list) else profile["goals"]
        for g in goals_add or []:
            g = str(g).strip()[:200]
            if g and g.lower() not in {x.lower() for x in goals}:
                goals.append(g)
        update["goals"] = [str(g).strip()[:200] for g in goals if str(g).strip()][:10]
        update["updated_at"] = time.time()
        await self.db.profiles.update_one({"_id": user_id}, {"$set": update}, upsert=True)
        return await self.get_profile(user_id)

    async def bump_facts_since_summary(self, user_id: str, n: int = 1, reset: bool = False) -> None:
        op = {"$set": {"facts_since_summary": 0}} if reset else {"$inc": {"facts_since_summary": n}}
        await self.db.profiles.update_one({"_id": user_id}, op, upsert=True)

    async def save_summary(self, user_id: str, session_id: str, app_id: str, summary: str) -> None:
        await self.db.session_summaries.update_one(
            {"_id": session_id},
            {"$set": {"user_id": user_id, "app_id": app_id, "summary": summary.strip()[:600], "updated_at": time.time()}},
            upsert=True)

    async def list_summaries(self, user_id: str, limit: int = 20, exclude_session: str = "") -> List[dict]:
        q: Dict[str, Any] = {"user_id": user_id}
        if exclude_session:
            q["_id"] = {"$ne": exclude_session}
        docs = await self.db.session_summaries.find(q).sort("updated_at", -1).to_list(limit)
        return [{**_out(d)} for d in docs]

    async def search_summaries(self, user_id: str, query: str, limit: int = 5) -> List[dict]:
        words = [w for w in re.findall(r"\w+", query.lower()) if len(w) > 2]
        if not words:
            return await self.list_summaries(user_id, limit)
        q = {"user_id": user_id, "$or": [{"summary": {"$regex": re.escape(w), "$options": "i"}} for w in words]}
        docs = await self.db.session_summaries.find(q).sort("updated_at", -1).to_list(limit)
        return [_out(d) for d in docs]

    # ── IDE projects & file snapshots ───────────────────────────────────────
    async def create_ide_project(self, user_id: str, name: str, template: str) -> dict:
        now = time.time()
        doc = {"_id": new_id(), "user_id": user_id, "name": name.strip() or "untitled", "template": template,
               "sandbox_id": "", "created_at": now, "last_opened_at": now}
        await self.db.ide_projects.insert_one(doc)
        return _out(doc)

    async def get_ide_project(self, user_id: str, project_id: str) -> Optional[dict]:
        return _out(await self.db.ide_projects.find_one({"_id": project_id, "user_id": user_id}))

    async def list_ide_projects(self, user_id: str) -> List[dict]:
        docs = await self.db.ide_projects.find({"user_id": user_id}).sort("last_opened_at", -1).to_list(200)
        return [_out(d) for d in docs]

    async def update_ide_project(self, project_id: str, **fields: Any) -> None:
        await self.db.ide_projects.update_one({"_id": project_id}, {"$set": fields})

    async def delete_ide_project(self, user_id: str, project_id: str) -> bool:
        r = await self.db.ide_projects.delete_one({"_id": project_id, "user_id": user_id})
        if r.deleted_count:
            await self.db.ide_files.delete_many({"project_id": project_id})
        return r.deleted_count > 0

    async def upsert_snapshot(self, project_id: str, path: str, content: str) -> None:
        await self.db.ide_files.update_one(
            {"project_id": project_id, "path": path},
            {"$set": {"content": content, "updated_at": time.time()}}, upsert=True)

    async def list_snapshots(self, project_id: str) -> List[dict]:
        return await self.db.ide_files.find({"project_id": project_id}).to_list(None)

    async def delete_snapshots(self, project_id: str, path: str) -> None:
        """Delete a file snapshot, or every snapshot under ``path/`` if it is a directory."""
        await self.db.ide_files.delete_many(
            {"project_id": project_id, "$or": [{"path": path}, {"path": {"$regex": "^" + re.escape(path) + "/"}}]})

    async def rename_snapshots(self, project_id: str, old: str, new: str) -> None:
        docs = await self.db.ide_files.find(
            {"project_id": project_id,
             "$or": [{"path": old}, {"path": {"$regex": "^" + re.escape(old) + "/"}}]}).to_list(None)
        for d in docs:
            await self.db.ide_files.update_one({"_id": d["_id"]}, {"$set": {"path": new + d["path"][len(old):]}})

    # ── Video projects & render jobs ────────────────────────────────────────
    async def create_video_project(self, user_id: str, name: str, timeline: dict) -> dict:
        now = time.time()
        doc = {"_id": new_id(), "user_id": user_id, "name": name.strip() or "Untitled video",
               "timeline": timeline, "created_at": now, "updated_at": now}
        await self.db.video_projects.insert_one(doc)
        return _out(doc)

    async def get_video_project(self, user_id: str, project_id: str) -> Optional[dict]:
        return _out(await self.db.video_projects.find_one({"_id": project_id, "user_id": user_id}))

    async def list_video_projects(self, user_id: str) -> List[dict]:
        docs = await self.db.video_projects.find({"user_id": user_id}).sort("updated_at", -1).to_list(200)
        return [{k: v for k, v in _out(d).items() if k != "timeline"} for d in docs]

    async def update_video_project(self, user_id: str, project_id: str, **fields: Any) -> Optional[dict]:
        fields["updated_at"] = time.time()
        await self.db.video_projects.update_one({"_id": project_id, "user_id": user_id}, {"$set": fields})
        return await self.get_video_project(user_id, project_id)

    async def delete_video_project(self, user_id: str, project_id: str) -> bool:
        r = await self.db.video_projects.delete_one({"_id": project_id, "user_id": user_id})
        if r.deleted_count:
            await self.db.video_versions.delete_many({"project_id": project_id, "user_id": user_id})
        return r.deleted_count > 0

    # Timeline checkpoints (one per agent turn / restore) back POST /video/projects/{id}/undo
    VIDEO_VERSION_CAP = 50

    async def add_video_version(self, user_id: str, project_id: str, timeline: dict, label: str = "") -> dict:
        doc = {"_id": new_id(), "user_id": user_id, "project_id": project_id, "timeline": timeline, "label": label[:80],
               "created_at": time.time()}
        await self.db.video_versions.insert_one(doc)
        extra = await self.db.video_versions.find({"project_id": project_id, "user_id": user_id}).sort("created_at", -1).skip(
            self.VIDEO_VERSION_CAP).to_list(None)
        for d in extra:
            await self.db.video_versions.delete_one({"_id": d["_id"]})
        return _out(doc)

    async def list_video_versions(self, user_id: str, project_id: str, with_timeline: bool = False) -> List[dict]:
        docs = await self.db.video_versions.find({"project_id": project_id, "user_id": user_id}).sort("created_at", -1).to_list(
            self.VIDEO_VERSION_CAP)
        return [{k: v for k, v in _out(d).items() if with_timeline or k != "timeline"} for d in docs]

    async def get_video_version(self, user_id: str, project_id: str, version_id: str) -> Optional[dict]:
        return _out(await self.db.video_versions.find_one({"_id": version_id, "project_id": project_id, "user_id": user_id}))

    async def delete_video_version(self, version_id: str) -> None:
        await self.db.video_versions.delete_one({"_id": version_id})

    async def create_render_job(self, user_id: str, project_id: str, fmt: str, scale: float) -> dict:
        doc = {"_id": new_id(), "user_id": user_id, "project_id": project_id, "format": fmt, "scale": scale,
               "status": "queued", "progress": 0.0, "output": "", "error": "", "created_at": time.time()}
        await self.db.render_jobs.insert_one(doc)
        return _out(doc)

    async def get_render_job(self, user_id: str, job_id: str) -> Optional[dict]:
        return _out(await self.db.render_jobs.find_one({"_id": job_id, "user_id": user_id}))

    async def update_render_job(self, job_id: str, **fields: Any) -> None:
        await self.db.render_jobs.update_one({"_id": job_id}, {"$set": fields})
