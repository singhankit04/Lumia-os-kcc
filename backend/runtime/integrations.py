"""External integrations used by agent tools: web search/fetch, Cloudflare media generation,
the Remotion render service client, and a Python code runner (E2B code interpreter)."""
from __future__ import annotations

import asyncio
import base64
import html
import ipaddress
import logging
import re
import socket
import sys
import tempfile
import time
from html.parser import HTMLParser
from pathlib import Path
from typing import Any, Dict, List, Optional
from urllib.parse import parse_qs, unquote, urljoin, urlparse

import httpx

logger = logging.getLogger(__name__)

UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 LumiaOS/2.0"
MAX_PAGE_BYTES = 2_000_000


# ── Web ──────────────────────────────────────────────────────────────────────

def is_public_url(url: str) -> bool:
    """SSRF guard: http(s) only and the host must resolve exclusively to public IPs."""
    try:
        u = urlparse(url)
        if u.scheme not in ("http", "https") or not u.hostname:
            return False
        infos = socket.getaddrinfo(u.hostname, u.port or (443 if u.scheme == "https" else 80))
        for info in infos:
            ip = ipaddress.ip_address(info[4][0])
            if ip.is_private or ip.is_loopback or ip.is_link_local or ip.is_reserved or ip.is_multicast:
                return False
        return bool(infos)
    except (socket.gaierror, ValueError):
        return False


class _TextExtractor(HTMLParser):
    SKIP = {"script", "style", "noscript", "svg", "head", "nav", "footer", "form"}
    BLOCK = {"p", "div", "br", "li", "tr", "h1", "h2", "h3", "h4", "h5", "h6", "section", "article"}

    def __init__(self) -> None:
        super().__init__()
        self.parts: List[str] = []
        self.links: List[dict] = []
        self.title = ""
        self._skip = 0
        self._in_title = False
        self._href: Optional[str] = None
        self._link_text: List[str] = []

    def handle_starttag(self, tag: str, attrs: list) -> None:
        if tag in self.SKIP and tag != "head":
            self._skip += 1
        if tag == "title":
            self._in_title = True
        if tag in self.BLOCK:
            self.parts.append("\n")
        if tag == "a":
            self._href = dict(attrs).get("href")
            self._link_text = []

    def handle_endtag(self, tag: str) -> None:
        if tag in self.SKIP and tag != "head" and self._skip:
            self._skip -= 1
        if tag == "title":
            self._in_title = False
        if tag == "a" and self._href:
            text = " ".join("".join(self._link_text).split())
            if text:
                self.links.append({"text": text[:100], "href": self._href})
            self._href = None

    def handle_data(self, data: str) -> None:
        if self._in_title:
            self.title += data
        if self._skip:
            return
        self.parts.append(data)
        if self._href is not None:
            self._link_text.append(data)

    def text(self) -> str:
        raw = html.unescape("".join(self.parts))
        lines = [" ".join(line.split()) for line in raw.splitlines()]
        return re.sub(r"\n{3,}", "\n\n", "\n".join(l for l in lines if l or True)).strip()


def parse_html(markup: str, base_url: str = "") -> dict:
    p = _TextExtractor()
    p.feed(markup)
    links = [{"text": l["text"], "href": urljoin(base_url, l["href"])} for l in p.links
             if not l["href"].startswith(("javascript:", "#", "mailto:"))]
    return {"title": " ".join(p.title.split()), "text": p.text(), "links": links}


async def fetch_page(url: str, client: Optional[httpx.AsyncClient] = None, max_chars: int = 12000) -> dict:
    """Fetch a public web page and return {url, title, text, links}. Redirects are re-validated."""
    own = client is None
    client = client or httpx.AsyncClient(timeout=15.0, headers={"User-Agent": UA})
    try:
        current = url
        for _ in range(4):
            if not is_public_url(current):
                return {"error": f"blocked or invalid URL: {current}"}
            resp = await client.get(current, follow_redirects=False)
            if resp.is_redirect and resp.headers.get("location"):
                current = urljoin(current, resp.headers["location"])
                continue
            break
        else:
            return {"error": "too many redirects"}
        if resp.status_code >= 400:
            return {"error": f"HTTP {resp.status_code}", "url": current}
        ctype = resp.headers.get("content-type", "")
        body = resp.content[:MAX_PAGE_BYTES]
        if "html" in ctype or body.lstrip()[:15].lower().startswith((b"<!doctype", b"<html")):
            parsed = parse_html(body.decode(resp.encoding or "utf-8", errors="replace"), current)
        elif ctype.startswith("text/") or "json" in ctype or "xml" in ctype:
            parsed = {"title": "", "text": body.decode(resp.encoding or "utf-8", errors="replace"), "links": []}
        else:
            return {"error": f"unsupported content type: {ctype}", "url": current}
        text = parsed["text"]
        return {"url": current, "title": parsed["title"], "text": text[:max_chars],
                "truncated": len(text) > max_chars, "links": parsed["links"][:40]}
    except httpx.HTTPError as exc:
        return {"error": f"request failed: {exc}"}
    finally:
        if own:
            await client.aclose()


