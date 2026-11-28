from __future__ import annotations

import asyncio
import inspect
import json
import re
import logging
from dataclasses import dataclass, field
from typing import Any, Callable, Dict, List, Optional

logger = logging.getLogger(__name__)


@dataclass
class ToolDefinition:
    """Tool definition contract inspired by DeepSeek Harness dsh-tools."""
    name: str
    description: str
    parameters: dict  # JSON Schema object
    fn: Callable[..., Any]
    is_concurrency_safe: bool = False


@dataclass
class ToolContext:
    """Per-turn context handed to tool factories so tools act as the current user."""
    user_id: str
    session: Any  # Session
    services: Any  # RuntimeContext
    events: List[dict] = field(default_factory=list)
    cache: dict = field(default_factory=dict)  # per-turn scratch space shared by a tool factory and its context provider

    @property
    def project_id(self) -> str:
        return self.session.meta.get("project_id", "") if self.session is not None else ""

    def emit(self, event: dict) -> None:
        """Queue a UI event (file_changed, timeline_patch, ...) to be streamed to the client."""
        self.events.append(event)

    def drain(self) -> List[dict]:
        out, self.events = self.events, []
        return out


MAX_TOOL_RESULT_CHARS = 20000


async def invoke_tool(fn: Callable[..., Any], args: dict) -> Any:
    """Call a tool function, dropping arguments it does not declare (models often invent extras).

    Dict results get an ``ignored_args`` note so the model knows what was not applied.
    """
    ignored: List[str] = []
    try:
        params = inspect.signature(fn).parameters
        if not any(p.kind is inspect.Parameter.VAR_KEYWORD for p in params.values()):
            ignored = [k for k in args if k not in params]
            args = {k: v for k, v in args.items() if k in params}
    except (TypeError, ValueError):
        pass
    result = fn(**args)
    if inspect.isawaitable(result):
        result = await result
    if ignored and isinstance(result, dict):
        result = {**result, "ignored_args": ignored}
    return result


def format_tool_result(raw: Any) -> str:
    text = raw if isinstance(raw, str) else json.dumps(raw, default=str, ensure_ascii=False)
    if len(text) > MAX_TOOL_RESULT_CHARS:
        text = text[:MAX_TOOL_RESULT_CHARS] + "\n... [truncated]"
    return text


class ToolRegistry:
    """Scoped registry for tools available to an agent or application."""

    def __init__(self) -> None:
        self._tools: Dict[str, ToolDefinition] = {}

    def register(self, tool: ToolDefinition) -> None:
        self._tools[tool.name] = tool

    def unregister(self, name: str) -> None:
        self._tools.pop(name, None)

    def get(self, name: str) -> Optional[ToolDefinition]:
        return self._tools.get(name)

    def to_openai_schemas(self) -> List[dict]:
        """Format tools into OpenAI-compatible function schemas for LLM tool selection."""
        schemas = []
        for tool in self._tools.values():
            schemas.append(
                {
                    "type": "function",
                    "function": {
                        "name": tool.name,
                        "description": tool.description,
                        "parameters": tool.parameters,
                    },
                }
            )
        return schemas

    def list_tools(self) -> List[ToolDefinition]:
        return list(self._tools.values())


_FAIL_EXIT = re.compile(r'"exit_code": (?!0\b)-?\d+')
LOOP_HINT = (
    "\n[hint] This exact call already failed earlier in this conversation. Do not repeat it: read the error, "
    "change the approach (different command/arguments, fix the root cause, or inspect the file/logs first)."
)


def looks_failed(result: str, is_error: bool) -> bool:
    return is_error or result.startswith('{"error"') or bool(_FAIL_EXIT.search(result[:400]))


@dataclass
class _Prepared:
    call_id: str
    name: str
    args: dict
    tool: Optional[ToolDefinition]
    bad_args: bool


def _prepare(call: dict, registry: ToolRegistry) -> _Prepared:
    fn_data = call.get("function", {})
    raw_args = fn_data.get("arguments", "{}")
    bad_args = False
    try:
        args = json.loads(raw_args) if isinstance(raw_args, str) and raw_args.strip() else (raw_args or {})
        if isinstance(raw_args, str) and not raw_args.strip():
            args = {}
        if not isinstance(args, dict):
            raise ValueError("arguments must be a JSON object")
    except (json.JSONDecodeError, ValueError):
        args, bad_args = {}, True  # usually a truncated model output: reported, not silently emptied
    name = fn_data.get("name", "")
    return _Prepared(call.get("id", ""), name, args, registry.get(name), bad_args)


async def _run_one(p: _Prepared) -> tuple:
    """Execute one prepared call -> (result_str, is_error)."""
    if p.tool is None:
        return f"Error: Tool '{p.name}' not found.", True
    if p.bad_args:
        return (f"Error: the arguments for '{p.name}' were not valid JSON (the output may have been cut off). "
                "Retry with smaller content, e.g. fewer/shorter files per call."), True
    try:
        return format_tool_result(await invoke_tool(p.tool.fn, p.args)), False
    except Exception as exc:
        logger.error("Tool '%s' raised: %s", p.name, exc, exc_info=True)
        return f"Error executing tool '{p.name}': {exc}", True


async def execute_tool_batch(
    tool_calls: List[dict],
    registry: ToolRegistry,
    session: Any,  # Session — avoid circular import
) -> List[dict]:
    """
    Execute a batch of tool calls with barrier-aware scheduling (DeepSeek Harness invariants):

    1. every tool/call is recorded to the log first, in model order
    2. consecutive concurrency-safe tools run in parallel; an exclusive tool is a barrier that waits for
       everything before it and runs alone
    3. errors are captured fail-closed and returned as structured results
    4. tool/result events are committed in the order the model issued the calls
    5. an identical call that failed before gets a hint to change approach
    """
    prepared = [_prepare(c, registry) for c in tool_calls]
    for p in prepared:
        session.append("tool/call", {"tool_call_id": p.call_id, "name": p.name, "arguments": p.args}, surface_op="skip")

    outcomes: List[tuple] = [("", False)] * len(prepared)
    i = 0
    while i < len(prepared):
        if prepared[i].tool is not None and prepared[i].tool.is_concurrency_safe and not prepared[i].bad_args:
            j = i
            while (j < len(prepared) and prepared[j].tool is not None and prepared[j].tool.is_concurrency_safe
                   and not prepared[j].bad_args):
                j += 1
            outcomes[i:j] = await asyncio.gather(*(_run_one(p) for p in prepared[i:j]))
            i = j
        else:
            outcomes[i] = await _run_one(prepared[i])
            i += 1

    recent: list = session.recent_calls if hasattr(session, "recent_calls") else []
    results = []
    for p, (result_str, is_error) in zip(prepared, outcomes):
        key = (p.name, json.dumps(p.args, sort_keys=True, default=str))
        failed = looks_failed(result_str, is_error)
        if failed and (key, True) in recent and p.tool is not None:
            result_str += LOOP_HINT
        recent.append((key, failed))
        del recent[:-8]
        session.append("tool/result", {"tool_call_id": p.call_id, "name": p.name, "result": result_str,
                                       "is_error": is_error}, surface_op="append")
        results.append({"role": "tool", "tool_call_id": p.call_id, "name": p.name, "content": result_str,
                        "is_error": is_error})
    return results
