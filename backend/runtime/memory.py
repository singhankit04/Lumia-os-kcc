"""Personal long-term memory: retrieval/injection, automatic learning, profile consolidation, conversation summaries.

Learning happens in the background after a turn (one cheap LLM call through ``ctx.route(user, "memory")``); the
user's facts, profile and conversation summaries are all stored per user and are visible/editable/deletable via the API.
"""
from __future__ import annotations

import asyncio
import difflib
import json
import logging
import math
import re
import time
from datetime import datetime, timezone
from typing import Any, Dict, List, Optional, Tuple

from .data import Data

logger = logging.getLogger(__name__)

CATEGORIES = Data.MEMORY_CATEGORIES
MAX_MEMORIES = 400
MAX_OPS_PER_TURN = 8
MAX_FACT_CHARS = 300
CONTEXT_FACTS = 12
CONSOLIDATE_EVERY = 8        # new auto-learned facts before the profile summary is regenerated
DUPLICATE_THRESHOLD = 0.82
MIN_LEARN_CHARS = 15

SECRET_RX = re.compile(
    r"(api[_ -]?key|secret|passw(or)?d|passwd|bearer\s+\S+|\btoken\b\s*[:=]|\bsk-[A-Za-z0-9_-]{10,}|\bgsk_[A-Za-z0-9]{10,}|"
    r"\be2b_[A-Za-z0-9]{10,}|AKIA[0-9A-Z]{16}|-----BEGIN [A-Z ]+-----|mongodb(\+srv)?://\S+:\S+@|\beyJ[A-Za-z0-9_-]{20,}|"
    r"\b\d{3}-\d{2}-\d{4}\b|\b(?:\d[ -]*?){13,16}\b)", re.I)

# Which categories each app cares about most (multiplier on top of the base score).
APP_CATEGORY_BOOST: Dict[str, Dict[str, float]] = {
    "ide": {"preference": 2.0, "project": 1.6, "identity": 1.0, "goal": 0.8},
    "codegen": {"preference": 2.0, "project": 1.6, "identity": 1.0},
    "video": {"preference": 1.6, "project": 1.4, "identity": 1.0, "goal": 0.8},
    "assistant": {"identity": 1.4, "relationship": 1.3, "routine": 1.2, "goal": 1.3, "project": 1.2, "preference": 1.2},
}

EXTRACT_SYSTEM = """You maintain the long-term memory of a personal AI assistant. You are given: the user's existing memories (with ids), the previous conversation summary, and the latest exchange. Output ONLY one JSON object, nothing else:
{"ops":[{"op":"add","text":"...","category":"identity|preference|project|goal|relationship|routine|context|general","importance":1-5,"expires_days":null},
        {"op":"update","id":"<existing id>","text":"...","importance":1-5},
        {"op":"delete","id":"<existing id>"}],
 "profile":{"name":"","timezone":"","role":"","stack":"","style":"","goals_add":[]},
 "summary":"1-3 sentence summary of the whole conversation so far"}
Rules:
- Only durable, user-specific information the USER stated or clearly implied (identity, preferences, tools/stack, projects, goals, relationships, routines). Never record what the assistant said, general knowledge, or small talk.
- Write each fact as a short third-person statement ("Prefers TypeScript and Tailwind", "Is building a coffee-brand video").
- Use context + expires_days (e.g. 7) for short-lived facts ("Travelling to Mumbai this week").
- If a fact refines or contradicts an existing memory, use update/delete with its id instead of adding a duplicate.
- NEVER store secrets: passwords, API keys, tokens, card or ID numbers, private addresses.
- profile: only fill fields the user actually revealed (timezone as an IANA name like Asia/Kolkata); leave others empty.
- If there is nothing worth remembering use {"ops":[],"profile":{},"summary":"..."}.
"""

CONSOLIDATE_SYSTEM = ("You write a compact profile of a user for an AI assistant from known facts. Output plain text only: "
                      "one paragraph under 80 words, third person, concrete, no fluff, no bullet points.")


# ── pure helpers (unit-tested) ───────────────────────────────────────────────

def has_secret(text: str) -> bool:
    return bool(SECRET_RX.search(text or ""))


STOP = {"and", "with", "the", "for", "that", "this", "from", "into", "has", "have", "are", "was", "his", "her", "their",
        "user", "users", "prefers", "prefer", "likes", "like", "loves", "love", "enjoys", "enjoy", "uses", "use", "using",
        "wants", "want", "needs", "need", "always", "usually", "often", "also", "very", "really", "just"}


def tokens(text: str) -> set:
    """Content words only (filler verbs like 'prefers/likes' are dropped so paraphrases compare as equal)."""
    return {w for w in re.findall(r"[a-z0-9+#.]+", (text or "").lower()) if len(w) > 2 and w not in STOP}


