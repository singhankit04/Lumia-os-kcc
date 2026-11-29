"""Native connectors, part A (PRD v3 §7.1, §7.2, §7.4, §12.5): Telegram, Notion, generic HTTP and Webhook.

Public surface for other modules
--------------------------------
* ``register(registry)``   registers connectors ``telegram``, ``notion``, ``webhook``, ``http``.
* ``router``                public hook routes: ``POST /hooks/telegram/{bot_id}``, ``POST /hooks/notion``
                            (the ``/hooks/w/{token}`` route belongs to automation.py).
* ``start(svc)`` / ``stop(svc)``  indexes, Notifier sink (Telegram), webhook registration, cleanup.
* ``verify_hmac(secret, body, signature)`` / ``sign_hmac(secret, body)``   webhook signature helpers.
* ``add_trigger_listener(fn)``   ``async fn(svc, user_id, connector, trigger_id, event, connection_id)`` is awaited for
                            push-style triggers (Telegram messages/buttons, Notion webhook events).
* ``telegram_request_approval(svc, user_id, approval_id, tool, preview, ...)`` sends an approval card with inline
  buttons to the user's linked Telegram chats (the callback calls ``ctx.approvals.decide``).
* Pure converters: ``markdown_to_blocks``, ``blocks_to_markdown``, ``parse_inline``, ``rich_text_to_md``,
  ``compile_properties``, ``simplify_properties``, ``compile_filter``, ``md_to_telegram_html``, ``split_text``.

Tool names reach the model as ``<connector>_<tool>``: telegram_send_message / telegram_send_photo /
telegram_send_document, notion_search / notion_get_page / notion_get_page_content / notion_create_page /
notion_append_blocks / notion_update_page / notion_query_database / notion_create_database_item / notion_comment,
http_request, webhook_send. Automation calls them with ``svc.call(user_id, "<connector>", "<tool>", args)``.
Trigger ids: notion ``page_created`` / ``page_updated`` / ``row_added`` (poll), telegram ``message`` / ``button``
(push), webhook ``received`` (served by automation.py).
"""
from __future__ import annotations

import asyncio
import base64
import hashlib
import hmac
import html
import json
import logging
import os
import re
import secrets
import shutil
import time
import uuid
from datetime import datetime, timedelta, timezone
from typing import Any, Awaitable, Callable, Dict, List, Optional, Tuple
from urllib.parse import urljoin, urlparse

import httpx
from fastapi import APIRouter, HTTPException, Request

from . import get_service, register_worker
from .core import (Connection, ConnectorDef, ConnectorError, HttpClient, OAuthConfig, RateLimiter, ToolSpec,
                   TriggerSpec, kind_for_status, now_iso)

logger = logging.getLogger(__name__)

router = APIRouter(tags=["hooks"])
MAX_HOOK_BYTES = 1_000_000

# ── shared helpers ───────────────────────────────────────────────────────────

class _TokenScrub(logging.Filter):
    """httpx logs full request URLs at INFO, and Telegram's contain the bot token: mask it."""

    _RX = re.compile(r"/(file/)?bot\d+:[A-Za-z0-9_-]+/")

    def filter(self, record: logging.LogRecord) -> bool:
        try:
            text = record.getMessage()
        except Exception:
            return True
        if "/bot" in text:
            record.msg, record.args = self._RX.sub(lambda m: f"/{m.group(1) or ''}bot***/", text), ()
        return True


for _name in ("httpx", "httpcore"):
    logging.getLogger(_name).addFilter(_TokenScrub())


TRIGGER_LISTENERS: List[Callable[..., Awaitable[None]]] = []


def add_trigger_listener(fn: Callable[..., Awaitable[None]]) -> None:
    """Register ``async fn(svc, user_id, connector, trigger_id, event, connection_id)`` (idempotent)."""
    if fn not in TRIGGER_LISTENERS:
        TRIGGER_LISTENERS.append(fn)


async def emit_trigger(svc: Any, user_id: str, connector: str, trigger_id: str, event: dict, connection_id: str = "") -> None:
    for fn in list(TRIGGER_LISTENERS):
        try:
            await fn(svc, user_id, connector, trigger_id, event, connection_id)
        except Exception:
            logger.exception("trigger listener failed for %s.%s", connector, trigger_id)


def _digest(secret: Any, body: bytes, algo: str) -> bytes:
    key = secret.encode() if isinstance(secret, str) else bytes(secret)
    return hmac.new(key, body, getattr(hashlib, algo)).digest()


def sign_hmac(secret: Any, body: bytes, algo: str = "sha256") -> str:
    """``sha256=<hex>`` signature of ``body``."""
    return f"{algo}=" + _digest(secret, body, algo).hex()


def verify_hmac(secret: Any, body: bytes, signature: str, algo: str = "sha256") -> bool:
    """Constant-time check. ``signature`` may be ``sha256=<hex>``, bare hex, or base64. Empty secret never verifies."""
    if not secret or not signature or not isinstance(body, (bytes, bytearray)):
        return False
    try:
        sig = signature.strip()
        if sig.lower().startswith(f"{algo}="):
            sig = sig[len(algo) + 1:]
        want = _digest(secret, bytes(body), algo)
        ok_hex = hmac.compare_digest(want.hex().encode(), sig.lower().encode())
        ok_b64 = hmac.compare_digest(base64.b64encode(want), sig.encode())
        return ok_hex or ok_b64
    except Exception:
        return False


def _is_dup(exc: Exception) -> bool:
    return "DuplicateKey" in type(exc).__name__


async def _claim(db: Any, collection: str, key: str) -> bool:
    """Insert-once marker: True the first time, False for a replay."""
    try:
        await db[collection].insert_one({"_id": key, "created_at": datetime.now(timezone.utc)})
        return True
    except Exception as exc:
        if _is_dup(exc):
            return False
        raise


def _svc_ctx(svc: Any) -> Any:
    return getattr(svc, "ctx", None)


async def _read_body(request: Request) -> bytes:
    declared = request.headers.get("content-length")
    if declared and declared.isdigit() and int(declared) > MAX_HOOK_BYTES:
        raise HTTPException(413, "Payload too large")
    body = await request.body()
    if len(body) > MAX_HOOK_BYTES:
        raise HTTPException(413, "Payload too large")
    return body


def _trunc(s: str, n: int) -> str:
    return s if len(s) <= n else s[:n] + "..."


# ═════════════════════════════════════════════════════════════════════════════
# Telegram (§7.1)
# ═════════════════════════════════════════════════════════════════════════════

TG_API = "https://api.telegram.org"
TG_MAX = 4096
LINK_TTL_SEC = 900
EDIT_INTERVAL = 1.0  # seconds between editMessageText calls while streaming
CHAT_RPS = 1.0  # per chat
GLOBAL_RPS = 30.0
_now: Callable[[], float] = time.monotonic  # patched in tests
_NOT_MODIFIED = "not modified"

HELP_TEXT = ("I'm Lumia. Once this chat is linked to your account you can just talk to me here, send voice notes, and "
             "approve actions with buttons.\n\n/new - start a fresh conversation\n/stop - stop the current reply\n"
             "/unlink - disconnect this chat from Lumia\n/help - this message")
LINK_PROMPT = ("This chat is not linked to a Lumia account yet. Open Lumia -> Connectors -> Telegram, press Connect, "
               "then tap the link it shows you.")


# -- text formatting ----------------------------------------------------------

def escape_html(text: str) -> str:
    return html.escape(text or "", quote=False)


_MDV2_SPECIAL = re.compile(r"([_*\[\]()~`>#+\-=|{}.!\\])")


def escape_markdown_v2(text: str) -> str:
    """Escape every MarkdownV2 special character (for callers that want parse_mode=MarkdownV2 with literal text)."""
    return _MDV2_SPECIAL.sub(r"\\\1", text or "")


def _inline_html(s: str) -> str:
    stash: List[str] = []

    def keep(h: str) -> str:
        stash.append(h)
        return f"\x00{len(stash) - 1}\x00"

    s = re.sub(r"`([^`\n]+)`", lambda m: keep(f"<code>{escape_html(m.group(1))}</code>"), s)

    def link(m: "re.Match[str]") -> str:
        url = m.group(2).strip()
        if not re.match(r"(?i)^(https?://|tg://|mailto:)", url):
            return keep(escape_html(m.group(1)))
        return keep(f'<a href="{html.escape(url, quote=True)}">{escape_html(m.group(1))}</a>')

    s = re.sub(r"\[([^\]\n]+)\]\(([^)\s]+)\)", link, s)
    s = escape_html(s)
    s = re.sub(r"\*\*(.+?)\*\*", r"<b>\1</b>", s)
    s = re.sub(r"__(.+?)__", r"<b>\1</b>", s)
    s = re.sub(r"(?<![\w*])\*(?![\s*])(.+?)(?<![\s*])\*(?![\w*])", r"<i>\1</i>", s)
    s = re.sub(r"(?<![\w_])_(?![\s_])(.+?)(?<![\s_])_(?![\w_])", r"<i>\1</i>", s)
    s = re.sub(r"~~(.+?)~~", r"<s>\1</s>", s)
    return re.sub(r"\x00(\d+)\x00", lambda m: stash[int(m.group(1))], s)


def md_to_telegram_html(md: str) -> str:
    """Markdown -> the HTML subset Telegram accepts. All user text is escaped; unknown syntax stays literal."""
    lines = (md or "").replace("\r\n", "\n").split("\n")
    out: List[str] = []
    i = 0
    while i < len(lines):
        ln = lines[i]
        m = re.match(r"^\s*(```|~~~)\s*([\w+#.-]*)\s*$", ln)
        if m:
            fence, lang = m.group(1), m.group(2)
            body: List[str] = []
            i += 1
            while i < len(lines) and not lines[i].strip().startswith(fence):
                body.append(lines[i])
                i += 1
            i += 1
            code = escape_html("\n".join(body))
            out.append(f'<pre><code class="language-{html.escape(lang)}">{code}</code></pre>' if lang else f"<pre>{code}</pre>")
            continue
        if re.match(r"^\s*\|.*\|\s*$", ln):
            rows: List[str] = []
            while i < len(lines) and re.match(r"^\s*\|.*\|\s*$", lines[i]):
                rows.append(lines[i])
                i += 1
            out.append(f"<pre>{escape_html(chr(10).join(rows))}</pre>")
            continue
        if re.match(r"^\s*>", ln):
            q: List[str] = []
            while i < len(lines) and re.match(r"^\s*>", lines[i]):
                q.append(_inline_html(re.sub(r"^\s*>\s?", "", lines[i])))
                i += 1
            out.append("<blockquote>" + "\n".join(q) + "</blockquote>")
            continue
        h = re.match(r"^\s{0,3}#{1,6}\s+(.*?)\s*#*\s*$", ln)
        if h:
            out.append(f"<b>{_inline_html(h.group(1))}</b>")
        elif re.match(r"^\s*(\*{3,}|-{3,}|_{3,})\s*$", ln):
            out.append("------")
        else:
            b = re.match(r"^(\s*)[-*+]\s+(.*)$", ln)
            out.append(f"{b.group(1)}• {_inline_html(b.group(2))}" if b else _inline_html(ln))
        i += 1
    return "\n".join(out)


def split_text(text: str, limit: int = 3500) -> List[str]:
    """Split on paragraph/line/word boundaries into pieces of at most ``limit`` chars; code fences stay balanced."""
    rest = (text or "").strip()
    pieces: List[str] = []
    while len(rest) > limit:
        cut = rest.rfind("\n\n", 0, limit)
        if cut < limit // 2:
            cut = rest.rfind("\n", 0, limit)
        if cut < limit // 2:
            cut = rest.rfind(" ", 0, limit)
        if cut <= 0:
            cut = limit
        piece, rest = rest[:cut].rstrip(), rest[cut:].lstrip("\n")
        if piece.count("```") % 2 == 1:
            piece += "\n```"
            rest = "```\n" + rest
        if piece:
            pieces.append(piece)
    if rest.strip():
        pieces.append(rest.strip())
    return pieces


# -- bot API client -----------------------------------------------------------

def _bot_id(settings: Any) -> str:
    return (settings.telegram_bot_token or "").split(":", 1)[0]


def _tg_http(svc: Any) -> HttpClient:
    h = getattr(svc, "_tg_http", None)
    if h is None:
        base = svc.http
        h = HttpClient(transport=base.transport, guard=base.guard, max_bytes=25_000_000, max_retries=0, timeout=65.0,
                       sleep=base.sleep)
        svc._tg_http = h
    return h


