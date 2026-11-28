from __future__ import annotations

import asyncio
import time
import uuid
from dataclasses import dataclass, field
from typing import Any, Dict, List, Optional

from .events import SessionEvent


@dataclass
class SurfaceManager:
    """Manages active, model-visible nodes in the session log (DeepSeek Harness surface projection)."""
    nodes: List[int] = field(default_factory=list)
    content_generation: int = 0

    def apply_op(self, seq: int, op: str = "append") -> None:
        if op == "append":
            self.nodes.append(seq)
            self.content_generation += 1
        elif op == "skip":
            pass
        elif op.startswith("replace:"):
            # Compact/replace a region of events with a replacement event (compaction)
            try:
                parts = op.split(":")
                start_seq = int(parts[1])
                end_seq = int(parts[2])
                self.nodes = [n for n in self.nodes if n < start_seq or n > end_seq]
                self.nodes.append(seq)
                self.nodes.sort()
                self.content_generation += 1
            except Exception:
                self.nodes.append(seq)
                self.content_generation += 1


def _size(m: dict) -> int:
    n = len(str(m.get("content") or ""))
    for tc in m.get("tool_calls") or []:
        n += len(str(tc.get("function", {}).get("arguments", "")))
    return n


def compact_messages(messages: List[dict], max_chars: int, keep_recent: int = 8, stub: int = 400) -> List[dict]:
    """Shrink old, bulky tool output/arguments (oldest first) until the history fits ``max_chars``."""
    total = sum(_size(m) for m in messages)
    if total <= max_chars:
        return messages
    out = [dict(m) for m in messages]
    for i in range(max(0, len(out) - keep_recent)):
        if total <= max_chars:
            break
        m = out[i]
        before = _size(m)
        if m["role"] == "tool" and len(m["content"]) > stub:
            m["content"] = m["content"][:stub] + "\n...[older output omitted to save context]"
        elif m["role"] == "assistant" and m.get("tool_calls"):
            calls = []
            for tc in m["tool_calls"]:
                tc = {**tc, "function": dict(tc["function"])}
                if len(str(tc["function"].get("arguments", ""))) > stub:
                    tc["function"]["arguments"] = '{"note": "large arguments omitted from history"}'
                calls.append(tc)
            m["tool_calls"] = calls
        total -= before - _size(m)
    return out


@dataclass
class Session:
    """Durable event-sourced agent session."""
    id: str
    app_id: str
    created_at: float = field(default_factory=time.time)
    log: List[SessionEvent] = field(default_factory=list)
    surface: SurfaceManager = field(default_factory=SurfaceManager)
    turn_count: int = 0
    step_count: int = 0
    user_id: str = ""
    meta: Dict[str, Any] = field(default_factory=dict)  # e.g. project_id, depth, parent_session_id
    persisted: int = 0  # number of log events already written to the DB
    recent_calls: list = field(default_factory=list, repr=False)  # (call key, failed) ring for loop hints
    lock: asyncio.Lock = field(default_factory=asyncio.Lock, repr=False)

    @property
    def surface_nodes(self) -> List[int]:
        return self.surface.nodes

    def append(self, type: str, data: dict, surface_op: str = "append") -> SessionEvent:
        """Append an immutable event to the log and update surface projection."""
        seq = len(self.log)
        event = SessionEvent(seq=seq, type=type, data=data, surface_op=surface_op)
        self.log.append(event)
        self.surface.apply_op(seq, surface_op)
        return event

    def derive_messages(self, max_chars: Optional[int] = None) -> List[dict]:
        """Walk surface_nodes to build an OpenAI-compatible message array.

        With ``max_chars`` the model-visible history is compacted (the event log is untouched): old tool
        results and old tool-call arguments are shortened first, newest messages stay intact.
        """
        messages: List[dict] = []
        for seq in self.surface.nodes:
            if seq >= len(self.log):
                continue
            event = self.log[seq]
            if event.type == "user/message":
                messages.append({"role": "user", "content": event.data.get("content", "")})
            elif event.type == "assistant/message":
                msg: dict = {
                    "role": "assistant",
                    "content": event.data.get("content", ""),
                }
                tool_calls = event.data.get("tool_calls")
                if tool_calls:
                    msg["tool_calls"] = tool_calls
                messages.append(msg)
            elif event.type == "tool/result":
                messages.append(
                    {
                        "role": "tool",
                        "tool_call_id": event.data.get("tool_call_id", ""),
                        "content": str(event.data.get("result", "")),
                    }
                )
            elif event.type == "system/message":
                # System messages can be projected if explicit in log
                content = event.data.get("content", "")
                if content:
                    messages.append({"role": "system", "content": content})
        return compact_messages(messages, max_chars) if max_chars else messages


