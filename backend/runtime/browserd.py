"""Browser daemon: runs INSIDE the E2B sandbox (python3 + playwright + websockets), shipped there at start.

It owns one headless Chromium and speaks a small JSON protocol over a WebSocket (default port 8765) that is
protected by a random per-session token (``?k=<token>``). Chromium's raw DevTools port is never exposed.

Only the Lumia backend connects (one connection at a time; a new one replaces the old). Messages:

  backend -> daemon : the client protocol ({"t":"goto"|"back"|"forward"|"reload"|"mouse"|"key"|"text"|"resize"|"tab"})
                      plus {"t":"rpc","id":N,"op":"open|snapshot|click|type|press|scroll|back|screenshot|wait|
                      page_text","args":{...}}
  daemon  -> backend: {"t":"frame"|"nav"|"tabs"|"status"} and {"t":"rpc_result","id":N,"ok":bool,...}

This file must stay importable without playwright/websockets installed (tests import the pure helpers).
"""
from __future__ import annotations

import asyncio
import base64
import ipaddress
import json
import os
import socket
import sys
import time
from typing import Any, Dict, List, Optional
from urllib.parse import quote_plus, urlparse

DEFAULT_PORT = 8765
MAX_FPS = 12
JPEG_QUALITY = 60
MAX_TEXT = 4000
MAX_ELEMENTS = 80
UA = ("Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) "
      "Chrome/131.0.0.0 Safari/537.36")
BLOCKED_HOSTS = {"localhost", "metadata.google.internal", "metadata", "instance-data"}
ALLOWED_SCHEMES = {"http", "https", "about", "data", "blob"}


# ── pure helpers (unit-tested) ───────────────────────────────────────────────

def normalize_url(text: str) -> str:
    """Address-bar input -> URL. Anything that is not a URL becomes a web search."""
    t = (text or "").strip()
    if not t:
        return "about:blank"
    if t.lower() == "about:blank":
        return t
    parsed = urlparse(t)
    if parsed.scheme and parsed.scheme.lower() in ("http", "https"):
        return t
    if parsed.scheme and "://" in t:  # file://, chrome://, ftp:// ... are kept so is_blocked_url can refuse them
        return t
    if parsed.scheme and parsed.scheme.lower() in ("javascript", "data", "file", "chrome", "view-source", "blob"):
        return t
    if " " not in t and ("." in t or t.startswith("localhost") or ":" in t) and not t.startswith("."):
        return "https://" + t
    return "https://duckduckgo.com/?q=" + quote_plus(t)


def _ip_blocked(ip: "ipaddress._BaseAddress") -> bool:
    return (ip.is_private or ip.is_loopback or ip.is_link_local or ip.is_multicast or ip.is_reserved
            or ip.is_unspecified or (ip.version == 4 and ip in ipaddress.ip_network("100.64.0.0/10")))


def is_blocked_url(url: str, resolve: bool = False) -> Optional[str]:
    """Reason a URL must not be loaded inside the sandbox (SSRF / local files), else None."""
    try:
        p = urlparse(url)
    except ValueError:
        return "invalid url"
    scheme = (p.scheme or "").lower()
    if scheme not in ALLOWED_SCHEMES:
        return f"scheme {scheme or '?'}: is not allowed"
    if scheme in ("about", "data", "blob"):
        return None
    host = (p.hostname or "").lower().rstrip(".")
    if not host:
        return "missing host"
    if host in BLOCKED_HOSTS or host.endswith(".localhost") or host.endswith(".internal"):
        return "internal host"
    try:
        return "private address" if _ip_blocked(ipaddress.ip_address(host)) else None
    except ValueError:
        pass
    if resolve:
        try:
            for info in socket.getaddrinfo(host, None):
                if _ip_blocked(ipaddress.ip_address(info[4][0].split("%")[0])):
                    return "host resolves to a private address"
        except (socket.gaierror, ValueError):
            return None  # unresolvable: the navigation will fail by itself
    return None


def match_element(elements: List[dict], text: str) -> Optional[dict]:
    """Pick the element whose accessible name best matches ``text`` (exact > prefix > substring)."""
    q = (text or "").strip().lower()
    if not q:
        return None
    for ok in (lambda n: n == q, lambda n: n.startswith(q), lambda n: q in n):
        for el in elements:
            if ok((el.get("name") or "").strip().lower()):
                return el
    return None


