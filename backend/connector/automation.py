"""Lumia Automation (PRD v3 §8): workflow model + validation, node catalog, expression sandbox, lease-based execution
engine, scheduler, pollers, public hooks, templates, REST routes and the Automation copilot tools.

Sibling-module contract (see ``connector.core``): this module exports ``router`` (mounted under /api), ``register`` is
not needed (it defines no connector), ``start(svc)`` / ``stop(svc)`` start the background workers.

Collections (every document carries ``user_id``; every query is scoped by it):
  automations, automation_versions, automation_runs, automation_run_steps, automation_effects (side-effect ledger),
  automation_events (trigger dedupe, ``_id = <workflow>:<sha1(dedupe_key)>``), automation_hooks (public tokens),
  automation_blobs (large node outputs, 7 days), automation_dedupe (data.dedupe node), trigger_state (schedule + poll
  cursors), automation_settings (per-user sandbox project for code nodes).

Workflow JSON (what the API stores/returns)::

    {id, name, description, active, paused_reason, timezone, version, nodes: [Node], edges: [[from, to] | [from, to, port]],
     settings: {timeout_sec, max_concurrency, on_error, error_workflow, misfire, vars}, created_at, updated_at,
     next_run_at, stats, hooks: [{node_id, kind, url, token}]}
    Node = {id, type, name, params, credentials: {connector_id: "conn_..."}, retry: {max, backoff, base_sec},
            timeout_sec, disabled, on_error: stop|continue|branch, always_output, mode: each|once, pinned, position,
            notes, allow_destructive}
    port = integer output index of the source node, or the string "error" (error output of an on_error=branch node).
"""
from __future__ import annotations

import asyncio
import base64
import csv
import difflib
import hashlib
import hmac
import io
import json
import logging
import os
import re
import secrets
import time
import types
import uuid
from dataclasses import dataclass, field, replace
from datetime import date, datetime, timedelta, timezone
from typing import Any, Awaitable, Callable, Dict, Iterable, List, Optional, Tuple
from urllib.parse import quote
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

from fastapi import APIRouter, Depends, HTTPException, Request
from fastapi.responses import JSONResponse, StreamingResponse
from jinja2 import Undefined
from jinja2 import nodes as jn
from jinja2.exceptions import TemplateError, TemplateSyntaxError, UndefinedError
from jinja2.runtime import LoopContext
from jinja2.sandbox import ImmutableSandboxedEnvironment, SecurityError

from api.auth import current_user, get_ctx
from runtime.registry import AppDefinition
from runtime.tools import ToolContext, ToolDefinition, UNTRUSTED_RULE

from .core import ConnectorError, REGISTRY, sanitize_schema, untrusted as wrap_untrusted

logger = logging.getLogger(__name__)

UTC = timezone.utc

# ── limits / defaults ────────────────────────────────────────────────────────
MAX_NODES = 100
MAX_ACTIVE_DEFAULT = 50
MAX_DOC_BYTES = 512 * 1024
MAX_STEP_OUTPUT = 256 * 1024  # §8.5: stored per node per run; larger outputs are truncated, the full data is a blob
MAX_BLOB_BYTES = 8 * 1024 * 1024
BLOB_TTL_SEC = 7 * 86400
MAX_ITEMS = 10_000
LEASE_SEC = 60.0
RUN_CONCURRENCY = 4
USER_MAX_RUNNING = 5
CIRCUIT_THRESHOLD = 10
MAX_QUEUED_PER_WORKFLOW = 200
MAX_VERSIONS = 100
MAX_RESUMES = 8
MISFIRE_GRACE_SEC = 120.0
WEBHOOK_MAX_BODY = 1024 * 1024
WEBHOOK_REPLAY_WINDOW = 300.0
WEBHOOK_PER_MIN = 60
RETRYABLE = {"rate_limit", "server", "network", "timeout", "upstream"}
EXPR_MAX_OUTPUT = 1024 * 1024
EXPR_MAX_TEMPLATE = 20_000
EXPR_TIMEOUT_SEC = 2.0
EXPR_MAX_RANGE = 10_000
EXPR_MAX_SEQ = 100_000
NODE_ID_RE = re.compile(r"^[A-Za-z0-9_-]{1,40}$")
CONN_ID_RE = re.compile(r"^conn_[A-Za-z0-9]{1,64}$")
SECRET_KEY_RE = re.compile(r"(api[_-]?key|token|secret|passw(or)?d|authorization|bearer|private[_-]?key|credential)", re.I)
SECRET_VALUE_RE = re.compile(r"(\bsk-[A-Za-z0-9_-]{20,}|\bghp_[A-Za-z0-9]{30,}|\bxox[abp]-[A-Za-z0-9-]{10,}|AIza[0-9A-Za-z_-]{30,}"
                             r"|-----BEGIN [A-Z ]*PRIVATE KEY-----)")


def iso(ts: Optional[float]) -> Optional[str]:
    return None if ts is None else datetime.fromtimestamp(ts, UTC).isoformat()


def new_id(prefix: str) -> str:
    return f"{prefix}_{uuid.uuid4().hex[:16]}"


def jdump(obj: Any) -> str:
    return json.dumps(obj, default=str, ensure_ascii=False, separators=(",", ":"))


def sha1(text: str) -> str:
    return hashlib.sha1(text.encode("utf-8", "replace")).hexdigest()


def get_tz(name: str) -> ZoneInfo:
    try:
        return ZoneInfo(name or "UTC")
    except (ZoneInfoNotFoundError, ValueError, KeyError):
        raise ValueError(f"unknown timezone {name!r} (use an IANA name such as Asia/Kolkata)")


# ── errors ───────────────────────────────────────────────────────────────────

class AutomationError(Exception):
    pass


class NodeError(Exception):
    """kind: rate_limit | server | network | timeout | upstream (retryable) | auth | bad_request | not_found |
    expression | quota | stop | internal (not retried)."""

    def __init__(self, kind: str, message: str, retry_after: Optional[float] = None, retryable: Optional[bool] = None):
        super().__init__(message)
        self.kind = kind
        self.retry_after = retry_after
        self.retryable = (kind in RETRYABLE) if retryable is None else retryable

    def to_dict(self) -> dict:
        return {"kind": self.kind, "message": str(self.args[0] if self.args else "")[:1000]}


class WaitRequest(Exception):
    """Raised by a node handler to park the run: ``cond`` = {type: time|approval|webhook, at?, approval_id?, token?}."""

    def __init__(self, cond: dict):
        super().__init__(cond.get("type", "wait"))
        self.cond = cond


class QuotaExceeded(AutomationError):
    pass


class ValidationFailed(AutomationError):
    def __init__(self, issues: List[dict]):
        self.issues = issues
        errs = [i for i in issues if i["level"] == "error"] or issues
        super().__init__("; ".join(i["message"] for i in errs[:5]))


def _issue(level: str, code: str, message: str, node_id: Optional[str] = None, path: str = "", hint: str = "") -> dict:
    out = {"level": level, "code": code, "message": message, "node_id": node_id, "path": path}
    if hint:
        out["hint"] = hint
    return out


# ── items model (§8.1) ───────────────────────────────────────────────────────

def to_item(x: Any) -> dict:
    if isinstance(x, dict) and "json" in x and set(x) <= {"json", "files"} and isinstance(x["json"], dict):
        out = {"json": x["json"]}
        if x.get("files"):
            out["files"] = x["files"]
        return out
    if isinstance(x, dict):
        return {"json": x}
    return {"json": {"value": x}}


def norm_items(x: Any) -> List[dict]:
    """Anything -> list of items ``{"json": {...}, "files": [...]}``."""
    if x is None:
        return []
    if isinstance(x, (list, tuple)):
        return [to_item(i) for i in x]
    return [to_item(x)]


def jsons(items: List[dict]) -> List[Any]:
    return [i.get("json", {}) for i in items]


def _to_json(v: Any) -> Any:
    if isinstance(v, Undefined):
        return None
    if isinstance(v, (datetime, date)):
        return v.isoformat()
    if isinstance(v, tuple):
        return [_to_json(i) for i in v]
    if isinstance(v, list):
        return [_to_json(i) for i in v]
    if isinstance(v, dict):
        return {k: _to_json(i) for k, i in v.items()}
    return v


def _dig(obj: Any, path: str) -> Any:
    """``a.b.0.c`` lookup in nested dict/list (None when missing)."""
    cur = obj
    for part in str(path).split("."):
        if part == "":
            continue
        if isinstance(cur, dict):
            cur = cur.get(part)
        elif isinstance(cur, list) and part.lstrip("-").isdigit():
            try:
                cur = cur[int(part)]
            except IndexError:
                return None
        else:
            return None
        if cur is None:
            return None
    return cur


# ── expression sandbox (§8.4) ────────────────────────────────────────────────

class ExpressionError(Exception):
    pass


class _Undefined(Undefined):
    """Missing values render as empty text; blocked (unsafe) access raises as soon as it is used."""
    __slots__ = ()

    def __str__(self) -> str:
        if self._undefined_exception is SecurityError:
            self._fail_with_undefined_error()
        return ""


def _safe_range(*args: int) -> range:
    r = range(*[int(a) for a in args])
    if len(r) > EXPR_MAX_RANGE:
        raise SecurityError(f"range() is limited to {EXPR_MAX_RANGE} items")
    return r


_safe_range._lumia_safe = True  # type: ignore[attr-defined]


def _as_dt(value: Any) -> datetime:
    if isinstance(value, datetime):
        return value
    if isinstance(value, date):
        return datetime(value.year, value.month, value.day, tzinfo=UTC)
    if isinstance(value, (int, float)):
        return datetime.fromtimestamp(float(value), UTC)
    if isinstance(value, str):
        try:
            d = datetime.fromisoformat(value.replace("Z", "+00:00"))
        except ValueError:
            raise ValueError(f"cannot read {value!r} as a date")
        return d if d.tzinfo else d.replace(tzinfo=UTC)
    raise ValueError("expected a date")


def f_date(value: Any, fmt: str = "%Y-%m-%d") -> str:
    return _as_dt(value).strftime(str(fmt))


def f_iso(value: Any) -> str:
    return _as_dt(value).isoformat()


def f_startofday(value: Any) -> datetime:
    d = _as_dt(value)
    return d.replace(hour=0, minute=0, second=0, microsecond=0)


def f_endofday(value: Any) -> datetime:
    return f_startofday(value) + timedelta(days=1) - timedelta(seconds=1)


def f_add_days(value: Any, n: Any = 0) -> datetime:
    return _as_dt(value) + timedelta(days=float(n))


def f_add_hours(value: Any, n: Any = 0) -> datetime:
    return _as_dt(value) + timedelta(hours=float(n))


def f_tojson(value: Any, indent: Optional[int] = None) -> str:
    return json.dumps(_to_json(value), default=str, ensure_ascii=False, indent=indent)


def f_slugify(value: Any) -> str:
    return re.sub(r"[^a-z0-9]+", "-", str(value).lower()).strip("-")


def f_md5(value: Any) -> str:
    return hashlib.md5(str(value).encode("utf-8"), usedforsecurity=False).hexdigest()


def f_untrusted(value: Any, source: str = "automation") -> str:
    return wrap_untrusted(value if isinstance(value, str) else f_tojson(value), source)


_ALLOWED_FILTERS = {"abs", "capitalize", "count", "d", "default", "dictsort", "first", "float", "int", "join", "last",
                    "length", "list", "lower", "map", "max", "min", "reject", "rejectattr", "replace", "reverse",
                    "round", "select", "selectattr", "sort", "string", "sum", "title", "trim", "truncate", "unique",
                    "upper", "urlencode", "wordcount", "batch", "slice"}
_SAFE_TYPES = (dict, list, tuple, str, int, float, bool, type(None), datetime, date, timedelta, LoopContext, Undefined)
_DENIED_METHODS = {"format", "format_map", "mro", "encode", "decode"}
_FORBIDDEN_STMTS = tuple(getattr(jn, n) for n in (
    "Macro", "CallBlock", "Import", "FromImport", "Include", "Extends", "Block", "FilterBlock", "ScopedEvalContextModifier",
    "EvalContextModifier", "ImportedName", "ContextReference", "DerivedContextReference", "InternalName", "NSRef")
    if hasattr(jn, n))


class _SafeEnv(ImmutableSandboxedEnvironment):
    intercepted_binops = frozenset(["**", "*"])

    def is_safe_attribute(self, obj: Any, attr: str, value: Any) -> bool:
        if not isinstance(obj, _SAFE_TYPES):
            return False
        if attr in _DENIED_METHODS:
            return False
        return super().is_safe_attribute(obj, attr, value)

    def is_safe_callable(self, obj: Any) -> bool:
        if getattr(obj, "_lumia_safe", False):
            return True
        owner = getattr(obj, "__self__", None)
        if owner is not None and isinstance(owner, _SAFE_TYPES) and getattr(obj, "__name__", "_")[:1] != "_":
            return getattr(obj, "__name__", "") not in _DENIED_METHODS and super().is_safe_callable(obj)
        return False

    def call_binop(self, context: Any, operator: str, left: Any, right: Any) -> Any:
        if operator == "**":
            if isinstance(left, (int, float)) and isinstance(right, (int, float)) and (abs(right) > 64 or abs(left) > 1e9):
                raise SecurityError("exponent too large")
        elif operator == "*":
            for a, b in ((left, right), (right, left)):
                if isinstance(a, (str, list, tuple)) and isinstance(b, int) and len(a) * max(b, 0) > EXPR_MAX_SEQ:
                    raise SecurityError("repetition too large")
        return super().call_binop(context, operator, left, right)

    def concat(self, gen: Iterable[Any]) -> str:  # type: ignore[override]
        out: List[str] = []
        total = 0
        start = time.monotonic()
        for chunk in gen:
            s = chunk if isinstance(chunk, str) else str(chunk)
            total += len(s)
            if total > EXPR_MAX_OUTPUT:
                raise ExpressionError(f"expression output exceeds {EXPR_MAX_OUTPUT // 1024} KB")
            if time.monotonic() - start > EXPR_TIMEOUT_SEC:
                raise ExpressionError(f"expression timed out after {EXPR_TIMEOUT_SEC:g}s")
            out.append(s)
        return "".join(out)


def _make_env() -> _SafeEnv:
    env = _SafeEnv(undefined=_Undefined, autoescape=False, keep_trailing_newline=True)
    env.globals = {"range": _safe_range}
    env.filters = {k: v for k, v in env.filters.items() if k in _ALLOWED_FILTERS}
    env.filters.update({"tojson": f_tojson, "date": f_date, "iso": f_iso, "slugify": f_slugify, "md5": f_md5,
                        "startofday": f_startofday, "endofday": f_endofday, "add_days": f_add_days,
                        "add_hours": f_add_hours, "untrusted": f_untrusted})
    return env


_DELIM = re.compile(r"(\{\{.*?\}\}|\{%.*?%\})", re.S)
_SINGLE = re.compile(r"^\s*\{\{((?:(?!\}\}).)*)\}\}\s*$", re.S)
_DOLLAR = re.compile(r"\$([A-Za-z_]\w*)")


def _dollar(block: str) -> str:
    """``$json`` -> ``json`` outside string literals (n8n-style names inside {{ }} and {% %})."""
    out, quote_ch, i = [], "", 0
    while i < len(block):
        ch = block[i]
        if quote_ch:
            out.append(ch)
            if ch == "\\" and i + 1 < len(block):
                out.append(block[i + 1])
                i += 1
            elif ch == quote_ch:
                quote_ch = ""
        elif ch in ("'", '"'):
            quote_ch = ch
            out.append(ch)
        elif ch == "$" and i + 1 < len(block) and (block[i + 1].isalpha() or block[i + 1] == "_"):
            m = _DOLLAR.match(block, i)
            out.append(m.group(1))
            i = m.end() - 1
        else:
            out.append(ch)
        i += 1
    return "".join(out)


def preprocess(src: str) -> str:
    return _DELIM.sub(lambda m: _dollar(m.group(0)), src) if "$" in src else src


def has_expr(s: Any) -> bool:
    return isinstance(s, str) and ("{{" in s or "{%" in s)


class ExprEngine:
    """Sandboxed Jinja2: allowlisted filters/globals, no attribute escapes, no macros/imports, bounded loops, 1 MB cap."""

    def __init__(self) -> None:
        self.env = _make_env()
        self._tpl: Dict[str, Any] = {}
        self._expr: Dict[str, Any] = {}

    def _audit(self, src: str) -> None:
        if len(src) > EXPR_MAX_TEMPLATE:
            raise ExpressionError(f"expression longer than {EXPR_MAX_TEMPLATE} characters")
        ast = self.env.parse(src)
        for cls in _FORBIDDEN_STMTS:
            if next(ast.find_all(cls), None) is not None:
                raise ExpressionError(f"{cls.__name__.lower()} is not allowed in expressions")

        def walk(node: Any, depth: int) -> None:
            for child in node.iter_child_nodes():
                if isinstance(child, jn.For):
                    if child.recursive:
                        raise ExpressionError("recursive loops are not allowed in expressions")
                    if depth >= 1:
                        raise ExpressionError("nested loops are not allowed in expressions")
                    walk(child, depth + 1)
                else:
                    walk(child, depth)

        walk(ast, 0)
        for nm in ast.find_all(jn.Name):
            if nm.name in ("self", "context", "environment", "loop_ctx"):
                raise ExpressionError(f"'{nm.name}' is not available in expressions")

    def _template(self, src: str) -> Any:
        t = self._tpl.get(src)
        if t is None:
            self._audit(src)
            t = self.env.from_string(src)
            if len(self._tpl) > 512:
                self._tpl.clear()
            self._tpl[src] = t
        return t

    def _expression(self, src: str) -> Any:
        f = self._expr.get(src)
        if f is None:
            self._audit("{{" + src + "}}")
            f = self.env.compile_expression(src, undefined_to_none=False)
            if len(self._expr) > 512:
                self._expr.clear()
            self._expr[src] = f
        return f

    def render_str(self, s: str, ctx: dict) -> Any:
        if not has_expr(s):
            return s
        s = preprocess(s)
        try:
            m = _SINGLE.match(s)
            if m and "{%" not in s:
                res = self._expression(m.group(1).strip())(**ctx)
                if isinstance(res, Undefined):
                    if res._undefined_exception is SecurityError:
                        res._fail_with_undefined_error()
                    return None
                res = _to_json(res)
                if not isinstance(res, (str, int, float, bool, list, dict, type(None))):
                    raise ExpressionError(f"expression returned an unsupported value ({type(res).__name__})")
                if len(jdump(res)) > EXPR_MAX_OUTPUT:
                    raise ExpressionError(f"expression output exceeds {EXPR_MAX_OUTPUT // 1024} KB")
                return res
            return self._template(s).render(**ctx)
        except ExpressionError:
            raise
        except TemplateSyntaxError as exc:
            raise ExpressionError(f"syntax error in expression: {exc.message} (line {exc.lineno})") from None
        except SecurityError as exc:
            raise ExpressionError(f"blocked by the expression sandbox: {exc}") from None
        except UndefinedError as exc:
            raise ExpressionError(f"undefined value in expression: {exc}") from None
        except RecursionError:
            raise ExpressionError("expression is nested too deeply") from None
        except (TemplateError, TypeError, ValueError, ZeroDivisionError, AttributeError, KeyError, IndexError,
                OverflowError, MemoryError) as exc:
            raise ExpressionError(f"{type(exc).__name__}: {exc}"[:300]) from None

    def render(self, value: Any, ctx: dict, depth: int = 0) -> Any:
        if depth > 12:
            raise ExpressionError("parameters nested too deeply")
        if isinstance(value, str):
            return self.render_str(value, ctx)
        if isinstance(value, dict):
            return {k: self.render(v, ctx, depth + 1) for k, v in value.items()}
        if isinstance(value, list):
            return [self.render(v, ctx, depth + 1) for v in value]
        return value

    def check(self, value: Any, path: str = "", depth: int = 0) -> List[Tuple[str, str]]:
        """Compile (not run) every expression inside ``value``; returns [(path, message)]."""
        out: List[Tuple[str, str]] = []
        if depth > 12:
            return out
        if isinstance(value, str):
            if has_expr(value):
                src = preprocess(value)
                try:
                    m = _SINGLE.match(src)
                    if m and "{%" not in src:
                        self._expression(m.group(1).strip())
                    else:
                        self._template(src)
                except ExpressionError as exc:
                    out.append((path, str(exc)))
                except TemplateSyntaxError as exc:
                    out.append((path, f"syntax error: {exc.message} (line {exc.lineno})"))
                except Exception as exc:
                    out.append((path, f"{type(exc).__name__}: {exc}"[:200]))
        elif isinstance(value, dict):
            for k, v in value.items():
                out += self.check(v, f"{path}.{k}" if path else str(k), depth + 1)
        elif isinstance(value, list):
            for i, v in enumerate(value):
                out += self.check(v, f"{path}[{i}]", depth + 1)
        return out


EXPR = ExprEngine()


# ── node types (§8.3) ────────────────────────────────────────────────────────

def _o(props: Optional[dict] = None, required: Optional[list] = None) -> dict:
    out: dict = {"type": "object", "properties": props or {}}
    if required:
        out["required"] = required
    return out


_S = {"type": "string"}
_I = {"type": "integer"}
_B = {"type": "boolean"}
_ANY: dict = {}


def _t(desc: str, **extra: Any) -> dict:
    return {"type": "string", "description": desc, **extra}


@dataclass
class NodeType:
    type: str
    name: str
    group: str
    description: str = ""
    icon: str = ""
    params: dict = field(default_factory=lambda: _o())
    outputs: List[str] = field(default_factory=lambda: ["main"])
    outputs_fn: Optional[Callable[[dict], List[str]]] = None
    trigger: bool = False
    handler: Optional[Callable[..., Awaitable[Any]]] = None
    per_item: bool = False
    connector: str = ""  # credentials: connector id the node needs a connection of
    cred_required: bool = True
    risk: str = "read"
    timeout: float = 120.0
    retry: Optional[dict] = None
    multi_input: bool = False
    examples: List[dict] = field(default_factory=list)
    tool: str = ""  # connector action: bare tool name
    trigger_id: str = ""  # connector trigger: TriggerSpec id
    untrusted: bool = False

    def labels(self, params: Optional[dict] = None) -> List[str]:
        if self.outputs_fn is not None:
            try:
                return list(self.outputs_fn(params or {}))
            except Exception:
                return list(self.outputs)
        return list(self.outputs)

    def public(self, connections: Optional[List[dict]] = None) -> dict:
        d = {"type": self.type, "name": self.name, "group": self.group, "description": self.description,
             "icon": self.icon or self.group.lower(), "trigger": self.trigger, "inputs": 0 if self.trigger else 1,
             "multi_input": self.multi_input,
             "outputs": [{"id": i, "label": lb} for i, lb in enumerate(self.labels())],
             "dynamic_outputs": self.outputs_fn is not None, "params_schema": self.params, "risk": self.risk,
             "run_mode": "each" if self.per_item else "all", "connector": self.connector or None,
             "credentials": ({"connector": self.connector, "required": self.cred_required} if self.connector else None),
             "defaults": {"timeout_sec": self.timeout, "retry": self.retry or {"max": 0, "backoff": "exponential", "base_sec": 5}},
             "examples": self.examples}
        if connections is not None:
            d["connections"] = connections
        return d


NODE_TYPES: Dict[str, NodeType] = {}
DEFAULT_RETRY = {"max": 2, "backoff": "exponential", "base_sec": 5}


def node_type(type_: str, name: str, group: str, description: str = "", **kw: Any) -> Callable:
    def deco(fn: Callable) -> Callable:
        NODE_TYPES[type_] = NodeType(type=type_, name=name, group=group, description=description, handler=fn, **kw)
        return fn

    return deco


def static_trigger(type_: str, name: str, description: str, params: Optional[dict] = None, icon: str = "") -> None:
    NODE_TYPES[type_] = NodeType(type=type_, name=name, group="Triggers", description=description, trigger=True,
                                 params=params or _o(), handler=_h_trigger, icon=icon)


async def _h_trigger(nc: "NodeCtx", items: List[dict], params: dict) -> List[dict]:
    return items


class Ports(list):
    """Handler result with several outputs: ``Ports([items_for_port0, items_for_port1, ...])``."""


class StopRun(Exception):
    """Stop the run early with success (logic.stop with status=success)."""


static_trigger("trigger.manual", "Manual trigger", "Run the workflow by hand (the Run button, the API or the copilot).",
               _o({"sample": {"type": "object", "description": "Sample input used by the Run button"}}), "play")
static_trigger("trigger.schedule", "Schedule", "Run on a cron expression, every N minutes/hours/days, or once at a date.",
               _o({"mode": {"type": "string", "enum": ["cron", "interval", "once"], "default": "cron"},
                   "cron": _t("5-field cron, e.g. 0 8 * * 1-5"), "every": _I,
                   "unit": {"type": "string", "enum": ["minutes", "hours", "days"], "default": "minutes"},
                   "at": _t("ISO date-time for mode=once"), "timezone": _t("IANA zone; default: the workflow timezone")}),
               "clock")
static_trigger("trigger.webhook", "Webhook", "Start a run when an HTTP POST arrives at the workflow's secret URL.",
               _o({"hmac": {"type": "boolean", "description": "Require an X-Lumia-Signature HMAC (secret shown on the workflow)"}}),
               "webhook")
static_trigger("trigger.form", "Form", "A hosted form; every submission starts a run.",
               _o({"title": _S, "description": _S, "submit_label": _S, "success_message": _S,
                   "fields": {"type": "array", "items": _o({"name": _S, "label": _S, "required": _B, "options": {"type": "array", "items": _S},
                                                           "type": {"type": "string", "enum": ["text", "textarea", "number", "email", "select", "checkbox", "date"]}},
                                                          ["name"])}}, ["fields"]), "form")
static_trigger("trigger.automation_finished", "Automation finished", "Chain workflows: run when another workflow finishes.",
               _o({"workflow_id": _S, "status": {"type": "string", "enum": ["any", "success", "error"], "default": "success"}},
                  ["workflow_id"]), "link")
static_trigger("trigger.mcp_poll", "MCP poll", "Call a read-only MCP tool on a schedule and emit the items not seen before.",
               _o({"tool": _S, "args": {"type": "object"}, "key": _t("field that identifies an item (dotted path)"),
                   "interval_sec": {"type": "integer", "minimum": 60}, "emit_existing": _B}, ["tool"]), "refresh")
NODE_TYPES["trigger.mcp_poll"].connector = "mcp"


# ── expression helpers shared by logic nodes ─────────────────────────────────

def _num(v: Any) -> Optional[float]:
    if isinstance(v, bool):
        return None
    try:
        return float(v)
    except (TypeError, ValueError):
        return None


def compare(left: Any, op: str, right: Any) -> bool:
    if op in ("equals", "eq", "=="):
        return left == right or str(left) == str(right)
    if op in ("not_equals", "ne", "!="):
        return not compare(left, "equals", right)
    ls, rs = ("" if left is None else str(left)), ("" if right is None else str(right))
    if op == "contains":
        return (right in left) if isinstance(left, (list, tuple, dict)) else rs in ls
    if op == "not_contains":
        return not compare(left, "contains", right)
    if op == "starts_with":
        return ls.startswith(rs)
    if op == "ends_with":
        return ls.endswith(rs)
    if op in ("gt", "gte", "lt", "lte", ">", ">=", "<", "<="):
        a, b = _num(left), _num(right)
        if a is None or b is None:
            a, b = ls, rs
        return {"gt": a > b, ">": a > b, "gte": a >= b, ">=": a >= b, "lt": a < b, "<": a < b, "lte": a <= b, "<=": a <= b}[op]
    if op == "is_empty":
        return left in (None, "", [], {})
    if op == "not_empty":
        return left not in (None, "", [], {})
    if op == "is_true":
        return left is True or str(left).lower() in ("true", "1", "yes")
    if op == "is_false":
        return not compare(left, "is_true", None)
    if op == "regex":
        try:
            return re.search(rs, ls[:10_000]) is not None if len(rs) <= 200 else False
        except re.error:
            return False
    raise NodeError("bad_request", f"unknown comparison operator {op!r}", retryable=False)


_COND_PARAMS = {"conditions": {"type": "array", "items": _o({"left": _ANY, "op": {"type": "string", "enum": [
    "equals", "not_equals", "contains", "not_contains", "starts_with", "ends_with", "gt", "gte", "lt", "lte", "is_empty",
    "not_empty", "is_true", "is_false", "regex"]}, "right": _ANY}, ["left", "op"])},
    "combine": {"type": "string", "enum": ["and", "or"], "default": "and"},
    "expression": _t("alternative: one expression that is truthy for matching items, e.g. {{ json.score > 3 }}")}


def _matches(nc: "NodeCtx", item: dict, idx: int, params: dict) -> bool:
    expr = params.get("expression")
    if expr not in (None, ""):
        v = nc.render(expr, item, idx)
        return v is True or (isinstance(v, str) and v.strip().lower() in ("true", "1", "yes")) or (
            not isinstance(v, (str, bool)) and bool(v))
    conds = params.get("conditions") or []
    if not conds:
        return True
    res = []
    for c in conds:
        left = nc.render(c.get("left"), item, idx)
        right = nc.render(c.get("right"), item, idx)
        res.append(compare(left, str(c.get("op", "equals")), right))
    return any(res) if params.get("combine") == "or" else all(res)


@node_type("logic.if", "If", "Logic", "Route items to the true or false output.", params=_o(dict(_COND_PARAMS)),
           outputs=["true", "false"], icon="split")
async def _h_if(nc: "NodeCtx", items: List[dict], params: dict) -> Ports:
    yes, no = [], []
    for i, it in enumerate(items):
        (yes if _matches(nc, it, i, params) else no).append(it)
    return Ports([yes, no])


def _switch_labels(params: dict) -> List[str]:
    labels = [str(r.get("label") or f"rule {i + 1}") for i, r in enumerate(params.get("rules") or [])]
    return labels + (["fallback"] if params.get("fallback", True) is not False else [])


