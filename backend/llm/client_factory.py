"""
backend/llm/client_factory.py — LangChain client factory & Lumia LLMProvider bridge.

Supports strictly 4 providers:
  - groq        (langchain_groq.ChatGroq)
  - google      (langchain_google_genai.ChatGoogleGenerativeAI)
  - cloudflare  (langchain_openai.ChatOpenAI -> /accounts/{account_id}/ai/v1)
  - nvidia      (langchain_openai.ChatOpenAI -> https://integrate.api.nvidia.com/v1)

Wraps LangChain BaseChatModel inside Lumia's `LLMProvider.stream(...) -> AsyncIterator[StreamChunk]`
contract with complete tool calling, streaming chunk accumulation, <tool_call> text rescue,
key-lease rotation on 429/quota errors, and automatic fallback across healthy candidates.
"""

from __future__ import annotations

import asyncio
import hashlib
import json
import logging
import random
import re
import time
import uuid
from abc import ABC, abstractmethod
from dataclasses import dataclass
from datetime import datetime, timezone
from typing import Any, AsyncIterator, Callable, Dict, List, Optional

import httpx
from langchain_core.language_models import BaseChatModel
from langchain_core.messages import AIMessage, AIMessageChunk, BaseMessage, HumanMessage, SystemMessage, ToolMessage

from .catalog.models import FallbackAttempt, InvocationTrace
from .catalog.router import model_router
from .catalog.store import catalog_store
from .rotation import (
    CoolingError,
    KeyManager,
    SUPPORTED_PROVIDERS,
    key_manager,
    normalize_provider,
    parse_cloudflare_key,
    parse_duration_seconds,
)

logger = logging.getLogger(__name__)

_GOOGLE_UNSUPPORTED_KWARGS = frozenset({"max_retries", "timeout", "http_async_client", "http_client", "stream_usage", "extra_body"})
_GEMINI_DROP_SCHEMA_KEYS = frozenset({"$schema", "additionalProperties", "default", "title"})


class LlmError(Exception):
    """A provider failure, typed so the runner can retry or stop cleanly instead of showing error text as the answer.

    ``kind``: rate_limit | overloaded | context_overflow | auth | bad_request | timeout | quota.
    """

    RETRYABLE = frozenset({"rate_limit", "overloaded", "timeout"})
    partial = False  # True when visible text had already been streamed before the failure

    def __init__(self, kind: str, message: str = "", retry_after: float | None = None, status: int | None = None) -> None:
        super().__init__(message or kind)
        self.kind = kind
        self.retry_after = retry_after
        self.status = status

    @property
    def retryable(self) -> bool:
        return self.kind in self.RETRYABLE


_CONTEXT_MARKERS = ("context length", "context_length", "maximum context", "context window", "too many tokens",
                    "prompt is too long", "input is too long", "reduce the length", "token limit")


def llm_error_from(exc: Exception, err_class: str = "", safe_text: str = "") -> LlmError:
    """Map any provider exception (or ``_classify_error`` class) onto a typed LlmError."""
    if isinstance(exc, LlmError):
        return exc
    text = (safe_text or str(exc)).lower()
    status = getattr(exc, "status_code", None) or getattr(getattr(exc, "response", None), "status_code", None)
    status = status if isinstance(status, int) else None
    err_class = err_class or _classify_error(exc)
    if any(k in text for k in _CONTEXT_MARKERS):
        kind = "context_overflow"
    elif err_class == "rate_limit":
        kind = "rate_limit"
    elif err_class == "quota_exhausted":
        kind = "quota"
    elif err_class == "auth_error":
        kind = "auth"
    elif err_class in ("timeout", "connection"):
        kind = "timeout"
    elif (status or 0) >= 500 or any(k in text for k in ("overloaded", "503", "502", "500", "unavailable", "internal server")):
        kind = "overloaded"
    else:
        kind = "bad_request"
    return LlmError(kind, (safe_text or str(exc))[:300], _extract_retry_after(exc) if kind == "rate_limit" else None, status)


@dataclass
class StreamChunk:
    type: str  # "text_delta" | "tool_calls" | "tool_progress" | "thinking" | "usage" | "finish"
    text: Optional[str] = None
    tool_calls: Optional[List[dict]] = None
    finish_reason: Optional[str] = None
    progress: Optional[dict] = None  # tool_progress: {"name": tool being written, "chars": argument size so far}
    usage: Optional[dict] = None  # usage: {"input_tokens", "output_tokens", "total_tokens", "provider", "model", "estimated"}


class LLMProvider(ABC):
    """Abstract LLM Provider interface consumed by Lumia's AgentRunner and MemoryService."""

    default_model: str = "auto"

    @abstractmethod
    async def stream(
        self,
        messages: List[Dict[str, Any]],
        system: str,
        tools: Optional[List[dict]] = None,
        model: Optional[str] = None,
    ) -> AsyncIterator[StreamChunk]:
        raise NotImplementedError

    async def aclose(self) -> None:
        pass


# ── Tool-Call Markup Rescue (for models emitting XML/JSON tool calls in text) ──

TOOL_CALL_BLOCK = re.compile(r"<tool_call>(.*?)(?:</tool_call>|$)", re.DOTALL)
ARG_PAIR = re.compile(r"<arg_key>(.*?)</arg_key>\s*<arg_value>(.*?)</arg_value>", re.DOTALL)
JSON_FENCE_BLOCK = re.compile(r"```(?:json)?\s*(\{.*?\})\s*```", re.DOTALL)


