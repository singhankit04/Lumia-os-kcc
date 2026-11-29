"""Connector platform core (PRD v3 §5, §12).

This module is the EXTENSION CONTRACT. Sibling modules (``providers``, ``google``, ``mcp``, ``automation``) are
discovered lazily by ``connector/__init__.py`` and must only depend on what is defined here.

Contract for a sibling module (all attributes optional):

    def register(registry: dict[str, ConnectorDef]) -> None   # call ``register(defn)`` (module level) or
                                                               # ``registry[defn.id] = defn``
    router: fastapi.APIRouter                                  # mounted by connector.api under /api (use full
                                                               # sub-paths, e.g. "/hooks/notion"); public routes
                                                               # (webhooks) must verify themselves
    root_router: fastapi.APIRouter                             # mounted at the site root (/mcp, /.well-known/*,
                                                               # /oauth/*); also public, verify yourself
    def start(svc: ConnectorService) -> Awaitable | None       # optional, called from ConnectorService.start()
    def stop(svc) -> Awaitable | None

Defining a connector::

    ConnectorDef(
        id="notion", name="Notion", description="...", category="Productivity", icon="notion",
        auth_type="oauth2" | "api_key" | "bot" | "none",
        oauth=OAuthConfig(authorize_url=..., token_url=..., revoke_url=..., client_id=lambda s: s.notion_client_id,
                          client_secret=lambda s: s.notion_client_secret, scopes=[...]),
        configured=lambda settings: bool(settings.notion_client_id),   # hidden from catalog until True
        tools=[ToolSpec(name="search", description="...", params={...JSON schema...}, handler=async_fn,
                        risk="read", untrusted=True, preview=lambda args: "...")],
        triggers=[TriggerSpec(...)],
        tool_provider=None,   # callable(conn) -> list[ToolSpec] for dynamic tools (MCP uses conn.tool_cache)
        tool_prefix=None,     # callable(conn) -> str, default = connector id (MCP: "mcp_<server-slug>")
        start_link=None,      # async (svc, user_id, body) -> dict  for non-OAuth link flows (Telegram deep link)
        connect=None,         # async (svc, user_id, body) -> Connection  for api_key/bot/static connectors
        resolve_oauth=None,   # async (conn|None, mcp_ctx: dict) -> OAuthConfig  for per-server OAuth (MCP)
        label_from=None,      # async (http, token_response) -> str  account label after OAuth (e.g. email)
        health=None,          # async (conn, ctx: CallContext) -> None  raise ConnectorError on failure
        on_disconnect=None,   # async (conn, svc) -> None   extra cleanup (cursors, caches)
        on_connect=None,      # async (conn, svc) -> None   after a successful connect/reconnect (e.g. list MCP tools)
        refresh_tools=None,   # async (conn, svc) -> dict   POST /connections/{id}/refresh-tools (MCP re-list + diff)
    )

Tool handler signature: ``async def handler(conn: Connection, args: dict, ctx: CallContext) -> Any``.
  * ``conn.auth`` is the DECRYPTED auth dict (never log it, never return it).
  * Make HTTP calls with ``ctx.http`` (ConnectionHttp: SSRF guard, retry, rate limit, bearer injection, one refresh
    + retry on 401): ``await ctx.http.get_json(url, params=...)``, ``.post_json``, ``.request(method, url, ...)``.
  * Return plain JSON-able data; raise ``ConnectorError(kind, message)`` for failures. Do NOT wrap in
    <untrusted_content> yourself: set ``ToolSpec.untrusted=True`` and the runner wraps/taints (use ``untrusted()``
    only when producing text outside the tool path, e.g. automation nodes).
  * Result shaping (JSON first, 8000 chars, long lists -> {items,total,next_cursor}) is applied for you.

Trigger poll signature: ``async def poll(conn, cursor: dict|None, ctx) -> tuple[list[dict], dict]`` returns
(events, new_cursor); webhook triggers declare ``kind="webhook"`` and the owning module serves the route.

Shared services (reachable from ``ConnectorService`` = ``ctx.connectors`` / ``connector.get_service(ctx)``):
``svc.store`` (ConnectionStore), ``svc.oauth`` (OAuth2), ``svc.http`` (HttpClient), ``svc.audit`` (Audit),
``svc.notifier`` (Notifier), ``svc.registry``, ``svc.register_worker(factory)``.
"""
from __future__ import annotations

import asyncio
import base64
import copy
import hashlib
import json
import logging
import re
import secrets
import time
import uuid
from dataclasses import dataclass, field
from datetime import datetime, timedelta, timezone
from typing import Any, Awaitable, Callable, Dict, List, Optional, Tuple
from urllib.parse import urlencode, urlparse

import httpx
from cryptography.fernet import Fernet, InvalidToken
from cryptography.hazmat.primitives import hashes
from cryptography.hazmat.primitives.kdf.hkdf import HKDF

logger = logging.getLogger(__name__)

ENC_INFO = b"lumia-connections-v1"
STATE_TTL_SEC = 15 * 60
AUDIT_TTL_SEC = 180 * 86400
REFRESH_SKEW_SEC = 120
RESULT_CHAR_CAP = 8000
LIST_HEAD = 20
STATUSES = ("active", "needs_reauth", "error", "disabled")
RISKS = ("read", "write", "destructive")


def now_iso() -> str:
    return datetime.now(timezone.utc).isoformat()


def new_conn_id() -> str:
    return "conn_" + uuid.uuid4().hex[:20]


# ── errors ───────────────────────────────────────────────────────────────────

class ConnectorError(Exception):
    """kind: auth | rate_limit | not_found | bad_request | server | network"""

    def __init__(self, kind: str, message: str, status: Optional[int] = None, retry_after: Optional[float] = None):
        super().__init__(message)
        self.kind = kind
        self.status = status
        self.retry_after = retry_after

    def __str__(self) -> str:
        return f"{self.kind}: {super().__str__()}"


def kind_for_status(status: int) -> str:
    if status in (401, 403):
        return "auth"
    if status == 404:
        return "not_found"
    if status == 429:
        return "rate_limit"
    if status >= 500:
        return "server"
    return "bad_request"


# ── definitions ──────────────────────────────────────────────────────────────