class TelegramAPI:
    """Bot API calls with the rate limits Telegram documents (30 msg/s overall, 1 msg/s per chat) and 429 retry."""

    NO_LIMIT = {"getUpdates", "getFile", "getMe", "answerCallbackQuery", "setWebhook", "deleteWebhook", "sendChatAction"}

    def __init__(self, svc: Any, token: str = "") -> None:
        self.svc = svc
        self.token = token or svc.settings.telegram_bot_token
        self.http = _tg_http(svc)
        rl = getattr(svc, "_tg_rl", None)
        if rl is None:
            rl = svc._tg_rl = RateLimiter()
        self.limiter: RateLimiter = rl

    def _scrub(self, text: str) -> str:
        return text.replace(self.token, "***") if self.token else text

    async def _sleep(self, secs: float) -> None:
        await self.svc.http.sleep(secs)

    async def _send(self, http_method: str, url: str, **kw: Any) -> httpx.Response:
        try:
            return await self.http.request(http_method, url, check=False, **kw)
        except ConnectorError as exc:
            raise ConnectorError(exc.kind, self._scrub(str(exc.args[0])), exc.status, exc.retry_after) from None

    async def call(self, method: str, payload: Optional[dict] = None, *, chat_id: Any = None,
                   files: Optional[dict] = None, retries: int = 3) -> Any:
        url = f"{TG_API}/bot{self.token}/{method}"
        kw: Dict[str, Any] = {}
        if files:
            req = httpx.Request("POST", url, data={k: str(v) for k, v in (payload or {}).items()}, files=files)
            req.read()
            kw = {"content": req.content, "headers": {"Content-Type": req.headers["content-type"]}}
        else:
            kw = {"json": payload or {}}
        attempt = 0
        while True:
            if method not in self.NO_LIMIT:
                await self.limiter.wait("tg:global", GLOBAL_RPS)
                if chat_id is not None:
                    await self.limiter.wait(f"tg:chat:{chat_id}", CHAT_RPS)
            resp = await self._send("POST", url, **kw)
            try:
                body = resp.json()
            except ValueError:
                body = {}
            if body.get("ok"):
                return body.get("result")
            code = int(body.get("error_code") or resp.status_code)
            desc = self._scrub(str(body.get("description") or f"HTTP {resp.status_code}"))[:300]
            if code == 429:
                ra = float((body.get("parameters") or {}).get("retry_after") or resp.headers.get("retry-after") or 1)
                if attempt < retries:
                    attempt += 1
                    await self._sleep(min(ra, 30.0))
                    continue
                raise ConnectorError("rate_limit", desc, 429, ra)
            raise ConnectorError(kind_for_status(code), desc, code)

    async def download(self, file_path: str) -> bytes:
        url = f"{TG_API}/file/bot{self.token}/{file_path}"
        resp = await self._send("GET", url)
        if resp.status_code >= 400:
            raise ConnectorError(kind_for_status(resp.status_code), f"file download failed (HTTP {resp.status_code})", resp.status_code)
        return resp.content

    # high level
    async def send_plain(self, chat_id: Any, text: str, reply_markup: Optional[dict] = None) -> int:
        payload: Dict[str, Any] = {"chat_id": chat_id, "text": text[:TG_MAX] or "…", "disable_web_page_preview": True}
        if reply_markup:
            payload["reply_markup"] = reply_markup
        res = await self.call("sendMessage", payload, chat_id=chat_id)
        return int(res["message_id"])

    async def send_text(self, chat_id: Any, text: str, reply_markup: Optional[dict] = None, markdown: bool = True) -> List[int]:
        """Send (possibly long) text, split under 4096 chars; Markdown is converted to Telegram HTML, plain on failure."""
        ids: List[int] = []
        chunks = split_text(text, 3500) or [""]
        for n, chunk in enumerate(chunks):
            markup = reply_markup if n == len(chunks) - 1 else None
            if markdown:
                h = md_to_telegram_html(chunk)
                if len(h) <= TG_MAX:
                    payload: Dict[str, Any] = {"chat_id": chat_id, "text": h or "…", "parse_mode": "HTML",
                                               "disable_web_page_preview": True}
                    if markup:
                        payload["reply_markup"] = markup
                    try:
                        res = await self.call("sendMessage", payload, chat_id=chat_id)
                        ids.append(int(res["message_id"]))
                        continue
                    except ConnectorError as exc:
                        if exc.kind != "bad_request":
                            raise
            parts = split_text(chunk, 4000) or [""]
            for k, part in enumerate(parts):
                ids.append(await self.send_plain(chat_id, part, markup if k == len(parts) - 1 else None))
        return ids

    async def edit(self, chat_id: Any, message_id: int, text: str, markdown: bool = False,
                   reply_markup: Optional[dict] = None) -> None:
        payload: Dict[str, Any] = {"chat_id": chat_id, "message_id": message_id, "disable_web_page_preview": True}
        if reply_markup is not None:
            payload["reply_markup"] = reply_markup
        attempts: List[Tuple[str, Optional[str]]] = []
        if markdown:
            h = md_to_telegram_html(text)
            if len(h) <= TG_MAX:
                attempts.append((h, "HTML"))
        attempts.append((text[:TG_MAX] or "…", None))
        for body, mode in attempts:
            p = {**payload, "text": body, **({"parse_mode": mode} if mode else {})}
            try:
                await self.call("editMessageText", p, chat_id=chat_id)
                return
            except ConnectorError as exc:
                if _NOT_MODIFIED in str(exc).lower():
                    return
                if exc.kind != "bad_request" or mode is None:
                    raise


async def _bot_username(svc: Any) -> str:
    name = (svc.settings.telegram_bot_username or "").lstrip("@")
    if name:
        return name
    cached = getattr(svc, "_tg_username", "")
    if cached:
        return cached
    me = await TelegramAPI(svc).call("getMe")
    svc._tg_username = (me or {}).get("username", "")
    return svc._tg_username


# -- linking ------------------------------------------------------------------

def _link_id(svc: Any, chat_id: Any) -> str:
    return f"{_bot_id(svc.settings)}:{chat_id}"


async def _link_for_chat(svc: Any, chat_id: Any) -> Optional[dict]:
    return await svc.db.telegram_links.find_one({"_id": _link_id(svc, chat_id)})


async def _links_for_user(svc: Any, user_id: str) -> List[dict]:
    return await svc.db.telegram_links.find({"user_id": user_id}).to_list(50)


def _code_id(code: str) -> str:
    return hashlib.sha256(code.encode()).hexdigest()


async def create_link_code(svc: Any, user_id: str) -> str:
    """One active, single-use code per user (a new one replaces the old)."""
    await svc.db.telegram_codes.delete_many({"user_id": user_id})
    code = secrets.token_urlsafe(12)
    await svc.db.telegram_codes.insert_one({"_id": _code_id(code), "user_id": user_id,
                                            "created_at": datetime.now(timezone.utc)})
    return code


async def _peek_code(svc: Any, code: str) -> Optional[str]:
    doc = await svc.db.telegram_codes.find_one({"_id": _code_id(code)})
    return _code_user(doc)


def _code_user(doc: Optional[dict]) -> Optional[str]:
    if not doc:
        return None
    created = doc.get("created_at")
    if isinstance(created, datetime):
        if created.tzinfo is None:
            created = created.replace(tzinfo=timezone.utc)
        if datetime.now(timezone.utc) - created > timedelta(seconds=LINK_TTL_SEC):
            return None
    return doc["user_id"]


async def _consume_code(svc: Any, code: str) -> Optional[str]:
    """Atomically use up a code (single use). Returns the owning user id or None."""
    doc = await svc.db.telegram_codes.find_one_and_delete({"_id": _code_id(code)})
    return _code_user(doc)


async def _tg_start_link(svc: Any, user_id: str, body: dict) -> dict:
    code = await create_link_code(svc, user_id)
    username = await _bot_username(svc)
    if not username:
        raise ConnectorError("bad_request", "TELEGRAM_BOT_USERNAME is not configured")
    link = f"https://t.me/{username}?start={code}"
    return {"deep_link": link, "qr_data": link, "code": code, "expires_in": LINK_TTL_SEC, "bot_username": username,
            "instructions": "Open the link in Telegram and press Start."}


async def _tg_on_disconnect(conn: Connection, svc: Any) -> None:
    await svc.db.telegram_links.delete_many({"connection_id": conn.id, "user_id": conn.user_id})


async def _tg_health(conn: Connection, ctx: Any) -> None:
    await TelegramAPI(ctx.svc).call("getMe")


def _chat_label(chat: dict, frm: dict) -> str:
    name = (frm.get("username") and "@" + frm["username"]) or frm.get("first_name") or chat.get("title") or "chat"
    return f"{name} · {chat.get('id')}"


# -- update dispatch ----------------------------------------------------------

def _spawn(svc: Any, coro: Awaitable[Any]) -> "asyncio.Task":
    tasks = getattr(svc, "_tg_tasks", None)
    if tasks is None:
        tasks = svc._tg_tasks = set()
    task = asyncio.ensure_future(coro)
    tasks.add(task)
    task.add_done_callback(tasks.discard)
    return task


async def drain(svc: Any) -> None:
    """Wait for in-flight Telegram handlers (tests, graceful stop)."""
    while getattr(svc, "_tg_tasks", None):
        await asyncio.gather(*list(svc._tg_tasks), return_exceptions=True)


async def dispatch_update(svc: Any, update: dict) -> str:
    """Replay-protect (by update_id) then handle the update in the background. Returns 'duplicate' or 'accepted'."""
    uid = update.get("update_id")
    if isinstance(uid, int) and not await _claim(svc.db, "telegram_updates", f"{_bot_id(svc.settings)}:{uid}"):
        return "duplicate"
    _spawn(svc, _safe_handle(svc, update))
    return "accepted"


async def _safe_handle(svc: Any, update: dict) -> None:
    try:
        api = TelegramAPI(svc)
        if isinstance(update.get("callback_query"), dict):
            await _on_callback(svc, api, update["callback_query"])
        elif isinstance(update.get("message"), dict):
            await _on_message(svc, api, update["message"])
    except asyncio.CancelledError:
        raise
    except Exception:
        logger.exception("telegram update handling failed")


def _parse_command(text: str) -> Tuple[str, str, str]:
    """('start', 'arg', 'bot') for '/start@bot arg'; ('', text, '') for plain text."""
    if not text.startswith("/"):
        return "", text, ""
    first, _, rest = text.partition(" ")
    cmd, _, target = first[1:].partition("@")
    return cmd.lower(), rest.strip(), target.lower()


async def _on_message(svc: Any, api: TelegramAPI, msg: dict) -> None:
    chat = msg.get("chat") or {}
    chat_id = chat.get("id")
    frm = msg.get("from") or {}
    if chat_id is None or frm.get("is_bot"):
        return
    group = chat.get("type") in ("group", "supergroup")
    text = (msg.get("text") or msg.get("caption") or "").strip()
    cmd, arg, target = _parse_command(text)
    username = (svc.settings.telegram_bot_username or getattr(svc, "_tg_username", "") or "").lstrip("@").lower()
    if target and username and target != username:
        return  # a command addressed to another bot in this group

    if cmd == "start":
        await _cmd_start(svc, api, chat, frm, arg)
        return
    link = await _link_for_chat(svc, chat_id)
    conn = await svc.store.get(link["user_id"], link["connection_id"]) if link else None
    if link and conn is None:  # connection was deleted in the web UI
        await svc.db.telegram_links.delete_one({"_id": link["_id"]})
        link = None
    if link is None:
        await api.send_plain(chat_id, HELP_TEXT if cmd == "help" else LINK_PROMPT)
        return
    if group and frm.get("id") != link.get("tg_user_id"):
        return  # only the member who linked the group may drive it
    if conn is not None and conn.status == "disabled":
        await api.send_plain(chat_id, "The Telegram connection is turned off in Lumia.")
        return
    user_id = link["user_id"]

    mentioned = False
    if group and not cmd:
        if not username:
            try:
                username = (await _bot_username(svc)).lower()
            except ConnectorError:
                username = ""
        reply_to = (msg.get("reply_to_message") or {}).get("from") or {}
        mentioned = bool(username and f"@{username}" in text.lower()) or (
            bool(reply_to.get("is_bot")) and str(reply_to.get("id")) == _bot_id(svc.settings))
        if not mentioned:
            return
        if username:
            text = re.sub(f"(?i)@{re.escape(username)}", "", text).strip()

    await emit_trigger(svc, user_id, "telegram", "message",
                       {"chat_id": chat_id, "message_id": msg.get("message_id"), "text": text, "command": cmd,
                        "args": arg, "from": {"id": frm.get("id"), "username": frm.get("username")}},
                       link["connection_id"])

    if cmd == "unlink":
        await svc.disconnect(user_id, link["connection_id"])
        await svc.db.telegram_links.delete_one({"_id": link["_id"]})
        await api.send_plain(chat_id, "Unlinked. This chat can no longer talk to your Lumia account.")
        return
    if cmd == "help":
        await api.send_plain(chat_id, HELP_TEXT)
        return
    if cmd == "new":
        ctx = _svc_ctx(svc)
        if ctx is None:
            await api.send_plain(chat_id, "Lumia is still starting up, try again in a moment.")
            return
        await _new_session(ctx, link)
        await api.send_plain(chat_id, "Started a fresh conversation.")
        return
    if cmd == "stop":
        ctx = _svc_ctx(svc)
        sess = await ctx.session_store.get(link.get("session_id") or "", user_id) if ctx and link.get("session_id") else None
        if sess is not None and sess.lock.locked():
            sess.cancel_event.set()
            await api.send_plain(chat_id, "Stopping.")
        else:
            await api.send_plain(chat_id, "Nothing is running.")
        return
    if cmd:
        await api.send_plain(chat_id, "Unknown command.\n\n" + HELP_TEXT)
        return

    voice = msg.get("voice") or msg.get("audio")
    if voice:
        await _handle_voice(svc, api, link, chat_id, voice)
        return
    if not text:
        await api.send_plain(chat_id, "I can read text and voice notes here. Photos and files are not supported yet.")
        return
    await _run_agent(svc, api, link, chat_id, text, voice=False)


async def _cmd_start(svc: Any, api: TelegramAPI, chat: dict, frm: dict, code: str) -> None:
    chat_id = chat["id"]
    link = await _link_for_chat(svc, chat_id)
    if not code:
        if link and await svc.store.get(link["user_id"], link["connection_id"]):
            await api.send_plain(chat_id, "This chat is linked to your Lumia account. Just say something.\n\n" + HELP_TEXT)
        else:
            await api.send_plain(chat_id, LINK_PROMPT)
        return
    user_id = await _peek_code(svc, code)
    if user_id is None:
        await api.send_plain(chat_id, "That link code is invalid or has expired. Generate a new one in Lumia.")
        return
    if link and link["user_id"] != user_id and await svc.store.get(link["user_id"], link["connection_id"]):
        await api.send_plain(chat_id, "This chat is already linked to another Lumia account. Send /unlink from "
                                      "that account's chat first.")
        return
    if await _consume_code(svc, code) != user_id:
        await api.send_plain(chat_id, "That link code was already used. Generate a new one in Lumia.")
        return
    conn = await svc.store.create(
        user_id, "telegram", _chat_label(chat, frm), {"type": "bot"},
        config={"chat_id": chat_id, "chat_type": chat.get("type", "private"), "bot_id": _bot_id(svc.settings),
                "username": frm.get("username", "")})
    doc = {"user_id": user_id, "chat_id": chat_id, "chat_type": chat.get("type", "private"), "tg_user_id": frm.get("id"),
           "connection_id": conn.id, "username": frm.get("username", ""), "linked_at": now_iso(),
           "session_id": (link or {}).get("session_id", "") if link and link["user_id"] == user_id else ""}
    await svc.db.telegram_links.update_one({"_id": _link_id(svc, chat_id)}, {"$set": doc}, upsert=True)
    await api.send_plain(chat_id, "Linked! You can chat with Lumia here now.\n\n" + HELP_TEXT)


# -- agent turns --------------------------------------------------------------

async def _new_session(ctx: Any, link: dict) -> Any:
    session = await ctx.session_store.create("assistant", user_id=link["user_id"],
                                             meta={"channel": "telegram", "chat_id": link["chat_id"]})
    await ctx.db.telegram_links.update_one({"_id": link["_id"]}, {"$set": {"session_id": session.id}})
    link["session_id"] = session.id
    return session