def parse_text_tool_calls(text: str) -> tuple[str, list[dict]]:
    """
    Parse text-embedded tool calls (`<tool_call>...</tool_call>` XML or JSON, or fenced JSON)
    into OpenAI-style `tool_calls`. Returns `(clean_text, tool_calls)`.
    """
    if not text:
        return text, []

    calls: list[dict] = []
    cleaned = text

    if "<tool_call>" in text:
        for i, m in enumerate(TOOL_CALL_BLOCK.finditer(text)):
            if not m.group(0).endswith("</tool_call>"):
                continue
            body = m.group(1).strip()
            if not body:
                continue
            # Variant 1: JSON inside <tool_call>{...}</tool_call>
            if body.startswith("{"):
                try:
                    data = json.loads(body)
                    if isinstance(data, dict) and ("name" in data or "tool" in data):
                        name = str(data.get("name") or data.get("tool") or "").strip()
                        args = data.get("arguments") or data.get("parameters") or data.get("args") or {}
                        if isinstance(args, str):
                            try:
                                args = json.loads(args)
                            except json.JSONDecodeError:
                                args = {"raw": args}
                        if name:
                            calls.append(
                                {
                                    "id": f"call_text_{i}_{random.randint(100, 999)}",
                                    "type": "function",
                                    "function": {"name": name, "arguments": json.dumps(args if isinstance(args, dict) else {})},
                                }
                            )
                            continue
                except json.JSONDecodeError:
                    pass

            # Variant 2: XML <tool_call>fn<arg_key>k</arg_key><arg_value>v</arg_value></tool_call>
            name = re.split(r"<arg_key>|\s", body, maxsplit=1)[0].strip()
            if not name:
                continue
            args_dict: dict[str, Any] = {}
            for k, v in ARG_PAIR.findall(body):
                v_clean = v.strip()
                try:
                    args_dict[k.strip()] = json.loads(v_clean)
                except json.JSONDecodeError:
                    args_dict[k.strip()] = v_clean
            calls.append(
                {
                    "id": f"call_text_{i}_{random.randint(100, 999)}",
                    "type": "function",
                    "function": {"name": name, "arguments": json.dumps(args_dict)},
                }
            )
        cleaned = TOOL_CALL_BLOCK.sub("", text).strip()  # also drops a truncated call: never show or half-run it
        if calls:
            return cleaned, calls

    if "```" in text and ('"name"' in text or '"tool"' in text):
        matched_blocks: list[str] = []
        for i, m in enumerate(JSON_FENCE_BLOCK.finditer(text)):
            try:
                data = json.loads(m.group(1).strip())
            except json.JSONDecodeError:
                continue
            if isinstance(data, dict) and ("name" in data or "tool" in data) and any(
                k in data for k in ("arguments", "parameters", "args")
            ):
                name = str(data.get("name") or data.get("tool") or "").strip()
                args = data.get("arguments") or data.get("parameters") or data.get("args") or {}
                if isinstance(args, str):
                    try:
                        args = json.loads(args)
                    except json.JSONDecodeError:
                        args = {"raw": args}
                if name:
                    matched_blocks.append(m.group(0))
                    calls.append(
                        {
                            "id": f"call_json_{i}_{random.randint(100, 999)}",
                            "type": "function",
                            "function": {"name": name, "arguments": json.dumps(args if isinstance(args, dict) else {})},
                        }
                    )
        if calls:
            for blk in matched_blocks:
                cleaned = cleaned.replace(blk, "")
            cleaned = cleaned.strip()

    return cleaned, calls


async def _heartbeat(source: Any, since: float, interval: float = 2.0):
    """Iterate an async iterator, but also yield ``(None, seconds_waited)`` whenever ``interval`` seconds pass without output.

    Reasoning models spend minutes silent before the first visible token and some providers send tool-call arguments in one
    piece at the very end. The beats let the UI show progress and keep the SSE connection from looking dead to proxies.
    """
    it = source.__aiter__()
    pending = asyncio.ensure_future(it.__anext__())
    try:
        while True:
            done, _ = await asyncio.wait({pending}, timeout=interval)
            if not done:
                yield None, int(time.monotonic() - since)
                continue
            try:
                item = pending.result()
            except StopAsyncIteration:
                return
            yield item, 0
            pending = asyncio.ensure_future(it.__anext__())
    finally:
        if not pending.done():
            pending.cancel()


async def _single(awaitable: Any):
    yield await awaitable


# ── Client Cache & HTTP Header Hook ───────────────────────────────────────────

_client_cache: dict[str, tuple[BaseChatModel, httpx.AsyncClient | None]] = {}


def _key_tag(api_key: str) -> str:
    return hashlib.sha256(api_key.encode("utf-8")).hexdigest()[:12]


def _cache_key(scope: str, provider: str, model: str, api_key: str, reasoning_effort: str | None = None) -> str:
    suffix = f":{reasoning_effort}" if reasoning_effort else ""
    return f"{scope}:{provider}:{model}:{_key_tag(api_key)}{suffix}"


def invalidate_client_cache(provider: str, api_key: str) -> None:
    prov = normalize_provider(provider)
    tag = _key_tag(api_key)
    stale = [k for k in _client_cache if f":{prov}:" in k and tag in k]
    for k in stale:
        _, http_client = _client_cache.pop(k)
        if http_client is not None:
            try:
                loop = asyncio.get_running_loop()
                loop.create_task(http_client.aclose())
            except RuntimeError:
                pass


async def close_all_cached_clients() -> None:
    for _, http_client in list(_client_cache.values()):
        if http_client is not None:
            try:
                await http_client.aclose()
            except Exception:
                pass
    _client_cache.clear()


def _make_http_async_client(
    provider: str,
    pool_key: str,
    pool_mgr: KeyManager,
    timeout: float = 120.0,
) -> httpx.AsyncClient:
    async def on_response(response: httpx.Response) -> None:
        try:
            await pool_mgr.report_headers(provider, pool_key, dict(response.headers))
        except Exception:
            pass

    return httpx.AsyncClient(
        timeout=httpx.Timeout(connect=15.0, read=timeout, write=30.0, pool=15.0),
        limits=httpx.Limits(max_keepalive_connections=20, max_connections=100),
        event_hooks={"response": [on_response]},
    )