@dataclass
class OAuthConfig:
    authorize_url: str
    token_url: str
    revoke_url: str = ""
    client_id: Any = ""  # str or callable(settings) -> str
    client_secret: Any = ""  # str or callable(settings) -> str ("" for public clients)
    scopes: List[str] = field(default_factory=list)
    scope_sep: str = " "
    extra_authorize_params: Dict[str, str] = field(default_factory=dict)  # e.g. access_type=offline, prompt=consent
    token_auth: str = "post"  # "post" (client_id/secret in body) | "basic" (Notion)
    pkce: bool = True
    resource: str = ""  # RFC 8707 resource indicator (MCP)

    def cid(self, settings: Any) -> str:
        return self.client_id(settings) if callable(self.client_id) else (self.client_id or "")

    def secret(self, settings: Any) -> str:
        return self.client_secret(settings) if callable(self.client_secret) else (self.client_secret or "")


@dataclass
class ToolSpec:
    name: str  # without the connector prefix; [a-zA-Z0-9_]
    description: str
    params: dict  # JSON-schema object
    handler: Callable[..., Awaitable[Any]]  # async (conn, args, ctx) -> Any
    risk: str = "read"  # read | write | destructive
    untrusted: bool = False  # result carries third-party text
    preview: Optional[Callable[[dict], str]] = None  # human one-liner for approval cards
    timeout: float = 30.0


@dataclass
class TriggerSpec:
    id: str  # e.g. "new_email"
    name: str
    description: str = ""
    kind: str = "poll"  # poll | webhook
    config_schema: dict = field(default_factory=dict)
    output_schema: dict = field(default_factory=dict)
    poll: Optional[Callable[..., Awaitable[Tuple[List[dict], dict]]]] = None  # async (conn, cursor, ctx) -> (events, cursor)
    interval_sec: int = 60


@dataclass
class ConnectorDef:
    id: str
    name: str
    description: str = ""
    category: str = "Productivity"  # Productivity | Communication | Developer | Data | Custom
    icon: str = ""
    auth_type: str = "oauth2"  # oauth2 | api_key | bot | none
    oauth: Optional[OAuthConfig] = None
    scopes: List[str] = field(default_factory=list)  # human-readable access list for the directory card
    tools: List[ToolSpec] = field(default_factory=list)
    triggers: List[TriggerSpec] = field(default_factory=list)
    configured: Optional[Callable[[Any], bool]] = None  # settings -> bool; None = always available
    tool_provider: Optional[Callable[[Any], List[ToolSpec]]] = None  # (conn) -> tools (dynamic, e.g. MCP)
    tool_prefix: Optional[Callable[[Any], str]] = None  # (conn) -> name prefix
    start_link: Optional[Callable[..., Awaitable[dict]]] = None
    connect: Optional[Callable[..., Awaitable[Any]]] = None
    resolve_oauth: Optional[Callable[..., Awaitable[OAuthConfig]]] = None
    label_from: Optional[Callable[..., Awaitable[str]]] = None
    health: Optional[Callable[..., Awaitable[None]]] = None
    on_disconnect: Optional[Callable[..., Awaitable[None]]] = None
    on_connect: Optional[Callable[..., Awaitable[None]]] = None  # async (conn, svc) after OAuth/connect succeeded
    refresh_tools: Optional[Callable[..., Awaitable[dict]]] = None  # async (conn, svc) -> {tools, changes} (MCP re-list)
    max_rps: float = 10.0  # per-connection rate limit

    def is_configured(self, settings: Any) -> bool:
        return True if self.configured is None else bool(self.configured(settings))

    def tools_for_connection(self, conn: "Connection") -> List[ToolSpec]:
        if self.tool_provider is not None:
            return list(self.tool_provider(conn) or [])
        return list(self.tools)

    def prefix_for(self, conn: "Connection") -> str:
        if not self.tool_prefix:
            return self.id
        p = self.tool_prefix(conn)
        return slug(p) if p else ""  # "" = tools are already fully named (e.g. google: gmail_search)


REGISTRY: Dict[str, ConnectorDef] = {}


def register(defn: ConnectorDef, registry: Optional[Dict[str, ConnectorDef]] = None) -> ConnectorDef:
    (REGISTRY if registry is None else registry)[defn.id] = defn
    return defn


def slug(text: str) -> str:
    return re.sub(r"[^a-zA-Z0-9_]+", "_", text or "").strip("_") or "x"


# ── connection store (Mongo, encrypted) ──────────────────────────────────────

def derive_fernet(secret: str) -> Fernet:
    key = HKDF(algorithm=hashes.SHA256(), length=32, salt=None, info=ENC_INFO).derive(secret.encode("utf-8"))
    return Fernet(base64.urlsafe_b64encode(key))


def mask(secret: str) -> str:
    if not secret:
        return ""
    return "****" if len(secret) <= 8 else secret[:4] + "..." + secret[-4:]


async def ensure_connector_indexes(db: Any) -> None:
    await db.connections.create_index([("user_id", 1), ("connector", 1)])
    await db.approvals.create_index([("user_id", 1), ("status", 1)])
    await db.audit_log.create_index([("user_id", 1), ("at", -1)])
    await db.audit_log.create_index("at", expireAfterSeconds=AUDIT_TTL_SEC)
    await db.oauth_states.create_index("created_at", expireAfterSeconds=STATE_TTL_SEC)
    await db.notifications.create_index([("user_id", 1), ("created_at", -1)])


@dataclass
class Connection:
    id: str
    user_id: str
    connector: str
    label: str = ""
    status: str = "active"
    status_detail: str = ""
    auth: dict = field(default_factory=dict)  # DECRYPTED; never serialise
    config: dict = field(default_factory=dict)
    tools: dict = field(default_factory=dict)  # per-tool overrides {name: {enabled, policy}}
    tool_cache: list = field(default_factory=list)
    tool_cache_at: str = ""
    created_at: str = ""
    updated_at: str = ""
    last_used_at: str = ""
    error_count: int = 0
    workspace_id: Optional[str] = None

    def public(self) -> dict:
        """API view: secrets are never included (api_key/bot tokens appear masked)."""
        a = self.auth or {}
        auth_pub: Dict[str, Any] = {"type": a.get("type", "none"), "scopes": a.get("scopes", []),
                                    "expires_at": a.get("expires_at"), "has_refresh_token": bool(a.get("refresh_token"))}
        for k in ("api_key", "bot_token"):
            if a.get(k):
                auth_pub[k] = mask(a[k])
        return {"id": self.id, "connector": self.connector, "label": self.label, "status": self.status,
                "status_detail": self.status_detail, "auth": auth_pub, "config": self.config, "tools": self.tools,
                "created_at": self.created_at, "updated_at": self.updated_at, "last_used_at": self.last_used_at,
                "error_count": self.error_count, "tool_cache_at": self.tool_cache_at}


