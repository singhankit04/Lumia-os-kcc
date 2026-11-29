"""Google Workspace connector (PRD v3 §7.3): Gmail, Calendar, Drive, Docs, Sheets over REST, one OAuth client.

* ONE connector id ``google``; ``tool_prefix`` is ``""`` so tool names are ``gmail_search``, ``calendar_list_events``...
* Incremental scopes: the default connect asks for narrow scopes only (``drive.file``, calendar events). Gmail and the
  wider scopes are opt-in per service: ``POST /api/connections/google/start {"scopes": scopes_for({...})}`` (the UI
  reads ``GET /api/connectors/google/scopes``). ``include_granted_scopes=true`` makes the grant cumulative.
* Triggers (poll): ``gmail.new_email``, ``calendar.event_starting``, ``calendar.event_created``, ``drive.file_changed``.
  Per-trigger settings (``query``, ``label_ids``, ``minutes``, ``calendar_id``) are read from the cursor dict the caller
  stores (extra keys are preserved), because ``poll(conn, cursor, ctx)`` receives no separate config.
* Gmail Pub/Sub push: ``POST /api/hooks/google/pubsub`` (404 unless ``GOOGLE_PUBSUB_TOPIC`` is set). Verified by a shared
  token (``?token=`` derived from JWT_SECRET, see ``pubsub_token``) or a Google OIDC bearer JWT (checked with Google's
  tokeninfo endpoint, audience = the endpoint URL). Verified pushes call every listener registered with
  ``add_push_listener(async fn(svc, conn, event))`` so the automation engine can poll immediately.
"""
from __future__ import annotations

import asyncio
import base64
import hashlib
import hmac
import json
import logging
import re
import time
import uuid
from datetime import datetime, timedelta, timezone
from email.message import EmailMessage
from email.policy import SMTP
from html.parser import HTMLParser
from typing import Any, Awaitable, Callable, Dict, List, Optional
from urllib.parse import quote

from fastapi import APIRouter, HTTPException, Request

from .core import Connection, ConnectorDef, ConnectorError, OAuthConfig, ToolSpec, TriggerSpec

logger = logging.getLogger(__name__)

GMAIL = "https://gmail.googleapis.com/gmail/v1/users/me"
CAL = "https://www.googleapis.com/calendar/v3"
DRIVE = "https://www.googleapis.com/drive/v3"
DRIVE_UPLOAD = "https://www.googleapis.com/upload/drive/v3"
DOCS = "https://docs.googleapis.com/v1/documents"
SHEETS = "https://sheets.googleapis.com/v4/spreadsheets"
USERINFO = "https://openidconnect.googleapis.com/v1/userinfo"
AUTHORIZE_URL = "https://accounts.google.com/o/oauth2/v2/auth"
TOKEN_URL = "https://oauth2.googleapis.com/token"
REVOKE_URL = "https://oauth2.googleapis.com/revoke"
TOKENINFO_URL = "https://oauth2.googleapis.com/tokeninfo"

_S = "https://www.googleapis.com/auth/"
BASE_SCOPES = ["openid", "email", "profile"]

# service -> level -> scopes. The first level of each service is the narrow default (None = opt-in only).
SERVICES: Dict[str, Dict[str, List[str]]] = {
    "gmail": {"read": [_S + "gmail.readonly"], "compose": [_S + "gmail.compose"], "send": [_S + "gmail.send"],
              "modify": [_S + "gmail.modify"]},
    "calendar": {"events": [_S + "calendar.events", _S + "calendar.calendarlist.readonly", _S + "calendar.freebusy"],
                 "readonly": [_S + "calendar.readonly"]},
    "drive": {"file": [_S + "drive.file"], "readonly": [_S + "drive.readonly"]},
    "docs": {"file": [_S + "drive.file"], "full": [_S + "documents"]},
    "sheets": {"file": [_S + "drive.file"], "full": [_S + "spreadsheets"]},
}
DEFAULT_SELECTION: Dict[str, List[str]] = {"calendar": ["events"], "drive": ["file"], "docs": ["file"], "sheets": ["file"]}
DEFAULT_SCOPES = BASE_SCOPES + SERVICES["drive"]["file"] + SERVICES["calendar"]["events"]
RESTRICTED = {_S + "gmail.readonly", _S + "gmail.modify", _S + "drive.readonly"}


def scopes_for(selection: Optional[Dict[str, Any]] = None) -> List[str]:
    """Scope list for ``{"gmail": ["read","send"], "calendar": ["events"], ...}`` (unknown names raise ValueError).
    ``None``/empty gives the narrow default set. Pass the result as ``scopes`` when starting the connect flow."""
    if not selection:
        return list(DEFAULT_SCOPES)
    out: List[str] = list(BASE_SCOPES)
    for svc, levels in selection.items():
        if svc not in SERVICES:
            raise ValueError(f"unknown Google service {svc!r}")
        if isinstance(levels, str):
            levels = [levels]
        for lv in levels or list(SERVICES[svc])[:1]:
            if lv not in SERVICES[svc]:
                raise ValueError(f"unknown level {lv!r} for {svc}")
            out += [s for s in SERVICES[svc][lv] if s not in out]
    return out


def scope_catalog() -> dict:
    return {"base": BASE_SCOPES, "default": DEFAULT_SCOPES, "restricted": sorted(RESTRICTED),
            "services": {k: {lv: sc for lv, sc in v.items()} for k, v in SERVICES.items()},
            "notes": ["Gmail is opt-in. Restricted scopes need Google verification for production.",
                      "While the Google Cloud app is in Testing, refresh tokens expire after 7 days."]}


# which granted scopes allow which kind of call
_ANY = {"https://mail.google.com/"}
NEED: Dict[str, set] = {
    "gmail.read": _ANY | {_S + "gmail.readonly", _S + "gmail.modify"},
    "gmail.draft": _ANY | {_S + "gmail.compose", _S + "gmail.modify"},
    "gmail.send": _ANY | {_S + "gmail.send", _S + "gmail.compose", _S + "gmail.modify"},
    "gmail.modify": _ANY | {_S + "gmail.modify"},
    "cal.read": {_S + "calendar", _S + "calendar.readonly", _S + "calendar.events", _S + "calendar.events.readonly"},
    "cal.write": {_S + "calendar", _S + "calendar.events"},
    "cal.list": {_S + "calendar", _S + "calendar.readonly", _S + "calendar.calendarlist.readonly", _S + "calendar.calendarlist"},
    "cal.busy": {_S + "calendar", _S + "calendar.readonly", _S + "calendar.freebusy"},
    "drive.read": {_S + "drive", _S + "drive.file", _S + "drive.readonly"},
    "drive.write": {_S + "drive", _S + "drive.file"},
    "docs": {_S + "documents", _S + "drive", _S + "drive.file"},
    "sheets": {_S + "spreadsheets", _S + "drive", _S + "drive.file"},
}
HINT = {"gmail": "Gmail", "cal": "Calendar", "drive": "Drive", "docs": "Docs", "sheets": "Sheets"}


def _need(conn: Connection, key: str) -> None:
    granted = set((conn.auth or {}).get("scopes") or [])
    if granted and not (granted & NEED[key]):
        svc = HINT[key.split(".")[0]]
        raise ConnectorError("auth", f"Google {svc} access ({key}) has not been granted. Reconnect Google and enable "
                                     f"{svc} (see GET /api/connectors/google/scopes).", 403)


# ── HTTP helpers ─────────────────────────────────────────────────────────────

async def _call(ctx: Any, method: str, url: str, **kw: Any):
    """ctx.http.request + Google quirks: 403 rateLimitExceeded/quota -> backoff retry; 403 scope -> clear auth error."""
    sleep = getattr(getattr(ctx.svc, "http", None), "sleep", asyncio.sleep)
    base = getattr(getattr(ctx.svc, "http", None), "backoff", 0.5)
    for attempt in range(4):
        try:
            return await ctx.http.request(method, url, **kw)
        except ConnectorError as exc:
            msg = str(exc.args[0] if exc.args else "").lower()
            if exc.status == 403 and ("rate limit" in msg or "quota" in msg or "ratelimit" in msg) and attempt < 3:
                await sleep(min(base * (2 ** attempt), 16.0))
                continue
            if exc.status == 403 and ("scope" in msg or "insufficient" in msg):
                raise ConnectorError("auth", "Google permission missing for this call: reconnect Google with the needed "
                                             "service/scope enabled. " + str(exc.args[0])[:150], 403) from exc
            raise
    raise ConnectorError("rate_limit", "Google rate limit; retries exhausted")  # pragma: no cover


async def _json(ctx: Any, method: str, url: str, **kw: Any) -> Any:
    resp = await _call(ctx, method, url, **kw)
    if not resp.content:
        return {}
    try:
        return resp.json()
    except ValueError:
        return {}


def _q(s: str) -> str:
    return quote(s, safe="")


def _clip(text: str, n: int) -> str:
    return text if len(text) <= n else text[:n] + "..."


def _obj(props: dict, required: Optional[list] = None) -> dict:
    out: dict = {"type": "object", "properties": props}
    if required:
        out["required"] = required
    return out


S = {"type": "string"}


def _str(desc: str) -> dict:
    return {"type": "string", "description": desc}


def _int(desc: str, lo: int = 1, hi: int = 100) -> dict:
    return {"type": "integer", "description": desc, "minimum": lo, "maximum": hi}


def _strs(desc: str) -> dict:
    return {"type": "array", "items": S, "description": desc}


def _limit(args: dict, key: str, default: int, hi: int) -> int:
    try:
        v = int(args.get(key) or default)
    except (TypeError, ValueError):
        v = default
    return max(1, min(v, hi))


def _need_arg(args: dict, *keys: str) -> None:
    missing = [k for k in keys if not args.get(k)]
    if missing:
        raise ConnectorError("bad_request", f"missing required argument(s): {', '.join(missing)}")