class _DDGParser(HTMLParser):
    def __init__(self) -> None:
        super().__init__()
        self.results: List[dict] = []
        self._mode: Optional[str] = None
        self._buf: List[str] = []
        self._cur: dict = {}

    def handle_starttag(self, tag: str, attrs: list) -> None:
        a = dict(attrs)
        cls = a.get("class", "") or ""
        if tag == "a" and "result__a" in cls:
            self._mode, self._buf = "title", []
            self._cur = {"url": _unwrap_ddg(a.get("href", ""))}
        elif tag in ("a", "div", "td") and "result__snippet" in cls:
            self._mode, self._buf = "snippet", []

    def handle_endtag(self, tag: str) -> None:
        if self._mode == "title" and tag == "a":
            self._cur["title"] = " ".join("".join(self._buf).split())
            self.results.append(self._cur)
            self._mode = None
        elif self._mode == "snippet" and tag in ("a", "div", "td"):
            if self.results:
                self.results[-1]["snippet"] = " ".join("".join(self._buf).split())
            self._mode = None

    def handle_data(self, data: str) -> None:
        if self._mode:
            self._buf.append(data)


def _unwrap_ddg(href: str) -> str:
    q = parse_qs(urlparse(href).query)
    return unquote(q["uddg"][0]) if "uddg" in q else href


async def web_search(query: str, limit: int = 6, client: Optional[httpx.AsyncClient] = None) -> List[dict]:
    own = client is None
    client = client or httpx.AsyncClient(timeout=12.0, follow_redirects=True, headers={"User-Agent": UA})
    try:
        resp = await client.post("https://html.duckduckgo.com/html/", data={"q": query})
        resp.raise_for_status()
        p = _DDGParser()
        p.feed(resp.text)
        return [r for r in p.results if r.get("url", "").startswith("http")][:limit]
    except httpx.HTTPError as exc:
        logger.warning("web_search failed: %s", exc)
        return []
    finally:
        if own:
            await client.aclose()


# ── Cloudflare Workers AI media ──────────────────────────────────────────────

class MediaGenerator:
    """Image and speech generation through Cloudflare Workers AI."""

    def __init__(self, settings: Any, client: Optional[httpx.AsyncClient] = None) -> None:
        self.s = settings
        self._client = client or httpx.AsyncClient(timeout=120.0)

    @property
    def configured(self) -> bool:
        return bool(self.s.cf_account_id and self.s.cf_api_token and not self.s.cf_api_token.startswith("your_"))

    async def _run(self, model: str, payload: dict) -> dict:
        if not self.configured:
            raise ValueError("Cloudflare Workers AI is not configured (CF_ACCOUNT_ID / CF_API_TOKEN)")
        url = f"https://api.cloudflare.com/client/v4/accounts/{self.s.cf_account_id}/ai/run/{model.lstrip('/')}"
        resp = await self._client.post(url, json=payload, headers={"Authorization": f"Bearer {self.s.cf_api_token}"})
        if resp.status_code != 200:
            raise ValueError(f"Cloudflare AI error {resp.status_code}: {resp.text[:300]}")
        return resp.json().get("result", {})

    async def image(self, prompt: str) -> bytes:
        result = await self._run(self.s.cf_image_model, {"prompt": prompt, "steps": 4})
        if not result.get("image"):
            raise ValueError("image model returned no image")
        return base64.b64decode(result["image"])

    async def speech(self, text: str, lang: str = "en") -> bytes:
        result = await self._run(self.s.cf_tts_model, {"prompt": text, "lang": lang})
        if not result.get("audio"):
            raise ValueError("TTS model returned no audio")
        return base64.b64decode(result["audio"])

    async def aclose(self) -> None:
        await self._client.aclose()


# ── Remotion render service ──────────────────────────────────────────────────

