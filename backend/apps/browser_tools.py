"""Agent tools that drive the user's live browser (real Chromium in an E2B sandbox).

Shared by the Assistant and the Browser agent. They act on the same session the user sees in the Browser
window (started on demand), each one emits a ``browser_action`` UI event, and ``browser_open`` also opens the
Browser app on the desktop. Every call has a hard per-action timeout (RPC_TIMEOUT).
"""
from __future__ import annotations

import base64
from typing import Any, List, Optional

from runtime.browser import BrowserError, is_blocked_url, normalize_url
from runtime.integrations import fetch_page
from runtime.sandbox import SandboxUnavailable
from runtime.tools import ToolContext, ToolDefinition

S = {"type": "string"}
MAX_WAIT = 10


def _schema(props: dict, required: Optional[list] = None) -> dict:
    return {"type": "object", "properties": props, "required": required or []}


def _int(v: Any) -> Optional[int]:
    try:
        return int(v)
    except (TypeError, ValueError):
        return None


def browser_tools(tc: ToolContext) -> List[ToolDefinition]:
    svc, uid = tc.services, tc.user_id

    async def act(action: str, op: str, args: Optional[dict] = None, **event: Any) -> dict:
        """Run one browser RPC for this user, emit the UI event, translate failures into {'error'}."""
        if getattr(svc, "browser", None) is None:
            return {"error": "the browser is not available", "unavailable": True}
        try:
            await svc.browser.ensure(uid)  # starts the shared Chromium (runtime/browserd.py) on demand
        except (BrowserError, SandboxUnavailable) as exc:
            return {"error": str(exc), "unavailable": True}
        try:
            res = await svc.browser.rpc(uid, op, args)
        except (BrowserError, SandboxUnavailable) as exc:
            return {"error": str(exc)}
        tc.emit({"type": "browser_action", "action": action, "url": res.get("url", event.get("url", "")),
                 **{k: v for k, v in event.items() if k != "url"}})
        return res

    async def fetch_fallback(url: str, why: str) -> dict:
        """Live browser unavailable: read the page over plain HTTP so the task can still make progress."""
        target = normalize_url(url or "")
        if not target or is_blocked_url(target):
            return {"error": f"{why}; and the address cannot be fetched", "unavailable": True}
        tc.cache["browser_fallback_url"] = target
        page = await fetch_page(target)
        if "error" in page:
            return {"error": f"{why}; plain fetch also failed: {page['error']}", "unavailable": True}
        return {**page, "fallback": "http_fetch",
                "note": f"The live browser is unavailable ({why}); this is the page's static text without JavaScript, so no clicking or typing."}

    async def browser_open(url: str):
        res = await act("open", "open", {"url": url}, url=url)
        if res.get("unavailable"):
            return await fetch_fallback(url, res["error"])
        if "error" not in res:
            tc.emit({"type": "os_command", "action": "open_app", "args": {"app": "browser"}})
        return res

    async def browser_snapshot():
        res = await act("snapshot", "snapshot")
        if res.get("unavailable"):
            last = tc.cache.get("browser_fallback_url")
            return await fetch_fallback(last, res["error"]) if last else res
        if "error" in res:
            return res
        els = [{k: v for k, v in e.items() if k != "inView"} | ({} if e.get("inView", True) else {"offscreen": True})
               for e in res.get("elements", [])]
        return {"title": res.get("title", ""), "url": res.get("url", ""), "text": res.get("text", ""),
                "elements": els, "scroll": res.get("scroll")}

    async def browser_click(element_number: Any = None, text: str = ""):
        n = _int(element_number)
        if n is None and not text:
            return {"error": "give element_number (from browser_snapshot) or text"}
        return await act("click", "click", {"element": n} if n is not None else {"text": text},
                         element=n if n is not None else text)

    async def browser_type(element_number: Any, text: str, submit: bool = False):
        n = _int(element_number)
        if n is None:
            return {"error": "element_number is required (from browser_snapshot)"}
        return await act("type", "type", {"element": n, "text": text, "submit": bool(submit)}, element=n)

    async def browser_press(key: str):
        return await act("press", "press", {"key": key}, key=key)

    async def browser_scroll(direction: str = "down", amount: int = 600):
        return await act("scroll", "scroll", {"direction": direction, "amount": _int(amount) or 600},
                         direction=direction)

    async def browser_back():
        return await act("back", "back")

    async def browser_wait(seconds: float = 1):
        try:
            secs = min(max(float(seconds), 0.0), MAX_WAIT)
        except (TypeError, ValueError):
            secs = 1.0
        return await act("wait", "wait", {"seconds": secs}, seconds=secs)

    async def browser_screenshot():
        res = await act("screenshot", "screenshot")
        if "error" in res:
            return res
        a = await svc.data.create_asset(uid, "browser.jpg", base64.b64decode(res["data"]), "image/jpeg",
                                        kind="image", meta={"generated": "browser_screenshot", "page": res.get("url", "")})
        tc.emit({"type": "image_generated", "asset_id": a["id"], "url": a["url"]})
        return {"asset_id": a["id"], "url": a["url"], "page_url": res.get("url", "")}

    return [
        ToolDefinition("browser_open", "Open a URL (or a search phrase) in the user's live browser window. "
                       "Real Chromium: JavaScript, logins-free browsing, dynamic sites like YouTube all work.",
                       _schema({"url": S}, ["url"]), browser_open, untrusted=True, source="browser"),
        ToolDefinition("browser_snapshot", "Read the current page: title, url, visible text and a NUMBERED list of "
                       "interactive elements (role + name). Use the numbers with browser_click / browser_type. "
                       "Numbers are only valid until the next snapshot.", _schema({}), browser_snapshot,
                       untrusted=True, source="browser"),
        ToolDefinition("browser_click", "Click an element by its number from the latest browser_snapshot, or by "
                       "visible text.", _schema({"element_number": {"type": "integer"}, "text": S}), browser_click),
        ToolDefinition("browser_type", "Type text into an input by its snapshot number (replaces its content); "
                       "submit=true presses Enter afterwards (e.g. to run a search).",
                       _schema({"element_number": {"type": "integer"}, "text": S, "submit": {"type": "boolean"}},
                               ["element_number", "text"]), browser_type),
        ToolDefinition("browser_press", "Press a key, e.g. Enter, Escape, Tab, ArrowDown, PageDown, Control+A.",
                       _schema({"key": S}, ["key"]), browser_press),
        ToolDefinition("browser_scroll", "Scroll the page. direction: up|down|left|right; amount in pixels (default 600).",
                       _schema({"direction": {"type": "string", "enum": ["up", "down", "left", "right"]},
                                "amount": {"type": "integer"}}), browser_scroll),
        ToolDefinition("browser_back", "Go back one page in history.", _schema({}), browser_back),
        ToolDefinition("browser_screenshot", "Take a screenshot of the current page; saved to the user's files.",
                       _schema({}), browser_screenshot),
        ToolDefinition("browser_wait", f"Wait for the page to settle (max {MAX_WAIT} seconds).",
                       _schema({"seconds": {"type": "number"}}), browser_wait),
    ]