# In-page scripts -----------------------------------------------------------

SNAPSHOT_JS = r"""
(max) => {
  document.querySelectorAll('[data-lumia-n]').forEach(e => e.removeAttribute('data-lumia-n'));
  const sel = 'a[href],button,input:not([type=hidden]),textarea,select,summary,[role=button],[role=link],[role=tab],' +
    '[role=menuitem],[role=checkbox],[role=radio],[role=switch],[role=option],[role=combobox],[role=searchbox],' +
    '[role=textbox],[contenteditable=""],[contenteditable=true],[onclick],[tabindex]:not([tabindex="-1"])';
  const vh = window.innerHeight, vw = window.innerWidth, out = [];
  const seen = new Set();
  for (const el of document.querySelectorAll(sel)) {
    if (out.length >= max) break;
    const r = el.getBoundingClientRect();
    if (r.width < 2 || r.height < 2 || r.bottom < 0 || r.top > vh * 2 || r.right < 0 || r.left > vw) continue;
    const cs = getComputedStyle(el);
    if (cs.visibility === 'hidden' || cs.display === 'none' || parseFloat(cs.opacity) === 0) continue;
    const tag = el.tagName.toLowerCase();
    let name = el.getAttribute('aria-label') || el.getAttribute('placeholder') || el.getAttribute('alt') ||
      (tag === 'input' && ['submit','button','reset'].includes(el.type) ? el.value : '') ||
      el.innerText || el.getAttribute('title') || el.value || el.getAttribute('name') || '';
    name = name.replace(/\s+/g, ' ').trim().slice(0, 90);
    const role = el.getAttribute('role') || (tag === 'a' ? 'link' : tag === 'input' ? (el.type || 'text') + ' input' :
      tag === 'textarea' ? 'text input' : tag);
    const key = role + '|' + name + '|' + Math.round(r.left) + '|' + Math.round(r.top);
    if (seen.has(key)) continue;
    seen.add(key);
    const n = out.length + 1;
    el.setAttribute('data-lumia-n', String(n));
    const item = {n, role, name, inView: r.top >= 0 && r.bottom <= vh};
    if (tag === 'a' && el.href) item.href = el.href.slice(0, 160);
    if ((tag === 'input' || tag === 'textarea') && el.value && el.type !== 'password') item.value = el.value.slice(0, 60);
    out.push(item);
  }
  const text = (document.body ? document.body.innerText : '').replace(/\n{3,}/g, '\n\n').trim();
  return {title: document.title, url: location.href, text, elements: out,
          scroll: {y: Math.round(window.scrollY), height: document.documentElement.scrollHeight, vh}};
}
"""


# ── daemon (needs playwright + websockets) ────────────────────────────────────

class Tab:
    def __init__(self, tid: int, page: Any) -> None:
        self.id, self.page = tid, page
        self.loading = False
        self.cdp: Any = None


