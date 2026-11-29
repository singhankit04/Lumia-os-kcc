"""Connector platform public surface (PRD v3 §5): service, tool exposure for agents, lazy sibling discovery.

Extension contract lives in ``connector.core`` (read its docstring). Typical use from the runner::

    tools = await services.connector_tools(tool_ctx, app_def, user_message)   # async! -> list[ToolDefinition]

Per-turn state is kept in ``tool_ctx.cache``: ``connector_entries`` (all selectable tools), ``connector_selected``
(names chosen for this turn), ``connector_discovered`` (name -> ToolDefinition added by ``find_tools``; calling
``connector_tools`` again in the same turn includes them). If the runner puts its ``ToolRegistry`` in
``tool_ctx.cache["tool_registry"]``, discovered tools are also registered into it immediately.
"""
from __future__ import annotations

import asyncio
import importlib
import logging
import re
import time
from dataclasses import dataclass, field
from typing import Any, Awaitable, Callable, Dict, List, Optional

from runtime.tools import ToolDefinition

from .core import (REGISTRY, Audit, CallContext, ConnectionHttp, ConnectionStore, Connection, ConnectorDef,
                   ConnectorError, HttpClient, Notifier, OAuth2, OAuthConfig, Policy, ToolSpec, TriggerSpec,
                   ensure_connector_indexes, mask, redact, register, sanitize_schema, shape_result, slug, untrusted)

logger = logging.getLogger(__name__)

__all__ = ["REGISTRY", "Audit", "CallContext", "ConnectionHttp", "ConnectionStore", "Connection", "ConnectorDef",
           "ConnectorError", "ConnectorService", "HttpClient", "Notifier", "OAuth2", "OAuthConfig", "Policy",
           "ToolSpec", "TriggerSpec", "discover", "get_service", "register", "register_worker", "sanitize_schema",
           "shape_result", "tools_for", "untrusted", "sibling_modules"]

SIBLINGS = ("providers", "google", "mcp", "automation")
DEFAULT_BUDGET = 24
TOP_K = 8
_WORKERS: List[Callable[["ConnectorService"], Awaitable[Any]]] = []
_STOP = set("a an the to of for and or in on at my me is it this that with from please can you i do be what who how".split())


def register_worker(coro_factory: Callable[["ConnectorService"], Awaitable[Any]]) -> None:
    """Register a background worker: ``coro_factory(svc)`` returns a long-running coroutine (poller, scheduler...).
    Started by ``ConnectorService.start()`` and cancelled by ``stop()``; a crashing worker is logged and restarted."""
    if coro_factory not in _WORKERS:
        _WORKERS.append(coro_factory)


def sibling_modules() -> List[Any]:
    """Import sibling modules that exist. Only a *missing* sibling is tolerated; real import errors propagate."""
    mods = []
    for name in SIBLINGS:
        full = f"{__name__}.{name}"
        try:
            mods.append(importlib.import_module(full))
        except ModuleNotFoundError as exc:
            if exc.name != full:
                raise
    return mods


_discovered = False


def discover(registry: Optional[Dict[str, ConnectorDef]] = None, force: bool = False) -> Dict[str, ConnectorDef]:
    global _discovered
    registry = REGISTRY if registry is None else registry
    if _discovered and not force:
        return registry
    for mod in sibling_modules():
        fn = getattr(mod, "register", None)
        if callable(fn):
            fn(registry)
    _discovered = True
    return registry


def _tokens(text: str) -> List[str]:
    out = []
    for t in re.findall(r"[a-z0-9]+", (text or "").lower()):
        if t not in _STOP and len(t) > 1:
            out.append(t[:-1] if len(t) > 3 and t.endswith("s") else t)
    return out


