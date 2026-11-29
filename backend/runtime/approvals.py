"""Human-in-the-loop approvals for risky tool calls, plus per-user AI usage metering.

A paused turn waits on an in-memory event that ``decide`` sets, so approving in the web UI (or via another channel such
as Telegram, which calls ``decide`` with the same ids) resumes it instantly. The Mongo ``approvals`` collection is the
source of truth, so a decision made in another process is still seen by the polling fallback in ``wait``.
"""
from __future__ import annotations

import asyncio
import json
import logging
import time
from datetime import datetime, timezone
from typing import Any, Dict, List, Optional

from llm.client_factory import LlmError

from .data import new_id

logger = logging.getLogger(__name__)

DECISIONS = {"approve": "approved", "deny": "denied", "always": "approved"}
DEFAULT_TTL = 900.0  # seconds a request stays open before it expires
POLL_SECONDS = 2.0
PREVIEW_CHARS = 240


def _public(doc: dict) -> dict:
    out = {k: v for k, v in doc.items() if k != "_id"}
    out["id"] = doc["_id"]
    return out


def default_preview(tool: str, args: dict) -> str:
    try:
        body = json.dumps(args, ensure_ascii=False, default=str)
    except (TypeError, ValueError):
        body = str(args)
    return f"{tool}({body[:PREVIEW_CHARS]}{'...' if len(body) > PREVIEW_CHARS else ''})"


class ApprovalBroker:
    def __init__(self, db: Any, ttl: float = DEFAULT_TTL) -> None:
        self.db = db
        self.ttl = ttl
        self._events: Dict[str, asyncio.Event] = {}

    async def request(self, user_id: str, tool: str, args: dict, *, source: str = "", session_id: str = "",
                      run_id: str = "", preview: str = "", risk: str = "", channel: str = "web",
                      ttl: Optional[float] = None) -> str:
        now = time.time()
        approval_id = new_id()
        doc = {"_id": approval_id, "user_id": user_id, "source": source, "tool": tool,
               "args_preview": (preview or default_preview(tool, args))[:PREVIEW_CHARS * 2], "args": args, "risk": risk,
               "status": "pending", "channel": channel, "created_at": now, "decided_at": None,
               "expires_at": now + (self.ttl if ttl is None else ttl)}
        if session_id:
            doc["session_id"] = session_id
        if run_id:
            doc["run_id"] = run_id
        await self.db.approvals.insert_one(doc)
        self._events[approval_id] = asyncio.Event()
        return approval_id

    async def get(self, approval_id: str) -> Optional[dict]:
        doc = await self.db.approvals.find_one({"_id": approval_id})
        return _public(doc) if doc else None

    async def wait(self, approval_id: str, timeout: Optional[float] = None) -> str:
        """Block until decided; returns approved | denied | expired (the request is expired when the wait times out)."""
        event = self._events.setdefault(approval_id, asyncio.Event())
        deadline = None if timeout is None else time.monotonic() + timeout
        try:
            while True:
                doc = await self.db.approvals.find_one({"_id": approval_id})
                if doc is None:
                    return "expired"
                if doc["status"] != "pending":
                    return doc["status"]
                if doc["expires_at"] <= time.time():
                    await self._expire_one(approval_id)
                    return "expired"
                remaining = POLL_SECONDS if deadline is None else min(POLL_SECONDS, deadline - time.monotonic())
                if remaining <= 0:
                    await self._expire_one(approval_id)
                    return "expired"
                try:
                    await asyncio.wait_for(event.wait(), remaining)
                except asyncio.TimeoutError:
                    pass
        finally:
            self._events.pop(approval_id, None)

    async def decide(self, user_id: str, approval_id: str, decision: str) -> Optional[dict]:
        """approve | deny | always (approve and stop asking for this tool). None = unknown, not yours, or already closed."""
        if decision not in DECISIONS:
            raise ValueError("decision must be approve, deny or always")
        res = await self.db.approvals.find_one_and_update(
            {"_id": approval_id, "user_id": user_id, "status": "pending", "expires_at": {"$gt": time.time()}},
            {"$set": {"status": DECISIONS[decision], "decided_at": time.time(), "decision": decision}},
            return_document=True)
        if not res:
            return None
        if decision == "always":
            await self.db.approval_prefs.update_one(
                {"_id": f"{user_id}:{res['source']}:{res['tool']}"},
                {"$set": {"user_id": user_id, "source": res["source"], "tool": res["tool"], "created_at": time.time()}},
                upsert=True)
        event = self._events.get(approval_id)
        if event is not None:
            event.set()
        return _public(res)

    async def is_always(self, user_id: str, source: str, tool: str) -> bool:
        return await self.db.approval_prefs.find_one({"_id": f"{user_id}:{source}:{tool}"}) is not None

    async def list_pending(self, user_id: str) -> List[dict]:
        return await self.list(user_id, "pending")

    async def list(self, user_id: str, status: Optional[str] = None, limit: int = 100) -> List[dict]:
        query: dict = {"user_id": user_id}
        if status == "pending":
            query["expires_at"] = {"$gt": time.time()}
        if status:
            query["status"] = status
        docs = await self.db.approvals.find(query).sort("created_at", -1).to_list(limit)
        return [_public(d) for d in docs]

    async def _expire_one(self, approval_id: str) -> None:
        await self.db.approvals.update_one({"_id": approval_id, "status": "pending"},
                                           {"$set": {"status": "expired", "decided_at": time.time()}})

    async def expire(self, session_id: str = "") -> int:
        """Close pending requests past their deadline (or all of a session's, when a turn is cancelled)."""
        query: dict = {"status": "pending"}
        query.update({"session_id": session_id} if session_id else {"expires_at": {"$lte": time.time()}})
        ids = [d["_id"] for d in await self.db.approvals.find(query).to_list(None)]
        for approval_id in ids:
            await self._expire_one(approval_id)
            event = self._events.get(approval_id)
            if event is not None:
                event.set()
        return len(ids)


