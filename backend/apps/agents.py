"""Specialist agent apps: Research, Data Analyst, Web Browser, Docs Writer, Designer, Files, Crew,
Memory, Code Generator and System Settings."""
from __future__ import annotations

from typing import List

from runtime.integrations import fetch_page, web_search
from runtime.registry import AppDefinition
from runtime.tools import ToolContext, ToolDefinition

from apps.browser_tools import browser_tools
from apps.common import delegation_tools, memory_tools, project_tools, schema

S = {"type": "string"}
TEXT_TYPES = ("text/", "application/json", "application/xml", "application/x-yaml", "application/javascript")
MAX_READ_CHARS = 20000


# ── shared tool groups ───────────────────────────────────────────────────────

def web_tools(tc: ToolContext) -> List[ToolDefinition]:
    async def search(query: str, limit: int = 6):
        return await web_search(query, limit=min(max(int(limit), 1), 10)) or {"error": "no results"}

    async def open_page(url: str):
        return await fetch_page(url)

    return [
        ToolDefinition("web_search", "Search the web; returns title, url, snippet per result.",
                       schema({"query": S, "limit": {"type": "integer"}}, ["query"]), search, True),
        ToolDefinition("open_page", "Fetch a public web page and return its title, readable text and links. "
                       "No JavaScript is executed.", schema({"url": S}, ["url"]), open_page, True),
    ]


def doc_tools(tc: ToolContext) -> List[ToolDefinition]:
    data, uid = tc.services.data, tc.user_id

    async def create_doc(title: str, content: str = ""):
        d = await data.create_doc(uid, title, content)
        tc.emit({"type": "doc_changed", "doc_id": d["id"]})
        return {"doc_id": d["id"], "title": d["title"]}

    async def read_doc(doc_id: str):
        d = await data.get_doc(uid, doc_id)
        return {"doc_id": d["id"], "title": d["title"], "content": d["content"]} if d else {"error": "document not found"}

    async def list_docs():
        return [{"doc_id": d["id"], "title": d["title"], "updated_at": d["updated_at"]} for d in await data.list_docs(uid)]

    async def rewrite_doc(doc_id: str, content: str, title: str = ""):
        if await data.get_doc(uid, doc_id) is None:
            return {"error": "document not found"}
        await data.update_doc(uid, doc_id, content=content, title=title or None)
        tc.emit({"type": "doc_changed", "doc_id": doc_id})
        return {"ok": True}

    async def edit_doc(doc_id: str, old: str, new: str):
        d = await data.get_doc(uid, doc_id)
        if d is None:
            return {"error": "document not found"}
        if d["content"].count(old) != 1:
            return {"error": f"'old' matched {d['content'].count(old)} times; it must match exactly once"}
        await data.update_doc(uid, doc_id, content=d["content"].replace(old, new))
        tc.emit({"type": "doc_changed", "doc_id": doc_id})
        return {"ok": True}

    async def append_to_doc(doc_id: str, text: str):
        d = await data.get_doc(uid, doc_id)
        if d is None:
            return {"error": "document not found"}
        await data.update_doc(uid, doc_id, content=d["content"] + text)
        tc.emit({"type": "doc_changed", "doc_id": doc_id})
        return {"ok": True}

    return [
        ToolDefinition("create_doc", "Create a document (Markdown).", schema({"title": S, "content": S}, ["title"]), create_doc),
        ToolDefinition("list_docs", "List the user's documents.", schema({}), list_docs, True),
        ToolDefinition("read_doc", "Read a document.", schema({"doc_id": S}, ["doc_id"]), read_doc, True),
        ToolDefinition("rewrite_doc", "Replace a document's full content (and optionally title).",
                       schema({"doc_id": S, "content": S, "title": S}, ["doc_id", "content"]), rewrite_doc),
        ToolDefinition("edit_doc", "Replace one exact, unique passage in a document.",
                       schema({"doc_id": S, "old": S, "new": S}, ["doc_id", "old", "new"]), edit_doc),
        ToolDefinition("append_to_doc", "Append text to the end of a document.",
                       schema({"doc_id": S, "text": S}, ["doc_id", "text"]), append_to_doc),
    ]


