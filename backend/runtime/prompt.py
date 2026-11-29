from __future__ import annotations

import datetime
from dataclasses import dataclass
from typing import Any, Callable, Dict, List, Union


@dataclass
class PromptSection:
    name: str
    priority: int  # Higher = earlier in assembled prompt
    content: Union[str, Callable[[], str]]


class PromptAssembler:
    """Modular system prompt compiler inspired by DeepSeek Harness SystemPromptService.

    The date (not the time) is used so the prompt prefix stays identical for a whole day: providers cache on it."""

    def __init__(self) -> None:
        self._sections: Dict[str, PromptSection] = {}
        # Default environment section
        self.add_section(
            PromptSection(
                name="environment",
                priority=10,
                content=lambda: (
                    f"Current System Time (UTC): {datetime.datetime.now(datetime.timezone.utc).strftime('%Y-%m-%d')}\n"
                    f"Operating System Environment: Lumia OS Web AI Desktop Runtime"
                ),
            )
        )

    def add_section(self, section: PromptSection) -> None:
        self._sections[section.name] = section

    def remove_section(self, name: str) -> None:
        self._sections.pop(name, None)

    def assemble(self, app_def: Any) -> str:
        parts: List[str] = []

        if getattr(app_def, "system_prompt", None):
            parts.append(app_def.system_prompt.strip())

        sorted_sections = sorted(
            self._sections.values(), key=lambda s: s.priority, reverse=True
        )
        for section in sorted_sections:
            text = section.content() if callable(section.content) else section.content
            if text and text.strip():
                parts.append(text.strip())

        return "\n\n".join(parts)
