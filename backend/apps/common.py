"""Tool groups shared by several apps: memory, project creation, and agent-to-agent delegation."""
from __future__ import annotations

import asyncio
from typing import List

from runtime.sandbox import TEMPLATES
from runtime.timeline import ASPECTS, new_timeline
from runtime.tools import ToolContext, ToolDefinition

MAX_DELEGATION_DEPTH = 2
MAX_RESULT_CHARS = 8000
DELEGATION_TIMEOUT = 600.0  # seconds per delegated sub-session (session.meta["delegation_timeout"] overrides)


def usage_tokens(ev: dict) -> int:
    """Total tokens from a runner ``usage`` event (providers name the fields differently)."""
    if ev.get("total_tokens"):
        return int(ev["total_tokens"])
    pairs = (("input_tokens", "output_tokens"), ("prompt_tokens", "completion_tokens"))
    return max((int(ev.get(a) or 0) + int(ev.get(b) or 0) for a, b in pairs), default=0)


def schema(props: dict, required: list | None = None) -> dict:
    return {"type": "object", "properties": props, "required": required or []}


# ── memory ───────────────────────────────────────────────────────────────────

def memory_tools(tc: ToolContext) -> List[ToolDefinition]:
    data, uid = tc.services.data, tc.user_id
    cats = list(data.MEMORY_CATEGORIES)

    async def remember(text: str, tags: list | None = None, category: str = "general", importance: int = 3,
                       pinned: bool = False):
        from runtime.memory import has_secret
        if has_secret(text):
            return {"saved": False, "error": "refusing to store what looks like a secret (key, password, token or ID number)"}
        m = await data.add_memory(uid, text, tags or [], category=category, importance=importance, pinned=pinned,
                                  source="explicit", session_id=tc.session.id if tc.session else "")
        return {"saved": True, "id": m["id"], "category": m["category"]}

    async def recall(query: str = "", limit: int = 8, category: str = ""):
        found = await data.search_memories(uid, query, min(max(int(limit), 1), 25), category or None)
        return [{"id": m["id"], "text": m["text"], "category": m["category"], "tags": m["tags"]} for m in found]

    async def forget(memory_id: str):
        return {"forgotten": await data.delete_memory(uid, memory_id)}

    async def update_profile(name: str = "", timezone: str = "", role: str = "", stack: str = "", style: str = "",
                             goals_add: list | None = None):
        from runtime.memory import has_secret
        patch = {k: v for k, v in dict(name=name, timezone=timezone, role=role, stack=stack, style=style).items()
                 if v and not has_secret(v)}
        if patch.get("timezone"):
            try:
                from zoneinfo import ZoneInfo
                ZoneInfo(patch["timezone"])
            except Exception:
                return {"error": "timezone must be an IANA name such as Asia/Kolkata"}
        prof = await data.update_profile(uid, patch, goals_add=[g for g in (goals_add or []) if not has_secret(str(g))])
        return {k: prof[k] for k in ("name", "timezone", "role", "stack", "style", "goals")}

    async def list_my_projects():
        ide, vids, docs = (await data.list_ide_projects(uid), await data.list_video_projects(uid), await data.list_docs(uid))
        return {"ide_projects": [{"id": p["id"], "name": p["name"], "template": p["template"]} for p in ide[:10]],
                "video_projects": [{"id": v["id"], "name": v["name"]} for v in vids[:10]],
                "documents": [{"id": d["id"], "title": d["title"]} for d in docs[:10]]}

    async def search_past_conversations(query: str = "", limit: int = 5):
        found = await data.search_summaries(uid, query, min(max(int(limit), 1), 10))
        return [{"app": s.get("app_id", ""), "summary": s["summary"], "when": s.get("updated_at")} for s in found
                if s["id"] != (tc.session.id if tc.session else "")]

    S, I = {"type": "string"}, {"type": "integer"}
    return [
        ToolDefinition("remember", "Save a durable fact or preference about the user to long-term memory. Use short third-person "
                       "statements. Never store secrets.",
                       schema({"text": S, "category": {"type": "string", "enum": cats},
                               "importance": {"type": "integer", "description": "1 (minor) to 5 (core)"},
                               "pinned": {"type": "boolean"}, "tags": {"type": "array", "items": S}}, ["text"]), remember),
        ToolDefinition("recall", "Search the user's long-term memory (empty query = most recent).",
                       schema({"query": S, "limit": I, "category": {"type": "string", "enum": cats}}), recall, True),
        ToolDefinition("forget", "Delete a memory by id (use when a fact is wrong or the user asks you to forget it).",
                       schema({"memory_id": S}, ["memory_id"]), forget),
        ToolDefinition("update_profile", "Update the user's profile (name, IANA timezone, role, tech stack, preferred answer "
                       "style, goals_add) when they tell you these.",
                       schema({"name": S, "timezone": S, "role": S, "stack": S, "style": S,
                               "goals_add": {"type": "array", "items": S}}), update_profile),
        ToolDefinition("list_my_projects", "List the user's IDE projects, video projects and documents (what they are working on).",
                       schema({}), list_my_projects, True),
        ToolDefinition("search_past_conversations", "Search summaries of the user's earlier conversations.",
                       schema({"query": S, "limit": I}), search_past_conversations, True),
    ]