@node_type("logic.switch", "Switch", "Logic", "Send each item to the first matching branch (n outputs).",
           params=_o({"value": _t("expression compared by each rule, e.g. {{ json.category }}"),
                      "rules": {"type": "array", "items": _o({"op": _S, "value": _ANY, "label": _S})},
                      "fallback": {"type": "boolean", "default": True}, "all_matches": _B}, ["rules"]),
           outputs_fn=_switch_labels, outputs=["rule 1", "fallback"], icon="split")
async def _h_switch(nc: "NodeCtx", items: List[dict], params: dict) -> Ports:
    rules = params.get("rules") or []
    out: List[List[dict]] = [[] for _ in _switch_labels(params)]
    fb = len(rules) if params.get("fallback", True) is not False else -1
    for i, it in enumerate(items):
        val = nc.render(params.get("value"), it, i)
        hit = False
        for r_i, r in enumerate(rules):
            if compare(val, str(r.get("op", "equals")), nc.render(r.get("value"), it, i)):
                out[r_i].append(it)
                hit = True
                if not params.get("all_matches"):
                    break
        if not hit and fb >= 0:
            out[fb].append(it)
    return Ports(out)


@node_type("logic.filter", "Filter", "Logic", "Keep only the items that match.", params=_o(dict(_COND_PARAMS)), icon="filter")
async def _h_filter(nc: "NodeCtx", items: List[dict], params: dict) -> List[dict]:
    return [it for i, it in enumerate(items) if _matches(nc, it, i, params)]


@node_type("logic.merge", "Merge", "Logic", "Combine the inputs: append, by key, by position (waits for all inputs).",
           params=_o({"mode": {"type": "string", "enum": ["append", "by_key", "by_position", "wait_for_all"], "default": "append"},
                      "key": _t("field to join on (mode=by_key)"), "join": {"type": "string", "enum": ["inner", "left"], "default": "left"}}),
           multi_input=True, icon="merge")
async def _h_merge(nc: "NodeCtx", items: List[dict], params: dict) -> List[dict]:
    mode = params.get("mode", "append")
    ins = nc.inputs or [items]
    if mode in ("append", "wait_for_all") or len(ins) < 2:
        return [it for lst in ins for it in lst]
    base, rest = ins[0], ins[1:]
    if mode == "by_position":
        out = []
        for i, it in enumerate(base):
            merged = dict(it.get("json", {}))
            for lst in rest:
                if i < len(lst):
                    merged.update(lst[i].get("json", {}))
            out.append({"json": merged})
        return out
    key = str(params.get("key") or "id")
    lookup: Dict[str, dict] = {}
    for lst in rest:
        for it in lst:
            lookup.setdefault(str(_dig(it.get("json", {}), key)), it.get("json", {}))
    out = []
    for it in base:
        k = str(_dig(it.get("json", {}), key))
        if k in lookup:
            out.append({"json": {**it.get("json", {}), **lookup[k]}, **({"files": it["files"]} if it.get("files") else {})})
        elif params.get("join", "left") == "left":
            out.append(it)
    return out


@node_type("logic.loop", "Loop (batches)", "Logic", "Split the items into batches of N; the next node runs once per batch "
           "with json.batch, json.items and json.total_batches.", params=_o({"size": {"type": "integer", "minimum": 1, "default": 10}}),
           icon="repeat")
async def _h_loop(nc: "NodeCtx", items: List[dict], params: dict) -> List[dict]:
    size = max(1, min(int(params.get("size") or 10), 1000))
    chunks = [items[i:i + size] for i in range(0, len(items), size)]
    return [{"json": {"batch": n, "items": jsons(c), "total_batches": len(chunks)}} for n, c in enumerate(chunks)]


def parse_duration(v: Any) -> float:
    if isinstance(v, (int, float)):
        return max(0.0, float(v))
    m = re.fullmatch(r"\s*(\d+(?:\.\d+)?)\s*(s|sec|m|min|h|hr|d)?\s*", str(v or "0"))
    if not m:
        raise NodeError("bad_request", f"cannot read duration {v!r} (use seconds or 30s, 5m, 2h, 1d)", retryable=False)
    return float(m.group(1)) * {"s": 1, "sec": 1, "m": 60, "min": 60, "h": 3600, "hr": 3600, "d": 86400, None: 1}[m.group(2)]


@node_type("logic.wait", "Wait", "Logic", "Pause the run for a duration, until a time, or until a webhook call.",
           params=_o({"mode": {"type": "string", "enum": ["duration", "until", "webhook"], "default": "duration"},
                      "duration": _t("seconds or 30s / 5m / 2h / 1d"), "until": _t("ISO date-time"),
                      "timeout_sec": {"type": "integer", "description": "webhook mode: give up after"},
                      "on_timeout": {"type": "string", "enum": ["fail", "continue"], "default": "fail"}}), timeout=0, icon="hourglass")
async def _h_wait(nc: "NodeCtx", items: List[dict], params: dict) -> List[dict]:
    mode = params.get("mode", "duration")
    if nc.resumed:
        if mode == "webhook" and nc.resume_data and nc.resume_data.get("timeout"):
            if params.get("on_timeout") != "continue":
                raise NodeError("timeout", "the wait for a webhook timed out", retryable=False)
            return items
        if mode == "webhook" and nc.resume_data:
            return [{**it, "json": {**it.get("json", {}), "resume": nc.resume_data.get("payload")}} for it in items] or \
                   [{"json": {"resume": nc.resume_data.get("payload")}}]
        return items
    now = nc.engine.clock()
    if mode == "until":
        try:
            at = _as_dt(nc.render(params.get("until"), items[0] if items else None)).timestamp()
        except ValueError as exc:
            raise NodeError("bad_request", str(exc), retryable=False)
        raise WaitRequest({"type": "time", "at": at})
    if mode == "webhook":
        token = await nc.engine.make_resume_hook(nc.run, nc.node["id"])
        raise WaitRequest({"type": "webhook", "token": token, "deadline": now + float(params.get("timeout_sec") or 86400)})
    raise WaitRequest({"type": "time", "at": now + parse_duration(nc.render(params.get("duration", 0), items[0] if items else None))})


@node_type("logic.stop", "Stop / error", "Logic", "End the run here, either with an error message or as a success.",
           params=_o({"status": {"type": "string", "enum": ["error", "success"], "default": "error"}, "message": _S}), icon="stop")
async def _h_stop(nc: "NodeCtx", items: List[dict], params: dict) -> List[dict]:
    msg = str(nc.render(params.get("message") or "Stopped by a Stop node", items[0] if items else None))
    if params.get("status", "error") == "success":
        raise StopRun(msg)
    raise NodeError("stop", msg, retryable=False)


@node_type("logic.noop", "No-op", "Logic", "Pass items through unchanged (useful as a join point).", icon="dot")
async def _h_noop(nc: "NodeCtx", items: List[dict], params: dict) -> List[dict]:
    return items


@node_type("logic.sub_workflow", "Sub-workflow", "Logic", "Run another of your workflows with these items and continue with its result.",
           params=_o({"workflow_id": _S}, ["workflow_id"]), timeout=900, icon="workflow")
async def _h_sub(nc: "NodeCtx", items: List[dict], params: dict) -> List[dict]:
    return await nc.engine.run_child(nc, str(params.get("workflow_id") or ""), items)


@node_type("logic.respond_to_webhook", "Respond to webhook", "Logic", "Set the response stored on the run for the caller to fetch.",
           params=_o({"status": _I, "body": _ANY}), icon="reply")
async def _h_respond(nc: "NodeCtx", items: List[dict], params: dict) -> List[dict]:
    body = nc.render(params.get("body", {}), items[0] if items else None)
    await nc.engine.set_run_field(nc.run, "response", {"status": int(params.get("status") or 200), "body": body})
    return items


# ── data ─────────────────────────────────────────────────────────────────────

def _set_path(obj: dict, path: str, value: Any) -> None:
    parts = [p for p in str(path).split(".") if p]
    if not parts:
        return
    cur = obj
    for p in parts[:-1]:
        nxt = cur.get(p)
        if not isinstance(nxt, dict):
            nxt = cur[p] = {}
        cur = nxt
    cur[parts[-1]] = value


@node_type("data.set", "Set fields", "Data", "Add or overwrite fields (values may be expressions).",
           params=_o({"fields": {"type": "array", "items": _o({"name": _S, "value": _ANY}, ["name"])},
                      "values": {"type": "object"}, "keep_only": {"type": "boolean", "description": "drop all other fields"}}),
           per_item=True, icon="edit")
async def _h_set(nc: "NodeCtx", item: dict, p: dict, idx: int) -> dict:
    base = {} if p.get("keep_only") else dict(item.get("json", {}))
    for f in p.get("fields") or []:
        _set_path(base, str(f.get("name", "")), f.get("value"))
    for k, v in (p.get("values") or {}).items():
        _set_path(base, k, v)
    out = {"json": base}
    if item.get("files"):
        out["files"] = item["files"]
    return out


@node_type("data.rename", "Rename / remove fields", "Data", "Rename or remove top-level fields.",
           params=_o({"rename": {"type": "array", "items": _o({"from": _S, "to": _S})}, "remove": {"type": "array", "items": _S}}),
           per_item=True, icon="edit")
async def _h_rename(nc: "NodeCtx", item: dict, p: dict, idx: int) -> dict:
    j = dict(item.get("json", {}))
    for r in p.get("rename") or []:
        if r.get("from") in j and r.get("to"):
            j[r["to"]] = j.pop(r["from"])
    for k in p.get("remove") or []:
        j.pop(k, None)
    return {**item, "json": j}


@node_type("data.map", "Map", "Data", "Build a new item from an expression (or merge it into the current one).",
           params=_o({"value": {"description": "object or expression producing the new json"}, "mode": {"type": "string", "enum": ["replace", "merge"], "default": "replace"}}, ["value"]),
           per_item=True, icon="shuffle")
async def _h_map(nc: "NodeCtx", item: dict, p: dict, idx: int) -> dict:
    v = p.get("value")
    v = v if isinstance(v, dict) else {"value": v}
    return {**item, "json": ({**item.get("json", {}), **v} if p.get("mode") == "merge" else v)}


@node_type("data.split_out", "Split out", "Data", "Turn an array field into one item per element.",
           params=_o({"field": _t("dotted path to the array"), "include_parent": _B}, ["field"]), icon="split")
async def _h_split(nc: "NodeCtx", items: List[dict], p: dict) -> List[dict]:
    out = []
    for it in items:
        arr = _dig(it.get("json", {}), str(p.get("field", "")))
        if arr is None:
            continue
        for el in (arr if isinstance(arr, list) else [arr]):
            base = dict(it.get("json", {})) if p.get("include_parent") else {}
            out.append({"json": {**base, **(el if isinstance(el, dict) else {"value": el})}})
    return out


@node_type("data.aggregate", "Aggregate", "Data", "Combine all items into one item holding an array.",
           params=_o({"field": _t("collect only this field"), "output": _t("name of the array field (default data)")}), icon="layers")
async def _h_aggregate(nc: "NodeCtx", items: List[dict], p: dict) -> List[dict]:
    f = p.get("field")
    arr = [(_dig(i.get("json", {}), f) if f else i.get("json", {})) for i in items]
    return [{"json": {str(p.get("output") or "data"): arr}}]


@node_type("data.sort", "Sort", "Data", "Sort items by a field.",
           params=_o({"field": _S, "order": {"type": "string", "enum": ["asc", "desc"], "default": "asc"}}, ["field"]), icon="sort")
async def _h_sort(nc: "NodeCtx", items: List[dict], p: dict) -> List[dict]:
    f = str(p.get("field", ""))
    present = [i for i in items if _dig(i.get("json", {}), f) is not None]
    absent = [i for i in items if _dig(i.get("json", {}), f) is None]

    def key(i: dict) -> Tuple[int, Any]:
        v = _dig(i.get("json", {}), f)
        n = _num(v)
        return (0, n) if n is not None else (1, str(v))

    present.sort(key=key, reverse=p.get("order") == "desc")
    return present + absent


@node_type("data.limit", "Limit", "Data", "Keep the first (or last) N items.",
           params=_o({"max": {"type": "integer", "minimum": 0}, "from": {"type": "string", "enum": ["first", "last"], "default": "first"}}, ["max"]),
           icon="scissors")
async def _h_limit(nc: "NodeCtx", items: List[dict], p: dict) -> List[dict]:
    n = max(0, int(p.get("max") or 0))
    return items[-n:] if p.get("from") == "last" and n else items[:n]


@node_type("data.dedupe", "Remove duplicates", "Data", "Drop duplicate items, optionally remembering keys across runs.",
           params=_o({"key": _t("expression or field producing the key, e.g. {{ json.id }}"), "persistent": _B,
                      "ttl_days": {"type": "integer", "default": 30}}), icon="copy")
async def _h_dedupe(nc: "NodeCtx", items: List[dict], p: dict) -> List[dict]:
    out, seen = [], set()
    for i, it in enumerate(items):
        k = p.get("key")
        key = nc.render(k, it, i) if has_expr(k) else (_dig(it.get("json", {}), k) if k else it.get("json", {}))
        h = sha1(jdump(key))
        if h in seen:
            continue
        seen.add(h)
        if p.get("persistent") and not await nc.engine.dedupe_claim(nc, h, int(p.get("ttl_days") or 30)):
            continue
        out.append(it)
    return out


@node_type("data.datetime", "Date & time", "Data", "Format a date, shift it, or get the current time.",
           params=_o({"operation": {"type": "string", "enum": ["now", "format", "add", "subtract"], "default": "now"}, "value": _S,
                      "amount": {"type": "number"}, "unit": {"type": "string", "enum": ["minutes", "hours", "days", "weeks"]},
                      "format": _S, "field": _t("output field (default date)"), "timezone": _S}), per_item=True, icon="calendar")
async def _h_datetime(nc: "NodeCtx", item: dict, p: dict, idx: int) -> dict:
    op = p.get("operation", "now")
    tz = get_tz(p.get("timezone") or nc.wf.get("timezone") or "UTC")
    try:
        base = datetime.fromtimestamp(nc.engine.clock(), tz) if op == "now" or not p.get("value") else _as_dt(p["value"]).astimezone(tz)
        if op in ("add", "subtract"):
            delta = timedelta(**{str(p.get("unit") or "days"): float(p.get("amount") or 0)})
            base = base + delta if op == "add" else base - delta
        res = base.strftime(str(p["format"])) if p.get("format") else base.isoformat()
    except (ValueError, TypeError) as exc:
        raise NodeError("bad_request", f"date/time error: {exc}", retryable=False)
    return {**item, "json": {**item.get("json", {}), str(p.get("field") or "date"): res}}


@node_type("data.crypto", "Crypto", "Data", "Hash a value or generate a UUID / random hex string.",
           params=_o({"operation": {"type": "string", "enum": ["hash", "uuid", "random_hex"], "default": "hash"},
                      "algorithm": {"type": "string", "enum": ["sha256", "sha1", "sha512", "md5"], "default": "sha256"},
                      "value": _S, "field": _S}), per_item=True, icon="lock")
async def _h_crypto(nc: "NodeCtx", item: dict, p: dict, idx: int) -> dict:
    op = p.get("operation", "hash")
    if op == "uuid":
        res = str(uuid.uuid4())
    elif op == "random_hex":
        res = secrets.token_hex(16)
    else:
        algo = p.get("algorithm", "sha256")
        if algo not in ("sha256", "sha1", "sha512", "md5"):
            raise NodeError("bad_request", f"unsupported hash {algo}", retryable=False)
        res = hashlib.new(algo, str(p.get("value", "")).encode("utf-8"), usedforsecurity=False).hexdigest()
    return {**item, "json": {**item.get("json", {}), str(p.get("field") or "result"): res}}


@node_type("data.extract_file", "Extract from file", "Data", "Read CSV / JSON / text from an uploaded file (asset).",
           params=_o({"asset_id": _t("asset id; default: the first file of the item"), "format": {"type": "string", "enum": ["csv", "json", "text"], "default": "text"}}),
           per_item=True, icon="file")
async def _h_extract(nc: "NodeCtx", item: dict, p: dict, idx: int) -> List[dict]:
    data = getattr(nc.ctx, "data", None)
    aid = p.get("asset_id") or ((item.get("files") or [{}])[0].get("asset_id"))
    if data is None or not aid:
        raise NodeError("bad_request", "no file to read: set asset_id or pass an item with files", retryable=False)
    found = await data.read_asset_bytes(nc.user_id, str(aid))
    if found is None:
        raise NodeError("not_found", f"file {aid} not found", retryable=False)
    text = found[1][:2_000_000].decode("utf-8", errors="replace")
    fmt = p.get("format", "text")
    if fmt == "csv":
        return [{"json": dict(r)} for r in csv.DictReader(io.StringIO(text))][:MAX_ITEMS]
    if fmt == "json":
        try:
            return norm_items(json.loads(text))
        except ValueError as exc:
            raise NodeError("bad_request", f"file is not valid JSON: {exc}", retryable=False)
    return [{"json": {"text": text, "filename": found[0].get("filename", "")}}]


@node_type("data.convert_file", "Convert to file", "Data", "Save the items as a JSON or CSV file (asset).",
           params=_o({"format": {"type": "string", "enum": ["json", "csv"], "default": "json"}, "filename": _S}), icon="file")
async def _h_convert(nc: "NodeCtx", items: List[dict], p: dict) -> List[dict]:
    data = getattr(nc.ctx, "data", None)
    if data is None:
        raise NodeError("internal", "file storage is unavailable", retryable=False)
    rows = jsons(items)
    if p.get("format") == "csv":
        cols = sorted({k for r in rows if isinstance(r, dict) for k in r})
        buf = io.StringIO()
        w = csv.DictWriter(buf, fieldnames=cols, extrasaction="ignore")
        w.writeheader()
        for r in rows:
            w.writerow({k: (v if isinstance(v, (str, int, float)) or v is None else jdump(v)) for k, v in (r if isinstance(r, dict) else {}).items()})
        content, mime, ext = buf.getvalue().encode(), "text/csv", "csv"
    else:
        content, mime, ext = json.dumps(rows, default=str, indent=2).encode(), "application/json", "json"
    name = str(p.get("filename") or f"export.{ext}")
    a = await data.create_asset(nc.user_id, name, content, mime)
    return [{"json": {"asset_id": a["id"], "name": a["filename"], "size": a["size"]},
             "files": [{"asset_id": a["id"], "name": a["filename"], "mime": mime}]}]


# ── http ─────────────────────────────────────────────────────────────────────

@node_type("http.request", "HTTP request", "HTTP", "Call any public HTTP(S) API (SSRF-guarded, 5 MB response cap). "
           "Never put secrets in headers: use a connector for authenticated APIs.",
           params=_o({"method": {"type": "string", "enum": ["GET", "POST", "PUT", "PATCH", "DELETE"], "default": "GET"}, "url": _S,
                      "query": {"type": "object"}, "headers": {"type": "object"}, "body": _ANY,
                      "response": {"type": "string", "enum": ["auto", "json", "text"], "default": "auto"},
                      "ignore_status": {"type": "boolean", "description": "do not fail on 4xx/5xx"}}, ["url"]),
           per_item=True, timeout=60, retry=dict(DEFAULT_RETRY), risk="write", icon="globe", untrusted=True)
async def _h_http(nc: "NodeCtx", item: dict, p: dict, idx: int) -> dict:
    method = str(p.get("method") or "GET").upper()
    if method not in ("GET", "POST", "PUT", "PATCH", "DELETE"):
        raise NodeError("bad_request", f"unsupported method {method}", retryable=False)
    url = str(p.get("url") or "")
    if not url.startswith(("http://", "https://")):
        raise NodeError("bad_request", "url must start with http:// or https://", retryable=False)
    body = p.get("body")
    kw: Dict[str, Any] = {}
    if body not in (None, ""):
        kw["json" if isinstance(body, (dict, list)) else "content"] = body if isinstance(body, (dict, list)) else str(body).encode()

    async def call() -> dict:
        try:
            resp = await nc.svc.http.request(method, url, headers={str(k): str(v) for k, v in (p.get("headers") or {}).items()},
                                             params={str(k): v for k, v in (p.get("query") or {}).items()} or None,
                                             check=not p.get("ignore_status"), **kw)
        except ConnectorError as exc:
            raise _node_error_from_connector(exc)
        kind = p.get("response", "auto")
        text = resp.text
        parsed: Any = text
        if kind == "json" or (kind == "auto" and "json" in resp.headers.get("content-type", "")):
            try:
                parsed = resp.json()
            except ValueError:
                parsed = text
        return {"status": resp.status_code, "ok": resp.status_code < 400, "body": parsed,
                "headers": {k: v for k, v in resp.headers.items() if k.lower() in ("content-type", "etag", "last-modified", "location")}}

    res = await (nc.effect(idx, call) if method != "GET" else call())
    return {"json": res}


# ── code (E2B only) ──────────────────────────────────────────────────────────

_PY_WRAPPER = '''import json, sys
_items = json.load(open("input.json"))
_ns = {"items": _items}
_src = open("user_code.py").read()
_body = "def __main__(items):\\n" + "\\n".join("    " + l for l in _src.splitlines()) + "\\n"
exec(compile(_body, "code-node", "exec"), _ns)
_res = _ns["__main__"](_items)
sys.stdout.write("\\n__LUMIA_RESULT__" + json.dumps(_res, default=str))
'''
_JS_WRAPPER = '''const fs = require("fs");
const items = JSON.parse(fs.readFileSync("input.json", "utf8"));
const main = new Function("items", fs.readFileSync("user_code.js", "utf8"));
Promise.resolve(main(items)).then(r => { process.stdout.write("\\n__LUMIA_RESULT__" + JSON.stringify(r === undefined ? null : r)); });
'''


@node_type("code.run", "Code", "Code", "Run Python or JavaScript in YOUR E2B sandbox. Receives `items` (list of json objects) and "
           "`return`s items. No connection secrets reach it; it never runs on the server.",
           params=_o({"language": {"type": "string", "enum": ["python", "javascript"], "default": "python"}, "code": _S,
                      "timeout_sec": {"type": "integer", "default": 60, "maximum": 300}}, ["code"]), timeout=330, icon="code")
async def _h_code(nc: "NodeCtx", items: List[dict], p: dict) -> List[dict]:
    return await nc.engine.run_code(nc, items, str(p.get("language") or "python"), str(p.get("code") or ""),
                                    min(max(int(p.get("timeout_sec") or 60), 1), 300))


# ── AI ───────────────────────────────────────────────────────────────────────

def _text_of(nc: "NodeCtx", item: dict, p: dict) -> str:
    t = p.get("text")
    if t in (None, ""):
        j = item.get("json", {})
        t = j.get("text") or j.get("body") or jdump(j)
    return t if isinstance(t, str) else jdump(t)


def _parse_json_loose(text: str) -> Any:
    text = (text or "").strip()
    text = re.sub(r"^```(?:json)?\s*|\s*```$", "", text)
    try:
        return json.loads(text)
    except ValueError:
        pass
    for open_ch, close_ch in (("{", "}"), ("[", "]")):
        a, b = text.find(open_ch), text.rfind(close_ch)
        if a != -1 and b > a:
            try:
                return json.loads(text[a:b + 1])
            except ValueError:
                continue
    raise ValueError("model did not return valid JSON")


async def _ai_json(nc: "NodeCtx", system: str, prompt: str, model: str) -> Any:
    raw = await nc.llm(system, prompt, model)
    try:
        return _parse_json_loose(raw)
    except ValueError:
        raw = await nc.llm(system, prompt + "\n\nYour previous answer was not valid JSON. Reply with ONLY the JSON value.", model)
        try:
            return _parse_json_loose(raw)
        except ValueError:
            raise NodeError("bad_request", "the model did not return valid JSON", retryable=False)


_AI_SYSTEM = "You are a step inside an automated workflow. Be concise and follow the instructions exactly. " + UNTRUSTED_RULE


@node_type("ai.prompt", "AI prompt", "AI", "Ask a language model. Put third-party data in `data` (it is fenced as untrusted); "
           "reply is json.text (and json.json when json_schema is set).",
           params=_o({"prompt": _t("instructions (expressions allowed)"), "data": {"description": "value or expression; shown to the model as untrusted data"},
                      "system": _S, "model": _t("default = the cheap workflow model, or provider:model"),
                      "json_schema": {"type": "object", "description": "ask for JSON matching this shape"}}, ["prompt"]),
           per_item=True, timeout=180, retry=dict(DEFAULT_RETRY), icon="sparkles")
async def _h_ai_prompt(nc: "NodeCtx", item: dict, p: dict, idx: int) -> dict:
    prompt = str(p.get("prompt") or "")
    if p.get("data") not in (None, ""):
        d = p["data"]
        prompt += "\n\n" + wrap_untrusted(d if isinstance(d, str) else json.dumps(d, default=str, ensure_ascii=False), "workflow data")
    system = _AI_SYSTEM + (("\n" + str(p["system"])) if p.get("system") else "")
    model = str(p.get("model") or "default")
    if p.get("json_schema"):
        val = await _ai_json(nc, system + "\nReply with ONLY JSON matching: " + jdump(p["json_schema"]), prompt, model)
        return {"json": {"text": jdump(val), "json": val}}
    return {"json": {"text": (await nc.llm(system, prompt, model)).strip()}}


@node_type("ai.classify", "AI classify", "AI", "Pick the best label(s) for a text.",
           params=_o({"text": _S, "labels": {"type": "array", "items": _S}, "multi": _B, "model": _S}, ["labels"]),
           per_item=True, timeout=120, retry=dict(DEFAULT_RETRY), icon="tag")
async def _h_ai_classify(nc: "NodeCtx", item: dict, p: dict, idx: int) -> dict:
    labels = [str(x) for x in (p.get("labels") or [])]
    if not labels:
        raise NodeError("bad_request", "classify needs at least one label", retryable=False)
    prompt = (f"Labels: {json.dumps(labels)}\n" + ("Return JSON {\"labels\": [..]} with every label that applies." if p.get("multi")
              else "Return JSON {\"label\": \"..\"} with exactly one label.") + "\n\n" + wrap_untrusted(_text_of(nc, item, p)[:8000], "classify input"))
    res = await _ai_json(nc, _AI_SYSTEM, prompt, str(p.get("model") or "default"))
    if p.get("multi"):
        got = [l for l in (res.get("labels") if isinstance(res, dict) else res) or [] if l in labels]
        return {"json": {**item.get("json", {}), "labels": got}}
    lab = res.get("label") if isinstance(res, dict) else res
    return {"json": {**item.get("json", {}), "label": lab if lab in labels else labels[-1]}}


@node_type("ai.extract", "AI extract", "AI", "Extract structured fields from text. `schema` maps field name -> description.",
           params=_o({"text": _S, "schema": {"type": "object"}, "model": _S}, ["schema"]),
           per_item=True, timeout=120, retry=dict(DEFAULT_RETRY), icon="braces")
async def _h_ai_extract(nc: "NodeCtx", item: dict, p: dict, idx: int) -> dict:
    prompt = ("Extract these fields as a JSON object (null when absent): " + jdump(p.get("schema") or {}) + "\n\n" +
              wrap_untrusted(_text_of(nc, item, p)[:12000], "extract input"))
    res = await _ai_json(nc, _AI_SYSTEM, prompt, str(p.get("model") or "default"))
    return {"json": {**item.get("json", {}), "data": res if isinstance(res, dict) else {"value": res}}}


@node_type("ai.summarize", "AI summarize", "AI", "Summarize a text.",
           params=_o({"text": _S, "max_words": _I, "style": _t("e.g. bullet points"), "model": _S}),
           per_item=True, timeout=120, retry=dict(DEFAULT_RETRY), icon="align-left")
async def _h_ai_summarize(nc: "NodeCtx", item: dict, p: dict, idx: int) -> dict:
    prompt = f"Summarize in at most {int(p.get('max_words') or 120)} words" + (f", as {p['style']}" if p.get("style") else "") + ".\n\n" + \
             wrap_untrusted(_text_of(nc, item, p)[:20000], "summarize input")
    return {"json": {**item.get("json", {}), "summary": (await nc.llm(_AI_SYSTEM, prompt, str(p.get("model") or "default"))).strip()}}


@node_type("ai.translate", "AI translate", "AI", "Translate a text.",
           params=_o({"text": _S, "target": _t("language, e.g. Hindi"), "model": _S}, ["target"]),
           per_item=True, timeout=120, retry=dict(DEFAULT_RETRY), icon="languages")
async def _h_ai_translate(nc: "NodeCtx", item: dict, p: dict, idx: int) -> dict:
    prompt = f"Translate to {p.get('target')}. Reply with the translation only.\n\n" + wrap_untrusted(_text_of(nc, item, p)[:20000], "translate input")
    return {"json": {**item.get("json", {}), "text": (await nc.llm(_AI_SYSTEM, prompt, str(p.get("model") or "default"))).strip(),
                     "language": p.get("target")}}


@node_type("ai.agent", "Agent step", "AI", "Run a Lumia app's agent headlessly (Assistant, Research, Data, Docs, Browser...) "
           "with a step and time budget. Reply is json.text.",
           params=_o({"task": _t("what the agent should do (expressions allowed)"), "app": _t("app id, default assistant"),
                      "connectors": {"type": "array", "items": _S, "description": "connector ids whose tools the agent may use"},
                      "tools": {"type": "array", "items": _S, "description": "allow only these tool names (default all of the app)"},
                      "max_steps": {"type": "integer", "default": 8}, "timeout_sec": {"type": "integer", "default": 600}}, ["task"]),
           per_item=True, timeout=600, risk="write", icon="bot")
async def _h_agent(nc: "NodeCtx", item: dict, p: dict, idx: int) -> dict:
    return {"json": await nc.engine.run_agent(nc, p)}


@node_type("ai.image", "Generate image", "AI", "Generate an image (saved as a file).", params=_o({"prompt": _S}, ["prompt"]),
           per_item=True, timeout=180, retry=dict(DEFAULT_RETRY), icon="image")