@dataclass
class _Entry:
    name: str  # full model-facing name
    prefix: str
    defn: ConnectorDef
    spec: ToolSpec
    conns: List[Connection] = field(default_factory=list)

    def score(self, query: List[str]) -> float:
        if not query:
            return 0.0
        name_t = set(_tokens(self.name.replace("_", " ")))
        desc_t = set(_tokens(self.spec.description))
        conn_t = set(_tokens(self.defn.name + " " + self.prefix.replace("_", " ")))
        return sum(3.0 * (t in name_t) + 1.0 * (t in desc_t) + 2.0 * (t in conn_t) for t in set(query))


def _allowed(app_def: Any, connector_id: str) -> bool:
    conns = getattr(app_def, "connectors", [])
    if conns == "all":
        return True
    return isinstance(conns, (list, tuple, set)) and connector_id in conns


class ConnectorService:
    """Owns the stores and the tool bridge. Attach as ``ctx.connectors``."""

    def __init__(self, db: Any, settings: Any, http: Optional[HttpClient] = None,
                 registry: Optional[Dict[str, ConnectorDef]] = None, clock: Callable[[], float] = time.time,
                 allow_http_oauth: bool = False, auto_discover: bool = True) -> None:
        self.db, self.settings = db, settings
        self.registry = REGISTRY if registry is None else registry
        if auto_discover:
            discover(self.registry)
        self.http = http or HttpClient()
        self.store = ConnectionStore(db, settings)
        self.audit = Audit(db)
        self.notifier = Notifier(db)
        self.oauth = OAuth2(self.store, settings, self.http, self.registry, self.notifier, clock=clock,
                            allow_http=allow_http_oauth)
        self._workers: List[Callable[["ConnectorService"], Awaitable[Any]]] = []
        self._tasks: List[asyncio.Task] = []
        self.health_interval = 24 * 3600

    # lifecycle
    def register_worker(self, coro_factory: Callable[["ConnectorService"], Awaitable[Any]]) -> None:
        self._workers.append(coro_factory)

    async def start(self) -> None:
        await ensure_connector_indexes(self.db)
        for mod in sibling_modules():
            hook = getattr(mod, "start", None)
            if callable(hook):
                res = hook(self)
                if asyncio.iscoroutine(res):
                    await res
        for factory in [*_WORKERS, self._health_worker_factory, *self._workers]:
            self._tasks.append(asyncio.create_task(self._supervise(factory)))

    async def stop(self) -> None:
        for t in self._tasks:
            t.cancel()
        for t in self._tasks:
            try:
                await t
            except (asyncio.CancelledError, Exception):
                pass
        self._tasks.clear()
        for mod in sibling_modules():
            hook = getattr(mod, "stop", None)
            if callable(hook):
                try:
                    res = hook(self)
                    if asyncio.iscoroutine(res):
                        await res
                except Exception:
                    logger.exception("connector module stop failed")
        await self.http.aclose()

    async def _supervise(self, factory: Callable[["ConnectorService"], Awaitable[Any]]) -> None:
        while True:
            try:
                await factory(self)
                return
            except asyncio.CancelledError:
                raise
            except Exception:
                logger.exception("connector worker crashed; restarting in 30s")
                await asyncio.sleep(30)

    async def _health_worker_factory(self, svc: "ConnectorService") -> None:
        while True:
            await asyncio.sleep(self.health_interval)
            await self.health_check_all()

    async def health_check_all(self) -> int:
        n = 0
        for conn in await self.store.all_active():
            try:
                await self.test_connection(conn.user_id, conn.id)
                n += 1
            except Exception:
                logger.exception("health check failed for %s", conn.id)
        return n

    # catalog / connections
    def defn_for(self, connector: str) -> ConnectorDef:
        defn = self.registry.get(connector)
        if defn is None:
            raise ConnectorError("not_found", f"unknown connector {connector}")
        return defn

    def tool_infos(self, defn: ConnectorDef, conn: Optional[Connection]) -> List[dict]:
        specs = defn.tools_for_connection(conn) if conn is not None else list(defn.tools)
        prefix = defn.prefix_for(conn) if conn is not None else defn.id
        out = []
        for s in specs:
            full = slug(f"{prefix}_{s.name}")[:64]
            ov = self._override(conn, full, s.name) if conn else {}
            out.append({"name": full, "description": s.description, "risk": s.risk, "untrusted": s.untrusted,
                        "default_policy": Policy.resolve(s.risk), "policy": Policy.resolve(s.risk, ov),
                        "enabled": ov.get("enabled", True) is not False})
        return out

    @staticmethod
    def _override(conn: Connection, full: str, bare: str) -> dict:
        return conn.tools.get(full) or conn.tools.get(bare) or {}

    async def catalog(self, user_id: str) -> List[dict]:
        conns = await self.store.list(user_id)
        out = []
        for defn in self.registry.values():
            if not defn.is_configured(self.settings):
                continue
            mine = [c.public() for c in conns if c.connector == defn.id]
            out.append({"id": defn.id, "name": defn.name, "description": defn.description, "category": defn.category,
                        "icon": defn.icon, "auth_type": defn.auth_type, "access": defn.scopes,
                        "tools": self.tool_infos(defn, None), "triggers": [{"id": t.id, "name": t.name, "kind": t.kind} for t in defn.triggers],
                        "connections": mine, "connected": any(c["status"] == "active" for c in mine)})
        return out

    async def start_connect(self, user_id: str, connector: str, body: Optional[dict] = None) -> dict:
        body = body or {}
        defn = self.defn_for(connector)
        if not defn.is_configured(self.settings):
            raise ConnectorError("bad_request", f"{defn.name} is not configured on this server")
        if defn.start_link is not None:
            return await defn.start_link(self, user_id, body)
        if defn.auth_type == "oauth2":
            if body.get("connection_id"):  # reconnect
                if not await self.store.get(user_id, body["connection_id"]):
                    raise ConnectorError("not_found", "connection not found")
            return await self.oauth.start(user_id, defn, redirect_after=str(body.get("redirect_after", ""))[:300],
                                          conn_id=str(body.get("connection_id", "")), scopes=body.get("scopes"))
        if defn.connect is not None:
            conn = await defn.connect(self, user_id, body)
            return {"connection": conn.public()}
        raise ConnectorError("bad_request", f"{defn.name} cannot be connected this way")

    async def connection_detail(self, user_id: str, conn_id: str) -> Optional[dict]:
        conn = await self.store.get(user_id, conn_id)
        if conn is None:
            return None
        defn = self.registry.get(conn.connector)
        pub = conn.public()
        pub["tool_list"] = self.tool_infos(defn, conn) if defn else []
        return pub

    async def patch_connection(self, user_id: str, conn_id: str, body: dict) -> Optional[Connection]:
        conn = await self.store.get(user_id, conn_id)
        if conn is None:
            return None
        fields: Dict[str, Any] = {}
        if isinstance(body.get("label"), str):
            fields["label"] = body["label"].strip()[:120]
        if body.get("enabled") is not None:
            fields["status"] = "active" if body["enabled"] else "disabled"
            fields["status_detail"] = ""
        if isinstance(body.get("tools"), dict):
            tools = dict(conn.tools)
            for name, ov in body["tools"].items():
                if not isinstance(ov, dict):
                    continue
                clean: Dict[str, Any] = {}
                if "enabled" in ov:
                    clean["enabled"] = bool(ov["enabled"])
                if ov.get("policy") in ("auto", "ask", "off"):
                    clean["policy"] = ov["policy"]
                tools[str(name)[:80]] = {**tools.get(str(name), {}), **clean}
            fields["tools"] = tools
        return await self.store.update(user_id, conn_id, **fields)

    async def disconnect(self, user_id: str, conn_id: str) -> bool:
        conn = await self.store.get(user_id, conn_id)
        if conn is None:
            return False
        await self.oauth.revoke(conn)
        defn = self.registry.get(conn.connector)
        if defn and defn.on_disconnect:
            try:
                await defn.on_disconnect(conn, self)
            except Exception:
                logger.exception("on_disconnect failed")
        return await self.store.delete(user_id, conn_id)

    async def test_connection(self, user_id: str, conn_id: str) -> dict:
        conn = await self.store.get(user_id, conn_id)
        if conn is None:
            raise ConnectorError("not_found", "connection not found")
        defn = self.registry.get(conn.connector)
        if conn.status == "disabled":
            return {"ok": False, "status": "disabled", "detail": ""}
        try:
            ctx = self._ctx(conn, defn, "api")
            if defn and defn.health:
                await defn.health(conn, ctx)
            elif conn.auth.get("type") == "oauth2":
                await self.oauth.access_token(user_id, conn_id)  # refreshes when due; keeps refresh tokens alive
            if conn.status == "error":
                await self.store.set_status(user_id, conn_id, "active")
            return {"ok": True, "status": "active", "detail": ""}
        except ConnectorError as exc:
            if exc.kind == "auth":
                fresh = await self.store.get(user_id, conn_id)
                if fresh and fresh.status != "needs_reauth":
                    await self.oauth._needs_reauth(fresh, str(exc))
                return {"ok": False, "status": "needs_reauth", "detail": str(exc)}
            await self.store.set_status(user_id, conn_id, "error", str(exc)[:200])
            return {"ok": False, "status": "error", "detail": str(exc)}

    # execution
    def _ctx(self, conn: Connection, defn: Optional[ConnectorDef], source: str, session_id: str = "", run_id: str = "",
             tool_ctx: Any = None) -> CallContext:
        http = ConnectionHttp(self.http, self.oauth, conn, defn.max_rps if defn else 10.0)
        return CallContext(user_id=conn.user_id, conn=conn, svc=self, http=http, source=source, session_id=session_id,
                           run_id=run_id, tool_ctx=tool_ctx)

    async def execute(self, user_id: str, conn: Connection, defn: ConnectorDef, spec: ToolSpec, args: dict,
                      source: str = "agent", session_id: str = "", run_id: str = "", tool_ctx: Any = None,
                      audit_name: str = "") -> Any:
        """Run one tool handler for one connection: status check, timeout, shaping, audit row, health counters."""
        args = {k: v for k, v in args.items() if k != "account"}
        fresh = await self.store.get(user_id, conn.id)
        t0 = time.monotonic()
        ok, kind = False, ""
        name = audit_name or f"{defn.id}_{spec.name}"
        try:
            if fresh is None or fresh.status != "active":
                raise ConnectorError("auth", (fresh.status_detail if fresh else "") or "connection is not active")
            missing = [k for k in (spec.params or {}).get("required", []) if k not in args]
            if missing:
                raise ConnectorError("bad_request", f"missing required argument(s): {', '.join(missing)}")
            ctx = self._ctx(fresh, defn, source, session_id, run_id, tool_ctx)
            try:
                res = await asyncio.wait_for(spec.handler(fresh, args, ctx), spec.timeout or None)
            except asyncio.TimeoutError:
                raise ConnectorError("network", f"{name} timed out after {spec.timeout:g}s")
            ok = True
            return shape_result(res)
        except ConnectorError as exc:
            kind = exc.kind
            raise
        except asyncio.CancelledError:
            kind = "cancelled"
            raise
        except Exception as exc:
            kind = "server"
            logger.exception("connector tool %s crashed", name)
            raise ConnectorError("server", f"{type(exc).__name__}: {exc}"[:300]) from exc
        finally:
            await self.audit.write(user_id, conn.id, name, args, ok, kind, (time.monotonic() - t0) * 1000, source)
            if fresh is not None:
                await self.store.touch(user_id, conn.id, ok)

    async def call(self, user_id: str, connector: str, tool: str, args: dict, *, connection_id: str = "",
                   source: str = "automation", run_id: str = "") -> Any:
        """Programmatic call (automation engine, MCP server). Caller is responsible for approvals."""
        defn = self.defn_for(connector)
        conns = [c for c in await self.store.list(user_id, connector, "active") if not connection_id or c.id == connection_id]
        if not conns:
            raise ConnectorError("auth", f"no active {defn.name} connection")
        conn = conns[0]
        spec = next((s for s in defn.tools_for_connection(conn) if s.name == tool), None)
        if spec is None:
            raise ConnectorError("not_found", f"unknown tool {tool}")
        if Policy.resolve(spec.risk, self._override(conn, f"{defn.prefix_for(conn)}_{spec.name}", spec.name)) == "off":
            raise ConnectorError("bad_request", f"tool {tool} is disabled for this connection")
        return await self.execute(user_id, conn, defn, spec, args, source=source, run_id=run_id,
                                  audit_name=f"{defn.prefix_for(conn)}_{spec.name}")

    # tool exposure (§5.4)
    async def build_entries(self, user_id: str, app_def: Any) -> List[_Entry]:
        entries: Dict[str, _Entry] = {}
        for conn in await self.store.list(user_id, status="active"):
            defn = self.registry.get(conn.connector)
            if defn is None or not _allowed(app_def, defn.id):
                continue
            prefix = defn.prefix_for(conn)
            for spec in defn.tools_for_connection(conn):
                name = slug(f"{prefix}_{spec.name}")[:64]
                if Policy.resolve(spec.risk, self._override(conn, name, spec.name)) == "off":
                    continue
                e = entries.setdefault(name, _Entry(name, prefix, defn, spec))
                e.conns.append(conn)
        return list(entries.values())

    def _tool_definition(self, e: _Entry, tc: Any) -> ToolDefinition:
        spec, defn = e.spec, e.defn
        params = sanitize_schema(spec.params)
        multi = len(e.conns) > 1
        labels = [c.label or c.id for c in e.conns]
        desc = spec.description.strip()
        if multi:
            params["properties"]["account"] = {"type": "string", "enum": labels,
                                               "description": f"Which account to use (default: {labels[0]})"}
            desc += f" Accounts: {', '.join(labels)}; pass `account` to choose (default {labels[0]})."
        elif labels and labels[0]:
            desc += f" (account: {labels[0]})"
        policies = [Policy.resolve(spec.risk, self._override(c, e.name, spec.name)) for c in e.conns]
        policy = "ask" if "ask" in policies else "auto"

        def pick(args: dict) -> Connection:
            want = args.get("account")
            if want:
                for c in e.conns:
                    if want in (c.label, c.id):
                        return c
                raise ConnectorError("bad_request", f"unknown account {want!r}; choose from {', '.join(labels)}")
            return e.conns[0]

        async def fn(**args: Any) -> Any:
            conn = pick(args)
            sess = getattr(getattr(tc, "session", None), "id", "") or ""
            return await self.execute(tc.user_id, conn, defn, spec, args, "agent", sess, tool_ctx=tc, audit_name=e.name)

        def preview(args: dict) -> str:
            try:
                text = spec.preview(args) if spec.preview else ""
            except Exception:
                text = ""
            if not text:
                text = f"{defn.name}: {spec.name} " + ", ".join(f"{k}={str(v)[:40]}" for k, v in list(redact(args).items())[:4])
            acct = args.get("account") or (labels[0] if labels else "")
            return f"{text} [{acct}]" if acct else text

        return ToolDefinition(name=e.name, description=desc, parameters=params, fn=fn,
                              is_concurrency_safe=spec.risk == "read", risk=spec.risk, untrusted=spec.untrusted,
                              preview=preview, policy=policy, source=f"{defn.id}:{spec.name}", timeout=spec.timeout)

    def _meta_tools(self, tc: Any) -> List[ToolDefinition]:
        def entries() -> Dict[str, _Entry]:
            return {e.name: e for e in tc.cache.get("connector_entries", [])}

        def discover_tool(e: _Entry) -> ToolDefinition:
            disc = tc.cache.setdefault("connector_discovered", {})
            td = disc.get(e.name)
            if td is None:
                td = disc[e.name] = self._tool_definition(e, tc)
                reg = tc.cache.get("tool_registry")
                if reg is not None and hasattr(reg, "register") and getattr(reg, "get", lambda n: None)(e.name) is None:
                    reg.register(td)
            return td

        async def find_tools(query: str = "") -> Any:
            ranked = sorted(entries().values(), key=lambda e: (-e.score(_tokens(query)), e.name))
            found = [e for e in ranked if e.score(_tokens(query)) > 0][:TOP_K]
            out = []
            for e in found:
                td = discover_tool(e)
                out.append({"name": td.name, "description": td.description, "risk": td.risk, "schema": td.parameters})
            return out or {"tools": [], "note": "no matching tools"}

        async def call_tool(name: str = "", args: Optional[dict] = None) -> Any:
            e = entries().get(name)
            if e is None:
                raise ConnectorError("not_found", f"unknown tool {name!r}; use find_tools first")
            td = discover_tool(e)
            if td.risk != "read" or td.policy != "auto":
                raise ConnectorError(
                    "bad_request", f"{name} needs user approval, so it cannot run through call_tool. It is now "
                    f"available as a normal tool named {name}: call it directly.")
            return await td.fn(**(args or {}))

        return [
            ToolDefinition(
                name="find_tools",
                description="Search the user's connected apps (Gmail, Notion, MCP servers...) for tools matching a "
                            "query. Returns names, descriptions and schemas; found tools become callable directly.",
                parameters={"type": "object", "properties": {"query": {"type": "string", "description": "what you want to do"}},
                            "required": ["query"]},
                fn=find_tools, is_concurrency_safe=True),
            ToolDefinition(
                name="call_tool",
                description="Call a read-only connector tool found with find_tools by name. Tools that change data "
                            "are exposed as normal tools after find_tools instead.",
                parameters={"type": "object", "properties": {"name": {"type": "string"}, "args": {"type": "object"}},
                            "required": ["name"]},
                fn=call_tool, is_concurrency_safe=True, untrusted=True, source="connector:call_tool"),
        ]

    async def connector_tools(self, tc: Any, app_def: Any, user_message: str = "") -> List[ToolDefinition]:
        """Tools for this turn (§5.4.3). Safe to call every step; selection is fixed per turn."""
        if not getattr(app_def, "connectors", None):
            return []
        cache = tc.cache
        if "connector_entries" not in cache:
            cache["connector_entries"] = await self.build_entries(tc.user_id, app_def)
        entries: List[_Entry] = cache["connector_entries"]
        if not entries:
            return []
        budget = int(getattr(self.settings, "connector_tool_budget", 0) or DEFAULT_BUDGET)
        if "connector_selected" not in cache:
            if len(entries) <= budget:
                cache["connector_selected"] = [e.name for e in entries]
                cache["connector_meta"] = False
            else:
                q = _tokens(user_message + " " + str(cache.get("recent_text", "")))
                ranked = sorted(entries, key=lambda e: (-e.score(q), e.name))
                cache["connector_selected"] = [e.name for e in ranked[:TOP_K] if e.score(q) > 0]
                cache["connector_meta"] = True
        by_name = {e.name: e for e in entries}
        built = cache.setdefault("connector_built", {})
        out: List[ToolDefinition] = []
        for n in cache["connector_selected"]:
            if n in by_name:
                if n not in built:
                    built[n] = self._tool_definition(by_name[n], tc)
                out.append(built[n])
        seen = {t.name for t in out}
        if cache.get("connector_meta"):
            out.extend(self._meta_tools(tc))
            for n, td in cache.get("connector_discovered", {}).items():
                if n not in seen:
                    out.append(td)
        return out


def get_service(services: Any) -> ConnectorService:
    """The ConnectorService of a RuntimeContext (created lazily when main did not wire one, e.g. in tests)."""
    svc = getattr(services, "connectors", None)
    if svc is None:
        svc = ConnectorService(services.db, services.settings)
        try:
            services.connectors = svc
        except Exception:
            pass
    return svc


async def tools_for(tc: Any, app_def: Any, user_message: str = "") -> List[ToolDefinition]:
    """§5.4 entry point: connector tools for this turn (async because connections live in Mongo)."""
    return await get_service(tc.services).connector_tools(tc, app_def, user_message)