def _aslist(v: Any) -> List[str]:
    if not v:
        return []
    if isinstance(v, str):
        return [x.strip() for x in re.split(r"[,;]", v) if x.strip()]
    return [str(x).strip() for x in v if str(x).strip()]


# ── text helpers ─────────────────────────────────────────────────────────────

class _TextExtractor(HTMLParser):
    BLOCK = {"p", "div", "br", "tr", "li", "h1", "h2", "h3", "h4", "h5", "h6", "table", "blockquote", "ul", "ol"}

    def __init__(self) -> None:
        super().__init__(convert_charrefs=True)
        self.out: List[str] = []
        self.skip = 0
        self.href: Optional[str] = None

    def handle_starttag(self, tag: str, attrs: list) -> None:
        if tag in ("script", "style", "head"):
            self.skip += 1
        elif tag in self.BLOCK:
            self.out.append("\n")
            if tag == "li":
                self.out.append("- ")
        elif tag == "a":
            self.href = dict(attrs).get("href")

    def handle_endtag(self, tag: str) -> None:
        if tag in ("script", "style", "head"):
            self.skip = max(0, self.skip - 1)
        elif tag in self.BLOCK:
            self.out.append("\n")
        elif tag == "a" and self.href:
            if self.href.startswith("http"):
                self.out.append(f" ({self.href})")
            self.href = None

    def handle_data(self, data: str) -> None:
        if not self.skip:
            self.out.append(data)


def html_to_text(html: str) -> str:
    p = _TextExtractor()
    try:
        p.feed(html or "")
        p.close()
    except Exception:  # malformed markup: fall back to a crude strip
        return re.sub(r"<[^>]+>", " ", html or "")
    text = "".join(p.out)
    text = re.sub(r"[ \t\r\f\v ]+", " ", text)
    text = re.sub(r" ?\n ?", "\n", text)
    return re.sub(r"\n{2,}", "\n", text).strip()


def _b64d(data: str) -> bytes:
    return base64.urlsafe_b64decode(data + "=" * (-len(data) % 4))


def _decode_part(part: dict) -> str:
    data = (part.get("body") or {}).get("data")
    if not data:
        return ""
    charset = "utf-8"
    for h in part.get("headers") or []:
        if h.get("name", "").lower() == "content-type":
            m = re.search(r"charset=\"?([\w-]+)", h.get("value", ""), re.I)
            if m:
                charset = m.group(1)
    try:
        return _b64d(data).decode(charset, errors="replace")
    except LookupError:
        return _b64d(data).decode("utf-8", errors="replace")


def _walk(payload: dict):
    yield payload
    for p in payload.get("parts") or []:
        yield from _walk(p)


def message_body(payload: dict) -> str:
    """Decoded text of a Gmail message payload: text/plain preferred, html converted to text."""
    plain, html = [], []
    for p in _walk(payload or {}):
        if p.get("filename"):
            continue
        mt = p.get("mimeType", "")
        if mt == "text/plain":
            plain.append(_decode_part(p))
        elif mt == "text/html":
            html.append(_decode_part(p))
    if "".join(plain).strip():
        return "\n".join(plain).strip()
    return html_to_text("\n".join(html))


def message_attachments(msg_id: str, payload: dict) -> List[dict]:
    out = []
    for p in _walk(payload or {}):
        body = p.get("body") or {}
        if p.get("filename") and (body.get("attachmentId") or body.get("size")):
            out.append({"filename": p["filename"], "mime_type": p.get("mimeType", ""), "size": body.get("size", 0),
                        "attachment_id": body.get("attachmentId", ""), "message_id": msg_id})
    return out


def _hdrs(payload: dict) -> Dict[str, str]:
    return {h.get("name", "").lower(): h.get("value", "") for h in (payload or {}).get("headers") or []}


def _msg_summary(m: dict) -> dict:
    h = _hdrs(m.get("payload") or {})
    return {"id": m.get("id"), "thread_id": m.get("threadId"), "from": h.get("from", ""), "to": h.get("to", ""),
            "subject": h.get("subject", ""), "date": h.get("date", ""), "snippet": m.get("snippet", ""),
            "labels": m.get("labelIds", []), "unread": "UNREAD" in (m.get("labelIds") or [])}


def _msg_full(m: dict, max_chars: int) -> dict:
    h = _hdrs(m.get("payload") or {})
    body = message_body(m.get("payload") or {})
    out = _msg_summary(m)
    out.update({"cc": h.get("cc", ""), "message_id_header": h.get("message-id", ""), "body": _clip(body, max_chars),
                "body_truncated": len(body) > max_chars,
                "attachments": message_attachments(m.get("id", ""), m.get("payload") or {})})
    return out


# ── MIME ─────────────────────────────────────────────────────────────────────

def build_mime(to: Any = None, subject: str = "", body: str = "", cc: Any = None, bcc: Any = None, html: bool = False,
               sender: str = "", in_reply_to: str = "", references: str = "", attachments: Optional[list] = None) -> EmailMessage:
    msg = EmailMessage(policy=SMTP)
    if sender:
        msg["From"] = sender
    if _aslist(to):
        msg["To"] = ", ".join(_aslist(to))
    if _aslist(cc):
        msg["Cc"] = ", ".join(_aslist(cc))
    if _aslist(bcc):
        msg["Bcc"] = ", ".join(_aslist(bcc))
    msg["Subject"] = subject or ""
    msg["Message-ID"] = f"<{uuid.uuid4().hex}@lumia.local>"
    if in_reply_to:
        msg["In-Reply-To"] = in_reply_to
        msg["References"] = (references + " " + in_reply_to).strip() if in_reply_to not in references else references
    if html:
        msg.set_content(html_to_text(body) or " ", charset="utf-8")
        msg.add_alternative(body, subtype="html", charset="utf-8")
    else:
        msg.set_content(body or "", charset="utf-8")
    for a in attachments or []:
        name = str(a.get("filename") or "attachment")
        mime = str(a.get("mime_type") or "application/octet-stream")
        maintype, _, subtype = mime.partition("/")
        if a.get("content_base64"):
            data = base64.b64decode(a["content_base64"])
        else:
            data = str(a.get("content_text", "")).encode("utf-8")
        msg.add_attachment(data, maintype=maintype or "application", subtype=subtype or "octet-stream", filename=name)
    return msg


def encode_raw(msg: EmailMessage) -> str:
    return base64.urlsafe_b64encode(msg.as_bytes()).decode("ascii")


def _recipients_check(args: dict) -> None:
    if not _aslist(args.get("to")):
        raise ConnectorError("bad_request", "at least one recipient in `to` is required")
    for addr in _aslist(args.get("to")) + _aslist(args.get("cc")) + _aslist(args.get("bcc")):
        if "@" not in addr or "\n" in addr or "\r" in addr:
            raise ConnectorError("bad_request", f"invalid recipient {addr[:60]!r}")


def _no_crlf(value: str, what: str) -> str:
    if "\n" in (value or "") or "\r" in (value or ""):
        raise ConnectorError("bad_request", f"{what} must be a single line")
    return value or ""


# ── Gmail tools ──────────────────────────────────────────────────────────────

_META = ["From", "To", "Subject", "Date"]
_META_FIELDS = "id,threadId,labelIds,snippet,payload/headers"


async def _gm_meta(ctx: Any, mid: str) -> dict:
    return await _json(ctx, "GET", f"{GMAIL}/messages/{mid}",
                       params={"format": "metadata", "metadataHeaders": _META, "fields": _META_FIELDS})


async def gmail_search(conn, args, ctx):
    _need(conn, "gmail.read")
    params: Dict[str, Any] = {"maxResults": _limit(args, "max_results", 10, 50)}
    if args.get("query"):
        params["q"] = args["query"]
    if args.get("page_token"):
        params["pageToken"] = args["page_token"]
    if args.get("label_ids"):
        params["labelIds"] = _aslist(args["label_ids"])
    if args.get("include_spam_trash"):
        params["includeSpamTrash"] = "true"
    lst = await _json(ctx, "GET", f"{GMAIL}/messages", params=params)
    ids = [m["id"] for m in lst.get("messages", [])]
    metas = await asyncio.gather(*[_gm_meta(ctx, i) for i in ids]) if ids else []
    return {"items": [_msg_summary(m) for m in metas], "count": len(metas), "next_page_token": lst.get("nextPageToken"),
            "estimated_total": lst.get("resultSizeEstimate")}


