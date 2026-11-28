"""Model routing and capability profiles.

A *model spec* is ``"provider:model"`` (provider in cloudflare|groq|google|nvidia) or just ``"model"`` (use the user's /
server's active provider). Specs are configured per app group in settings (ASSISTANT_MODEL, IDE_MODEL, VIDEO_MODEL,
MEMORY_MODEL, DEFAULT_MODEL), or selected dynamically per user/session from the live model catalog.
"""
from __future__ import annotations

from dataclasses import dataclass
from typing import Any, Optional, Tuple

PROVIDERS = ("cloudflare", "groq", "google", "nvidia")


@dataclass(frozen=True)
class ModelProfile:
    """What a model can do; drives history budget, output size and tool behavior."""
    name: str = "default"
    context_tokens: int = 128_000
    max_output: int = 8_192
    native_tools: bool = True
    stream_tools: bool = True
    text_tool_calls: bool = False

    @property
    def history_chars(self) -> int:
        """Character budget for conversation history: ~45% of the context at ~3.5 chars/token."""
        return int(self.context_tokens * 3.5 * 0.45)


DEFAULT_PROFILE = ModelProfile()


def profile_for(model: Optional[str], catalog_caps: Optional[dict[str, Any]] = None) -> ModelProfile:
    """Resolve model capability profile dynamically from discovered catalog metadata."""
    caps = catalog_caps
    mid = (model or "").strip()
    if caps is None and mid:
        try:
            from llm.catalog.store import catalog_store
            low = mid.lower()
            for ep in catalog_store._endpoints.values():
                if (
                    str(ep.get("provider_model_id", "")).lower() == low
                    or str(ep.get("logical_model_id", "")).lower() == low
                    or str(ep.get("endpoint_id", "")).lower() == low
                ):
                    caps = ep.get("capabilities") or {}
                    break
        except Exception:
            caps = None

    if isinstance(caps, dict) and caps:
        ctx = int(caps.get("context_window") or 128_000)
        max_out = int(caps.get("max_output_tokens") or 8_192)
        supports_tools = bool(caps.get("supports_tools", True))
        supports_streaming = bool(caps.get("supports_streaming", True))
        return ModelProfile(
            name=mid or "discovered",
            context_tokens=max(4_096, ctx),
            max_output=max(1_024, min(max_out, ctx)),
            native_tools=supports_tools,
            stream_tools=supports_streaming,
            text_tool_calls=True,
        )

    return DEFAULT_PROFILE


def parse_spec(spec: str) -> Tuple[Optional[str], str]:
    """``"google:gemini-2.5-flash"`` -> (``"google"``, ``"gemini-2.5-flash"``); ``"@cf/zai-org/glm-5"`` -> (None, same)."""
    spec = (spec or "").strip()
    head, sep, rest = spec.partition(":")
    norm_head = "cloudflare" if head.lower() == "cloudfare" else head.lower()
    if sep and norm_head in PROVIDERS and rest.strip():
        return norm_head, rest.strip()
    return None, spec


_GROUPS = {
    "ide": "ide",
    "codegen": "ide",
    "video": "video",
    "videostudio": "video",
    "video-studio": "video",
    "memory": "memory",
}


def group_for(app_id: str) -> str:
    return _GROUPS.get(app_id, "assistant")


def spec_for(settings: Any, app_id: str) -> str:
    """Configured spec for an app group, falling back to DEFAULT_MODEL ('' = dynamic router selection)."""
    group = group_for(app_id)
    return (getattr(settings, f"{group}_model", "") or getattr(settings, "default_model", "") or "").strip()