def file_tools(tc: ToolContext) -> List[ToolDefinition]:
    data, uid = tc.services.data, tc.user_id

    async def list_files(kind: str = ""):
        return [{"id": a["id"], "filename": a["filename"], "kind": a["kind"], "size": a["size"],
                 "content_type": a["content_type"]} for a in await data.list_assets(uid, kind or None)]

    async def search_files(query: str):
        return [{"id": a["id"], "filename": a["filename"], "kind": a["kind"]} for a in await data.search_assets(uid, query)]

    async def read_file(asset_id: str, max_chars: int = MAX_READ_CHARS):
        found = await data.read_asset_bytes(uid, asset_id)
        if found is None:
            return {"error": "file not found"}
        doc, raw = found
        if not (doc["content_type"].startswith(TEXT_TYPES) or doc["filename"].lower().endswith(
                (".csv", ".md", ".txt", ".json", ".py", ".js", ".ts", ".html", ".yml", ".yaml", ".log"))):
            return {"error": f"cannot read {doc['content_type']} as text", "filename": doc["filename"]}
        text = raw.decode("utf-8", errors="replace")
        limit = min(max(int(max_chars), 500), MAX_READ_CHARS)
        return {"filename": doc["filename"], "content": text[:limit], "truncated": len(text) > limit,
                "total_chars": len(text)}

    return [
        ToolDefinition("list_files", "List the user's uploaded files (optionally by kind: file/image/audio/video).",
                       schema({"kind": S}), list_files, True),
        ToolDefinition("search_files", "Find files by (partial) filename.", schema({"query": S}, ["query"]),
                       search_files, True),
        ToolDefinition("read_file", "Read a text-based uploaded file by id.",
                       schema({"asset_id": S, "max_chars": {"type": "integer"}}, ["asset_id"]), read_file, True),
    ]


# ── Research ─────────────────────────────────────────────────────────────────

def research_tools(tc: ToolContext) -> List[ToolDefinition]:
    docs = {t.name: t for t in doc_tools(tc)}
    return web_tools(tc) + [docs["create_doc"], docs["read_doc"], docs["list_docs"], docs["append_to_doc"]]


RESEARCH_APP = AppDefinition(
    app_id="research", name="AI Research", icon="🔬", color="#2CB3B3", max_steps=20,
    description="Multi-step web research that produces cited reports",
    system_prompt=(
        "You are the Lumia Research Agent. For each question: plan 2-5 searches, run web_search, open the most "
        "relevant pages with open_page, and cross-check claims across sources. Write the report in Markdown with "
        "headings, concise findings and a 'Sources' list of URLs you actually opened. Never cite a page you did not "
        "read. Save the final report with create_doc and tell the user its title."),
    tool_factory=research_tools,
)


# ── Web Browser ──────────────────────────────────────────────────────────────

def browser_agent_tools(tc: ToolContext) -> List[ToolDefinition]:
    fetch = [t for t in web_tools(tc) if t.name == "open_page"]  # plain-HTML fallback when the browser is unavailable
    return browser_tools(tc) + fetch + [t for t in web_tools(tc) if t.name == "web_search"]


BROWSER_APP = AppDefinition(
    app_id="browser", name="Web Browser", icon="🌐", color="#3FA796", max_steps=25,
    description="Real Chromium browsing agent: opens sites, clicks, types and reads pages while you watch",
    system_prompt=(
        "You are the Lumia Browsing Agent. You drive a REAL Chromium browser (JavaScript, dynamic sites) that the "
        "user watches live in the Browser window. Workflow: browser_open the site -> browser_snapshot to see the "
        "title, text and a numbered list of interactive elements -> act with browser_click(element_number) / "
        "browser_type(element_number, text, submit=true to search) / browser_press / browser_scroll / browser_back -> "
        "snapshot again after the page changes (element numbers are only valid for the latest snapshot). Use "
        "browser_wait for slow pages and browser_screenshot when the user wants a picture. Use web_search to find the "
        "right URL quickly; use open_page (plain-HTML fetch, no JavaScript) only as a fallback if the browser tools "
        "return an error. Never log in, enter passwords or payment details, or submit forms that spend money; ask the "
        "user instead. Be efficient with steps, quote what you found and include the URLs you used."),
    tool_factory=browser_agent_tools,
)