# ── Per-Provider LangChain Builders (Strictly 4 Providers) ────────────────────

def _build_groq(api_key: str, model: str, http_client: httpx.AsyncClient | None, **kwargs: Any) -> BaseChatModel:
    from langchain_groq import ChatGroq

    timeout = kwargs.pop("timeout", 60.0)
    return ChatGroq(
        api_key=api_key,
        model=model,
        max_retries=0,
        timeout=timeout,
        http_async_client=http_client,
        **kwargs,
    )


def _build_google(api_key: str, model: str, http_client: httpx.AsyncClient | None, **kwargs: Any) -> BaseChatModel:
    from langchain_google_genai import ChatGoogleGenerativeAI

    safe_kwargs = {k: v for k, v in kwargs.items() if k not in _GOOGLE_UNSUPPORTED_KWARGS}
    return ChatGoogleGenerativeAI(
        google_api_key=api_key,
        model=model,
        max_retries=0,
        **safe_kwargs,
    )


def _build_cloudflare(api_key: str, model: str, http_client: httpx.AsyncClient | None, **kwargs: Any) -> BaseChatModel:
    from langchain_openai import ChatOpenAI

    account_id, token = parse_cloudflare_key(api_key)
    if not account_id or not token:
        raise ValueError("Cloudflare Workers AI requires both Account ID and API Token.")
    timeout = kwargs.pop("timeout", 120.0)
    kwargs.setdefault("streaming", True)
    kwargs.setdefault("stream_usage", True)
    return ChatOpenAI(
        api_key=token,
        model=model,
        base_url=f"https://api.cloudflare.com/client/v4/accounts/{account_id}/ai/v1",
        http_async_client=http_client,
        max_retries=0,
        timeout=timeout,
        **kwargs,
    )


def _build_nvidia(api_key: str, model: str, http_client: httpx.AsyncClient | None, **kwargs: Any) -> BaseChatModel:
    from langchain_openai import ChatOpenAI

    timeout = kwargs.pop("timeout", 120.0)
    kwargs.setdefault("streaming", True)
    kwargs.setdefault("stream_usage", True)
    return ChatOpenAI(
        api_key=api_key,
        model=model,
        base_url="https://integrate.api.nvidia.com/v1",
        http_async_client=http_client,
        max_retries=0,
        timeout=timeout,
        **kwargs,
    )


_PROVIDER_BUILDERS: dict[str, Callable[..., BaseChatModel]] = {
    "groq": _build_groq,
    "google": _build_google,
    "cloudflare": _build_cloudflare,
    "nvidia": _build_nvidia,
}


def _apply_reasoning_effort(provider: str, kwargs: dict[str, Any], effort: str | None) -> dict[str, Any]:
    if not effort:
        return kwargs
    eff = str(effort).strip().lower()
    budget = {"low": 1024, "medium": 2048, "high": 4096, "max": 8192}.get(eff, 2048)
    kw = dict(kwargs)
    if provider in ("groq", "cloudflare"):
        kw.setdefault("reasoning_effort", eff)
    elif provider == "google":
        kw["thinking_budget"] = min(budget, 8192)
    return kw


class ClientFactory:
    """Factory and cache for LangChain BaseChatModel instances across Lumia's 4 providers."""

    @staticmethod
    def build(
        provider: str,
        api_key: str,
        model: str,
        *,
        pool_mgr: KeyManager | None = None,
        supports_reasoning: bool = False,
        **kwargs: Any,
    ) -> BaseChatModel:
        prov = normalize_provider(provider)
        builder = _PROVIDER_BUILDERS.get(prov)
        if builder is None:
            raise ValueError(f"Unsupported LLM provider '{provider}'. Supported: {SUPPORTED_PROVIDERS}")

        mgr = pool_mgr or key_manager
        reasoning_effort = kwargs.pop("reasoning_effort", None)

        if prov == "nvidia" and (supports_reasoning or any(k in model.lower() for k in ("r1", "glm-5", "thinking", "reasoning"))):
            kwargs.setdefault("timeout", 120.0)

        ck = _cache_key(mgr.scope, prov, model, api_key, reasoning_effort)
        hit = _client_cache.get(ck)
        if hit is not None:
            return hit[0]

        http_client = None if prov == "google" else _make_http_async_client(prov, api_key, mgr, timeout=float(kwargs.get("timeout", 120.0)))
        builder_kwargs = _apply_reasoning_effort(prov, kwargs, reasoning_effort)
        try:
            client = builder(api_key=api_key, model=model, http_client=http_client, **builder_kwargs)
        except (TypeError, ValueError) as err:
            logger.warning("ClientFactory: %s rejected optional kwargs (%s); retrying base kwargs", prov, err)
            client = builder(api_key=api_key, model=model, http_client=http_client, **kwargs)

        _client_cache[ck] = (client, http_client)
        return client

    @staticmethod
    def supported_providers() -> tuple[str, ...]:
        return SUPPORTED_PROVIDERS


# ── Error Classification & Key Scrubbing ──────────────────────────────────────