async def gmail_get_thread(conn, args, ctx):
    _need(conn, "gmail.read")
    _need_arg(args, "thread_id")
    t = await _json(ctx, "GET", f"{GMAIL}/threads/{args['thread_id']}", params={"format": "full"})
    msgs = t.get("messages", [])
    total = _limit(args, "max_chars", 6000, 30000)
    per = max(400, total // max(1, len(msgs)))
    return {"id": t.get("id"), "messages": [_msg_full(m, per) for m in msgs], "count": len(msgs)}


async def gmail_get_message(conn, args, ctx):
    _need(conn, "gmail.read")
    _need_arg(args, "message_id")
    m = await _json(ctx, "GET", f"{GMAIL}/messages/{args['message_id']}", params={"format": "full"})
    return _msg_full(m, _limit(args, "max_chars", 6000, 30000))


async def gmail_list_labels(conn, args, ctx):
    _need(conn, "gmail.read")
    data = await _json(ctx, "GET", f"{GMAIL}/labels")
    return {"items": [{"id": l["id"], "name": l["name"], "type": l.get("type", "")} for l in data.get("labels", [])]}


async def _drafts_or_send(conn, args, ctx, send: bool, msg_extra: Optional[dict] = None) -> dict:
    _recipients_check(args)
    subject = _no_crlf(args.get("subject", ""), "subject")
    msg = build_mime(args.get("to"), subject, args.get("body", ""), args.get("cc"), args.get("bcc"),
                     bool(args.get("html")), conn.label if "@" in (conn.label or "") else "",
                     attachments=args.get("attachments"))
    body = {"raw": encode_raw(msg), **(msg_extra or {})}
    if args.get("thread_id"):
        body["threadId"] = args["thread_id"]
    if send:
        r = await _json(ctx, "POST", f"{GMAIL}/messages/send", json=body)
        return {"sent": True, "id": r.get("id"), "thread_id": r.get("threadId")}
    r = await _json(ctx, "POST", f"{GMAIL}/drafts", json={"message": body})
    return {"draft_id": r.get("id"), "message_id": (r.get("message") or {}).get("id"), "saved": True}


async def gmail_create_draft(conn, args, ctx):
    _need(conn, "gmail.draft")
    return await _drafts_or_send(conn, args, ctx, False)


async def gmail_send_email(conn, args, ctx):
    _need(conn, "gmail.send")
    return await _drafts_or_send(conn, args, ctx, True)


async def gmail_reply(conn, args, ctx):
    _need(conn, "gmail.send")
    _need_arg(args, "message_id", "body")
    orig = await _json(ctx, "GET", f"{GMAIL}/messages/{args['message_id']}",
                       params={"format": "metadata", "fields": "id,threadId,payload/headers",
                               "metadataHeaders": ["From", "To", "Cc", "Reply-To", "Subject", "Message-ID", "References"]})
    h = _hdrs(orig.get("payload") or {})
    me = (conn.label or "").lower()
    to = [h.get("reply-to") or h.get("from", "")]
    cc: List[str] = []
    if args.get("reply_all"):
        extra = _aslist(h.get("to", "")) + _aslist(h.get("cc", ""))
        cc = [a for a in extra if me not in a.lower() and a not in to]
    subj = h.get("subject", "")
    subj = subj if subj.lower().startswith("re:") else "Re: " + subj
    msg = build_mime(to, _no_crlf(subj, "subject"), args["body"], cc, None, bool(args.get("html")),
                     me if "@" in me else "", in_reply_to=h.get("message-id", ""), references=h.get("references", ""))
    body = {"raw": encode_raw(msg), "threadId": orig.get("threadId")}
    if args.get("as_draft"):
        r = await _json(ctx, "POST", f"{GMAIL}/drafts", json={"message": body})
        return {"draft_id": r.get("id"), "saved": True, "thread_id": orig.get("threadId")}
    r = await _json(ctx, "POST", f"{GMAIL}/messages/send", json=body)
    return {"sent": True, "id": r.get("id"), "thread_id": r.get("threadId"), "to": to, "cc": cc}


_SYSTEM_LABELS = {"INBOX", "SPAM", "TRASH", "UNREAD", "STARRED", "IMPORTANT", "SENT", "DRAFT", "CATEGORY_PERSONAL",
                  "CATEGORY_SOCIAL", "CATEGORY_PROMOTIONS", "CATEGORY_UPDATES", "CATEGORY_FORUMS"}


async def _label_ids(ctx: Any, names: List[str]) -> List[str]:
    if all(n.upper() in _SYSTEM_LABELS or re.fullmatch(r"Label_\d+", n) for n in names):
        return [n.upper() if n.upper() in _SYSTEM_LABELS else n for n in names]
    data = await _json(ctx, "GET", f"{GMAIL}/labels")
    by = {l["name"].lower(): l["id"] for l in data.get("labels", [])}
    out = []
    for n in names:
        if n.upper() in _SYSTEM_LABELS:
            out.append(n.upper())
        elif n.lower() in by:
            out.append(by[n.lower()])
        elif re.fullmatch(r"Label_\d+", n):
            out.append(n)
        else:
            raise ConnectorError("not_found", f"label {n!r} does not exist")
    return out


async def _modify(ctx: Any, args: dict, add: List[str], remove: List[str]) -> dict:
    if not (args.get("message_id") or args.get("thread_id")):
        raise ConnectorError("bad_request", "message_id or thread_id is required")
    body = {"addLabelIds": await _label_ids(ctx, add) if add else [],
            "removeLabelIds": await _label_ids(ctx, remove) if remove else []}
    if args.get("thread_id"):
        r = await _json(ctx, "POST", f"{GMAIL}/threads/{args['thread_id']}/modify", json=body)
        return {"thread_id": r.get("id", args["thread_id"]), "added": body["addLabelIds"], "removed": body["removeLabelIds"]}
    r = await _json(ctx, "POST", f"{GMAIL}/messages/{args['message_id']}/modify", json=body)
    return {"message_id": r.get("id", args["message_id"]), "labels": r.get("labelIds", []),
            "added": body["addLabelIds"], "removed": body["removeLabelIds"]}


async def gmail_modify_labels(conn, args, ctx):
    _need(conn, "gmail.modify")
    add, rem = _aslist(args.get("add")), _aslist(args.get("remove"))
    if not add and not rem:
        raise ConnectorError("bad_request", "give labels in `add` and/or `remove`")
    return await _modify(ctx, args, add, rem)


async def gmail_archive(conn, args, ctx):
    _need(conn, "gmail.modify")
    return await _modify(ctx, args, [], ["INBOX"])


async def gmail_trash(conn, args, ctx):
    _need(conn, "gmail.modify")
    if args.get("thread_id"):
        r = await _json(ctx, "POST", f"{GMAIL}/threads/{args['thread_id']}/trash")
        return {"trashed": True, "thread_id": r.get("id", args["thread_id"])}
    _need_arg(args, "message_id")
    r = await _json(ctx, "POST", f"{GMAIL}/messages/{args['message_id']}/trash")
    return {"trashed": True, "message_id": r.get("id", args["message_id"])}


# ── Calendar tools ───────────────────────────────────────────────────────────

def _parse_dt(v: str) -> datetime:
    d = datetime.fromisoformat(v.replace("Z", "+00:00"))
    return d if d.tzinfo else d.replace(tzinfo=timezone.utc)


def _when(v: Any, tz: str = "") -> dict:
    """'2026-12-01' -> all-day; ISO datetime -> dateTime (+ timeZone for naive values)."""
    if isinstance(v, dict):
        return v
    s = str(v or "").strip()
    if not s:
        raise ConnectorError("bad_request", "start/end is required (ISO 8601 date or datetime)")
    if re.fullmatch(r"\d{4}-\d{2}-\d{2}", s):
        return {"date": s}
    out: Dict[str, Any] = {"dateTime": s}
    if tz:
        out["timeZone"] = tz
    return out


def _event(e: dict, calendar_id: str = "") -> dict:
    meet = e.get("hangoutLink") or next((p.get("uri") for p in (e.get("conferenceData") or {}).get("entryPoints", [])
                                         if p.get("entryPointType") == "video"), "")
    return {k: v for k, v in {
        "id": e.get("id"), "calendar_id": calendar_id or None, "summary": e.get("summary", ""),
        "start": e.get("start", {}).get("dateTime") or e.get("start", {}).get("date"),
        "end": e.get("end", {}).get("dateTime") or e.get("end", {}).get("date"),
        "location": e.get("location"), "description": _clip(e.get("description", "") or "", 500) or None,
        "attendees": [{"email": a.get("email"), "response": a.get("responseStatus")} for a in e.get("attendees", [])] or None,
        "organizer": (e.get("organizer") or {}).get("email"), "status": e.get("status"), "html_link": e.get("htmlLink"),
        "meet_link": meet or None, "recurring_event_id": e.get("recurringEventId"), "created": e.get("created"),
        "updated": e.get("updated")}.items() if v not in (None, "")}


def _cal(args: dict) -> str:
    return _q(args.get("calendar_id") or "primary")


async def calendar_list_calendars(conn, args, ctx):
    _need(conn, "cal.list")
    items: List[dict] = []
    token = None
    for _ in range(10):
        r = await _json(ctx, "GET", f"{CAL}/users/me/calendarList",
                        params={"maxResults": 250, **({"pageToken": token} if token else {}),
                                "fields": "nextPageToken,items(id,summary,primary,accessRole,timeZone)"})
        items += [{"id": c["id"], "summary": c.get("summary", ""), "primary": bool(c.get("primary")),
                   "role": c.get("accessRole"), "time_zone": c.get("timeZone")} for c in r.get("items", [])]
        token = r.get("nextPageToken")
        if not token:
            break
    return {"items": items}


async def calendar_list_events(conn, args, ctx):
    _need(conn, "cal.read")
    now = datetime.now(timezone.utc)
    params: Dict[str, Any] = {"singleEvents": "true", "orderBy": "startTime", "maxResults": _limit(args, "max_results", 20, 250),
                              "timeMin": args.get("time_min") or now.isoformat(),
                              "timeMax": args.get("time_max") or (now + timedelta(days=7)).isoformat()}
    if args.get("time_zone"):
        params["timeZone"] = args["time_zone"]
    if args.get("query"):
        params["q"] = args["query"]
    if args.get("page_token"):
        params["pageToken"] = args["page_token"]
    r = await _json(ctx, "GET", f"{CAL}/calendars/{_cal(args)}/events", params=params)
    return {"items": [_event(e) for e in r.get("items", [])], "next_page_token": r.get("nextPageToken"),
            "time_zone": r.get("timeZone")}


async def calendar_get_event(conn, args, ctx):
    _need(conn, "cal.read")
    _need_arg(args, "event_id")
    return _event(await _json(ctx, "GET", f"{CAL}/calendars/{_cal(args)}/events/{_q(args['event_id'])}"))


def _event_body(args: dict, partial: bool) -> dict:
    tz = args.get("time_zone", "")
    body: Dict[str, Any] = {}
    for src, dst in (("summary", "summary"), ("description", "description"), ("location", "location")):
        if args.get(src) is not None:
            body[dst] = args[src]
    if args.get("start") is not None:
        body["start"] = _when(args["start"], tz)
    if args.get("end") is not None:
        body["end"] = _when(args["end"], tz)
    if args.get("attendees") is not None:
        body["attendees"] = [{"email": a} for a in _aslist(args["attendees"])]
    if args.get("recurrence"):
        body["recurrence"] = _aslist(args["recurrence"])
    return body


async def calendar_create_event(conn, args, ctx):
    _need(conn, "cal.write")
    _need_arg(args, "summary", "start", "end")
    body = _event_body(args, False)
    params: Dict[str, Any] = {"sendUpdates": args.get("send_updates") or ("all" if body.get("attendees") else "none")}
    if args.get("add_meet"):
        body["conferenceData"] = {"createRequest": {"requestId": uuid.uuid4().hex,
                                                     "conferenceSolutionKey": {"type": "hangoutsMeet"}}}
        params["conferenceDataVersion"] = 1
    return _event(await _json(ctx, "POST", f"{CAL}/calendars/{_cal(args)}/events", params=params, json=body))


async def calendar_update_event(conn, args, ctx):
    _need(conn, "cal.write")
    _need_arg(args, "event_id")
    body = _event_body(args, True)
    params: Dict[str, Any] = {"sendUpdates": args.get("send_updates") or "none"}
    if args.get("add_meet"):
        body["conferenceData"] = {"createRequest": {"requestId": uuid.uuid4().hex,
                                                     "conferenceSolutionKey": {"type": "hangoutsMeet"}}}
        params["conferenceDataVersion"] = 1
    if not body:
        raise ConnectorError("bad_request", "nothing to update")
    return _event(await _json(ctx, "PATCH", f"{CAL}/calendars/{_cal(args)}/events/{_q(args['event_id'])}", params=params, json=body))


async def calendar_delete_event(conn, args, ctx):
    _need(conn, "cal.write")
    _need_arg(args, "event_id")
    await _call(ctx, "DELETE", f"{CAL}/calendars/{_cal(args)}/events/{_q(args['event_id'])}",
                params={"sendUpdates": args.get("send_updates") or "none"})
    return {"deleted": True, "event_id": args["event_id"]}


def _merge_busy(spans: List[tuple]) -> List[tuple]:
    out: List[list] = []
    for a, b in sorted(spans):
        if out and a <= out[-1][1]:
            out[-1][1] = max(out[-1][1], b)
        else:
            out.append([a, b])
    return [(a, b) for a, b in out]


async def calendar_freebusy(conn, args, ctx):
    _need(conn, "cal.busy")
    _need_arg(args, "time_min", "time_max")
    ids = _aslist(args.get("calendar_ids")) or ["primary"]
    body = {"timeMin": args["time_min"], "timeMax": args["time_max"], "items": [{"id": i} for i in ids],
            **({"timeZone": args["time_zone"]} if args.get("time_zone") else {})}
    r = await _json(ctx, "POST", f"{CAL}/freeBusy", json=body)
    cals = r.get("calendars", {})
    spans = [(_parse_dt(b["start"]), _parse_dt(b["end"])) for c in cals.values() for b in c.get("busy", [])]
    merged = _merge_busy(spans)
    out: Dict[str, Any] = {"busy": [{"start": a.isoformat(), "end": b.isoformat()} for a, b in merged],
                           "calendars": {k: v.get("busy", []) for k, v in cals.items()},
                           "errors": {k: v.get("errors") for k, v in cals.items() if v.get("errors")} or None}
    if args.get("duration_minutes"):
        need = timedelta(minutes=int(args["duration_minutes"]))
        cur, end = _parse_dt(args["time_min"]), _parse_dt(args["time_max"])
        free = []
        for a, b in merged + [(end, end)]:
            if a - cur >= need:
                free.append({"start": cur.isoformat(), "end": min(a, end).isoformat()})
            cur = max(cur, b)
        out["free"] = free
    return {k: v for k, v in out.items() if v is not None}


# ── Drive tools ──────────────────────────────────────────────────────────────

_FILE_FIELDS = "id,name,mimeType,modifiedTime,size,webViewLink,parents,owners(emailAddress),trashed,shared"
_GDOC, _GSHEET, _GSLIDE, _GFOLDER = ("application/vnd.google-apps.document", "application/vnd.google-apps.spreadsheet",
                                    "application/vnd.google-apps.presentation", "application/vnd.google-apps.folder")


def _file(f: dict) -> dict:
    return {k: v for k, v in {"id": f.get("id"), "name": f.get("name"), "mime_type": f.get("mimeType"),
                              "modified": f.get("modifiedTime"), "size": f.get("size"), "link": f.get("webViewLink"),
                              "parents": f.get("parents"), "trashed": f.get("trashed") or None,
                              "owner": ((f.get("owners") or [{}])[0]).get("emailAddress")}.items() if v not in (None, "")}


def _drive_q(q: str) -> str:
    q = (q or "").strip()
    if q and not re.search(r"\b(contains|in|has)\b|[=<>]", q):
        esc = q.replace("\\", "\\\\").replace("'", "\\'")
        q = f"fullText contains '{esc}'"
    if "trashed" not in q:
        q = f"({q}) and trashed = false" if q else "trashed = false"
    return q


async def drive_search(conn, args, ctx):
    _need(conn, "drive.read")
    params: Dict[str, Any] = {"q": _drive_q(args.get("q", "")), "pageSize": _limit(args, "page_size", 20, 100),
                              "fields": f"nextPageToken,files({_FILE_FIELDS})", "orderBy": args.get("order_by") or "modifiedTime desc",
                              "supportsAllDrives": "true", "includeItemsFromAllDrives": "true"}
    if args.get("page_token"):
        params["pageToken"] = args["page_token"]
    r = await _json(ctx, "GET", f"{DRIVE}/files", params=params)
    return {"items": [_file(f) for f in r.get("files", [])], "next_page_token": r.get("nextPageToken")}


async def _meta(ctx: Any, file_id: str) -> dict:
    return await _json(ctx, "GET", f"{DRIVE}/files/{_q(file_id)}", params={"fields": _FILE_FIELDS, "supportsAllDrives": "true"})


async def drive_get_file(conn, args, ctx):
    _need(conn, "drive.read")
    _need_arg(args, "file_id")
    return _file(await _meta(ctx, args["file_id"]))


_TEXT_TYPES = ("text/", "application/json", "application/xml", "application/x-yaml", "application/javascript",
               "application/x-ndjson", "application/csv")


async def drive_read(conn, args, ctx):
    _need(conn, "drive.read")
    _need_arg(args, "file_id")
    cap = _limit(args, "max_chars", 6000, 50000)
    meta = await _meta(ctx, args["file_id"])
    mt = meta.get("mimeType", "")
    info = _file(meta)
    if mt in (_GDOC, _GSLIDE):
        resp = await _call(ctx, "GET", f"{DRIVE}/files/{_q(args['file_id'])}/export", params={"mimeType": "text/plain"})
    elif mt == _GSHEET:
        resp = await _call(ctx, "GET", f"{DRIVE}/files/{_q(args['file_id'])}/export", params={"mimeType": "text/csv"})
    elif mt.startswith(_TEXT_TYPES):
        resp = await _call(ctx, "GET", f"{DRIVE}/files/{_q(args['file_id'])}", params={"alt": "media", "supportsAllDrives": "true"})
    else:
        return {**info, "text": None, "note": f"{mt or 'this file type'} cannot be read as text; metadata only"}
    text = resp.content.decode("utf-8", errors="replace")
    return {**info, "text": _clip(text, cap), "truncated": len(text) > cap, "chars": len(text)}


async def drive_create_folder(conn, args, ctx):
    _need(conn, "drive.write")
    _need_arg(args, "name")
    body = {"name": args["name"], "mimeType": _GFOLDER, **({"parents": [args["parent_id"]]} if args.get("parent_id") else {})}
    return _file(await _json(ctx, "POST", f"{DRIVE}/files", params={"fields": _FILE_FIELDS, "supportsAllDrives": "true"}, json=body))


async def drive_upload(conn, args, ctx):
    _need(conn, "drive.write")
    _need_arg(args, "name")
    content = args.get("content", "")
    mime = args.get("mime_type") or "text/plain"
    meta: Dict[str, Any] = {"name": args["name"], **({"parents": [args["parent_id"]]} if args.get("parent_id") else {})}
    if args.get("convert_to_doc"):
        meta["mimeType"] = _GDOC
    boundary = "lumia" + uuid.uuid4().hex
    payload = (f"--{boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n{json.dumps(meta)}\r\n"
               f"--{boundary}\r\nContent-Type: {mime}; charset=UTF-8\r\n\r\n").encode() + str(content).encode("utf-8") + \
              f"\r\n--{boundary}--".encode()
    resp = await _call(ctx, "POST", f"{DRIVE_UPLOAD}/files", params={"uploadType": "multipart", "fields": _FILE_FIELDS,
                                                                      "supportsAllDrives": "true"},
                       content=payload, headers={"Content-Type": f"multipart/related; boundary={boundary}"})
    return _file(resp.json())


async def drive_move(conn, args, ctx):
    _need(conn, "drive.write")
    _need_arg(args, "file_id", "new_parent_id")
    cur = await _json(ctx, "GET", f"{DRIVE}/files/{_q(args['file_id'])}", params={"fields": "parents", "supportsAllDrives": "true"})
    params = {"addParents": args["new_parent_id"], "removeParents": ",".join(cur.get("parents", [])), "fields": _FILE_FIELDS,
              "supportsAllDrives": "true"}
    return _file(await _json(ctx, "PATCH", f"{DRIVE}/files/{_q(args['file_id'])}", params=params, json={}))


async def _share(ctx: Any, args: dict, ptype: str) -> dict:
    _need_arg(args, "file_id")
    role = args.get("role") or "reader"
    if role not in ("reader", "commenter", "writer"):
        raise ConnectorError("bad_request", "role must be reader, commenter or writer")
    perm: Dict[str, Any] = {"type": ptype, "role": role}
    params: Dict[str, Any] = {"supportsAllDrives": "true", "fields": "id,type,role,emailAddress"}
    if ptype in ("user", "group"):
        _need_arg(args, "email")
        perm["emailAddress"] = args["email"]
        params["sendNotificationEmail"] = "true" if args.get("notify", True) else "false"
        if args.get("message"):
            params["emailMessage"] = args["message"]
    elif ptype == "domain":
        _need_arg(args, "domain")
        perm["domain"] = args["domain"]
    r = await _json(ctx, "POST", f"{DRIVE}/files/{_q(args['file_id'])}/permissions", params=params, json=perm)
    return {"shared": True, "permission_id": r.get("id"), "type": ptype, "role": role, "email": r.get("emailAddress")}


async def drive_share(conn, args, ctx):
    _need(conn, "drive.write")
    ptype = args.get("type") or "user"
    if ptype not in ("user", "group"):
        raise ConnectorError("bad_request", "drive_share only shares with a user or group; use drive_share_public for "
                                            "anyone-with-the-link or a whole domain")
    return await _share(ctx, args, ptype)


async def drive_share_public(conn, args, ctx):
    _need(conn, "drive.write")
    ptype = args.get("type") or "anyone"
    if ptype not in ("anyone", "domain"):
        raise ConnectorError("bad_request", "type must be 'anyone' or 'domain'")
    return await _share(ctx, args, ptype)


async def drive_trash(conn, args, ctx):
    _need(conn, "drive.write")
    _need_arg(args, "file_id")
    r = await _json(ctx, "PATCH", f"{DRIVE}/files/{_q(args['file_id'])}", params={"supportsAllDrives": "true", "fields": "id,name,trashed"},
                    json={"trashed": True})
    return {"trashed": bool(r.get("trashed", True)), "id": r.get("id", args["file_id"]), "name": r.get("name")}


# ── Docs tools ───────────────────────────────────────────────────────────────

def _utf16(s: str) -> int:
    return len(s.encode("utf-16-le")) // 2


def _para_text(p: dict) -> str:
    out = []
    for el in p.get("elements", []):
        tr = el.get("textRun")
        if not tr:
            continue
        t = tr.get("content", "")
        core = t.strip("\n")
        st = tr.get("textStyle") or {}
        if core.strip():
            lead, trail = core[:len(core) - len(core.lstrip())], core[len(core.rstrip()):]
            mid = core.strip()
            if st.get("bold"):
                mid = f"**{mid}**"
            if st.get("italic"):
                mid = f"*{mid}*"
            if (st.get("link") or {}).get("url"):
                mid = f"[{mid}]({st['link']['url']})"
            core = lead + mid + trail
        out.append(core)
    return "".join(out)


def doc_to_markdown(doc: dict) -> str:
    lines: List[str] = []
    for el in (doc.get("body") or {}).get("content", []):
        if "paragraph" in el:
            p = el["paragraph"]
            text = _para_text(p)
            style = (p.get("paragraphStyle") or {}).get("namedStyleType", "")
            m = re.fullmatch(r"HEADING_(\d)", style)
            if style == "TITLE":
                text = "# " + text
            elif m:
                text = "#" * int(m.group(1)) + " " + text
            elif p.get("bullet") and text.strip():
                text = "  " * int(p["bullet"].get("nestingLevel", 0)) + "- " + text
            lines.append(text)
        elif "table" in el:
            for row in el["table"].get("tableRows", []):
                cells = []
                for c in row.get("tableCells", []):
                    cells.append(" ".join(_para_text(x["paragraph"]).strip() for x in c.get("content", []) if "paragraph" in x))
                lines.append("| " + " | ".join(cells) + " |")
    return re.sub(r"\n{3,}", "\n\n", "\n".join(lines)).strip()


async def docs_get_document(conn, args, ctx):
    _need(conn, "docs")
    _need_arg(args, "document_id")
    d = await _json(ctx, "GET", f"{DOCS}/{_q(args['document_id'])}")
    text = doc_to_markdown(d)
    cap = _limit(args, "max_chars", 6000, 50000)
    return {"id": d.get("documentId"), "title": d.get("title"), "text": _clip(text, cap), "truncated": len(text) > cap,
            "chars": len(text)}


def markdown_requests(text: str, start: int = 1) -> List[dict]:
    """insertText + heading styles for '# ' lines (indices in UTF-16 code units, as the Docs API wants)."""
    lines, plain, heads, pos = text.split("\n"), [], [], start
    for ln in lines:
        m = re.match(r"(#{1,6})\s+(.*)", ln)
        body = m.group(2) if m else ln
        if m:
            heads.append((pos, pos + _utf16(body) + 1, len(m.group(1))))
        plain.append(body)
        pos += _utf16(body) + 1
    reqs: List[dict] = [{"insertText": {"location": {"index": start}, "text": "\n".join(plain)}}]
    for a, b, lvl in heads:
        reqs.append({"updateParagraphStyle": {"range": {"startIndex": a, "endIndex": b},
                                              "paragraphStyle": {"namedStyleType": f"HEADING_{lvl}"}, "fields": "namedStyleType"}})
    return reqs


async def docs_create_document(conn, args, ctx):
    _need(conn, "docs")
    _need_arg(args, "title")
    d = await _json(ctx, "POST", DOCS, json={"title": args["title"]})
    did = d.get("documentId")
    if args.get("content") and did:
        await _json(ctx, "POST", f"{DOCS}/{did}:batchUpdate", json={"requests": markdown_requests(args["content"])})
    return {"document_id": did, "title": d.get("title"), "url": f"https://docs.google.com/document/d/{did}/edit"}


async def docs_append_text(conn, args, ctx):
    _need(conn, "docs")
    _need_arg(args, "document_id", "text")
    text = args["text"] if args["text"].startswith("\n") or not args.get("new_paragraph", True) else "\n" + args["text"]
    r = await _json(ctx, "POST", f"{DOCS}/{_q(args['document_id'])}:batchUpdate",
                    json={"requests": [{"insertText": {"endOfSegmentLocation": {}, "text": text}}]})
    return {"appended": True, "document_id": r.get("documentId", args["document_id"]), "chars": len(args["text"])}


async def docs_replace_text(conn, args, ctx):
    _need(conn, "docs")
    _need_arg(args, "document_id", "find")
    req = {"replaceAllText": {"containsText": {"text": args["find"], "matchCase": bool(args.get("match_case", True))},
                              "replaceText": args.get("replace", "")}}
    r = await _json(ctx, "POST", f"{DOCS}/{_q(args['document_id'])}:batchUpdate", json={"requests": [req]})
    n = ((r.get("replies") or [{}])[0].get("replaceAllText") or {}).get("occurrencesChanged", 0)
    return {"document_id": args["document_id"], "occurrences_changed": n}


# ── Sheets tools ─────────────────────────────────────────────────────────────

def _grid(values: Any) -> List[list]:
    if isinstance(values, str):
        try:
            values = json.loads(values)
        except ValueError:
            raise ConnectorError("bad_request", "values must be a 2D array")
    if not isinstance(values, list) or not values:
        raise ConnectorError("bad_request", "values must be a non-empty 2D array of rows")
    return [r if isinstance(r, list) else [r] for r in values]


async def sheets_get_values(conn, args, ctx):
    _need(conn, "sheets")
    _need_arg(args, "spreadsheet_id", "range")
    r = await _json(ctx, "GET", f"{SHEETS}/{_q(args['spreadsheet_id'])}/values/{_q(args['range'])}",
                    params={"valueRenderOption": args.get("render") or "FORMATTED_VALUE"})
    rows = r.get("values", [])
    cap = _limit(args, "max_rows", 100, 500)
    return {"range": r.get("range"), "rows": rows[:cap], "total_rows": len(rows), "truncated": len(rows) > cap}


async def sheets_update_values(conn, args, ctx):
    _need(conn, "sheets")
    _need_arg(args, "spreadsheet_id", "range", "values")
    r = await _json(ctx, "PUT", f"{SHEETS}/{_q(args['spreadsheet_id'])}/values/{_q(args['range'])}",
                    params={"valueInputOption": args.get("input") or "USER_ENTERED"}, json={"values": _grid(args["values"])})
    return {"updated_range": r.get("updatedRange"), "updated_cells": r.get("updatedCells"), "updated_rows": r.get("updatedRows")}


async def sheets_append_values(conn, args, ctx):
    _need(conn, "sheets")
    _need_arg(args, "spreadsheet_id", "range", "values")
    r = await _json(ctx, "POST", f"{SHEETS}/{_q(args['spreadsheet_id'])}/values/{_q(args['range'])}:append",
                    params={"valueInputOption": args.get("input") or "USER_ENTERED", "insertDataOption": "INSERT_ROWS"},
                    json={"values": _grid(args["values"])})
    u = r.get("updates") or {}
    return {"updated_range": u.get("updatedRange"), "updated_rows": u.get("updatedRows"), "updated_cells": u.get("updatedCells")}


async def sheets_create_spreadsheet(conn, args, ctx):
    _need(conn, "sheets")
    _need_arg(args, "title")
    body: Dict[str, Any] = {"properties": {"title": args["title"]}}
    if args.get("sheet_titles"):
        body["sheets"] = [{"properties": {"title": t}} for t in _aslist(args["sheet_titles"])]
    r = await _json(ctx, "POST", SHEETS, json=body)
    return {"spreadsheet_id": r.get("spreadsheetId"), "url": r.get("spreadsheetUrl"),
            "sheets": [s.get("properties", {}).get("title") for s in r.get("sheets", [])]}


async def sheets_add_sheet(conn, args, ctx):
    _need(conn, "sheets")
    _need_arg(args, "spreadsheet_id", "title")
    r = await _json(ctx, "POST", f"{SHEETS}/{_q(args['spreadsheet_id'])}:batchUpdate",
                    json={"requests": [{"addSheet": {"properties": {"title": args["title"]}}}]})
    p = ((r.get("replies") or [{}])[0].get("addSheet") or {}).get("properties", {})
    return {"sheet_id": p.get("sheetId"), "title": p.get("title", args["title"])}


# ── triggers (poll) ──────────────────────────────────────────────────────────

async def _gmail_profile(ctx: Any) -> dict:
    return await _json(ctx, "GET", f"{GMAIL}/profile")


async def _gm_ids(ctx: Any, q: str, label_ids: List[str], limit: int = 50) -> List[str]:
    params: Dict[str, Any] = {"maxResults": limit}
    if q:
        params["q"] = q
    if label_ids:
        params["labelIds"] = label_ids
    return [m["id"] for m in (await _json(ctx, "GET", f"{GMAIL}/messages", params=params)).get("messages", [])]


def _mail_event(m: dict) -> dict:
    s = _msg_summary(m)
    return {"dedupe_key": f"gmail:{s['id']}", "message_id": s["id"], "thread_id": s["thread_id"], "from": s["from"],
            "to": s["to"], "subject": s["subject"], "date": s["date"], "snippet": s["snippet"], "labels": s["labels"]}


async def poll_gmail_new_email(conn, cursor, ctx):
    cur = dict(cursor or {})
    q, labels = cur.get("query", ""), _aslist(cur.get("label_ids")) or ["INBOX"]
    if not cur.get("history_id"):  # first run: remember "now", emit nothing
        prof = await _gmail_profile(ctx)
        return [], {**cur, "history_id": str(prof.get("historyId", "")), "polled_at": int(time.time())}
    ids: List[str] = []
    new_hist = cur["history_id"]
    try:
        token = None
        for _ in range(10):
            params: Dict[str, Any] = {"startHistoryId": cur["history_id"], "historyTypes": "messageAdded", "labelId": labels[0],
                                      "maxResults": 100, **({"pageToken": token} if token else {})}
            r = await _json(ctx, "GET", f"{GMAIL}/history", params=params)
            for h in r.get("history", []):
                ids += [a["message"]["id"] for a in h.get("messagesAdded", [])
                        if labels[0] in (a["message"].get("labelIds") or [labels[0]])]
            new_hist = str(r.get("historyId") or new_hist)
            token = r.get("nextPageToken")
            if not token:
                break
    except ConnectorError as exc:
        if exc.status != 404:
            raise
        # history expired: fall back to a query since the last poll, and restart the cursor from the profile
        since = int(cur.get("polled_at") or time.time() - 3600)
        ids = await _gm_ids(ctx, f"{q} after:{since}".strip(), labels)
        new_hist = str((await _gmail_profile(ctx)).get("historyId", ""))
    ids = list(dict.fromkeys(ids))
    if q and ids:
        allowed = set(await _gm_ids(ctx, q, labels, 100))
        ids = [i for i in ids if i in allowed]
    events: List[dict] = []
    for m in await asyncio.gather(*[_gm_meta(ctx, i) for i in ids[:50]]):
        events.append(_mail_event(m))
    return events, {**cur, "history_id": new_hist, "polled_at": int(time.time())}


async def poll_calendar_event_starting(conn, cursor, ctx):
    cur = dict(cursor or {})
    minutes = int(cur.get("minutes") or 15)
    cal = cur.get("calendar_id") or "primary"
    now = datetime.now(timezone.utc)
    r = await _json(ctx, "GET", f"{CAL}/calendars/{_q(cal)}/events",
                    params={"singleEvents": "true", "orderBy": "startTime", "timeMin": now.isoformat(),
                            "timeMax": (now + timedelta(minutes=minutes)).isoformat(), "maxResults": 50})
    seen = list(cur.get("notified") or [])
    events: List[dict] = []
    for e in r.get("items", []):
        if e.get("status") == "cancelled" or "dateTime" not in (e.get("start") or {}):
            continue
        key = f"{e['id']}@{e['start']['dateTime']}"
        if key in seen:
            continue
        seen.append(key)
        start = _parse_dt(e["start"]["dateTime"])
        ev = _event(e, cal)
        ev.update({"dedupe_key": f"cal_start:{key}", "event_id": e["id"],
                   "minutes_until": max(0, int((start - now).total_seconds() // 60))})
        events.append(ev)
    return events, {**cur, "notified": seen[-200:]}


async def _calendar_full_sync(ctx: Any, cal: str) -> str:
    token = None
    for _ in range(20):
        r = await _json(ctx, "GET", f"{CAL}/calendars/{_q(cal)}/events",
                        params={"maxResults": 250, "showDeleted": "false", "singleEvents": "true",
                                **({"pageToken": token} if token else {}),
                                "fields": "nextPageToken,nextSyncToken,items(id)"})
        token = r.get("nextPageToken")
        if not token:
            return r.get("nextSyncToken", "")
    return ""


async def poll_calendar_event_created(conn, cursor, ctx):
    cur = dict(cursor or {})
    cal = cur.get("calendar_id") or "primary"
    now_iso = datetime.now(timezone.utc).isoformat()
    if not cur.get("sync_token"):
        return [], {**cur, "sync_token": await _calendar_full_sync(ctx, cal), "since": now_iso}
    since = _parse_dt(cur["since"]) if cur.get("since") else datetime.now(timezone.utc)
    events: List[dict] = []
    token, page = None, None
    try:
        for _ in range(20):
            params: Dict[str, Any] = {"syncToken": cur["sync_token"], "maxResults": 250, "singleEvents": "true",
                                      **({"pageToken": page} if page else {})}
            r = await _json(ctx, "GET", f"{CAL}/calendars/{_q(cal)}/events", params=params)
            for e in r.get("items", []):
                if e.get("status") == "cancelled" or not e.get("created"):
                    continue
                if _parse_dt(e["created"]) >= since - timedelta(seconds=5):
                    ev = _event(e, cal)
                    ev.update({"dedupe_key": f"cal_created:{e['id']}", "event_id": e["id"]})
                    events.append(ev)
            page = r.get("nextPageToken")
            token = r.get("nextSyncToken") or token
            if not page:
                break
    except ConnectorError as exc:
        if exc.status != 410:
            raise
        # sync token expired: full resync; events created in between cannot be told apart, so emit none
        return [], {**cur, "sync_token": await _calendar_full_sync(ctx, cal), "since": now_iso, "resynced": True}
    return events, {**cur, "sync_token": token or cur["sync_token"], "since": now_iso}


async def poll_drive_file_changed(conn, cursor, ctx):
    cur = dict(cursor or {})
    if not cur.get("page_token"):
        r = await _json(ctx, "GET", f"{DRIVE}/changes/startPageToken", params={"supportsAllDrives": "true"})
        return [], {**cur, "page_token": r.get("startPageToken", "")}
    events: List[dict] = []
    page = cur["page_token"]
    new_start = page
    for _ in range(20):
        r = await _json(ctx, "GET", f"{DRIVE}/changes",
                        params={"pageToken": page, "pageSize": 100, "includeRemoved": "true", "supportsAllDrives": "true",
                                "includeItemsFromAllDrives": "true",
                                "fields": f"nextPageToken,newStartPageToken,changes(fileId,removed,time,file({_FILE_FIELDS}))"})
        for c in r.get("changes", []):
            f = c.get("file") or {}
            if cur.get("folder_id") and cur["folder_id"] not in (f.get("parents") or []):
                continue
            events.append({"dedupe_key": f"drive:{c.get('fileId')}@{f.get('modifiedTime') or c.get('time')}",
                           "file_id": c.get("fileId"), "removed": bool(c.get("removed")), "time": c.get("time"), **_file(f)})
        if r.get("nextPageToken"):
            page = r["nextPageToken"]
            continue
        new_start = r.get("newStartPageToken") or page
        break
    return events, {**cur, "page_token": new_start}


# ── account, health, watch ───────────────────────────────────────────────────

async def label_from(http: Any, body: dict) -> str:
    resp = await http.request("GET", USERINFO, headers={"Authorization": f"Bearer {body.get('access_token', '')}"})
    return str(resp.json().get("email", ""))


async def health(conn: Connection, ctx: Any) -> None:
    await _call(ctx, "GET", USERINFO)
    await _maybe_watch(conn, ctx)


def _push_enabled(ctx: Any) -> bool:
    return bool(getattr(ctx.settings, "google_pubsub_topic", ""))


async def _maybe_watch(conn: Connection, ctx: Any) -> None:
    """(Re)register Gmail push (watches expire after 7 days; the daily health check renews). Best effort."""
    if not _push_enabled(ctx) or not (set((conn.auth or {}).get("scopes") or []) & NEED["gmail.read"]):
        return
    try:
        await _json(ctx, "POST", f"{GMAIL}/watch", json={"topicName": ctx.settings.google_pubsub_topic, "labelIds": ["INBOX"]})
    except ConnectorError as exc:
        logger.info("gmail watch not registered: %s", exc)


async def on_connect(conn: Connection, svc: Any) -> None:
    ctx = svc._ctx(conn, svc.registry.get("google"), "api")
    await _maybe_watch(conn, ctx)


# ── Pub/Sub push endpoint ────────────────────────────────────────────────────

router = APIRouter(tags=["google"])
PUSH_LISTENERS: List[Callable[..., Awaitable[None]]] = []


def add_push_listener(fn: Callable[..., Awaitable[None]]) -> None:
    """Register ``async fn(svc, conn, event)``; event = {"trigger": "gmail.new_email", "history_id": str, "email": str}."""
    if fn not in PUSH_LISTENERS:
        PUSH_LISTENERS.append(fn)


def pubsub_token(settings: Any) -> str:
    """Shared secret for the push subscription URL: ``.../api/hooks/google/pubsub?token=<this>``."""
    key = (getattr(settings, "jwt_secret", "") or getattr(settings, "encryption_key", "") or "").encode()
    return hmac.new(key, b"lumia-google-pubsub-v1", hashlib.sha256).hexdigest()[:40]


async def _verify_pubsub(request: Request, svc: Any) -> bool:
    settings = svc.settings
    tok = request.query_params.get("token", "")
    if tok and hmac.compare_digest(tok, pubsub_token(settings)):
        return True
    auth = request.headers.get("authorization", "")
    if not auth.lower().startswith("bearer ") or len(auth) < 40:
        return False
    audience = f"{settings.public_base_url.rstrip('/')}/api/hooks/google/pubsub"
    try:
        resp = await svc.http.request("GET", TOKENINFO_URL, params={"id_token": auth[7:].strip()}, check=False)
        info = resp.json() if resp.status_code == 200 else {}
    except Exception:
        return False
    return bool(info and info.get("iss") in ("accounts.google.com", "https://accounts.google.com")
                and info.get("aud") == audience and str(info.get("email_verified")).lower() == "true"
                and str(info.get("email", "")).endswith(".gserviceaccount.com")
                and float(info.get("exp", 0)) > time.time())


@router.post("/hooks/google/pubsub")
async def pubsub_push(request: Request):
    from . import get_service  # late: package imports this module lazily
    ctx = request.app.state.ctx
    if not getattr(ctx.settings, "google_pubsub_topic", ""):
        raise HTTPException(404, "Not found")
    svc = get_service(ctx)
    if not await _verify_pubsub(request, svc):
        raise HTTPException(401, "invalid push credentials")
    try:
        envelope = await request.json()
        data = json.loads(_b64d(envelope["message"]["data"]).decode("utf-8"))
        email, hist = str(data["emailAddress"]), str(data.get("historyId", ""))
    except Exception:
        return {"ok": True, "ignored": "malformed"}  # ack: a retry would never succeed
    delivered = 0
    for conn in await svc.store.all_active("google"):
        if (conn.label or "").lower() != email.lower():
            continue
        try:
            await svc.db.google_push.update_one({"_id": conn.id}, {"$set": {"history_id": hist, "at": time.time(), "user_id": conn.user_id}},
                                                upsert=True)
        except Exception:
            logger.debug("push hint not stored", exc_info=True)
        for fn in list(PUSH_LISTENERS):
            try:
                await fn(svc, conn, {"trigger": "gmail.new_email", "history_id": hist, "email": email})
                delivered += 1
            except Exception:
                logger.exception("google push listener failed")
    return {"ok": True, "delivered": delivered}


@router.get("/connectors/google/scopes")
async def google_scopes():
    """Static scope catalog for the connect UI (no secrets)."""
    return scope_catalog()


# ── definition ───────────────────────────────────────────────────────────────

def _t(name, desc, params, handler, risk="read", untrusted=False, preview=None, timeout=30.0) -> ToolSpec:
    return ToolSpec(name=name, description=desc, params=params, handler=handler, risk=risk, untrusted=untrusted,
                    preview=preview, timeout=timeout)


def _p_send(a: dict) -> str:
    return f"Send email to {', '.join(_aslist(a.get('to'))) or '(no recipient)'}, subject {_clip(str(a.get('subject', '')), 80)!r}"


def _p_draft(a: dict) -> str:
    return f"Save draft to {', '.join(_aslist(a.get('to'))) or '(no recipient)'}, subject {_clip(str(a.get('subject', '')), 80)!r}"


_MSG_ID = _str("Gmail message id")
_FILE_ID = _str("Drive file id")
_CAL_ID = _str("Calendar id (default primary)")
_EVENT_PROPS = {
    "summary": _str("Title"), "start": _str("ISO 8601 datetime (e.g. 2026-12-01T10:00:00+05:30) or date for all-day"),
    "end": _str("ISO 8601 datetime or date"), "time_zone": _str("IANA time zone for naive datetimes"),
    "attendees": _strs("Attendee emails"), "description": S, "location": S, "calendar_id": _CAL_ID,
    "add_meet": {"type": "boolean", "description": "Attach a Google Meet link"},
    "send_updates": {"type": "string", "enum": ["all", "externalOnly", "none"]}}

TOOLS: List[ToolSpec] = [
    # Gmail
    _t("gmail_search", "Search Gmail with Gmail query syntax (from:, subject:, is:unread, newer_than:7d ...). Returns sender, subject, snippet, date.",
       _obj({"query": _str("Gmail search query"), "max_results": _int("Max results (default 10)", 1, 50),
             "page_token": S, "label_ids": _strs("Restrict to label ids"), "include_spam_trash": {"type": "boolean"}}),
       gmail_search, untrusted=True),
    _t("gmail_get_thread", "Read a Gmail thread: decoded plain text of each message plus an attachment listing.",
       _obj({"thread_id": _str("Thread id"), "max_chars": _int("Total body chars (default 6000)", 500, 30000)}, ["thread_id"]),
       gmail_get_thread, untrusted=True),
    _t("gmail_get_message", "Read one Gmail message (decoded text, headers, attachment listing).",
       _obj({"message_id": _MSG_ID, "max_chars": _int("Body chars (default 6000)", 500, 30000)}, ["message_id"]),
       gmail_get_message, untrusted=True),
    _t("gmail_list_labels", "List Gmail labels (id, name).", _obj({}), gmail_list_labels),
    _t("gmail_create_draft", "Create a Gmail draft (not sent). Optionally continue a thread via thread_id.",
       _obj({"to": _strs("Recipients"), "subject": S, "body": S, "cc": _strs("Cc"), "bcc": _strs("Bcc"),
             "html": {"type": "boolean", "description": "Body is HTML"}, "thread_id": S,
             "attachments": {"type": "array", "items": _obj({"filename": S, "mime_type": S, "content_text": S, "content_base64": S}),
                             "description": "Optional attachments"}}, ["to", "subject", "body"]),
       gmail_create_draft, risk="write", preview=_p_draft),
    _t("gmail_send_email", "Send an email from the user's Gmail account. Always requires approval.",
       _obj({"to": _strs("Recipients"), "subject": S, "body": S, "cc": _strs("Cc"), "bcc": _strs("Bcc"),
             "html": {"type": "boolean", "description": "Body is HTML"}, "thread_id": S,
             "attachments": {"type": "array", "items": _obj({"filename": S, "mime_type": S, "content_text": S, "content_base64": S}),
                             "description": "Optional attachments"}}, ["to", "subject", "body"]),
       gmail_send_email, risk="write", preview=_p_send),
    _t("gmail_reply", "Reply to a Gmail message, keeping the thread (In-Reply-To/References set). reply_all adds Cc.",
       _obj({"message_id": _MSG_ID, "body": S, "reply_all": {"type": "boolean"}, "html": {"type": "boolean"},
             "as_draft": {"type": "boolean", "description": "Save as draft instead of sending"}}, ["message_id", "body"]),
       gmail_reply, risk="write",
       preview=lambda a: f"{'Save reply draft to' if a.get('as_draft') else 'Send reply to'} message {a.get('message_id', '')}: {_clip(str(a.get('body', '')), 80)!r}"),
    _t("gmail_modify_labels", "Add/remove labels (names or ids) on a message or thread.",
       _obj({"message_id": _MSG_ID, "thread_id": S, "add": _strs("Labels to add"), "remove": _strs("Labels to remove")}),
       gmail_modify_labels, risk="write",
       preview=lambda a: f"Change labels (+{', '.join(_aslist(a.get('add')))} -{', '.join(_aslist(a.get('remove')))}) on {a.get('thread_id') or a.get('message_id')}"),
    _t("gmail_archive", "Archive a message or thread (remove from Inbox).", _obj({"message_id": _MSG_ID, "thread_id": S}),
       gmail_archive, risk="write", preview=lambda a: f"Archive {'thread ' + a['thread_id'] if a.get('thread_id') else 'message ' + str(a.get('message_id'))}"),
    _t("gmail_trash", "Move a message or thread to Trash.", _obj({"message_id": _MSG_ID, "thread_id": S}),
       gmail_trash, risk="destructive", preview=lambda a: f"Move to Trash: {'thread ' + a['thread_id'] if a.get('thread_id') else 'message ' + str(a.get('message_id'))}"),
    # Calendar
    _t("calendar_list_calendars", "List the user's calendars.", _obj({}), calendar_list_calendars),
    _t("calendar_list_events", "List events in a time range (defaults: now to +7 days), expanded recurrences, ordered by start.",
       _obj({"calendar_id": _CAL_ID, "time_min": _str("ISO 8601 start (with offset)"), "time_max": _str("ISO 8601 end"),
             "time_zone": _str("IANA zone for output"), "query": S, "max_results": _int("Max (default 20)", 1, 250), "page_token": S}),
       calendar_list_events, untrusted=True),
    _t("calendar_get_event", "Get one calendar event.", _obj({"event_id": S, "calendar_id": _CAL_ID}, ["event_id"]),
       calendar_get_event, untrusted=True),
    _t("calendar_create_event", "Create a calendar event (attendees get invites; add_meet attaches a Meet link).",
       _obj(_EVENT_PROPS, ["summary", "start", "end"]), calendar_create_event, risk="write",
       preview=lambda a: f"Create event {_clip(str(a.get('summary', '')), 60)!r} at {a.get('start')}" +
                         (f" with {', '.join(_aslist(a.get('attendees')))}" if a.get("attendees") else "")),
    _t("calendar_update_event", "Update fields of a calendar event.", _obj({**_EVENT_PROPS, "event_id": S}, ["event_id"]),
       calendar_update_event, risk="write", preview=lambda a: f"Update event {a.get('event_id')}: {', '.join(k for k in _EVENT_PROPS if a.get(k) is not None)}"),
    _t("calendar_delete_event", "Delete a calendar event.", _obj({"event_id": S, "calendar_id": _CAL_ID,
                                                                  "send_updates": {"type": "string", "enum": ["all", "externalOnly", "none"]}}, ["event_id"]),
       calendar_delete_event, risk="destructive", preview=lambda a: f"Delete calendar event {a.get('event_id')}"),
    _t("calendar_freebusy", "Busy times across calendars in a range; give duration_minutes to also get free slots.",
       _obj({"time_min": _str("ISO 8601 start"), "time_max": _str("ISO 8601 end"), "calendar_ids": _strs("Default: primary"),
             "time_zone": S, "duration_minutes": _int("Find free slots at least this long", 5, 1440)}, ["time_min", "time_max"]),
       calendar_freebusy),
    # Drive
    _t("drive_search", "Search Drive. q is a Drive query (name contains 'x', mimeType = '...', 'folderId' in parents) or plain text for full-text search.",
       _obj({"q": S, "page_size": _int("Max (default 20)", 1, 100), "page_token": S, "order_by": S}), drive_search, untrusted=True),
    _t("drive_get_file", "File metadata.", _obj({"file_id": _FILE_ID}, ["file_id"]), drive_get_file, untrusted=True),
    _t("drive_read", "Read a file as text: Docs/Slides export as text, Sheets as CSV, plain/JSON files as-is (capped). Other types return metadata.",
       _obj({"file_id": _FILE_ID, "max_chars": _int("Cap (default 6000)", 500, 50000)}, ["file_id"]), drive_read, untrusted=True),
    _t("drive_create_folder", "Create a Drive folder.", _obj({"name": S, "parent_id": S}, ["name"]), drive_create_folder, risk="write",
       preview=lambda a: f"Create Drive folder {a.get('name')!r}"),
    _t("drive_upload", "Upload a text file to Drive (convert_to_doc makes it a Google Doc).",
       _obj({"name": S, "content": S, "mime_type": _str("default text/plain"), "parent_id": S, "convert_to_doc": {"type": "boolean"}}, ["name", "content"]),
       drive_upload, risk="write", preview=lambda a: f"Upload {a.get('name')!r} to Drive ({len(str(a.get('content', '')))} chars)"),
    _t("drive_move", "Move a file to another folder.", _obj({"file_id": _FILE_ID, "new_parent_id": S}, ["file_id", "new_parent_id"]),
       drive_move, risk="write", preview=lambda a: f"Move Drive file {a.get('file_id')} to folder {a.get('new_parent_id')}"),
    _t("drive_share", "Share a file with a specific user or group (email).",
       _obj({"file_id": _FILE_ID, "email": S, "type": {"type": "string", "enum": ["user", "group"]},
             "role": {"type": "string", "enum": ["reader", "commenter", "writer"]}, "notify": {"type": "boolean"}, "message": S},
            ["file_id", "email"]),
       drive_share, risk="write", preview=lambda a: f"Share Drive file {a.get('file_id')} with {a.get('email')} as {a.get('role') or 'reader'}"),
    _t("drive_share_public", "Make a file accessible to ANYONE with the link (or a whole domain). Destructive-class: always asks.",
       _obj({"file_id": _FILE_ID, "type": {"type": "string", "enum": ["anyone", "domain"]}, "domain": S,
             "role": {"type": "string", "enum": ["reader", "commenter", "writer"]}}, ["file_id"]),
       drive_share_public, risk="destructive",
       preview=lambda a: f"PUBLICLY share Drive file {a.get('file_id')} ({a.get('type') or 'anyone'} with the link, {a.get('role') or 'reader'})"),
    _t("drive_trash", "Move a Drive file to the trash.", _obj({"file_id": _FILE_ID}, ["file_id"]), drive_trash, risk="destructive",
       preview=lambda a: f"Move Drive file {a.get('file_id')} to trash"),
    # Docs
    _t("docs_get_document", "Read a Google Doc as markdown-ish text (headings, lists, tables).",
       _obj({"document_id": S, "max_chars": _int("Cap (default 6000)", 500, 50000)}, ["document_id"]), docs_get_document, untrusted=True),
    _t("docs_create_document", "Create a Google Doc (content is markdown-ish: '# ' headings).", _obj({"title": S, "content": S}, ["title"]),
       docs_create_document, risk="write", preview=lambda a: f"Create Google Doc {a.get('title')!r}"),
    _t("docs_append_text", "Append text at the end of a Google Doc.", _obj({"document_id": S, "text": S, "new_paragraph": {"type": "boolean"}},
                                                                            ["document_id", "text"]),
       docs_append_text, risk="write", preview=lambda a: f"Append {len(str(a.get('text', '')))} chars to Google Doc {a.get('document_id')}"),
    _t("docs_replace_text", "Replace all occurrences of text in a Google Doc.",
       _obj({"document_id": S, "find": S, "replace": S, "match_case": {"type": "boolean"}}, ["document_id", "find"]),
       docs_replace_text, risk="write",
       preview=lambda a: f"Replace {_clip(str(a.get('find', '')), 40)!r} with {_clip(str(a.get('replace', '')), 40)!r} in Google Doc {a.get('document_id')}"),
    # Sheets
    _t("sheets_get_values", "Read an A1 range (e.g. Sheet1!A1:D20) as rows.",
       _obj({"spreadsheet_id": S, "range": S, "max_rows": _int("Cap (default 100)", 1, 500),
             "render": {"type": "string", "enum": ["FORMATTED_VALUE", "UNFORMATTED_VALUE", "FORMULA"]}}, ["spreadsheet_id", "range"]),
       sheets_get_values, untrusted=True),
    _t("sheets_update_values", "Overwrite an A1 range with a 2D array of values.",
       _obj({"spreadsheet_id": S, "range": S, "values": {"type": "array", "items": {"type": "array", "items": S}}, "input": {"type": "string", "enum": ["USER_ENTERED", "RAW"]}},
            ["spreadsheet_id", "range", "values"]),
       sheets_update_values, risk="write", preview=lambda a: f"Update {a.get('range')} in spreadsheet {a.get('spreadsheet_id')}"),
    _t("sheets_append_values", "Append rows after the last row of a table range.",
       _obj({"spreadsheet_id": S, "range": S, "values": {"type": "array", "items": {"type": "array", "items": S}}, "input": {"type": "string", "enum": ["USER_ENTERED", "RAW"]}},
            ["spreadsheet_id", "range", "values"]),
       sheets_append_values, risk="write",
       preview=lambda a: f"Append {len(a.get('values') or [])} row(s) to {a.get('range')} in spreadsheet {a.get('spreadsheet_id')}"),
    _t("sheets_create_spreadsheet", "Create a spreadsheet.", _obj({"title": S, "sheet_titles": _strs("Tab names")}, ["title"]),
       sheets_create_spreadsheet, risk="write", preview=lambda a: f"Create spreadsheet {a.get('title')!r}"),
    _t("sheets_add_sheet", "Add a tab to a spreadsheet.", _obj({"spreadsheet_id": S, "title": S}, ["spreadsheet_id", "title"]),
       sheets_add_sheet, risk="write", preview=lambda a: f"Add sheet {a.get('title')!r} to spreadsheet {a.get('spreadsheet_id')}"),
]

TRIGGERS: List[TriggerSpec] = [
    TriggerSpec("gmail.new_email", "New email", "Fires for each new message in the Inbox (optional Gmail `query`, `label_ids`).",
                config_schema=_obj({"query": S, "label_ids": _strs("default INBOX")}),
                output_schema=_obj({"message_id": S, "thread_id": S, "from": S, "subject": S, "snippet": S, "date": S}),
                poll=poll_gmail_new_email, interval_sec=60),
    TriggerSpec("calendar.event_starting", "Event starting soon", "Fires once per event N minutes before it starts.",
                config_schema=_obj({"minutes": _int("Lookahead minutes (default 15)", 1, 1440), "calendar_id": S}),
                output_schema=_obj({"event_id": S, "summary": S, "start": S, "minutes_until": {"type": "integer"}}),
                poll=poll_calendar_event_starting, interval_sec=60),
    TriggerSpec("calendar.event_created", "Event created", "Fires when a new event appears on a calendar.",
                config_schema=_obj({"calendar_id": S}), output_schema=_obj({"event_id": S, "summary": S, "start": S}),
                poll=poll_calendar_event_created, interval_sec=120),
    TriggerSpec("drive.file_changed", "Drive file changed", "Fires for files changed/removed in Drive (optional `folder_id`).",
                config_schema=_obj({"folder_id": S}), output_schema=_obj({"file_id": S, "name": S, "removed": {"type": "boolean"}}),
                poll=poll_drive_file_changed, interval_sec=120),
]

GOOGLE = ConnectorDef(
    id="google", name="Google Workspace",
    description="Gmail, Calendar, Drive, Docs and Sheets. Connect once; enable each service as you need it.",
    category="Productivity", icon="google", auth_type="oauth2",
    oauth=OAuthConfig(AUTHORIZE_URL, TOKEN_URL, REVOKE_URL, lambda s: s.google_client_id, lambda s: s.google_client_secret,
                      DEFAULT_SCOPES, extra_authorize_params={"access_type": "offline", "include_granted_scopes": "true",
                                                              "prompt": "consent"}),
    scopes=["Read and write Calendar events", "Files created or opened with Lumia in Drive, Docs and Sheets",
            "Gmail only if you enable it (read, drafts, send, labels)"],
    tools=TOOLS, triggers=TRIGGERS, configured=lambda s: bool(getattr(s, "google_client_id", "")),
    tool_prefix=lambda conn: "", label_from=label_from, health=health, on_connect=on_connect,
    max_rps=8.0)


def register(registry: Dict[str, ConnectorDef]) -> None:
    registry[GOOGLE.id] = GOOGLE