class ConnectionStore:
    """``connections`` + ``oauth_states``. Every user-facing method takes ``user_id`` and scopes the query by it."""

    def __init__(self, db: Any, settings: Any) -> None:
        self.db = db
        self.settings = settings
        self._fernet: Optional[Fernet] = None
        self._fernet_secret = ""

    # encryption
    def _secret(self) -> str:
        return self.settings.jwt_secret or getattr(self.settings, "encryption_key", "") or ""

    @property
    def fernet(self) -> Fernet:
        secret = self._secret()
        if self._fernet is None or self._fernet_secret != secret:
            self._fernet_secret = secret
            self._fernet = derive_fernet(secret)
        return self._fernet

    def encrypt_auth(self, auth: dict) -> str:
        return self.fernet.encrypt(json.dumps(auth, separators=(",", ":")).encode()).decode("ascii")

    def decrypt_auth(self, token: str) -> dict:
        try:
            return json.loads(self.fernet.decrypt(token.encode("ascii")).decode())
        except (InvalidToken, ValueError):
            logger.warning("a connection auth blob could not be decrypted (JWT_SECRET changed?)")
            return {}

    def _auth_doc(self, auth: dict) -> dict:
        return {"type": auth.get("type", "none"), "scopes": auth.get("scopes", []),
                "expires_at": auth.get("expires_at"), "enc": self.encrypt_auth(auth)}

    def _to_conn(self, doc: Optional[dict]) -> Optional[Connection]:
        if not doc:
            return None
        a = doc.get("auth") or {}
        auth = self.decrypt_auth(a["enc"]) if a.get("enc") else {}
        return Connection(
            id=doc["_id"], user_id=doc["user_id"], connector=doc["connector"], label=doc.get("label", ""),
            status=doc.get("status", "active"), status_detail=doc.get("status_detail", ""), auth=auth,
            config=doc.get("config") or {}, tools=doc.get("tools") or {}, tool_cache=doc.get("tool_cache") or [],
            tool_cache_at=doc.get("tool_cache_at", ""), created_at=doc.get("created_at", ""),
            updated_at=doc.get("updated_at", ""), last_used_at=doc.get("last_used_at", ""),
            error_count=doc.get("error_count", 0), workspace_id=doc.get("workspace_id"))

    # CRUD
    async def create(self, user_id: str, connector: str, label: str, auth: dict, config: Optional[dict] = None,
                     status: str = "active", reuse_label: bool = True) -> Connection:
        """Insert a connection; with ``reuse_label`` an existing one for the same account is updated in place."""
        now = now_iso()
        if reuse_label and label:
            old = await self.db.connections.find_one({"user_id": user_id, "connector": connector, "label": label})
            if old:
                await self.db.connections.update_one(
                    {"_id": old["_id"], "user_id": user_id},
                    {"$set": {"auth": self._auth_doc(auth), "status": status, "status_detail": "",
                              "error_count": 0, "updated_at": now, **({"config": config} if config else {})}})
                return await self.get(user_id, old["_id"])  # type: ignore[return-value]
        doc = {"_id": new_conn_id(), "user_id": user_id, "workspace_id": None, "connector": connector, "label": label,
               "status": status, "status_detail": "", "auth": self._auth_doc(auth), "config": config or {},
               "tools": {}, "tool_cache": [], "tool_cache_at": "", "created_at": now, "updated_at": now,
               "last_used_at": "", "error_count": 0}
        await self.db.connections.insert_one(doc)
        return self._to_conn(doc)  # type: ignore[return-value]

    async def get(self, user_id: str, conn_id: str) -> Optional[Connection]:
        return self._to_conn(await self.db.connections.find_one({"_id": conn_id, "user_id": user_id}))

    async def list(self, user_id: str, connector: Optional[str] = None, status: Optional[str] = None) -> List[Connection]:
        q: Dict[str, Any] = {"user_id": user_id}
        if connector:
            q["connector"] = connector
        if status:
            q["status"] = status
        docs = await self.db.connections.find(q).sort("created_at", 1).to_list(500)
        return [c for c in (self._to_conn(d) for d in docs) if c]

    async def update(self, user_id: str, conn_id: str, **fields: Any) -> Optional[Connection]:
        """Patch label/config/tools/status/status_detail/tool_cache/tool_cache_at (anything else is ignored)."""
        allowed = {"label", "config", "tools", "status", "status_detail", "tool_cache", "tool_cache_at"}
        patch = {k: v for k, v in fields.items() if k in allowed}
        if "status" in patch and patch["status"] not in STATUSES:
            raise ValueError(f"bad status {patch['status']}")
        patch["updated_at"] = now_iso()
        res = await self.db.connections.update_one({"_id": conn_id, "user_id": user_id}, {"$set": patch})
        return await self.get(user_id, conn_id) if res.matched_count else None

    async def set_status(self, user_id: str, conn_id: str, status: str, detail: str = "") -> None:
        await self.update(user_id, conn_id, status=status, status_detail=detail)

    async def set_auth(self, user_id: str, conn_id: str, auth: dict, expected_updated_at: Optional[str] = None) -> bool:
        """Replace the auth blob. With ``expected_updated_at`` this is an optimistic compare-and-set."""
        q: Dict[str, Any] = {"_id": conn_id, "user_id": user_id}
        if expected_updated_at is not None:
            q["updated_at"] = expected_updated_at
        res = await self.db.connections.update_one(
            q, {"$set": {"auth": self._auth_doc(auth), "updated_at": now_iso(), "status": "active", "status_detail": ""}})
        return bool(res.matched_count)

    async def touch(self, user_id: str, conn_id: str, ok: bool) -> None:
        upd: Dict[str, Any] = {"$set": {"last_used_at": now_iso()}}
        if ok:
            upd["$set"]["error_count"] = 0
        else:
            upd["$inc"] = {"error_count": 1}
        await self.db.connections.update_one({"_id": conn_id, "user_id": user_id}, upd)

    async def delete(self, user_id: str, conn_id: str) -> bool:
        res = await self.db.connections.delete_one({"_id": conn_id, "user_id": user_id})
        return bool(res.deleted_count)

    async def all_active(self, connector: Optional[str] = None) -> List[Connection]:
        """SYSTEM use only (workers/health checks): active connections across users."""
        q: Dict[str, Any] = {"status": "active"}
        if connector:
            q["connector"] = connector
        return [c for c in (self._to_conn(d) for d in await self.db.connections.find(q).to_list(5000)) if c]

    # oauth_states
    async def put_state(self, user_id: str, connector: str, code_verifier: str, redirect_after: str = "",
                        mcp_ctx: Optional[dict] = None, conn_id: str = "") -> str:
        state = secrets.token_urlsafe(32)
        await self.db.oauth_states.insert_one(
            {"_id": state, "user_id": user_id, "connector": connector, "code_verifier": code_verifier,
             "redirect_after": redirect_after, "mcp_ctx": mcp_ctx or {}, "conn_id": conn_id,
             "created_at": datetime.now(timezone.utc)})
        return state

    async def pop_state(self, state: str, user_id: Optional[str] = None) -> Optional[dict]:
        """Atomically consume a state (single use). A different ``user_id`` neither matches nor consumes it."""
        q: Dict[str, Any] = {"_id": state}
        if user_id is not None:
            q["user_id"] = user_id
        doc = await self.db.oauth_states.find_one_and_delete(q)
        if not doc:
            return None
        created = doc.get("created_at")
        if isinstance(created, datetime):
            if created.tzinfo is None:
                created = created.replace(tzinfo=timezone.utc)
            if datetime.now(timezone.utc) - created > timedelta(seconds=STATE_TTL_SEC):
                return None
        return doc


