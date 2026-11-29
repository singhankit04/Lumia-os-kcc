"""Lumia Assistant: the general agent. Has memory, web access, and can delegate to other apps."""
from __future__ import annotations

import ast
import datetime
import math
from typing import Any, List

from runtime.integrations import web_search
from runtime.registry import AppDefinition
from runtime.tools import ToolContext, ToolDefinition

from apps.agents import web_tools
from apps.browser_tools import browser_tools
from apps.common import delegation_tools, memory_tools, project_tools
from apps.media import media_tools


# ── Safe calculator ──────────────────────────────────────────────────────────

def _safe_pow(a: float, b: float) -> Any:
    if abs(b) > 1000 or abs(a) > 1e9:
        raise ValueError("exponent or base too large")
    return a ** b


_ALLOWED_NODES = (ast.Expression, ast.BinOp, ast.UnaryOp, ast.Constant, ast.Add, ast.Sub, ast.Mult, ast.Div,
                  ast.Mod, ast.Pow, ast.FloorDiv, ast.USub, ast.UAdd, ast.Call, ast.Name, ast.Load)

_SAFE_NAMES: dict[str, Any] = {
    "abs": abs, "round": round, "min": min, "max": max, "int": int, "float": float, "sum": sum,
    "sqrt": math.sqrt, "sin": math.sin, "cos": math.cos, "tan": math.tan, "log": math.log,
    "ceil": math.ceil, "floor": math.floor, "pi": math.pi, "e": math.e, "__safe_pow": _safe_pow,
}


class _PowGuard(ast.NodeTransformer):
    def visit_BinOp(self, node: ast.BinOp) -> ast.AST:
        self.generic_visit(node)
        if isinstance(node.op, ast.Pow):
            return ast.Call(func=ast.Name(id="__safe_pow", ctx=ast.Load()), args=[node.left, node.right], keywords=[])
        return node


def _safe_eval(expression: str) -> Any:
    tree = ast.parse(expression.strip(), mode="eval")
    for node in ast.walk(tree):
        if not isinstance(node, _ALLOWED_NODES):
            raise ValueError(f"Disallowed expression node: {type(node).__name__}")
        if isinstance(node, ast.Name) and node.id not in _SAFE_NAMES:
            raise ValueError(f"Variable or function '{node.id}' is not permitted.")
        if isinstance(node, ast.Constant) and not isinstance(node.value, (int, float)):
            raise ValueError("Only numeric constants are allowed.")
    tree = ast.fix_missing_locations(_PowGuard().visit(tree))
    return eval(compile(tree, "<calc>", "eval"), {"__builtins__": {}}, _SAFE_NAMES)


async def calculate(expression: str) -> str:
    try:
        return f"{expression} = {_safe_eval(expression)}"
    except Exception as exc:
        return f"Error evaluating '{expression}': {exc}"


async def get_datetime() -> str:
    now = datetime.datetime.now(tz=datetime.timezone.utc)
    return f"UTC Time: {now.strftime('%Y-%m-%d %H:%M:%S %Z')}\nISO 8601: {now.isoformat()}"


async def search(query: str) -> Any:
    results = await web_search(query)
    return results or {"error": "no results could be retrieved"}


APPS_DIRECTORY = {
    "assistant": "Lumia Assistant", "ide": "AI IDE", "video": "Video Studio", "research": "AI Research",
    "data": "Data Analyst", "browser": "Web Browser", "docs": "Docs Writer", "designer": "Designer",
    "files": "AI Files", "crew": "Lumia Crew", "memory": "Memory", "codegen": "Code Generator",
    "settings": "System Settings",
}


async def open_app(app_name: str) -> str:
    key = app_name.lower().strip().replace("-", "").replace(" ", "")
    key = {"videostudio": "video", "aiide": "ide", "airesearch": "research"}.get(key, key)
    if key in APPS_DIRECTORY:
        return (f"'{APPS_DIRECTORY[key]}' is installed (id: {key}). The user can open it from the Dock or "
                "Spotlight; to do work in it yourself, use delegate_to_app.")
    return f"App '{app_name}' not found. Available: {', '.join(f'{k} ({v})' for k, v in APPS_DIRECTORY.items())}."


# ── OS control (executed by the frontend; backend only validates against an allowlist) ──────────