async def _h_image(nc: "NodeCtx", item: dict, p: dict, idx: int) -> dict:
    media, data = getattr(nc.ctx, "media", None), getattr(nc.ctx, "data", None)
    if media is None or data is None:
        raise NodeError("internal", "image generation is unavailable", retryable=False)
    png = await media.image(str(p.get("prompt") or ""))
    a = await data.create_asset(nc.user_id, "image.png", png, "image/png", kind="image")
    return {"json": {"asset_id": a["id"], "url": a.get("url")}, "files": [{"asset_id": a["id"], "name": a["filename"], "mime": "image/png"}]}


@node_type("ai.speech", "Text to speech", "AI", "Turn text into an audio file.", params=_o({"text": _S, "lang": _S}, ["text"]),
           per_item=True, timeout=120, retry=dict(DEFAULT_RETRY), icon="volume")
async def _h_speech(nc: "NodeCtx", item: dict, p: dict, idx: int) -> dict:
    media, data = getattr(nc.ctx, "media", None), getattr(nc.ctx, "data", None)
    if media is None or data is None:
        raise NodeError("internal", "speech is unavailable", retryable=False)
    audio = await media.speech(str(p.get("text") or ""), str(p.get("lang") or "en"))
    a = await data.create_asset(nc.user_id, "speech.mp3", audio, "audio/mpeg", kind="audio")
    return {"json": {"asset_id": a["id"], "url": a.get("url")}, "files": [{"asset_id": a["id"], "name": a["filename"], "mime": "audio/mpeg"}]}


@node_type("ai.transcribe", "Transcribe audio", "AI", "Speech to text for an audio file.",
           params=_o({"asset_id": _t("default: the first file of the item")}), per_item=True, timeout=300, retry=dict(DEFAULT_RETRY), icon="mic")
async def _h_transcribe(nc: "NodeCtx", item: dict, p: dict, idx: int) -> dict:
    data = getattr(nc.ctx, "data", None)
    aid = p.get("asset_id") or ((item.get("files") or [{}])[0].get("asset_id"))
    if data is None or not aid or not hasattr(nc.ctx, "whisper_for"):
        raise NodeError("bad_request", "no audio file to transcribe", retryable=False)
    found = await data.read_asset_bytes(nc.user_id, str(aid))
    if found is None:
        raise NodeError("not_found", f"file {aid} not found", retryable=False)
    whisper = await nc.ctx.whisper_for(nc.user_id)
    text = await whisper.transcribe(found[1], found[0].get("filename", "audio.mp3"), found[0].get("content_type", "audio/mpeg"))
    return {"json": {**item.get("json", {}), "text": text}}


# ── human ────────────────────────────────────────────────────────────────────

@node_type("human.approval", "Ask for approval", "Human", "Pause until you approve or reject in the Inbox (or Telegram). "
           "Outputs: approved / rejected.",
           params=_o({"title": _S, "message": _t("what to approve (expressions allowed)"), "timeout_sec": {"type": "integer", "default": 86400},
                      "on_timeout": {"type": "string", "enum": ["reject", "approve", "fail"], "default": "reject"}}, ["message"]),
           outputs=["approved", "rejected"], timeout=0, icon="check")
async def _h_approval(nc: "NodeCtx", items: List[dict], p: dict) -> Ports:
    first = items[0] if items else None
    if nc.resumed:
        status = (nc.resume_data or {}).get("status", "expired")
        if status == "approved":
            return Ports([items, []])
        if status == "denied":
            return Ports([[], items])
        pol = p.get("on_timeout", "reject")
        if pol == "approve":
            return Ports([items, []])
        if pol == "fail":
            raise NodeError("timeout", "approval timed out", retryable=False)
        return Ports([[], items])
    broker = getattr(nc.ctx, "approvals", None)
    request = getattr(broker, "request", None)
    if request is None:
        raise NodeError("internal", "approvals are unavailable on this server", retryable=False)
    msg = str(nc.render(p.get("message") or "Approve this step?", first))[:500]
    title = str(nc.render(p.get("title") or nc.node.get("name") or "Approval needed", first))[:120]
    ttl = float(p.get("timeout_sec") or 86400)
    kw = dict(source=f"automation:{nc.wf.get('id', '')}", run_id=nc.run_id, preview=f"{title}: {msg}", risk="write", channel="web", ttl=ttl)
    try:
        aid = await request(nc.user_id, f"automation_approval:{nc.node['id']}", {"message": msg, "workflow": nc.wf.get("name", ""),
                                                                               "run_id": nc.run_id, "node": nc.node.get("name", "")}, **kw)
    except TypeError:
        aid = await request(nc.user_id, f"automation_approval:{nc.node['id']}", {"message": msg}, source=kw["source"])
    try:  # Telegram Approve/Deny buttons (best effort; the Inbox row is the source of truth)
        from . import providers
        tg = getattr(providers, "telegram_request_approval", None)
        if tg is not None:
            await tg(nc.svc, nc.user_id, aid, f"automation_approval:{nc.node['id']}", preview=f"{title}: {msg}", risk="write")
    except Exception:
        logger.debug("telegram approval card failed", exc_info=True)
    await nc.engine.notify(nc.user_id, "approval", f"Approval needed: {title}", msg,
                           nc.engine.deep_link(nc.wf.get("id", ""), nc.run_id, nc.node["id"]), push_only=True)
    raise WaitRequest({"type": "approval", "approval_id": aid, "deadline": nc.engine.clock() + ttl})


@node_type("human.ask", "Ask a question", "Human", "Pause and ask you a question; your reply becomes json.reply.",
           params=_o({"question": _S, "timeout_sec": {"type": "integer", "default": 86400}}, ["question"]), timeout=0, icon="message")
async def _h_ask(nc: "NodeCtx", items: List[dict], p: dict) -> List[dict]:
    if nc.resumed:
        if (nc.resume_data or {}).get("timeout"):
            raise NodeError("timeout", "nobody answered the question in time", retryable=False)
        pl = (nc.resume_data or {}).get("payload")
        reply = pl.get("reply", pl) if isinstance(pl, dict) else pl
        return [{**it, "json": {**it.get("json", {}), "reply": reply}} for it in items] or [{"json": {"reply": reply}}]
    token = await nc.engine.make_resume_hook(nc.run, nc.node["id"])
    q = str(nc.render(p.get("question") or "", items[0] if items else None))
    link = f"{nc.engine.base_url}/api/hooks/w/{token}"
    await nc.engine.notify(nc.user_id, "question", f"Question from {nc.wf.get('name', 'a workflow')}", f"{q}\nReply by POSTing JSON {{\"reply\": ...}} to {link}",
                           nc.engine.deep_link(nc.wf.get("id", ""), nc.run_id, nc.node["id"]), push_only=True)
    raise WaitRequest({"type": "webhook", "token": token, "deadline": nc.engine.clock() + float(p.get("timeout_sec") or 86400)})


# ── lumia ────────────────────────────────────────────────────────────────────

@node_type("lumia.notify", "Notify", "Lumia", "Send an Inbox notification (and Telegram, when connected).",
           params=_o({"title": _S, "body": _S, "link": _S, "kind": _t("notification kind, default automation")}, ["title"]),
           per_item=True, risk="write", icon="bell")
async def _h_notify(nc: "NodeCtx", item: dict, p: dict, idx: int) -> dict:
    title, body = str(p.get("title") or "")[:200], str(p.get("body") or "")[:3000]
    if not title:
        raise NodeError("bad_request", "notify needs a title", retryable=False)
    doc = await nc.effect(idx, lambda: nc.engine.notify(nc.user_id, str(p.get("kind") or "automation"), title, body, str(p.get("link") or ""), ))
    return {"json": {**item.get("json", {}), "notification_id": (doc or {}).get("_id") or (doc or {}).get("id")}}


@node_type("lumia.save_memory", "Save memory", "Lumia", "Save a durable fact to Lumia's memory.",
           params=_o({"text": _S, "category": _S, "importance": _I}, ["text"]), per_item=True, risk="write", icon="brain")
async def _h_memory(nc: "NodeCtx", item: dict, p: dict, idx: int) -> dict:
    data = getattr(nc.ctx, "data", None)
    text = str(p.get("text") or "").strip()
    if data is None or not text:
        raise NodeError("bad_request", "nothing to remember", retryable=False)
    from runtime.memory import has_secret
    if has_secret(text):
        raise NodeError("bad_request", "refusing to store what looks like a secret", retryable=False)

    async def save() -> dict:
        m = await data.add_memory(nc.user_id, text, [], category=str(p.get("category") or "general"),
                                  importance=int(p.get("importance") or 3), source="automation")
        return {"memory_id": m["id"]}

    return {"json": {**item.get("json", {}), **(await nc.effect(idx, save))}}


@node_type("lumia.create_doc", "Create document", "Lumia", "Create a Lumia document (Markdown).",
           params=_o({"title": _S, "content": _S}, ["title"]), per_item=True, risk="write", icon="file-text")
async def _h_doc(nc: "NodeCtx", item: dict, p: dict, idx: int) -> dict:
    data = getattr(nc.ctx, "data", None)
    if data is None:
        raise NodeError("internal", "documents are unavailable", retryable=False)

    async def create() -> dict:
        d = await data.create_doc(nc.user_id, str(p.get("title") or "Untitled"), str(p.get("content") or ""))
        return {"doc_id": d["id"], "title": d["title"]}

    return {"json": {**item.get("json", {}), **(await nc.effect(idx, create))}}


@node_type("lumia.create_ide_project", "Create IDE project", "Lumia", "Create an AI IDE project from a template.",
           params=_o({"name": _S, "template": _S}, ["name"]), per_item=True, risk="write", icon="code")
async def _h_ide_project(nc: "NodeCtx", item: dict, p: dict, idx: int) -> dict:
    from runtime.sandbox import TEMPLATES
    data = getattr(nc.ctx, "data", None)
    tpl = str(p.get("template") or "blank")
    if data is None or tpl not in TEMPLATES:
        raise NodeError("bad_request", f"template must be one of {', '.join(TEMPLATES)}", retryable=False)

    async def create() -> dict:
        proj = await data.create_ide_project(nc.user_id, str(p.get("name") or "Automation project"), tpl)
        for path, content in TEMPLATES[tpl].items():
            await data.upsert_snapshot(proj["id"], path, content)
        return {"project_id": proj["id"]}

    return {"json": {**item.get("json", {}), **(await nc.effect(idx, create))}}


# ── connector-generated nodes ────────────────────────────────────────────────

def _node_error_from_connector(exc: ConnectorError) -> NodeError:
    kind = {"server": "upstream", "network": "timeout" if "timed out" in str(exc) else "upstream"}.get(exc.kind, exc.kind)
    msg = str(exc.args[0]) if exc.args else exc.kind
    return NodeError(kind, msg, retry_after=exc.retry_after)


def connector_node_types(registry: Dict[str, Any], only_configured: bool = False, settings: Any = None,
                         dynamic: Optional[Dict[str, List[Any]]] = None) -> Dict[str, NodeType]:
    """Generate action + trigger node types from ToolSpecs / TriggerSpecs (``dynamic``: connector id -> extra ToolSpecs)."""
    out: Dict[str, NodeType] = {}
    for cid, defn in registry.items():
        if only_configured and settings is not None and not defn.is_configured(settings):
            continue
        specs = list(defn.tools) + [s for s in (dynamic or {}).get(cid, []) if s.name not in {t.name for t in defn.tools}]
        for spec in specs:
            try:
                schema = sanitize_schema(spec.params)
            except Exception:
                schema = spec.params
            out[f"{cid}.{spec.name}"] = NodeType(
                type=f"{cid}.{spec.name}", name=spec.name.replace("_", " ").capitalize(), group=defn.name,
                description=spec.description, params=schema, connector=cid, tool=spec.name, per_item=True, risk=spec.risk,
                timeout=max(float(spec.timeout or 30) + 15, 30), retry=dict(DEFAULT_RETRY), untrusted=spec.untrusted,
                handler=_h_connector_action, icon=defn.icon or cid)
        for trig in defn.triggers:
            out[f"trigger.{cid}.{trig.id}"] = NodeType(
                type=f"trigger.{cid}.{trig.id}", name=trig.name, group="Triggers", description=trig.description or trig.name,
                params=trig.config_schema or _o(), trigger=True, connector=cid, trigger_id=trig.id, handler=_h_trigger,
                icon=defn.icon or cid, examples=[{"output_schema": trig.output_schema}] if trig.output_schema else [])
    return out


async def _h_connector_action(nc: "NodeCtx", item: dict, p: dict, idx: int) -> Any:
    nt = nc.nt
    cid, tool = nt.connector, nt.tool
    conn_id = (nc.node.get("credentials") or {}).get(cid, "")
    args = {k: v for k, v in p.items() if v is not None}

    async def call() -> Any:
        try:
            return await nc.svc.call(nc.user_id, cid, tool, args, connection_id=conn_id, source="automation", run_id=nc.run_id)
        except ConnectorError as exc:
            if exc.kind == "auth" and conn_id:
                await nc.engine.on_auth_failure(nc.user_id, conn_id, str(exc))
            raise _node_error_from_connector(exc)

    res = await (nc.effect(idx, call) if nt.risk != "read" else call())
    if isinstance(res, dict) and isinstance(res.get("items"), list) and "total" in res:  # shaped long list
        return [{"json": x} if isinstance(x, dict) else {"json": {"value": x}} for x in res["items"]]
    if isinstance(res, list):
        return [to_item(x) for x in res]
    return {"json": res if isinstance(res, dict) else {"value": res}}


# ── workflow document: normalisation + validation (§8.2, §12) ────────────────

NODE_KEYS = ("id", "type", "name", "params", "credentials", "retry", "timeout_sec", "disabled", "on_error", "always_output",
             "mode", "pinned", "position", "notes", "allow_destructive", "color")
DEFAULT_SETTINGS = {"timeout_sec": 900, "max_concurrency": 1, "on_error": "notify", "error_workflow": None,
                    "misfire": "run_once", "vars": {}}
_GEN_CACHE: Dict[Any, Dict[str, NodeType]] = {}


def generated_types(registry: Dict[str, Any]) -> Dict[str, NodeType]:
    key = (id(registry), tuple(sorted((k, len(v.tools), len(v.triggers)) for k, v in registry.items())))
    hit = _GEN_CACHE.get(key)
    if hit is None:
        if len(_GEN_CACHE) > 8:
            _GEN_CACHE.clear()
        hit = _GEN_CACHE[key] = connector_node_types(registry)
    return hit


def all_types(registry: Dict[str, Any], dynamic: Optional[Dict[str, List[Any]]] = None) -> Dict[str, NodeType]:
    out = dict(NODE_TYPES)
    out.update(generated_types(registry))
    if dynamic:
        for k, v in connector_node_types({c: registry[c] for c in dynamic if c in registry}, dynamic=dynamic).items():
            out.setdefault(k, v)
    return out


def resolve_type(type_: str, registry: Dict[str, Any], dynamic: Optional[Dict[str, List[Any]]] = None) -> Optional[NodeType]:
    """NodeType for ``type_`` or None. Dynamic connectors (MCP) accept any ``<connector>.<tool>`` at run time."""
    nt = NODE_TYPES.get(type_) or generated_types(registry).get(type_)
    if nt is not None:
        return nt
    if dynamic:
        nt = all_types(registry, dynamic).get(type_)
        if nt is not None:
            return nt
    cid, _, tool = type_.partition(".")
    defn = registry.get(cid)
    if defn is not None and defn.tool_provider is not None and tool and not type_.startswith("trigger."):
        return NodeType(type=type_, name=tool, group=defn.name, params=_o(), connector=cid, tool=tool, per_item=True, risk="write",
                        timeout=75, retry=dict(DEFAULT_RETRY), handler=_h_connector_action, icon=defn.icon or cid, untrusted=True)
    return None


def normalize_edges(edges: Any, issues: Optional[List[dict]] = None) -> List[list]:
    out: List[list] = []
    if edges in (None, ""):
        return out
    if not isinstance(edges, list):
        if issues is not None:
            issues.append(_issue("error", "bad_edges", "edges must be a list of [from, to] or [from, to, port] entries", path="edges"))
        return out
    for i, e in enumerate(edges):
        if isinstance(e, dict):
            a, b = e.get("from", e.get("source")), e.get("to", e.get("target"))
            port = e.get("port", e.get("output", e.get("sourceHandle", 0)))
        elif isinstance(e, (list, tuple)) and 2 <= len(e) <= 3:
            a, b, port = e[0], e[1], (e[2] if len(e) == 3 else 0)
        else:
            if issues is not None:
                issues.append(_issue("error", "bad_edge", f"edge {i} must be [from, to] or [from, to, port]", path=f"edges[{i}]"))
            continue
        if port in (None, "", "main"):
            port = 0
        elif isinstance(port, str) and port.lstrip("-").isdigit():
            port = int(port)
        out.append([a, b, port])
    return out


def normalize_node(n: Any) -> Any:
    if not isinstance(n, dict):
        return n
    out = {k: n[k] for k in NODE_KEYS if k in n}
    out.setdefault("params", {})
    out.setdefault("credentials", {})
    if out.get("params") is None:
        out["params"] = {}
    if out.get("credentials") is None:
        out["credentials"] = {}
    return out


def normalize_workflow(doc: dict, base: Optional[dict] = None) -> dict:
    """Coerce a user/LLM supplied document into the stored shape (keeps only known keys; no validation)."""
    base = base or {}
    wf = {
        "name": doc.get("name", base.get("name", "")),
        "description": doc.get("description", base.get("description", "")),
        "timezone": doc.get("timezone", base.get("timezone", "UTC")) or "UTC",
        "nodes": [normalize_node(n) for n in (doc["nodes"] if "nodes" in doc else base.get("nodes", [])) or []],
        "edges": doc["edges"] if "edges" in doc else base.get("edges", []),
        "settings": {**DEFAULT_SETTINGS, **(base.get("settings") or {}), **(doc.get("settings") or {})},
    }
    return wf


class ValidationEnv:
    def __init__(self, registry: Dict[str, Any], settings: Any = None, connections: Optional[Dict[str, Any]] = None,
                 dynamic: Optional[Dict[str, List[Any]]] = None, lenient_types: bool = False,
                 workflow_ids: Optional[set] = None, user_id: str = "") -> None:
        self.registry, self.settings, self.connections = registry, settings, connections
        self.dynamic, self.lenient, self.workflow_ids, self.user_id = dynamic, lenient_types, workflow_ids, user_id


def _literal(v: Any) -> bool:
    return isinstance(v, str) and v != "" and not has_expr(v)


def _scan_secrets(v: Any, path: str, out: List[Tuple[str, str]], depth: int = 0) -> None:
    if depth > 8:
        return
    if isinstance(v, dict):
        for k, x in v.items():
            if SECRET_KEY_RE.search(str(k)) and _literal(x):
                out.append((f"{path}.{k}", f"parameter '{k}' looks like a secret; workflows must not hold secrets"))
            _scan_secrets(x, f"{path}.{k}", out, depth + 1)
    elif isinstance(v, list):
        for i, x in enumerate(v):
            _scan_secrets(x, f"{path}[{i}]", out, depth + 1)
    elif isinstance(v, str) and SECRET_VALUE_RE.search(v):
        out.append((path, "this value looks like an API key / token"))


def _check_param_types(schema: dict, params: dict, node_id: str, issues: List[dict]) -> None:
    props = (schema or {}).get("properties") or {}
    for k, v in params.items():
        spec = props.get(k)
        if not isinstance(spec, dict) or v is None or has_expr(v):
            continue
        if "enum" in spec and isinstance(v, (str, int, float)) and v not in spec["enum"] and spec.get("type") in (None, "string"):
            issues.append(_issue("incomplete", "bad_param", f"'{k}' must be one of {', '.join(map(str, spec['enum']))} (got {v!r})",
                                 node_id, f"params.{k}"))
        t = spec.get("type")
        bad = ((t == "integer" and (isinstance(v, bool) or not isinstance(v, int)) and not (isinstance(v, str) and v.lstrip("-").isdigit())) or
               (t == "boolean" and not isinstance(v, bool) and v not in ("true", "false")) or
               (t == "array" and not isinstance(v, list)) or (t == "object" and not isinstance(v, dict)) or
               (t == "string" and isinstance(v, (dict, list))))
        if bad:
            issues.append(_issue("incomplete", "bad_param", f"'{k}' should be of type {t}", node_id, f"params.{k}"))


def _cycle(ids: List[str], edges: List[list]) -> Optional[List[str]]:
    indeg = {i: 0 for i in ids}
    adj: Dict[str, List[str]] = {i: [] for i in ids}
    for a, b, _p in edges:
        if a in adj and b in indeg:
            adj[a].append(b)
            indeg[b] += 1
    queue = [i for i in ids if indeg[i] == 0]
    seen = 0
    while queue:
        n = queue.pop()
        seen += 1
        for m in adj[n]:
            indeg[m] -= 1
            if indeg[m] == 0:
                queue.append(m)
    return None if seen == len(ids) else [i for i in ids if indeg[i] > 0]


def validate_workflow(raw: dict, env: ValidationEnv) -> Tuple[dict, List[dict]]:
    """Returns (normalised workflow, issues). Levels: error (cannot be saved), incomplete (saved; blocks run/activate),
    warning (informational). Credentials are connection ids only; secrets in params are rejected."""
    wf = normalize_workflow(raw if isinstance(raw, dict) else {})
    issues: List[dict] = []
    add = issues.append
    if not isinstance(raw, dict):
        return wf, [_issue("error", "bad_document", "workflow must be a JSON object")]
    name = wf["name"]
    if not isinstance(name, str) or not name.strip() or len(name) > 120:
        add(_issue("error", "bad_name", "name must be 1-120 characters", path="name"))
    try:
        get_tz(wf["timezone"])
    except (ValueError, TypeError):
        add(_issue("error", "bad_timezone", f"unknown timezone {wf['timezone']!r}; use an IANA name such as Asia/Kolkata", path="timezone"))
    if len(jdump(wf).encode()) > MAX_DOC_BYTES:
        add(_issue("error", "too_large", f"workflow is larger than {MAX_DOC_BYTES // 1024} KB"))
    st = wf["settings"]
    if not isinstance(st, dict):
        add(_issue("error", "bad_settings", "settings must be an object", path="settings"))
        st = wf["settings"] = dict(DEFAULT_SETTINGS)
    for key, lo, hi in (("timeout_sec", 1, 86400), ("max_concurrency", 1, 10)):
        v = st.get(key)
        if not isinstance(v, int) or isinstance(v, bool) or not lo <= v <= hi:
            add(_issue("error", "bad_settings", f"settings.{key} must be an integer between {lo} and {hi}", path=f"settings.{key}"))
    if st.get("on_error") not in ("notify", "ignore"):
        add(_issue("error", "bad_settings", "settings.on_error must be 'notify' or 'ignore'", path="settings.on_error"))
    if st.get("misfire") not in ("run_once", "skip"):
        add(_issue("error", "bad_settings", "settings.misfire must be 'run_once' or 'skip'", path="settings.misfire"))
    if not isinstance(st.get("vars", {}), dict):
        add(_issue("error", "bad_settings", "settings.vars must be an object", path="settings.vars"))
    ew = st.get("error_workflow")
    if ew and env.workflow_ids is not None and ew not in env.workflow_ids:
        add(_issue("incomplete", "bad_error_workflow", f"error workflow {ew!r} was not found", path="settings.error_workflow"))

    nodes = wf["nodes"]
    if not isinstance(nodes, list):
        add(_issue("error", "bad_nodes", "nodes must be a list", path="nodes"))
        return wf, issues
    if len(nodes) > MAX_NODES:
        add(_issue("error", "too_many_nodes", f"a workflow can have at most {MAX_NODES} nodes (this one has {len(nodes)})", path="nodes"))
    ids: List[str] = []
    names: Dict[str, str] = {}
    ntypes: Dict[str, Optional[NodeType]] = {}
    catalog = None
    for i, n in enumerate(nodes):
        p = f"nodes[{i}]"
        if not isinstance(n, dict):
            add(_issue("error", "bad_node", f"node {i} must be an object", path=p))
            continue
        nid = n.get("id")
        if not isinstance(nid, str) or not NODE_ID_RE.match(nid):
            add(_issue("error", "bad_node_id", "node id must be 1-40 characters of letters, digits, _ or -", path=f"{p}.id"))
            continue
        if nid in ids:
            add(_issue("error", "duplicate_node_id", f"duplicate node id {nid!r}", nid, f"{p}.id"))
            continue
        ids.append(nid)
        nm = n.get("name")
        if not isinstance(nm, str) or not nm.strip() or len(nm) > 120:
            add(_issue("error", "bad_node_name", "node name must be 1-120 characters", nid, f"{p}.name"))
        elif nm in names:
            add(_issue("error", "duplicate_node_name", f"node names must be unique ({nm!r} is used by {names[nm]} and {nid}); "
                       "expressions refer to nodes by name", nid, f"{p}.name"))
        else:
            names[nm] = nid
        typ = n.get("type")
        nt = resolve_type(typ, env.registry, env.dynamic) if isinstance(typ, str) else None
        ntypes[nid] = nt
        if nt is None:
            if catalog is None:
                catalog = list(all_types(env.registry, env.dynamic))
            near = difflib.get_close_matches(str(typ), catalog, n=3, cutoff=0.5)
            cid = str(typ).split(".")[0] if isinstance(typ, str) else ""
            lenient = env.lenient or (env.registry.get(cid) is not None and env.registry[cid].tool_provider is not None)
            add(_issue("incomplete" if lenient else "error", "unknown_node_type", f"unknown node type {typ!r}", nid, f"{p}.type",
                       ("did you mean " + ", ".join(near) + "? ") + "Use list_node_types to see valid types." if near else
                       "Use list_node_types to see valid types."))
        if not isinstance(n.get("params", {}), dict):
            add(_issue("error", "bad_params", "params must be an object", nid, f"{p}.params"))
            n["params"] = {}
        creds = n.get("credentials", {})
        if not isinstance(creds, dict):
            add(_issue("error", "bad_credentials", "credentials must be an object {connector_id: connection_id}", nid, f"{p}.credentials"))
            creds = n["credentials"] = {}
        for ck, cv in creds.items():
            if not isinstance(cv, str) or not CONN_ID_RE.match(cv):
                add(_issue("error", "bad_credentials", f"credentials.{ck} must be a connection id (conn_...), never a secret. "
                           "Use list_connections to find the id", nid, f"{p}.credentials.{ck}"))
        found: List[Tuple[str, str]] = []
        _scan_secrets(n.get("params", {}), "params", found)
        for path, msg in found:
            add(_issue("error", "secret_in_params", msg + ". Connect the service and reference it via credentials.", nid, f"{p}.{path}"))
        r = n.get("retry")
        if r is not None:
            if not isinstance(r, dict) or not isinstance(r.get("max", 0), int) or not 0 <= r.get("max", 0) <= 10 or \
                    r.get("backoff", "exponential") not in ("exponential", "fixed") or \
                    not isinstance(r.get("base_sec", 5), (int, float)) or not 0 <= r.get("base_sec", 5) <= 3600:
                add(_issue("error", "bad_retry", "retry must be {max: 0-10, backoff: exponential|fixed, base_sec: 0-3600}", nid, f"{p}.retry"))
        t = n.get("timeout_sec")
        if t is not None and (not isinstance(t, (int, float)) or isinstance(t, bool) or not 0 < t <= 3600):
            add(_issue("error", "bad_timeout", "timeout_sec must be between 1 and 3600", nid, f"{p}.timeout_sec"))
        if n.get("on_error", "stop") not in ("stop", "continue", "branch"):
            add(_issue("error", "bad_on_error", "on_error must be stop, continue or branch", nid, f"{p}.on_error"))
        if n.get("mode", "each") not in ("each", "once"):
            add(_issue("error", "bad_mode", "mode must be each or once", nid, f"{p}.mode"))
        pin = n.get("pinned")
        if pin is not None and (not isinstance(pin, list) or len(jdump(pin)) > MAX_STEP_OUTPUT):
            add(_issue("error", "bad_pinned", f"pinned must be a list of items under {MAX_STEP_OUTPUT // 1024} KB", nid, f"{p}.pinned"))

    # edges
    edges = normalize_edges(wf["edges"], issues)
    seen_edges = set()
    clean: List[list] = []
    for i, (a, b, port) in enumerate(edges):
        p = f"edges[{i}]"
        if a not in ids or b not in ids:
            missing = a if a not in ids else b
            add(_issue("error", "bad_edge", f"edge {i} refers to unknown node {missing!r}; known ids: {', '.join(ids[:12])}", path=p))
            continue
        if a == b:
            add(_issue("error", "self_loop", f"node {a} cannot connect to itself", a, p))
            continue
        src, snt = next(n for n in nodes if isinstance(n, dict) and n.get("id") == a), ntypes.get(a)
        labels = snt.labels(src.get("params")) if snt else ["main"]
        if isinstance(port, str) and port != "error":
            if port in labels:
                port = labels.index(port)
            else:
                add(_issue("error", "bad_port", f"node {a} has no output {port!r}; outputs: {', '.join(labels)}", a, p))
                continue
        if port == "error":
            if src.get("on_error") != "branch":
                add(_issue("error", "bad_port", f"node {a} has no error output; set on_error to 'branch' on it first", a, p))
                continue
        elif not isinstance(port, int) or isinstance(port, bool) or not 0 <= port < len(labels):
            add(_issue("error", "bad_port", f"node {a} has {len(labels)} output(s) ({', '.join(labels)}); port {port!r} is invalid", a, p))
            continue
        key = (a, b, port)
        if key in seen_edges:
            add(_issue("warning", "duplicate_edge", f"duplicate edge {a} -> {b}", a, p))
            continue
        seen_edges.add(key)
        clean.append([a, b] if port == 0 else [a, b, port])
        dst_nt = ntypes.get(b)
        if dst_nt is not None and dst_nt.trigger:
            add(_issue("error", "edge_into_trigger", f"trigger node {b} cannot have incoming edges", b, p))
    wf["edges"] = clean
    cyc = _cycle(ids, normalize_edges(clean))
    if cyc:
        nm = {n["id"]: n.get("name", n["id"]) for n in nodes if isinstance(n, dict) and "id" in n}
        add(_issue("error", "cycle", "the graph contains a cycle through: " + ", ".join(nm.get(c, c) for c in cyc[:8]) +
                   ". Workflows must be acyclic; use the Loop node to batch items instead.", cyc[0]))
    incoming = {e[1] for e in clean}
    triggers = [n for n in nodes if isinstance(n, dict) and ntypes.get(n.get("id")) is not None and ntypes[n["id"]].trigger]
    for n in nodes:
        if isinstance(n, dict) and n.get("id") in ids:
            nt = ntypes.get(n["id"])
            if nt is not None and not nt.trigger and n["id"] not in incoming:
                add(_issue("warning", "orphan", f"node {n.get('name')!r} has no incoming connection and will never run", n["id"]))

    # completeness
    if not triggers and ids:
        add(_issue("incomplete", "no_trigger", "the workflow has no trigger node; add trigger.manual, trigger.schedule or trigger.webhook"))
    for n in nodes:
        if not isinstance(n, dict) or n.get("id") not in ids:
            continue
        nid, nt, params = n["id"], ntypes.get(n["id"]), n.get("params") or {}
        if nt is None:
            continue
        for req in (nt.params or {}).get("required", []) or []:
            v = params.get(req)
            if v is None or v == "":
                add(_issue("incomplete", "missing_param", f"{nt.name} node {n.get('name')!r} needs the parameter '{req}'", nid, f"params.{req}",
                           (nt.params.get("properties", {}).get(req) or {}).get("description", "")))
        _check_param_types(nt.params, params, nid, issues)
        for path, msg in EXPR.check(params, "params"):
            add(_issue("incomplete", "bad_expression", f"{n.get('name')!r}: {msg}", nid, path))
        creds = n.get("credentials") or {}
        if nt.connector:
            cid = creds.get(nt.connector) if isinstance(creds, dict) else None
            if not cid and nt.cred_required:
                add(_issue("incomplete", "missing_connection", f"{n.get('name')!r} needs a {nt.connector} connection "
                           f"(credentials: {{'{nt.connector}': '<connection id>'}})", nid, f"credentials.{nt.connector}",
                           "call list_connections; if none is connected, ask the user to connect it in the Connectors app"))
        if env.connections is not None and isinstance(creds, dict):
            for ck, cv in creds.items():
                c = env.connections.get(cv)
                if c is None:
                    add(_issue("incomplete", "connection_not_found", f"connection {cv} was not found", nid, f"credentials.{ck}"))
                elif c.status != "active":
                    add(_issue("incomplete", "connection_inactive", f"connection {cv} ({c.label or c.connector}) is {c.status}; reconnect it",
                               nid, f"credentials.{ck}"))
                elif c.connector != ck:
                    add(_issue("incomplete", "connection_mismatch", f"credentials.{ck} points at a {c.connector} connection", nid, f"credentials.{ck}"))
        if nt.risk == "destructive" and not n.get("allow_destructive"):
            add(_issue("incomplete", "destructive_needs_flag", f"{nt.name} is destructive: set allow_destructive=true on the node "
                       "(and consider a human.approval node before it)", nid))
        _check_trigger_params(nt, n, wf, issues)
        if nt.type == "logic.sub_workflow" and env.workflow_ids is not None and params.get("workflow_id") \
                and not has_expr(params["workflow_id"]) and params["workflow_id"] not in env.workflow_ids:
            add(_issue("incomplete", "bad_sub_workflow", f"workflow {params['workflow_id']} was not found", nid, "params.workflow_id"))
    return wf, issues