def similarity(a: str, b: str) -> float:
    """0..1 near-duplicate score: the higher of sequence ratio and token overlap (containment)."""
    na, nb = " ".join(sorted(tokens(a))), " ".join(sorted(tokens(b)))
    if not na or not nb:
        return 0.0
    ta, tb = set(na.split()), set(nb.split())
    containment = len(ta & tb) / max(1, min(len(ta), len(tb)))
    return max(difflib.SequenceMatcher(None, na, nb).ratio(), containment if min(len(ta), len(tb)) >= 3 else 0.0)


def parse_json_object(text: str) -> Optional[dict]:
    """Extract the first JSON object from model output (tolerates ``` fences and chatter)."""
    if not text:
        return None
    text = re.sub(r"```(?:json)?", "", text)
    start = text.find("{")
    while start != -1:
        depth, in_str, esc = 0, False, False
        for i in range(start, len(text)):
            c = text[i]
            if in_str:
                esc = (c == "\\") and not esc
                if c == '"' and not esc:
                    in_str = False
                continue
            if c == '"':
                in_str = True
            elif c == "{":
                depth += 1
            elif c == "}":
                depth -= 1
                if depth == 0:
                    try:
                        obj = json.loads(text[start:i + 1])
                        return obj if isinstance(obj, dict) else None
                    except json.JSONDecodeError:
                        break
        start = text.find("{", start + 1)
    return None


def score_memory(m: dict, query_tokens: set, app_id: str, now: float) -> float:
    overlap = len(query_tokens & tokens(m["text"] + " " + " ".join(m.get("tags", []))))
    age_days = max(0.0, (now - (m.get("updated_at") or m.get("created_at") or now)) / 86400)
    base = overlap * 3.0 + m.get("importance", 3) * 0.6 + (2.5 if m.get("pinned") else 0) + math.exp(-age_days / 60)
    boosts = APP_CATEGORY_BOOST.get(app_id) or APP_CATEGORY_BOOST["assistant"]
    return base * boosts.get(m.get("category", "general"), 1.0)


def human_age(ts: float, now: float) -> str:
    d = max(0, now - ts)
    if d < 3600:
        return "just now" if d < 120 else f"{int(d // 60)} min ago"
    if d < 86400:
        return f"{int(d // 3600)}h ago"
    return f"{int(d // 86400)} day(s) ago"


def local_now(timezone_name: str) -> str:
    try:
        from zoneinfo import ZoneInfo
        tz = ZoneInfo(timezone_name) if timezone_name else timezone.utc
    except Exception:
        tz, timezone_name = timezone.utc, ""
    now = datetime.now(tz)
    return f"{now.strftime('%A %Y-%m-%d %H:%M')} ({timezone_name or 'UTC'})"


# ── service ──────────────────────────────────────────────────────────────────