class UsageMeter:
    """Per-user, per-day token totals (Mongo ``usage``) and the optional daily budget (0 = off)."""

    def __init__(self, db: Any, daily_budget: int = 0) -> None:
        self.db = db
        self.daily_budget = daily_budget

    @staticmethod
    def today() -> str:
        return datetime.now(timezone.utc).strftime("%Y-%m-%d")

    async def record(self, user_id: str, usage: dict, app_id: str = "") -> None:
        if not user_id:
            return
        day = self.today()
        inc = {"input_tokens": int(usage.get("input_tokens") or 0), "output_tokens": int(usage.get("output_tokens") or 0),
               "total_tokens": int(usage.get("total_tokens") or 0), "requests": 1}
        if app_id:
            inc[f"by_app.{app_id}"] = inc["total_tokens"]
        await self.db.usage.update_one({"_id": f"{user_id}:{day}"},
                                       {"$inc": inc, "$set": {"user_id": user_id, "day": day, "updated_at": time.time()}},
                                       upsert=True)

    async def day(self, user_id: str, day: str = "") -> dict:
        doc = await self.db.usage.find_one({"_id": f"{user_id}:{day or self.today()}"}) or {}
        return {"day": day or self.today(), "input_tokens": doc.get("input_tokens", 0),
                "output_tokens": doc.get("output_tokens", 0), "total_tokens": doc.get("total_tokens", 0),
                "requests": doc.get("requests", 0), "by_app": doc.get("by_app", {})}

    async def summary(self, user_id: str, days: int = 30) -> dict:
        docs = await self.db.usage.find({"user_id": user_id}).sort("day", -1).to_list(days)
        today = await self.day(user_id)
        return {"today": today, "daily_budget": self.daily_budget,
                "remaining": max(0, self.daily_budget - today["total_tokens"]) if self.daily_budget else None,
                "days": [{k: d.get(k, 0) for k in ("day", "input_tokens", "output_tokens", "total_tokens", "requests")}
                         for d in docs]}

    async def check_budget(self, user_id: str) -> None:
        """Raise a typed quota error once the user has used today's token budget."""
        if self.daily_budget > 0 and user_id:
            used = (await self.day(user_id))["total_tokens"]
            if used >= self.daily_budget:
                raise LlmError("quota", f"Daily AI token budget reached ({used}/{self.daily_budget}). It resets at 00:00 UTC.")