# ── Docs Writer ──────────────────────────────────────────────────────────────

DOCS_APP = AppDefinition(
    app_id="docs", name="Docs Writer", icon="📝", color="#F59E0B", max_steps=12,
    description="Long-form writing and editing in the user's document library",
    system_prompt=(
        "You are the Lumia Docs Writer. Draft, restructure and edit documents in Markdown using the document tools. "
        "Read a document before editing it; prefer edit_doc for targeted changes and rewrite_doc for full rewrites. "
        "Match the requested tone and length, and summarize your changes briefly."),
    tool_factory=doc_tools,
)


# ── Files ────────────────────────────────────────────────────────────────────

FILES_APP = AppDefinition(
    app_id="files", name="AI Files", icon="📁", color="#54B66E", max_steps=10,
    description="Document intelligence over the user's uploaded files",
    system_prompt=(
        "You are the Lumia Files agent. Find files with list_files / search_files and read them with read_file to "
        "answer questions, summarize, extract data or compare documents. Quote the filename you drew from and say so "
        "if a file type cannot be read."),
    tool_factory=file_tools,
)


# ── Data Analyst ─────────────────────────────────────────────────────────────

def data_tools(tc: ToolContext) -> List[ToolDefinition]:
    svc, uid = tc.services, tc.user_id
    key = tc.session.id

    async def load_dataset(asset_id: str):
        found = await svc.data.read_asset_bytes(uid, asset_id)
        if found is None:
            return {"error": "file not found"}
        doc, raw = found
        path = await svc.code_runner.put_file(uid, key, doc["filename"], raw)
        head = raw[:1500].decode("utf-8", errors="replace") if doc["filename"].lower().endswith((".csv", ".tsv", ".txt", ".json")) else ""
        return {"path": path, "filename": doc["filename"], "size": doc["size"], "preview": head}

    async def run_python(code: str, timeout: int = 60):
        try:
            res = await svc.code_runner.run(uid, key, code, timeout=min(max(int(timeout), 1), 180))
        except ValueError as exc:
            return {"error": str(exc)}
        charts = []
        for n, png in enumerate(res.pop("images", [])[:6], 1):
            a = await svc.data.create_asset(uid, f"chart-{n}.png", png, "image/png", kind="image",
                                            meta={"generated": "chart", "session_id": key})
            charts.append({"asset_id": a["id"], "url": a["url"]})
            tc.emit({"type": "chart", "asset_id": a["id"], "url": a["url"]})
        res["charts"] = charts
        return res

    files = {t.name: t for t in file_tools(tc)}
    return [files["list_files"], ToolDefinition(
        "load_dataset", "Copy an uploaded file into the analysis sandbox; returns its path and a preview.",
        schema({"asset_id": S}, ["asset_id"]), load_dataset),
        ToolDefinition("run_python", "Run Python in the analysis sandbox (pandas, numpy, matplotlib available). "
                       "Plots are captured and shown to the user. State persists between calls in a session.",
                       schema({"code": S, "timeout": {"type": "integer"}}, ["code"]), run_python)]


DATA_APP = AppDefinition(
    app_id="data", name="Data Analyst", icon="📊", color="#14B8A6", max_steps=20,
    description="Ask questions about uploaded datasets; runs Python in an isolated sandbox",
    system_prompt=(
        "You are the Lumia Data Analyst. Locate the dataset with list_files, load it with load_dataset, then use "
        "run_python (pandas / matplotlib) to inspect, clean and analyze it. Look at df.head() and dtypes before "
        "analyzing. Produce charts with matplotlib for visual questions. Report findings with the key numbers and any "
        "caveats (missing data, outliers)."),
    tool_factory=data_tools,
)


# ── Designer ─────────────────────────────────────────────────────────────────