# ── projects ─────────────────────────────────────────────────────────────────

def project_tools(tc: ToolContext) -> List[ToolDefinition]:
    data, uid = tc.services.data, tc.user_id

    async def create_ide_project(name: str, template: str = "blank"):
        if template not in TEMPLATES:
            return {"error": f"template must be one of {', '.join(TEMPLATES)}"}
        p = await data.create_ide_project(uid, name, template)
        for path, content in TEMPLATES[template].items():
            await data.upsert_snapshot(p["id"], path, content)
        return {"project_id": p["id"], "name": p["name"], "template": template}

    async def create_video_project(name: str, aspect: str = "16:9"):
        if aspect not in ASPECTS:
            return {"error": f"aspect must be one of {', '.join(ASPECTS)}"}
        p = await data.create_video_project(uid, name, new_timeline(aspect).to_dict())
        return {"project_id": p["id"], "name": p["name"], "aspect": aspect}

    return [
        ToolDefinition("create_ide_project", "Create a new IDE project from a template; returns project_id.",
                       schema({"name": {"type": "string"}, "template": {"type": "string", "enum": list(TEMPLATES)}},
                              ["name"]), create_ide_project),
        ToolDefinition("create_video_project", "Create a new video project; returns project_id.",
                       schema({"name": {"type": "string"}, "aspect": {"type": "string", "enum": list(ASPECTS)}},
                              ["name"]), create_video_project),
    ]


# ── delegation ───────────────────────────────────────────────────────────────

