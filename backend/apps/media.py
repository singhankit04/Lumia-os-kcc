"""Media playback tools: resolve "play X" to a real YouTube / Spotify id (no API keys) and tell the
frontend to play it in the provider's official embed player. The backend never streams audio."""
from __future__ import annotations

import html as _html
import json
import logging
import re
from typing import Any, Callable, List, Optional
from urllib.parse import quote_plus, urlparse

import httpx

from runtime.integrations import UA, web_search
from runtime.tools import ToolContext, ToolDefinition

logger = logging.getLogger(__name__)

ALLOWED_HOSTS = {"www.youtube.com", "youtube.com", "open.spotify.com"}
YT_ID = re.compile(r"^[A-Za-z0-9_-]{11}$")
SP_KINDS = ("track", "album", "playlist", "artist", "episode")
SP_URL = re.compile(r"https?://open\.spotify\.com/(?:intl-[a-z]{2}/)?(track|album|playlist|artist|episode)/([A-Za-z0-9]{22})")
PROVIDERS = ("youtube", "spotify", "auto")
KINDS = ("video", "music", "playlist", "auto")
ACTIONS = ("pause", "resume", "stop", "next")
MAX_BYTES = 1_500_000

HttpFactory = Callable[[], httpx.AsyncClient]
# Tests swap these for a mocked HTTP layer / search.
_http_factory: Optional[HttpFactory] = None
_search = web_search


def _client() -> httpx.AsyncClient:
    if _http_factory:
        return _http_factory()
    return httpx.AsyncClient(timeout=10.0, headers={"User-Agent": UA, "Accept-Language": "en-US,en;q=0.9"})


def _allowed(url: str) -> bool:
    u = urlparse(url)
    return u.scheme == "https" and (u.hostname or "") in ALLOWED_HOSTS


# ── YouTube ──────────────────────────────────────────────────────────────────

def _text(node: Any) -> str:
    if isinstance(node, dict):
        if "simpleText" in node:
            return str(node["simpleText"])
        if "runs" in node:
            return "".join(str(r.get("text", "")) for r in node["runs"] if isinstance(r, dict))
    return ""


def _walk(node: Any, key: str):
    if isinstance(node, dict):
        if key in node and isinstance(node[key], dict):
            yield node[key]
        for v in node.values():
            yield from _walk(v, key)
    elif isinstance(node, list):
        for v in node:
            yield from _walk(v, key)


def _initial_data(page: str) -> Optional[dict]:
    m = re.search(r"ytInitialData\s*=\s*", page)
    if not m:
        return None
    try:
        obj, _ = json.JSONDecoder().raw_decode(page[m.end():])
        return obj if isinstance(obj, dict) else None
    except ValueError:
        return None


def parse_youtube(page: str, kind: str = "video") -> List[dict]:
    """Return [{id,title,channel,thumbnail,type}] from a YouTube results page, best effort."""
    out: List[dict] = []
    data = _initial_data(page)
    if data:
        want_list = kind == "playlist"
        for r in _walk(data, "videoRenderer"):
            vid = r.get("videoId")
            if isinstance(vid, str) and YT_ID.match(vid) and not want_list:
                # skip live-stream promos with no title
                title = _text(r.get("title"))
                if title:
                    out.append({"id": vid, "type": "video", "title": title,
                                "channel": _text(r.get("ownerText")) or _text(r.get("longBylineText")),
                                "thumbnail": f"https://i.ytimg.com/vi/{vid}/hqdefault.jpg"})
        for r in _walk(data, "playlistRenderer"):
            pid = r.get("playlistId")
            if isinstance(pid, str) and re.match(r"^[A-Za-z0-9_-]{10,64}$", pid):
                out.append({"id": pid, "type": "playlist", "title": _text(r.get("title")),
                            "channel": _text(r.get("longBylineText")) or _text(r.get("shortBylineText")),
                            "thumbnail": ""})
        if want_list:
            out.sort(key=lambda x: x["type"] != "playlist")
    if not out:
        # Fallback: the first plain videoId in the markup, with a nearby title when present.
        for m in re.finditer(r'"videoId":"([A-Za-z0-9_-]{11})"', page):
            vid = m.group(1)
            tm = re.search(r'"title":\{"runs":\[\{"text":"((?:[^"\\]|\\.)*)"', page[m.end(): m.end() + 1500])
            title = _html.unescape(json.loads(f'"{tm.group(1)}"')) if tm else ""
            out.append({"id": vid, "type": "video", "title": title, "channel": "",
                        "thumbnail": f"https://i.ytimg.com/vi/{vid}/hqdefault.jpg"})
            break
    return out


async def _yt_page(query: str, kind: str) -> Optional[str]:
    url = f"https://www.youtube.com/results?search_query={quote_plus(query)}&hl=en&gl=US"
    if kind == "playlist":
        url += "&sp=EgIQAw%253D%253D"
    cookies = {"CONSENT": "YES+cb", "SOCS": "CAI"}
    async with _client() as c:
        current = url
        for _ in range(4):
            if not _allowed(current):
                return None  # consent.youtube.com or anything else: never fetched
            resp = await c.get(current, cookies=cookies, follow_redirects=False)
            if resp.is_redirect and resp.headers.get("location"):
                current = str(httpx.URL(current).join(resp.headers["location"]))
                continue
            if resp.status_code >= 400:
                return None
            return resp.content[:MAX_BYTES].decode("utf-8", errors="replace")
    return None