async def _session_for(ctx: Any, link: dict) -> Any:
    sid = link.get("session_id")
    if sid:
        session = await ctx.session_store.get(sid, link["user_id"])
        if session is not None:
            return session
    return await _new_session(ctx, link)


def approval_keyboard(approval_id: str) -> dict:
    return {"inline_keyboard": [[{"text": "Approve", "callback_data": f"ap:{approval_id}:a"},
                                 {"text": "Deny", "callback_data": f"ap:{approval_id}:d"},
                                 {"text": "Always", "callback_data": f"ap:{approval_id}:y"}]]}


def _approval_text(tool: str, preview: str, risk: str, tainted: bool) -> str:
    head = f"Lumia wants to run: {tool}" + (f" [{risk}]" if risk else "")
    note = "\n\nThis was triggered after reading untrusted content, so check it carefully." if tainted else ""
    return f"{head}\n\n{_trunc(preview or '', 900)}{note}"


async def telegram_request_approval(svc: Any, user_id: str, approval_id: str, tool: str, preview: str = "",
                                    risk: str = "", tainted: bool = False, chat_id: Any = None) -> List[Tuple[Any, int]]:
    """Send an approval card (Approve / Deny / Always) to the user's linked chats (or only ``chat_id``).

    The button callback runs ``ctx.approvals.decide(user_id, approval_id, decision)`` for the chat's bound user.
    Returns [(chat_id, message_id)]. Sending is idempotent per (approval, chat)."""
    if not svc.settings.telegram_bot_token:
        return []
    sent_set = svc.__dict__.setdefault("_tg_sent_approvals", set())
    api = TelegramAPI(svc)
    out: List[Tuple[Any, int]] = []
    links = [l for l in await _links_for_user(svc, user_id) if chat_id is None or l["chat_id"] == chat_id]
    for l in links:
        key = (approval_id, l["chat_id"])
        if key in sent_set:
            continue
        sent_set.add(key)
        try:
            mid = await api.send_plain(l["chat_id"], _approval_text(tool, preview, risk, tainted),
                                       approval_keyboard(approval_id))
        except ConnectorError:
            logger.warning("could not send approval card to telegram chat", exc_info=True)
            continue
        out.append((l["chat_id"], mid))
        svc.__dict__.setdefault("_tg_approval_msgs", {}).setdefault(approval_id, []).append((l["chat_id"], mid, _approval_text(tool, preview, risk, tainted)))
    return out


async def _on_callback(svc: Any, api: TelegramAPI, cq: dict) -> None:
    cq_id = cq.get("id")
    msg = cq.get("message") or {}
    chat = msg.get("chat") or {}
    frm = cq.get("from") or {}
    data = str(cq.get("data") or "")

    async def answer(text: str, alert: bool = False) -> None:
        try:
            await api.call("answerCallbackQuery", {"callback_query_id": cq_id, "text": text[:190], "show_alert": alert})
        except ConnectorError:
            logger.debug("answerCallbackQuery failed", exc_info=True)

    link = await _link_for_chat(svc, chat.get("id")) if chat.get("id") is not None else None
    if link is None:
        await answer("This chat is not linked to a Lumia account.", True)
        return
    if chat.get("type") in ("group", "supergroup") and frm.get("id") != link.get("tg_user_id"):
        await answer("Only the member who linked this chat can use these buttons.", True)
        return
    user_id = link["user_id"]
    m = re.match(r"^ap:([A-Za-z0-9_-]{1,64}):([ady])$", data)
    if not m:
        await emit_trigger(svc, user_id, "telegram", "button", {"chat_id": chat.get("id"), "data": data,
                                                               "message_id": msg.get("message_id")}, link["connection_id"])
        await answer("")
        return
    approval_id, code = m.group(1), m.group(2)
    decision = {"a": "approve", "d": "deny", "y": "always"}[code]
    ctx = _svc_ctx(svc)
    decide = getattr(getattr(ctx, "approvals", None), "decide", None)
    if decide is None:
        await answer("Approvals are not available right now.", True)
        return
    res = await decide(user_id, approval_id, decision)
    if not res:
        await answer("That request was already answered, expired, or is not yours.", True)
        with _suppress():
            await api.call("editMessageReplyMarkup", {"chat_id": chat["id"], "message_id": msg.get("message_id"),
                                                      "reply_markup": {"inline_keyboard": []}})
        return
    verdict = {"approve": "Approved", "deny": "Denied", "always": "Approved (always for this tool)"}[decision]
    await answer(verdict)
    with _suppress():
        await api.edit(chat["id"], msg["message_id"], f"{msg.get('text', '')}\n\nDecision: {verdict}", reply_markup={"inline_keyboard": []})


class _suppress:
    """contextmanager-ish: swallow ConnectorError (best-effort UI edits)."""

    def __enter__(self) -> None:
        return None

    def __exit__(self, et: Any, ev: Any, tb: Any) -> bool:
        return et is not None and issubclass(et, ConnectorError)


async def _handle_voice(svc: Any, api: TelegramAPI, link: dict, chat_id: Any, voice: dict) -> None:
    ctx = _svc_ctx(svc)
    if ctx is None:
        await api.send_plain(chat_id, "Lumia is still starting up, try again in a moment.")
        return
    if int(voice.get("file_size") or 0) > 20_000_000:
        await api.send_plain(chat_id, "That voice note is too large for me to download.")
        return
    try:
        info = await api.call("getFile", {"file_id": voice["file_id"]})
        data = await api.download(info["file_path"])
        whisper = await ctx.whisper_for(link["user_id"])
        transcript = (await whisper.transcribe(data, filename="voice.ogg", content_type=voice.get("mime_type") or "audio/ogg")).strip()
    except Exception as exc:
        logger.warning("voice note failed: %s", exc)
        await api.send_plain(chat_id, "I couldn't transcribe that voice note. Try again or send text.")
        return
    if not transcript:
        await api.send_plain(chat_id, "I couldn't hear anything in that voice note.")
        return
    await _run_agent(svc, api, link, chat_id, transcript, voice=True)


async def _ogg_opus(audio: bytes) -> Optional[bytes]:
    if not shutil.which("ffmpeg"):
        return None
    try:
        proc = await asyncio.create_subprocess_exec(
            "ffmpeg", "-loglevel", "error", "-i", "pipe:0", "-c:a", "libopus", "-b:a", "32k", "-f", "ogg", "pipe:1",
            stdin=asyncio.subprocess.PIPE, stdout=asyncio.subprocess.PIPE, stderr=asyncio.subprocess.DEVNULL)
        out, _ = await asyncio.wait_for(proc.communicate(audio), 30)
        return out if proc.returncode == 0 and out else None
    except Exception:
        return None


async def _send_voice_reply(svc: Any, api: TelegramAPI, ctx: Any, user_id: str, chat_id: Any, text: str) -> None:
    speech = getattr(ctx, "speech", None)
    if speech is None or not text.strip():
        return
    try:
        from runtime.speech import prepare_speech
        spoken = prepare_speech(text)[:900]
        stored = (await ctx.user_keys.get(user_id)) if getattr(ctx, "user_keys", None) else {"providers": {}, "audio_selection": {}}
        provs = stored.get("providers") or {}
        sel = stored.get("audio_selection") or {}
        audio, mime, _ = await speech.synthesize(
            spoken, "", groq_key=str((provs.get("groq") or {}).get("api_key") or ""),
            tts_provider=sel.get("tts_provider") or "auto", tts_model=sel.get("tts_model") or "auto",
            google_key=str((provs.get("google") or {}).get("api_key") or ""),
            nvidia_key=str((provs.get("nvidia") or {}).get("api_key") or ""))
        ogg = await _ogg_opus(audio)
        if ogg:
            await api.call("sendVoice", {"chat_id": chat_id}, chat_id=chat_id, files={"voice": ("reply.ogg", ogg, "audio/ogg")})
        elif "mpeg" in mime or "mp3" in mime:
            await api.call("sendAudio", {"chat_id": chat_id}, chat_id=chat_id, files={"audio": ("reply.mp3", audio, "audio/mpeg")})
    except Exception:
        logger.info("voice reply skipped", exc_info=True)


async def _run_agent(svc: Any, api: TelegramAPI, link: dict, chat_id: Any, text: str, voice: bool) -> None:
    ctx = _svc_ctx(svc)
    user_id = link["user_id"]
    if ctx is None:
        await api.send_plain(chat_id, "Lumia is still starting up, try again in a moment.")
        return
    app_def = ctx.app_registry.get("assistant")
    if app_def is None:
        await api.send_plain(chat_id, "The assistant is not available.")
        return
    session = await _session_for(ctx, link)
    if session.lock.locked():
        await api.send_plain(chat_id, "I'm still working on your previous message. Send /stop to cancel it.")
        return
    try:  # same per-user AI rate limit as the web API
        from api.auth import _limiter
        _limiter.check(f"ai:{user_id}", ctx.settings.ai_rate_per_min)
    except HTTPException:
        await api.send_plain(chat_id, "You're sending messages too fast. Give me a moment.")
        return
    from api.sessions import run_turn

    if voice:
        await api.send_plain(chat_id, f"Heard: {_trunc(text, 300)}")
    mid = await api.send_plain(chat_id, "…")
    buf = ""
    shown = "…"
    last_edit = 0.0
    errors: List[str] = []
    try:
        async for ev in run_turn(ctx, session, app_def, text, voice):
            t = ev.get("type")
            visible = ""
            if t == "text_delta":
                buf += ev.get("text", "")
                visible = buf
            elif t == "tool_call_start" and not buf.strip():
                visible = f"Working: {ev.get('name', 'tool')}…"
            elif t == "approval_required":
                await telegram_request_approval(svc, user_id, ev["approval_id"], ev.get("tool", ""), ev.get("preview", ""),
                                                ev.get("risk", ""), bool(ev.get("tainted")), chat_id=chat_id)
                continue
            elif t == "approval_resolved":
                await _mark_resolved(api, svc, ev)
                continue
            elif t == "error":
                errors.append(str(ev.get("message", "error")))
                continue
            else:
                continue
            visible = visible.strip()[:TG_MAX - 96]
            if visible and visible != shown and _now() - last_edit >= EDIT_INTERVAL:
                with _suppress():
                    await api.edit(chat_id, mid, visible)
                    shown, last_edit = visible, _now()
    except Exception:
        logger.exception("telegram agent turn failed")
        errors.append("internal error")
    final = buf.strip() or ("Sorry, something went wrong." if errors else "(no reply)")
    chunks = split_text(final, 3500) or [final]
    try:
        await api.edit(chat_id, mid, chunks[0], markdown=True)
        for extra in chunks[1:]:
            await api.send_text(chat_id, extra)
    except ConnectorError:
        logger.warning("could not deliver final telegram reply", exc_info=True)
    if voice and not errors:
        await _send_voice_reply(svc, api, ctx, user_id, chat_id, final)


async def _mark_resolved(api: TelegramAPI, svc: Any, ev: dict) -> None:
    status = ev.get("status", "")
    for chat_id, mid, text in svc.__dict__.get("_tg_approval_msgs", {}).pop(ev.get("approval_id", ""), []):
        with _suppress():
            await api.edit(chat_id, mid, f"{text}\n\nResult: {status}", reply_markup={"inline_keyboard": []})


# -- notifications ------------------------------------------------------------

async def _notify_sink(svc: Any, user_id: str, doc: dict) -> None:
    if not svc.settings.telegram_bot_token:
        return
    kind = doc.get("kind", "")
    if kind == "approval_required":
        info: Any = {}
        try:
            info = json.loads(doc.get("body") or "{}")
        except ValueError:
            pass
        aid = (info.get("approval_id") if isinstance(info, dict) else "") or ""
        if aid:
            await telegram_request_approval(svc, user_id, aid, info.get("tool", doc.get("title", "")),
                                            info.get("preview", ""), info.get("risk", ""))
            return
    api = TelegramAPI(svc)
    for l in await _links_for_user(svc, user_id):
        conn = await svc.store.get(user_id, l["connection_id"])
        if conn is None or conn.status != "active" or conn.config.get("notify") is False:
            continue
        text = doc.get("title", "")
        if doc.get("body"):
            text += f"\n{_trunc(str(doc['body']), 600)}"
        link_ = doc.get("link") or ""
        if link_:
            text += "\n" + (svc.settings.public_base_url.rstrip("/") + link_ if link_.startswith("/") else link_)
        try:
            await api.send_text(l["chat_id"], text, markdown=False)
        except ConnectorError:
            logger.warning("telegram notification failed", exc_info=True)


def install_notifier(svc: Any) -> None:
    """Forward in-app notifications (needs_reauth, automation failures, approvals) to Telegram. Idempotent."""
    if getattr(svc, "_tg_sink", False):
        return
    svc._tg_sink = True

    async def sink(user_id: str, doc: dict) -> None:
        await _notify_sink(svc, user_id, doc)

    svc.notifier.add_sink(sink)


# -- tools --------------------------------------------------------------------

def _chat_of(conn: Connection) -> Any:
    chat_id = conn.config.get("chat_id")
    if chat_id is None:
        raise ConnectorError("bad_request", "this Telegram connection has no linked chat")
    return chat_id


def _check_url(url: Any) -> str:
    if not isinstance(url, str) or urlparse(url).scheme not in ("https", "http"):
        raise ConnectorError("bad_request", "url must be an http(s) URL")
    return url


async def _tool_send_message(conn: Connection, args: dict, ctx: Any) -> dict:
    api = TelegramAPI(ctx.svc)
    text = str(args.get("text") or "").strip()
    if not text:
        raise ConnectorError("bad_request", "text is empty")
    ids = await api.send_text(_chat_of(conn), text, markdown=args.get("format", "markdown") != "plain")
    return {"sent": True, "message_ids": ids}


async def _send_media(conn: Connection, args: dict, ctx: Any, method: str, field: str) -> dict:
    api = TelegramAPI(ctx.svc)
    chat_id = _chat_of(conn)
    payload: Dict[str, Any] = {"chat_id": chat_id, field: _check_url(args.get("url"))}
    cap = str(args.get("caption") or "")
    if cap:
        payload["caption"] = md_to_telegram_html(cap)[:1024]
        payload["parse_mode"] = "HTML"
    try:
        res = await api.call(method, payload, chat_id=chat_id)
    except ConnectorError as exc:
        if exc.kind != "bad_request" or not cap:
            raise
        payload.update(caption=cap[:1024])
        payload.pop("parse_mode", None)
        res = await api.call(method, payload, chat_id=chat_id)
    return {"sent": True, "message_id": (res or {}).get("message_id")}


