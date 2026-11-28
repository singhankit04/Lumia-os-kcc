"""Model routing and capability profiles.

A *model spec* is ``"provider:model"`` (provider in cloudflare|groq|openai) or just ``"model"`` (use the user's /
server's active provider). Specs are configured per app group in settings (ASSISTANT_MODEL, IDE_MODEL, VIDEO_MODEL,
MEMORY_MODEL, DEFAULT_MODEL), so e.g. the IDE can run a frontier model while memory extraction uses a cheap one.
"""
from __future__ import annotations

from dataclasses import dataclass
from typing import Any, Optional, Tuple

PROVIDERS = ("cloudflare", "groq", "openai")


@dataclass(frozen=True)
class ModelProfile:
    """What a model can do; drives history budget, output size and tool streaming."""
    name: str = "default"
    context_tokens: int = 128_000
    max_output: int = 8_192
    native_tools: bool = True       # structured tool_calls (else rely on text parsing)
    stream_tools: bool = True       # can stream while tools are offered
    text_tool_calls: bool = False   # emits <tool_call> markup as text (parsed by the adapter)

    @property
    def history_chars(self) -> int:
        """Character budget for conversation history: ~45% of the context at ~3.5 chars/token."""
        return int(self.context_tokens * 3.5 * 0.45)


# First substring match wins (lower-cased model id). Keep specific entries before generic ones.
_PROFILES = [
    ("glm-5", ModelProfile("glm-5", context_tokens=200_000, max_output=32_000, stream_tools=False, text_tool_calls=True)),
    ("glm-4", ModelProfile("glm-4", context_tokens=128_000, max_output=16_000, stream_tools=False, text_tool_calls=True)),
    ("claude", ModelProfile("claude", context_tokens=200_000, max_output=32_000)),
    ("gpt-5", ModelProfile("gpt-5", context_tokens=400_000, max_output=64_000)),
    ("gpt-4", ModelProfile("gpt-4", context_tokens=128_000, max_output=16_000)),
    ("gemini", ModelProfile("gemini", context_tokens=1_000_000, max_output=32_000)),
    ("llama-3", ModelProfile("llama-3", context_tokens=128_000, max_output=8_000)),
    ("qwen", ModelProfile("qwen", context_tokens=128_000, max_output=16_000)),
    ("deepseek", ModelProfile("deepseek", context_tokens=128_000, max_output=16_000)),
]
DEFAULT_PROFILE = ModelProfile()


def profile_for(model: Optional[str]) -> ModelProfile:
    m = (model or "").lower()
    for needle, profile in _PROFILES:
        if needle in m:
            return profile
    return DEFAULT_PROFILE


def parse_spec(spec: str) -> Tuple[Optional[str], str]:
    """``"openai:gpt-5"`` -> (``"openai"``, ``"gpt-5"``); ``"@cf/zai-org/glm-5"`` -> (None, same)."""
    spec = (spec or "").strip()
    head, sep, rest = spec.partition(":")
    if sep and head.lower() in PROVIDERS and rest.strip():
        return head.lower(), rest.strip()
    return None, spec


# app id -> settings group
_GROUPS = {"ide": "ide", "codegen": "ide", "video": "video", "videostudio": "video", "video-studio": "video",
           "memory": "memory"}


def group_for(app_id: str) -> str:
    return _GROUPS.get(app_id, "assistant")


def spec_for(settings: Any, app_id: str) -> str:
    """Configured spec for an app group, falling back to DEFAULT_MODEL ('' = provider's own default)."""
    group = group_for(app_id)
    return (getattr(settings, f"{group}_model", "") or getattr(settings, "default_model", "") or "").strip()