class Daemon:
    def __init__(self, token: str, port: int = DEFAULT_PORT) -> None:
        self.token, self.port = token, port
        self.ws: Any = None
        self.tabs: Dict[int, Tab] = {}
        self.active: Optional[int] = None
        self.next_id = 1
        self.vp = {"width": 1280, "height": 720}
        self.seq = 0
        self.last_frame = 0.0
        self.nav_state: Dict[int, tuple] = {}
        self.click_state = (0.0, 0, 0, 0)  # time, x, y, count
        self.pw = self.browser = self.ctx = None
        self._dns: Dict[str, Optional[str]] = {}

    # -- transport ----------------------------------------------------------
    async def send(self, obj: dict) -> None:
        ws = self.ws
        if ws is None:
            return
        try:
            await ws.send(json.dumps(obj, separators=(",", ":")))
        except Exception:
            pass

    async def serve(self) -> None:
        import websockets
        from websockets.http11 import Response

        async def gate(connection, request):
            from urllib.parse import parse_qs, urlparse as up
            q = parse_qs(up(request.path).query)
            if (q.get("k") or [""])[0] != self.token:
                return Response(403, "Forbidden", websockets.Headers(), b"forbidden\n")
            return None

        await self.launch()
        async with websockets.serve(self.handle, "0.0.0.0", self.port, process_request=gate,
                                    max_size=2 ** 22, ping_interval=20, ping_timeout=40):
            print("READY", flush=True)
            await asyncio.Future()

    async def handle(self, ws: Any) -> None:
        old, self.ws = self.ws, ws
        if old is not None:
            try:
                await old.close()
            except Exception:
                pass
        await self.send({"t": "status", "state": "ready", "message": "browser ready"})
        await self.push_all()
        try:
            async for raw in ws:
                try:
                    msg = json.loads(raw)
                except ValueError:
                    continue
                asyncio.create_task(self.dispatch(msg))
        finally:
            if self.ws is ws:
                self.ws = None

    async def dispatch(self, m: dict) -> None:
        t = m.get("t")
        try:
            if t == "rpc":
                await self.rpc(m)
            elif t == "goto":
                await self.goto(str(m.get("url", "")), wait=False)
            elif t == "back":
                await self.page().go_back(wait_until="commit", timeout=10000)
            elif t == "forward":
                await self.page().go_forward(wait_until="commit", timeout=10000)
            elif t == "reload":
                await self.page().reload(wait_until="commit", timeout=10000)
            elif t == "mouse":
                await self.mouse(m)
            elif t == "key":
                await self.key(m)
            elif t == "text":
                await self.page().keyboard.insert_text(str(m.get("text", ""))[:10000])
            elif t == "resize":
                await self.resize(int(m.get("w", 0)), int(m.get("h", 0)))
            elif t == "tab":
                await self.tab_op(m)
        except Exception as exc:  # a failed input must never kill the daemon
            print("dispatch error:", t, repr(exc)[:200], flush=True)

    # -- browser ------------------------------------------------------------
    async def launch(self) -> None:
        from playwright.async_api import async_playwright
        self.pw = await async_playwright().start()
        self.browser = await self.pw.chromium.launch(args=[
            "--no-sandbox", "--disable-dev-shm-usage", "--disable-blink-features=AutomationControlled",
            "--autoplay-policy=no-user-gesture-required", "--disable-features=TranslateUI", "--mute-audio",
            "--window-size=1920,1200"])
        self.ctx = await self.browser.new_context(viewport=dict(self.vp), user_agent=UA, locale="en-US",
                                                  accept_downloads=False)
        await self.ctx.route("**/*", self.guard)
        self.ctx.on("page", lambda p: asyncio.create_task(self.adopt(p, activate=True)))
        await self.adopt(await self.ctx.new_page(), activate=True)
        asyncio.create_task(self.poller())

    async def guard(self, route: Any) -> None:
        url = route.request.url
        reason = is_blocked_url(url)
        if reason is None and route.request.is_navigation_request():
            host = urlparse(url).hostname or ""
            if host not in self._dns:
                loop = asyncio.get_running_loop()
                self._dns[host] = await loop.run_in_executor(None, lambda: is_blocked_url(url, resolve=True))
            reason = self._dns[host]
        if reason:
            await route.abort("blockedbyclient")
        else:
            await route.continue_()

    def page(self) -> Any:
        return self.tabs[self.active].page

    async def adopt(self, page: Any, activate: bool) -> Optional[Tab]:
        if any(t.page is page for t in self.tabs.values()):  # the context "page" event and new_page() both report it
            return None
        tab = Tab(self.next_id, page)
        self.next_id += 1
        self.tabs[tab.id] = tab
        await page.set_viewport_size(dict(self.vp))
        page.on("framenavigated", lambda f, t=tab: self._on_nav(t, f))
        page.on("load", lambda *_a, t=tab: self._set_loading(t, False))
        page.on("close", lambda *_a, t=tab: asyncio.create_task(self._closed(t)))
        if activate:
            await self.activate(tab.id)
        else:
            await self.push_tabs()
        return tab

    def _on_nav(self, tab: Tab, frame: Any) -> None:
        if frame == tab.page.main_frame:
            tab.loading = True
            asyncio.get_running_loop().call_later(20, lambda: self._set_loading(tab, False))
            asyncio.create_task(self.push_nav(tab.id))

    def _set_loading(self, tab: Tab, v: bool) -> None:
        tab.loading = v
        asyncio.create_task(self.push_nav(tab.id))

    async def _closed(self, tab: Tab) -> None:
        self.tabs.pop(tab.id, None)
        self.nav_state.pop(tab.id, None)
        if not self.tabs:
            await self.adopt(await self.ctx.new_page(), activate=True)
        elif self.active == tab.id:
            await self.activate(next(reversed(self.tabs)))
        else:
            await self.push_tabs()

    async def activate(self, tid: int) -> None:
        if tid not in self.tabs:
            return
        if self.active in self.tabs and self.active != tid:
            await self.stop_cast(self.tabs[self.active])
        self.active = tid
        tab = self.tabs[tid]
        try:
            await tab.page.bring_to_front()
        except Exception:
            pass
        await self.start_cast(tab)
        await self.push_tabs()
        await self.push_nav(tid, force=True)

    async def stop_cast(self, tab: Tab) -> None:
        if tab.cdp is not None:
            try:
                await tab.cdp.send("Page.stopScreencast")
                await tab.cdp.detach()
            except Exception:
                pass
            tab.cdp = None

    async def start_cast(self, tab: Tab) -> None:
        await self.stop_cast(tab)
        cdp = await self.ctx.new_cdp_session(tab.page)
        tab.cdp = cdp

        async def on_frame(p: dict) -> None:
            try:
                await cdp.send("Page.screencastFrameAck", {"sessionId": p["sessionId"]})
            except Exception:
                pass
            now = time.monotonic()
            if tab.id != self.active or now - self.last_frame < 1.0 / MAX_FPS or self.ws is None:
                return  # drop: inactive tab, over the fps cap, or nobody listening
            self.last_frame = now
            self.seq += 1
            await self.send({"t": "frame", "data": p["data"], "w": self.vp["width"], "h": self.vp["height"],
                             "seq": self.seq})

        cdp.on("Page.screencastFrame", lambda p: asyncio.create_task(on_frame(p)))
        await cdp.send("Page.startScreencast", {"format": "jpeg", "quality": JPEG_QUALITY,
                                                "maxWidth": self.vp["width"], "maxHeight": self.vp["height"],
                                                "everyNthFrame": 1})

    async def frame_once(self) -> None:
        """Force one frame (static pages emit no screencast frames after a tab switch/resize)."""
        try:
            data = await self.page().screenshot(type="jpeg", quality=JPEG_QUALITY, timeout=5000)
        except Exception:
            return
        self.seq += 1
        self.last_frame = time.monotonic()
        await self.send({"t": "frame", "data": base64.b64encode(data).decode(), "w": self.vp["width"],
                         "h": self.vp["height"], "seq": self.seq})

    # -- state pushes -------------------------------------------------------
    async def push_tabs(self) -> None:
        tabs = []
        for t in self.tabs.values():
            try:
                title = await asyncio.wait_for(t.page.title(), 1.5)
            except Exception:
                title = ""
            tabs.append({"id": t.id, "url": t.page.url, "title": title, "active": t.id == self.active})
        await self.send({"t": "tabs", "tabs": tabs})

    async def push_nav(self, tid: int, force: bool = False) -> None:
        tab = self.tabs.get(tid)
        if tab is None or tid != self.active:
            return
        try:
            title = await asyncio.wait_for(tab.page.title(), 1.5)
        except Exception:
            title = ""
        can_back = can_fwd = False
        if tab.cdp is not None:
            try:
                h = await asyncio.wait_for(tab.cdp.send("Page.getNavigationHistory"), 1.5)
                can_back, can_fwd = h["currentIndex"] > 0, h["currentIndex"] < len(h["entries"]) - 1
            except Exception:
                pass
        state = (tab.page.url, title, tab.loading, can_back, can_fwd)
        if not force and self.nav_state.get(tid) == state:
            return
        self.nav_state[tid] = state
        await self.send({"t": "nav", "tab": tid, "url": state[0], "title": title, "loading": tab.loading,
                         "canBack": can_back, "canForward": can_fwd})

    async def push_all(self) -> None:
        await self.push_tabs()
        if self.active:
            await self.push_nav(self.active, force=True)
            await self.frame_once()

    async def poller(self) -> None:
        n = 0
        while True:
            await asyncio.sleep(1.0)
            n += 1
            if self.active in self.tabs:
                await self.push_nav(self.active)
                if n % 3 == 0:
                    await self.push_tabs()

    # -- user input ---------------------------------------------------------
    async def goto(self, url: str, wait: bool = True) -> dict:
        url = normalize_url(url)
        reason = is_blocked_url(url)
        if reason:
            return {"ok": False, "error": f"navigation blocked: {reason}"}
        page = self.page()
        self.tabs[self.active].loading = True
        try:
            if wait:
                await page.goto(url, wait_until="domcontentloaded", timeout=25000)
                try:
                    await page.wait_for_load_state("load", timeout=6000)
                except Exception:
                    pass
            else:
                await page.goto(url, wait_until="commit", timeout=25000)
        except Exception as exc:
            if "ERR_ABORTED" not in str(exc):
                self.tabs[self.active].loading = False
                return {"ok": False, "error": str(exc).split("\n")[0][:200]}
        return {"ok": True}

    async def mouse(self, m: dict) -> None:
        page, x, y = self.page(), float(m.get("x", 0)), float(m.get("y", 0))
        btn = m.get("button") if m.get("button") in ("left", "right", "middle") else "left"
        typ = m.get("type")
        if typ == "move":
            await page.mouse.move(x, y)
        elif typ == "down":
            now, px, py, cnt = self.click_state
            cnt = cnt + 1 if (now and time.monotonic() - now < 0.5 and abs(px - x) < 5 and abs(py - y) < 5) else 1
            self.click_state = (time.monotonic(), x, y, cnt)
            await page.mouse.move(x, y)
            await page.mouse.down(button=btn, click_count=cnt)
        elif typ == "up":
            await page.mouse.move(x, y)
            await page.mouse.up(button=btn, click_count=self.click_state[3] or 1)
        elif typ == "wheel":
            await page.mouse.move(x, y)
            await page.mouse.wheel(float(m.get("dx", 0)), float(m.get("dy", 0)))

    async def key(self, m: dict) -> None:
        key = str(m.get("key", ""))
        if not key:
            return
        kb = self.page().keyboard
        try:
            await (kb.down(key) if m.get("type") == "down" else kb.up(key))
        except Exception:
            if m.get("type") == "down" and len(key) == 1:
                await kb.insert_text(key)

    async def resize(self, w: int, h: int) -> None:
        w, h = max(320, min(w, 1920)), max(240, min(h, 1200))
        if (w, h) == (self.vp["width"], self.vp["height"]):
            return
        self.vp = {"width": w, "height": h}
        for t in list(self.tabs.values()):
            try:
                await t.page.set_viewport_size(dict(self.vp))
            except Exception:
                pass
        await self.start_cast(self.tabs[self.active])
        await asyncio.sleep(0.15)
        await self.frame_once()

    async def tab_op(self, m: dict) -> None:
        op = m.get("op")
        if op == "new":
            await self.adopt(await self.ctx.new_page(), activate=True)
            await self.frame_once()
        elif op == "close" and int(m.get("id", -1)) in self.tabs:
            await self.tabs[int(m["id"])].page.close()
        elif op == "switch" and int(m.get("id", -1)) in self.tabs:
            await self.activate(int(m["id"]))
            await self.frame_once()

    # -- agent RPC ----------------------------------------------------------
    async def rpc(self, m: dict) -> None:
        rid, op, a = m.get("id"), m.get("op"), m.get("args") or {}
        try:
            res = await asyncio.wait_for(self._rpc(op, a), 40)
            await self.send({"t": "rpc_result", "id": rid, "ok": True, **res})
        except Exception as exc:
            await self.send({"t": "rpc_result", "id": rid, "ok": False, "error": str(exc).split("\n")[0][:300]})

    async def _snapshot(self) -> dict:
        snap = await self.page().evaluate(SNAPSHOT_JS, MAX_ELEMENTS)
        return snap

    async def _el_box(self, n: int) -> dict:
        loc = self.page().locator(f'[data-lumia-n="{int(n)}"]').first
        if await loc.count() == 0:
            raise ValueError(f"element {n} not found; call browser_snapshot again")
        await loc.scroll_into_view_if_needed(timeout=3000)
        box = await loc.bounding_box()
        if not box:
            raise ValueError(f"element {n} is not visible")
        return {"x": box["x"] + box["width"] / 2, "y": box["y"] + box["height"] / 2}

    async def _click_at(self, pt: dict) -> None:
        page = self.page()
        await page.mouse.move(pt["x"], pt["y"], steps=3)
        await page.mouse.click(pt["x"], pt["y"])
        await asyncio.sleep(0.4)

    async def _rpc(self, op: Optional[str], a: dict) -> dict:
        page = self.page()
        if op == "open":
            r = await self.goto(str(a.get("url", "")))
            if not r["ok"]:
                raise ValueError(r["error"])
            return {"url": self.page().url, "title": await self.page().title()}
        if op == "snapshot":
            s = await self._snapshot()
            s["text"] = s["text"][:MAX_TEXT]
            return s
        if op == "click":
            if a.get("element") is not None:
                await self._click_at(await self._el_box(a["element"]))
            else:
                snap = await self._snapshot()
                el = match_element(snap["elements"], str(a.get("text", "")))
                if el is not None:
                    await self._click_at(await self._el_box(el["n"]))
                else:
                    loc = page.get_by_text(str(a.get("text", "")), exact=False).first
                    if await loc.count() == 0:
                        raise ValueError(f"no element matching {a.get('text')!r}")
                    await loc.scroll_into_view_if_needed(timeout=3000)
                    box = await loc.bounding_box()
                    await self._click_at({"x": box["x"] + box["width"] / 2, "y": box["y"] + box["height"] / 2})
            try:
                await self.page().wait_for_load_state("domcontentloaded", timeout=3000)
            except Exception:
                pass
            return {"url": self.page().url, "title": await self.page().title()}
        if op == "type":
            await self._click_at(await self._el_box(a["element"]))
            await page.keyboard.press("Control+A")
            await page.keyboard.press("Backspace")
            await page.keyboard.insert_text(str(a.get("text", ""))[:5000])
            if a.get("submit"):
                await page.keyboard.press("Enter")
                await asyncio.sleep(0.5)
                try:
                    await self.page().wait_for_load_state("domcontentloaded", timeout=4000)
                except Exception:
                    pass
            return {"url": self.page().url}
        if op == "press":
            await page.keyboard.press(str(a.get("key", "Enter")))
            await asyncio.sleep(0.4)
            return {"url": self.page().url}
        if op == "scroll":
            d = str(a.get("direction", "down")).lower()
            amt = max(50, min(int(a.get("amount") or 600), 5000))
            dx, dy = {"down": (0, amt), "up": (0, -amt), "right": (amt, 0), "left": (-amt, 0)}.get(d, (0, amt))
            await page.mouse.move(self.vp["width"] / 2, self.vp["height"] / 2)
            await page.mouse.wheel(dx, dy)
            await asyncio.sleep(0.4)
            return {"scroll_y": await page.evaluate("Math.round(window.scrollY)")}
        if op == "back":
            await page.go_back(wait_until="domcontentloaded", timeout=15000)
            return {"url": self.page().url, "title": await self.page().title()}
        if op == "wait":
            await asyncio.sleep(max(0.0, min(float(a.get("seconds", 1)), 10.0)))
            return {}
        if op == "screenshot":
            data = await page.screenshot(type="jpeg", quality=70, timeout=10000)
            return {"data": base64.b64encode(data).decode(), "url": page.url}
        raise ValueError(f"unknown op {op!r}")


def main() -> None:
    token = os.environ.get("BROWSERD_TOKEN", "")
    if len(token) < 16:
        sys.exit("BROWSERD_TOKEN must be set (>= 16 chars)")
    port = int(os.environ.get("BROWSERD_PORT", DEFAULT_PORT))
    asyncio.run(Daemon(token, port).serve())


if __name__ == "__main__":
    main()