# ── audit + notifications ────────────────────────────────────────────────────

_SECRET_KEY = re.compile(r"token|secret|password|passwd|authorization|api[_-]?key|cookie|credential|bearer|private", re.I)
_BEARER = re.compile(r"(?i)\b(bearer|basic)\s+[A-Za-z0-9._~+/=-]{8,}")


def redact(obj: Any, depth: int = 0) -> Any:
    if depth > 5:
        return "..."
    if isinstance(obj, dict):
        return {k: ("[redacted]" if _SECRET_KEY.search(str(k)) else redact(v, depth + 1)) for k, v in list(obj.items())[:30]}
    if isinstance(obj, (list, tuple)):
        return [redact(v, depth + 1) for v in list(obj)[:10]]
    if isinstance(obj, str):
        s = _BEARER.sub(r"\1 [redacted]", obj)
        return s if len(s) <= 200 else s[:200] + "..."
    return obj


def args_hash(args: Any) -> str:
    return hashlib.sha256(json.dumps(args, sort_keys=True, default=str).encode()).hexdigest()[:32]


class Audit:
    def __init__(self, db: Any) -> None:
        self.db = db

    async def write(self, user_id: str, connection_id: str, tool: str, args: Any, ok: bool, error_kind: str = "",
                    ms: int = 0, source: str = "agent") -> None:
        try:
            await self.db.audit_log.insert_one(
                {"user_id": user_id, "connection_id": connection_id, "tool": tool, "args_hash": args_hash(args),
                 "args_preview": redact(args), "ok": ok, "error_kind": error_kind, "ms": int(ms), "source": source,
                 "at": datetime.now(timezone.utc)})
        except Exception:  # auditing must never break a tool call
            logger.exception("audit write failed")

    async def list(self, user_id: str, connection_id: Optional[str] = None, limit: int = 50, skip: int = 0) -> List[dict]:
        q: Dict[str, Any] = {"user_id": user_id}
        if connection_id:
            q["connection_id"] = connection_id
        rows = await self.db.audit_log.find(q).sort("at", -1).skip(skip).to_list(max(1, min(limit, 200)))
        return [{**{k: v for k, v in r.items() if k != "_id"}, "id": str(r["_id"]),
                 "at": r["at"].isoformat() if isinstance(r.get("at"), datetime) else r.get("at")} for r in rows]


class Notifier:
    """In-app notifications (Inbox). Extra delivery channels (Telegram) register an async sink(user_id, doc)."""

    def __init__(self, db: Any) -> None:
        self.db = db
        self.sinks: List[Callable[[str, dict], Awaitable[None]]] = []

    def add_sink(self, sink: Callable[[str, dict], Awaitable[None]]) -> None:
        self.sinks.append(sink)

    async def push(self, user_id: str, kind: str, title: str, body: str = "", link: str = "") -> dict:
        doc = {"_id": uuid.uuid4().hex, "user_id": user_id, "kind": kind, "title": title, "body": body, "link": link,
               "read": False, "created_at": now_iso()}
        await self.db.notifications.insert_one(doc)
        for sink in list(self.sinks):
            try:
                await sink(user_id, doc)
            except Exception:
                logger.exception("notification sink failed")
        return doc

    async def list(self, user_id: str, limit: int = 50) -> List[dict]:
        rows = await self.db.notifications.find({"user_id": user_id}).sort("created_at", -1).to_list(limit)
        return [{**{k: v for k, v in r.items() if k != "_id"}, "id": r["_id"]} for r in rows]

    async def mark_read(self, user_id: str, notification_id: str) -> bool:
        res = await self.db.notifications.update_one({"_id": notification_id, "user_id": user_id}, {"$set": {"read": True}})
        return bool(res.matched_count)


# ── policy, untrusted wrapper, result shaping ────────────────────────────────

