from __future__ import annotations

import logging
from typing import AsyncIterator

from .events import SessionEvent
from .session import Session
from .llm import LLMProvider
from .models import profile_for
from .speech import VOICE_BLOCK
from .tools import ToolContext, ToolRegistry, execute_tool_batch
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
    ) -> None:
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

    async def _run_generator(
        self,
        session: Session,
        user_message: str,
        app_def: AppDefinition,
        voice: bool = False,
    ) -> AsyncIterator[dict]:  # type: ignore[override]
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
        if getattr(self.services, "global_tools", None):
            for tool_def in self.services.global_tools(tool_ctx):
                if tool_registry.get(tool_def.name) is None:
                    tool_registry.register(tool_def)
        memory_block = await self._memory_block(session, user_message)
        max_steps = app_def.max_steps or MAX_STEPS

        step = 0
        nudges = 0
        acted = False  # has any tool been called this turn
        reason = "completed"

        try:
            while step < max_steps:
                step += 1
                session.step_count += 1

                # a. append step/start
                session.append(
                    "step/start",
                    {"turn": turn, "step": step},
                    surface_op="skip",
                )

                # b. Build messages from session
                active_model = app_def.model or self.model or session.meta.get("model") or getattr(self.llm_provider, "default_model", "")
                profile = profile_for(active_model)
                messages = session.derive_messages(max_chars=profile.history_chars)

                # c. Build system prompt
                system = self.prompt_assembler.assemble(app_def)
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
                if voice:
                    system = system + '\n\n' + VOICE_BLOCK

                # d. Get tool schemas
                tools = tool_registry.to_openai_schemas()

                # Yield stream_start
                yield {
                    "type": "stream_start",
                    "turn": turn,
                    "step": step,
                    "session_id": session.id,
                }

                # e. Stream from LLM
                accumulated_text = ""
                accumulated_tool_calls: list[dict] = []

                model = app_def.model or self.model or session.meta.get("model") or None

                async for chunk in self.llm_provider.stream(messages, system, tools or None, model):
                    if chunk.type == "text_delta" and chunk.text:
                        accumulated_text += chunk.text
                        yield {
                            "type": "text_delta",
                            "text": chunk.text,
                            "session_id": session.id,
                        }
                    elif chunk.type == "tool_calls" and chunk.tool_calls:
                        accumulated_tool_calls = chunk.tool_calls
                    elif chunk.type == "finish":
                        pass  # handled below

                # f/g. Append assistant/message event
                assistant_event_data: dict = {"content": accumulated_text}
                if accumulated_tool_calls:
                    assistant_event_data["tool_calls"] = accumulated_tool_calls

                session.append("assistant/message", assistant_event_data)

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

                    tool_results = await execute_tool_batch(
                        accumulated_tool_calls, tool_registry, session
                    )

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

                    # i. Continue loop for next step
                    session.append(
                        "step/end",
                        {"turn": turn, "step": step},
                        surface_op="skip",
                    )
                    continue

                # Agentic apps: a text-only answer before any tool use (and not a question) is a stall -> nudge
                if (app_def.agentic and not acted and nudges < MAX_NUDGES and step < max_steps
                        and not accumulated_text.rstrip().endswith("?")):
                    nudges += 1
                    session.append("step/end", {"turn": turn, "step": step}, surface_op="skip")
                    session.append("user/message", {"content": NUDGE, "synthetic": True})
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

        except Exception as exc:
            logger.error("AgentRunner error: %s", exc, exc_info=True)
            reason = "error"
            yield {
                "type": "text_delta",
                "text": f"\n\n[Error: {exc}]",
                "session_id": session.id,
            }
        finally:
            # 4. Append turn/end
            session.append("turn/end", {"reason": reason, "turn": turn}, surface_op="skip")
            yield {
                "type": "stream_end",
                "reason": reason,
                "session_id": session.id,
            }