class MemoryService:
    def __init__(self, ctx: Any) -> None:
        self.ctx = ctx
        self._locks: Dict[str, asyncio.Lock] = {}

    @property
    def data(self) -> Data:
        return self.ctx.data

    # -- retrieval -----------------------------------------------------------
    async def context_block(self, user_id: str, query: str, app_id: str = "assistant", session_id: str = "") -> str:
        """The personalised system-prompt section injected on every turn of every app."""
        data = self.data
        profile = await data.get_profile(user_id)
        memories = await data.list_memories(user_id)
        now = time.time()
        qt = tokens(query)
        ranked = sorted(memories, key=lambda m: score_memory(m, qt, app_id, now), reverse=True)
        chosen = ranked[:CONTEXT_FACTS]
        await data.touch_memories([m["id"] for m in chosen])

        lines = ["## About this user (your long-term memory: treat it as known, never re-ask, use it naturally)"]
        bits = [f"{label}: {profile[key]}" for label, key in (("Name", "name"), ("Role", "role"), ("Stack", "stack"),
                                                              ("Style", "style")) if profile.get(key)]
        if bits:
            lines.append("Profile — " + " · ".join(bits))
        if profile.get("style"):
            lines.append(f"ANSWER STYLE RULE: the user wants answers that are \"{profile['style']}\". Follow this strictly in every reply.")
        if profile.get("goals"):
            lines.append("Goals — " + "; ".join(profile["goals"][:5]))
        if profile.get("summary"):
            lines.append(profile["summary"])
        if chosen:
            lines.append("Known facts:")
            lines += [f"- [{m['category']}] {m['text']}" for m in chosen]
        else:
            lines.append("(Nothing is known about this user yet: learn about them as you go.)")

        past = await data.list_summaries(user_id, 3, exclude_session=session_id)
        if past:
            lines.append("Recent conversations:")
            lines += [f"- {human_age(s['updated_at'], now)} ({s.get('app_id', '')}): {s['summary']}" for s in past]

        work = await self._active_work(user_id, now)
        if work:
            lines.append("Active work: " + work)
        lines.append("Now: " + local_now(profile.get("timezone", "")))
        lines.append("Save new durable facts with the remember tool; correct wrong ones with forget. Never store secrets.")
        return "\n".join(lines)

    async def _active_work(self, user_id: str, now: float) -> str:
        parts = []
        try:
            ide = await self.data.list_ide_projects(user_id)
            if ide:
                parts.append("IDE projects: " + ", ".join(
                    f"\"{p['name']}\" ({p['template']}, {human_age(p['last_opened_at'], now)})" for p in ide[:3]))
            vids = await self.data.list_video_projects(user_id)
            if vids:
                parts.append("videos: " + ", ".join(f"\"{v['name']}\"" for v in vids[:3]))
            docs = await self.data.list_docs(user_id)
            if docs:
                parts.append("documents: " + ", ".join(f"\"{d['title']}\"" for d in docs[:3]))
        except Exception as exc:
            logger.warning("active-work lookup failed: %s", exc)
        return "; ".join(parts)

    # -- learning ------------------------------------------------------------
    def schedule(self, session: Any) -> None:
        """Fire-and-forget background learning for the turn that just finished."""
        if not getattr(self.ctx.settings, "memory_autolearn", True) or not session.user_id:
            return
        if int(session.meta.get("depth", 0)) > 0:      # delegated sub-sessions are not the user talking
            return
        task = asyncio.get_running_loop().create_task(self._safe_learn(session))
        self.ctx.tasks.add(task)
        task.add_done_callback(self.ctx.tasks.discard)

    async def _safe_learn(self, session: Any) -> None:
        try:
            await self.learn(session)
        except Exception:
            logger.exception("memory learning failed for session %s", getattr(session, "id", "?"))

    @staticmethod
    def _last_exchange(session: Any) -> Tuple[str, str]:
        """(latest real user message, assistant's final text) of the most recent turn."""
        user, assistant = "", ""
        for e in reversed(session.log):
            if not assistant and e.type == "assistant/message" and (e.data.get("content") or "").strip():
                assistant = e.data["content"].strip()
            if e.type == "user/message" and not e.data.get("synthetic"):
                user = e.data.get("content", "")
                break
        return user, assistant

    async def _complete(self, user_id: str, system: str, prompt: str) -> str:
        llm, model = await self.ctx.route(user_id, "memory")
        out: List[str] = []
        async for ch in llm.stream([{"role": "user", "content": prompt}], system, None, model):
            if ch.type == "text_delta" and ch.text:
                out.append(ch.text)
        return "".join(out)

    async def learn(self, session: Any) -> dict:
        """Extract memory operations + profile patch + rolling summary from the latest exchange and apply them."""
        user_msg, assistant_msg = self._last_exchange(session)
        if len(user_msg.strip()) < MIN_LEARN_CHARS or len(user_msg.split()) < 3:
            return {"skipped": "trivial"}
        uid = session.user_id
        lock = self._locks.setdefault(uid, asyncio.Lock())
        async with lock:
            existing = await self.data.list_memories(uid, limit=120)
            prev = await self.data.db.session_summaries.find_one({"_id": session.id})
            listing = "\n".join(f"{m['id']} [{m['category']}] {m['text']}" for m in existing) or "(none)"
            prompt = (f"EXISTING MEMORIES:\n{listing}\n\nPREVIOUS CONVERSATION SUMMARY: {prev['summary'] if prev else '(none)'}\n\n"
                      f"LATEST EXCHANGE:\nUser: {user_msg[:2500]}\nAssistant: {assistant_msg[:1500]}")
            raw = await self._complete(uid, EXTRACT_SYSTEM, prompt)
            plan = parse_json_object(raw)
            if plan is None:
                return {"skipped": "unparseable"}
            applied = await self.apply(uid, session.id, plan, existing)
            summary = plan.get("summary")
            if isinstance(summary, str) and summary.strip() and not has_secret(summary):
                await self.data.save_summary(uid, session.id, session.app_id, summary)
                applied["summary"] = True
            await self._maybe_consolidate(uid)
            return applied

    async def apply(self, user_id: str, session_id: str, plan: dict, existing: List[dict]) -> dict:
        """Validate and apply model-proposed ops. Everything is untrusted input: whitelist, cap, filter secrets."""
        by_id = {m["id"]: m for m in existing}
        stats = {"added": 0, "updated": 0, "deleted": 0, "rejected": 0}
        ops = plan.get("ops") if isinstance(plan.get("ops"), list) else []
        for op in ops[:MAX_OPS_PER_TURN]:
            if not isinstance(op, dict):
                stats["rejected"] += 1
                continue
            kind, text = op.get("op"), str(op.get("text") or "").strip()[:MAX_FACT_CHARS]
            importance = op.get("importance") if isinstance(op.get("importance"), int) else 3
            if kind in ("add", "update") and (not text or has_secret(text)):
                stats["rejected"] += 1
                continue
            if kind == "add":
                dup = max(((similarity(text, m["text"]), m) for m in by_id.values()), key=lambda t: t[0], default=(0, None))
                if dup[1] is not None and dup[0] >= DUPLICATE_THRESHOLD:       # near-duplicate -> refine the old one
                    m = dup[1]
                    updated = await self.data.update_memory(user_id, m["id"], text=text,
                                                            importance=max(importance, m["importance"]))
                    by_id[m["id"]] = updated
                    stats["updated"] += 1
                    continue
                days = op.get("expires_days")
                expires = time.time() + days * 86400 if isinstance(days, (int, float)) and 0 < days <= 365 else None
                m = await self.data.add_memory(user_id, text, category=str(op.get("category") or "general"),
                                               importance=importance, source="auto", session_id=session_id,
                                               expires_at=expires)
                by_id[m["id"]] = m
                stats["added"] += 1
                await self.data.bump_facts_since_summary(user_id)
            elif kind == "update" and op.get("id") in by_id:
                updated = await self.data.update_memory(user_id, op["id"], text=text, importance=importance)
                by_id[op["id"]] = updated
                stats["updated"] += 1
            elif kind == "delete" and op.get("id") in by_id and not by_id[op["id"]].get("pinned"):
                await self.data.delete_memory(user_id, op["id"])
                by_id.pop(op["id"])
                stats["deleted"] += 1
            else:
                stats["rejected"] += 1

        prof = plan.get("profile") if isinstance(plan.get("profile"), dict) else {}
        clean = {k: str(v).strip()[:200] for k, v in prof.items()
                 if k in ("name", "timezone", "role", "stack", "style") and isinstance(v, str) and v.strip()
                 and not has_secret(v)}
        if clean.get("timezone"):
            try:
                from zoneinfo import ZoneInfo
                ZoneInfo(clean["timezone"])
            except Exception:
                clean.pop("timezone")
        goals_add = [g for g in (prof.get("goals_add") or []) if isinstance(g, str) and g.strip() and not has_secret(g)]
        if clean or goals_add:
            await self.data.update_profile(user_id, clean, goals_add=goals_add)
            stats["profile"] = True
        await self._enforce_cap(user_id)
        return stats

    async def _enforce_cap(self, user_id: str) -> None:
        mems = await self.data.list_memories(user_id, limit=MAX_MEMORIES + 50, include_expired=True)
        if len(mems) <= MAX_MEMORIES:
            return
        now = time.time()
        removable = sorted((m for m in mems if not m["pinned"]),
                           key=lambda m: (m.get("expires_at") is None, m["importance"], m.get("last_used_at") or m["created_at"]))
        for m in removable[: len(mems) - MAX_MEMORIES]:
            await self.data.delete_memory(user_id, m["id"])

    async def _maybe_consolidate(self, user_id: str) -> bool:
        profile = await self.data.get_profile(user_id)
        facts = await self.data.list_memories(user_id, limit=60)
        due = profile["facts_since_summary"] >= CONSOLIDATE_EVERY or (not profile["summary"] and len(facts) >= 3
                                                                       and profile["facts_since_summary"] >= 1)
        if not due:
            return False
        return await self.consolidate(user_id)

    async def consolidate(self, user_id: str) -> bool:
        """Regenerate the compact profile summary from the stored facts."""
        profile = await self.data.get_profile(user_id)
        facts = await self.data.list_memories(user_id, limit=60)
        if not facts:
            return False
        known = {k: profile[k] for k in ("name", "role", "stack", "style", "timezone") if profile.get(k)}
        prompt = f"Profile fields: {json.dumps(known)}\nGoals: {profile['goals']}\nFacts:\n" + "\n".join(
            f"- {m['text']}" for m in facts[:40])
        text = (await self._complete(user_id, CONSOLIDATE_SYSTEM, prompt)).strip()
        if not text or text.startswith("⚠️") or has_secret(text) or len(text) > 800:
            return False
        await self.data.update_profile(user_id, {"summary": text})
        await self.data.bump_facts_since_summary(user_id, reset=True)
        return True