def _check_trigger_params(nt: NodeType, n: dict, wf: dict, issues: List[dict]) -> None:
    p, nid = n.get("params") or {}, n["id"]
    if nt.type == "trigger.schedule":
        mode = p.get("mode") or "cron"
        try:
            if p.get("timezone"):
                get_tz(p["timezone"])
            if mode == "cron":
                from croniter import croniter
                if not p.get("cron") or not croniter.is_valid(str(p["cron"])):
                    raise ValueError("cron must be a valid 5-field expression, e.g. '0 8 * * 1-5'")
            elif mode == "interval":
                if not isinstance(p.get("every"), int) or isinstance(p.get("every"), bool) or p["every"] < 1:
                    raise ValueError("interval needs 'every' (a positive integer) and 'unit' (minutes|hours|days)")
                if p.get("unit", "minutes") not in ("minutes", "hours", "days"):
                    raise ValueError("unit must be minutes, hours or days")
            elif mode == "once":
                _as_dt(p.get("at"))
            else:
                raise ValueError("mode must be cron, interval or once")
        except (ValueError, TypeError) as exc:
            issues.append(_issue("incomplete", "bad_schedule", f"schedule {n.get('name')!r}: {exc}", nid, "params"))
    elif nt.type == "trigger.form":
        names = [str(f.get("name", "")) for f in (p.get("fields") or []) if isinstance(f, dict)]
        if not names or any(not x for x in names) or len(set(names)) != len(names):
            issues.append(_issue("incomplete", "bad_form", "a form needs fields with unique, non-empty names", nid, "params.fields"))
    elif nt.type == "trigger.mcp_poll":
        if int(p.get("interval_sec") or 60) < 60:
            issues.append(_issue("incomplete", "bad_interval", "interval_sec must be at least 60", nid, "params.interval_sec"))


def schedule_nodes(wf: dict) -> List[dict]:
    return [n for n in wf.get("nodes", []) if n.get("type") == "trigger.schedule"]


def activation_issues(wf: dict, issues: List[dict], env: ValidationEnv) -> List[dict]:
    out = list(issues)
    kinds = [n for n in wf.get("nodes", []) if str(n.get("type", "")).startswith("trigger.") and n.get("type") != "trigger.manual"]
    if not kinds:
        out.append(_issue("incomplete", "no_active_trigger", "activate needs a trigger that fires on its own (schedule, webhook, form, "
                          "connector trigger or automation_finished); a manual-only workflow is run by hand"))
    return out


# ── templates (§8.9) ─────────────────────────────────────────────────────────

def _n(nid: str, type_: str, name: str, params: Optional[dict] = None, creds: Optional[dict] = None, **extra: Any) -> dict:
    d: Dict[str, Any] = {"id": nid, "type": type_, "name": name, "params": params or {}}
    if creds:
        d["credentials"] = creds
    d.update(extra)
    return d


_G, _TG, _NO = {"google": ""}, {"telegram": ""}, {"notion": ""}
_X = "{{ now | startofday | iso }}"


def _templates() -> List[dict]:
    t: List[dict] = []

    def add(tid: str, name: str, desc: str, requires: List[str], nodes: List[dict], edges: List[list], category: str = "Productivity",
            icon: str = "workflow") -> None:
        t.append({"id": tid, "name": name, "description": desc, "requires": requires, "category": category, "icon": icon,
                  "nodes": nodes, "edges": edges})

    add("morning_briefing", "Morning briefing", "Calendar and Gmail, summarised by AI and sent to Telegram on weekdays.",
        ["google", "telegram"], [
            _n("t1", "trigger.schedule", "Weekdays 8:00", {"mode": "cron", "cron": "0 8 * * 1-5"}),
            _n("n1", "google.calendar_list_events", "Today's events", {"time_min": "{{ now | startofday | iso }}", "time_max": "{{ now | endofday | iso }}"}, _G),
            _n("n2", "google.gmail_search", "Important unread", {"query": "is:unread is:important newer_than:1d", "max_results": 10}, _G),
            _n("n3", "ai.prompt", "Write briefing", {
                "prompt": "Write a 6-line morning briefing for me.\nEvents: {{ nodes[\"Today's events\"] | tojson | untrusted }}\n"
                          "Email: {{ nodes['Important unread'] | tojson | untrusted }}", "model": "default"},
               mode="once", always_output=True),
            _n("n4", "telegram.send_message", "Send", {"text": "{{ json.text }}"}, _TG, mode="once")],
        [["t1", "n1"], ["t1", "n2"], ["n1", "n3"], ["n2", "n3"], ["n3", "n4"]], "Daily", "sun")
    add("email_triage", "Email triage", "Classify each new email; label newsletters, draft replies for approval.", ["google"], [
        _n("t1", "trigger.google.gmail.new_email", "New email", {}, _G),
        _n("n1", "ai.classify", "Classify", {"text": "From: {{ json.from }}\nSubject: {{ json.subject }}\n{{ json.snippet }}",
                                             "labels": ["newsletter", "reply_needed", "other"]}),
        _n("n2", "logic.switch", "Route", {"value": "{{ json.label }}", "rules": [{"op": "equals", "value": "newsletter", "label": "newsletter"},
                                                                                  {"op": "equals", "value": "reply_needed", "label": "reply"}], "fallback": False}),
        _n("n3", "google.gmail_modify_labels", "Label newsletter", {"message_id": "{{ json.message_id }}", "add": ["Newsletters"], "remove": ["INBOX"]}, _G),
        _n("n4", "ai.prompt", "Draft reply", {"prompt": "Draft a short, polite reply to this email.", "data": "{{ json }}"}),
        _n("n5", "human.approval", "Approve draft", {"message": "Save this draft?\n{{ json.text }}"}),
        _n("n6", "google.gmail_create_draft", "Save draft", {"to": ["{{ nodes['New email'][0].from }}"], "subject": "Re: {{ nodes['New email'][0].subject }}",
                                                             "body": "{{ nodes['Draft reply'][0].text }}"}, _G, mode="once")],
        [["t1", "n1"], ["n1", "n2"], ["n2", "n3", 0], ["n2", "n4", 1], ["n4", "n5"], ["n5", "n6", 0]], "Email", "mail")
    add("meeting_prep", "Meeting prep", "30 minutes before a meeting: research attendees, save a Notion page, ping Telegram.",
        ["google", "notion", "telegram"], [
            _n("t1", "trigger.google.calendar.event_starting", "Meeting in 30 min", {"minutes": 30}, _G),
            _n("n1", "ai.agent", "Research attendees", {"task": "Research the attendees and company for the meeting '{{ json.summary }}'. Give a one-page brief.",
                                                         "app": "research", "max_steps": 8}),
            _n("n2", "notion.create_page", "Notion page", {"title": "Prep: {{ nodes['Meeting in 30 min'][0].summary }}", "markdown": "{{ json.text }}"}, _NO),
            _n("n3", "telegram.send_message", "Telegram link", {"text": "Meeting prep ready: {{ json.url }}"}, _TG)],
        [["t1", "n1"], ["n1", "n2"], ["n2", "n3"]], "Productivity", "calendar")
    add("notion_journal", "Notion daily journal", "Every morning, create the dated journal page in Notion.", ["notion"], [
        _n("t1", "trigger.schedule", "Every day 7:00", {"mode": "cron", "cron": "0 7 * * *"}),
        _n("n1", "notion.create_page", "Create journal page", {"title": "{{ now | date('%A, %d %B %Y') }}",
                                                               "markdown": "## Plan\n\n## Notes\n\n## Wins"}, _NO)],
        [["t1", "n1"]], "Daily", "book")
    add("lead_capture", "Lead capture", "A form or webhook lead: enrich via HTTP, add a Sheets row, notify on Telegram.",
        ["google", "telegram"], [
            _n("t1", "trigger.form", "Lead form", {"title": "Get in touch", "fields": [{"name": "name", "label": "Name", "required": True},
                                                                                       {"name": "email", "label": "Email", "type": "email", "required": True},
                                                                                       {"name": "message", "label": "Message", "type": "textarea"}]}),
            _n("n1", "http.request", "Enrich", {"method": "GET", "url": "https://example.com/enrich", "query": {"email": "{{ json.email }}"}, "ignore_status": True}),
            _n("n2", "google.sheets_append_values", "Add row", {"spreadsheet_id": "", "range": "Leads!A:D",
                                                                "values": [["{{ nodes['Lead form'][0].name }}", "{{ nodes['Lead form'][0].email }}",
                                                                            "{{ nodes['Lead form'][0].message }}"]]}, _G, mode="once"),
            _n("n3", "telegram.send_message", "Notify", {"text": "New lead: {{ nodes['Lead form'][0].name }} <{{ nodes['Lead form'][0].email }}>"}, _TG, mode="once")],
        [["t1", "n1"], ["n1", "n2"], ["n2", "n3"]], "Sales", "user-plus")
    add("weekly_report", "Weekly report", "Every Friday: Sheets data, analysed by the Data agent, into a Doc and a Gmail draft.",
        ["google"], [
            _n("t1", "trigger.schedule", "Fridays 16:00", {"mode": "cron", "cron": "0 16 * * 5"}),
            _n("n1", "google.sheets_get_values", "Read data", {"spreadsheet_id": "", "range": "Sheet1!A1:F100"}, _G),
            _n("n2", "ai.agent", "Analyse", {"task": "Analyse this data and write the weekly report in Markdown:\n{{ nodes['Read data'] | tojson | untrusted }}", "app": "data"}, mode="once"),
            _n("n3", "google.docs_create_document", "Create report", {"title": "Weekly report {{ now | date('%Y-%m-%d') }}", "content": "{{ json.text }}"}, _G),
            _n("n4", "google.gmail_create_draft", "Draft email", {"to": [""], "subject": "Weekly report", "body": "{{ nodes['Analyse'][0].text }}"}, _G, mode="once")],
        [["t1", "n1"], ["n1", "n2"], ["n2", "n3"], ["n3", "n4"]], "Reporting", "bar-chart")
    add("save_from_telegram", "Save from Telegram", "Forward a message or link to your bot: summarised and saved to a Notion reading list.",
        ["telegram", "notion"], [
            _n("t1", "trigger.telegram.message", "Telegram message", {}, _TG),
            _n("n1", "ai.summarize", "Summarize", {"text": "{{ json.text }}", "max_words": 80}),
            _n("n2", "notion.create_page", "Reading list", {"title": "{{ json.summary | truncate(60) }}", "markdown": "{{ json.summary }}\n\n{{ json.text }}"}, _NO),
            _n("n3", "telegram.send_message", "Confirm", {"text": "Saved to your reading list."}, _TG)],
        [["t1", "n1"], ["n1", "n2"], ["n2", "n3"]], "Capture", "bookmark")
    add("repo_watcher", "Repo watcher (GitHub MCP)", "New GitHub issue: classify it, then file a Linear ticket for bugs.", ["mcp"], [
        _n("t1", "trigger.mcp_poll", "New issues", {"tool": "list_issues", "args": {"state": "open"}, "key": "number", "interval_sec": 300}, {"mcp": ""}),
        _n("n1", "ai.classify", "Classify issue", {"text": "{{ json.title }}\n{{ json.body }}", "labels": ["bug", "feature", "question"]}),
        _n("n2", "logic.if", "Is bug", {"conditions": [{"left": "{{ json.label }}", "op": "equals", "right": "bug"}]}),
        _n("n3", "mcp.create_issue", "Linear ticket", {"title": "{{ json.title }}", "description": "{{ json.body }}"}, {"mcp": ""})],
        [["t1", "n1"], ["n1", "n2"], ["n2", "n3", 0]], "Developer", "github")
    add("content_repurpose", "Content repurpose", "New Drive video: transcribe, render captions in Studio, upload the result.", ["google"], [
        _n("t1", "trigger.google.drive.file_changed", "New Drive file", {}, _G),
        _n("n1", "logic.filter", "Only videos", {"expression": "{{ 'video' in (json.mime_type or '') }}"}),
        _n("n2", "ai.transcribe", "Transcribe", {}),
        _n("n3", "ai.agent", "Studio captions", {"task": "Create captions for this transcript and render a captioned video with the Studio app: {{ json.text }}",
                                                 "app": "videostudio", "max_steps": 12}),
        _n("n4", "google.drive_upload", "Upload result", {"name": "captions-{{ now | date('%Y%m%d') }}.txt", "content": "{{ json.text }}"}, _G)],
        [["t1", "n1"], ["n1", "n2"], ["n2", "n3"], ["n3", "n4"]], "Media", "film")
    add("price_monitor", "Price / website monitor", "Check a page on a schedule and alert on Telegram when the value changes.",
        ["telegram"], [
            _n("t1", "trigger.schedule", "Every 30 minutes", {"mode": "interval", "every": 30, "unit": "minutes"}),
            _n("n1", "http.request", "Fetch", {"method": "GET", "url": "https://example.com/price.json", "response": "json"}),
            _n("n2", "data.dedupe", "Changed since last time", {"key": "{{ json.body.price }}", "persistent": True, "ttl_days": 90}),
            _n("n3", "telegram.send_message", "Alert", {"text": "Price changed: {{ json.body.price }}"}, _TG)],
        [["t1", "n1"], ["n1", "n2"], ["n2", "n3"]], "Monitoring", "eye")
    return t


TEMPLATES: List[dict] = _templates()


# ── runtime structures ───────────────────────────────────────────────────────

class Graph:
    def __init__(self, snap: dict, resolve: Callable[[str], Optional[NodeType]]) -> None:
        self.snap = snap
        self.nodes: Dict[str, dict] = {n["id"]: n for n in snap["nodes"]}
        self.order: List[str] = [n["id"] for n in snap["nodes"]]
        self.types: Dict[str, Optional[NodeType]] = {i: resolve(n["type"]) for i, n in self.nodes.items()}
        self.preds: Dict[str, List[Tuple[str, int]]] = {i: [] for i in self.nodes}
        self.succs: Dict[str, List[str]] = {i: [] for i in self.nodes}
        for a, b, port in normalize_edges(snap.get("edges")):
            if a not in self.nodes or b not in self.nodes:
                continue
            if port == "error":
                nt = self.types.get(a)
                port = len(nt.labels(self.nodes[a].get("params"))) if nt else 1
            self.preds[b].append((a, int(port)))
            self.succs[a].append(b)

    def leaves(self) -> List[str]:
        return [i for i in self.order if not self.succs[i]]


@dataclass
class RunState:
    trigger_node: str = ""
    trigger_items: List[dict] = field(default_factory=list)
    outputs: Dict[str, List[List[dict]]] = field(default_factory=dict)
    status: Dict[str, str] = field(default_factory=dict)  # success | skipped
    waits: Dict[str, dict] = field(default_factory=dict)
    resume_data: Dict[str, dict] = field(default_factory=dict)
    failed: Optional[dict] = None
    stopped: Optional[str] = None
    names: Dict[str, str] = field(default_factory=dict)
    version: int = 0
    _nodes_cache: Tuple[int, dict] = (-1, {})

    def nodes_view(self) -> dict:
        if self._nodes_cache[0] != self.version:
            view = {}
            for nid, ports in self.outputs.items():
                view[self.names.get(nid, nid)] = [i.get("json", {}) for p in ports for i in p]
            self._nodes_cache = (self.version, view)
        return self._nodes_cache[1]

    def node_view(self) -> dict:
        return {name: {"json": (lst[0] if lst else {}), "all": lst} for name, lst in self.nodes_view().items()}


class NodeCtx:
    """Everything a node handler may touch. Secrets never pass through here: connections are resolved by the service."""

    def __init__(self, engine: "AutomationEngine", run: dict, st: RunState, graph: Graph, node: dict, nt: NodeType,
                 inputs: List[List[dict]], items: List[dict], attempt: int) -> None:
        self.engine, self.run, self.state, self.graph, self.node, self.nt = engine, run, st, graph, node, nt
        self.svc, self.user_id, self.run_id = engine.svc, run["user_id"], run["_id"]
        self.wf: dict = graph.snap
        self.inputs, self.items, self.attempt = inputs, items, attempt
        self.resumed = False
        self.resume_data: Optional[dict] = None
        self.logs: List[str] = []
        self.mode = run.get("mode", "")

    @property
    def ctx(self) -> Any:
        return self.engine.ctx

    def log(self, msg: str) -> None:
        if len(self.logs) < 50:
            self.logs.append(str(msg)[:500])

    def expr_ctx(self, item: Optional[dict] = None, idx: int = 0) -> dict:
        item = item or {}
        tz = get_tz(self.wf.get("timezone") or "UTC")
        return {"json": item.get("json", {}), "files": item.get("files", []), "nodes": self.state.nodes_view(),
                "node": self.state.node_view(), "trigger": jsons(self.state.trigger_items)[0] if self.state.trigger_items else {},
                "run": {"id": self.run_id, "started_at": iso(self.run.get("started_at")), "mode": self.mode},
                "workflow": {"id": self.wf.get("id"), "name": self.wf.get("name")},
                "now": datetime.fromtimestamp(self.engine.clock(), tz), "vars": (self.wf.get("settings") or {}).get("vars", {}),
                "items": jsons(self.items), "index": idx}

    def render(self, value: Any, item: Optional[dict] = None, idx: int = 0) -> Any:
        return EXPR.render(value, self.expr_ctx(item, idx))

    async def effect(self, idx: int, fn: Callable[[], Awaitable[Any]]) -> Any:
        return await self.engine.effect(self, idx, fn)

    async def llm(self, system: str, prompt: str, model: str = "default") -> str:
        return await self.engine.llm_complete(self, system, prompt, model)


# ── engine ───────────────────────────────────────────────────────────────────

def _json_or(s: Any, default: Any) -> Any:
    if not s:
        return default
    try:
        return json.loads(s)
    except ValueError:
        return default


def _is_dup(exc: Exception) -> bool:
    return type(exc).__name__ == "DuplicateKeyError" or "duplicate key" in str(exc).lower()


AUTOMATED_MODES = {"schedule", "webhook", "form", "poll", "chain", "event", "error_workflow"}
TERMINAL = ("success", "error", "cancelled")