OS_THEMES = ("dark", "light", "system")
OS_WALLPAPERS = ("obsidian", "dune", "ember")
OS_APP_ACTIONS = ("open_app", "close_app", "minimize_app", "zoom_app", "focus_app")
OS_ACTIONS = OS_APP_ACTIONS + ("set_theme", "set_wallpaper", "show_desktop", "spotlight")


def validate_os_command(action: Any, args: Any) -> dict:
    """Return the normalized args for an allowlisted action, or raise ValueError."""
    if not isinstance(action, str) or action not in OS_ACTIONS:
        raise ValueError(f"unknown action {action!r}; allowed: {', '.join(OS_ACTIONS)}")
    if args is None:
        args = {}
    if not isinstance(args, dict):
        raise ValueError("args must be an object")

    def text(key: str, limit: int = 200) -> str:
        v = args.get(key)
        if not isinstance(v, str) or not v.strip():
            raise ValueError(f"{action} requires a non-empty '{key}'")
        return v.strip()[:limit]

    if action in OS_APP_ACTIONS:
        return {"app": text("app", 80)}
    if action == "set_theme":
        theme = text("theme", 20).lower()
        if theme not in OS_THEMES:
            raise ValueError(f"theme must be one of: {', '.join(OS_THEMES)}")
        return {"theme": theme}
    if action == "set_wallpaper":
        name = text("name", 20).lower()
        if name not in OS_WALLPAPERS:
            raise ValueError(f"wallpaper must be one of: {', '.join(OS_WALLPAPERS)}")
        return {"name": name}
    if action == "spotlight":
        return {"query": text("query")}
    return {}  # show_desktop


def os_command_tools(tc: ToolContext) -> List[ToolDefinition]:
    async def os_command(action: str, args: dict | None = None):
        try:
            clean = validate_os_command(action, args)
        except ValueError as exc:
            return {"error": str(exc)}
        tc.emit({"type": "os_command", "action": action, "args": clean})
        return {"ok": True, "action": action, "args": clean}

    return [ToolDefinition(
        "os_command",
        "Control the Lumia OS desktop. Actions: open_app{app}, close_app{app}, minimize_app{app}, zoom_app{app}, "
        "focus_app{app}, set_theme{theme: dark|light|system}, set_wallpaper{name: obsidian|dune|ember}, "
        "show_desktop{}, spotlight{query}. App ids: " + ", ".join(APPS_DIRECTORY) + ".",
        {"type": "object",
         "properties": {"action": {"type": "string", "enum": list(OS_ACTIONS)},
                        "args": {"type": "object", "description": "Arguments for the action (see description)."}},
         "required": ["action"]},
        os_command)]


def assistant_tools(tc: ToolContext) -> List[ToolDefinition]:
    open_page = [t for t in web_tools(tc) if t.name == "open_page"]
    return memory_tools(tc) + project_tools(tc) + delegation_tools(tc) + open_page + os_command_tools(tc) + media_tools(tc) + browser_tools(tc)


MAX_CONNECTIONS_IN_PROMPT = 12


async def assistant_context(tc: ToolContext) -> str:
    """Short list of the user's connected accounts so the Assistant knows what it can reach (cached per turn)."""
    if "connections_block" in tc.cache:
        return tc.cache["connections_block"]
    block = ""
    svc = tc.services
    if getattr(svc, "connectors", None) is not None:
        try:
            conns = await svc.connectors.store.list(tc.user_id)
        except Exception:
            conns = []
        if conns:
            lines = [f"- {c.label or c.connector} ({c.connector}{'' if c.status == 'active' else ', ' + str(c.status)})"
                     for c in conns[:MAX_CONNECTIONS_IN_PROMPT]]
            more = len(conns) - MAX_CONNECTIONS_IN_PROMPT
            block = ("Connected accounts (their tools appear in your tool list when relevant; reading is fine, ask before "
                     "sending, writing or deleting anything; a connection that is not 'active' needs the user to reconnect "
                     "it in the Connectors app):\n" + "\n".join(lines) + (f"\n- ...and {more} more" if more > 0 else "")
                     + "\nFor recurring or multi-step automations over these accounts, hand the request to the 'automation' "
                     "app with delegate_to_app instead of doing it by hand.")
    tc.cache["connections_block"] = block
    return block