class RenderClient:
    """Thin client for the Node render service (POST /render, GET /render/{id}, GET /files/...)."""

    def __init__(self, base_url: str, client: Optional[httpx.AsyncClient] = None, token: str = "") -> None:
        self.base = base_url.rstrip("/")
        headers = {"Authorization": f"Bearer {token}"} if token else {}
        self._client = client or httpx.AsyncClient(timeout=30.0, headers=headers)

    async def start(self, job_id: str, timeline: dict, fmt: str, scale: float) -> None:
        r = await self._client.post(f"{self.base}/render",
                                    json={"jobId": job_id, "timeline": timeline, "format": fmt, "scale": scale})
        r.raise_for_status()

    async def status(self, job_id: str) -> dict:
        r = await self._client.get(f"{self.base}/render/{job_id}")
        r.raise_for_status()
        return r.json()

    async def open_output(self, output_path: str) -> httpx.Response:
        """Returns a streaming response for the rendered file (caller must close it)."""
        req = self._client.build_request("GET", f"{self.base}{output_path}")
        return await self._client.send(req, stream=True)

    async def aclose(self) -> None:
        await self._client.aclose()


# ── Python code runner (Data Analyst) ────────────────────────────────────────

class CodeRunner:
    """Runs Python for the Data Analyst. E2B code interpreter in production; a host
    subprocess when SANDBOX_PROVIDER=local (development only, no chart capture)."""

    DATA_DIR = "/home/user/data"

    def __init__(self, settings: Any) -> None:
        self.s = settings
        self._e2b: Dict[str, tuple] = {}  # key -> (sandbox, user_id, last_used)
        self._dirs: Dict[str, Path] = {}

    async def _sandbox(self, user_id: str, key: str) -> Any:
        if key in self._e2b:
            sbx, uid, _ = self._e2b[key]
            self._e2b[key] = (sbx, uid, time.perf_counter())
            return sbx
        if not self.s.e2b_api_key:
            raise ValueError("E2B_API_KEY is not configured")
        mine = sorted((k for k, v in self._e2b.items() if v[1] == user_id), key=lambda k: self._e2b[k][2])
        while len(mine) >= max(1, self.s.max_sandboxes_per_user):
            old = self._e2b.pop(mine.pop(0))[0]
            try:
                await old.kill()
            except Exception:
                pass
        from e2b_code_interpreter import AsyncSandbox
        sbx = await AsyncSandbox.create(timeout=self.s.sandbox_idle_sec, api_key=self.s.e2b_api_key,
                                        metadata={"user_id": user_id})
        self._e2b[key] = (sbx, user_id, time.perf_counter())
        return sbx

    def _local_dir(self, key: str) -> Path:
        if key not in self._dirs:
            self._dirs[key] = Path(tempfile.mkdtemp(prefix="lumia-data-"))
        return self._dirs[key]

    def _provider(self) -> str:
        return (self.s.sandbox_provider or "e2b").lower()

    async def put_file(self, user_id: str, key: str, name: str, data: bytes) -> str:
        key = f"{user_id}:{key}"  # sandboxes/dirs are never shared across users, whatever the caller passes as key
        safe = re.sub(r"[^A-Za-z0-9._-]", "_", name)
        if self._provider() == "local":
            (self._local_dir(key) / safe).write_bytes(data)
            return safe
        sbx = await self._sandbox(user_id, key)
        await sbx.files.write(f"{self.DATA_DIR}/{safe}", data)
        return f"{self.DATA_DIR}/{safe}"

    async def run(self, user_id: str, key: str, code: str, timeout: float = 60) -> dict:
        key = f"{user_id}:{key}"
        if self._provider() == "local":
            return await self._run_local(key, code, timeout)
        sbx = await self._sandbox(user_id, key)
        ex = await sbx.run_code(code, timeout=timeout)
        images, texts = [], []
        for r in ex.results:
            if getattr(r, "png", None):
                images.append(base64.b64decode(r.png))
            elif getattr(r, "text", None):
                texts.append(r.text)
        err = None
        if ex.error:
            err = f"{ex.error.name}: {ex.error.value}"
        return {"stdout": "".join(ex.logs.stdout), "stderr": "".join(ex.logs.stderr),
                "results": texts, "images": images, "error": err}

    async def _run_local(self, key: str, code: str, timeout: float) -> dict:
        cwd = self._local_dir(key)
        script = cwd / "_run.py"
        script.write_text(code, encoding="utf-8")
        proc = await asyncio.create_subprocess_exec(
            sys.executable, "-I", str(script), cwd=str(cwd),
            stdout=asyncio.subprocess.PIPE, stderr=asyncio.subprocess.PIPE)
        try:
            out, err = await asyncio.wait_for(proc.communicate(), timeout=timeout)
        except asyncio.TimeoutError:
            proc.kill()
            return {"stdout": "", "stderr": "", "results": [], "images": [], "error": f"timed out after {timeout}s"}
        return {"stdout": out.decode(errors="replace"), "stderr": err.decode(errors="replace"), "results": [],
                "images": [], "error": f"exit code {proc.returncode}" if proc.returncode else None}

    async def close_all(self) -> None:
        for sbx, _, _ in self._e2b.values():
            try:
                await sbx.kill()
            except Exception:
                pass
        self._e2b.clear()