def designer_tools(tc: ToolContext) -> List[ToolDefinition]:
    svc, uid = tc.services, tc.user_id

    async def generate_image(prompt: str):
        try:
            png = await svc.media.image(prompt)
        except ValueError as exc:
            return {"error": str(exc)}
        a = await svc.data.create_asset(uid, "design.png", png, "image/png", kind="image",
                                        meta={"generated": "image", "prompt": prompt[:300]})
        tc.emit({"type": "image_generated", "asset_id": a["id"], "url": a["url"]})
        return {"asset_id": a["id"], "url": a["url"]}

    files = {t.name: t for t in file_tools(tc)}
    return [ToolDefinition("generate_image", "Generate an image from a text prompt and save it to the user's files.",
                           schema({"prompt": S}, ["prompt"]), generate_image), files["list_files"]]


DESIGNER_APP = AppDefinition(
    app_id="designer", name="Designer", icon="🎨", color="#F43F5E", max_steps=8,
    description="Generate images, logos and social graphics",
    system_prompt=(
        "You are the Lumia Designer. Turn requests into rich, specific image prompts (subject, style, composition, "
        "lighting, colors) and call generate_image. Offer 1-2 variations when the brief is open-ended. Generated "
        "images are saved to the user's files and can be used in Video Studio."),
    tool_factory=designer_tools,
)


# ── Crew (multi-agent) ───────────────────────────────────────────────────────

def crew_tools(tc: ToolContext) -> List[ToolDefinition]:
    async def create_plan(goal: str, steps: list):
        known = {a.app_id for a in tc.services.app_registry.list_apps()}
        bad = [s.get("app_id") for s in steps if s.get("app_id") not in known]
        if bad:
            return {"error": f"unknown app ids: {bad}"}
        plan = {"goal": goal, "steps": steps}
        tc.session.meta["plan"] = plan
        tc.emit({"type": "plan", "plan": plan})
        return {"ok": True, "steps": len(steps)}

    plan_step = schema({"app_id": S, "task": S, "project_id": S}, ["app_id", "task"])
    return ([ToolDefinition("create_plan", "Record a plan: ordered steps, each assigned to an app.",
                            schema({"goal": S, "steps": {"type": "array", "items": plan_step}}, ["goal", "steps"]),
                            create_plan)]
            + project_tools(tc) + delegation_tools(tc))


CREW_APP = AppDefinition(
    app_id="crew", name="Lumia Crew", icon="🤝", color="#8DB63F", max_steps=20,
    description="A planner that splits a goal across specialist agents",
    system_prompt=(
        "You are Lumia Crew, a planner coordinating specialist apps: ide (software), video (editing), research, "
        "data, docs, designer, browser, files. For a goal: write a short plan with create_plan, create any needed "
        "projects, run independent steps together with delegate_parallel and dependent ones with delegate_to_app, "
        "then merge the results into one final answer that links the outputs (project ids, documents)."),
    tool_factory=crew_tools,
)


# ── Memory ───────────────────────────────────────────────────────────────────

MEMORY_APP = AppDefinition(
    app_id="memory", name="Memory", icon="🧠", color="#D08A4A", max_steps=6,
    description="Browse and manage what Lumia remembers about you",
    system_prompt=(
        "You manage the user's long-term memory. Use recall to look things up, remember to store new facts and "
        "forget to delete a memory when asked. Store short, self-contained statements."),
    tool_factory=memory_tools,
)


# ── Code Generator / Settings ────────────────────────────────────────────────

def codegen_tools(tc: ToolContext) -> List[ToolDefinition]:
    return project_tools(tc)[:1] + delegation_tools(tc)[:1]


CODE_GENERATOR_APP = AppDefinition(
    app_id="codegen", name="Code Generator", icon="⚡", color="#D9647F", max_steps=10,
    description="Natural-language to code; hands full projects to the AI IDE",
    system_prompt=(
        "You are the Lumia Code Generator. For snippets, components and designs, answer directly with clean, "
        "typed, commented code in fenced blocks. When the user wants a runnable project, create one with "
        "create_ide_project and delegate the build to the 'ide' app with delegate_to_app (pass project_id)."),
    tool_factory=codegen_tools,
)

SETTINGS_APP = AppDefinition(
    app_id="settings", name="System Settings", icon="⚙️", color="#4B5563",
    description="Configure AI providers and system preferences",
    system_prompt="You are the Lumia OS System Settings helper. Explain how to configure AI providers and API keys.",
)