class AutomationEngine:
    def __init__(self, svc: Any, ctx: Any = None, clock: Callable[[], float] = time.time,
                 sleep: Callable[[float], Awaitable[None]] = asyncio.sleep, lease_sec: float = LEASE_SEC,
                 heartbeat: bool = True) -> None:
        self.svc, self._ctx, self.clock, self._sleep = svc, ctx, clock, sleep
        self.lease_sec, self.heartbeat = lease_sec, heartbeat
        self._indexed = False
        self._tasks: Dict[str, asyncio.Task] = {}
        self._cancelled: set = set()
        self._lost: set = set()
        self._hook_hits: Dict[str, List[float]] = {}
        self.circuit_threshold = CIRCUIT_THRESHOLD
        self.owner = f"{os.getpid()}-{uuid.uuid4().hex[:6]}"

    # -- wiring ---------------------------------------------------------------
    @property
    def db(self) -> Any:
        return self.svc.db

    @property
    def settings(self) -> Any:
        return self.svc.settings

    @property
    def registry(self) -> Dict[str, Any]:
        return self.svc.registry

    @property
    def ctx(self) -> Any:
        return self._ctx or getattr(self.svc, "ctx", None)

    @property
    def base_url(self) -> str:
        return str(getattr(self.settings, "public_base_url", "") or "").rstrip("/")

    def deep_link(self, wf_id: str, run_id: str = "", node_id: str = "") -> str:
        link = f"{self.base_url}/automation/{wf_id}"
        if run_id:
            link += f"/runs/{run_id}" + (f"?node={node_id}" if node_id else "")
        return link

    def _cfg(self, name: str, default: Any) -> Any:
        return getattr(self.settings, name, default)

    async def ensure_indexes(self) -> None:
        if self._indexed:
            return
        self._indexed = True
        db = self.db
        for coll, keys in (("automations", [("user_id", 1), ("updated_at", -1)]),
                           ("automation_versions", [("user_id", 1), ("workflow_id", 1), ("version", -1)]),
                           ("automation_runs", [("status", 1), ("run_at", 1)]),
                           ("automation_runs", [("user_id", 1), ("workflow_id", 1), ("created_at", -1)]),
                           ("automation_run_steps", [("run_id", 1)]),
                           ("automation_hooks", [("workflow_id", 1)]),
                           ("trigger_state", [("kind", 1), ("next_run_at", 1)]),
                           ("trigger_state", [("kind", 1), ("next_poll_at", 1)])):
            try:
                await getattr(db, coll).create_index(keys)
            except Exception:
                logger.debug("index %s failed", coll, exc_info=True)

    # -- types / validation -----------------------------------------------------
    def type_for(self, type_: str) -> Optional[NodeType]:
        return resolve_type(type_, self.registry)

    async def venv(self, user_id: str, lenient: bool = False) -> ValidationEnv:
        conns = {c.id: c for c in await self.svc.store.list(user_id)}
        dynamic: Dict[str, List[Any]] = {}
        for c in conns.values():
            defn = self.registry.get(c.connector)
            if defn is not None and defn.tool_provider is not None and c.status == "active":
                dynamic.setdefault(c.connector, []).extend(defn.tools_for_connection(c))
        ids = {d["_id"] for d in await self.db.automations.find({"user_id": user_id}, {"_id": 1}).to_list(2000)}
        return ValidationEnv(self.registry, self.settings, conns, dynamic, lenient, ids, user_id)

    async def validate(self, user_id: str, raw: dict, lenient: bool = False, activation: bool = False) -> Tuple[dict, List[dict]]:
        env = await self.venv(user_id, lenient)
        wf, issues = validate_workflow(raw, env)
        if activation:
            issues = activation_issues(wf, issues, env)
        return wf, issues

    async def node_types(self, user_id: str, query: str = "") -> List[dict]:
        conns = await self.svc.store.list(user_id, status="active")
        by_conn: Dict[str, List[dict]] = {}
        dynamic: Dict[str, List[Any]] = {}
        for c in conns:
            by_conn.setdefault(c.connector, []).append({"id": c.id, "label": c.label, "status": c.status})
            defn = self.registry.get(c.connector)
            if defn is not None and defn.tool_provider is not None:
                dynamic.setdefault(c.connector, []).extend(defn.tools_for_connection(c))
        types = dict(NODE_TYPES)
        for k, v in connector_node_types(self.registry, True, self.settings, dynamic).items():
            types[k] = v
        out = []
        q = [w for w in re.findall(r"[a-z0-9]+", (query or "").lower()) if w]
        for nt in types.values():
            hay = f"{nt.type} {nt.name} {nt.group} {nt.description}".lower()
            if q and not all(w in hay for w in q):
                continue
            out.append(nt.public(by_conn.get(nt.connector, []) if nt.connector else None))
        out.sort(key=lambda d: (["Triggers", "Logic", "Data", "AI", "Human", "Lumia", "Code", "HTTP"].index(d["group"]) if d["group"] in
                                ["Triggers", "Logic", "Data", "AI", "Human", "Lumia", "Code", "HTTP"] else 9, d["type"]))
        return out

    # -- workflow storage -----------------------------------------------------
    @staticmethod
    def decode(doc: dict) -> dict:
        body = _json_or(doc.get("body_json"), {})
        wf = {k: v for k, v in doc.items() if k not in ("_id", "body_json", "recent", "content_hash")}
        wf["id"] = doc["_id"]
        wf.update({"nodes": body.get("nodes", []), "edges": body.get("edges", []), "settings": body.get("settings", dict(DEFAULT_SETTINGS))})
        return wf

    def public(self, doc: dict, hooks: Optional[List[dict]] = None) -> dict:
        wf = self.decode(doc)
        recent = doc.get("recent") or []
        wf["success_rate"] = (sum(1 for r in recent if r == "s") / len(recent)) if recent else None
        wf["next_run_at"] = iso(doc["next_run_at"]) if isinstance(doc.get("next_run_at"), (int, float)) else doc.get("next_run_at")
        if hooks is not None:
            wf["hooks"] = hooks
        return wf

    def summary(self, doc: dict) -> dict:
        wf = self.public(doc)
        nodes = wf["nodes"]
        return {"id": wf["id"], "name": wf["name"], "description": wf.get("description", ""), "active": wf["active"],
                "paused_reason": wf.get("paused_reason"), "timezone": wf["timezone"], "version": wf["version"],
                "node_count": len(nodes), "triggers": [n["type"] for n in nodes if str(n.get("type", "")).startswith("trigger.")],
                "updated_at": wf["updated_at"], "created_at": wf.get("created_at"), "next_run_at": wf["next_run_at"],
                "last_run": (wf.get("stats") or {}).get("last_run"), "success_rate": wf["success_rate"],
                "runs_total": (wf.get("stats") or {}).get("runs", 0), "consecutive_failures": wf.get("consecutive_failures", 0)}

    async def get_doc(self, user_id: str, wf_id: str) -> Optional[dict]:
        return await self.db.automations.find_one({"_id": wf_id, "user_id": user_id})

    async def get_workflow(self, user_id: str, wf_id: str) -> Optional[dict]:
        doc = await self.get_doc(user_id, wf_id)
        return self.public(doc, await self.hooks_for(doc)) if doc else None

    async def list_workflows(self, user_id: str) -> List[dict]:
        docs = await self.db.automations.find({"user_id": user_id}).sort("updated_at", -1).to_list(500)
        return [self.summary(d) for d in docs]

    @staticmethod
    def _hash(wf: dict) -> str:
        return sha1(jdump({k: wf.get(k) for k in ("name", "description", "timezone", "nodes", "edges", "settings")}))

    async def _insert_version(self, doc: dict, label: str = "") -> None:
        wf = self.decode(doc)
        await self.db.automation_versions.replace_one(
            {"_id": f"{doc['_id']}:{doc['version']}"},
            {"_id": f"{doc['_id']}:{doc['version']}", "user_id": doc["user_id"], "workflow_id": doc["_id"], "version": doc["version"],
             "label": label, "created_at": self.clock(), "name": wf["name"], "node_count": len(wf["nodes"]),
             "snapshot_json": jdump({k: wf[k] for k in ("name", "description", "timezone", "nodes", "edges", "settings")})}, upsert=True)
        old = await self.db.automation_versions.find({"user_id": doc["user_id"], "workflow_id": doc["_id"]}).sort("version", -1).to_list(None)
        for v in old[MAX_VERSIONS:]:
            await self.db.automation_versions.delete_one({"_id": v["_id"]})

    async def create_workflow(self, user_id: str, raw: dict, lenient: bool = False, label: str = "created") -> Tuple[dict, List[dict]]:
        await self.ensure_indexes()
        wf, issues = await self.validate(user_id, raw, lenient)
        if any(i["level"] == "error" for i in issues):
            raise ValidationFailed(issues)
        now = iso(self.clock())
        doc = {"_id": new_id("wf"), "user_id": user_id, "name": wf["name"].strip(), "description": wf.get("description", ""),
               "timezone": wf["timezone"], "active": False, "paused_reason": None, "version": 1, "created_at": now, "updated_at": now,
               "next_run_at": None, "consecutive_failures": 0, "stats": {"runs": 0, "success": 0, "last_run": None}, "recent": [],
               "content_hash": self._hash(wf), "body_json": jdump({k: wf[k] for k in ("nodes", "edges", "settings")})}
        await self.db.automations.insert_one(doc)
        await self._insert_version(doc, label)
        return self.public(doc, await self.hooks_for(doc)), issues

    async def save_workflow(self, user_id: str, wf_id: str, patch: Optional[dict] = None, label: str = "",
                            mutate: Optional[Callable[[dict], Optional[dict]]] = None,
                            expected_version: Optional[int] = None) -> Tuple[dict, List[dict]]:
        """Validate + save (new version when the content changed). ``mutate(public_wf) -> patch`` re-runs on a version race."""
        for _ in range(4):
            doc = await self.get_doc(user_id, wf_id)
            if doc is None:
                raise KeyError(wf_id)
            if expected_version is not None and doc["version"] != expected_version:
                raise AutomationError(f"workflow changed (now version {doc['version']}); reload it before saving")
            cur = self.decode(doc)
            p = mutate(cur) if mutate is not None else patch
            wf, issues = await self.validate(user_id, normalize_workflow(p or {}, base=cur))
            if any(i["level"] == "error" for i in issues):
                raise ValidationFailed(issues)
            h = self._hash(wf)
            changed = h != doc.get("content_hash")
            upd: Dict[str, Any] = {"name": wf["name"].strip(), "description": wf.get("description", ""), "timezone": wf["timezone"],
                                   "content_hash": h, "body_json": jdump({k: wf[k] for k in ("nodes", "edges", "settings")}),
                                   "updated_at": iso(self.clock())}
            if changed:
                upd["version"] = doc["version"] + 1
            res = await self.db.automations.find_one_and_update({"_id": wf_id, "user_id": user_id, "version": doc["version"]},
                                                                {"$set": upd}, return_document=True)
            if res is None:
                continue
            if changed:
                await self._insert_version(res, label)
            if res.get("active"):
                await self._register_triggers(res)
            return self.public(res, await self.hooks_for(res)), issues
        raise AutomationError("could not save: the workflow is being edited concurrently")

    async def delete_workflow(self, user_id: str, wf_id: str) -> bool:
        doc = await self.get_doc(user_id, wf_id)
        if doc is None:
            return False
        await self._unregister_triggers(user_id, wf_id)
        for coll in ("automation_versions", "automation_hooks", "automation_runs", "automation_run_steps", "automation_events"):
            await getattr(self.db, coll).delete_many({"user_id": user_id, "workflow_id": wf_id})
        await self.db.automations.delete_one({"_id": wf_id, "user_id": user_id})
        return True

    async def list_versions(self, user_id: str, wf_id: str) -> List[dict]:
        rows = await self.db.automation_versions.find({"user_id": user_id, "workflow_id": wf_id}).sort("version", -1).to_list(MAX_VERSIONS)
        return [{"version": r["version"], "label": r.get("label", ""), "name": r.get("name", ""), "node_count": r.get("node_count", 0),
                 "created_at": iso(r.get("created_at"))} for r in rows]

    async def get_version(self, user_id: str, wf_id: str, version: int) -> Optional[dict]:
        r = await self.db.automation_versions.find_one({"_id": f"{wf_id}:{version}", "user_id": user_id})
        return {"version": r["version"], **_json_or(r.get("snapshot_json"), {})} if r else None

    async def restore_version(self, user_id: str, wf_id: str, version: int) -> Tuple[dict, List[dict]]:
        snap = await self.get_version(user_id, wf_id, version)
        if snap is None:
            raise KeyError(version)
        snap.pop("version", None)
        return await self.save_workflow(user_id, wf_id, snap, label=f"restored from v{version}")

    async def activate(self, user_id: str, wf_id: str) -> Tuple[dict, List[dict]]:
        doc = await self.get_doc(user_id, wf_id)
        if doc is None:
            raise KeyError(wf_id)
        wf, issues = await self.validate(user_id, self.decode(doc), activation=True)
        bad = [i for i in issues if i["level"] in ("error", "incomplete")]
        if bad:
            raise ValidationFailed(issues)
        limit = int(self._cfg("automation_max_active_per_user", MAX_ACTIVE_DEFAULT))
        n = await self.db.automations.count_documents({"user_id": user_id, "active": True, "_id": {"$ne": wf_id}})
        if n >= limit:
            raise ValidationFailed([_issue("error", "too_many_active", f"you can have at most {limit} active workflows; deactivate one first")])
        res = await self.db.automations.find_one_and_update(
            {"_id": wf_id, "user_id": user_id},
            {"$set": {"active": True, "paused_reason": None, "consecutive_failures": 0, "updated_at": iso(self.clock())}}, return_document=True)
        await self._register_triggers(res)
        res = await self.get_doc(user_id, wf_id)
        return self.public(res, await self.hooks_for(res)), issues

    async def deactivate(self, user_id: str, wf_id: str, reason: Optional[str] = None) -> Optional[dict]:
        res = await self.db.automations.find_one_and_update(
            {"_id": wf_id, "user_id": user_id},
            {"$set": {"active": False, "paused_reason": reason, "next_run_at": None, "updated_at": iso(self.clock())}}, return_document=True)
        if res is None:
            return None
        await self._unregister_triggers(user_id, wf_id)
        await self.db.automation_runs.update_many({"user_id": user_id, "workflow_id": wf_id, "status": "queued", "mode": {"$in": list(AUTOMATED_MODES)}},
                                                  {"$set": {"status": "cancelled", "finished_at": self.clock()}})
        return self.public(res, await self.hooks_for(res))

    async def _pause(self, user_id: str, wf_id: str, reason: str, detail: str) -> None:
        doc = await self.get_doc(user_id, wf_id)
        if doc is None or not doc.get("active"):
            return
        await self.deactivate(user_id, wf_id, reason)
        await self.notify(user_id, "automation_paused", f"Workflow '{doc['name']}' was paused", detail[:500], self.deep_link(wf_id))

    async def on_auth_failure(self, user_id: str, conn_id: str, detail: str) -> None:
        try:
            await self.svc.store.set_status(user_id, conn_id, "needs_reauth", detail[:200])
        except Exception:
            logger.exception("could not mark connection needs_reauth")

    async def notify(self, user_id: str, kind: str, title: str, body: str = "", link: str = "", push_only: bool = False) -> dict:
        return await self.svc.notifier.push(user_id, kind, title, body, link)

    # -- triggers: registration -----------------------------------------------
    @staticmethod
    def sched_cfg(node: dict, wf: dict) -> dict:
        p = node.get("params") or {}
        return {"mode": p.get("mode") or "cron", "cron": p.get("cron"), "every": p.get("every"), "unit": p.get("unit") or "minutes",
                "at": p.get("at"), "tz": p.get("timezone") or wf.get("timezone") or "UTC"}

    @staticmethod
    def next_fire(cfg: dict, after: float, base: Optional[float] = None) -> Optional[float]:
        """First fire time strictly after ``after`` (epoch seconds), honouring the IANA zone (DST-correct for cron)."""
        mode = cfg["mode"]
        if mode == "cron":
            from croniter import croniter
            tz = get_tz(cfg["tz"])
            return croniter(str(cfg["cron"]), datetime.fromtimestamp(after, tz)).get_next(datetime).timestamp()
        if mode == "interval":
            step = int(cfg["every"]) * {"minutes": 60, "hours": 3600, "days": 86400}[cfg["unit"]]
            b = after if base is None else base
            if b > after:
                return b
            return b + (int((after - b) // step) + 1) * step
        if mode == "once":
            at = _as_dt(cfg["at"]).timestamp()
            return at if at > after else None
        return None

    async def _register_triggers(self, doc: dict) -> None:
        wf, uid, now = self.decode(doc), doc["user_id"], self.clock()
        keep: set = set()
        hook_nodes: set = set()
        for n in wf["nodes"]:
            t = n.get("type", "")
            if t == "trigger.schedule":
                cfg = self.sched_cfg(n, wf)
                sig = sha1(jdump(cfg))
                sid = f"sched:{doc['_id']}:{n['id']}"
                keep.add(sid)
                row = await self.db.trigger_state.find_one({"_id": sid, "user_id": uid})
                if row is None or row.get("sig") != sig:
                    try:
                        nxt = self.next_fire(cfg, now)
                    except Exception:
                        nxt = None
                    await self.db.trigger_state.replace_one({"_id": sid}, {"_id": sid, "user_id": uid, "workflow_id": doc["_id"], "node_id": n["id"],
                                                                           "kind": "schedule", "sig": sig, "next_run_at": nxt}, upsert=True)
            elif t in ("trigger.webhook", "trigger.form", "trigger.webhook.received"):
                hook_nodes.add(n["id"])
                await self._ensure_hook(uid, doc["_id"], n["id"], "form" if t == "trigger.form" else "webhook")
            elif t == "trigger.mcp_poll":
                p = n.get("params") or {}
                sid = f"mcpp:{doc['_id']}:{n['id']}"
                keep.add(sid)
                sig = sha1(jdump([p, (n.get("credentials") or {}).get("mcp")]))
                row = await self.db.trigger_state.find_one({"_id": sid, "user_id": uid})
                if row is None or row.get("sig") != sig:
                    await self.db.trigger_state.replace_one({"_id": sid}, {
                        "_id": sid, "user_id": uid, "workflow_id": doc["_id"], "node_id": n["id"], "kind": "mcp_poll", "sig": sig,
                        "connection_id": (n.get("credentials") or {}).get("mcp", ""), "tool": p.get("tool"), "args_json": jdump(p.get("args") or {}),
                        "key": p.get("key") or "", "interval_sec": max(60, int(p.get("interval_sec") or 60)), "emit_existing": bool(p.get("emit_existing")),
                        "seen_json": "[]", "initialized": False, "next_poll_at": now, "errors": 0}, upsert=True)
            elif t.startswith("trigger."):
                nt = self.type_for(t)
                if nt is None or not nt.connector:
                    continue
                defn = self.registry.get(nt.connector)
                spec = next((s for s in (defn.triggers if defn else []) if s.id == nt.trigger_id), None)
                if spec is None or spec.kind != "poll" or spec.poll is None:
                    continue
                cid = (n.get("credentials") or {}).get(nt.connector, "")
                cfg = n.get("params") or {}
                sid = f"poll:{uid}:{cid}:{nt.connector}.{spec.id}:{sha1(jdump(cfg))[:12]}"
                keep.add(sid)
                await self.db.trigger_state.update_one(
                    {"_id": sid}, {"$setOnInsert": {"user_id": uid, "kind": "poll", "connection_id": cid, "connector": nt.connector,
                                                    "trigger_id": spec.id, "config_json": jdump(cfg), "cursor_json": "", "errors": 0,
                                                    "interval_sec": max(60, int(spec.interval_sec or 60)), "next_poll_at": now},
                                   "$addToSet": {"workflow_ids": doc["_id"]}}, upsert=True)
        # stale rows of this workflow
        for row in await self.db.trigger_state.find({"user_id": uid, "$or": [{"workflow_id": doc["_id"]}, {"workflow_ids": doc["_id"]}]}).to_list(None):
            if row["_id"] not in keep:
                await self._drop_subscription(row, doc["_id"])
        for h in await self.db.automation_hooks.find({"user_id": uid, "workflow_id": doc["_id"], "kind": {"$in": ["webhook", "form"]}}).to_list(None):
            if h["node_id"] not in hook_nodes:
                await self.db.automation_hooks.delete_one({"_id": h["_id"]})
        await self._refresh_next_run(uid, doc["_id"])

    async def _drop_subscription(self, row: dict, wf_id: str) -> None:
        if row.get("kind") == "poll":
            ids = [w for w in row.get("workflow_ids", []) if w != wf_id]
            if ids:
                await self.db.trigger_state.update_one({"_id": row["_id"]}, {"$set": {"workflow_ids": ids}})
                return
        await self.db.trigger_state.delete_one({"_id": row["_id"]})

    async def _unregister_triggers(self, user_id: str, wf_id: str) -> None:
        for row in await self.db.trigger_state.find({"user_id": user_id, "$or": [{"workflow_id": wf_id}, {"workflow_ids": wf_id}]}).to_list(None):
            await self._drop_subscription(row, wf_id)

    async def _refresh_next_run(self, user_id: str, wf_id: str) -> None:
        rows = await self.db.trigger_state.find({"user_id": user_id, "workflow_id": wf_id, "kind": "schedule"}).to_list(None)
        times = [r["next_run_at"] for r in rows if isinstance(r.get("next_run_at"), (int, float))]
        await self.db.automations.update_one({"_id": wf_id, "user_id": user_id}, {"$set": {"next_run_at": min(times) if times else None}})

    async def _ensure_hook(self, user_id: str, wf_id: str, node_id: str, kind: str) -> dict:
        h = await self.db.automation_hooks.find_one({"user_id": user_id, "workflow_id": wf_id, "node_id": node_id, "kind": kind})
        if h is None:
            h = {"_id": secrets.token_urlsafe(24), "user_id": user_id, "workflow_id": wf_id, "node_id": node_id, "kind": kind,
                 "secret": secrets.token_hex(24), "created_at": self.clock()}
            await self.db.automation_hooks.insert_one(h)
        return h

    async def hooks_for(self, doc: dict) -> List[dict]:
        wf = self.decode(doc)
        out = []
        by_node = {n["id"]: n for n in wf["nodes"]}
        for h in await self.db.automation_hooks.find({"user_id": doc["user_id"], "workflow_id": doc["_id"], "kind": {"$in": ["webhook", "form"]}}).to_list(100):
            n = by_node.get(h["node_id"])
            if n is None:
                continue
            item = {"node_id": h["node_id"], "kind": h["kind"], "token": h["_id"],
                    "url": f"{self.base_url}/api/{'forms' if h['kind'] == 'form' else 'hooks/w'}/{h['_id']}"}
            if (n.get("params") or {}).get("hmac"):
                item.update({"hmac": True, "secret": h.get("secret"), "signature": "X-Lumia-Signature: sha256=HMAC_SHA256(secret, '<X-Lumia-Timestamp>.' + body)"})
            out.append(item)
        return out

    # -- run creation -----------------------------------------------------------
    def _snapshot(self, wf: dict, strip_pinned: bool) -> str:
        nodes = [({k: v for k, v in n.items() if k != "pinned"} if strip_pinned else n) for n in wf["nodes"]]
        return jdump({"id": wf["id"], "name": wf["name"], "timezone": wf["timezone"], "version": wf["version"], "nodes": nodes,
                      "edges": wf["edges"], "settings": wf["settings"]})

    async def enqueue(self, user_id: str, wf_id: str, *, trigger_node: str = "", items: Optional[List[dict]] = None, mode: str = "manual",
                      dedupe_key: str = "", run_at: Optional[float] = None, chain_depth: int = 0, parent_run_id: str = "",
                      retry_of: str = "", seed_steps: Optional[List[dict]] = None, ignore_quota: bool = False) -> Optional[dict]:
        await self.ensure_indexes()
        doc = await self.get_doc(user_id, wf_id)
        if doc is None:
            raise KeyError(wf_id)
        wf = self.decode(doc)
        now = self.clock()
        trigs = [n for n in wf["nodes"] if str(n.get("type", "")).startswith("trigger.")]
        node = next((n for n in trigs if n["id"] == trigger_node), None) if trigger_node else None
        if node is None:
            node = next((n for n in trigs if n["type"] == "trigger.manual"), None) or (trigs[0] if trigs else None)
        if node is None:
            raise AutomationError("the workflow has no trigger node")
        if not ignore_quota and mode != "test_node":
            day0 = datetime.fromtimestamp(now, UTC).replace(hour=0, minute=0, second=0, microsecond=0).timestamp()
            used = await self.db.automation_runs.count_documents({"user_id": user_id, "created_at": {"$gte": day0}, "mode": {"$nin": ["test_node", "sub"]}})
            limit = int(self._cfg("automation_runs_per_day", 500))
            if used >= limit:
                raise QuotaExceeded(f"daily automation run limit reached ({used}/{limit}); it resets at 00:00 UTC")
            queued = await self.db.automation_runs.count_documents({"user_id": user_id, "workflow_id": wf_id, "status": "queued"})
            if queued >= MAX_QUEUED_PER_WORKFLOW:
                raise QuotaExceeded("too many runs are queued for this workflow")
        if dedupe_key:
            try:
                await self.db.automation_events.insert_one({"_id": f"{wf_id}:{sha1(dedupe_key)}", "user_id": user_id, "workflow_id": wf_id,
                                                            "created_at": now, "expires_at": now + 14 * 86400})
            except Exception as exc:
                if _is_dup(exc):
                    return None
                raise
        items = norm_items(items if items is not None else [{"json": (node.get("params") or {}).get("sample") or {}}])
        run = {"_id": new_id("run"), "user_id": user_id, "workflow_id": wf_id, "workflow_name": wf["name"], "version": wf["version"],
               "status": "queued", "mode": mode, "run_at": run_at if run_at is not None else now, "created_at": now, "started_at": None,
               "finished_at": None, "lease_owner": None, "lease_until": None, "active_sec": 0.0, "resumes": 0, "attempts": 0,
               "snapshot_json": self._snapshot(wf, strip_pinned=mode not in ("test", "test_node")),
               "trigger_json": jdump({"node_id": node["id"], "type": node["type"], "items": items}), "waits_json": "{}", "resume_at": None,
               "chain_depth": chain_depth, "parent_run_id": parent_run_id, "retry_of": retry_of, "node_status": {}, "error_json": "",
               "cancel_requested": False}
        await self.db.automation_runs.insert_one(run)
        for s in seed_steps or []:
            s = {**s, "_id": f"{run['_id']}:{s['node_id']}", "run_id": run["_id"], "seeded_from": retry_of}
            await self.db.automation_run_steps.insert_one(s)
            await self.db.automation_runs.update_one({"_id": run["_id"]}, {"$set": {f"node_status.{s['node_id']}": {
                "status": s["status"], "attempts": s.get("attempts", 1), "counts": s.get("counts", []), "seeded": True}}})
        return run

    # -- claiming + executing ---------------------------------------------------
    async def process_next(self, owner: str = "") -> bool:
        """Claim one due queued run (atomic lease) and execute it. Returns False when nothing was runnable."""
        owner = owner or self.owner
        now = self.clock()
        cands = await self.db.automation_runs.find({"status": "queued", "run_at": {"$lte": now}}).sort("run_at", 1).to_list(25)
        for c in cands:
            snap_settings = (_json_or(c.get("snapshot_json"), {}).get("settings") or {})
            if c.get("mode") not in ("test", "test_node", "sub"):
                cap = int(snap_settings.get("max_concurrency") or 1)
                if await self.db.automation_runs.count_documents({"workflow_id": c["workflow_id"], "status": "running"}) >= cap:
                    continue
                if await self.db.automation_runs.count_documents({"user_id": c["user_id"], "status": "running"}) >= USER_MAX_RUNNING:
                    continue
            run = await self._claim(c["_id"], owner)
            if run is not None:
                await self._execute_guarded(run, owner)
                return True
        return False

    async def _claim(self, run_id: str, owner: str) -> Optional[dict]:
        return await self._claim2(run_id, owner, self.clock())

    async def _claim2(self, run_id: str, owner: str, now: float) -> Optional[dict]:
        cur = await self.db.automation_runs.find_one({"_id": run_id})
        if cur is None:
            return None
        return await self.db.automation_runs.find_one_and_update(
            {"_id": run_id, "status": "queued"},
            {"$set": {"status": "running", "lease_owner": owner, "lease_until": now + self.lease_sec, "seg_started": now,
                      "started_at": cur.get("started_at") or now}, "$inc": {"attempts": 1}}, return_document=True)

    async def _execute_guarded(self, run: dict, owner: str) -> None:
        task = asyncio.ensure_future(self._execute(run, owner))
        self._tasks[run["_id"]] = task
        try:
            await task
        except asyncio.CancelledError:
            if not task.done():
                task.cancel()
                await asyncio.gather(task, return_exceptions=True)
                raise
            if run["_id"] not in self._cancelled and run["_id"] not in self._lost:
                raise
        finally:
            self._tasks.pop(run["_id"], None)
            self._cancelled.discard(run["_id"])
            self._lost.discard(run["_id"])

    async def _heartbeat(self, run_id: str, owner: str) -> None:
        while True:
            await self._sleep(max(1.0, self.lease_sec / 3))
            res = await self.db.automation_runs.update_one({"_id": run_id, "lease_owner": owner, "status": "running"},
                                                           {"$set": {"lease_until": self.clock() + self.lease_sec}})
            if not res.matched_count:
                self._lost.add(run_id)
                t = self._tasks.get(run_id)
                if t is not None:
                    t.cancel()
                return

    async def _is_cancelled(self, run_id: str) -> bool:
        d = await self.db.automation_runs.find_one({"_id": run_id}, {"status": 1, "cancel_requested": 1})
        return bool(d) and (d.get("status") == "cancelled" or bool(d.get("cancel_requested")))

    async def _load_state(self, run: dict, graph: Graph) -> RunState:
        trig = _json_or(run.get("trigger_json"), {})
        st = RunState(trigger_node=trig.get("node_id", ""), trigger_items=norm_items(trig.get("items")),
                      names={i: n.get("name", i) for i, n in graph.nodes.items()})
        st.waits = _json_or(run.get("waits_json"), {})
        for s in await self.db.automation_run_steps.find({"run_id": run["_id"], "user_id": run["user_id"]}).to_list(None):
            if s["status"] in ("success", "skipped"):
                st.status[s["node_id"]] = s["status"]
                st.outputs[s["node_id"]] = await self._step_ports(s)
        st.version = len(st.outputs) + 1
        return st

    async def _step_ports(self, step: dict) -> List[List[dict]]:
        if step.get("blob_id"):
            b = await self.db.automation_blobs.find_one({"_id": step["blob_id"], "user_id": step["user_id"]})
            if b is None:
                raise AutomationError("an upstream output expired (kept for 7 days); run again from the start")
            return _json_or(b.get("data"), [])
        return _json_or(step.get("output_json"), [])

    async def _wait_ready(self, run: dict, nid: str, cond: dict) -> Tuple[bool, Optional[dict]]:
        now = self.clock()
        t = cond.get("type")
        if t == "time":
            return now >= cond.get("at", 0), {}
        if t == "approval":
            broker = getattr(self.ctx, "approvals", None)
            doc = await broker.get(cond["approval_id"]) if broker is not None and hasattr(broker, "get") else None
            status = (doc or {}).get("status", "expired")
            if status != "pending":
                return True, {"status": status}
            if now >= cond.get("deadline", 1e18) or ((doc or {}).get("expires_at") or 1e18) <= time.time():  # the broker stamps wall-clock time
                return True, {"status": "expired"}
            return False, None
        if t == "webhook":
            s = await self.db.automation_run_steps.find_one({"_id": f"{run['_id']}:{nid}", "user_id": run["user_id"]})
            if s and s.get("resume_data_json"):
                return True, {"payload": _json_or(s["resume_data_json"], None)}
            if now >= cond.get("deadline", 1e18):
                return True, {"timeout": True}
            return False, None
        return True, {}

    async def _execute(self, run: dict, owner: str) -> None:
        run_id, uid = run["_id"], run["user_id"]
        snap = _json_or(run.get("snapshot_json"), {})
        graph = Graph(snap, self.type_for)
        hb = asyncio.ensure_future(self._heartbeat(run_id, owner)) if self.heartbeat else None
        seg_start = self.clock()
        try:
            st = await self._load_state(run, graph)
            sem = asyncio.Semaphore(RUN_CONCURRENCY)
            budget = float((snap.get("settings") or {}).get("timeout_sec") or 900)
            used0 = float(run.get("active_sec") or 0)

            async def one(nid: str, inputs: List[List[dict]]) -> None:
                async with sem:
                    await self._run_node(run, st, graph, nid, inputs)

            while True:
                if await self._is_cancelled(run_id):
                    await self._finish(run, graph, st, "cancelled")
                    return
                used = used0 + (self.clock() - seg_start)
                if used > budget:
                    st.failed = {"node_id": "", "node_name": "", "error": {"kind": "timeout", "message": f"run exceeded its {budget:g}s time limit"}}
                    break
                ready: Dict[str, dict] = {}
                for nid, cond in list(st.waits.items()):
                    ok, data = await self._wait_ready(run, nid, cond)
                    if ok:
                        ready[nid] = data or {}
                        st.resume_data[nid] = data or {}
                to_skip, to_run = self._plan(graph, st, ready)
                for nid in to_skip:
                    await self._skip_node(run, st, graph, nid)
                if st.stopped is not None:
                    break
                if not to_run and not to_skip:
                    break
                if to_run:
                    await asyncio.gather(*[one(nid, inp) for nid, inp in to_run])
                if st.failed or st.stopped is not None:
                    break
            if st.failed:
                await self._finish(run, graph, st, "error", st.failed)
            elif st.waits and st.stopped is None:
                await self._park(run, st, used0 + (self.clock() - seg_start), owner)
            else:
                await self._finish(run, graph, st, "success")
        except asyncio.CancelledError:
            if run_id in self._cancelled:
                await self._finish(run, graph, RunState(), "cancelled")
                return
            raise
        except (KeyboardInterrupt, SystemExit):
            raise
        except Exception as exc:
            logger.exception("run %s crashed", run_id)
            await self._finish(run, graph, RunState(), "error", {"node_id": "", "node_name": "", "error": {"kind": "internal", "message": f"{type(exc).__name__}: {exc}"[:500]}})
        finally:
            if hb is not None:
                hb.cancel()
                await asyncio.gather(hb, return_exceptions=True)

    def _plan(self, graph: Graph, st: RunState, ready_waits: Dict[str, dict]) -> Tuple[List[str], List[Tuple[str, List[List[dict]]]]]:
        skip: List[str] = []
        run: List[Tuple[str, List[List[dict]]]] = []
        for nid in graph.order:
            if nid in st.status:
                continue
            node, nt = graph.nodes[nid], graph.types[nid]
            if nid in st.waits:
                if nid in ready_waits:
                    run.append((nid, self._inputs(graph, st, nid)))
                continue
            is_trig = bool(nt and nt.trigger) or str(node.get("type", "")).startswith("trigger.")
            if is_trig:
                if nid == st.trigger_node:
                    run.append((nid, [st.trigger_items]))
                else:
                    skip.append(nid)
                continue
            preds = graph.preds[nid]
            if not preds:
                skip.append(nid)
                continue
            if any(p not in st.status for p, _ in preds):
                continue  # an input is still pending (running, waiting, retrying)
            inputs = self._inputs(graph, st, nid)
            if not any(inputs) and not node.get("always_output"):
                skip.append(nid)
            else:
                run.append((nid, inputs))
        return skip, run

    @staticmethod
    def _inputs(graph: Graph, st: RunState, nid: str) -> List[List[dict]]:
        out = []
        for src, port in graph.preds[nid]:
            ports = st.outputs.get(src) if st.status.get(src) == "success" else None
            out.append(list(ports[port]) if ports and port < len(ports) else [])
        return out

    async def _save_step(self, run: dict, node: dict, status: str, **fields: Any) -> None:
        doc = {"user_id": run["user_id"], "run_id": run["_id"], "workflow_id": run["workflow_id"], "node_id": node["id"],
               "node_name": node.get("name", ""), "type": node.get("type", ""), "status": status, **fields}
        await self.db.automation_run_steps.update_one({"_id": f"{run['_id']}:{node['id']}"}, {"$set": doc}, upsert=True)
        ns = {"status": status, "attempts": fields.get("attempts", 1)}
        for k in ("counts", "started_at", "finished_at"):
            if k in fields:
                ns[k] = fields[k]
        if fields.get("error_json"):
            ns["error"] = _json_or(fields["error_json"], {})
        await self.db.automation_runs.update_one({"_id": run["_id"]}, {"$set": {f"node_status.{node['id']}": ns}})

    async def _store_output(self, run: dict, node: dict, ports: List[List[dict]]) -> dict:
        raw = jdump(ports)
        counts = [len(p) for p in ports]
        if len(raw.encode()) <= MAX_STEP_OUTPUT:
            return {"output_json": raw, "counts": counts, "output_truncated": False, "blob_id": ""}
        if len(raw.encode()) > MAX_BLOB_BYTES:
            raise NodeError("bad_request", f"node output is larger than {MAX_BLOB_BYTES // 1048576} MB; limit the items it returns", retryable=False)
        bid = new_id("blob")
        await self.db.automation_blobs.insert_one({"_id": bid, "user_id": run["user_id"], "run_id": run["_id"], "data": raw,
                                                   "expires_at": self.clock() + BLOB_TTL_SEC})
        preview = [[{"json": {"_truncated": f"output of {len(raw)} bytes truncated for display; full data kept for 7 days",
                              "items": len(p), "preview": jdump(p)[:2000]}}] for p in ports]
        return {"output_json": jdump(preview), "counts": counts, "output_truncated": True, "blob_id": bid}

    async def _skip_node(self, run: dict, st: RunState, graph: Graph, nid: str) -> None:
        node, nt = graph.nodes[nid], graph.types[nid]
        n_ports = (len(nt.labels(node.get("params"))) if nt else 1) + 1
        st.outputs[nid] = [[] for _ in range(n_ports)]
        st.status[nid] = "skipped"
        st.version += 1
        now = self.clock()
        await self._save_step(run, node, "skipped", attempts=0, started_at=now, finished_at=now, duration_ms=0, counts=[0] * n_ports,
                              output_json=jdump(st.outputs[nid]), blob_id="")

    def _make_ports(self, nt: NodeType, node: dict, res: Any) -> List[List[dict]]:
        labels = nt.labels(node.get("params"))
        ports = [norm_items(p) for p in res] if isinstance(res, Ports) else [norm_items(res)]
        ports = (ports + [[] for _ in range(len(labels))])[:len(labels)]
        ports.append([])  # error output
        if sum(len(p) for p in ports) > MAX_ITEMS:
            raise NodeError("bad_request", f"a node can output at most {MAX_ITEMS} items", retryable=False)
        return ports

    async def _invoke(self, nc: NodeCtx, nt: NodeType, node: dict, items: List[dict]) -> Any:
        if node.get("disabled"):
            return items
        if nc.mode in ("test", "test_node") and node.get("pinned") and not nt.trigger and nc.mode != "test_node_self":
            return node["pinned"]
        if nt.handler is None:
            raise NodeError("bad_request", f"node type {nt.type} cannot run", retryable=False)
        params = node.get("params") or {}
        if nt.per_item:
            use = items[:1] if node.get("mode") == "once" else items
            out: List[dict] = []
            for i, it in enumerate(use):
                p = nc.render(params, it, i)
                out.extend(norm_items(await nt.handler(nc, it, p, i)))
            return out
        return await nt.handler(nc, items, params)

    async def _run_node(self, run: dict, st: RunState, graph: Graph, nid: str, inputs: List[List[dict]], items_override: Optional[List[dict]] = None) -> dict:
        node, nt = graph.nodes[nid], graph.types[nid]
        items = items_override if items_override is not None else [i for lst in inputs for i in lst]
        if not items and node.get("always_output") and not (nt and nt.trigger):
            items = [{"json": {}}]
        cond = st.waits.get(nid)
        resumed = bool(cond) and not cond.get("retry")
        prev = await self.db.automation_run_steps.find_one({"_id": f"{run['_id']}:{nid}", "user_id": run["user_id"]})
        attempt = int((prev or {}).get("attempts", 0)) + (0 if resumed else 1)
        started = (prev or {}).get("started_at") or self.clock()
        await self._save_step(run, node, "running", attempts=attempt, started_at=started, finished_at=None,
                              input_json=jdump(items)[:65536], wait_json="")
        if nt is None:
            err = NodeError("bad_request", f"unknown node type {node.get('type')!r}", retryable=False)
            return await self._node_failed(run, st, graph, node, nt, err, attempt, started, [])
        nc = NodeCtx(self, run, st, graph, node, nt, inputs, items, attempt)
        nc.resumed, nc.resume_data = resumed, st.resume_data.get(nid)
        timeout = float(node.get("timeout_sec") or nt.timeout or 0) or None
        t0 = self.clock()
        try:
            res = await asyncio.wait_for(self._invoke(nc, nt, node, items), timeout)
            ports = self._make_ports(nt, node, res)
            stored = await self._store_output(run, node, ports)
        except StopRun as s:
            st.stopped = str(s) or "stopped"
            ports = [[] for _ in range(len(nt.labels(node.get("params"))) + 1)]
            stored = await self._store_output(run, node, ports)
            nc.log(f"stopped: {s}")
        except WaitRequest as w:
            if run.get("mode") == "test_node":
                nc.log(f"would pause here ({w.cond.get('type')}); passing items through")
                ports = self._make_ports(nt, node, items)
                stored = await self._store_output(run, node, ports)
            else:
                st.waits[nid] = w.cond
                await self._save_step(run, node, "waiting", attempts=attempt, started_at=started, finished_at=None, wait_json=jdump(w.cond),
                                      logs=nc.logs)
                return {"status": "waiting"}
        except asyncio.TimeoutError:
            return await self._node_failed(run, st, graph, node, nt, NodeError("timeout", f"timed out after {timeout:g}s"), attempt, started, nc.logs)
        except NodeError as err:
            return await self._node_failed(run, st, graph, node, nt, err, attempt, started, nc.logs)
        except ConnectorError as exc:
            return await self._node_failed(run, st, graph, node, nt, _node_error_from_connector(exc), attempt, started, nc.logs)
        except ExpressionError as exc:
            return await self._node_failed(run, st, graph, node, nt, NodeError("expression", str(exc), retryable=False), attempt, started, nc.logs)
        except Exception as exc:
            from llm.client_factory import LlmError
            if isinstance(exc, LlmError):
                kind = {"overloaded": "upstream"}.get(exc.kind, exc.kind)
                err = NodeError(kind, str(exc), retry_after=exc.retry_after, retryable=exc.retryable)
            else:
                logger.exception("node %s crashed", nid)
                err = NodeError("internal", f"{type(exc).__name__}: {exc}"[:500], retryable=False)
            return await self._node_failed(run, st, graph, node, nt, err, attempt, started, nc.logs)
        now = self.clock()
        st.waits.pop(nid, None)
        st.resume_data.pop(nid, None)
        st.outputs[nid] = ports
        st.status[nid] = "success"
        st.version += 1
        await self._save_step(run, node, "success", attempts=attempt, started_at=started, finished_at=now, duration_ms=int((now - t0) * 1000),
                              logs=nc.logs, error_json="", wait_json="", **stored)
        return {"status": "success", "ports": ports}

    async def _node_failed(self, run: dict, st: RunState, graph: Graph, node: dict, nt: Optional[NodeType], err: NodeError, attempt: int,
                           started: float, logs: List[str]) -> dict:
        nid, now = node["id"], self.clock()
        cfg = {**((nt.retry if nt else None) or {"max": 0, "backoff": "exponential", "base_sec": 5}), **(node.get("retry") or {})}
        if err.retryable and attempt <= int(cfg.get("max", 0)) and run.get("mode") != "test_node":
            base = float(cfg.get("base_sec", 5))
            delay = base * (2 ** (attempt - 1)) if cfg.get("backoff", "exponential") == "exponential" else base
            delay = min(max(delay, err.retry_after or 0.0), 3600.0)
            st.waits[nid] = {"type": "time", "at": now + delay, "retry": True}
            await self._save_step(run, node, "retrying", attempts=attempt, started_at=started, finished_at=None, error_json=jdump(err.to_dict()),
                                  wait_json=jdump(st.waits[nid]), logs=logs)
            return {"status": "retrying"}
        st.waits.pop(nid, None)
        if err.kind == "auth":
            await self._pause(run["user_id"], run["workflow_id"], "auth", f"{node.get('name')}: {err}") if run.get("mode") in AUTOMATED_MODES else None
        mode = node.get("on_error", "stop")
        n_out = len(nt.labels(node.get("params"))) if nt else 1
        if mode in ("continue", "branch") and err.kind not in ("quota",):
            ports: List[List[dict]] = [[] for _ in range(n_out + 1)]
            ej = {"error": err.to_dict(), "node": node.get("name")}
            ports[0 if mode == "continue" else n_out] = [{"json": ej}]
            stored = await self._store_output(run, node, ports)
            st.outputs[nid], st.status[nid] = ports, "success"
            st.version += 1
            await self._save_step(run, node, "success", attempts=attempt, started_at=started, finished_at=now, error_json=jdump(err.to_dict()),
                                  handled_error=True, logs=logs, **stored)
            return {"status": "handled"}
        await self._save_step(run, node, "error", attempts=attempt, started_at=started, finished_at=now, error_json=jdump(err.to_dict()), logs=logs)
        st.failed = {"node_id": nid, "node_name": node.get("name", nid), "error": err.to_dict()}
        return {"status": "error"}

    async def _park(self, run: dict, st: RunState, active_sec: float, owner: str) -> None:
        times = [c.get("at") or c.get("deadline") for c in st.waits.values() if (c.get("at") or c.get("deadline")) is not None]
        await self.db.automation_runs.update_one(
            {"_id": run["_id"], "lease_owner": owner},
            {"$set": {"status": "waiting", "waits_json": jdump(st.waits), "resume_at": min(times) if times else None,
                      "has_external_wait": any(c.get("type") in ("approval", "webhook") for c in st.waits.values()),
                      "lease_owner": None, "lease_until": None, "active_sec": active_sec}})

    async def _finish(self, run: dict, graph: Graph, st: RunState, status: str, failure: Optional[dict] = None) -> None:
        now = self.clock()
        result = None
        if status == "success":
            leaves = []
            for nid in graph.leaves():
                if st.status.get(nid) == "success" and st.outputs.get(nid):
                    leaves.extend(st.outputs[nid][0])
            result = jdump(leaves)[:MAX_STEP_OUTPUT] if len(jdump(leaves)) <= MAX_STEP_OUTPUT else jdump(leaves[:50])
        upd: Dict[str, Any] = {"status": status, "finished_at": now, "lease_owner": None, "lease_until": None, "waits_json": "{}",
                               "resume_at": None, "has_external_wait": False}
        if failure:
            upd["error_json"] = jdump({"node_id": failure.get("node_id"), "node_name": failure.get("node_name"), **failure.get("error", {})})
        if result is not None:
            upd["result_json"] = result
        if st.stopped:
            upd["stopped_message"] = st.stopped
        if status == "cancelled":
            await self._expire_approvals(run, st)
        res = await self.db.automation_runs.find_one_and_update(
            {"_id": run["_id"], "status": {"$in": ["running", "cancelled"] if status == "cancelled" else ["running"]}}, {"$set": upd}, return_document=True)
        if res is None:
            return
        await self._after_finish(res, graph.snap, failure)

    async def _expire_approvals(self, run: dict, st: RunState) -> None:
        for cond in st.waits.values():
            if cond.get("type") == "approval":
                await self.db.approvals.update_one({"_id": cond["approval_id"], "status": "pending"}, {"$set": {"status": "expired", "decided_at": self.clock()}})

    async def _after_finish(self, run: dict, snap: dict, failure: Optional[dict]) -> None:
        uid, wf_id, status, mode = run["user_id"], run["workflow_id"], run["status"], run.get("mode", "")
        counted = mode not in ("test", "test_node") and status in ("success", "error")
        if mode == "test_node":
            return
        try:
            if counted:
                upd: Dict[str, Any] = {"$set": {"stats.last_run": {"id": run["_id"], "status": status, "at": iso(run["finished_at"])}},
                                       "$inc": {"stats.runs": 1, **({"stats.success": 1} if status == "success" else {})},
                                       "$push": {"recent": {"$each": ["s" if status == "success" else "e"], "$slice": -20}}}
                if status == "success":
                    upd["$set"]["consecutive_failures"] = 0
                else:
                    upd["$inc"]["consecutive_failures"] = 1
                doc = await self.db.automations.find_one_and_update({"_id": wf_id, "user_id": uid}, upd, return_document=True)
                if doc is not None and status == "error" and mode in AUTOMATED_MODES and doc.get("consecutive_failures", 0) >= self.circuit_threshold and doc.get("active"):
                    await self.deactivate(uid, wf_id, "circuit_breaker")
                    await self.notify(uid, "automation_paused", f"Workflow '{doc['name']}' was paused",
                                      f"It failed {doc['consecutive_failures']} times in a row. Fix it, then activate it again.", self.deep_link(wf_id, run["_id"], (failure or {}).get("node_id", "")))
            if status == "error" and mode in AUTOMATED_MODES and (snap.get("settings") or {}).get("on_error", "notify") != "ignore":
                f = failure or {}
                err = f.get("error", {})
                await self.notify(uid, "automation_failed", f"Workflow '{snap.get('name')}' failed" + (f" at '{f.get('node_name')}'" if f.get("node_name") else ""),
                                  f"{err.get('kind', 'error')}: {err.get('message', '')}"[:500], self.deep_link(wf_id, run["_id"], f.get("node_id", "")))
            if status == "error":
                ew = (snap.get("settings") or {}).get("error_workflow")
                if ew and run.get("chain_depth", 0) < 3 and ew != wf_id:
                    await self.enqueue(uid, ew, items=[{"json": {"run": {"id": run["_id"], "workflow_id": wf_id, "workflow_name": snap.get("name")},
                                                                 "node": {"id": (failure or {}).get("node_id"), "name": (failure or {}).get("node_name")},
                                                                 "error": (failure or {}).get("error", {})}}],
                                       mode="error_workflow", dedupe_key=f"err:{run['_id']}", chain_depth=run.get("chain_depth", 0) + 1)
            if status in ("success", "error") and mode != "test" and run.get("chain_depth", 0) < 5:
                await self._fire_chain(run, snap)
        except Exception:
            logger.exception("post-run bookkeeping failed for %s", run["_id"])

    async def _fire_chain(self, run: dict, snap: dict) -> None:
        for doc in await self.db.automations.find({"user_id": run["user_id"], "active": True, "body_json": {"$regex": "trigger\\.automation_finished"}}).to_list(100):
            wf = self.decode(doc)
            for n in wf["nodes"]:
                p = n.get("params") or {}
                if n.get("type") == "trigger.automation_finished" and p.get("workflow_id") == run["workflow_id"] and doc["_id"] != run["workflow_id"]:
                    want = p.get("status") or "success"
                    if want in ("any", run["status"]):
                        try:
                            await self.enqueue(run["user_id"], doc["_id"], trigger_node=n["id"], mode="chain", dedupe_key=f"chain:{n['id']}:{run['_id']}",
                                               chain_depth=run.get("chain_depth", 0) + 1,
                                               items=[{"json": {"run_id": run["_id"], "workflow_id": run["workflow_id"], "workflow_name": snap.get("name"),
                                                                "status": run["status"], "result": _json_or(run.get("result_json"), None)}}])
                        except (QuotaExceeded, AutomationError):
                            pass

    # -- housekeeping ----------------------------------------------------------
    async def requeue_expired(self) -> int:
        """Runs whose lease expired (worker crash/kill) go back to the queue and resume from the last completed node."""
        now = self.clock()
        n = 0
        for r in await self.db.automation_runs.find({"status": "running", "lease_until": {"$lt": now}}).to_list(200):
            if r.get("resumes", 0) >= MAX_RESUMES:
                res = await self.db.automation_runs.find_one_and_update(
                    {"_id": r["_id"], "status": "running", "lease_until": {"$lt": now}},
                    {"$set": {"status": "error", "finished_at": now, "lease_owner": None, "lease_until": None,
                              "error_json": jdump({"kind": "internal", "message": "the run was interrupted too many times"})}}, return_document=True)
                if res is not None:
                    await self._after_finish(res, _json_or(res.get("snapshot_json"), {}), {"node_id": "", "node_name": "", "error": {"kind": "internal", "message": "interrupted too many times"}})
                continue
            res = await self.db.automation_runs.update_one(
                {"_id": r["_id"], "status": "running", "lease_until": {"$lt": now}},
                {"$set": {"status": "queued", "lease_owner": None, "lease_until": None, "run_at": now,
                          "active_sec": float(r.get("active_sec") or 0) + max(0.0, float(r.get("lease_until") or now) - float(r.get("seg_started") or now))},
                 "$inc": {"resumes": 1}})
            n += res.modified_count if hasattr(res, "modified_count") else 1
        return n

    async def resume_tick(self) -> int:
        """Re-queue waiting runs whose time, approval or webhook condition is met."""
        now = self.clock()
        n = 0
        for r in await self.db.automation_runs.find({"status": "waiting"}).to_list(500):
            ready = False
            for nid, cond in _json_or(r.get("waits_json"), {}).items():
                if cond.get("type") == "time" and now >= cond.get("at", 0):
                    ready = True
                elif cond.get("type") in ("approval", "webhook"):
                    ok, _ = await self._wait_ready(r, nid, cond)
                    ready = ready or ok
            if ready:
                res = await self.db.automation_runs.update_one({"_id": r["_id"], "status": "waiting"}, {"$set": {"status": "queued", "run_at": now}})
                n += 1 if res.matched_count else 0
        return n

    async def cleanup(self) -> dict:
        now = self.clock()
        days = int(self._cfg("automation_run_retention_days", 30))
        cutoff = now - days * 86400
        old = await self.db.automation_runs.find({"status": {"$in": list(TERMINAL)}, "finished_at": {"$lt": cutoff}}, {"_id": 1}).to_list(None)
        ids = [r["_id"] for r in old]
        for wf_id in await self.db.automation_runs.distinct("workflow_id"):
            rows = await self.db.automation_runs.find({"workflow_id": wf_id, "status": {"$in": list(TERMINAL)}}, {"_id": 1}).sort("created_at", -1).to_list(None)
            ids += [r["_id"] for r in rows[500:]]
        ids = list(dict.fromkeys(ids))
        if ids:
            await self.db.automation_runs.delete_many({"_id": {"$in": ids}})
            await self.db.automation_run_steps.delete_many({"run_id": {"$in": ids}})
            await self.db.automation_effects.delete_many({"run_id": {"$in": ids}})
            await self.db.automation_blobs.delete_many({"run_id": {"$in": ids}})
        b = await self.db.automation_blobs.delete_many({"expires_at": {"$lt": now}})
        e = await self.db.automation_events.delete_many({"expires_at": {"$lt": now}})
        d = await self.db.automation_dedupe.delete_many({"expires_at": {"$lt": now}})
        return {"runs": len(ids), "blobs": getattr(b, "deleted_count", 0), "events": getattr(e, "deleted_count", 0), "dedupe": getattr(d, "deleted_count", 0)}

    # -- scheduler ---------------------------------------------------------------
    async def scheduler_tick(self) -> int:
        """Fire due schedule triggers (atomic ``next_run_at`` bump claims each fire; safe with several instances)."""
        now = self.clock()
        fired = 0
        for row in await self.db.trigger_state.find({"kind": "schedule", "next_run_at": {"$lte": now}}).to_list(500):
            doc = await self.get_doc(row["user_id"], row["workflow_id"])
            wf = self.decode(doc) if doc else None
            node = next((n for n in (wf or {}).get("nodes", []) if n["id"] == row["node_id"]), None)
            if doc is None or not doc.get("active") or node is None:
                await self.db.trigger_state.delete_one({"_id": row["_id"]})
                continue
            cfg = self.sched_cfg(node, wf)
            old = row["next_run_at"]
            try:
                new = self.next_fire(cfg, now, base=old)
            except Exception:
                new = None
            claimed = await self.db.trigger_state.find_one_and_update({"_id": row["_id"], "next_run_at": old},
                                                                      {"$set": {"next_run_at": new, "last_fire_at": now}}, return_document=True)
            if claimed is None:
                continue
            late = now - old
            policy = (wf["settings"] or {}).get("misfire", "run_once")
            if late > MISFIRE_GRACE_SEC and policy == "skip":
                await self._refresh_next_run(row["user_id"], row["workflow_id"])
                continue
            try:
                run = await self.enqueue(row["user_id"], row["workflow_id"], trigger_node=row["node_id"], mode="schedule",
                                         dedupe_key=f"sched:{row['node_id']}:{int(old)}",
                                         items=[{"json": {"scheduled_for": iso(old), "fired_at": iso(now), "timezone": cfg["tz"], "missed": late > MISFIRE_GRACE_SEC}}])
                fired += 1 if run else 0
            except QuotaExceeded as exc:
                logger.info("schedule skipped: %s", exc)
            except Exception:
                logger.exception("schedule fire failed")
            await self._refresh_next_run(row["user_id"], row["workflow_id"])
        return fired

    # -- pollers -----------------------------------------------------------------
    @staticmethod
    def event_key(ev: Any) -> str:
        if isinstance(ev, dict):
            for k in ("dedupe_key", "id", "event_id", "message_id"):
                if ev.get(k) not in (None, ""):
                    return str(ev[k])
        return sha1(jdump(ev))

    async def poll_tick(self, limit: int = 50) -> int:
        now = self.clock()
        n = 0
        rows = await self.db.trigger_state.find({"kind": {"$in": ["poll", "mcp_poll"]}, "next_poll_at": {"$lte": now}}).to_list(limit)
        for row in rows:
            claimed = await self.db.trigger_state.find_one_and_update(
                {"_id": row["_id"], "next_poll_at": row["next_poll_at"]},
                {"$set": {"next_poll_at": now + min(row["interval_sec"] * (2 ** min(row.get("errors", 0), 4)), 900)}}, return_document=True)
            if claimed is None:
                continue
            try:
                n += await (self._poll_mcp(claimed) if claimed["kind"] == "mcp_poll" else self._poll_row(claimed))
            except Exception as exc:
                logger.warning("poll %s failed: %s", row["_id"], exc)
                await self.db.trigger_state.update_one({"_id": row["_id"]}, {"$inc": {"errors": 1}})
        return n

    async def poll_now(self, user_id: str, connection_id: str, trigger_id: str = "") -> int:
        """Poll a connection immediately (Gmail Pub/Sub push)."""
        n = 0
        q: Dict[str, Any] = {"user_id": user_id, "kind": "poll", "connection_id": connection_id}
        if trigger_id:
            q["trigger_id"] = trigger_id
        for row in await self.db.trigger_state.find(q).to_list(20):
            try:
                n += await self._poll_row(row)
            except Exception:
                logger.exception("immediate poll failed")
        return n

    async def _poll_row(self, row: dict) -> int:
        uid = row["user_id"]
        defn = self.registry.get(row["connector"])
        spec = next((s for s in (defn.triggers if defn else []) if s.id == row["trigger_id"]), None)
        subs = [w for w in row.get("workflow_ids", [])]
        if spec is None or spec.poll is None or not subs:
            await self.db.trigger_state.delete_one({"_id": row["_id"]})
            return 0
        conn = await self.svc.store.get(uid, row["connection_id"]) if row.get("connection_id") else None
        if conn is None or conn.status != "active":
            await self.db.trigger_state.update_one({"_id": row["_id"]}, {"$inc": {"errors": 1}})
            return 0
        cfg = _json_or(row.get("config_json"), {})
        cursor = {**(_json_or(row.get("cursor_json"), {}) or {}), **{k: v for k, v in cfg.items() if v not in (None, "")}}
        ctx = self.svc._ctx(conn, defn, "automation")
        ctx.tool_ctx = {"config": cfg}
        try:
            events, new_cursor = await spec.poll(conn, cursor, ctx)
        except ConnectorError as exc:
            if exc.kind == "auth":
                await self.on_auth_failure(uid, conn.id, str(exc))
            await self.db.trigger_state.update_one({"_id": row["_id"]}, {"$inc": {"errors": 1}})
            return 0
        await self.db.trigger_state.update_one({"_id": row["_id"]}, {"$set": {"cursor_json": jdump(new_cursor), "errors": 0}})
        ntype = f"trigger.{row['connector']}.{spec.id}"
        fired = 0
        for wf_id in subs:
            doc = await self.get_doc(uid, wf_id)
            if doc is None or not doc.get("active"):
                continue
            wf = self.decode(doc)
            for n in wf["nodes"]:
                if n.get("type") != ntype or (n.get("credentials") or {}).get(row["connector"], "") != row.get("connection_id"):
                    continue
                if sha1(jdump(n.get("params") or {}))[:12] != row["_id"].rsplit(":", 1)[-1]:
                    continue
                for ev in events or []:
                    try:
                        r = await self.enqueue(uid, wf_id, trigger_node=n["id"], mode="poll", dedupe_key=f"poll:{n['id']}:{self.event_key(ev)}", items=[to_item(ev)])
                        fired += 1 if r else 0
                    except QuotaExceeded:
                        break
        return fired

    async def _poll_mcp(self, row: dict) -> int:
        uid = row["user_id"]
        doc = await self.get_doc(uid, row["workflow_id"])
        if doc is None or not doc.get("active"):
            await self.db.trigger_state.delete_one({"_id": row["_id"]})
            return 0
        try:
            res = await self.svc.call(uid, "mcp", row["tool"], _json_or(row.get("args_json"), {}), connection_id=row.get("connection_id", ""),
                                      source="automation")
        except ConnectorError as exc:
            if exc.kind == "auth" and row.get("connection_id"):
                await self.on_auth_failure(uid, row["connection_id"], str(exc))
            await self.db.trigger_state.update_one({"_id": row["_id"]}, {"$inc": {"errors": 1}})
            return 0
        lst = res.get("items") if isinstance(res, dict) and isinstance(res.get("items"), list) else (res if isinstance(res, list) else [res])
        seen = _json_or(row.get("seen_json"), [])
        new = []
        for it in lst:
            key = sha1(jdump(_dig(it, row["key"]) if row.get("key") and isinstance(it, dict) else it))
            if key not in seen:
                seen.append(key)
                new.append(it)
        await self.db.trigger_state.update_one({"_id": row["_id"]}, {"$set": {"seen_json": jdump(seen[-2000:]), "initialized": True, "errors": 0}})
        if not row.get("initialized") and not row.get("emit_existing"):
            return 0
        fired = 0
        for it in new:
            r = await self.enqueue(uid, row["workflow_id"], trigger_node=row["node_id"], mode="poll",
                                   dedupe_key=f"mcp:{row['node_id']}:{self.event_key(it)}", items=[to_item(it)])
            fired += 1 if r else 0
        return fired

    async def dispatch_event(self, user_id: str, connector: str, trigger_id: str, event: Any, connection_id: str = "", dedupe_key: str = "") -> int:
        """Push-style connector trigger (Telegram message, Notion webhook...): fan out to matching active workflows."""
        ntype = f"trigger.{connector}.{trigger_id}"
        key = dedupe_key or self.event_key(event)
        fired = 0
        for doc in await self.db.automations.find({"user_id": user_id, "active": True, "body_json": {"$regex": re.escape(ntype)}}).to_list(200):
            wf = self.decode(doc)
            for n in wf["nodes"]:
                if n.get("type") != ntype:
                    continue
                want = (n.get("credentials") or {}).get(connector)
                if want and connection_id and want != connection_id:
                    continue
                try:
                    r = await self.enqueue(user_id, doc["_id"], trigger_node=n["id"], mode="event", dedupe_key=f"trg:{n['id']}:{key}", items=[to_item(event)])
                    fired += 1 if r else 0
                except QuotaExceeded:
                    pass
        return fired

    # -- public hooks ----------------------------------------------------------------
    def _rate_ok(self, token: str) -> bool:
        now = time.monotonic()
        hits = [t for t in self._hook_hits.get(token, []) if now - t < 60]
        limit = int(self._cfg("automation_webhook_per_min", WEBHOOK_PER_MIN))
        if len(hits) >= limit:
            self._hook_hits[token] = hits
            return False
        hits.append(now)
        self._hook_hits[token] = hits
        if len(self._hook_hits) > 5000:
            self._hook_hits.clear()
        return True

    async def make_resume_hook(self, run: dict, node_id: str) -> str:
        token = secrets.token_urlsafe(24)
        await self.db.automation_hooks.insert_one({"_id": token, "user_id": run["user_id"], "workflow_id": run["workflow_id"], "kind": "resume",
                                                   "run_id": run["_id"], "node_id": node_id, "created_at": self.clock()})
        return token

    async def receive_hook(self, token: str, headers: Dict[str, str], query: Dict[str, str], body: bytes, method: str = "POST") -> Tuple[int, dict]:
        """Public webhook entry. Constant 404 for unknown/inactive tokens; HMAC + timestamp + event-id replay protection."""
        if len(body) > WEBHOOK_MAX_BODY:
            return 413, {"detail": "Payload too large (1 MB max)"}
        hook = await self.db.automation_hooks.find_one({"_id": token})
        if hook is None or hook.get("kind") not in ("webhook", "resume"):
            return 404, {"detail": "Not found"}
        if not self._rate_ok(token):
            return 429, {"detail": "Too many requests"}
        h = {k.lower(): v for k, v in headers.items()}
        now = self.clock()
        uid = hook["user_id"]
        payload: Any = None
        ctype = h.get("content-type", "")
        if body:
            try:
                payload = json.loads(body.decode("utf-8")) if ("json" in ctype or body[:1] in (b"{", b"[")) else body.decode("utf-8", "replace")
            except ValueError:
                payload = body.decode("utf-8", "replace")
        if hook["kind"] == "resume":
            return await self._resume_via_hook(hook, payload)
        doc = await self.get_doc(uid, hook["workflow_id"])
        if doc is None or not doc.get("active"):
            return 404, {"detail": "Not found"}
        wf = self.decode(doc)
        node = next((n for n in wf["nodes"] if n["id"] == hook["node_id"]), None)
        if node is None:
            return 404, {"detail": "Not found"}
        sig = ""
        if (node.get("params") or {}).get("hmac"):
            sig = h.get("x-lumia-signature", "")
            ts = h.get("x-lumia-timestamp", "")
            try:
                tsf = float(ts)
            except ValueError:
                return 401, {"detail": "Missing or invalid X-Lumia-Timestamp"}
            if abs(now - tsf) > WEBHOOK_REPLAY_WINDOW:
                return 401, {"detail": "Timestamp outside the allowed window"}
            expect = hmac.new(str(hook.get("secret", "")).encode(), ts.encode() + b"." + body, hashlib.sha256).hexdigest()
            if not hmac.compare_digest(sig.removeprefix("sha256="), expect):
                return 401, {"detail": "Invalid signature"}
        event_id = h.get("x-lumia-event-id") or h.get("x-event-id") or h.get("x-request-id") or sig
        event = {"body": payload, "query": query, "method": method,
                 "headers": {k: v for k, v in h.items() if k in ("content-type", "user-agent", "x-lumia-event-id", "x-event-id") or k.startswith("x-github-") or k.startswith("x-gitlab-")}}
        try:
            run = await self.enqueue(uid, hook["workflow_id"], trigger_node=hook["node_id"], mode="webhook",
                                     dedupe_key=f"hook:{hook['node_id']}:{event_id}" if event_id else "", items=[{"json": event}])
        except QuotaExceeded as exc:
            return 429, {"detail": str(exc)}
        if run is None:
            return 200, {"ok": True, "duplicate": True}
        return 202, {"ok": True, "run_id": run["_id"], "duplicate": False}

    async def _resume_via_hook(self, hook: dict, payload: Any) -> Tuple[int, dict]:
        run = await self.db.automation_runs.find_one({"_id": hook["run_id"], "user_id": hook["user_id"]})
        if run is None or run["status"] != "waiting":
            return 404, {"detail": "Not found"}
        await self.db.automation_run_steps.update_one({"_id": f"{hook['run_id']}:{hook['node_id']}"}, {"$set": {"resume_data_json": jdump(payload)}})
        await self.db.automation_runs.update_one({"_id": run["_id"], "status": "waiting"}, {"$set": {"status": "queued", "run_at": self.clock()}})
        await self.db.automation_hooks.delete_one({"_id": hook["_id"]})
        return 200, {"ok": True, "run_id": run["_id"]}

    async def _form_node(self, token: str) -> Optional[Tuple[dict, dict, dict]]:
        hook = await self.db.automation_hooks.find_one({"_id": token, "kind": "form"})
        if hook is None:
            return None
        doc = await self.get_doc(hook["user_id"], hook["workflow_id"])
        if doc is None or not doc.get("active"):
            return None
        wf = self.decode(doc)
        node = next((n for n in wf["nodes"] if n["id"] == hook["node_id"]), None)
        return (hook, doc, node) if node else None

    async def get_form(self, token: str) -> Optional[dict]:
        found = await self._form_node(token)
        if found is None:
            return None
        _h, doc, node = found
        p = node.get("params") or {}
        return {"title": p.get("title") or doc["name"], "description": p.get("description", ""), "submit_label": p.get("submit_label") or "Submit",
                "fields": [{"name": f.get("name"), "label": f.get("label") or f.get("name"), "type": f.get("type", "text"), "required": bool(f.get("required")),
                            "options": f.get("options") or []} for f in (p.get("fields") or []) if isinstance(f, dict)]}

    async def submit_form(self, token: str, values: Any) -> Tuple[int, dict]:
        found = await self._form_node(token)
        if found is None:
            return 404, {"detail": "Not found"}
        if not self._rate_ok("form:" + token):
            return 429, {"detail": "Too many submissions"}
        hook, doc, node = found
        if not isinstance(values, dict) or len(jdump(values)) > 256 * 1024:
            return 400, {"detail": "Expected a JSON object under 256 KB"}
        p, clean, errors = node.get("params") or {}, {}, {}
        for f in p.get("fields") or []:
            name, typ = f.get("name"), f.get("type", "text")
            v = values.get(name)
            if v in (None, "") and f.get("required"):
                errors[name] = "required"
                continue
            if v in (None, ""):
                continue
            if typ == "number":
                try:
                    v = float(v)
                    v = int(v) if v == int(v) else v
                except (TypeError, ValueError):
                    errors[name] = "must be a number"
                    continue
            elif typ == "email" and not re.fullmatch(r"[^@\s]+@[^@\s]+\.[^@\s]+", str(v)):
                errors[name] = "must be an email address"
                continue
            elif typ == "select" and f.get("options") and v not in f["options"]:
                errors[name] = "choose one of the options"
                continue
            elif typ == "checkbox":
                v = v is True or str(v).lower() in ("true", "on", "1", "yes")
            elif typ == "date":
                try:
                    _as_dt(v)
                except ValueError:
                    errors[name] = "must be a date"
                    continue
            clean[name] = v if not isinstance(v, str) else v[:10000]
        if errors:
            return 422, {"detail": "Invalid form", "errors": errors}
        try:
            run = await self.enqueue(hook["user_id"], hook["workflow_id"], trigger_node=hook["node_id"], mode="form", items=[{"json": clean}])
        except QuotaExceeded as exc:
            return 429, {"detail": str(exc)}
        return 200, {"ok": True, "message": p.get("success_message") or "Thanks, your response was received.", "run_id": run["_id"] if run else None}

    # -- node services ------------------------------------------------------------
    async def effect(self, nc: NodeCtx, idx: int, fn: Callable[[], Awaitable[Any]]) -> Any:
        """Side-effect ledger: a write that already succeeded for (run, node, item) is never repeated after a crash/resume."""
        key = f"{nc.run_id}:{nc.node['id']}:{idx}"
        hit = await self.db.automation_effects.find_one({"_id": key, "user_id": nc.user_id})
        if hit is not None:
            nc.log(f"item {idx}: side effect already done, reusing its result")
            return _json_or(hit.get("result_json"), None)
        res = await fn()
        await self.db.automation_effects.replace_one({"_id": key}, {"_id": key, "user_id": nc.user_id, "run_id": nc.run_id,
                                                                     "result_json": jdump(res), "at": self.clock()}, upsert=True)
        return res

    async def dedupe_claim(self, nc: NodeCtx, h: str, ttl_days: int) -> bool:
        try:
            await self.db.automation_dedupe.insert_one({"_id": f"{nc.wf.get('id')}:{nc.node['id']}:{h}", "user_id": nc.user_id,
                                                        "expires_at": self.clock() + ttl_days * 86400})
            return True
        except Exception as exc:
            if _is_dup(exc):
                return False
            raise

    async def set_run_field(self, run: dict, key: str, value: Any) -> None:
        await self.db.automation_runs.update_one({"_id": run["_id"], "user_id": run["user_id"]}, {"$set": {f"{key}_json": jdump(value)}})

    async def llm_complete(self, nc: NodeCtx, system: str, prompt: str, model: str = "default") -> str:
        ctx = self.ctx
        if ctx is None or not hasattr(ctx, "route"):
            raise NodeError("internal", "AI is not available on this server", retryable=False)
        from llm.client_factory import LlmError
        uid = nc.user_id
        usage = getattr(ctx, "usage", None)
        try:
            if usage is not None:
                await usage.check_budget(uid)
            llm, mdl = await ctx.route(uid, "memory", override_model=None if model in ("", "default", None) else model)
            parts: List[str] = []
            used = None
            async for ch in llm.stream([{"role": "user", "content": prompt}], system, None, mdl):
                if ch.type == "text_delta" and ch.text:
                    parts.append(ch.text)
                elif ch.type == "usage" and ch.usage:
                    used = ch.usage
            if usage is not None and used:
                await usage.record(uid, used, "automation")
            return "".join(parts)
        except LlmError as exc:
            if exc.kind == "quota":
                raise NodeError("quota", str(exc), retryable=False)
            raise NodeError({"overloaded": "upstream"}.get(exc.kind, exc.kind), str(exc), retry_after=exc.retry_after, retryable=exc.retryable)

    async def run_agent(self, nc: NodeCtx, p: dict) -> dict:
        ctx = self.ctx
        app_id = str(p.get("app") or "assistant")
        app = getattr(getattr(ctx, "app_registry", None), "get", lambda _a: None)(app_id)
        if app is None or app_id == "automation":
            raise NodeError("bad_request", f"agent step cannot use app {app_id!r}", retryable=False)
        if app.project_kind:
            raise NodeError("bad_request", f"app {app_id!r} needs a project; use the Assistant app to create one first", retryable=False)
        allow = {str(t) for t in (p.get("tools") or [])}
        factory = app.tool_factory
        new_factory = (lambda tc: [t for t in (factory(tc) if factory else []) if t.name in allow]) if allow else factory
        app2 = replace(app, tool_factory=new_factory, tools=[t for t in app.tools if not allow or t.name in allow],
                       max_steps=min(max(int(p.get("max_steps") or 8), 1), 30), max_seconds=float(min(int(p.get("timeout_sec") or 600), 3600)),
                       connectors=[str(c) for c in (p.get("connectors") or [])], global_tools=not allow, learn_memory=False, after_turn=None)
        sess = await ctx.session_store.create(app_id, user_id=nc.user_id, meta={"depth": 1, "chain": ["automation", app_id], "automation_run": nc.run_id,
                                                                                  "permissions": "workspace-write"})
        text: List[str] = []
        err: Optional[dict] = None
        async with sess.lock:
            try:
                llm, model = await ctx.route(nc.user_id, app_id)
                async for ev in ctx.make_runner(llm, model).run(sess, str(p.get("task") or ""), app2):
                    if ev.get("type") == "text_delta":
                        text.append(ev.get("text", ""))
                    elif ev.get("type") == "error":
                        err = ev
            finally:
                await ctx.session_store.save(sess)
        if err is not None and not text:
            raise NodeError({"overloaded": "upstream"}.get(err.get("kind", ""), err.get("kind") or "internal"), str(err.get("message", "agent failed")),
                            retryable=bool(err.get("retryable")))
        return {"text": "".join(text).strip(), "session_id": sess.id, "app": app_id}

    async def _sandbox_project(self, uid: str) -> str:
        ctx = self.ctx
        row = await self.db.automation_settings.find_one({"_id": uid})
        if row and await ctx.data.get_ide_project(uid, row["sandbox_project_id"]) is not None:
            return row["sandbox_project_id"]
        proj = await ctx.data.create_ide_project(uid, "Automation sandbox", "blank")
        await self.db.automation_settings.replace_one({"_id": uid}, {"_id": uid, "user_id": uid, "sandbox_project_id": proj["id"]}, upsert=True)
        return proj["id"]

    async def run_code(self, nc: NodeCtx, items: List[dict], language: str, code: str, timeout: int) -> List[dict]:
        ctx = self.ctx
        sandbox = getattr(ctx, "sandbox", None)
        if sandbox is None or getattr(ctx, "data", None) is None:
            raise NodeError("internal", "the sandbox is not available on this server", retryable=False)
        if language not in ("python", "javascript"):
            raise NodeError("bad_request", "language must be python or javascript", retryable=False)
        from runtime.sandbox import LocalBackend, SandboxUnavailable
        try:
            backend = await sandbox.get(nc.user_id, await self._sandbox_project(nc.user_id))
        except (SandboxUnavailable, PermissionError) as exc:
            raise NodeError("upstream", f"your sandbox is unavailable: {exc}")
        if isinstance(backend, LocalBackend):
            raise NodeError("bad_request", "code nodes run only inside your E2B sandbox (set SANDBOX_PROVIDER=e2b), never on the server", retryable=False)
        d = f".lumia_automation/{nc.run_id}_{nc.node['id']}"
        py = language == "python"
        try:
            await backend.write(f"{d}/input.json", jdump(jsons(items)))
            await backend.write(f"{d}/user_code.{'py' if py else 'js'}", code)
            await backend.write(f"{d}/main.{'py' if py else 'js'}", _PY_WRAPPER if py else _JS_WRAPPER)
            res = await backend.run("python3 main.py" if py else "node main.js", cwd=d, timeout=timeout)
        finally:
            try:
                await backend.remove(d)
            except Exception:
                pass
        out = res.output or ""
        head, _, tail = out.partition("__LUMIA_RESULT__")
        if head.strip():
            nc.log(head.strip()[-1500:])
        if res.exit_code == -1 and res.error:
            raise NodeError("timeout" if "timeout" in res.error.lower() else "upstream", res.error[:300])
        if res.exit_code != 0 or not tail:
            raise NodeError("bad_request", ("code failed: " + (head.strip()[-800:] or res.error or f"exit code {res.exit_code}")), retryable=False)
        try:
            return norm_items(json.loads(tail))
        except ValueError:
            raise NodeError("bad_request", "the code must return JSON-serialisable items", retryable=False)

    async def run_child(self, nc: NodeCtx, wf_id: str, items: List[dict]) -> List[dict]:
        depth = int(nc.run.get("chain_depth", 0))
        if depth >= 3:
            raise NodeError("bad_request", "sub-workflows are nested too deeply", retryable=False)
        if not wf_id or wf_id == nc.wf.get("id"):
            raise NodeError("bad_request", "choose another workflow to run", retryable=False)
        try:
            child = await self.enqueue(nc.user_id, wf_id, items=items, mode="sub", chain_depth=depth + 1, parent_run_id=nc.run_id, ignore_quota=True)
        except KeyError:
            raise NodeError("not_found", f"workflow {wf_id} not found", retryable=False)
        final = await self.run_inline(child["_id"], timeout=600)
        if final["status"] != "success":
            if final["status"] in ("waiting", "queued", "running"):
                await self.cancel_run(nc.user_id, child["_id"])
            e = _json_or(final.get("error_json"), {})
            raise NodeError("upstream", f"sub-workflow {final['status']}: {e.get('message', 'it did not finish')}", retryable=False)
        return norm_items(_json_or(final.get("result_json"), []))

    async def run_inline(self, run_id: str, timeout: float = 120.0) -> dict:
        """Execute a queued run in this task (test runs, sub-workflows, ``run?wait=true``). Parks like any run on waits."""
        owner = f"inline-{uuid.uuid4().hex[:6]}"
        run = await self._claim2(run_id, owner, self.clock())
        if run is not None:
            try:
                await asyncio.wait_for(self._execute_guarded(run, owner), timeout)
            except asyncio.TimeoutError:
                await self.db.automation_runs.update_one({"_id": run_id, "lease_owner": owner},
                                                         {"$set": {"status": "queued", "lease_owner": None, "lease_until": None, "run_at": self.clock()}})
        return await self.db.automation_runs.find_one({"_id": run_id})

    async def run_workflow(self, user_id: str, wf_id: str, items: Optional[List[dict]] = None, mode: str = "manual", wait: bool = False,
                           trigger_node: str = "", timeout: float = 120.0) -> dict:
        doc = await self.get_doc(user_id, wf_id)
        if doc is None:
            raise KeyError(wf_id)
        _wf, issues = await self.validate(user_id, self.decode(doc))
        bad = [i for i in issues if i["level"] in ("error", "incomplete")]
        if bad:
            raise ValidationFailed(issues)
        run = await self.enqueue(user_id, wf_id, trigger_node=trigger_node, items=items, mode=mode)
        if wait and run is not None:
            run = await self.run_inline(run["_id"], timeout)
        return run

    # -- run control --------------------------------------------------------------
    async def get_run(self, user_id: str, run_id: str) -> Optional[dict]:
        return await self.db.automation_runs.find_one({"_id": run_id, "user_id": user_id})

    async def list_runs(self, user_id: str, wf_id: str, status: str = "", limit: int = 50, skip: int = 0) -> List[dict]:
        q: Dict[str, Any] = {"user_id": user_id, "workflow_id": wf_id}
        if status:
            q["status"] = status
        return await self.db.automation_runs.find(q).sort("created_at", -1).skip(max(0, skip)).to_list(min(max(limit, 1), 200))

    def run_view(self, r: dict, steps: Optional[List[dict]] = None) -> dict:
        start, end = r.get("started_at"), r.get("finished_at")
        trig = _json_or(r.get("trigger_json"), {})
        v = {"id": r["_id"], "workflow_id": r["workflow_id"], "workflow_name": r.get("workflow_name"), "version": r.get("version"),
             "status": r["status"], "mode": r.get("mode"), "created_at": iso(r.get("created_at")), "started_at": iso(start), "finished_at": iso(end),
             "duration_ms": int((end - start) * 1000) if start and end else None, "error": _json_or(r.get("error_json"), None),
             "trigger": {"node_id": trig.get("node_id"), "type": trig.get("type")}, "nodes": r.get("node_status", {}),
             "retry_of": r.get("retry_of") or None, "resumes": r.get("resumes", 0), "stopped": r.get("stopped_message"),
             "waits": [{"node_id": k, **c} for k, c in _json_or(r.get("waits_json"), {}).items()],
             "response": _json_or(r.get("response_json"), None), "resume_at": iso(r.get("resume_at"))}
        if steps is not None:
            v["trigger"]["items"] = trig.get("items", [])
            v["result"] = _json_or(r.get("result_json"), None)
            v["steps"] = [{"node_id": s["node_id"], "node_name": s.get("node_name"), "type": s.get("type"), "status": s["status"],
                           "attempts": s.get("attempts"), "started_at": iso(s.get("started_at")), "finished_at": iso(s.get("finished_at")),
                           "duration_ms": s.get("duration_ms"), "error": _json_or(s.get("error_json"), None), "logs": s.get("logs", []),
                           "counts": s.get("counts", []), "input": _json_or(s.get("input_json"), None), "output": _json_or(s.get("output_json"), None),
                           "output_truncated": s.get("output_truncated", False), "handled_error": s.get("handled_error", False),
                           "seeded": bool(s.get("seeded_from"))} for s in steps]
        return v

    async def run_detail(self, user_id: str, run_id: str) -> Optional[dict]:
        r = await self.get_run(user_id, run_id)
        if r is None:
            return None
        steps = await self.db.automation_run_steps.find({"run_id": run_id, "user_id": user_id}).to_list(None)
        order = {n["id"]: i for i, n in enumerate(_json_or(r.get("snapshot_json"), {}).get("nodes", []))}
        steps.sort(key=lambda s: (s.get("started_at") or 0, order.get(s["node_id"], 0)))
        return self.run_view(r, steps)

    async def cancel_run(self, user_id: str, run_id: str) -> Optional[dict]:
        r = await self.get_run(user_id, run_id)
        if r is None:
            return None
        if r["status"] in TERMINAL:
            return r
        if r["status"] in ("queued", "waiting"):
            st = RunState(waits=_json_or(r.get("waits_json"), {}))
            await self._expire_approvals(r, st)
            await self.db.automation_runs.update_one({"_id": run_id, "status": {"$in": ["queued", "waiting"]}},
                                                     {"$set": {"status": "cancelled", "finished_at": self.clock(), "waits_json": "{}", "resume_at": None}})
        else:
            await self.db.automation_runs.update_one({"_id": run_id, "status": "running"}, {"$set": {"cancel_requested": True}})
            t = self._tasks.get(run_id)
            if t is not None:
                self._cancelled.add(run_id)
                t.cancel()
        return await self.get_run(user_id, run_id)

    async def retry_run(self, user_id: str, run_id: str, from_node: str = "") -> dict:
        r = await self.get_run(user_id, run_id)
        if r is None:
            raise KeyError(run_id)
        if r["status"] in ("queued", "running", "waiting"):
            raise AutomationError("this run is still active; cancel it first")
        snap = _json_or(r.get("snapshot_json"), {})
        graph = Graph(snap, self.type_for)
        err = _json_or(r.get("error_json"), {})
        start = from_node or err.get("node_id") or ""
        if start and start not in graph.nodes:
            raise AutomationError(f"unknown node {start!r}")
        down: set = set()
        if start:
            stack = [start]
            while stack:
                n = stack.pop()
                if n in down:
                    continue
                down.add(n)
                stack.extend(graph.succs[n])
        seeds = []
        if start:
            for s in await self.db.automation_run_steps.find({"run_id": run_id, "user_id": user_id}).to_list(None):
                if s["node_id"] not in down and s["status"] in ("success", "skipped"):
                    d = {k: v for k, v in s.items() if k not in ("_id",)}
                    if s.get("blob_id"):  # keep the full data reachable from the new run
                        b = await self.db.automation_blobs.find_one({"_id": s["blob_id"], "user_id": user_id})
                        if b is None:
                            raise AutomationError("an upstream output expired (kept for 7 days); retry from the start instead")
                    seeds.append(d)
        trig = _json_or(r.get("trigger_json"), {})
        doc = await self.get_doc(user_id, r["workflow_id"])
        if doc is None:
            raise KeyError(r["workflow_id"])
        new = await self.enqueue(user_id, r["workflow_id"], trigger_node=trig.get("node_id", ""), items=trig.get("items"), mode="retry",
                                 retry_of=run_id, seed_steps=seeds, ignore_quota=True)
        # run the retry on the original snapshot (not the latest edit) so the failing node is retried as it was
        await self.db.automation_runs.update_one({"_id": new["_id"]}, {"$set": {"snapshot_json": r["snapshot_json"], "version": r.get("version")}})
        return await self.get_run(user_id, new["_id"])

    async def test_node(self, user_id: str, wf_id: str, node_id: str, pinned: Optional[list] = None, allow_writes: bool = True) -> dict:
        """Run ONE node with pinned input, or the real output of its predecessors from the latest run, or a sample."""
        doc = await self.get_doc(user_id, wf_id)
        if doc is None:
            raise KeyError(wf_id)
        wf = self.decode(doc)
        node = next((n for n in wf["nodes"] if n["id"] == node_id), None)
        if node is None:
            raise AutomationError(f"unknown node {node_id!r}; nodes: {', '.join(n['id'] for n in wf['nodes'])}")
        nt = self.type_for(node["type"])
        if nt is None:
            raise AutomationError(f"node type {node['type']!r} is unknown")
        _w, issues = await self.validate(user_id, wf)
        mine = [i for i in issues if i.get("node_id") == node_id and i["level"] in ("error", "incomplete")]
        if mine:
            raise ValidationFailed(mine)
        if nt.risk != "read" and not allow_writes:
            return {"status": "skipped", "reason": f"{nt.name} changes data (risk={nt.risk}); pass allow_writes=true to execute it, or pin its input", "output": None}
        graph = Graph({**wf}, self.type_for)
        source = "pinned"
        if pinned is not None:
            items = norm_items(pinned)
        else:
            items, source = [], "sample"
            last = await self.db.automation_runs.find({"user_id": user_id, "workflow_id": wf_id, "mode": {"$ne": "test_node"}}).sort("created_at", -1).to_list(5)
            for r in last:
                got = []
                for src, port in graph.preds[node_id]:
                    s = await self.db.automation_run_steps.find_one({"_id": f"{r['_id']}:{src}", "user_id": user_id})
                    if s and s["status"] == "success":
                        try:
                            ports = await self._step_ports(s)
                        except AutomationError:
                            continue
                        got.extend(ports[port] if port < len(ports) else [])
                if got:
                    items, source = got, f"run {r['_id']}"
                    break
            if not items:
                items = [{"json": (node.get("params") or {}).get("sample") or {}}] if nt.trigger else [{"json": {}}]
        run = await self.enqueue(user_id, wf_id, trigger_node=node_id if nt.trigger else "", items=items, mode="test_node", ignore_quota=True)
        now = self.clock()
        await self.db.automation_runs.update_one({"_id": run["_id"]}, {"$set": {"status": "running", "started_at": now, "lease_owner": "test", "lease_until": now + 600}})
        st = RunState(trigger_node=node_id if nt.trigger else "", trigger_items=items, names={i: n.get("name", i) for i, n in graph.nodes.items()})
        for src, port in graph.preds[node_id]:  # make nodes['Upstream'] resolvable for expressions
            s = None
            for r in await self.db.automation_runs.find({"user_id": user_id, "workflow_id": wf_id, "mode": {"$ne": "test_node"}}).sort("created_at", -1).to_list(3):
                s = await self.db.automation_run_steps.find_one({"_id": f"{r['_id']}:{src}", "user_id": user_id})
                if s and s["status"] == "success":
                    try:
                        st.outputs[src], st.status[src] = await self._step_ports(s), "success"
                    except AutomationError:
                        pass
                    break
        st.version += 1
        run_doc = {**run, "status": "running", "started_at": now}
        out = await self._run_node(run_doc, st, graph, node_id, [items], items_override=items)
        step = await self.db.automation_run_steps.find_one({"_id": f"{run['_id']}:{node_id}"})
        ok = out.get("status") in ("success", "handled")
        final = "success" if ok else "error"
        err = _json_or((step or {}).get("error_json"), None)
        await self.db.automation_runs.update_one({"_id": run["_id"]}, {"$set": {"status": final, "finished_at": self.clock(), "lease_owner": None,
                                                                                 "error_json": jdump(err) if err and not ok else ""}})
        ports = st.outputs.get(node_id)
        return {"status": final, "run_id": run["_id"], "input_source": source, "input_count": len(items), "error": err if not ok else None,
                "output": ports[0] if ports else None, "ports": ports[:-1] if ports else None, "logs": (step or {}).get("logs", []),
                "duration_ms": (step or {}).get("duration_ms")}

    async def explain_run(self, user_id: str, run_id: str) -> Optional[dict]:
        v = await self.run_detail(user_id, run_id)
        if v is None:
            return None
        err = v.get("error") or {}
        lines = [f"Run {v['id']} of '{v['workflow_name']}' (v{v['version']}, {v['mode']}) is {v['status']}."]
        for s in v["steps"]:
            lines.append(f"- {s['node_name']} [{s['type']}]: {s['status']}" + (f" after {s['attempts']} attempt(s)" if (s.get("attempts") or 0) > 1 else "") +
                         (f", items out {s['counts'][:-1]}" if s.get("counts") else "") + (f", error {s['error']['kind']}: {s['error']['message']}" if s.get("error") else ""))
        tips = {"auth": "Reconnect the account in the Connectors app; the workflow was paused until you activate it again.",
                "rate_limit": "The service is rate limiting; increase the retry backoff or run less often.",
                "timeout": "A step was too slow; raise its timeout_sec or reduce the amount of data.",
                "expression": "An expression in the node parameters is wrong; fix the template (fields are json.<name>, nodes['Node name'][0].<name>).",
                "bad_request": "The node parameters were rejected; check them against the node's schema (describe_node).",
                "quota": "A daily limit was reached; it resets at 00:00 UTC.", "not_found": "A referenced resource does not exist; check ids.",
                "stop": "A Stop node ended the run on purpose."}
        failing = next((s for s in v["steps"] if s["status"] == "error"), None)
        return {"run": {k: v[k] for k in ("id", "workflow_id", "status", "mode", "error")}, "summary": "\n".join(lines),
                "failing_node": ({"node_id": failing["node_id"], "name": failing["node_name"], "input": failing.get("input"), "error": failing.get("error"),
                                  "logs": failing.get("logs")} if failing else None),
                "suggestion": tips.get(err.get("kind", ""), "Open the failing node, test it with pinned data, then retry the run from that node." if err else "")}

    async def delete_user_data(self, user_id: str) -> None:
        for coll in ("automations", "automation_versions", "automation_runs", "automation_run_steps", "automation_effects", "automation_events",
                     "automation_hooks", "automation_blobs", "automation_dedupe", "trigger_state", "automation_settings"):
            await getattr(self.db, coll).delete_many({"user_id": user_id})

    # -- workers ---------------------------------------------------------------------
    async def worker_loop(self, i: int) -> None:
        owner = f"{self.owner}:{i}"
        while True:
            try:
                did = await self.process_next(owner)
            except asyncio.CancelledError:
                raise
            except Exception:
                logger.exception("automation worker error")
                did = False
            if not did:
                await asyncio.sleep(1.0)

    async def ticker(self) -> None:
        last = {"sched": 0.0, "resume": 0.0, "requeue": 0.0, "poll": 0.0, "clean": 0.0}
        every = {"sched": 10.0, "resume": 5.0, "requeue": 30.0, "poll": 15.0, "clean": 3600.0}
        fns = {"sched": self.scheduler_tick, "resume": self.resume_tick, "requeue": self.requeue_expired, "poll": self.poll_tick, "clean": self.cleanup}
        while True:
            mono = time.monotonic()
            for k, fn in fns.items():
                if mono - last[k] >= every[k]:
                    last[k] = mono
                    try:
                        await fn()
                    except asyncio.CancelledError:
                        raise
                    except Exception:
                        logger.exception("automation %s tick failed", k)
            await asyncio.sleep(1.0)

    async def run_forever(self) -> None:
        await self.ensure_indexes()
        n = max(1, int(self._cfg("automation_workers", 4)))
        tasks = [asyncio.create_task(self.worker_loop(i)) for i in range(n)] + [asyncio.create_task(self.ticker())]
        try:
            await asyncio.gather(*tasks)
        finally:
            for t in tasks:
                t.cancel()
            await asyncio.gather(*tasks, return_exceptions=True)


def get_engine(svc: Any, ctx: Any = None, **kw: Any) -> AutomationEngine:
    """The engine of a ConnectorService (created lazily). ``ctx`` (RuntimeContext) enables AI/agent/code/approval nodes."""
    eng = getattr(svc, "_automation_engine", None)
    if eng is None:
        eng = AutomationEngine(svc, ctx, **kw)
        svc._automation_engine = eng
    elif ctx is not None and eng._ctx is None:
        eng._ctx = ctx
    return eng


# ── templates: instantiate ─────────────────────────────────────────────────────

async def instantiate_template(eng: AutomationEngine, user_id: str, template_id: str, name: str = "", timezone_: str = "",
                               connections: Optional[Dict[str, str]] = None) -> Tuple[dict, List[dict]]:
    import copy
    tpl = next((t for t in TEMPLATES if t["id"] == template_id), None)
    if tpl is None:
        raise KeyError(template_id)
    conns = await eng.svc.store.list(user_id, status="active")
    first: Dict[str, str] = {}
    for c in conns:
        first.setdefault(c.connector, c.id)
    nodes = copy.deepcopy(tpl["nodes"])
    for n in nodes:
        creds = {}
        for ck in (n.get("credentials") or {}):
            cid = (connections or {}).get(ck) or first.get(ck)
            if cid:
                creds[ck] = cid
        n["credentials"] = creds
    raw = {"name": (name or tpl["name"])[:120], "description": tpl["description"], "timezone": timezone_ or "UTC", "nodes": nodes,
           "edges": copy.deepcopy(tpl["edges"])}
    return await eng.create_workflow(user_id, raw, lenient=True, label=f"template {template_id}")


def template_cards(connected: set) -> List[dict]:
    return [{"id": t["id"], "name": t["name"], "description": t["description"], "category": t["category"], "icon": t["icon"],
             "requires": t["requires"], "ready": all(r in connected for r in t["requires"]), "node_count": len(t["nodes"]),
             "nodes": [{"id": n["id"], "type": n["type"], "name": n["name"]} for n in t["nodes"]], "edges": t["edges"]} for t in TEMPLATES]


# ── REST routes (§13 "Automation" + public hooks) ──────────────────────────────

router = APIRouter(tags=["automation"])


def _engine(ctx: Any) -> AutomationEngine:
    from . import get_service
    svc = get_service(ctx)
    if getattr(svc, "ctx", None) is None:
        try:
            svc.ctx = ctx
        except Exception:
            pass
    return get_engine(svc, ctx)


async def _json_body(request: Request, required: bool = False) -> dict:
    try:
        body = await request.json()
    except ValueError:
        body = {}
    if not isinstance(body, dict):
        raise HTTPException(400, "Expected a JSON object")
    if required and not body:
        raise HTTPException(400, "Request body required")
    return body


def _wrap(exc: Exception) -> HTTPException:
    if isinstance(exc, ValidationFailed):
        return HTTPException(422, {"message": str(exc), "issues": exc.issues})
    if isinstance(exc, KeyError):
        return HTTPException(404, "Not found")
    if isinstance(exc, QuotaExceeded):
        return HTTPException(429, str(exc))
    return HTTPException(400, str(exc))


_ERRORS = (ValidationFailed, KeyError, QuotaExceeded, AutomationError)


@router.get("/automations")
async def list_automations(user: dict = Depends(current_user), ctx: Any = Depends(get_ctx)):
    return {"workflows": await _engine(ctx).list_workflows(user["_id"])}


@router.post("/automations/validate")
async def validate_automation(request: Request, user: dict = Depends(current_user), ctx: Any = Depends(get_ctx)):
    body = await _json_body(request)
    wf, issues = await _engine(ctx).validate(user["_id"], body, activation=bool(body.get("activation")))
    return {"ok": not any(i["level"] == "error" for i in issues), "workflow": wf, "issues": issues}


@router.post("/automations", status_code=201)
async def create_automation(request: Request, user: dict = Depends(current_user), ctx: Any = Depends(get_ctx)):
    body = await _json_body(request)
    eng = _engine(ctx)
    try:
        if body.get("template"):
            wf, issues = await instantiate_template(eng, user["_id"], str(body["template"]), str(body.get("name") or ""),
                                                    str(body.get("timezone") or ""), body.get("connections") or {})
        else:
            if not body.get("nodes"):
                body = {**body, "nodes": [_n("t1", "trigger.manual", "Manual trigger")]}
            wf, issues = await eng.create_workflow(user["_id"], body)
    except _ERRORS as exc:
        raise _wrap(exc)
    return {**wf, "issues": issues}


@router.get("/automations/{wf_id}")
async def get_automation(wf_id: str, user: dict = Depends(current_user), ctx: Any = Depends(get_ctx)):
    eng = _engine(ctx)
    wf = await eng.get_workflow(user["_id"], wf_id)
    if wf is None:
        raise HTTPException(404, "Workflow not found")
    _w, issues = await eng.validate(user["_id"], wf, activation=True)
    return {**wf, "issues": issues}


@router.put("/automations/{wf_id}")
async def put_automation(wf_id: str, request: Request, user: dict = Depends(current_user), ctx: Any = Depends(get_ctx)):
    body = await _json_body(request, required=True)
    try:
        wf, issues = await _engine(ctx).save_workflow(user["_id"], wf_id, {k: v for k, v in body.items() if k in
                                                                           ("name", "description", "timezone", "nodes", "edges", "settings")},
                                                      expected_version=body.get("version") if isinstance(body.get("version"), int) else None)
    except _ERRORS as exc:
        raise _wrap(exc)
    return {**wf, "issues": issues}


@router.delete("/automations/{wf_id}")
async def delete_automation(wf_id: str, user: dict = Depends(current_user), ctx: Any = Depends(get_ctx)):
    if not await _engine(ctx).delete_workflow(user["_id"], wf_id):
        raise HTTPException(404, "Workflow not found")
    return {"ok": True}


@router.post("/automations/{wf_id}/activate")
async def activate_automation(wf_id: str, user: dict = Depends(current_user), ctx: Any = Depends(get_ctx)):
    try:
        wf, issues = await _engine(ctx).activate(user["_id"], wf_id)
    except _ERRORS as exc:
        raise _wrap(exc)
    return {**wf, "issues": issues}


@router.post("/automations/{wf_id}/deactivate")
async def deactivate_automation(wf_id: str, user: dict = Depends(current_user), ctx: Any = Depends(get_ctx)):
    wf = await _engine(ctx).deactivate(user["_id"], wf_id)
    if wf is None:
        raise HTTPException(404, "Workflow not found")
    return wf


@router.post("/automations/{wf_id}/run")
async def run_automation(wf_id: str, request: Request, user: dict = Depends(current_user), ctx: Any = Depends(get_ctx)):
    """Manual run ``{input?, trigger_node?, wait?}``. ``wait: true`` executes inline (<=120 s) and returns the finished run."""
    body = await _json_body(request)
    eng = _engine(ctx)
    inp = body.get("input")
    try:
        run = await eng.run_workflow(user["_id"], wf_id, items=norm_items(inp) if inp is not None else None, mode="manual",
                                     wait=bool(body.get("wait")), trigger_node=str(body.get("trigger_node") or ""))
    except _ERRORS as exc:
        raise _wrap(exc)
    return eng.run_view(run) if not body.get("wait") else await eng.run_detail(user["_id"], run["_id"])


@router.post("/automations/{wf_id}/test-node")
async def test_node_route(wf_id: str, request: Request, user: dict = Depends(current_user), ctx: Any = Depends(get_ctx)):
    """``{node_id, pinned?}``: pinned = INPUT items for the step (default: the last run's real input, else a sample)."""
    body = await _json_body(request, required=True)
    if not body.get("node_id"):
        raise HTTPException(400, "node_id is required")
    try:
        return await _engine(ctx).test_node(user["_id"], wf_id, str(body["node_id"]), body.get("pinned"), allow_writes=body.get("allow_writes", True) is not False)
    except _ERRORS as exc:
        raise _wrap(exc)


@router.get("/automations/{wf_id}/versions")
async def list_versions_route(wf_id: str, user: dict = Depends(current_user), ctx: Any = Depends(get_ctx)):
    eng = _engine(ctx)
    if await eng.get_doc(user["_id"], wf_id) is None:
        raise HTTPException(404, "Workflow not found")
    return {"versions": await eng.list_versions(user["_id"], wf_id)}


@router.post("/automations/{wf_id}/versions/{version}/restore")
async def restore_version_route(wf_id: str, version: int, user: dict = Depends(current_user), ctx: Any = Depends(get_ctx)):
    try:
        wf, issues = await _engine(ctx).restore_version(user["_id"], wf_id, version)
    except _ERRORS as exc:
        raise _wrap(exc)
    return {**wf, "issues": issues}


@router.get("/automations/{wf_id}/runs")
async def list_runs_route(wf_id: str, status: str = "", limit: int = 50, skip: int = 0, user: dict = Depends(current_user),
                          ctx: Any = Depends(get_ctx)):
    eng = _engine(ctx)
    if await eng.get_doc(user["_id"], wf_id) is None:
        raise HTTPException(404, "Workflow not found")
    return {"runs": [eng.run_view(r) for r in await eng.list_runs(user["_id"], wf_id, status, limit, skip)]}


@router.get("/runs/{run_id}")
async def get_run_route(run_id: str, user: dict = Depends(current_user), ctx: Any = Depends(get_ctx)):
    v = await _engine(ctx).run_detail(user["_id"], run_id)
    if v is None:
        raise HTTPException(404, "Run not found")
    return v


@router.get("/runs/{run_id}/explain")
async def explain_run_route(run_id: str, user: dict = Depends(current_user), ctx: Any = Depends(get_ctx)):
    v = await _engine(ctx).explain_run(user["_id"], run_id)
    if v is None:
        raise HTTPException(404, "Run not found")
    return v


@router.get("/runs/{run_id}/stream")
async def stream_run_route(run_id: str, request: Request, user: dict = Depends(current_user), ctx: Any = Depends(get_ctx)):
    """SSE: ``data: {"type":"run","run":<run detail>}`` whenever the run changes, then ``{"type":"done","status":...}``."""
    eng = _engine(ctx)
    if await eng.get_run(user["_id"], run_id) is None:
        raise HTTPException(404, "Run not found")

    async def gen():
        last = None
        for _ in range(7200):
            v = await eng.run_detail(user["_id"], run_id)
            if v is None:
                break
            sig = jdump([v["status"], v["nodes"]])
            if sig != last:
                last = sig
                yield f"data: {json.dumps({'type': 'run', 'run': v}, default=str)}\n\n"
            if v["status"] in TERMINAL:
                yield f"data: {json.dumps({'type': 'done', 'status': v['status']})}\n\n"
                break
            if await request.is_disconnected():
                break
            await asyncio.sleep(1.0)

    return StreamingResponse(gen(), media_type="text/event-stream", headers={"Cache-Control": "no-store", "X-Accel-Buffering": "no"})


@router.post("/runs/{run_id}/cancel")
async def cancel_run_route(run_id: str, user: dict = Depends(current_user), ctx: Any = Depends(get_ctx)):
    eng = _engine(ctx)
    r = await eng.cancel_run(user["_id"], run_id)
    if r is None:
        raise HTTPException(404, "Run not found")
    return eng.run_view(r)


@router.post("/runs/{run_id}/retry")
async def retry_run_route(run_id: str, request: Request, user: dict = Depends(current_user), ctx: Any = Depends(get_ctx)):
    body = await _json_body(request)
    eng = _engine(ctx)
    try:
        r = await eng.retry_run(user["_id"], run_id, str(body.get("from_node") or ""))
    except _ERRORS as exc:
        raise _wrap(exc)
    return eng.run_view(r)


@router.get("/automation/node-types")
async def node_types_route(q: str = "", user: dict = Depends(current_user), ctx: Any = Depends(get_ctx)):
    types = await _engine(ctx).node_types(user["_id"], q)
    return {"node_types": types, "groups": sorted({t["group"] for t in types})}


@router.get("/automation/templates")
async def templates_route(user: dict = Depends(current_user), ctx: Any = Depends(get_ctx)):
    conns = await _engine(ctx).svc.store.list(user["_id"], status="active")
    return {"templates": template_cards({c.connector for c in conns})}


@router.post("/automation/templates/{template_id}/instantiate", status_code=201)
async def instantiate_route(template_id: str, request: Request, user: dict = Depends(current_user), ctx: Any = Depends(get_ctx)):
    body = await _json_body(request)
    try:
        wf, issues = await instantiate_template(_engine(ctx), user["_id"], template_id, str(body.get("name") or ""), str(body.get("timezone") or ""),
                                                body.get("connections") or {})
    except _ERRORS as exc:
        raise _wrap(exc)
    return {**wf, "issues": issues}


@router.post("/automation/expressions/preview")
async def expression_preview(request: Request, user: dict = Depends(current_user)):
    """``{template, context: {json, nodes, trigger, vars...}}`` -> rendered value (sandboxed, same engine as runs)."""
    body = await _json_body(request, required=True)
    c = body.get("context") if isinstance(body.get("context"), dict) else {}
    nodes = c.get("nodes") if isinstance(c.get("nodes"), dict) else {}
    ctx_vars = {"json": c.get("json") or {}, "files": c.get("files") or [], "nodes": nodes,
                "node": {k: {"json": (v[0] if isinstance(v, list) and v else {}), "all": v} for k, v in nodes.items()},
                "trigger": c.get("trigger") or {}, "run": {"id": "preview", "started_at": None, "mode": "preview"},
                "workflow": {"id": "preview", "name": "preview"}, "now": datetime.now(get_tz(str(c.get("timezone") or "UTC"))),
                "vars": c.get("vars") or {}, "items": [], "index": 0}
    try:
        return {"ok": True, "value": EXPR.render(body.get("template"), ctx_vars)}
    except ExpressionError as exc:
        return {"ok": False, "error": str(exc)}


# public (verified by token / signature)

async def _read_capped(request: Request, cap: int = WEBHOOK_MAX_BODY) -> Optional[bytes]:
    cl = request.headers.get("content-length")
    if cl and cl.isdigit() and int(cl) > cap:
        return None
    buf = bytearray()
    async for chunk in request.stream():
        buf.extend(chunk)
        if len(buf) > cap:
            return None
    return bytes(buf)


@router.post("/hooks/w/{token}")
async def inbound_hook(token: str, request: Request, ctx: Any = Depends(get_ctx)):
    body = await _read_capped(request)
    if body is None:
        return JSONResponse({"detail": "Payload too large (1 MB max)"}, status_code=413)
    status, payload = await _engine(ctx).receive_hook(token, dict(request.headers), dict(request.query_params), body, request.method)
    return JSONResponse(payload, status_code=status)


@router.get("/forms/{token}")
async def get_form_route(token: str, ctx: Any = Depends(get_ctx)):
    form = await _engine(ctx).get_form(token)
    if form is None:
        raise HTTPException(404, "Not found")
    return form


@router.post("/forms/{token}")
async def submit_form_route(token: str, request: Request, ctx: Any = Depends(get_ctx)):
    body = await _read_capped(request, 256 * 1024)
    if body is None:
        return JSONResponse({"detail": "Payload too large"}, status_code=413)
    try:
        values = json.loads(body.decode("utf-8") or "{}")
    except ValueError:
        return JSONResponse({"detail": "Expected JSON"}, status_code=400)
    if isinstance(values, dict) and isinstance(values.get("values"), dict):
        values = values["values"]
    status, payload = await _engine(ctx).submit_form(token, values)
    return JSONResponse(payload, status_code=status)


# ── Automation copilot tools (§8.7) ─────────────────────────────────────────────

def _brief(wf: dict) -> dict:
    return {"workflow_id": wf["id"], "name": wf["name"], "version": wf["version"], "active": wf["active"], "timezone": wf["timezone"],
            "nodes": [{"id": n["id"], "name": n["name"], "type": n["type"]} for n in wf["nodes"]], "edges": wf["edges"]}


def copilot_tools(tc: ToolContext) -> List[ToolDefinition]:
    from . import get_service
    uid = tc.user_id
    svc = get_service(tc.services)
    if getattr(svc, "ctx", None) is None:
        try:
            svc.ctx = tc.services
        except Exception:
            pass
    eng = get_engine(svc, tc.services)

    def S(**props: Any) -> dict:
        return {"type": "object", "properties": props}

    str_, int_, obj_, arr_ = {"type": "string"}, {"type": "integer"}, {"type": "object"}, {"type": "array"}

    def fail(exc: Exception) -> dict:
        if isinstance(exc, ValidationFailed):
            return {"ok": False, "error": str(exc), "issues": exc.issues,
                    "how_to_fix": "fix every 'error' issue (use list_node_types / describe_node / list_connections) and call the tool again"}
        if isinstance(exc, KeyError):
            return {"ok": False, "error": "not found: check the id with list_workflows"}
        return {"ok": False, "error": str(exc)[:500]}

    async def saved(wf: dict, issues: List[dict]) -> dict:
        tc.emit({"type": "automation_updated", "workflow_id": wf["id"], "version": wf["version"], "workflow": wf})
        todo = [i for i in issues if i["level"] in ("incomplete", "warning")]
        return {"ok": True, **_brief(wf), "issues": todo, "ready_to_run": not any(i["level"] == "incomplete" for i in todo)}

    def find(wf: dict, ref: str) -> Optional[dict]:
        return next((n for n in wf["nodes"] if n["id"] == ref), None) or next((n for n in wf["nodes"] if n["name"] == ref), None)

    async def list_node_types(query: str = ""):
        rows = await eng.node_types(uid, query)
        return [{"type": r["type"], "name": r["name"], "group": r["group"], "description": r["description"][:140], "risk": r["risk"],
                 "needs_connection": (r["credentials"] or {}).get("connector")} for r in rows][:60]

    async def describe_node(type: str):
        rows = [r for r in await eng.node_types(uid) if r["type"] == type]
        if not rows:
            near = difflib.get_close_matches(type, [r["type"] for r in await eng.node_types(uid)], n=5, cutoff=0.4)
            return {"ok": False, "error": f"unknown node type {type!r}", "did_you_mean": near}
        r = rows[0]
        return {k: r[k] for k in ("type", "name", "description", "group", "params_schema", "outputs", "credentials", "risk", "run_mode", "connections", "examples") if k in r}

    async def list_connections():
        out = []
        for c in await svc.store.list(uid):
            out.append({"connection_id": c.id, "connector": c.connector, "label": c.label, "status": c.status})
        return {"connections": out, "note": "use connection_id in a node's credentials: {connector: connection_id}"}

    async def list_workflows():
        return await eng.list_workflows(uid)

    async def get_workflow(workflow_id: str):
        wf = await eng.get_workflow(uid, workflow_id)
        return wf or {"ok": False, "error": "workflow not found"}

    async def create_workflow(name: str, timezone: str = "UTC", description: str = "", nodes: Optional[list] = None, edges: Optional[list] = None,
                              settings: Optional[dict] = None):
        raw = {"name": name, "timezone": timezone or "UTC", "description": description, "nodes": nodes or [], "edges": edges or []}
        if settings:
            raw["settings"] = settings
        try:
            wf, issues = await eng.create_workflow(uid, raw, label="copilot")
        except _ERRORS as exc:
            return fail(exc)
        return await saved(wf, issues)

    async def update_workflow(workflow_id: str, name: str = "", timezone: str = "", description: str = "", nodes: Optional[list] = None,
                              edges: Optional[list] = None, settings: Optional[dict] = None):
        patch = {k: v for k, v in dict(name=name, timezone=timezone, description=description, nodes=nodes, edges=edges, settings=settings).items()
                 if v not in (None, "")}
        try:
            wf, issues = await eng.save_workflow(uid, workflow_id, patch, label="copilot")
        except _ERRORS as exc:
            return fail(exc)
        return await saved(wf, issues)

    async def add_node(workflow_id: str, type: str, name: str, params: Optional[dict] = None, credentials: Optional[dict] = None,
                       node_id: str = "", connect_from: Optional[list] = None, port: int = 0, on_error: str = "", mode: str = "",
                       always_output: bool = False, retry: Optional[dict] = None, timeout_sec: int = 0):
        def mut(wf: dict) -> dict:
            nid = node_id or f"n{len(wf['nodes']) + 1}"
            while any(n["id"] == nid for n in wf["nodes"]) and not node_id:
                nid += "x"
            node: Dict[str, Any] = {"id": nid, "type": type, "name": name, "params": params or {}, "credentials": credentials or {},
                                    "position": {"x": 280 * len(wf["nodes"]), "y": 0}}
            for k, v in (("on_error", on_error), ("mode", mode), ("always_output", always_output or None), ("retry", retry), ("timeout_sec", timeout_sec or None)):
                if v:
                    node[k] = v
            edges = list(wf["edges"])
            for ref in connect_from or []:
                src = find(wf, str(ref))
                if src is None:
                    raise ValidationFailed([_issue("error", "unknown_node", f"connect_from {ref!r} is not a node of this workflow; nodes: "
                                                   + ", ".join(f"{n['id']}={n['name']}" for n in wf["nodes"]))])
                edges.append([src["id"], nid] if not port else [src["id"], nid, port])
            return {"nodes": wf["nodes"] + [node], "edges": edges}

        try:
            wf, issues = await eng.save_workflow(uid, workflow_id, mutate=mut, label=f"add {name}")
        except _ERRORS as exc:
            return fail(exc)
        return await saved(wf, issues)

    async def update_node(workflow_id: str, node_id: str, name: str = "", params: Optional[dict] = None, credentials: Optional[dict] = None,
                          on_error: str = "", mode: str = "", always_output: Optional[bool] = None, retry: Optional[dict] = None,
                          timeout_sec: int = 0, replace_params: bool = False):
        def mut(wf: dict) -> dict:
            n = find(wf, node_id)
            if n is None:
                raise ValidationFailed([_issue("error", "unknown_node", f"no node {node_id!r}; nodes: " + ", ".join(f"{x['id']}={x['name']}" for x in wf["nodes"]))])
            nodes = []
            for x in wf["nodes"]:
                if x is n:
                    x = dict(x)
                    if name:
                        x["name"] = name
                    if params is not None:
                        x["params"] = params if replace_params else {**x.get("params", {}), **params}
                    if credentials:
                        x["credentials"] = {**x.get("credentials", {}), **credentials}
                    for k, v in (("on_error", on_error), ("mode", mode), ("retry", retry), ("timeout_sec", timeout_sec or None)):
                        if v:
                            x[k] = v
                    if always_output is not None:
                        x["always_output"] = always_output
                nodes.append(x)
            return {"nodes": nodes}

        try:
            wf, issues = await eng.save_workflow(uid, workflow_id, mutate=mut, label=f"edit {node_id}")
        except _ERRORS as exc:
            return fail(exc)
        return await saved(wf, issues)

    async def remove_node(workflow_id: str, node_id: str):
        def mut(wf: dict) -> dict:
            n = find(wf, node_id)
            if n is None:
                raise ValidationFailed([_issue("error", "unknown_node", f"no node {node_id!r}")])
            return {"nodes": [x for x in wf["nodes"] if x is not n], "edges": [e for e in wf["edges"] if n["id"] not in (e[0], e[1])]}

        try:
            wf, issues = await eng.save_workflow(uid, workflow_id, mutate=mut, label=f"remove {node_id}")
        except _ERRORS as exc:
            return fail(exc)
        return await saved(wf, issues)

    async def connect_nodes(workflow_id: str, from_node: str, to_node: str, port: Any = 0):
        def mut(wf: dict) -> dict:
            a, b = find(wf, from_node), find(wf, to_node)
            if a is None or b is None:
                raise ValidationFailed([_issue("error", "unknown_node", f"unknown node {from_node if a is None else to_node!r}; nodes: "
                                               + ", ".join(f"{n['id']}={n['name']}" for n in wf["nodes"]))])
            return {"edges": wf["edges"] + [[a["id"], b["id"]] if port in (0, "0", None, "") else [a["id"], b["id"], port]]}

        try:
            wf, issues = await eng.save_workflow(uid, workflow_id, mutate=mut, label="connect")
        except _ERRORS as exc:
            return fail(exc)
        return await saved(wf, issues)

    async def disconnect_nodes(workflow_id: str, from_node: str, to_node: str):
        def mut(wf: dict) -> dict:
            a, b = find(wf, from_node), find(wf, to_node)
            if a is None or b is None:
                raise ValidationFailed([_issue("error", "unknown_node", "unknown node")])
            return {"edges": [e for e in wf["edges"] if not (e[0] == a["id"] and e[1] == b["id"])]}

        try:
            wf, issues = await eng.save_workflow(uid, workflow_id, mutate=mut, label="disconnect")
        except _ERRORS as exc:
            return fail(exc)
        return await saved(wf, issues)

    async def test_node(workflow_id: str, node_id: str, pinned: Optional[list] = None, allow_writes: bool = False):
        wf = await eng.get_workflow(uid, workflow_id)
        n = find(wf, node_id) if wf else None
        try:
            res = await eng.test_node(uid, workflow_id, n["id"] if n else node_id, pinned, allow_writes=allow_writes)
        except _ERRORS as exc:
            return fail(exc)
        if res.get("output"):
            res["output"] = res["output"][:5]
            res["ports"] = [p[:5] for p in (res.get("ports") or [])]
        return res

    async def run_workflow(workflow_id: str, input: Optional[dict] = None):
        try:
            run = await eng.run_workflow(uid, workflow_id, items=norm_items(input) if input is not None else None, mode="test", wait=True, timeout=300)
        except _ERRORS as exc:
            return fail(exc)
        v = await eng.run_detail(uid, run["_id"])
        brief = [{"node": s["node_name"], "status": s["status"], "items": s["counts"][:-1], "error": s["error"]} for s in v["steps"]]
        return {"ok": v["status"] == "success", "run_id": v["id"], "status": v["status"], "error": v["error"], "steps": brief,
                "result": (v.get("result") or [])[:3], "next": ("call explain_run to diagnose" if v["status"] == "error" else
                                                                 "waiting on a retry/approval; check list_runs later" if v["status"] == "waiting" else "")}

    async def explain_run(run_id: str):
        return await eng.explain_run(uid, run_id) or {"ok": False, "error": "run not found"}

    async def list_runs(workflow_id: str, limit: int = 10):
        return [eng.run_view(r) for r in await eng.list_runs(uid, workflow_id, limit=min(max(int(limit), 1), 30))]

    async def get_run(run_id: str):
        return await eng.run_detail(uid, run_id) or {"ok": False, "error": "run not found"}

    async def retry_run(run_id: str, from_node: str = ""):
        try:
            r = await eng.retry_run(uid, run_id, from_node)
            r = await eng.run_inline(r["_id"], 300)
        except _ERRORS as exc:
            return fail(exc)
        v = eng.run_view(r)
        return {"ok": v["status"] == "success", "run_id": v["id"], "status": v["status"], "error": v["error"]}

    async def activate(workflow_id: str):
        try:
            wf, issues = await eng.activate(uid, workflow_id)
        except _ERRORS as exc:
            return fail(exc)
        tc.emit({"type": "automation_updated", "workflow_id": wf["id"], "version": wf["version"], "workflow": wf})
        return {"ok": True, "active": True, "next_run_at": wf.get("next_run_at"), "hooks": wf.get("hooks", [])}

    async def deactivate(workflow_id: str):
        wf = await eng.deactivate(uid, workflow_id)
        return {"ok": wf is not None, "active": False}

    node_item = S(id=str_, type=str_, name=str_, params=obj_, credentials=obj_)
    wid = {"workflow_id": str_}

    def td(name: str, desc: str, props: dict, req: List[str], fn: Callable, safe: bool = False, risk: str = "read") -> ToolDefinition:
        return ToolDefinition(name, desc, {"type": "object", "properties": props, "required": req}, fn, safe, risk=risk)

    return [
        td("list_node_types", "Search the node catalog (triggers, logic, data, AI, connector actions...). Empty query lists the main ones.",
           {"query": str_}, [], list_node_types, True),
        td("describe_node", "Full parameter schema, outputs and available connections for one node type.", {"type": str_}, ["type"], describe_node, True),
        td("list_connections", "The user's connected accounts (connection_id to use in node credentials), with status.", {}, [], list_connections, True),
        td("list_workflows", "The user's workflows.", {}, [], list_workflows, True),
        td("get_workflow", "Read one workflow (nodes, edges, hooks, validation issues).", wid, ["workflow_id"], get_workflow, True),
        td("create_workflow", "Create a workflow, optionally with nodes and edges in one go. Validated before saving; returns issues "
           "(missing params/connections) to fix. Always include a trigger node.",
           {"name": str_, "timezone": str_, "description": str_, "nodes": {"type": "array", "items": node_item}, "edges": arr_, "settings": obj_},
           ["name"], create_workflow, risk="write"),
        td("update_workflow", "Replace name/timezone/settings and optionally the whole nodes/edges lists.",
           {**wid, "name": str_, "timezone": str_, "description": str_, "nodes": {"type": "array", "items": node_item}, "edges": arr_, "settings": obj_},
           ["workflow_id"], update_workflow, risk="write"),
        td("add_node", "Add one node; `connect_from` lists upstream node ids/names to wire automatically (port = their output index, e.g. 1 = If false). "
           "Expressions: {{ json.field }}, {{ nodes['Node name'][0].field }}, {{ now | date('%Y-%m-%d') }}. credentials: {connector: connection_id}.",
           {**wid, "type": str_, "name": str_, "params": obj_, "credentials": obj_, "node_id": str_, "connect_from": {"type": "array", "items": str_},
            "port": int_, "on_error": {"type": "string", "enum": ["stop", "continue", "branch"]}, "mode": {"type": "string", "enum": ["each", "once"]},
            "always_output": {"type": "boolean"}, "retry": obj_, "timeout_sec": int_}, ["workflow_id", "type", "name"], add_node, risk="write"),
        td("update_node", "Change a node: params are MERGED unless replace_params. Returns remaining issues.",
           {**wid, "node_id": str_, "name": str_, "params": obj_, "credentials": obj_, "on_error": str_, "mode": str_, "always_output": {"type": "boolean"},
            "retry": obj_, "timeout_sec": int_, "replace_params": {"type": "boolean"}}, ["workflow_id", "node_id"], update_node, risk="write"),
        td("remove_node", "Delete a node and its edges.", {**wid, "node_id": str_}, ["workflow_id", "node_id"], remove_node, risk="write"),
        td("connect_nodes", "Connect two nodes (from_node/to_node are ids or names). port selects the source output (If: 0 true, 1 false) or 'error'.",
           {**wid, "from_node": str_, "to_node": str_, "port": {}}, ["workflow_id", "from_node", "to_node"], connect_nodes, risk="write"),
        td("disconnect_nodes", "Remove the edge(s) between two nodes.", {**wid, "from_node": str_, "to_node": str_}, ["workflow_id", "from_node", "to_node"],
           disconnect_nodes, risk="write"),
        td("test_node", "Run ONE node with pinned input, or the last run's real input, or a sample. Nodes that change data only run with allow_writes=true.",
           {**wid, "node_id": str_, "pinned": arr_, "allow_writes": {"type": "boolean"}}, ["workflow_id", "node_id"], test_node, risk="write"),
        td("run_workflow", "Test-run the whole workflow now and wait for the result (write nodes execute for real). Validates first.",
           {**wid, "input": obj_}, ["workflow_id"], run_workflow, risk="write"),
        td("explain_run", "Explain a run: per-node status, the failing node with its input, and a suggested fix.", {"run_id": str_}, ["run_id"], explain_run, True),
        td("list_runs", "Recent runs of a workflow.", {**wid, "limit": int_}, ["workflow_id"], list_runs, True),
        td("get_run", "Full run detail with per-node input/output.", {"run_id": str_}, ["run_id"], get_run, True),
        td("retry_run", "Retry a run from the failed node (or from_node) reusing stored upstream outputs; waits for the result.",
           {"run_id": str_, "from_node": str_}, ["run_id"], retry_run, risk="write"),
        td("activate", "Activate the workflow so its triggers fire. Ask the user before calling this.", wid, ["workflow_id"], activate, risk="write"),
        td("deactivate", "Deactivate the workflow.", wid, ["workflow_id"], deactivate, risk="write"),
    ]


# ── connector module contract ──────────────────────────────────────────────────

async def _trigger_listener(svc: Any, user_id: str, connector: str, trigger_id: str, event: Any, connection_id: str = "") -> None:
    await get_engine(svc).dispatch_event(user_id, connector, trigger_id, event, connection_id)


async def _push_listener(svc: Any, conn: Any, event: dict) -> None:
    await get_engine(svc).poll_now(conn.user_id, conn.id, str((event or {}).get("trigger", "")))


async def start(svc: Any) -> None:
    eng = get_engine(svc)
    await eng.ensure_indexes()
    svc.register_worker(lambda s: get_engine(s).run_forever())
    try:
        from . import providers
        if hasattr(providers, "add_trigger_listener"):
            providers.add_trigger_listener(_trigger_listener)
    except ImportError:
        pass
    try:
        from . import google
        if hasattr(google, "add_push_listener"):
            google.add_push_listener(_push_listener)
    except ImportError:
        pass


async def stop(svc: Any) -> None:
    return None