class SessionStore:
    """Session store: in-memory cache with write-through persistence to MongoDB.

    ``db=None`` gives a pure in-memory store (used by runtime unit tests).
    Every lookup that takes ``user_id`` enforces ownership.
    """

    MAX_CACHED = 500

    def __init__(self, db: Any = None) -> None:
        self.db = db
        self._cache: Dict[str, Session] = {}

    def _remember(self, session: Session) -> None:
        if len(self._cache) >= self.MAX_CACHED:
            for sid in [k for k, v in self._cache.items() if not v.lock.locked()][: self.MAX_CACHED // 5]:
                self._cache.pop(sid, None)
        self._cache[session.id] = session

    async def create(
        self,
        app_id: str,
        user_id: str = "",
        meta: Optional[dict] = None,
        session_id: Optional[str] = None,
    ) -> Session:
        session = Session(id=session_id or str(uuid.uuid4()), app_id=app_id, user_id=user_id, meta=dict(meta or {}))
        self._remember(session)
        await self._save_meta(session)
        return session

    async def get(self, session_id: str, user_id: Optional[str] = None) -> Optional[Session]:
        session = self._cache.get(session_id)
        if session is None and self.db is not None:
            session = await self._load(session_id)
            if session is not None:
                self._remember(session)
        if session is None or (user_id is not None and session.user_id != user_id):
            return None
        return session

    async def list(self, user_id: str, app_id: Optional[str] = None) -> List[dict]:
        if self.db is None:
            return [self._summary(s) for s in self._cache.values()
                    if s.user_id == user_id and (app_id is None or s.app_id == app_id)]
        query: dict = {"user_id": user_id}
        if app_id:
            query["app_id"] = app_id
        docs = await self.db.sessions.find(query).sort("created_at", -1).to_list(200)
        return [
            {"session_id": d["_id"], "app_id": d["app_id"], "created_at": d["created_at"],
             "turn_count": d.get("turn_count", 0), "event_count": d.get("event_count", 0),
             "meta": d.get("meta", {})}
            for d in docs
        ]

    async def delete(self, session_id: str, user_id: Optional[str] = None) -> bool:
        session = await self.get(session_id, user_id)
        if session is None:
            return False
        self._cache.pop(session_id, None)
        if self.db is not None:
            await self.db.sessions.delete_one({"_id": session_id})
            await self.db.session_events.delete_many({"session_id": session_id})
        return True

    async def save(self, session: Session) -> None:
        """Persist events appended since the last save, plus session counters."""
        if self.db is None:
            return
        new = session.log[session.persisted:]
        if new:
            await self.db.session_events.insert_many(
                [{"session_id": session.id, "seq": e.seq, "type": e.type, "data": e.data,
                  "ts": e.timestamp, "surface_op": e.surface_op} for e in new]
            )
            session.persisted = len(session.log)
        await self._save_meta(session)

    # -- internals -----------------------------------------------------------
    @staticmethod
    def _summary(s: Session) -> dict:
        return {"session_id": s.id, "app_id": s.app_id, "created_at": s.created_at,
                "turn_count": s.turn_count, "event_count": len(s.log), "meta": s.meta}

    async def _save_meta(self, session: Session) -> None:
        if self.db is None:
            return
        await self.db.sessions.update_one(
            {"_id": session.id},
            {"$set": {"user_id": session.user_id, "app_id": session.app_id, "created_at": session.created_at,
                      "turn_count": session.turn_count, "step_count": session.step_count,
                      "event_count": len(session.log), "meta": session.meta}},
            upsert=True,
        )

    async def _load(self, session_id: str) -> Optional[Session]:
        doc = await self.db.sessions.find_one({"_id": session_id})
        if doc is None:
            return None
        session = Session(
            id=doc["_id"], app_id=doc["app_id"], created_at=doc["created_at"], user_id=doc.get("user_id", ""),
            turn_count=doc.get("turn_count", 0), step_count=doc.get("step_count", 0), meta=doc.get("meta", {}),
        )
        events = await self.db.session_events.find({"session_id": session_id}).sort("seq", 1).to_list(None)
        for e in events:
            # Replaying through append() rebuilds the surface projection deterministically.
            session.append(e["type"], e["data"], e.get("surface_op", "append"))
        session.persisted = len(session.log)
        return session
