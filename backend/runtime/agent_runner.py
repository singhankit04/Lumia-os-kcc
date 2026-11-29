from __future__ import annotations

import asyncio
import json
import logging
import random
import re
import time
from typing import AsyncIterator, Callable

from . import obs
from .compaction import calibrate, history_budget_chars, maybe_summarise, request_chars
from .events import SessionEvent
from .session import Session
from .approvals import default_preview
from .llm import LLMProvider, LlmError
from .models import profile_for
from .speech import VOICE_BLOCK
from connector.core import Policy
from .tools import UNTRUSTED_RULE, ToolContext, ToolRegistry, execute_tool_batch, looks_failed
from .prompt import PromptAssembler
from .registry import AppDefinition, AppRegistry

logger = logging.getLogger(__name__)

MAX_STEPS = 8
HISTORY_CHAR_BUDGET = 90_000
NUDGE = (
    "[system reminder] You have not used any tools yet. Do not just describe or plan: start doing the work now "
    "by calling tools. Only reply without tools if you truly need information from the user."
)
MAX_NUDGES = 2
# A text-only reply is only a stall when it promises work ("Let me...", "I'll...") instead of doing it.
INTENT = re.compile(r"\b(i'll|i will|i'm going to|let me|let's|first,? i|next,? i|here'?s (the|my) plan|plan:)", re.I)
WRAP_UP = "[system reminder] Only {n} steps are left in this turn. Finish the essentials, make sure the project runs, and then summarise."
STALL_WARN = ("[system reminder] The last steps all failed. Stop repeating the same approach: re-read the error, inspect the "
              "relevant file or logs, and try something different. If you are blocked, say exactly what is blocking you.")
DEFAULT_STALLED_STEPS = 5
STOP_NOTES = {
    "max_steps": "I reached the step limit for this turn. Say \"continue\" and I will pick up from here.",
    "timeout": "I ran out of time for this turn. Say \"continue\" and I will pick up from here.",
    "stuck": "I stopped because the last several attempts failed in the same way. Tell me how you would like to proceed, or say \"continue\" to try again.",
}
MAX_LLM_TRIES = 3  # provider calls per step for 429/5xx/timeouts
BACKOFF_BASE = 1.0  # seconds, doubled each retry, with jitter
BACKOFF_MAX = 20.0
MAX_COMPACTIONS = 2  # history halvings tried after a context_overflow before giving up
ERROR_NOTES = {
    "rate_limit": "The AI provider is rate-limiting requests right now. Try again in a moment.",
    "overloaded": "The AI provider is overloaded or unavailable. Try again in a moment.",
    "timeout": "The AI provider took too long to answer. Try again.",
    "context_overflow": "This conversation is too long for the model. Start a new chat or ask for a summary.",
    "auth": "No working AI credentials are available. Check your API keys in Settings > Models.",
    "quota": "AI usage limit reached for now.",
    "bad_request": "The AI provider rejected the request.",
}
MEMORY_NOTE = (
    "Use the remember tool to save durable facts or preferences the user shares (name, stack, style, goals). "
    "Never store secrets."
)


