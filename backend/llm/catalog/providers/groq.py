"""
backend/llm/catalog/providers/groq.py — Dynamic Groq Cloud model discovery.
Endpoint: GET https://api.groq.com/openai/v1/models
"""

from __future__ import annotations

import logging
from typing import Any

import httpx

from ...rotation import is_placeholder_secret, key_manager
from ..models import LogicalModel, ModelCapabilities, ModelStatus, ProviderEndpoint
from .base import BaseCatalogSource, humanize_model_name

logger = logging.getLogger(__name__)

_GROQ_SKIP_KEYWORDS = ("whisper", "orpheus", "tts", "guard", "safeguard", "playai")


class GroqCatalogSource(BaseCatalogSource):
    def __init__(self) -> None:
        super().__init__("groq")

    async def fetch_models(
        self,
        api_key: str = "",
        account_id: str = "",
    ) -> tuple[list[LogicalModel], list[ProviderEndpoint]]:
        key = (api_key or "").strip()
        if is_placeholder_secret(key):
            keys = key_manager.peek_keys("groq")
            key = keys[0] if keys else ""
        if not key or is_placeholder_secret(key):
            return [], []

        url = "https://api.groq.com/openai/v1/models"
        async with httpx.AsyncClient(timeout=20.0) as client:
            resp = await client.get(url, headers={"Authorization": f"Bearer {key}"})
            resp.raise_for_status()
            data = resp.json()

        logical_models: list[LogicalModel] = []
        endpoints: list[ProviderEndpoint] = []
        seen: set[str] = set()

        for item in data.get("data", []):
            model_id = str(item.get("id") or "").strip()
            if not model_id or model_id in seen:
                continue
            if item.get("active") is False:
                continue

            mid_lower = model_id.lower()
            if any(sk in mid_lower for sk in _GROQ_SKIP_KEYWORDS):
                continue
            seen.add(model_id)

            ctx_len = int(item.get("context_window") or 128_000)
            max_out = int(item.get("max_completion_tokens") or min(ctx_len, 8_192))
            supports_vision = any(k in mid_lower for k in ("vision", "vl", "scout", "maverick"))
            supports_reasoning = any(k in mid_lower for k in ("r1", "qwq", "reason", "gpt-oss", "qwen3"))
            is_fast = any(k in mid_lower for k in ("instant", "flash", "8b", "mini", "fast"))
            is_large = any(k in mid_lower for k in ("70b", "120b", "405b", "maverick", "qwen3"))

            caps = ModelCapabilities(
                supports_chat=True,
                supports_streaming=True,
                supports_tools=True,
                supports_structured_output=True,
                supports_vision=supports_vision,
                supports_reasoning=supports_reasoning,
                context_window=ctx_len,
                max_output_tokens=max_out,
                input_modalities=["text", "image"] if supports_vision else ["text"],
                output_modalities=["text"],
            )

            clean_id = model_id.split("/")[-1].lower()
            disp = humanize_model_name(model_id)
            intel_score = 90.0 if (supports_reasoning or is_large) else 80.0
            speed_score = 96.0 if is_fast else 88.0

            logical_models.append(
                LogicalModel(
                    logical_model_id=clean_id,
                    display_name=disp,
                    family=str(item.get("owned_by") or "groq").lower(),
                    capabilities=caps,
                    intelligence_score=intel_score,
                    speed_score=speed_score,
                    status=ModelStatus.ACTIVE,
                )
            )
            endpoints.append(
                ProviderEndpoint(
                    endpoint_id=f"groq::{model_id}",
                    logical_model_id=clean_id,
                    provider="groq",
                    provider_model_id=model_id,
                    display_name=f"Groq — {disp}",
                    capabilities=caps,
                    intelligence_score=intel_score,
                    speed_score=speed_score,
                    status=ModelStatus.ACTIVE,
                    metadata={"owned_by": item.get("owned_by", "")},
                )
            )

        logger.info("Groq catalog sync: discovered %d chat models", len(endpoints))
        return logical_models, endpoints

    async def fetch_audio_models(
        self,
        api_key: str = "",
        account_id: str = "",
    ) -> list[dict[str, Any]]:
        key = (api_key or "").strip()
        if is_placeholder_secret(key):
            keys = key_manager.peek_keys("groq")
            key = keys[0] if keys else ""
        if not key or is_placeholder_secret(key):
            return []

        async with httpx.AsyncClient(timeout=20.0) as client:
            resp = await client.get("https://api.groq.com/openai/v1/models", headers={"Authorization": f"Bearer {key}"})
            resp.raise_for_status()
            data = resp.json()

        audio_models: list[dict[str, Any]] = []
        seen: set[str] = set()
        for item in data.get("data", []):
            mid = str(item.get("id") or "").strip()
            if not mid or mid in seen or item.get("active") is False:
                continue
            low = mid.lower()
            if "whisper" in low:
                kind = "stt"
            elif any(k in low for k in ("orpheus", "tts", "playai")):
                kind = "tts"
            else:
                continue
            seen.add(mid)
            audio_models.append(
                {
                    "id": mid,
                    "provider": "groq",
                    "kind": kind,
                    "display_name": f"Groq — {humanize_model_name(mid)}",
                    "owned_by": str(item.get("owned_by") or "Groq"),
                    "context_window": int(item.get("context_window") or 448),
                }
            )
        audio_models.sort(key=lambda m: (m["kind"], 0 if "turbo" in m["id"].lower() else 1, m["id"]))
        return audio_models
