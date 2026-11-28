"""
backend/llm/catalog/providers/base.py — Abstract base class and formatting helpers for provider discovery.
"""

from __future__ import annotations

import re
from abc import ABC, abstractmethod
from typing import Any

from ..models import LogicalModel, ProviderEndpoint


def humanize_model_name(raw_id: str) -> str:
    """Turn a raw provider model slug into a readable display name without hardcoding model lists."""
    cleaned = (raw_id or "").replace("@cf/", "").replace("@hf/", "").replace("models/", "")
    name = cleaned.split("/")[-1] if "/" in cleaned else cleaned
    name = (
        name.replace("-instruct", " Instruct")
        .replace("-preview", " Preview")
        .replace("-versatile", " Versatile")
        .replace("-instant", " Instant")
        .replace("-fp8-fast", " FP8 Fast")
        .replace("-fp8", " FP8")
        .replace("-distill", " Distill")
        .replace("-turbo", " Turbo")
        .replace("-it", " IT")
        .replace("_", " ")
        .replace("-", " ")
    )
    tokens = [
        t.capitalize() if not t.isupper() and not any(c.isdigit() for c in t) else t
        for t in name.split()
    ]
    res = " ".join(tokens)
    for acr in ("Glm", "Gpt", "Qwen", "Llama", "R1", "Ai", "Oss", "Fp8", "Vl", "Vlm", "It"):
        res = re.sub(rf"\b{acr}\b", acr.upper() if len(acr) <= 3 else acr.capitalize(), res, flags=re.I)
    res = re.sub(r"(\d+)b\b", r"\1B", res, flags=re.I)
    res = re.sub(r"\bdeepseek\b", "DeepSeek", res, flags=re.I)
    res = re.sub(r"\bkimi\b", "Kimi", res, flags=re.I)
    res = re.sub(r"\bgemini\b", "Gemini", res, flags=re.I)
    res = re.sub(r"\bmistral\b", "Mistral", res, flags=re.I)
    return " ".join(res.split()) or raw_id


class BaseCatalogSource(ABC):
    def __init__(self, provider_id: str) -> None:
        self.provider_id = provider_id

    @abstractmethod
    async def fetch_models(
        self,
        api_key: str = "",
        account_id: str = "",
    ) -> tuple[list[LogicalModel], list[ProviderEndpoint]]:
        """Discover models dynamically from the provider's API or public endpoint."""
        raise NotImplementedError

    async def fetch_audio_models(
        self,
        api_key: str = "",
        account_id: str = "",
    ) -> list[dict[str, Any]]:
        """Discover dynamic STT (Whisper/ASR) and TTS models from this provider."""
        return []