class AgentRunner:
    def __init__(
        self,
        llm_provider: LLMProvider,
        prompt_assembler: PromptAssembler,
        app_registry: AppRegistry,
        services: object = None,
        model: str | None = None,
        sleep: Callable | None = None,
    ) -> None:
        self._sleep = sleep or asyncio.sleep  # injectable so tests do not wait out the backoff
        self.model = model  # per-app model override from routing (None = adapter default)
        self.services = services  # RuntimeContext, handed to tool factories
        self.llm_provider = llm_provider
        self.prompt_assembler = prompt_assembler
        self.app_registry = app_registry

    async def _memory_block(self, session: Session, user_message: str) -> str:
        """Personal memory for this user (profile, ranked facts, past conversations, live work), injected into every app."""
        data = getattr(self.services, "data", None)
        if data is None or not session.user_id:
            return ""
        memory = getattr(self.services, "memory", None)
        if memory is not None:
            try:
                return await memory.context_block(session.user_id, user_message, session.app_id, session.id)
            except Exception as exc:
                logger.warning("memory context failed, using basic recall: %s", exc)
        try:
            relevant = await data.search_memories(session.user_id, user_message, 6)
            recent = await data.search_memories(session.user_id, "", 6)
        except Exception as exc:
            logger.warning("memory lookup failed: %s", exc)
            return ""
        seen, lines = set(), []
        for m in relevant + recent:
            if m["id"] not in seen and len(lines) < 10:
                seen.add(m["id"])
                lines.append(f"- {m['text']}")
        header = "## Long-term memory about this user\n"
        return header + ("\n".join(lines) + "\n" if lines else "(nothing saved yet)\n") + MEMORY_NOTE

    def run(
        self,
        session: Session,
        user_message: str,
        app_def: AppDefinition,
        voice: bool = False,
    ) -> AsyncIterator[dict]:
        """Return an async generator that drives the agent turn. ``voice`` = the reply will be spoken aloud."""
        return self._run_generator(session, user_message, app_def, voice)

    def _make_gate(self, session: Session, tool_ctx: ToolContext):
        """Approval gate handed to execute_tool_batch: None = run the tool, else the error text for the model."""
        approvals = getattr(self.services, "approvals", None)

        async def gate(p):
            tool = p.tool
            mode = session.meta.get("permissions", "workspace-write")
            if tool.policy == "off":
                return f"tool '{p.name}' is turned off for this connection"
            if not tool.source and tool.risk != "read" and mode == "read-only":
                return "this session is read-only: ask the user to allow changes before retrying"
            risky_after_taint = tool_ctx.tainted and tool.risk in ("write", "destructive")
            ask_by_policy = Policy.effective(tool.policy, tool.risk, tool_ctx.tainted) == "ask"
            if not (ask_by_policy or risky_after_taint or (tool.risk == "destructive" and mode != "full")):
                return None
            if approvals is None:
                return "this action needs the user's approval, which is unavailable here"
            if not risky_after_taint and await approvals.is_always(session.user_id, tool.source, p.name):
                return None
            preview = ""
            if tool.preview is not None:
                try:
                    preview = str(tool.preview(p.args))
                except Exception:
                    preview = ""
            aid = await approvals.request(session.user_id, p.name, p.args, source=tool.source, session_id=session.id,
                                          preview=preview, risk=tool.risk)
            preview = preview or default_preview(p.name, p.args)
            tool_ctx.stream.put_nowait({"type": "approval_required", "approval_id": aid, "tool": p.name,
                                        "tool_call_id": p.call_id, "preview": preview, "args": p.args, "risk": tool.risk,
                                        "tainted": risky_after_taint, "session_id": session.id})
            session.append("approval/request", {"approval_id": aid, "tool": p.name, "risk": tool.risk}, surface_op="skip")
            status = await approvals.wait(aid, timeout=approvals.ttl)
            session.append("approval/resolved", {"approval_id": aid, "status": status}, surface_op="skip")
            tool_ctx.stream.put_nowait({"type": "approval_resolved", "approval_id": aid, "status": status,
                                        "tool": p.name, "session_id": session.id})
            if status == "approved":
                return None
            return "denied by user" if status == "denied" else "approval expired before the user answered"

        return gate

    async def _drive_batch(self, session: Session, calls: list, registry: ToolRegistry, tool_ctx: ToolContext,
                           deadline: float | None, out: dict) -> AsyncIterator[dict]:
        """Run a tool batch while relaying live events (approval cards). Sets out['results'] or out['stop']."""
        batch = asyncio.ensure_future(execute_tool_batch(calls, registry, session, tool_ctx, self._make_gate(session, tool_ctx)))
        cancel = asyncio.ensure_future(session.cancel_event.wait())
        try:
            while True:
                getter = asyncio.ensure_future(tool_ctx.stream.get())
                remaining = None if deadline is None else max(0.0, deadline - time.monotonic())
                done, _ = await asyncio.wait({batch, cancel, getter}, timeout=remaining, return_when=asyncio.FIRST_COMPLETED)
                if getter in done:
                    yield getter.result()
                else:
                    getter.cancel()
                if batch.done():
                    out["results"] = batch.result()
                    break
                if cancel.done():
                    out["stop"] = "cancelled"
                    break
                if not done:
                    out["stop"] = "timeout"
                    break
            while not tool_ctx.stream.empty():
                yield tool_ctx.stream.get_nowait()
        finally:
            for fut in (batch, cancel):
                if not fut.done():
                    fut.cancel()
            await asyncio.gather(batch, cancel, return_exceptions=True)

    def _summariser(self, session: Session):
        """(system, prompt) -> text with the cheap memory model, for compaction summaries."""
        async def complete(system: str, prompt: str) -> str:
            llm, model = self.llm_provider, self.model
            route = getattr(self.services, "route", None)
            if route is not None:
                llm, model = await route(session.user_id, "memory")
            out: list = []
            async for ch in llm.stream([{"role": "user", "content": prompt}], system, None, model):
                if ch.type == "text_delta" and ch.text:
                    out.append(ch.text)
            return "".join(out)
        return complete

    async def _backoff(self, err: LlmError, attempt: int) -> float:
        base = err.retry_after if err.retry_after else BACKOFF_BASE * (2 ** attempt)
        delay = min(base, BACKOFF_MAX) * (0.75 + random.random() * 0.5)
        await self._sleep(delay)
        return delay

    async def _run_generator(
        self,
        session: Session,
        user_message: str,
        app_def: AppDefinition,
        voice: bool = False,
    ) -> AsyncIterator[dict]:  # type: ignore[override]
        session.cancel_event.clear()
        # 1. Append user message
        session.append("user/message", {"content": user_message})

        # 2. Increment turn, append turn/start
        session.turn_count += 1
        turn = session.turn_count
        session.append("turn/start", {"turn": turn}, surface_op="skip")

        # Build tool registry for this app only
        tool_ctx = ToolContext(user_id=session.user_id, session=session, services=self.services)
        tool_registry = ToolRegistry()
        for tool_def in app_def.resolve_tools(tool_ctx):
            tool_registry.register(tool_def)
        if app_def.global_tools and getattr(self.services, "global_tools", None):
            for tool_def in self.services.global_tools(tool_ctx):
                if tool_registry.get(tool_def.name) is None:
                    tool_registry.register(tool_def)
        tool_ctx.cache["tool_registry"] = tool_registry  # lets find_tools register discovered tools immediately
        connector_tools = getattr(self.services, "connector_tools", None)
        memory_block = await self._memory_block(session, user_message)
        max_steps = app_def.max_steps or MAX_STEPS

        step = 0
        nudges = 0
        acted = False  # has any tool been called this turn
        reason = "completed"
        started = time.monotonic()
        turn_limit = app_def.max_seconds or getattr(getattr(self.services, "settings", None), "ai_turn_timeout_seconds", 0) or 0
        deadline = started + turn_limit if turn_limit else None
        stalled = 0  # consecutive steps in which every tool call failed
        stall_limit = app_def.max_stalled_steps or DEFAULT_STALLED_STEPS
        finish_reminders: set = set()
        slim = 24_000 if app_def.history_chars else None  # char budget for file bodies kept in history (newest versions)
        usage_meter = getattr(self.services, "usage", None)
        aborted = False  # the consumer went away: nothing more may be yielded
        known_tools: set | None = None  # tool names the model saw on the previous step (change notice)
        turn_token = obs.turn_id.set(obs.new_id("t"))
        step_started = 0.0
        sent_chars = 0

        try:
            while step < max_steps:
                if session.cancel_event.is_set():
                    reason = "cancelled"
                    break
                if deadline is not None and time.monotonic() > deadline:
                    reason = "timeout"
                    break
                step += 1
                session.step_count += 1
                if max_steps - step == 2 and step > 4:
                    session.append("user/message", {"content": WRAP_UP.format(n=3), "synthetic": True})

                # a. append step/start
                session.append(
                    "step/start",
                    {"turn": turn, "step": step},
                    surface_op="skip",
                )

                # b. History budget for this step (shrunk further if the provider reports a context overflow)
                active_model = app_def.model or self.model or session.meta.get("model") or getattr(self.llm_provider, "default_model", "")
                profile = profile_for(active_model)
                history_chars = app_def.history_chars or profile.history_chars

                # c. Build system prompt
                # Stable prefix first (prompt, rules, voice: identical for the whole session, so provider prompt caches
                # hit), volatile blocks last (memory recall, project snapshot, per-step context).
                system = self.prompt_assembler.assemble(app_def) + "\n\n" + UNTRUSTED_RULE
                if voice:
                    system = system + '\n\n' + VOICE_BLOCK
                if memory_block:
                    system = system + '\n\n' + memory_block
                if app_def.context_provider is not None:
                    try:
                        extra = await app_def.context_provider(tool_ctx)
                    except Exception as exc:  # context is best-effort
                        logger.warning('context provider failed: %s', exc)
                        extra = ''
                    if extra:
                        system = system + '\n\n' + extra

                # d. Connector tools (idempotent per turn, includes tools found via find_tools), then tool schemas
                if connector_tools is not None:
                    tool_ctx.cache["recent_text"] = "\n".join(
                        str(e.data.get("content", ""))[:600] for e in session.log[-12:]
                        if e.type in ("user/message", "assistant/message") and e.data.get("content"))[-2400:]
                    try:
                        for tool_def in await connector_tools(tool_ctx, app_def, user_message) or []:
                            tool_registry.register(tool_def)
                    except Exception as exc:
                        logger.warning("connector tools failed: %s", exc)
                tools = tool_registry.to_openai_schemas()
                names = {t.get("function", {}).get("name", "") for t in tools}
                if known_tools is not None and names != known_tools:
                    added, removed = sorted(names - known_tools), sorted(known_tools - names)
                    note = "[system notice] The available tools changed."
                    if added:
                        note += " Now available: " + ", ".join(added) + "."
                    if removed:
                        note += " No longer available: " + ", ".join(removed) + "."
                    session.append("user/message", {"content": note, "synthetic": True})
                known_tools = names

                # Yield stream_start
                yield {
                    "type": "stream_start",
                    "turn": turn,
                    "step": step,
                    "session_id": session.id,
                }

                # e. Stream from LLM, retrying transient provider errors; nothing is persisted until a stream succeeds
                model = app_def.model or self.model or session.meta.get("model") or None
                attempt = compactions = 0
                stop = ""
                step_started = time.monotonic()
                budget = history_budget_chars(session, history_chars, system, tools)
                summary = await maybe_summarise(session, self._summariser(session), budget, write_budget=slim)
                if summary:
                    session.append("system/notice", {"note": "history summarised", **summary}, surface_op="skip")
                while True:
                    accumulated_text = ""
                    accumulated_tool_calls: list[dict] = []
                    usage: dict | None = None
                    emitted = False
                    try:
                        if usage_meter is not None:
                            await usage_meter.check_budget(session.user_id)
                        budget = history_budget_chars(session, history_chars, system, tools)
                        messages = session.derive_messages(max_chars=budget, write_budget=slim)
                        sent_chars = request_chars(system, tools, messages)
                        async for chunk in self.llm_provider.stream(messages, system, tools or None, model):
                            if session.cancel_event.is_set():
                                stop = "cancelled"
                                break
                            if deadline is not None and time.monotonic() > deadline:
                                stop = "timeout"
                                break
                            if chunk.type == "text_delta" and chunk.text:
                                accumulated_text += chunk.text
                                emitted = True
                                yield {
                                    "type": "text_delta",
                                    "text": chunk.text,
                                    "session_id": session.id,
                                }
                            elif chunk.type == "tool_progress" and chunk.progress:
                                emitted = True
                                yield {"type": "tool_progress", **chunk.progress, "session_id": session.id}
                            elif chunk.type == "thinking" and chunk.progress:
                                yield {"type": "thinking", **chunk.progress, "session_id": session.id}
                            elif chunk.type == "tool_calls" and chunk.tool_calls:
                                accumulated_tool_calls = chunk.tool_calls
                            elif chunk.type == "usage" and chunk.usage:
                                usage = chunk.usage
                            elif chunk.type == "finish":
                                pass  # handled below
                        break
                    except LlmError as err:
                        if err.kind == "context_overflow" and compactions < MAX_COMPACTIONS and not emitted:
                            compactions += 1
                            history_chars = max(4_000, history_chars // 2)
                            slim = min(slim or 24_000, history_chars // 2)
                            forced = await maybe_summarise(session, self._summariser(session),
                                                           history_budget_chars(session, history_chars, system, tools),
                                                           write_budget=slim, force=True)
                            if forced:
                                session.append("system/notice", {"note": "history summarised", **forced}, surface_op="skip")
                            session.append("system/notice", {"note": "context overflow: history compacted", "chars": history_chars}, surface_op="skip")
                            continue
                        if err.retryable and not err.partial and not emitted and attempt < MAX_LLM_TRIES - 1:
                            delay = await self._backoff(err, attempt)
                            attempt += 1
                            session.append("system/notice", {"note": "llm retry", "kind": err.kind, "attempt": attempt}, surface_op="skip")
                            yield {"type": "retry", "kind": err.kind, "attempt": attempt, "delay": round(delay, 2),
                                   "session_id": session.id}
                            continue
                        raise

                if stop:
                    if accumulated_text and not accumulated_tool_calls:
                        session.append("assistant/message", {"content": accumulated_text})
                    session.append("step/end", {"turn": turn, "step": step}, surface_op="skip")
                    reason = stop
                    break

                if usage is not None:
                    calibrate(session, usage, sent_chars)
                    obs.record_usage(usage, app_def.app_id)
                    session.append("usage/step", {"turn": turn, "step": step, **usage}, surface_op="skip")
                    yield {"type": "usage", **usage, "turn": turn, "step": step, "session_id": session.id}
                    if usage_meter is not None:
                        try:
                            await usage_meter.record(session.user_id, usage, session.app_id)
                        except Exception as exc:
                            logger.warning("usage record failed: %s", exc)

                # f/g. Append assistant/message event
                assistant_event_data: dict = {"content": accumulated_text}
                if accumulated_tool_calls:
                    assistant_event_data["tool_calls"] = accumulated_tool_calls

                session.append("assistant/message", assistant_event_data)
                obs.log_step(app=app_def.app_id, session=session.id, turn=turn, step=step,
                             latency_ms=int((time.monotonic() - step_started) * 1000),
                             input_tokens=(usage or {}).get("input_tokens"), output_tokens=(usage or {}).get("output_tokens"),
                             tools=obs.tool_names(accumulated_tool_calls), text_chars=len(accumulated_text),
                             retries=attempt, compactions=compactions)

                # h. If tool calls, execute them
                if accumulated_tool_calls:
                    acted = True
                    for tc in accumulated_tool_calls:
                        yield {
                            "type": "tool_call_start",
                            "tool_call_id": tc.get("id", ""),
                            "name": tc.get("function", {}).get("name", ""),
                            "args": tc.get("function", {}).get("arguments", {}),
                            "session_id": session.id,
                        }

                    outcome: dict = {}
                    async for live in self._drive_batch(session, accumulated_tool_calls, tool_registry, tool_ctx, deadline, outcome):
                        yield {**live, "session_id": session.id}

                    if "results" in outcome:
                        tool_results = outcome["results"]
                    else:  # cancelled or out of time mid-tool: close every open call so the history stays valid
                        note = json.dumps({"error": outcome.get("stop", "cancelled")})
                        tool_results = []
                        for tc in accumulated_tool_calls:
                            fn = tc.get("function", {})
                            session.append("tool/result", {"tool_call_id": tc.get("id", ""), "name": fn.get("name", ""),
                                                           "result": note, "is_error": True}, surface_op="append")
                            tool_results.append({"role": "tool", "tool_call_id": tc.get("id", ""), "name": fn.get("name", ""),
                                                 "content": note, "is_error": True})
                        if getattr(self.services, "approvals", None) is not None:
                            await self.services.approvals.expire(session.id)

                    for ui_event in tool_ctx.drain():
                        yield {**ui_event, "session_id": session.id}

                    for result in tool_results:
                        yield {
                            "type": "tool_result",
                            "tool_call_id": result.get("tool_call_id", ""),
                            "name": result.get("name", ""),
                            "result": result.get("content", ""),
                            "is_error": result.get("is_error", False),
                            "session_id": session.id,
                        }

                    if "results" not in outcome:
                        session.append("step/end", {"turn": turn, "step": step}, surface_op="skip")
                        reason = outcome.get("stop", "cancelled")
                        break

                    # Progress check: several steps in a row where nothing worked means the model is going in circles.
                    if all(looks_failed(str(r.get("content", "")), bool(r.get("is_error"))) for r in tool_results):
                        stalled += 1
                    else:
                        stalled = 0
                    if stalled >= stall_limit:
                        session.append("step/end", {"turn": turn, "step": step}, surface_op="skip")
                        reason = "stuck"
                        break
                    if stalled == stall_limit - 1 and stall_limit > 2:
                        session.append("user/message", {"content": STALL_WARN, "synthetic": True})

                    # i. Continue loop for next step
                    session.append(
                        "step/end",
                        {"turn": turn, "step": step},
                        surface_op="skip",
                    )
                    continue

                # Agentic apps: a text-only answer before any tool use (and not a question) is a stall -> nudge
                if (app_def.agentic and not acted and nudges < MAX_NUDGES and step < max_steps
                        and not accumulated_text.rstrip().endswith("?") and INTENT.search(accumulated_text)):
                    nudges += 1
                    session.append("step/end", {"turn": turn, "step": step}, surface_op="skip")
                    session.append("user/message", {"content": NUDGE, "synthetic": True})
                    continue

                # The model wants to stop: let the app veto a premature "done" (e.g. nothing was verified).
                if app_def.finish_check is not None and step < max_steps:
                    reminder = app_def.finish_check(tool_ctx)
                    if reminder and reminder not in finish_reminders:
                        finish_reminders.add(reminder)
                        session.append("step/end", {"turn": turn, "step": step}, surface_op="skip")
                        session.append("user/message", {"content": reminder, "synthetic": True})
                        continue

                # i. No tool calls — break
                session.append(
                    "step/end",
                    {"turn": turn, "step": step},
                    surface_op="skip",
                )
                break

            else:
                reason = "max_steps"
            if reason in STOP_NOTES:
                yield {"type": "text_delta", "text": "\n\n" + STOP_NOTES[reason], "session_id": session.id}

        except (asyncio.CancelledError, GeneratorExit):
            aborted = True  # client disconnected: stop the turn, never yield from here on
            reason = "cancelled"
            raise
        except LlmError as err:
            logger.warning("LLM error (%s): %s", err.kind, err)
            reason = "context_overflow" if err.kind == "context_overflow" else "error"
            # Error text is shown to the user but never saved as an assistant message (it would poison the history).
            session.append("system/error", {"kind": err.kind, "message": str(err), "turn": turn}, surface_op="skip")
            obs.record_error(err.kind, app_def.app_id)
            yield {"type": "error", "kind": err.kind, "message": str(err), "retryable": err.retryable,
                   "session_id": session.id}
            yield {"type": "text_delta", "text": f"\n\n[{ERROR_NOTES.get(err.kind, 'The AI request failed')}]",
                   "session_id": session.id}
        except Exception as exc:
            logger.error("AgentRunner error: %s", exc, exc_info=True)
            reason = "error"
            session.append("system/error", {"kind": "internal", "message": str(exc), "turn": turn}, surface_op="skip")
            obs.record_error("internal", app_def.app_id)
            yield {"type": "error", "kind": "internal", "message": str(exc), "retryable": False, "session_id": session.id}
            yield {
                "type": "text_delta",
                "text": f"\n\n[Error: {exc}]",
                "session_id": session.id,
            }
        finally:
            # 4. Append turn/end
            session.append("turn/end", {"reason": reason, "turn": turn}, surface_op="skip")
            obs.record_turn(app_def.app_id, reason, time.monotonic() - started, step)
            obs.log_step(event="turn_end", app=app_def.app_id, session=session.id, turn=turn, reason=reason, steps=step,
                         seconds=round(time.monotonic() - started, 2))
            try:
                obs.turn_id.reset(turn_token)
            except ValueError:  # finished in another context (client disconnect): the id dies with that context
                pass
            if not aborted:
                yield {
                    "type": "stream_end",
                    "reason": reason,
                    "session_id": session.id,
                }