async def search_youtube(query: str, kind: str = "video") -> Optional[dict]:
    try:
        page = await _yt_page(query, kind)
    except httpx.HTTPError as exc:
        logger.warning("youtube search failed: %s", exc)
        return None
    results = parse_youtube(page, kind) if page else []
    if not results:
        return None
    top = results[0]
    return {"provider": "youtube", "id": top["id"], "mediaType": "playlist" if top["type"] == "playlist" else "video",
            "title": top["title"] or query, "subtitle": top["channel"], "thumbnail": top["thumbnail"],
            "url": (f"https://www.youtube.com/playlist?list={top['id']}" if top["type"] == "playlist"
                    else f"https://www.youtube.com/watch?v={top['id']}")}


# ── Spotify ──────────────────────────────────────────────────────────────────

_TITLE_SPLIT = re.compile(
    r"^(?P<t>.+?)\s+[-–—]\s+(?:song(?: and lyrics)?|album|single|ep|playlist|podcast episode|episode|artist|"
    r"podcast)?\s*(?:by|and lyrics by|from)?\s*(?P<s>.*)$", re.I)


def parse_spotify_title(raw: str) -> tuple[str, str]:
    t = _html.unescape(raw or "").strip()
    t = re.sub(r"\s*\|\s*Spotify\s*$", "", t, flags=re.I)
    t = re.sub(r"\s+on Spotify\s*$", "", t, flags=re.I)
    m = _TITLE_SPLIT.match(t)
    if m and m.group("s"):
        return m.group("t").strip(), m.group("s").strip()
    if m:
        return m.group("t").strip(), ""
    return t, ""


def parse_spotify(results: List[dict], kind: str = "auto") -> Optional[dict]:
    """Pick the best open.spotify.com result for the requested kind."""
    pref = {"playlist": ("playlist",), "music": ("track", "album", "playlist", "artist"),
            "video": ("episode", "track")}.get(kind, SP_KINDS)
    found: list[tuple[int, int, dict]] = []
    for i, r in enumerate(results or []):
        m = SP_URL.match(str(r.get("url", "")))
        if not m:
            continue
        mt, sid = m.group(1), m.group(2)
        if mt not in pref and kind != "auto":
            continue
        title, sub = parse_spotify_title(str(r.get("title", "")))
        found.append((pref.index(mt) if mt in pref else 99, i, {
            "provider": "spotify", "id": sid, "mediaType": mt, "title": title or "Spotify", "subtitle": sub,
            "thumbnail": "", "url": f"https://open.spotify.com/{mt}/{sid}"}))
    if not found:
        return None
    found.sort(key=lambda x: (x[0], x[1]))
    return found[0][2]


async def search_spotify(query: str, kind: str = "auto") -> Optional[dict]:
    suffix = {"playlist": " playlist", "music": ""}.get(kind, "")
    try:
        results = await _search(f"site:open.spotify.com {query}{suffix}", limit=10)
    except Exception as exc:  # network-level failure of the search helper
        logger.warning("spotify search failed: %s", exc)
        return None
    return parse_spotify(results, kind)


# ── Resolution + tools ───────────────────────────────────────────────────────

async def resolve_media(query: str, provider: str = "auto", kind: str = "auto") -> Optional[dict]:
    provider = provider if provider in PROVIDERS else "auto"
    kind = kind if kind in KINDS else "auto"
    if provider == "youtube":
        return await search_youtube(query, kind)
    if provider == "spotify":
        return await search_spotify(query, kind)
    if kind == "video":
        return await search_youtube(query, kind)
    if kind in ("music", "playlist"):
        return (await search_spotify(query, kind)) or (await search_youtube(query, kind))
    # auto/auto: a bare "play X" is almost always music
    return (await search_spotify(query, "music")) or (await search_youtube(query, "video"))


def media_tools(tc: ToolContext) -> List[ToolDefinition]:
    async def play_media(query: str, provider: str = "auto", kind: str = "auto"):
        q = (query or "").strip()[:200]
        if not q:
            return "Tell me what to play."
        item = await resolve_media(q, provider, kind)
        if not item:
            return f"I could not find anything to play for '{q}'."
        tc.emit({"type": "play_media", **item})
        label = item["title"] + (f" by {item['subtitle']}" if item["subtitle"] else "")
        return f"Playing {label} on {'YouTube' if item['provider'] == 'youtube' else 'Spotify'}."

    async def media_control(action: str):
        if action not in ACTIONS:
            return f"Unknown action. Use one of: {', '.join(ACTIONS)}."
        tc.emit({"type": "media_control", "action": action})
        return {"pause": "Paused.", "resume": "Resuming.", "stop": "Stopped.", "next": "Skipping to the next one."}[action]

    return [
        ToolDefinition(
            "play_media",
            "Play music or a video for the user from YouTube or Spotify in the player on their screen. Use for any "
            "'play', 'listen to' or 'watch' request. provider: youtube, spotify or auto (auto = YouTube for video, "
            "Spotify for music with YouTube fallback). kind: video, music, playlist or auto.",
            {"type": "object",
             "properties": {"query": {"type": "string", "description": "Song, artist, video or playlist to play"},
                            "provider": {"type": "string", "enum": list(PROVIDERS)},
                            "kind": {"type": "string", "enum": list(KINDS)}},
             "required": ["query"]},
            play_media),
        ToolDefinition(
            "media_control", "Control the media player that is currently playing.",
            {"type": "object", "properties": {"action": {"type": "string", "enum": list(ACTIONS)}},
             "required": ["action"]},
            media_control),
    ]
