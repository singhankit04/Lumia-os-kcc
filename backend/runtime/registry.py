from __future__ import annotations

from dataclasses import dataclass, field
from typing import Awaitable, Callable, Dict, List, Optional

from .tools import ToolContext, ToolDefinition


@dataclass
class AppDefinition:
    app_id: str
    name: str
    system_prompt: str
    tools: List[ToolDefinition] = field(default_factory=list)
    model: str = ""
    icon: str = ""
    description: str = ""
    color: str = "#D6A12B"
    # Builds tools bound to the current user/session (sandbox, DB, delegation...).
    tool_factory: Optional[Callable[[ToolContext], List[ToolDefinition]]] = None
    max_steps: int = 8
    # Agentic apps must act through tools: a text-only first step gets nudged to start working.
    agentic: bool = False
    # Async hook returning extra system-prompt text per step (open file tree, timeline summary...)
    context_provider: Optional[Callable[[ToolContext], Awaitable[str]]] = None
    # Async hook run after every turn (ctx, session, user_message): e.g. git checkpoint for the IDE.
    after_turn: Optional[Callable[..., Awaitable[None]]] = None
    # "ide" / "video": sessions for this app must reference an owned project (meta.project_id)
    project_kind: str = ""

    def resolve_tools(self, tool_ctx: Optional[ToolContext] = None) -> List[ToolDefinition]:
        tools = list(self.tools)
        if self.tool_factory is not None and tool_ctx is not None:
            tools.extend(self.tool_factory(tool_ctx))
        return tools


class AppRegistry:
    def __init__(self) -> None:
        self._apps: Dict[str, AppDefinition] = {}

    def register(self, app_def: AppDefinition) -> None:
        self._apps[app_def.app_id] = app_def

    def get(self, app_id: str) -> Optional[AppDefinition]:
        return self._apps.get(app_id)

    def list_apps(self) -> List[AppDefinition]:
        return list(self._apps.values())