class Policy:
    DEFAULTS = {"read": "auto", "write": "ask", "destructive": "ask"}

    @classmethod
    def resolve(cls, risk: str, override: Optional[dict] = None) -> str:
        """auto | ask | off. Destructive tools always ask; overrides may only switch them off."""
        override = override or {}
        if override.get("enabled") is False:
            return "off"
        pol = override.get("policy") or cls.DEFAULTS.get(risk, "ask")
        if pol not in ("auto", "ask", "off"):
            pol = cls.DEFAULTS.get(risk, "ask")
        if risk == "destructive" and pol == "auto":
            pol = "ask"
        return pol

    @classmethod
    def effective(cls, policy: str, risk: str, tainted: bool) -> str:
        """Taint rule: after untrusted content entered the turn, auto writes become ask."""
        if policy == "auto" and risk != "read" and tainted:
            return "ask"
        return policy


def untrusted(content: Any, source: str) -> str:
    text = content if isinstance(content, str) else json.dumps(content, default=str, ensure_ascii=False)
    text = re.sub(r"</\s*untrusted_content", "<\\/untrusted_content", text, flags=re.I)
    src = re.sub(r'["<>\n]', "", source or "unknown")[:200]
    return f'<untrusted_content source="{src}">\n{text}\n</untrusted_content>'