async def _tool_send_photo(conn: Connection, args: dict, ctx: Any) -> dict:
    return await _send_media(conn, args, ctx, "sendPhoto", "photo")


async def _tool_send_document(conn: Connection, args: dict, ctx: Any) -> dict:
    return await _send_media(conn, args, ctx, "sendDocument", "document")


def _telegram_def() -> ConnectorDef:
    return ConnectorDef(
        id="telegram", name="Telegram", category="Communication", icon="telegram", auth_type="bot",
        description="Chat with Lumia from Telegram: messages, voice notes, approvals by button and notifications.",
        scopes=["Read messages you send to the Lumia bot in linked chats", "Send messages, photos and files to the linked chat"],
        configured=lambda s: bool(s.telegram_bot_token),
        start_link=_tg_start_link, on_disconnect=_tg_on_disconnect, health=_tg_health, max_rps=5.0,
        tools=[
            ToolSpec("send_message", "Send a message to the user's linked Telegram chat. Markdown is supported.",
                     {"type": "object", "properties": {"text": {"type": "string"},
                                                       "format": {"type": "string", "enum": ["markdown", "plain"]}},
                      "required": ["text"]}, _tool_send_message, risk="write",
                     preview=lambda a: f"Send Telegram message: {_trunc(str(a.get('text', '')), 120)}"),
            ToolSpec("send_photo", "Send a photo (by public image URL) to the user's linked Telegram chat.",
                     {"type": "object", "properties": {"url": {"type": "string"}, "caption": {"type": "string"}},
                      "required": ["url"]}, _tool_send_photo, risk="write",
                     preview=lambda a: f"Send Telegram photo {_trunc(str(a.get('url', '')), 100)}"),
            ToolSpec("send_document", "Send a file (by public URL) to the user's linked Telegram chat.",
                     {"type": "object", "properties": {"url": {"type": "string"}, "caption": {"type": "string"}},
                      "required": ["url"]}, _tool_send_document, risk="write",
                     preview=lambda a: f"Send Telegram file {_trunc(str(a.get('url', '')), 100)}"),
        ],
        triggers=[
            TriggerSpec("message", "Telegram message", "A message (or command) arrives in a linked chat.", kind="webhook",
                        config_schema={"type": "object", "properties": {"command": {"type": "string"},
                                                                         "contains": {"type": "string"}}},
                        output_schema={"type": "object", "properties": {"chat_id": {"type": "integer"}, "text": {"type": "string"},
                                                                         "command": {"type": "string"}, "args": {"type": "string"}}}),
            TriggerSpec("button", "Telegram button pressed", "An inline button (not an approval) is pressed.", kind="webhook",
                        output_schema={"type": "object", "properties": {"chat_id": {"type": "integer"}, "data": {"type": "string"}}}),
        ],
    )


# -- inbound routes + workers -------------------------------------------------

@router.post("/hooks/telegram/{bot_id}")
async def telegram_hook(bot_id: str, request: Request) -> dict:
    ctx = request.app.state.ctx
    svc = get_service(ctx)
    s = svc.settings
    if not s.telegram_bot_token or bot_id != _bot_id(s):
        raise HTTPException(404, "Unknown bot")
    secret = s.telegram_webhook_secret or ""
    got = request.headers.get("x-telegram-bot-api-secret-token", "")
    if not secret or not hmac.compare_digest(got.encode(), secret.encode()):
        raise HTTPException(401, "Bad secret token")
    body = await _read_body(request)
    try:
        update = json.loads(body or b"{}")
    except ValueError:
        raise HTTPException(400, "Invalid JSON")
    if not isinstance(update, dict):
        raise HTTPException(400, "Expected a JSON object")
    if _svc_ctx(svc) is None:
        svc.ctx = ctx
    await dispatch_update(svc, update)
    return {"ok": True}


async def poll_once(svc: Any, api: Optional[TelegramAPI] = None, timeout: int = 25) -> int:
    """One getUpdates round; offsets persist in ``trigger_cursors``. Updates are handled in background tasks so a turn
    waiting for an approval button never blocks the poller."""
    api = api or TelegramAPI(svc)
    cid = f"telegram:{_bot_id(svc.settings)}"
    cur = await svc.db.trigger_cursors.find_one({"_id": cid}) or {}
    offset = int(cur.get("offset") or 0)
    payload: Dict[str, Any] = {"timeout": timeout, "allowed_updates": ["message", "callback_query"]}
    if offset:
        payload["offset"] = offset
    updates = await api.call("getUpdates", payload) or []
    top = offset
    for u in updates:
        await dispatch_update(svc, u)
        top = max(top, int(u.get("update_id", 0)) + 1)
    if top != offset:
        await svc.db.trigger_cursors.update_one({"_id": cid}, {"$set": {"offset": top, "updated_at": now_iso()}}, upsert=True)
    return len(updates)


async def telegram_poll_worker(svc: Any) -> None:
    s = svc.settings
    if not s.telegram_bot_token or (s.telegram_mode or "").lower() != "polling":
        return
    api = TelegramAPI(svc)
    try:
        await api.call("deleteWebhook", {"drop_pending_updates": False})
    except ConnectorError:
        logger.warning("telegram deleteWebhook failed", exc_info=True)
    delay = 1.0
    while True:
        try:
            await poll_once(svc, api)
            delay = 1.0
        except asyncio.CancelledError:
            raise
        except ConnectorError as exc:
            logger.warning("telegram polling error: %s", exc)
            await asyncio.sleep(60 if exc.kind == "auth" else delay)
            delay = min(delay * 2, 30.0)


async def _set_webhook(svc: Any) -> None:
    s = svc.settings
    base = (s.public_base_url or "").rstrip("/")
    if not (s.telegram_bot_token and s.telegram_webhook_secret and base.startswith("https://")):
        return
    try:
        await TelegramAPI(svc).call("setWebhook", {"url": f"{base}/api/hooks/telegram/{_bot_id(s)}",
                                                    "secret_token": s.telegram_webhook_secret,
                                                    "allowed_updates": ["message", "callback_query"]})
    except Exception:
        logger.warning("telegram setWebhook failed", exc_info=True)


# ═════════════════════════════════════════════════════════════════════════════
# Notion (§7.2)
# ═════════════════════════════════════════════════════════════════════════════

NOTION_VERSION = "2025-09-03"  # pinned in ONE place
NOTION_API = "https://api.notion.com/v1"
NOTION_RPS = 3.0
RICH_TEXT_MAX = 2000
BLOCKS_PER_REQUEST = 100
MAX_CHILD_DEPTH = 3

NOTION_LANGUAGES = {
    "abap", "abc", "agda", "arduino", "ascii art", "assembly", "bash", "basic", "bnf", "c", "c#", "c++", "clojure",
    "coffeescript", "coq", "css", "dart", "dhall", "diff", "docker", "ebnf", "elixir", "elm", "erlang", "f#", "flow",
    "fortran", "gherkin", "glsl", "go", "graphql", "groovy", "haskell", "hcl", "html", "idris", "java", "javascript",
    "json", "julia", "kotlin", "latex", "less", "lisp", "livescript", "llvm ir", "lua", "makefile", "markdown",
    "markup", "matlab", "mathematica", "mermaid", "nix", "notion formula", "objective-c", "ocaml", "pascal", "perl",
    "php", "plain text", "powershell", "prolog", "protobuf", "purescript", "python", "r", "racket", "reason", "ruby",
    "rust", "sass", "scala", "scheme", "scss", "shell", "smalltalk", "solidity", "sql", "swift", "toml", "typescript",
    "vb.net", "verilog", "vhdl", "visual basic", "webassembly", "xml", "yaml", "java/c/c++/c#",
}
_LANG_ALIAS = {"js": "javascript", "ts": "typescript", "py": "python", "sh": "shell", "zsh": "shell", "yml": "yaml",
               "rb": "ruby", "cs": "c#", "cpp": "c++", "rs": "rust", "golang": "go", "text": "plain text", "txt": "plain text",
               "": "plain text", "dockerfile": "docker", "tsx": "typescript", "jsx": "javascript", "md": "markdown"}
_CALLOUT = {"NOTE": "ℹ️", "INFO": "ℹ️", "TIP": "\U0001F4A1", "IMPORTANT": "❗",
            "WARNING": "⚠️", "CAUTION": "\U0001F6D1"}
_CALLOUT_REV = {"ℹ️": "NOTE", "\U0001F4A1": "TIP", "❗": "IMPORTANT", "⚠️": "WARNING",
                "\U0001F6D1": "CAUTION"}

_PUNCT = set("\\`*_{}[]()#+-.!~>|<")


# -- inline <-> rich text -----------------------------------------------------

def _rt_item(text: str, ann: frozenset, link: Optional[str]) -> dict:
    item: Dict[str, Any] = {"type": "text", "text": {"content": text}}
    if link:
        item["text"]["link"] = {"url": link}
    flags = {k: True for k in ("bold", "italic", "strikethrough", "code") if k in ann}
    if flags:
        item["annotations"] = flags
    return item


def _close(s: str, start: int, marker: str) -> int:
    """Index of the closing ``marker`` in s (skipping escapes and code spans), or -1."""
    j = start
    n = len(s)
    while j < n:
        c = s[j]
        if c == "\\":
            j += 2
            continue
        if c == "`":
            k = s.find("`", j + 1)
            j = j + 1 if k == -1 else k + 1
            continue
        if s.startswith(marker, j):
            if len(marker) == 1 and s[j + 1:j + 2] == marker:
                j += 2
                continue
            run = 0
            while j + run < n and s[j + run] == marker[0]:
                run += 1
            if marker == "**" and run > 2:
                j += run - 2
            return j
        j += 1
    return -1


def parse_inline(text: str) -> List[dict]:
    """Inline Markdown -> Notion rich_text (bold, italic, strike, code, links), 2000-char items."""
    out: List[Tuple[str, frozenset, Optional[str]]] = []

    def walk(s: str, ann: frozenset, link: Optional[str]) -> None:
        buf: List[str] = []
        i, n = 0, len(s)

        def flush() -> None:
            if buf:
                out.append(("".join(buf), ann, link))
                buf.clear()

        while i < n:
            c = s[i]
            if c == "\\" and i + 1 < n and s[i + 1] in _PUNCT:
                buf.append(s[i + 1])
                i += 2
                continue
            if c == "`":
                j = s.find("`", i + 1)
                if j > i + 1:
                    flush()
                    out.append((s[i + 1:j], ann | {"code"}, link))
                    i = j + 1
                    continue
            if c == "[":
                j = _find_bracket(s, i)
                if j != -1 and s[j + 1:j + 2] == "(":
                    k = _find_paren(s, j + 1)
                    url = s[j + 2:k].strip() if k != -1 else ""
                    if k != -1 and re.match(r"(?i)^(https?://|mailto:)\S+$", url):
                        flush()
                        walk(s[i + 1:j], ann, url)
                        i = k + 1
                        continue
            for marker, name in (("***", None), ("**", "bold"), ("__", "bold"), ("~~", "strikethrough")):
                if s.startswith(marker, i):
                    j = _close(s, i + len(marker), marker)
                    if j > i + len(marker) and not s[i + len(marker)].isspace():
                        flush()
                        add = frozenset({"bold", "italic"}) if name is None else frozenset({name})
                        walk(s[i + len(marker):j], ann | add, link)
                        i = j + len(marker)
                        break
            else:
                if c in "*_" and not s.startswith(c * 2, i):
                    prev_ok = c == "*" or i == 0 or not s[i - 1].isalnum()
                    j = _close(s, i + 1, c) if prev_ok and i + 1 < n and not s[i + 1].isspace() else -1
                    if j > i + 1 and not s[j - 1].isspace() and (c == "*" or j + 1 >= n or not s[j + 1].isalnum()):
                        flush()
                        walk(s[i + 1:j], ann | {"italic"}, link)
                        i = j + 1
                        continue
                buf.append(c)
                i += 1
                continue
            # a marker branch matched
            continue
        flush()

    walk(text or "", frozenset(), None)
    merged: List[Tuple[str, frozenset, Optional[str]]] = []
    for t, a, l in out:
        if merged and merged[-1][1] == a and merged[-1][2] == l:
            merged[-1] = (merged[-1][0] + t, a, l)
        else:
            merged.append((t, a, l))
    items: List[dict] = []
    for t, a, l in merged:
        for k in range(0, len(t), RICH_TEXT_MAX):
            items.append(_rt_item(t[k:k + RICH_TEXT_MAX], a, l))
    return items


def _find_bracket(s: str, i: int) -> int:
    depth = 0
    j = i
    while j < len(s):
        if s[j] == "\\":
            j += 2
            continue
        if s[j] == "[":
            depth += 1
        elif s[j] == "]":
            depth -= 1
            if depth == 0:
                return j
        j += 1
    return -1


def _find_paren(s: str, i: int) -> int:
    depth = 0
    for j in range(i, len(s)):
        if s[j] == "(":
            depth += 1
        elif s[j] == ")":
            depth -= 1
            if depth == 0:
                return j
    return -1


def _escape_inline(text: str) -> str:
    text = re.sub(r"([\\`*\[\]])", r"\\\1", text)
    text = re.sub(r"(?<![A-Za-z0-9])_|_(?![A-Za-z0-9])", r"\\_", text)
    text = text.replace("~~", "\\~\\~")
    return text


def _escape_line_start(s: str) -> str:
    s = re.sub(r"^(\s*)(#{1,6})(\s)", r"\1\\\2\3", s)
    s = re.sub(r"^(\s*)([-+])(\s)", r"\1\\\2\3", s)
    s = re.sub(r"^(\s*)(\d+)([.)])(\s)", r"\1\2\\\3\4", s)
    s = re.sub(r"^(\s*)>", r"\1\\>", s)
    s = re.sub(r"^(\s*)(-{3,}|_{3,})\s*$", r"\1\\\2", s)
    s = re.sub(r"^(\s*)(```|~~~)", r"\1\\\2", s)
    s = re.sub(r"^(\s*)\|", r"\1\\|", s)
    s = re.sub(r"^(\s*)<(details|summary)", r"\1\\<\2", s)
    return s