def _classify_error(exc: Exception) -> str:
    exc_str = str(exc).lower()
    status = getattr(exc, "status_code", None) or getattr(exc, "code", None) or getattr(getattr(exc, "response", None), "status_code", None)
    cls_name = exc.__class__.__name__.lower()

    if status in (429, 421) or "429" in exc_str or "resource_exhausted" in exc_str or "rate limit" in exc_str or "too many requests" in exc_str or "ratelimit" in cls_name:
        return "rate_limit"
    if status == 401 or "401" in exc_str or "invalid api key" in exc_str or "api_key_invalid" in exc_str or "unauthorized" in exc_str:
        return "auth_error"
    if status == 402 or any(k in exc_str for k in ("quota", "exceeded your", "billing", "out of credits", "insufficient_quota")):
        return "quota_exhausted"
    if status == 403 and any(k in exc_str for k in ("permission", "forbidden", "invalid", "api key", "authentication", "authorization")):
        return "auth_error"
    if any(k in exc_str for k in ("failed to parse tool call", "tool_use_failed", "invalid tool call")):
        return "bad_tool_call"  # the model garbled one call's JSON: a retry usually works, the model is not tool-incapable
    if status in (400, 422) and any(k in exc_str for k in ("tool", "function", "bind_tools", "does not support tools")):
        return "unsupported_tools"
    if "timeout" in cls_name or any(k in exc_str for k in ("timeout", "timed out", "readtimeout", "connecttimeout")):
        return "timeout"  # class name too: httpx timeouts often carry an empty message
    if any(k in cls_name for k in ("connecterror", "connectionerror", "networkerror", "remoteprotocolerror")) or any(
            k in exc_str for k in ("connection", "eof", "reset", "network", "dns", "connecterror")):
        return "connection"
    return "fatal"


def _extract_retry_after(exc: Exception) -> float | None:
    for attr in ("headers", "response"):
        obj = getattr(exc, attr, None)
        if obj is None:
            continue
        headers = getattr(obj, "headers", obj)
        getter = getattr(headers, "get", None)
        if getter is None:
            continue
        for hdr in ("retry-after", "x-ratelimit-reset-requests", "x-ratelimit-reset-tokens"):
            raw = getter(hdr)
            secs = parse_duration_seconds(raw)
            if secs is not None:
                return secs
    return None


def _scrub_key(text: str, api_key: str) -> str:
    out = str(text or "")
    if not api_key:
        return out
    for part in (api_key.split(":", 1) if ":" in api_key else [api_key]):
        if len(part) > 8:
            out = out.replace(part, f"...{part[-4:]}")
    return out


# ── OpenAI Schema / Message <-> LangChain Adapters ────────────────────────────

def _clean_gemini_schema(node: Any) -> Any:
    if isinstance(node, list):
        return [_clean_gemini_schema(item) for item in node]
    if not isinstance(node, dict):
        return node
    cleaned: dict[str, Any] = {}
    for k, v in node.items():
        if k in _GEMINI_DROP_SCHEMA_KEYS:
            continue
        cleaned[k] = _clean_gemini_schema(v)
    if cleaned.get("type") == "object" and not cleaned.get("properties"):
        cleaned.pop("required", None)
    return cleaned


def _normalize_tools(tools: Optional[List[dict]], provider: str) -> list[dict]:
    if not tools:
        return []
    normalized: list[dict] = []
    for t in tools:
        if not isinstance(t, dict):
            continue
        if t.get("type") == "function" and isinstance(t.get("function"), dict):
            fn = dict(t["function"])
        elif "name" in t:
            fn = {
                "name": t.get("name", ""),
                "description": t.get("description", ""),
                "parameters": t.get("parameters") or {"type": "object", "properties": {}},
            }
        else:
            normalized.append(t)
            continue

        params = fn.get("parameters") or {"type": "object", "properties": {}}
        if provider == "google":
            params = _clean_gemini_schema(params)
        fn["parameters"] = params
        normalized.append({"type": "function", "function": fn})
    return normalized


def _parse_args_dict(raw: Any) -> dict[str, Any]:
    if isinstance(raw, dict):
        return raw
    if isinstance(raw, str) and raw.strip():
        try:
            parsed = json.loads(raw)
            if isinstance(parsed, dict):
                return parsed
            return {"value": parsed}
        except json.JSONDecodeError:
            return {"raw": raw}
    return {}


def _messages_to_langchain(messages: List[Dict[str, Any]], system: str) -> list[BaseMessage]:
    lc: list[BaseMessage] = []
    if system:
        lc.append(SystemMessage(content=system))

    call_id_to_name: dict[str, str] = {}
    for msg in messages:
        role = msg.get("role", "user")
        content = msg.get("content") or ""
        if role == "system":
            if content:
                lc.append(SystemMessage(content=str(content)))
        elif role == "user":
            lc.append(HumanMessage(content=str(content)))
        elif role == "assistant":
            raw_tcs = msg.get("tool_calls") or []
            lc_tcs: list[dict[str, Any]] = []
            extra_kwargs: dict[str, Any] = {}
            for idx, tc in enumerate(raw_tcs):
                tc_id = str(tc.get("id") or f"call_{idx}")
                fn = tc.get("function") or {}
                fn_name = str(fn.get("name") or tc.get("name") or "")
                fn_args = _parse_args_dict(fn.get("arguments") if "function" in tc else tc.get("args", tc.get("arguments", {})))
                if fn_name:
                    call_id_to_name[tc_id] = fn_name
                    lc_tcs.append({"id": tc_id, "name": fn_name, "args": fn_args, "type": "tool_call"})
                if tc.get("thought_signature"):
                    extra_kwargs.setdefault("__gemini_function_call_thought_signatures__", {})[tc_id] = tc["thought_signature"]
            lc.append(AIMessage(content=str(content), tool_calls=lc_tcs, additional_kwargs=extra_kwargs))
        elif role == "tool":
            tc_id = str(msg.get("tool_call_id") or "")
            tool_name = str(msg.get("name") or call_id_to_name.get(tc_id) or "tool")
            lc.append(ToolMessage(content=str(content), tool_call_id=tc_id, name=tool_name))
    return lc


def _extract_text_from_content(content: Any) -> str:
    if isinstance(content, str):
        return content
    if isinstance(content, list):
        parts: list[str] = []
        for item in content:
            if isinstance(item, str):
                parts.append(item)
            elif isinstance(item, dict):
                itype = str(item.get("type") or "").lower()
                if itype in ("thinking", "thought", "reasoning"):
                    continue
                if "text" in item and item["text"]:
                    parts.append(str(item["text"]))
        return "".join(parts)
    return ""


