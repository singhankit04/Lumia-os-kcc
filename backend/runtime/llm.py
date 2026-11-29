"""Compatibility re-export module for Lumia's new `backend/llm` package."""
from __future__ import annotations

from llm.client_factory import (
    ClientFactory,
    LLMProvider,
    LlmError,
    LumiaLLMBridge,
    StreamChunk,
    parse_text_tool_calls,
)

__all__ = [
    "ClientFactory",
    "LLMProvider",
    "LlmError",
    "LumiaLLMBridge",
    "StreamChunk",
    "parse_text_tool_calls",
]