def _seg_md(item: dict) -> str:
    t = item.get("type", "text")
    if t == "equation":
        return f"${(item.get('equation') or {}).get('expression', '')}$"
    content = item.get("plain_text")
    if t == "text":
        content = (item.get("text") or {}).get("content", "")
    elif content is None:
        content = ""
    ann = item.get("annotations") or {}
    if not content:
        return ""
    if ann.get("code"):
        return "`" + content + "`" if "`" not in content else "`` " + content + " ``"
    stripped = content.strip()
    lead = content[:len(content) - len(content.lstrip())]
    trail = content[len(content.rstrip()):]
    if not stripped:
        return content
    inner = _escape_inline(stripped)
    if ann.get("bold") and ann.get("italic"):
        inner = f"***{inner}***"
    elif ann.get("bold"):
        inner = f"**{inner}**"
    elif ann.get("italic"):
        inner = f"*{inner}*"
    if ann.get("strikethrough"):
        inner = f"~~{inner}~~"
    return f"{lead}{inner}{trail}"


def _item_link(item: dict) -> Optional[str]:
    if item.get("type", "text") == "text":
        url = ((item.get("text") or {}).get("link") or {}).get("url")
        if url:
            return url
    return item.get("href")


def rich_text_to_md(rich: Optional[List[dict]]) -> str:
    """Consecutive items with the same link are emitted as ONE ``[...](url)``."""
    out: List[str] = []
    group: List[str] = []
    cur: Optional[str] = None

    def flush() -> None:
        if group:
            text = "".join(group)
            if cur and text.strip():
                lead, trail = text[:len(text) - len(text.lstrip())], text[len(text.rstrip()):]
                out.append(f"{lead}[{text.strip()}]({cur}){trail}")
            else:
                out.append(text)
        group.clear()

    for item in rich or []:
        link = _item_link(item)
        if link != cur:
            flush()
            cur = link
        group.append(_seg_md(item))
    flush()
    return "".join(out)


def rich_text_plain(rich: Optional[List[dict]]) -> str:
    return "".join((i.get("plain_text") if i.get("plain_text") is not None else (i.get("text") or {}).get("content", ""))
                   for i in (rich or []))


def _para_md(rich: Optional[List[dict]]) -> str:
    md = rich_text_to_md(rich)
    return "\n".join(_escape_line_start(l) for l in md.split("\n"))


# -- Markdown -> blocks -------------------------------------------------------

_LIST_RE = re.compile(r"^(\s*)([-*+]|\d{1,9}[.)])\s+(.*)$")
_HEAD_RE = re.compile(r"^\s{0,3}(#{1,6})\s+(.*?)\s*#*\s*$")
_HR_RE = re.compile(r"^\s{0,3}(\*{3,}|-{3,}|_{3,})\s*$")
_FENCE_RE = re.compile(r"^\s*(```+|~~~+)\s*([^\s`]*)\s*$")
_TABLE_SEP_RE = re.compile(r"^\s*\|?\s*:?-{3,}:?\s*(\|\s*:?-{3,}:?\s*)*\|?\s*$")
_IMG_RE = re.compile(r"^\s*!\[(.*?)\]\((\S+?)\)\s*$")


def _blk(btype: str, **content: Any) -> dict:
    return {"object": "block", "type": btype, btype: content}


def _split_cells(line: str) -> List[str]:
    line = line.strip()
    if line.startswith("|"):
        line = line[1:]
    if line.endswith("|") and not line.endswith("\\|"):
        line = line[:-1]
    cells = re.split(r"(?<!\\)\|", line)
    return [c.strip().replace("\\|", "|") for c in cells]


def _is_table_start(lines: List[str], i: int) -> bool:
    return (i + 1 < len(lines) and "|" in lines[i] and lines[i].strip().startswith("|")
            and bool(_TABLE_SEP_RE.match(lines[i + 1])) and "-" in lines[i + 1])


def _starts_block(lines: List[str], i: int) -> bool:
    ln = lines[i]
    return bool(_HEAD_RE.match(ln) or _FENCE_RE.match(ln) or _HR_RE.match(ln) or ln.lstrip().startswith(">")
                or _LIST_RE.match(ln) or _IMG_RE.match(ln) or _is_table_start(lines, i)
                or ln.strip().lower().startswith("<details"))


def _parse_items(lines: List[str], i: int, indent: int) -> Tuple[List[dict], int]:
    items: List[dict] = []
    n = len(lines)
    while i < n:
        if not lines[i].strip():  # a blank line continues the list only if another item follows
            j = i
            while j < n and not lines[j].strip():
                j += 1
            m2 = _LIST_RE.match(lines[j]) if j < n else None
            if m2 and len(m2.group(1).expandtabs(4)) >= indent and items:
                i = j
                continue
            break
        m = _LIST_RE.match(lines[i])
        if not m:
            break
        ind = len(m.group(1).expandtabs(4))
        if ind < indent:
            break
        if ind > indent:
            if not items:
                indent = ind
            else:
                kids, i = _parse_items(lines, i, ind)
                parent = items[-1]
                parent[parent["type"]].setdefault("children", []).extend(kids)
                continue
        marker, text = m.group(2), m.group(3)
        i += 1
        while i < n and lines[i].strip() and not _LIST_RE.match(lines[i]) and len(lines[i]) - len(lines[i].lstrip()) > ind:
            text += "\n" + lines[i].strip()
            i += 1
        todo = re.match(r"^\[( |x|X)\]\s+(.*)$", text, re.S) if not marker[0].isdigit() else None
        if todo:
            items.append(_blk("to_do", rich_text=parse_inline(todo.group(2)), checked=todo.group(1) != " "))
        elif marker[0].isdigit():
            items.append(_blk("numbered_list_item", rich_text=parse_inline(text)))
        else:
            items.append(_blk("bulleted_list_item", rich_text=parse_inline(text)))
    return items, i


def markdown_to_blocks(md: str) -> List[dict]:
    """Markdown -> Notion blocks (create-API shape: nested children live inside the block's type object)."""
    lines = (md or "").replace("\r\n", "\n").replace("\r", "\n").split("\n")
    blocks: List[dict] = []
    i, n = 0, len(lines)
    while i < n:
        ln = lines[i]
        if not ln.strip():
            i += 1
            continue
        m = _FENCE_RE.match(ln)
        if m:
            fence, info = m.group(1), m.group(2).lower()
            body: List[str] = []
            i += 1
            while i < n and not (lines[i].strip().startswith(fence) and set(lines[i].strip()) <= set(fence[0])):
                body.append(lines[i])
                i += 1
            i += 1
            lang = _LANG_ALIAS.get(info, info)
            lang = lang if lang in NOTION_LANGUAGES else "plain text"
            code = "\n".join(body)
            rich = [_rt_item(code[k:k + RICH_TEXT_MAX], frozenset(), None) for k in range(0, max(len(code), 1), RICH_TEXT_MAX)]
            blocks.append(_blk("code", rich_text=rich, language=lang))
            continue
        if ln.strip().lower().startswith("<details"):
            j, buf = i, []
            while j < n:
                buf.append(lines[j])
                if "</details>" in lines[j].lower():
                    break
                j += 1
            raw = "\n".join(buf)
            sm = re.search(r"<summary>(.*?)</summary>", raw, re.S | re.I)
            summary = sm.group(1).strip() if sm else "Details"
            inner = re.sub(r"(?is)^\s*<details[^>]*>\s*(<summary>.*?</summary>)?", "", raw)
            inner = re.sub(r"(?is)</details>\s*$", "", inner)
            kids = markdown_to_blocks(inner)
            content: Dict[str, Any] = {"rich_text": parse_inline(summary)}
            if kids:
                content["children"] = kids
            blocks.append(_blk("toggle", **content))
            i = j + 1
            continue
        if _HR_RE.match(ln) and not _LIST_RE.match(ln):
            blocks.append(_blk("divider"))
            i += 1
            continue
        h = _HEAD_RE.match(ln)
        if h:
            blocks.append(_blk(f"heading_{min(len(h.group(1)), 3)}", rich_text=parse_inline(h.group(2))))
            i += 1
            continue
        if _is_table_start(lines, i):
            rows = [_split_cells(lines[i])]
            i += 2
            while i < n and lines[i].strip() and "|" in lines[i]:
                rows.append(_split_cells(lines[i]))
                i += 1
            width = max(len(r) for r in rows)
            kids = [_blk("table_row", cells=[parse_inline(c) for c in (r + [""] * (width - len(r)))]) for r in rows]
            blocks.append(_blk("table", table_width=width, has_column_header=True, has_row_header=False, children=kids))
            continue
        im = _IMG_RE.match(ln)
        if im:
            cap = [_rt_item(im.group(1), frozenset(), None)] if im.group(1) else []
            blocks.append(_blk("image", type="external", external={"url": im.group(2)}, caption=cap))
            i += 1
            continue
        if ln.lstrip().startswith(">"):
            q: List[str] = []
            while i < n and lines[i].lstrip().startswith(">"):
                q.append(re.sub(r"^\s*>\s?", "", lines[i]))
                i += 1
            first = re.match(r"^\[!(\w+)\]\s*(.*)$", q[0])
            if first and first.group(1).upper() in _CALLOUT:
                text = "\n".join([first.group(2)] + q[1:]).strip("\n")
                blocks.append(_blk("callout", rich_text=parse_inline(text),
                                   icon={"type": "emoji", "emoji": _CALLOUT[first.group(1).upper()]}, color="default"))
            else:
                blocks.append(_blk("quote", rich_text=parse_inline("\n".join(q))))
            continue
        m = _LIST_RE.match(ln)
        if m:
            items, i = _parse_items(lines, i, len(m.group(1).expandtabs(4)))
            blocks.extend(items)
            continue
        para = [ln.strip()]
        i += 1
        while i < n and lines[i].strip() and not _starts_block(lines, i):
            para.append(lines[i].strip())
            i += 1
        blocks.append(_blk("paragraph", rich_text=parse_inline("\n".join(para))))
    return blocks


def limit_depth(blocks: List[dict], max_depth: int = 2, _d: int = 1) -> List[dict]:
    """Notion accepts two nested levels per request: deeper children become siblings of their parent."""
    out: List[dict] = []
    for b in blocks:
        t = b.get("type")
        content = b.get(t) if isinstance(b.get(t), dict) else None
        kids = (content or {}).get("children")
        if not kids:
            out.append(b)
            continue
        if _d >= max_depth:
            nb = {**b, t: {k: v for k, v in content.items() if k != "children"}}
            out.append(nb)
            out.extend(limit_depth(kids, max_depth, _d))
        else:
            out.append({**b, t: {**content, "children": limit_depth(kids, max_depth, _d + 1)}})
    return out


def chunked(items: List[Any], size: int = BLOCKS_PER_REQUEST) -> List[List[Any]]:
    return [items[i:i + size] for i in range(0, len(items), size)]


# -- blocks -> Markdown -------------------------------------------------------

def _kids(b: dict) -> List[dict]:
    t = b.get("type")
    return b.get("children") or ((b.get(t) or {}).get("children") if isinstance(b.get(t), dict) else None) or []


def _notion_url(block_id: str) -> str:
    return "https://www.notion.so/" + block_id.replace("-", "")


def blocks_to_markdown(blocks: List[dict]) -> str:
    """Notion blocks -> Markdown. Children may sit at ``block['children']`` (fetched) or inside the type object."""
    parts: List[Tuple[str, str]] = []  # (kind, text) kind in {"list", "block"}
    num = 0
    for b in blocks or []:
        t = b.get("type", "")
        c = b.get(t) if isinstance(b.get(t), dict) else {}
        kids = _kids(b)
        rich = c.get("rich_text")
        kind = "block"
        if t != "numbered_list_item":
            num = 0
        if t == "paragraph":
            text = _para_md(rich)
        elif t in ("heading_1", "heading_2", "heading_3"):
            text = "#" * int(t[-1]) + " " + rich_text_to_md(rich).replace("\n", " ")
        elif t in ("bulleted_list_item", "numbered_list_item", "to_do"):
            kind = t
            if t == "numbered_list_item":
                num += 1
                marker = f"{num}. "
            elif t == "to_do":
                marker = "- [x] " if c.get("checked") else "- [ ] "
            else:
                marker = "- "
            pad = " " * len(marker)
            body = _escape_line_start_item(rich_text_to_md(rich)).replace("\n", "\n" + pad)
            text = marker + body
            if kids:
                sub = blocks_to_markdown(kids)
                text += "\n" + "\n".join((pad + l) if l.strip() else l for l in sub.split("\n"))
            parts.append((kind, text))
            continue
        elif t == "quote":
            text = "\n".join("> " + l for l in (_para_md(rich) or "").split("\n"))
        elif t == "callout":
            emoji = ((c.get("icon") or {}).get("emoji")) or ""
            tag = _CALLOUT_REV.get(emoji, "NOTE")
            ls = (_para_md(rich) or "").split("\n")
            text = f"> [!{tag}] {ls[0]}" + "".join("\n> " + l for l in ls[1:])
        elif t == "code":
            code = rich_text_plain(rich)
            lang = c.get("language") or ""
            lang = "" if lang == "plain text" else lang.replace(" ", "")
            fence = "```" if "```" not in code else "````"
            text = f"{fence}{lang}\n{code}\n{fence}"
        elif t == "divider":
            text = "---"
        elif t == "toggle":
            inner = blocks_to_markdown(kids) if kids else ""
            text = f"<details><summary>{rich_text_plain(rich)}</summary>\n\n{inner}\n\n</details>"
            kids = []
        elif t == "table":
            rows = kids
            if not rows:
                text = "<!-- empty table -->"
            else:
                def cell(rt: Any) -> str:
                    return rich_text_to_md(rt).replace("\n", " ").replace("|", "\\|")
                grid = [[cell(x) for x in ((r.get("table_row") or {}).get("cells") or [])] for r in rows]
                width = max(len(r) for r in grid) or 1
                grid = [r + [""] * (width - len(r)) for r in grid]
                lines_ = ["| " + " | ".join(grid[0]) + " |", "| " + " | ".join(["---"] * width) + " |"]
                lines_ += ["| " + " | ".join(r) + " |" for r in grid[1:]]
                text = "\n".join(lines_)
            kids = []
        elif t == "image":
            src = ((c.get("external") or {}).get("url")) or ((c.get("file") or {}).get("url")) or ""
            text = f"![{rich_text_plain(c.get('caption'))}]({src})"
        elif t in ("bookmark", "embed", "link_preview", "video", "file", "pdf", "audio"):
            src = c.get("url") or ((c.get("external") or {}).get("url")) or ((c.get("file") or {}).get("url")) or ""
            label = rich_text_plain(c.get("caption")) or src
            text = f"[{label}]({src})" if src else f"<!-- {t} -->"
        elif t in ("child_page", "child_database"):
            text = f"[{c.get('title', 'Untitled')}]({_notion_url(b.get('id', ''))})"
        elif t == "equation":
            text = f"$${c.get('expression', '')}$$"
        elif t in ("column_list", "column", "synced_block"):
            text = ""
        elif t == "table_row":
            text = ""
        else:
            text = f"<!-- unsupported block: {t} -->"
        if text:
            parts.append((kind, text))
        if kids:
            sub = blocks_to_markdown(kids)
            if sub:
                parts.append(("block", sub))
    out = ""
    prev = ""
    for kind, text in parts:
        if out:
            out += "\n" if (kind == prev and kind in ("bulleted_list_item", "numbered_list_item", "to_do")) else "\n\n"
        out += text
        prev = kind
    return out