def _extract_usage_tokens(obj: Any, messages: List[Dict[str, Any]], output_text: str) -> tuple[int, int, int]:
    in_tok = 0
    out_tok = 0
    usage = getattr(obj, "usage_metadata", None)
    if isinstance(usage, dict):
        in_tok = int(usage.get("input_tokens") or usage.get("prompt_tokens") or 0)
        out_tok = int(usage.get("output_tokens") or usage.get("completion_tokens") or 0)
    resp_meta = getattr(obj, "response_metadata", None)
    if (not in_tok or not out_tok) and isinstance(resp_meta, dict):
        u = resp_meta.get("token_usage") or resp_meta.get("usage") or resp_meta.get("usage_metadata") or {}
        if isinstance(u, dict):
            in_tok = in_tok or int(u.get("prompt_tokens") or u.get("input_tokens") or u.get("prompt_token_count") or 0)
            out_tok = out_tok or int(u.get("completion_tokens") or u.get("output_tokens") or u.get("candidates_token_count") or 0)
    if not in_tok and messages:
        in_tok = max(1, sum(len(str(m.get("content") or "")) for m in messages) // 4)
    if not out_tok and output_text:
        out_tok = max(1, len(output_text) // 4)
    return in_tok, out_tok, in_tok + out_tok


def _lc_tool_calls_to_openai(msg: Any) -> list[dict]:
    """Convert LangChain AIMessage/AIMessageChunk tool_calls into Lumia's OpenAI dict format."""
    tcs = getattr(msg, "tool_calls", None) or []
    add_kw = getattr(msg, "additional_kwargs", None) or {}
    sigs = add_kw.get("__gemini_function_call_thought_signatures__") or {}
    out: list[dict] = []
    for i, tc in enumerate(tcs):
        if not isinstance(tc, dict):
            continue
        tc_id = str(tc.get("id") or f"call_{i}_{random.randint(100, 999)}")
        name = str(tc.get("name") or "")
        args = tc.get("args", {})
        if not name:
            continue
        item: dict[str, Any] = {
            "id": tc_id,
            "type": "function",
            "function": {
                "name": name,
                "arguments": json.dumps(args) if isinstance(args, dict) else str(args),
            },
        }
        if tc_id in sigs:
            item["thought_signature"] = sigs[tc_id]
        out.append(item)
    return out


# ── Lumia LLMProvider Bridge with Key Rotation & Fallback ─────────────────────

class LumiaLLMBridge(LLMProvider):
    """
    Lumia `LLMProvider` backed by `ClientFactory`, `KeyManager` rotation, and dynamic catalog routing.
    Supports both user-scoped key pools and Lumia's server-wide rotated pools.
    """

    def __init__(
        self,
        provider: str = "auto",
        default_model: str = "auto",
        *,
        pool_manager: KeyManager | None = None,
        fallback_manager: KeyManager | None = None,
        credential_source: str = "auto",
        user_id: str = "",
        app_id: str = "assistant",
        allow_provider_fallback: bool = True,
    ) -> None:
        self.provider = normalize_provider(provider) if provider else "auto"
        self.default_model = (default_model or "auto").strip() or "auto"
        self.pool_manager = pool_manager or key_manager
        self.fallback_manager = fallback_manager
        self.credential_source = (credential_source or "auto").strip().lower()
        self.user_id = user_id
        self.app_id = app_id
        self.allow_provider_fallback = allow_provider_fallback

    async def _resolve_candidates(
        self,
        override_model: Optional[str],
        needs_tools: bool,
    ) -> list[tuple[str, str, KeyManager, dict[str, Any]]]:
        """Return ordered `(provider, model_id, KeyManager, capabilities)` tuples to attempt."""
        req = (override_model or self.default_model or "auto").strip()
        pref = self.provider

        # Support inline "provider:model" overrides
        head, sep, rest = req.partition(":")
        norm_head = normalize_provider(head)
        if sep and norm_head in SUPPORTED_PROVIDERS and rest.strip():
            pref = norm_head
            req = rest.strip()

        req_caps = {"needs_tools": True} if needs_tools else None

        candidates: list[tuple[str, str, KeyManager, dict[str, Any]]] = []
        allow_fb_mgr = self.credential_source == "auto" and self.fallback_manager is not None

        def _pick_mgr(prov: str) -> KeyManager | None:
            if self.pool_manager.has_keys(prov):
                return self.pool_manager
            if allow_fb_mgr and self.fallback_manager and self.fallback_manager.has_keys(prov):
                return self.fallback_manager
            return None

        class _CompositeKeyView:
            def __init__(self, prim: KeyManager, fb: KeyManager | None) -> None:
                self._prim = prim
                self._fb = fb

            def has_keys(self, provider: str) -> bool:
                return self._prim.has_keys(provider) or (self._fb is not None and self._fb.has_keys(provider))

            def has_hot_keys(self, provider: str) -> bool:
                return self._prim.has_hot_keys(provider) or (self._fb is not None and self._fb.has_hot_keys(provider))

        routing_mgr: Any = _CompositeKeyView(self.pool_manager, self.fallback_manager if allow_fb_mgr else None)

        try:
            route_res = await model_router.route(
                provider_preference=pref,
                requested_model=req,
                required_capabilities=req_caps,
                pool_manager=routing_mgr,
                allow_fallback=self.allow_provider_fallback and (pref == "auto"),
            )
            max_per_provider = 1 if (not route_res.fallback_allowed and req != "auto") else (5 if pref != "auto" else 20)
            for c in route_res.candidates:
                mgr = _pick_mgr(c.provider)
                if mgr is not None:
                    candidates.append((c.provider, c.model_id, mgr, c.capabilities))
                # If explicit model also exists in Lumia's fallback pool under auto credentials, keep it as backup
                if allow_fb_mgr and self.fallback_manager and mgr is not self.fallback_manager and self.fallback_manager.has_keys(c.provider):
                    candidates.append((c.provider, c.model_id, self.fallback_manager, c.capabilities))
                if len(candidates) >= max_per_provider:
                    break
        except Exception as exc:
            mgr = _pick_mgr(pref) if pref != "auto" else None
            if pref != "auto" and req != "auto" and mgr is not None:
                candidates.append((pref, req, mgr, {}))
            else:
                logger.warning("LumiaLLMBridge routing failed: %s", exc)

        return candidates

    async def stream(
        self,
        messages: List[Dict[str, Any]],
        system: str,
        tools: Optional[List[dict]] = None,
        model: Optional[str] = None,
    ) -> AsyncIterator[StreamChunk]:
        needs_tools = bool(tools)
        candidates = await self._resolve_candidates(model, needs_tools)

        if not candidates:
            target = self.provider if self.provider != "auto" else "any configured provider"
            raise LlmError("auth", f"No API key or discovered model ready for {target}. Add a key for Groq, Google, "
                                   "Cloudflare or NVIDIA NIM in Settings > Models, or pick an available model.")

        lc_messages = _messages_to_langchain(messages, system)
        trail: list[FallbackAttempt] = []
        last_error_msg = ""
        last_error: LlmError | None = None

        for step_idx, (cand_prov, cand_model, mgr, caps) in enumerate(candidates, 1):
            norm_tools = _normalize_tools(tools, cand_prov) if tools else []
            rate_limit_rotations = 0
            transient_retries = 0
            max_rotations = 4
            t0 = time.monotonic()

            while True:
                api_key = ""
                lease_id = ""
                emitted_visible_text = False

                try:
                    api_key, lease_id = await mgr.acquire_key_with_lease(cand_prov)
                except CoolingError as cool_exc:
                    wait_secs = cool_exc.pool_ready_at - time.monotonic()
                    if 0 < wait_secs <= 40.0 and not self.allow_provider_fallback:  # pinned model: waiting beats failing the whole agent turn
                        await asyncio.sleep(wait_secs + 0.05)
                        continue
                    trail.append(
                        FallbackAttempt(
                            step=step_idx,
                            provider=cand_prov,
                            model_id=cand_model,
                            outcome="pool_cooling",
                            latency_ms=int((time.monotonic() - t0) * 1000),
                        )
                    )
                    last_error_msg = f"All keys for {cand_prov} are temporarily rate-limited (cooldown {max(1, int(wait_secs))}s)."
                    last_error = LlmError("rate_limit", last_error_msg, max(1.0, wait_secs))
                    break
                except RuntimeError as rt_exc:
                    trail.append(
                        FallbackAttempt(
                            step=step_idx,
                            provider=cand_prov,
                            model_id=cand_model,
                            outcome="pool_exhausted",
                            latency_ms=int((time.monotonic() - t0) * 1000),
                        )
                    )
                    last_error_msg = str(rt_exc)
                    last_error = LlmError("quota", last_error_msg)
                    break

                try:
                    client = ClientFactory.build(
                        cand_prov,
                        api_key,
                        cand_model,
                        pool_mgr=mgr,
                        supports_reasoning=bool(caps.get("supports_reasoning")),
                    )
                    runnable: Any = client.bind_tools(norm_tools) if norm_tools else client

                    # Accumulators across stream
                    text_parts: list[str] = []
                    stream_buf = ""
                    in_markup_tool_call = False
                    chunk_agg: AIMessageChunk | None = None
                    final_msg: AIMessage | None = None
                    ttft_ms: int | None = None
                    tool_progress: dict[int, dict] = {}
                    last_progress = 0

                    # Every provider streams, tools included (Cloudflare too: chunks arrive incrementally). Non-streaming is
                    # only for models the catalog marks as unable to stream, and a failed stream retries via ainvoke below.
                    use_invoke_only = caps.get("supports_streaming") is False
                    source = _single(runnable.ainvoke(lc_messages)) if use_invoke_only else runnable.astream(lc_messages)
                    try:
                        async for chunk, waited in _heartbeat(source, t0):
                            if chunk is None:  # silence: the model is reasoning or still generating tool-call arguments
                                yield StreamChunk(type="thinking", progress={"seconds": waited})
                                continue
                            if use_invoke_only:
                                final_msg = chunk
                                ttft_ms = int((time.monotonic() - t0) * 1000)
                                raw_txt = _extract_text_from_content(getattr(final_msg, "content", ""))
                                if raw_txt:
                                    text_parts.append(raw_txt)
                                continue
                            if ttft_ms is None:
                                ttft_ms = int((time.monotonic() - t0) * 1000)
                            if isinstance(chunk, AIMessageChunk):
                                chunk_agg = chunk if chunk_agg is None else (chunk_agg + chunk)
                                for tcc in getattr(chunk, "tool_call_chunks", None) or []:
                                    slot = tool_progress.setdefault(tcc.get("index") or 0, {"name": "", "chars": 0})
                                    slot["name"] = slot["name"] or (tcc.get("name") or "")
                                    slot["chars"] += len(tcc.get("args") or "")
                                written = sum(v["chars"] for v in tool_progress.values())
                                if tool_progress and written - last_progress >= 1500:  # a long write: show it is alive
                                    last_progress = written
                                    yield StreamChunk(type="tool_progress", progress={
                                        "name": next((v["name"] for v in tool_progress.values() if v["name"]), ""), "chars": written})
                            delta_txt = _extract_text_from_content(getattr(chunk, "content", ""))
                            if not delta_txt:
                                continue
                            text_parts.append(delta_txt)
                            stream_buf += delta_txt

                            # Suppress raw <tool_call>...</tool_call> markup from streaming visibly to UI
                            if not in_markup_tool_call:
                                tag_pos = stream_buf.find("<tool_call>")
                                if tag_pos >= 0:
                                    prefix = stream_buf[:tag_pos]
                                    if prefix:
                                        emitted_visible_text = True
                                        yield StreamChunk(type="text_delta", text=prefix)
                                    stream_buf = stream_buf[tag_pos:]
                                    in_markup_tool_call = True
                                elif "<" in stream_buf[-12:]:
                                    # Hold short trailing '<' fragment in case '<tool_call>' spans chunk boundary
                                    lt = stream_buf.rfind("<")
                                    safe = stream_buf[:lt]
                                    if safe:
                                        emitted_visible_text = True
                                        yield StreamChunk(type="text_delta", text=safe)
                                    stream_buf = stream_buf[lt:]
                                else:
                                    emitted_visible_text = True
                                    yield StreamChunk(type="text_delta", text=stream_buf)
                                    stream_buf = ""
                            else:
                                if "</tool_call>" in stream_buf:
                                    end_pos = stream_buf.rfind("</tool_call>") + len("</tool_call>")
                                    stream_buf = stream_buf[end_pos:]
                                    in_markup_tool_call = False
                    except Exception as stream_exc:
                        # If streaming with tools failed before emitting output, retry once via ainvoke
                        if norm_tools and not use_invoke_only and not emitted_visible_text and _classify_error(stream_exc) == "fatal":
                            logger.debug("%s astream with tools fell back to ainvoke: %s", cand_prov, stream_exc)
                            text_parts.clear()
                            stream_buf = ""
                            chunk_agg = None
                            use_invoke_only = True  # the reply below is delivered whole, not streamed
                            async for final_msg, waited in _heartbeat(_single(runnable.ainvoke(lc_messages)), t0):
                                if final_msg is None:
                                    yield StreamChunk(type="thinking", progress={"seconds": waited})
                                    continue
                                raw_txt = _extract_text_from_content(getattr(final_msg, "content", ""))
                                if raw_txt:
                                    text_parts.append(raw_txt)
                        else:
                            raise

                    full_text = "".join(text_parts)
                    msg_obj = final_msg or chunk_agg
                    openai_tcs = _lc_tool_calls_to_openai(msg_obj) if msg_obj is not None else []

                    # Rescue XML/JSON tool calls if model emitted them as text
                    if norm_tools and not openai_tcs and full_text:
                        cleaned_text, rescued_tcs = parse_text_tool_calls(full_text)
                        if rescued_tcs:
                            openai_tcs = rescued_tcs
                            if not emitted_visible_text and cleaned_text:
                                emitted_visible_text = True
                                yield StreamChunk(type="text_delta", text=cleaned_text)
                            stream_buf = ""

                    # Flush any remaining buffered non-tool-call text
                    if stream_buf and not in_markup_tool_call and not openai_tcs:
                        emitted_visible_text = True
                        yield StreamChunk(type="text_delta", text=stream_buf)
                    elif use_invoke_only and full_text and not openai_tcs and not emitted_visible_text:
                        emitted_visible_text = True
                        yield StreamChunk(type="text_delta", text=full_text)
                    elif use_invoke_only and openai_tcs and full_text and not emitted_visible_text:
                        clean_only, _ = parse_text_tool_calls(full_text)
                        if clean_only:
                            emitted_visible_text = True
                            yield StreamChunk(type="text_delta", text=clean_only)

                    latency_ms = int((time.monotonic() - t0) * 1000)
                    in_tok, out_tok, tot_tok = _extract_usage_tokens(msg_obj, messages, full_text)
                    yield StreamChunk(type="usage", usage={
                        "input_tokens": in_tok, "output_tokens": out_tok, "total_tokens": tot_tok,
                        "provider": cand_prov, "model": cand_model, "estimated": not bool(getattr(msg_obj, "usage_metadata", None))})
                    await mgr.report_success(cand_prov, api_key, tokens_used=tot_tok, latency_ms=latency_ms, lease_id=lease_id)

                    endpoint_id = f"{cand_prov}::{cand_model}"
                    await catalog_store.update_observed_metrics(endpoint_id, success=True, latency_ms=latency_ms)
                    trail.append(FallbackAttempt(step=step_idx, provider=cand_prov, model_id=cand_model, outcome="success", latency_ms=latency_ms))
                    await self._record_trace(
                        requested_model=model or self.default_model,
                        selected_provider=cand_prov,
                        selected_model=cand_model,
                        mgr=mgr,
                        api_key=api_key,
                        status="success",
                        latency_ms=latency_ms,
                        ttft_ms=ttft_ms,
                        in_tok=in_tok,
                        out_tok=out_tok,
                        tools_used=bool(openai_tcs),
                        rotation_occurred=(rate_limit_rotations > 0),
                        fallback_occurred=(step_idx > 1),
                        trail=trail,
                    )

                    if openai_tcs:
                        yield StreamChunk(type="tool_calls", tool_calls=openai_tcs)
                        yield StreamChunk(type="finish", finish_reason="tool_calls")
                    else:
                        yield StreamChunk(type="finish", finish_reason="stop")
                    return

                except Exception as exc:
                    err_class = _classify_error(exc)
                    safe_err = _scrub_key(str(exc), api_key)
                    last_error = llm_error_from(exc, err_class, safe_err[:300])
                    latency_ms = int((time.monotonic() - t0) * 1000)

                    exc_headers = getattr(exc, "headers", None) or getattr(getattr(exc, "response", None), "headers", None)
                    if api_key and exc_headers:
                        await mgr.report_headers(cand_prov, api_key, exc_headers)

                    if emitted_visible_text:
                        await mgr.release_lease(cand_prov, api_key, lease_id)
                        err = llm_error_from(exc, err_class, f"Stream interrupted ({cand_prov}): {safe_err[:200]}")
                        err.partial = True  # visible text already went out: the caller must not blindly retry
                        raise err from None

                    if err_class == "rate_limit" and rate_limit_rotations < max_rotations:
                        retry_after = _extract_retry_after(exc)
                        await mgr.report_rate_limit(cand_prov, api_key, retry_after, lease_id=lease_id)
                        invalidate_client_cache(cand_prov, api_key)
                        rate_limit_rotations += 1
                        continue

                    if err_class in ("quota_exhausted", "auth_error"):
                        await mgr.report_quota_exhausted(
                            cand_prov,
                            api_key,
                            auth_failed=(err_class == "auth_error"),
                            lease_id=lease_id,
                        )
                        invalidate_client_cache(cand_prov, api_key)
                        if rate_limit_rotations < max_rotations and mgr.has_hot_keys(cand_prov):
                            rate_limit_rotations += 1
                            continue
                        trail.append(FallbackAttempt(step=step_idx, provider=cand_prov, model_id=cand_model, outcome=err_class, latency_ms=latency_ms))
                        last_error_msg = f"{cand_prov} {err_class.replace('_', ' ')}: {safe_err[:220]}"
                        break

                    if err_class == "unsupported_tools":
                        await mgr.release_lease(cand_prov, api_key, lease_id)
                        await catalog_store.update_observed_metrics(f"{cand_prov}::{cand_model}", success=False, supports_tools=False)
                        trail.append(FallbackAttempt(step=step_idx, provider=cand_prov, model_id=cand_model, outcome="unsupported_tools", latency_ms=latency_ms))
                        last_error_msg = f"Model '{cand_model}' on {cand_prov} does not support native tools: {safe_err[:180]}"
                        break

                    if err_class in ("timeout", "connection", "bad_tool_call") and transient_retries < 2:
                        await mgr.release_lease(cand_prov, api_key, lease_id)
                        transient_retries += 1
                        await asyncio.sleep(0.4)
                        continue

                    await mgr.release_lease(cand_prov, api_key, lease_id)
                    await catalog_store.update_observed_metrics(f"{cand_prov}::{cand_model}", success=False, latency_ms=latency_ms)
                    trail.append(FallbackAttempt(step=step_idx, provider=cand_prov, model_id=cand_model, outcome=err_class, latency_ms=latency_ms))
                    last_error_msg = f"{cand_prov} error ({err_class}): {safe_err[:240]}"
                    logger.warning("LumiaLLMBridge candidate failed provider=%s model=%s: %s", cand_prov, cand_model, safe_err[:240])
                    break

        await self._record_trace(
            requested_model=model or self.default_model,
            selected_provider=candidates[-1][0],
            selected_model=candidates[-1][1],
            mgr=candidates[-1][2],
            api_key="",
            status="error",
            latency_ms=0,
            ttft_ms=None,
            in_tok=0,
            out_tok=0,
            tools_used=False,
            rotation_occurred=False,
            fallback_occurred=(len(trail) > 1),
            trail=trail,
            error_type=last_error_msg[:120],
        )
        if last_error is None:
            last_error = LlmError("overloaded", last_error_msg or "All configured keys and fallback models failed.")
        elif last_error_msg:
            last_error.args = (last_error_msg,)
        raise last_error

    async def _record_trace(
        self,
        *,
        requested_model: str,
        selected_provider: str,
        selected_model: str,
        mgr: KeyManager,
        api_key: str,
        status: str,
        latency_ms: int,
        ttft_ms: int | None,
        in_tok: int,
        out_tok: int,
        tools_used: bool,
        rotation_occurred: bool,
        fallback_occurred: bool,
        trail: list[FallbackAttempt],
        error_type: str | None = None,
    ) -> None:
        raw = api_key.split(":", 1)[1] if (selected_provider == "cloudflare" and ":" in api_key) else api_key
        key_id = f"...{raw[-4:]}" if len(raw) >= 4 else "key-????"
        trace = InvocationTrace(
            trace_id=f"tr-{uuid.uuid4().hex[:12]}",
            user_id=self.user_id or None,
            app_id=self.app_id,
            timestamp=datetime.now(timezone.utc),
            requested_model=requested_model,
            provider_preference=self.provider,
            selected_provider=selected_provider,
            selected_model_id=selected_model,
            credential_source="user" if mgr.scope.startswith("user:") else "lumia",
            selected_key_identifier=key_id,
            attempt_number=len(trail) or 1,
            rotation_occurred=rotation_occurred,
            fallback_occurred=fallback_occurred,
            attempt_trail=trail,
            status=status,
            latency_ms=latency_ms,
            time_to_first_token_ms=ttft_ms,
            input_tokens=in_tok,
            output_tokens=out_tok,
            total_tokens=in_tok + out_tok,
            tools_used=tools_used,
            error_type=error_type,
        )
        await catalog_store.log_invocation_trace(trace.model_dump(mode="json"))


async def get_llm_for_request(
    provider: str = "auto",
    model: str = "auto",
    *,
    pool_manager: KeyManager | None = None,
    fallback_manager: KeyManager | None = None,
    credential_source: str = "auto",
    user_id: str = "",
    app_id: str = "assistant",
    allow_provider_fallback: bool = True,
) -> LumiaLLMBridge:
    """Create a configured `LumiaLLMBridge` bound to the active key manager and dynamic router."""
    return LumiaLLMBridge(
        provider=provider,
        default_model=model,
        pool_manager=pool_manager or key_manager,
        fallback_manager=fallback_manager,
        credential_source=credential_source,
        user_id=user_id,
        app_id=app_id,
        allow_provider_fallback=allow_provider_fallback,
    )