def shape_result(result: Any, limit: int = RESULT_CHAR_CAP) -> Any:
    """JSON first, capped at ``limit`` chars; long lists become {items: first 20, total, next_cursor}."""
    def dump(o: Any) -> str:
        return json.dumps(o, default=str, ensure_ascii=False)

    if isinstance(result, (bytes, bytearray)):
        result = f"<{len(result)} bytes>"
    result = json.loads(dump(result)) if not isinstance(result, str) else result

    def shrink(o: Any) -> Any:
        if isinstance(o, list) and len(o) > LIST_HEAD:
            return {"items": o[:LIST_HEAD], "total": len(o), "next_cursor": None}
        if isinstance(o, dict):
            return {k: (shrink(v) if isinstance(v, list) else v) for k, v in o.items()}
        return o

    if isinstance(result, str):
        return result if len(result) <= limit else result[:limit] + "\n... [truncated]"
    result = shrink(result)
    text = dump(result)
    if len(text) <= limit:
        return result
    # still too big: halve the longest list until it fits, else cut the text
    for _ in range(6):
        if isinstance(result, dict) and isinstance(result.get("items"), list) and len(result["items"]) > 1:
            result = {**result, "items": result["items"][: max(1, len(result["items"]) // 2)], "truncated": True}
            text = dump(result)
            if len(text) <= limit:
                return result
        else:
            break
    return text[:limit] + "...[truncated]"


# ── HTTP client ──────────────────────────────────────────────────────────────

async def _default_guard(url: str) -> bool:
    from runtime.integrations import is_public_url
    return await asyncio.to_thread(is_public_url, url)


class RateLimiter:
    def __init__(self) -> None:
        self._next: Dict[str, float] = {}
        self._locks: Dict[str, asyncio.Lock] = {}

    async def wait(self, key: str, rps: float) -> None:
        if rps <= 0:
            return
        lock = self._locks.setdefault(key, asyncio.Lock())
        async with lock:
            now = time.monotonic()
            at = max(now, self._next.get(key, 0.0))
            self._next[key] = at + 1.0 / rps
        if at > now:
            await asyncio.sleep(at - now)


class HttpClient:
    """Shared outbound HTTP: SSRF guard (every hop), retry/backoff, per-key rate limit, size cap, typed errors.

    ``transport`` (httpx.MockTransport in tests) and ``guard`` (async url -> bool) are injectable.
    """

    def __init__(self, transport: Any = None, guard: Optional[Callable[[str], Awaitable[bool]]] = None,
                 max_bytes: int = 5_000_000, max_retries: int = 3, backoff: float = 0.5, timeout: float = 30.0,
                 sleep: Optional[Callable[[float], Awaitable[None]]] = None, max_redirects: int = 3) -> None:
        self.transport = transport
        self.guard = guard or _default_guard
        self.max_bytes = max_bytes
        self.max_retries = max_retries
        self.backoff = backoff
        self.timeout = timeout
        self.sleep = sleep or asyncio.sleep
        self.max_redirects = max_redirects
        self.limiter = RateLimiter()
        self._client: Optional[httpx.AsyncClient] = None

    @property
    def client(self) -> httpx.AsyncClient:
        if self._client is None:
            self._client = httpx.AsyncClient(transport=self.transport, timeout=self.timeout, follow_redirects=False)
        return self._client

    async def aclose(self) -> None:
        if self._client is not None:
            await self._client.aclose()
            self._client = None

    async def _send_once(self, method: str, url: str, **kw: Any) -> httpx.Response:
        req = self.client.build_request(method, url, **kw)
        resp = await self.client.send(req, stream=True)
        try:
            body = bytearray()
            async for chunk in resp.aiter_bytes():
                body.extend(chunk)
                if len(body) > self.max_bytes:
                    raise ConnectorError("bad_request", f"response larger than {self.max_bytes} bytes", resp.status_code)
        finally:
            await resp.aclose()
        headers = [(k, v) for k, v in resp.headers.items() if k.lower() not in ("content-encoding", "content-length", "transfer-encoding")]
        return httpx.Response(resp.status_code, headers=headers, content=bytes(body), request=req)

    async def request(self, method: str, url: str, *, headers: Optional[dict] = None, params: Optional[dict] = None,
                      json: Any = None, data: Any = None, content: Any = None, rate_key: str = "", rps: float = 0,
                      check: bool = True, retry_unsafe: bool = False, follow_redirects: bool = True) -> httpx.Response:
        method = method.upper()
        idempotent = method in ("GET", "HEAD", "PUT", "DELETE", "OPTIONS") or retry_unsafe
        kw: Dict[str, Any] = {"headers": headers, "params": params}
        if json is not None:
            kw["json"] = json
        if data is not None:
            kw["data"] = data
        if content is not None:
            kw["content"] = content
        attempt = 0
        redirects = 0
        while True:
            if not await self.guard(url):
                raise ConnectorError("bad_request", f"blocked by SSRF guard: {urlparse(url).hostname or url}")
            if rate_key:
                await self.limiter.wait(rate_key, rps)
            try:
                resp = await self._send_once(method, url, **kw)
            except ConnectorError:
                raise
            except httpx.HTTPError as exc:
                if idempotent and attempt < self.max_retries:
                    await self.sleep(self.backoff * (2 ** attempt))
                    attempt += 1
                    continue
                raise ConnectorError("network", f"{type(exc).__name__}: {exc}") from exc
            sc = resp.status_code
            if sc in (301, 302, 303, 307, 308) and follow_redirects and resp.headers.get("location"):
                redirects += 1
                if redirects > self.max_redirects:
                    raise ConnectorError("bad_request", "too many redirects")
                url = str(httpx.URL(url).join(resp.headers["location"]))
                if sc == 303 or (sc in (301, 302) and method == "POST"):
                    method = "GET"
                    kw.pop("json", None), kw.pop("data", None), kw.pop("content", None)
                if kw.get("headers"):  # never forward credentials to another host
                    kw["headers"] = {k: v for k, v in kw["headers"].items() if k.lower() != "authorization"}
                continue
            if (sc == 429 or (sc >= 500 and idempotent)) and attempt < self.max_retries:
                delay = self.backoff * (2 ** attempt)
                ra = _retry_after(resp)
                if ra is not None:
                    delay = min(ra, 30.0)
                await self.sleep(delay)
                attempt += 1
                continue
            if check and sc >= 400:
                raise ConnectorError(kind_for_status(sc), _error_text(resp), sc, _retry_after(resp))
            return resp


def _retry_after(resp: httpx.Response) -> Optional[float]:
    v = resp.headers.get("retry-after")
    try:
        return max(0.0, float(v)) if v is not None else None
    except ValueError:
        return None


def _error_text(resp: httpx.Response) -> str:
    try:
        data = resp.json()
        if isinstance(data, dict):
            err = data.get("error")
            msg = (err.get("message") if isinstance(err, dict) else err) or data.get("message") or data.get("description")
            if msg:
                return str(msg)[:300]
    except ValueError:
        pass
    return (resp.text or f"HTTP {resp.status_code}")[:300]


class ConnectionHttp:
    """HttpClient bound to one connection: injects credentials, refreshes once on 401, rate limits per connection."""

    def __init__(self, http: HttpClient, oauth: "OAuth2", conn: Connection, rps: float = 10.0) -> None:
        self.http, self.oauth, self.conn, self.rps = http, oauth, conn, rps

    async def _headers(self, headers: Optional[dict], auth: str, stale: Optional[str]) -> Tuple[dict, str]:
        h = dict(headers or {})
        token = ""
        if auth == "auto":
            a = self.conn.auth or {}
            if a.get("type") == "oauth2":
                token = await self.oauth.access_token(self.conn.user_id, self.conn.id, stale=stale)
            else:
                token = a.get("api_key") or ""
            if token and not any(k.lower() == "authorization" for k in h):
                h["Authorization"] = f"Bearer {token}"
        return h, token

    async def request(self, method: str, url: str, *, headers: Optional[dict] = None, auth: str = "auto", **kw: Any):
        h, token = await self._headers(headers, auth, None)
        try:
            return await self.http.request(method, url, headers=h, rate_key=self.conn.id, rps=self.rps, **kw)
        except ConnectorError as exc:
            if exc.status == 401 and auth == "auto" and (self.conn.auth or {}).get("type") == "oauth2":
                h, _ = await self._headers(headers, auth, token)  # ONE refresh + retry
                return await self.http.request(method, url, headers=h, rate_key=self.conn.id, rps=self.rps, **kw)
            raise

    async def get_json(self, url: str, **kw: Any) -> Any:
        return (await self.request("GET", url, **kw)).json()

    async def post_json(self, url: str, body: Any = None, **kw: Any) -> Any:
        resp = await self.request("POST", url, json=body if body is not None else {}, **kw)
        return resp.json() if resp.content else {}


# ── OAuth 2.0 (authorization code + PKCE) ────────────────────────────────────

def pkce_pair() -> Tuple[str, str]:
    verifier = secrets.token_urlsafe(64)
    challenge = base64.urlsafe_b64encode(hashlib.sha256(verifier.encode()).digest()).rstrip(b"=").decode()
    return verifier, challenge


class OAuth2:
    def __init__(self, store: ConnectionStore, settings: Any, http: HttpClient, registry: Dict[str, ConnectorDef],
                 notifier: Optional[Notifier] = None, clock: Callable[[], float] = time.time,
                 allow_http: bool = False) -> None:
        self.store, self.settings, self.http, self.registry = store, settings, http, registry
        self.notifier = notifier
        self.clock = clock
        self.allow_http = allow_http
        self._locks: Dict[str, asyncio.Lock] = {}
        self.refresh_count = 0  # observable in tests/metrics

    @property
    def redirect_uri(self) -> str:
        return f"{self.settings.public_base_url.rstrip('/')}/api/oauth/callback"

    def _https(self, url: str) -> None:
        if not url.startswith("https://") and not self.allow_http:
            raise ConnectorError("bad_request", "OAuth endpoints must use HTTPS")

    async def config_for(self, defn: ConnectorDef, conn: Optional[Connection] = None, mcp_ctx: Optional[dict] = None) -> OAuthConfig:
        if defn.resolve_oauth is not None:
            return await defn.resolve_oauth(conn, mcp_ctx or {})
        if defn.oauth is None:
            raise ConnectorError("bad_request", f"{defn.id} does not use OAuth")
        return defn.oauth

    async def start(self, user_id: str, defn: ConnectorDef, *, redirect_after: str = "", mcp_ctx: Optional[dict] = None,
                    conn_id: str = "", scopes: Optional[List[str]] = None) -> dict:
        cfg = await self.config_for(defn, None, mcp_ctx)
        self._https(cfg.authorize_url)
        verifier, challenge = pkce_pair()
        state = await self.store.put_state(user_id, defn.id, verifier, redirect_after, mcp_ctx, conn_id)
        params = {"response_type": "code", "client_id": cfg.cid(self.settings), "redirect_uri": self.redirect_uri,
                  "state": state, **cfg.extra_authorize_params}
        sc = scopes if scopes is not None else cfg.scopes
        if sc:
            params["scope"] = cfg.scope_sep.join(sc)
        if cfg.pkce:
            params.update(code_challenge=challenge, code_challenge_method="S256")
        if cfg.resource:
            params["resource"] = cfg.resource
        sep = "&" if "?" in cfg.authorize_url else "?"
        return {"authorize_url": cfg.authorize_url + sep + urlencode(params), "state": state}

    async def _token_request(self, cfg: OAuthConfig, form: dict) -> dict:
        self._https(cfg.token_url)
        headers = {"Accept": "application/json"}
        cid, secret = cfg.cid(self.settings), cfg.secret(self.settings)
        if cfg.token_auth == "basic" and cid:
            headers["Authorization"] = "Basic " + base64.b64encode(f"{cid}:{secret}".encode()).decode()
        else:
            form = {**form, "client_id": cid, **({"client_secret": secret} if secret else {})}
        if cfg.resource:
            form["resource"] = cfg.resource
        resp = await self.http.request("POST", cfg.token_url, data=form, headers=headers, check=False)
        try:
            body = resp.json()
        except ValueError:
            body = {}
        if resp.status_code >= 400 or "error" in body:
            err = str(body.get("error") or f"http_{resp.status_code}")
            desc = str(body.get("error_description") or "")[:200]
            kind = "auth" if err in ("invalid_grant", "invalid_client", "unauthorized_client", "access_denied") or resp.status_code in (400, 401) else kind_for_status(resp.status_code)
            exc = ConnectorError(kind, f"{err}: {desc}".strip(": "), resp.status_code)
            exc.oauth_error = err  # type: ignore[attr-defined]
            raise exc
        if not body.get("access_token"):
            raise ConnectorError("bad_request", "token endpoint returned no access_token")
        return body

    def _auth_from(self, body: dict, old: Optional[dict] = None, cfg: Optional[OAuthConfig] = None) -> dict:
        old = old or {}
        exp = body.get("expires_in")
        scopes = body.get("scope")
        # provider-specific identifiers worth keeping (Notion bot_id/workspace_id); kept across refreshes
        extra = {**(old.get("extra") or {}), **(body.get("extra") or {}),
                 **{k: body[k] for k in ("bot_id", "workspace_id", "workspace_name") if body.get(k)}}
        return {"type": "oauth2", "access_token": body["access_token"],
                "refresh_token": body.get("refresh_token") or old.get("refresh_token", ""),
                "expires_at": int(self.clock() + float(exp)) if exp else None,
                "scopes": scopes.split() if isinstance(scopes, str) else (scopes or old.get("scopes") or (cfg.scopes if cfg else [])),
                **({"extra": extra} if extra else {})}

    async def complete(self, state: str, code: str, user_id: Optional[str] = None) -> Tuple[Connection, dict]:
        """Exchange the code. Returns (connection, state_doc). The state is consumed even if the exchange fails."""
        st = await self.store.pop_state(state, user_id)
        if not st:
            raise ConnectorError("bad_request", "invalid or expired state")
        defn = self.registry.get(st["connector"])
        if defn is None:
            raise ConnectorError("bad_request", "unknown connector")
        cfg = await self.config_for(defn, None, st.get("mcp_ctx"))
        form = {"grant_type": "authorization_code", "code": code, "redirect_uri": self.redirect_uri}
        if cfg.pkce:
            form["code_verifier"] = st["code_verifier"]
        body = await self._token_request(cfg, form)
        auth = self._auth_from(body, None, cfg)
        label = ""
        if defn.label_from:
            try:
                label = await defn.label_from(self.http, body) or ""
            except Exception:
                logger.warning("label lookup failed for %s", defn.id, exc_info=True)
        uid = st["user_id"]
        if st.get("conn_id"):  # reconnect an existing connection
            existing = await self.store.get(uid, st["conn_id"])
            if existing:
                await self.store.set_auth(uid, existing.id, auth)
                if label and label != existing.label:
                    await self.store.update(uid, existing.id, label=label)
                return (await self.store.get(uid, existing.id)), st  # type: ignore[return-value]
        conn = await self.store.create(uid, defn.id, label or (st.get("mcp_ctx") or {}).get("label") or defn.name, auth,
                                        config=(st.get("mcp_ctx") or {}).get("config"))
        return conn, st

    def _expiring(self, auth: dict) -> bool:
        exp = auth.get("expires_at")
        return bool(exp) and self.clock() >= exp - REFRESH_SKEW_SEC

    async def access_token(self, user_id: str, conn_id: str, stale: Optional[str] = None) -> str:
        """A valid access token, refreshing when within 120 s of expiry, or when ``stale`` (token that just 401'd)
        is still the stored one. One lock per connection + optimistic update => one refresh for N concurrent calls."""
        conn = await self.store.get(user_id, conn_id)
        if conn is None:
            raise ConnectorError("not_found", "connection not found")
        if conn.status == "needs_reauth":
            raise ConnectorError("auth", conn.status_detail or "connection needs to be reconnected")
        tok = conn.auth.get("access_token", "")
        if stale is None and tok and not self._expiring(conn.auth):
            return tok
        async with self._locks.setdefault(conn_id, asyncio.Lock()):
            conn = await self.store.get(user_id, conn_id)
            if conn is None:
                raise ConnectorError("not_found", "connection not found")
            tok = conn.auth.get("access_token", "")
            if conn.status == "needs_reauth":
                raise ConnectorError("auth", conn.status_detail or "connection needs to be reconnected")
            if stale is None and tok and not self._expiring(conn.auth):
                return tok  # someone else refreshed while we waited
            if stale is not None and tok and tok != stale:
                return tok
            return await self._refresh(conn)

    async def _refresh(self, conn: Connection) -> str:
        defn = self.registry.get(conn.connector)
        rt = conn.auth.get("refresh_token")
        if defn is None or not rt:
            await self._needs_reauth(conn, "no refresh token; reconnect required")
            raise ConnectorError("auth", "no refresh token; reconnect required")
        cfg = await self.config_for(defn, conn, None)
        read_at = conn.updated_at
        try:
            body = await self._token_request(cfg, {"grant_type": "refresh_token", "refresh_token": rt})
        except ConnectorError as exc:
            if getattr(exc, "oauth_error", "") in ("invalid_grant", "invalid_client", "unauthorized_client", "access_denied"):
                await self._needs_reauth(conn, f"refresh token rejected ({exc.oauth_error})")  # type: ignore[attr-defined]
            raise
        self.refresh_count += 1
        auth = self._auth_from(body, conn.auth, cfg)
        if await self.store.set_auth(conn.user_id, conn.id, auth, expected_updated_at=read_at):
            return auth["access_token"]
        fresh = await self.store.get(conn.user_id, conn.id)  # lost the race: use the winner's tokens
        return (fresh.auth.get("access_token") if fresh else "") or auth["access_token"]

    async def _needs_reauth(self, conn: Connection, detail: str) -> None:
        await self.store.set_status(conn.user_id, conn.id, "needs_reauth", detail)
        if self.notifier:
            await self.notifier.push(conn.user_id, "connection_needs_reauth", f"Reconnect {conn.label or conn.connector}",
                                     detail, f"/connectors/{conn.id}")

    async def revoke(self, conn: Connection) -> bool:
        """Best-effort call to the provider's revocation endpoint. Never raises."""
        defn = self.registry.get(conn.connector)
        if defn is None or defn.auth_type != "oauth2":
            return False
        try:
            cfg = await self.config_for(defn, conn, None)
            if not cfg.revoke_url:
                return False
            token = conn.auth.get("refresh_token") or conn.auth.get("access_token")
            await self.http.request("POST", cfg.revoke_url, data={"token": token, "client_id": cfg.cid(self.settings),
                                                                   **({"client_secret": cfg.secret(self.settings)} if cfg.secret(self.settings) else {})},
                                    check=False)
            return True
        except Exception:
            logger.warning("token revocation failed for %s", conn.connector, exc_info=True)
            return False


# ── call context + schema sanitizer ──────────────────────────────────────────

@dataclass
class CallContext:
    user_id: str
    conn: Connection
    svc: Any  # ConnectorService
    http: ConnectionHttp
    source: str = "agent"  # agent | automation | mcp | api
    session_id: str = ""
    run_id: str = ""
    tool_ctx: Any = None

    @property
    def settings(self) -> Any:
        return self.svc.settings


_KEEP = {"type", "description", "properties", "required", "items", "enum", "minimum", "maximum", "minItems",
         "maxItems", "minLength", "maxLength"}
MAX_DEPTH = 6


def sanitize_schema(schema: Any) -> dict:
    """Provider-safe copy of a JSON schema: inlines $ref, collapses oneOf/anyOf/allOf, drops unsupported keywords
    (format, const->enum, default, additionalProperties, ...), caps nesting at 6. The original is not mutated."""
    root = copy.deepcopy(schema) if isinstance(schema, dict) else {}

    def resolve(ref: str) -> Any:
        node: Any = root
        for part in ref.lstrip("#/").split("/"):
            if not part:
                continue
            if not isinstance(node, dict):
                return {}
            node = node.get(part.replace("~1", "/").replace("~0", "~"))
        return node if isinstance(node, dict) else {}

    def walk(node: Any, depth: int, seen: Tuple[str, ...]) -> dict:
        if not isinstance(node, dict):
            return {"type": "string"}
        while "$ref" in node:
            ref = node["$ref"]
            if ref in seen:  # recursive type: stop expanding
                return {"type": "object", "description": "(recursive structure; pass a JSON object)"}
            seen = seen + (ref,)
            extra = {k: v for k, v in node.items() if k != "$ref"}
            node = {**resolve(ref), **extra}
        hints: List[str] = []
        for key in ("oneOf", "anyOf"):
            variants = node.get(key)
            if isinstance(variants, list) and variants:
                variants = [walk(v, depth, seen) for v in variants]
                nonnull = [v for v in variants if v.get("type") != "null"] or variants
                pick = next((v for v in nonnull if v.get("type") == "object" or "properties" in v), nonnull[0])
                rest = [v for v in nonnull if v is not pick]
                if rest:
                    hints.append("Alternatives: " + "; ".join(_brief(v) for v in rest))
                node = {**{k: v for k, v in node.items() if k not in ("oneOf", "anyOf")}, **pick}
        if isinstance(node.get("allOf"), list):
            merged: dict = {k: v for k, v in node.items() if k != "allOf"}
            for part in node["allOf"]:
                part = walk(part, depth, seen)
                merged["properties"] = {**merged.get("properties", {}), **part.get("properties", {})}
                merged["required"] = sorted(set(merged.get("required", [])) | set(part.get("required", [])))
                for k, v in part.items():
                    merged.setdefault(k, v)
            node = merged
        if "const" in node:
            node = {**node, "enum": [node["const"]]}
        t = node.get("type")
        if isinstance(t, list):
            t = next((x for x in t if x != "null"), "string")
        if t is None:
            t = "object" if "properties" in node else ("array" if "items" in node else "string")
        out: dict = {"type": t}
        desc = node.get("description") or node.get("title") or ""
        if hints:
            desc = (desc + " " + " ".join(hints)).strip()
        if desc:
            out["description"] = desc[:600]
        if isinstance(node.get("enum"), list):
            out["enum"] = node["enum"]
        for k in ("minimum", "maximum", "minItems", "maxItems", "minLength", "maxLength"):
            if k in node and isinstance(node[k], (int, float)):
                out[k] = node[k]
        if t == "object":
            if depth >= MAX_DEPTH:
                out["description"] = (out.get("description", "") + " (nested object: pass a JSON object)").strip()
                return out
            props = node.get("properties") or {}
            out["properties"] = {str(k): walk(v, depth + 1, seen) for k, v in props.items()} if isinstance(props, dict) else {}
            req = [r for r in (node.get("required") or []) if r in out["properties"]]
            if req:
                out["required"] = req
        elif t == "array":
            out["items"] = walk(node.get("items") or {"type": "string"}, depth + 1, seen) if depth < MAX_DEPTH else {"type": "string"}
        return {k: v for k, v in out.items() if k in _KEEP}

    def _brief(v: dict) -> str:
        props = ",".join(list((v.get("properties") or {}).keys())[:6])
        return f"{v.get('type', 'any')}" + (f"({props})" if props else "")

    out = walk(root, 0, ())
    out["type"] = "object"
    out.setdefault("properties", {})
    return out