def _escape_line_start_item(s: str) -> str:
    return "\n".join(_escape_line_start(l) if k else l for k, l in enumerate(s.split("\n")))


# -- properties ---------------------------------------------------------------

def page_title(obj: dict) -> str:
    if obj.get("object") == "database" or obj.get("object") == "data_source":
        return rich_text_plain(obj.get("title"))
    for p in (obj.get("properties") or {}).values():
        if isinstance(p, dict) and p.get("type") == "title":
            return rich_text_plain(p.get("title"))
    return ""


def simplify_property(p: dict) -> Any:
    t = p.get("type")
    v = p.get(t)
    if t in ("title", "rich_text"):
        return rich_text_plain(v)
    if t in ("select", "status"):
        return (v or {}).get("name")
    if t == "multi_select":
        return [o.get("name") for o in (v or [])]
    if t == "date":
        if not v:
            return None
        return v.get("start") if not v.get("end") else {"start": v.get("start"), "end": v.get("end")}
    if t == "people":
        return [(u.get("name") or u.get("id")) for u in (v or [])]
    if t == "relation":
        return [r.get("id") for r in (v or [])]
    if t == "files":
        return [((f.get("external") or f.get("file") or {}).get("url")) for f in (v or [])]
    if t in ("formula", "rollup"):
        if not isinstance(v, dict):
            return v
        inner = v.get(v.get("type"))
        if isinstance(inner, list):
            return [simplify_property(x) if isinstance(x, dict) and "type" in x else x for x in inner]
        return simplify_property({"type": v.get("type"), v.get("type"): inner}) if isinstance(inner, dict) else inner
    if t == "unique_id":
        return f"{(v or {}).get('prefix') or ''}{'-' if (v or {}).get('prefix') else ''}{(v or {}).get('number')}"
    if t in ("created_by", "last_edited_by"):
        return (v or {}).get("name") or (v or {}).get("id")
    return v


def simplify_properties(props: Dict[str, dict]) -> Dict[str, Any]:
    return {k: simplify_property(p) for k, p in (props or {}).items() if isinstance(p, dict)}


def _rt_plain(text: Any) -> List[dict]:
    s = "" if text is None else str(text)
    return [_rt_item(s[k:k + RICH_TEXT_MAX], frozenset(), None) for k in range(0, len(s), RICH_TEXT_MAX)] if s else []


def _as_list(v: Any) -> List[Any]:
    if v is None or v == "":
        return []
    if isinstance(v, (list, tuple)):
        return list(v)
    return [x.strip() for x in str(v).split(",") if x.strip()]


def _as_bool(v: Any) -> bool:
    if isinstance(v, str):
        return v.strip().lower() in ("1", "true", "yes", "y", "checked", "on")
    return bool(v)


def compile_property(name: str, ptype: str, value: Any) -> dict:
    """Simple value -> Notion property value for a property of type ``ptype``."""
    if isinstance(value, dict) and ptype in value:
        return value  # already Notion-shaped
    if ptype == "title":
        return {"title": _rt_plain(value)}
    if ptype == "rich_text":
        return {"rich_text": _rt_plain(value)}
    if ptype == "number":
        if value is None or value == "":
            return {"number": None}
        try:
            f = float(value)
        except (TypeError, ValueError):
            raise ConnectorError("bad_request", f"property {name!r} expects a number")
        return {"number": int(f) if f.is_integer() else f}
    if ptype in ("select", "status"):
        return {ptype: None if value in (None, "") else {"name": str(value)}}
    if ptype == "multi_select":
        return {"multi_select": [{"name": str(x)} for x in _as_list(value)]}
    if ptype == "date":
        if value in (None, ""):
            return {"date": None}
        if isinstance(value, dict):
            return {"date": {k: v for k, v in value.items() if k in ("start", "end", "time_zone") and v}}
        start, _, end = str(value).partition("/")
        return {"date": {"start": start, **({"end": end} if end else {})}}
    if ptype == "checkbox":
        return {"checkbox": _as_bool(value)}
    if ptype in ("url", "email", "phone_number"):
        return {ptype: None if value in (None, "") else str(value)}
    if ptype == "people":
        return {"people": [{"id": str(x)} for x in _as_list(value)]}
    if ptype == "relation":
        return {"relation": [{"id": str(x)} for x in _as_list(value)]}
    raise ConnectorError("bad_request", f"property {name!r} has type {ptype!r}, which cannot be set from simple values")


def compile_properties(schema: Dict[str, dict], values: Dict[str, Any]) -> Dict[str, dict]:
    out: Dict[str, dict] = {}
    for name, value in (values or {}).items():
        spec = schema.get(name)
        if spec is None:
            low = {k.lower(): k for k in schema}
            if name.lower() in low:
                name = low[name.lower()]
                spec = schema[name]
        if spec is None:
            raise ConnectorError("bad_request", f"unknown property {name!r}; available: {', '.join(sorted(schema))}")
        out[name] = compile_property(name, spec.get("type", ""), value)
    return out


# -- filters ------------------------------------------------------------------

_OP_ALIAS = {"eq": "equals", "ne": "does_not_equal", "neq": "does_not_equal", "gt": "greater_than",
             "gte": "greater_than_or_equal_to", "lt": "less_than", "lte": "less_than_or_equal_to",
             "empty": "is_empty", "not_empty": "is_not_empty"}
_TEXT = {"title", "rich_text", "url", "email", "phone_number"}


def _prop_filter(name: str, ptype: str, op: str, value: Any) -> dict:
    op = _OP_ALIAS.get(op, op)
    if op in ("is_empty", "is_not_empty"):
        value = True
    elif op in ("past_week", "past_month", "past_year", "next_week", "next_month", "next_year", "this_week"):
        value = {}
    elif ptype == "number":
        value = float(value) if not isinstance(value, (int, float)) else value
    elif ptype == "checkbox":
        value = _as_bool(value)
    elif ptype in ("multi_select", "relation", "people") and op in ("equals", "does_not_equal"):
        op = "contains" if op == "equals" else "does_not_contain"
    if ptype == "status":
        pass
    if ptype in ("created_time", "last_edited_time"):
        return {"timestamp": ptype, ptype: {op: value}}
    return {"property": name, ptype: {op: value}}


def compile_filter(schema: Dict[str, dict], flt: Any) -> Optional[dict]:
    """Simple filter form -> Notion filter.

    * ``{"Status": "Done", "Priority": {"gte": 3}, "Name": {"contains": "x"}}``  (AND of all keys)
    * ``{"or": [<simple>, ...]}`` / ``{"and": [...]}``
    * ``[{"property": "Status", "op": "equals", "value": "Done"}, ...]``  (AND)
    * Notion-native filters (``property`` + type key, or ``and``/``or`` of those) pass through.
    """
    if not flt:
        return None
    if isinstance(flt, list):
        parts = [compile_filter(schema, f) for f in flt]
        parts = [p for p in parts if p]
        return parts[0] if len(parts) == 1 else {"and": parts}
    if not isinstance(flt, dict):
        raise ConnectorError("bad_request", "filter must be an object or a list")
    if "property" in flt and "op" in flt:
        name = flt["property"]
        spec = schema.get(name) or next((v for k, v in schema.items() if k.lower() == str(name).lower()), None)
        if spec is None:
            raise ConnectorError("bad_request", f"unknown property {name!r}")
        return _prop_filter(name, spec.get("type", ""), flt["op"], flt.get("value"))
    if "property" in flt or "timestamp" in flt:
        return flt  # native
    parts: List[dict] = []
    for key, cond in flt.items():
        if key in ("and", "or"):
            subs = [compile_filter(schema, f) for f in (cond or [])]
            subs = [s for s in subs if s]
            if subs:
                parts.append({key: subs})
            continue
        spec = schema.get(key) or next((v for k, v in schema.items() if k.lower() == key.lower()), None)
        if spec is None:
            raise ConnectorError("bad_request", f"unknown property {key!r}; available: {', '.join(sorted(schema))}")
        real = spec.get("name") or key
        ptype = spec.get("type", "")
        if isinstance(cond, dict):
            for op, val in cond.items():
                parts.append(_prop_filter(real, ptype, op, val))
        else:
            op = "equals"
            parts.append(_prop_filter(real, ptype, op, cond))
    if not parts:
        return None
    return parts[0] if len(parts) == 1 else {"and": parts}


def compile_sorts(sorts: Any) -> List[dict]:
    out: List[dict] = []
    for s in (sorts if isinstance(sorts, list) else ([sorts] if sorts else [])):
        if isinstance(s, str):
            desc = s.startswith("-") or s.lower().endswith(" desc")
            name = s.lstrip("-")
            name = re.sub(r"(?i)\s+(asc|desc)$", "", name).strip()
            key = "timestamp" if name in ("created_time", "last_edited_time") else "property"
            out.append({key: name, "direction": "descending" if desc else "ascending"})
        elif isinstance(s, dict):
            d = s.get("direction", "ascending")
            out.append({**{k: v for k, v in s.items() if k != "direction"}, "direction": d})
    return out


# -- API plumbing -------------------------------------------------------------

async def _nreq(ctx: Any, method: str, path: str, *, json: Any = None, params: Optional[dict] = None) -> Any:
    resp = await ctx.http.request(method, NOTION_API + path, headers={"Notion-Version": NOTION_VERSION}, json=json, params=params)
    return resp.json() if resp.content else {}


async def _npage(ctx: Any, method: str, path: str, *, body: Optional[dict] = None, params: Optional[dict] = None,
                 limit: int = 100, cursor: Optional[str] = None, page_size: int = 100) -> Tuple[List[dict], Optional[str]]:
    """Follow ``next_cursor`` until ``limit`` results. Returns (items, next_cursor or None)."""
    items: List[dict] = []
    while True:
        size = max(1, min(page_size, 100, limit - len(items)))
        if method == "POST":
            b = {**(body or {}), "page_size": size}
            if cursor:
                b["start_cursor"] = cursor
            data = await _nreq(ctx, method, path, json=b)
        else:
            p = {**(params or {}), "page_size": size}
            if cursor:
                p["start_cursor"] = cursor
            data = await _nreq(ctx, method, path, params=p)
        items.extend(data.get("results") or [])
        cursor = data.get("next_cursor") if data.get("has_more") else None
        if not cursor or len(items) >= limit:
            return items, cursor


def _brief(obj: dict) -> dict:
    parent = obj.get("parent") or {}
    return {"id": obj.get("id"), "object": obj.get("object"), "title": page_title(obj), "url": obj.get("url"),
            "parent": {"type": parent.get("type"), "id": parent.get(parent.get("type", ""))},
            "created_time": obj.get("created_time"), "last_edited_time": obj.get("last_edited_time"),
            "archived": bool(obj.get("archived") or obj.get("in_trash"))}


async def _fetch_blocks(ctx: Any, block_id: str, budget: dict, depth: int = 0) -> List[dict]:
    items, cursor = await _npage(ctx, "GET", f"/blocks/{block_id}/children", limit=max(budget["left"], 1))
    if cursor:
        budget["truncated"] = True
    for b in items:
        budget["left"] -= 1
        if (b.get("has_children") and depth < MAX_CHILD_DEPTH and budget["left"] > 0
                and b.get("type") not in ("child_page", "child_database")):
            b["children"] = await _fetch_blocks(ctx, b["id"], budget, depth + 1)
        elif b.get("has_children"):
            budget["truncated"] = True
    return items


async def _append_blocks(ctx: Any, block_id: str, blocks: List[dict]) -> int:
    blocks = limit_depth(blocks)
    for chunk in chunked(blocks):
        await _nreq(ctx, "PATCH", f"/blocks/{block_id}/children", json={"children": chunk})
    return len(blocks)


async def _data_source(ctx: Any, args: dict) -> Tuple[str, dict]:
    """(data_source_id, property schema) from ``data_source_id`` or ``database_id`` (2025-09-03 data-source model)."""
    ds = args.get("data_source_id")
    if not ds:
        db = args.get("database_id")
        if not db:
            raise ConnectorError("bad_request", "pass database_id or data_source_id")
        info = await _nreq(ctx, "GET", f"/databases/{db}")
        sources = info.get("data_sources") or []
        if not sources:
            raise ConnectorError("not_found", "this database has no accessible data source")
        if len(sources) > 1:
            names = ", ".join(f"{s.get('name')} ({s.get('id')})" for s in sources)
            raise ConnectorError("bad_request", f"database has several data sources, pass data_source_id: {names}")
        ds = sources[0]["id"]
    meta = await _nreq(ctx, "GET", f"/data_sources/{ds}")
    return ds, meta.get("properties") or {}


def _title_prop(schema: Dict[str, dict]) -> str:
    return next((k for k, v in schema.items() if v.get("type") == "title"), "Name")


# -- tools --------------------------------------------------------------------

async def _n_search(conn: Connection, args: dict, ctx: Any) -> dict:
    body: Dict[str, Any] = {}
    if args.get("query"):
        body["query"] = str(args["query"])
    kind = args.get("type")
    if kind in ("page", "data_source", "database"):
        body["filter"] = {"property": "object", "value": "data_source" if kind == "database" else kind}
    body["sort"] = {"direction": "descending", "timestamp": "last_edited_time"}
    limit = max(1, min(int(args.get("limit") or 10), 50))
    items, nxt = await _npage(ctx, "POST", "/search", body=body, limit=limit, cursor=args.get("cursor") or None)
    return {"results": [_brief(i) for i in items], "next_cursor": nxt}