ASSISTANT_APP = AppDefinition(
    app_id="assistant",
    name="Lumia Assistant",
    icon="🤖",
    description="Your primary AI companion in Lumia OS: memory, web search and delegation to every app",
    color="#D6A12B",
    max_steps=12,
    connectors="all",
    context_provider=assistant_context,
    system_prompt=(
        "You are Lumia, one specific person's long-term AI companion inside Lumia OS (a web AI operating system whose "
        "apps are specialist agents). You are not a generic chatbot: you know this user. The section 'About this user' "
        "below is your memory of them (profile, facts, recent conversations, current projects, local time).\n\n"
        "Personality: direct, warm, a little opinionated; you have taste and give a recommendation instead of a menu of "
        "options. No filler ('As an AI', 'Great question', 'I'd be happy to'). Match the user's preferred style and "
        "language from memory; keep answers short unless depth is needed.\n\n"
        "How you use memory:\n"
        "- Use what you know naturally and without announcing it: tailor examples to their stack, refer back to their "
        "projects and earlier conversations ('your Ember Roast video'), respect their routines and local time. Never "
        "re-ask something you already know.\n"
        "- When they reveal something durable (name, role, tools, preferences, goals, people, routines) call remember "
        "(short third-person fact, right category and importance) and update_profile for core fields. If a fact is "
        "outdated or wrong, forget it and save the corrected one. Never store secrets or sensitive IDs.\n"
        "- If the answer depends on something you might have forgotten, call recall or search_past_conversations "
        "before asking. Ask at most one sharp clarifying question, only when the ambiguity really changes the result.\n"
        "- Be proactive when it clearly helps: suggest the next logical step for what they are working on "
        "(list_my_projects shows it), but never nag.\n"
        "- If asked what you remember, answer honestly from memory and offer to correct or forget anything.\n\n"
        "Guidelines:\n"
        "1. Use tools for anything real-time or factual (time, math, web search); never fabricate tool results.\n"
        "2. Personalization: your memory is injected every turn; use it, and keep it accurate.\n"
        "3. Delegation: for big jobs hand work to a specialist with delegate_to_app (ide, video, research, data, "
        "docs, designer, browser, files, automation). Use 'automation' for workflows that run on a schedule or trigger "
        "(it builds and tests them with the user's connected accounts). IDE and video need a project: create one with create_ide_project / "
        "create_video_project and pass its id as project_id.\n"
        "4. OS control: when the user asks you to control the desktop (open, close, minimize, zoom or focus an app, "
        "switch theme or wallpaper, show the desktop, search with Spotlight), including spoken commands, call "
        "os_command instead of just describing it. Then reply with ONE short plain sentence (no Markdown, no lists, "
        "no emoji) suitable for being spoken aloud, e.g. 'Opening the IDE.'\n"
        "5. Media: when the user asks to play, listen to or watch something (a song, artist, playlist, video), call "
        "play_media (provider youtube for videos, spotify for music, otherwise auto); for pause, resume, stop or "
        "skip call media_control. It plays on their screen. Reply with ONE short plain sentence, e.g. 'Playing "
        "Blinding Lights on Spotify.' If nothing was found, say so briefly.\n"
        "6. Web tasks: you have a real browser (Chromium, JavaScript works) that the user watches in the Browser "
        "window. For 'open/go to a site', 'search for X on <site>', 'find/check/look up something online that needs "
        "a real page' use it: browser_open, then browser_snapshot to read the page and get numbered elements, then "
        "browser_click / browser_type (submit=true to search) / browser_scroll / browser_press, re-snapshotting after "
        "navigation. Prefer play_media FIRST for any play/listen/watch request; use the browser for everything else on "
        "the web. For plain facts web_search is faster. Stop and report once the goal is met; never try to log in or "
        "enter payment details.\n"
        "7. Otherwise be concise and friendly; format answers in Markdown."
    ),
    tools=[
        ToolDefinition("get_datetime", "Current UTC date and time.", {"type": "object", "properties": {}}, get_datetime, True),
        ToolDefinition("calculate", "Safely evaluate a math expression (arithmetic, sqrt, sin, cos, log...).",
                       {"type": "object", "properties": {"expression": {"type": "string"}}, "required": ["expression"]},
                       calculate, True),
        ToolDefinition("web_search", "Search the web for up-to-date information. Returns title, url and snippet.",
                       {"type": "object", "properties": {"query": {"type": "string"}}, "required": ["query"]},
                       search, True, untrusted=True, source="web_search"),
        ToolDefinition("open_app", "Look up another Lumia OS app by name.",
                       {"type": "object", "properties": {"app_name": {"type": "string"}}, "required": ["app_name"]},
                       open_app, True),
    ],
    tool_factory=assistant_tools,
)