async def delegate(tc: ToolContext, app_id: str, task: str, project_id: str = "") -> dict:
    """Run ``task`` in another app as a sub-session owned by the same user and return its final answer."""
    svc, session = tc.services, tc.session
    depth = int(session.meta.get("depth", 0))
    chain = list(session.meta.get("chain", [session.app_id]))
    if depth >= MAX_DELEGATION_DEPTH:
        return {"error": f"delegation depth limit ({MAX_DELEGATION_DEPTH}) reached"}
    if app_id in chain:
        return {"error": f"'{app_id}' is already in the call chain ({' -> '.join(chain)})"}
    target = svc.app_registry.get(app_id)
    if target is None:
        return {"error": f"unknown app '{app_id}'"}

    meta = {"depth": depth + 1, "chain": chain + [app_id], "parent_session_id": session.id}
    if target.project_kind:
        if not project_id:
            return {"error": f"'{app_id}' needs a project_id (create one with "
                             f"create_{'ide' if target.project_kind == 'ide' else 'video'}_project first)"}
        from api.sessions import project_exists  # deferred: api imports apps
        if not await project_exists(svc, target.project_kind, tc.user_id, project_id):
            return {"error": "project not found"}
        meta["project_id"] = project_id

    if session.cancel_event.is_set():
        return {"error": "cancelled"}
    budget = session.meta.get("budget")  # one dict shared by the whole delegation tree (crew plans set it)
    if budget is not None:
        meta["budget"] = budget
        if budget["used"] >= budget["limit"]:
            return {"error": f"shared token budget exhausted ({budget['used']}/{budget['limit']} tokens)"}
    timeout = float(session.meta.get("delegation_timeout", DELEGATION_TIMEOUT))
    if "delegation_timeout" in session.meta:
        meta["delegation_timeout"] = session.meta["delegation_timeout"]

    sub = await svc.session_store.create(app_id, user_id=tc.user_id, meta=meta)
    text: List[str] = []
    counts = {"ui": 0, "tokens": 0}

    async def run_sub() -> None:
        async with sub.lock:
            llm, model = await svc.route(tc.user_id, target.app_id)
            async for ev in svc.make_runner(llm, model).run(sub, task, target):
                kind = ev.get("type")
                if kind == "text_delta":
                    text.append(ev.get("text", ""))
                elif kind == "usage":
                    used = usage_tokens(ev)
                    counts["tokens"] += used
                    if budget is not None:
                        budget["used"] += used
                        if budget["used"] >= budget["limit"]:
                            sub.cancel_event.set()  # budget gone: stop this sub-agent at its next checkpoint
                elif kind in ("timeline_patch", "file_changed", "preview_ready", "chart", "render_started"):
                    counts["ui"] += 1

    async def inherit_cancel() -> None:
        """A cancelled parent cancels its sub-sessions (the runner clears the flag at turn start, so keep re-setting it)."""
        await session.cancel_event.wait()
        while True:
            sub.cancel_event.set()
            await asyncio.sleep(0.05)

    watcher = asyncio.ensure_future(inherit_cancel())
    error = ""
    try:
        await asyncio.wait_for(run_sub(), timeout)
    except asyncio.TimeoutError:
        error = f"timed out after {timeout:g}s"
        sub.cancel_event.set()
    finally:
        watcher.cancel()
        await asyncio.gather(watcher, return_exceptions=True)
        await svc.session_store.save(sub)
    if budget is not None and not counts["tokens"]:
        budget["used"] += (len(task) + sum(len(t) for t in text)) // 4  # no usage reported: estimate (~4 chars/token)
    tc.emit({"type": "sub_agent_done", "app_id": app_id, "sub_session_id": sub.id, "ui_events": counts["ui"]})
    out = {"app_id": app_id, "session_id": sub.id, "project_id": project_id or None,
           "result": "".join(text).strip()[:MAX_RESULT_CHARS]}
    if error:
        out["error"] = error
    elif session.cancel_event.is_set():
        out["error"] = "cancelled"
    return out


def delegation_tools(tc: ToolContext) -> List[ToolDefinition]:
    async def delegate_to_app(app_id: str, task: str, project_id: str = ""):
        return await delegate(tc, app_id, task, project_id)

    async def delegate_parallel(tasks: list):
        """Run several independent delegations concurrently."""
        if not tasks or len(tasks) > 4:
            return {"error": "provide 1-4 tasks"}
        coros = [delegate(tc, t.get("app_id", ""), t.get("task", ""), t.get("project_id", "")) for t in tasks]
        backstop = float(tc.session.meta.get("delegation_timeout", DELEGATION_TIMEOUT)) + 30
        try:
            outs = await asyncio.wait_for(asyncio.gather(*coros, return_exceptions=True), backstop)
        except asyncio.TimeoutError:
            return {"error": f"parallel delegation timed out after {backstop:g}s"}
        return [{"error": f"{type(o).__name__}: {o}"} if isinstance(o, Exception) else o for o in outs]

    item = schema({"app_id": {"type": "string"}, "task": {"type": "string"}, "project_id": {"type": "string"}},
                  ["app_id", "task"])
    return [
        ToolDefinition("delegate_to_app", "Hand a task to another app's agent and get its final answer. "
                       "IDE/video apps require project_id.", item, delegate_to_app, True, timeout=900),
        ToolDefinition("delegate_parallel", "Delegate up to 4 independent tasks to different apps at once.",
                       schema({"tasks": {"type": "array", "items": item}}, ["tasks"]), delegate_parallel, True, timeout=900),
    ]