async def _n_get_page(conn: Connection, args: dict, ctx: Any) -> dict:
    page = await _nreq(ctx, "GET", f"/pages/{args['page_id']}")
    return {**_brief(page), "properties": simplify_properties(page.get("properties") or {})}


async def _n_get_page_content(conn: Connection, args: dict, ctx: Any) -> dict:
    budget = {"left": max(1, min(int(args.get("max_blocks") or 300), 1000)), "truncated": False}
    blocks = await _fetch_blocks(ctx, args["page_id"], budget)
    md = blocks_to_markdown(blocks)
    return {"page_id": args["page_id"], "markdown": md, "block_count": len(blocks), "truncated": budget["truncated"]}


async def _n_create_page(conn: Connection, args: dict, ctx: Any) -> dict:
    md = str(args.get("markdown") or "")[:200_000]
    blocks = limit_depth(markdown_to_blocks(md)) if md else []
    props_in = dict(args.get("properties") or {})
    title = args.get("title")
    if args.get("database_id") or args.get("data_source_id"):
        ds, schema = await _data_source(ctx, args)
        if title and _title_prop(schema) not in props_in:
            props_in[_title_prop(schema)] = title
        parent = {"type": "data_source_id", "data_source_id": ds}
        props = compile_properties(schema, props_in)
    elif args.get("parent_page_id"):
        parent = {"type": "page_id", "page_id": args["parent_page_id"]}
        props = {"title": {"title": _rt_plain(title or props_in.get("title") or "Untitled")}}
    else:
        raise ConnectorError("bad_request", "pass parent_page_id, database_id or data_source_id")
    body: Dict[str, Any] = {"parent": parent, "properties": props}
    if blocks:
        body["children"] = blocks[:BLOCKS_PER_REQUEST]
    if args.get("icon"):
        body["icon"] = {"type": "emoji", "emoji": str(args["icon"])}
    page = await _nreq(ctx, "POST", "/pages", json=body)
    if len(blocks) > BLOCKS_PER_REQUEST:
        await _append_blocks(ctx, page["id"], blocks[BLOCKS_PER_REQUEST:])
    return {"id": page.get("id"), "url": page.get("url"), "blocks": len(blocks)}


async def _n_append_blocks(conn: Connection, args: dict, ctx: Any) -> dict:
    blocks = markdown_to_blocks(str(args.get("markdown") or "")[:200_000])
    if not blocks:
        raise ConnectorError("bad_request", "markdown is empty")
    n = await _append_blocks(ctx, args["block_id"], blocks)
    return {"appended": n, "block_id": args["block_id"]}


async def _n_update_page(conn: Connection, args: dict, ctx: Any) -> dict:
    body: Dict[str, Any] = {}
    if args.get("properties"):
        page = await _nreq(ctx, "GET", f"/pages/{args['page_id']}")
        schema = {k: {"type": v.get("type"), "name": k} for k, v in (page.get("properties") or {}).items()}
        body["properties"] = compile_properties(schema, args["properties"])
    if args.get("archived") is not None:
        body["archived"] = bool(args["archived"])
    if args.get("icon"):
        body["icon"] = {"type": "emoji", "emoji": str(args["icon"])}
    if not body:
        raise ConnectorError("bad_request", "nothing to update: pass properties, archived or icon")
    page = await _nreq(ctx, "PATCH", f"/pages/{args['page_id']}", json=body)
    return {**_brief(page), "properties": simplify_properties(page.get("properties") or {})}


async def _n_query_database(conn: Connection, args: dict, ctx: Any) -> dict:
    ds, schema = await _data_source(ctx, args)
    body: Dict[str, Any] = {}
    flt = compile_filter(schema, args.get("filter"))
    if flt:
        body["filter"] = flt
    sorts = compile_sorts(args.get("sorts"))
    if sorts:
        body["sorts"] = sorts
    limit = max(1, min(int(args.get("limit") or 20), 100))
    items, nxt = await _npage(ctx, "POST", f"/data_sources/{ds}/query", body=body, limit=limit, cursor=args.get("cursor") or None)
    rows = [{"id": p.get("id"), "url": p.get("url"), "last_edited_time": p.get("last_edited_time"),
             "properties": simplify_properties(p.get("properties") or {})} for p in items]
    return {"data_source_id": ds, "results": rows, "next_cursor": nxt}


async def _n_create_item(conn: Connection, args: dict, ctx: Any) -> dict:
    if not (args.get("database_id") or args.get("data_source_id")):
        raise ConnectorError("bad_request", "pass database_id or data_source_id")
    return await _n_create_page(conn, args, ctx)


async def _n_comment(conn: Connection, args: dict, ctx: Any) -> dict:
    body: Dict[str, Any] = {"rich_text": parse_inline(str(args.get("text") or ""))}
    if not body["rich_text"]:
        raise ConnectorError("bad_request", "text is empty")
    if args.get("discussion_id"):
        body["discussion_id"] = args["discussion_id"]
    elif args.get("page_id"):
        body["parent"] = {"page_id": args["page_id"]}
    else:
        raise ConnectorError("bad_request", "pass page_id or discussion_id")
    res = await _nreq(ctx, "POST", "/comments", json=body)
    return {"id": res.get("id"), "discussion_id": res.get("discussion_id")}


async def _notion_label(http: Any, body: dict) -> str:
    owner = ((body.get("owner") or {}).get("user") or {})
    ws = body.get("workspace_name") or ""
    name = owner.get("name") or ""
    return ws if ws else (name or "Notion")


async def _notion_health(conn: Connection, ctx: Any) -> None:
    await _nreq(ctx, "GET", "/users/me")


def _pid(args: dict) -> str:
    return str(args.get("page_id") or args.get("block_id") or args.get("parent_page_id") or args.get("database_id")
               or args.get("data_source_id") or "")


# -- triggers (polling) -------------------------------------------------------

def _parse_dt(s: str) -> datetime:
    try:
        return datetime.fromisoformat(s.replace("Z", "+00:00"))
    except ValueError:
        return datetime.min.replace(tzinfo=timezone.utc)


def _make_poll(kind: str) -> Callable[..., Awaitable[Tuple[List[dict], dict]]]:
    async def poll(conn: Connection, cursor: Optional[dict], ctx: Any) -> Tuple[List[dict], dict]:
        """Cursor ``{since, seen[, database_id]}``: ``since`` = newest last_edited_time handled. First run only
        primes the cursor (no event flood). ``database_id`` (data source id) may be seeded to limit row_added."""
        cursor = dict(cursor or {})
        items, _ = await _npage(ctx, "POST", "/search", limit=100,
                                body={"filter": {"property": "object", "value": "page"},
                                      "sort": {"direction": "descending", "timestamp": "last_edited_time"}})
        newest = max((p.get("last_edited_time", "") for p in items), default="")
        if not cursor.get("since"):
            seen = [p["id"] for p in items if p.get("last_edited_time") == newest]
            return [], {**cursor, "since": newest or now_iso(), "seen": seen}
        since = cursor["since"]
        seen = set(cursor.get("seen") or [])
        scope = cursor.get("database_id")
        events: List[dict] = []
        for p in sorted(items, key=lambda x: x.get("last_edited_time", "")):
            led = p.get("last_edited_time", "")
            if led < since or (led == since and p["id"] in seen) or p.get("archived") or p.get("in_trash"):
                continue
            created = _parse_dt(p.get("created_time", "")) > _parse_dt(since)
            parent = p.get("parent") or {}
            row = parent.get("type") in ("database_id", "data_source_id")
            if scope and parent.get(parent.get("type", "")) not in (scope,) and parent.get("database_id") != scope:
                if kind == "row_added":
                    continue
            match = ((kind == "page_created" and created) or (kind == "page_updated" and not created)
                     or (kind == "row_added" and created and row))
            if match:
                events.append({"id": f"{p['id']}@{led}", "trigger": f"notion.{kind}", **_brief(p),
                               "properties": simplify_properties(p.get("properties") or {})})
        new_since = max(newest, since)
        new_seen = [p["id"] for p in items if p.get("last_edited_time") == new_since]
        if new_since == since:
            new_seen = list(seen | set(new_seen))
        return events[:50], {**cursor, "since": new_since, "seen": new_seen[:500]}
    return poll


# -- webhook (Notion integration webhooks) ------------------------------------

_NOTION_TRIGGERS = {"page.created": ["page_created"], "page.properties_updated": ["page_updated"],
                    "page.content_updated": ["page_updated"], "page.undeleted": ["page_updated"]}


async def _notion_verification_token(svc: Any) -> str:
    cfg = getattr(svc.settings, "notion_webhook_token", "") or os.environ.get("NOTION_WEBHOOK_VERIFICATION_TOKEN", "")
    if cfg:
        return cfg
    doc = await svc.db.provider_state.find_one({"_id": "notion_webhook_token"})
    return (doc or {}).get("token", "")


@router.post("/hooks/notion")
async def notion_hook(request: Request) -> dict:
    ctx = request.app.state.ctx
    svc = get_service(ctx)
    raw = await _read_body(request)
    try:
        payload = json.loads(raw or b"{}")
    except ValueError:
        raise HTTPException(400, "Invalid JSON")
    if not isinstance(payload, dict):
        raise HTTPException(400, "Expected a JSON object")
    token = await _notion_verification_token(svc)
    sig = request.headers.get("x-notion-signature", "")
    if "verification_token" in payload and not sig:
        # Subscription handshake. Trust-on-first-use: only stored while nothing is configured or stored yet.
        if not token:
            await svc.db.provider_state.update_one({"_id": "notion_webhook_token"},
                                                   {"$set": {"token": str(payload["verification_token"]), "at": now_iso()}}, upsert=True)
            logger.info("notion webhook verification token stored")
        return {"ok": True}
    if not token or not verify_hmac(token, raw, sig):
        raise HTTPException(401, "Bad signature")
    if _svc_ctx(svc) is None:
        svc.ctx = ctx
    event_id = str(payload.get("id") or "")
    if not event_id or not await _claim(svc.db, "webhook_events", f"notion:{event_id}"):
        return {"ok": True, "duplicate": bool(event_id)}
    n = await handle_notion_event(svc, payload)
    return {"ok": True, "delivered": n}


async def handle_notion_event(svc: Any, payload: dict) -> int:
    """Map a verified Notion webhook event to trigger listeners for every connection of that workspace."""
    triggers = list(_NOTION_TRIGGERS.get(str(payload.get("type")), []))
    parent = (payload.get("data") or {}).get("parent") or {}
    if payload.get("type") == "page.created" and parent.get("type") in ("database", "data_source"):
        triggers.append("row_added")
    if not triggers:
        return 0
    ws = payload.get("workspace_id")
    delivered = 0
    for conn in await svc.store.all_active("notion"):
        if (conn.auth.get("extra") or {}).get("workspace_id") != ws:
            continue
        ev = {"id": payload.get("id"), "type": payload.get("type"), "entity": payload.get("entity"),
              "data": payload.get("data"), "timestamp": payload.get("timestamp"), "workspace_id": ws,
              "page_id": (payload.get("entity") or {}).get("id")}
        for t in triggers:
            await emit_trigger(svc, conn.user_id, "notion", t, {**ev, "trigger": f"notion.{t}"}, conn.id)
            delivered += 1
    return delivered


def _notion_def() -> ConnectorDef:
    P = lambda **props: {"type": "object", "properties": props}  # noqa: E731
    S = {"type": "string"}
    return ConnectorDef(
        id="notion", name="Notion", category="Productivity", icon="notion", auth_type="oauth2", max_rps=NOTION_RPS,
        description="Search, read and write Notion pages and databases (only pages you share with Lumia).",
        scopes=["Read the pages and databases you choose to share", "Create and edit pages, rows and comments there"],
        oauth=OAuthConfig(authorize_url="https://api.notion.com/v1/oauth/authorize",
                          token_url="https://api.notion.com/v1/oauth/token",
                          client_id=lambda s: s.notion_client_id, client_secret=lambda s: s.notion_client_secret,
                          extra_authorize_params={"owner": "user"}, token_auth="basic", pkce=False),
        configured=lambda s: bool(s.notion_client_id and s.notion_client_secret),
        label_from=_notion_label, health=_notion_health,
        tools=[
            ToolSpec("search", "Search Notion pages and databases shared with Lumia by title.",
                     {**P(query=S, type={"type": "string", "enum": ["page", "database"]}, limit={"type": "integer"}, cursor=S)},
                     _n_search, untrusted=True),
            ToolSpec("get_page", "Get a Notion page's properties (simplified) by id.",
                     {**P(page_id=S), "required": ["page_id"]}, _n_get_page, untrusted=True),
            ToolSpec("get_page_content", "Read a Notion page's body as Markdown.",
                     {**P(page_id=S, max_blocks={"type": "integer"}), "required": ["page_id"]}, _n_get_page_content, untrusted=True),
            ToolSpec("create_page", "Create a Notion page from Markdown under a parent page, or as a row in a database. "
                                    "Properties use simple values: {\"Status\": \"Done\", \"Tags\": [\"a\"], \"Due\": \"2025-01-31\"}.",
                     {**P(parent_page_id=S, database_id=S, data_source_id=S, title=S, markdown=S, icon=S,
                          properties={"type": "object"})},
                     _n_create_page, risk="write",
                     preview=lambda a: f"Create Notion page '{_trunc(str(a.get('title', 'Untitled')), 80)}'"),
            ToolSpec("append_blocks", "Append Markdown content to the end of a Notion page or block.",
                     {**P(block_id=S, markdown=S), "required": ["block_id", "markdown"]}, _n_append_blocks, risk="write",
                     preview=lambda a: f"Append to Notion page {_pid(a)[:12]}: {_trunc(str(a.get('markdown', '')), 80)}"),
            ToolSpec("update_page", "Update a Notion page's properties (simple values), icon, or archive it.",
                     {**P(page_id=S, properties={"type": "object"}, archived={"type": "boolean"}, icon=S), "required": ["page_id"]},
                     _n_update_page, risk="write", preview=lambda a: f"Update Notion page {_pid(a)[:12]}"),
            ToolSpec("query_database", "Query a Notion database. filter example: {\"Status\": \"Done\", \"Priority\": {\"gte\": 3}}; "
                                       "sorts example: [\"-Due\"].",
                     {**P(database_id=S, data_source_id=S, filter={"type": "object"}, sorts={"type": "array", "items": S},
                          limit={"type": "integer"}, cursor=S)}, _n_query_database, untrusted=True),
            ToolSpec("create_database_item", "Add a row to a Notion database with simple property values and optional Markdown body.",
                     {**P(database_id=S, data_source_id=S, title=S, properties={"type": "object"}, markdown=S)},
                     _n_create_item, risk="write",
                     preview=lambda a: f"Add Notion row '{_trunc(str(a.get('title', '')), 80)}'"),
            ToolSpec("comment", "Comment on a Notion page (or reply in a discussion).",
                     {**P(page_id=S, discussion_id=S, text=S), "required": ["text"]}, _n_comment, risk="write",
                     preview=lambda a: f"Comment on Notion page: {_trunc(str(a.get('text', '')), 100)}"),
        ],
        triggers=[
            TriggerSpec("page_created", "Notion page created", "A new page appears in the shared workspace.",
                        poll=_make_poll("page_created"), interval_sec=120,
                        output_schema={"type": "object", "properties": {"id": S, "title": S, "url": S}}),
            TriggerSpec("page_updated", "Notion page updated", "An existing page is edited.",
                        poll=_make_poll("page_updated"), interval_sec=120,
                        output_schema={"type": "object", "properties": {"id": S, "title": S, "url": S}}),
            TriggerSpec("row_added", "Notion database row added", "A new row appears in a database.",
                        poll=_make_poll("row_added"), interval_sec=120,
                        config_schema=P(database_id=S),
                        output_schema={"type": "object", "properties": {"id": S, "title": S, "properties": {"type": "object"}}}),
        ],
    )


# ═════════════════════════════════════════════════════════════════════════════
# Generic HTTP request + outgoing webhook (§7.4)
# ═════════════════════════════════════════════════════════════════════════════

HTTP_METHODS = ("GET", "POST", "PUT", "PATCH", "DELETE", "HEAD", "OPTIONS")
_DROP_HEADERS = {"host", "content-length", "connection", "transfer-encoding", "te", "upgrade", "proxy-authorization",
                 "keep-alive", "cookie"}
_SAFE_RESPONSE_HEADERS = ("content-type", "content-length", "location", "retry-after", "etag", "last-modified",
                          "x-request-id", "x-ratelimit-remaining", "x-ratelimit-reset", "link")
HTTP_BODY_CHARS = 6000
_PRESETS = ("none", "bearer", "header", "basic", "query")


def _hosts_of(conn: Connection) -> set:
    cfg = conn.config or {}
    hosts = {str(h).lower() for h in (cfg.get("allowed_hosts") or []) if h}
    if cfg.get("base_url"):
        hosts.add((urlparse(cfg["base_url"]).hostname or "").lower())
    return {h for h in hosts if h}


def _has_credentials(conn: Connection) -> bool:
    a = conn.auth or {}
    return (conn.config or {}).get("preset", "none") != "none" and bool(a.get("api_key"))


def _redact_secret(obj: Any, secret: str) -> Any:
    if not secret or len(secret) < 4:
        return obj
    if isinstance(obj, str):
        return obj.replace(secret, "[redacted]")
    if isinstance(obj, list):
        return [_redact_secret(x, secret) for x in obj]
    if isinstance(obj, dict):
        return {k: _redact_secret(v, secret) for k, v in obj.items()}
    return obj


def _resolve_url(conn: Connection, url: str) -> str:
    base = (conn.config or {}).get("base_url") or ""
    if not re.match(r"(?i)^https?://", url):
        if not base:
            raise ConnectorError("bad_request", "url must be absolute (this connection has no base_url)")
        url = urljoin(base.rstrip("/") + "/", url.lstrip("/"))
    if urlparse(url).scheme not in ("http", "https") or not urlparse(url).hostname:
        raise ConnectorError("bad_request", "only http(s) URLs are allowed")
    return url


async def _http_request(conn: Connection, args: dict, ctx: Any) -> dict:
    method = str(args.get("method") or "GET").upper()
    if method not in HTTP_METHODS:
        raise ConnectorError("bad_request", f"unsupported method {method}")
    url = _resolve_url(conn, str(args.get("url") or ""))
    host = (urlparse(url).hostname or "").lower()
    cfg = conn.config or {}
    preset = cfg.get("preset", "none")
    cred = _has_credentials(conn)
    if cred and host not in _hosts_of(conn):
        raise ConnectorError("bad_request", "this connection's credentials can only be sent to: "
                                            + ", ".join(sorted(_hosts_of(conn)) or ["(no host configured)"]))
    headers: Dict[str, str] = {}
    for k, v in (args.get("headers") or {}).items():
        if not isinstance(k, str) or re.search(r"[\r\n:]", k) or "\n" in str(v) or "\r" in str(v):
            raise ConnectorError("bad_request", f"invalid header {k!r}")
        if k.lower() in _DROP_HEADERS or (cred and k.lower() in ("authorization", (cfg.get("header_name") or "").lower())):
            continue
        headers[k] = str(v)
    params: Dict[str, Any] = dict(args.get("query") or {})
    key = (conn.auth or {}).get("api_key", "") if cred else ""
    if cred:
        if preset == "bearer":
            headers["Authorization"] = f"Bearer {key}"
        elif preset == "header":
            headers[cfg.get("header_name") or "X-API-Key"] = key
        elif preset == "basic":
            headers["Authorization"] = "Basic " + base64.b64encode(f"{(conn.auth or {}).get('username', '')}:{key}".encode()).decode()
        elif preset == "query":
            params[cfg.get("query_param") or "api_key"] = key
    kw: Dict[str, Any] = {}
    given = [k for k in ("json", "form", "body") if args.get(k) is not None]
    if len(given) > 1:
        raise ConnectorError("bad_request", "pass only one of json, form, body")
    if args.get("json") is not None:
        kw["json"] = args["json"]
    elif args.get("form") is not None:
        kw["data"] = {k: str(v) for k, v in dict(args["form"]).items()}
    elif args.get("body") is not None:
        kw["content"] = str(args["body"]).encode()
    resp = await ctx.http.request(method, url, headers=headers, params=params or None, auth="none", check=False,
                                  follow_redirects=not cred, **kw)
    ctype = resp.headers.get("content-type", "")
    truncated = False
    body: Any
    if method == "HEAD":
        body = None
    elif "json" in ctype:
        try:
            body = resp.json()
        except ValueError:
            body = resp.text
    elif ctype.startswith("text/") or "xml" in ctype or not ctype:
        body = resp.text
    else:
        body = f"<{len(resp.content)} bytes of {ctype}>"
    if isinstance(body, str) and len(body) > HTTP_BODY_CHARS:
        body, truncated = body[:HTTP_BODY_CHARS], True
    elif body is not None and not isinstance(body, str) and len(json.dumps(body, default=str)) > HTTP_BODY_CHARS * 2:
        body, truncated = json.dumps(body, default=str)[:HTTP_BODY_CHARS], True
    shown_url = url
    out = {"status": resp.status_code, "ok": resp.status_code < 400, "url": shown_url,
           "headers": {k: v for k, v in resp.headers.items() if k.lower() in _SAFE_RESPONSE_HEADERS},
           "body": body, "truncated": truncated}
    return _redact_secret(out, key)


async def _http_connect(svc: Any, user_id: str, body: dict) -> Connection:
    preset = str(body.get("preset") or ("bearer" if body.get("api_key") else "none")).lower()
    if preset not in _PRESETS:
        raise ConnectorError("bad_request", f"preset must be one of {', '.join(_PRESETS)}")
    key = str(body.get("api_key") or "")
    if preset != "none" and not key:
        raise ConnectorError("bad_request", "api_key is required for this preset")
    header = str(body.get("header_name") or "X-API-Key")
    if preset == "header" and not re.fullmatch(r"[A-Za-z0-9-]{1,64}", header):
        raise ConnectorError("bad_request", "invalid header_name")
    base = str(body.get("base_url") or "").strip()
    if base:
        if urlparse(base).scheme not in ("http", "https") or not urlparse(base).hostname:
            raise ConnectorError("bad_request", "base_url must be an http(s) URL")
        if not await svc.http.guard(base):
            raise ConnectorError("bad_request", "base_url is blocked by the SSRF guard")
    hosts = [str(h).lower() for h in (body.get("allowed_hosts") or []) if h][:20]
    if preset != "none" and not (base or hosts):
        raise ConnectorError("bad_request", "credentials need a base_url or allowed_hosts so they are only sent there")
    auth: Dict[str, Any] = {"type": "api_key", "api_key": key}
    if body.get("username"):
        auth["username"] = str(body["username"])
    config = {"preset": preset, "base_url": base, "allowed_hosts": hosts, "header_name": header,
              "query_param": str(body.get("query_param") or "api_key")}
    label = str(body.get("label") or (urlparse(base).hostname if base else "") or "HTTP")[:80]
    return await svc.store.create(user_id, "http", label, auth, config=config)


def _http_def() -> ConnectorDef:
    return ConnectorDef(
        id="http", name="HTTP request", category="Developer", icon="http", auth_type="api_key", max_rps=5.0,
        description="Call any HTTP API with an optional stored credential. Requests to private networks are blocked.",
        scopes=["Send HTTP requests to the hosts you allow", "Use the API key you store here (never shown to the AI)"],
        connect=_http_connect,
        tools=[ToolSpec(
            "request", "Make an HTTP request (GET/POST/PUT/PATCH/DELETE...). The stored credential is attached for you; "
                       "url may be relative to the connection's base_url.",
            {"type": "object", "properties": {
                "method": {"type": "string", "enum": list(HTTP_METHODS)}, "url": {"type": "string"},
                "query": {"type": "object"}, "headers": {"type": "object"}, "json": {"type": "object"},
                "form": {"type": "object"}, "body": {"type": "string"}}, "required": ["url"]},
            _http_request, risk="write", untrusted=True, timeout=40.0,
            preview=lambda a: f"{str(a.get('method', 'GET')).upper()} {_trunc(str(a.get('url', '')), 120)}")],
    )


async def _webhook_send(conn: Connection, args: dict, ctx: Any) -> dict:
    url = (conn.config or {}).get("url")
    if not url:
        raise ConnectorError("bad_request", "this webhook connection has no target URL")
    payload = {"event": str(args.get("event") or "lumia.message"), "data": args.get("payload", {}), "sent_at": now_iso()}
    body = json.dumps(payload, ensure_ascii=False, default=str).encode()
    headers = {"Content-Type": "application/json", "User-Agent": "Lumia-OS-Webhook/1.0",
               "X-Lumia-Event": payload["event"], "X-Lumia-Delivery": uuid.uuid4().hex}
    secret = (conn.auth or {}).get("api_key", "")
    if secret:
        headers["X-Lumia-Signature"] = sign_hmac(secret, body)
    resp = await ctx.http.request("POST", url, headers=headers, content=body, auth="none", check=False, follow_redirects=False)
    text = resp.text[:2000]
    return {"status": resp.status_code, "ok": resp.status_code < 400, "body": _redact_secret(text, secret)}


async def _webhook_connect(svc: Any, user_id: str, body: dict) -> Connection:
    url = str(body.get("url") or "").strip()
    if urlparse(url).scheme not in ("http", "https") or not urlparse(url).hostname:
        raise ConnectorError("bad_request", "url must be an http(s) URL")
    if not await svc.http.guard(url):
        raise ConnectorError("bad_request", "url is blocked by the SSRF guard")
    secret = str(body.get("secret") or "")
    label = str(body.get("label") or urlparse(url).hostname)[:80]
    return await svc.store.create(user_id, "webhook", label, {"type": "api_key", "api_key": secret}, config={"url": url, "signed": bool(secret)})


def _webhook_def() -> ConnectorDef:
    return ConnectorDef(
        id="webhook", name="Webhooks", category="Developer", icon="webhook", auth_type="api_key", max_rps=5.0,
        description="Send events to a webhook URL (optionally HMAC-signed) and start automations from incoming webhooks.",
        scopes=["POST JSON events to the webhook URL you set", "Receive webhooks at your automation's private URL"],
        connect=_webhook_connect,
        tools=[ToolSpec(
            "send", "POST a JSON event to this connection's webhook URL. Signed with X-Lumia-Signature when a secret is set.",
            {"type": "object", "properties": {"event": {"type": "string"}, "payload": {"type": "object"}}, "required": ["payload"]},
            _webhook_send, risk="write", timeout=40.0, preview=lambda a: f"Send webhook event '{a.get('event', 'lumia.message')}'")],
        triggers=[TriggerSpec(
            "received", "Webhook received", "Runs when a request reaches the automation's webhook URL "
                                           "(POST /api/hooks/w/{token}, served by the automation engine).", kind="webhook",
            config_schema={"type": "object", "properties": {"secret": {"type": "string", "description": "optional HMAC secret"},
                                                            "schema": {"type": "object", "description": "JSON-schema filter"}}},
            output_schema={"type": "object", "properties": {"body": {"type": "object"}, "headers": {"type": "object"},
                                                            "query": {"type": "object"}}})],
    )


# ═════════════════════════════════════════════════════════════════════════════
# module contract
# ═════════════════════════════════════════════════════════════════════════════

def register(registry: Dict[str, ConnectorDef]) -> None:
    for d in (_telegram_def(), _notion_def(), _webhook_def(), _http_def()):
        registry[d.id] = d
    register_worker(telegram_poll_worker)


async def start(svc: Any) -> None:
    db = svc.db
    try:
        await db.telegram_links.create_index([("user_id", 1)])
        await db.telegram_updates.create_index("created_at", expireAfterSeconds=2 * 86400)
        await db.telegram_codes.create_index("created_at", expireAfterSeconds=LINK_TTL_SEC)
        await db.webhook_events.create_index("created_at", expireAfterSeconds=7 * 86400)
    except Exception:
        logger.exception("provider index setup failed")
    if svc.settings.telegram_bot_token:
        install_notifier(svc)
        if (svc.settings.telegram_mode or "").lower() != "polling":
            _spawn(svc, _set_webhook(svc))


async def stop(svc: Any) -> None:
    tasks = list(getattr(svc, "_tg_tasks", None) or [])
    for t in tasks:
        t.cancel()
    if tasks:
        await asyncio.gather(*tasks, return_exceptions=True)
    h = getattr(svc, "_tg_http", None)
    if h is not None:
        await h.aclose()
        svc._tg_http = None
