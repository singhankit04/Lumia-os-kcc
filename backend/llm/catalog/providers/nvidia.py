"""
backend/llm/catalog/providers/nvidia.py — Dynamic NVIDIA NIM model discovery.
Endpoint: GET https://integrate.api.nvidia.com/v1/models
Zero hardcoded model allowlists: discovers all available chat/LLM models dynamically,
filtering out only non-chat specialized models (embeddings, ASR, TTS, biology, guardrails).
"""

from __future__ import annotations

import logging
from typing import Any

import httpx

from ...rotation import is_placeholder_secret, key_manager
from ..models import LogicalModel, ModelCapabilities, ModelStatus, ProviderEndpoint
from .base import BaseCatalogSource, humanize_model_name

logger = logging.getLogger(__name__)

_NVIDIA_EXCLUDE_KEYWORDS = frozenset({
    "embed", "bge", "rerank", "parakeet", "canary", "riva", "whisper", "tts", "asr",
    "guard", "shield", "moderation", "neva", "clip", "biology", "alphafold",
    "diffdock", "docking", "audio", "ocr", "cuopt", "seg", "biomed", "focalloss",
    "dna", "protein", "cosmos", "streampetr", "grounding-dino", "paligemma",
    "diffrhythm", "usdcode", "corrdiff", "fourcastnet",
    "starcoder", "gliner", "detector", "calibration", "translate",
})


class NvidiaCatalogSource(BaseCatalogSource):
    def __init__(self) -> None:
        super().__init__("nvidia")

    async def fetch_models(
        self,
        api_key: str = "",
        account_id: str = "",
    ) -> tuple[list[LogicalModel], list[ProviderEndpoint]]:
        key = (api_key or "").strip()
        if is_placeholder_secret(key):
            keys = key_manager.peek_keys("nvidia")
            key = keys[0] if keys else ""
        headers = {"Authorization": f"Bearer {key}"} if (key and not is_placeholder_secret(key)) else {}

        url = "https://integrate.api.nvidia.com/v1/models"
        async with httpx.AsyncClient(timeout=25.0) as client:
            resp = await client.get(url, headers=headers)
            resp.raise_for_status()
            data = resp.json()

        logical_models: list[LogicalModel] = []
        endpoints: list[ProviderEndpoint] = []
        seen: set[str] = set()

        for item in data.get("data", []):
            model_id = str(item.get("id") or "").strip()
            if not model_id or model_id in seen:
                continue

            mid_lower = model_id.lower()
            if any(sk in mid_lower for sk in _NVIDIA_EXCLUDE_KEYWORDS):
                continue
            seen.add(model_id)

            is_reasoning = any(k in mid_lower for k in ("r1", "glm-5", "thinking", "reasoning", "qwq"))
            is_vision = any(k in mid_lower for k in ("vision", "vl", "vila", "omni"))
            raw_ctx = item.get("context_length") or item.get("max_context_length")
            try:
                ctx_len = int(raw_ctx) if raw_ctx else (128_000 if (is_reasoning or "70b" in mid_lower or "qwen" in mid_lower or "glm" in mid_lower) else 64_000)
            except (TypeError, ValueError):
                ctx_len = 128_000
            max_out = 16_384 if is_reasoning else 8_192

            caps = ModelCapabilities(
                supports_chat=True,
                supports_streaming=True,
                supports_tools=True,
                supports_structured_output=True,
                supports_vision=is_vision,
                supports_reasoning=is_reasoning,
                context_window=ctx_len,
                max_output_tokens=max_out,
                input_modalities=["text", "image"] if is_vision else ["text"],
                output_modalities=["text"],
                rpm_limit=40,
            )

            clean_id = model_id.split("/")[-1].lower()
            disp = humanize_model_name(model_id)
            intel_score = 94.0 if is_reasoning else (90.0 if ("70b" in mid_lower or "large" in mid_lower or "405b" in mid_lower) else 84.0)
            speed_score = 86.0

            logical_models.append(
                LogicalModel(
                    logical_model_id=clean_id,
                    display_name=disp,
                    family=model_id.split("/")[0].lower() if "/" in model_id else "nvidia",
                    capabilities=caps,
                    intelligence_score=intel_score,
                    speed_score=speed_score,
                    status=ModelStatus.ACTIVE,
                )
            )
            endpoints.append(
                ProviderEndpoint(
                    endpoint_id=f"nvidia::{model_id}",
                    logical_model_id=clean_id,
                    provider="nvidia",
                    provider_model_id=model_id,
                    display_name=f"NVIDIA — {disp}",
                    capabilities=caps,
                    intelligence_score=intel_score,
                    speed_score=speed_score,
                    status=ModelStatus.ACTIVE,
                    metadata={"owned_by": item.get("owned_by", "")},
                )
            )

        logger.info("NVIDIA catalog sync: discovered %d NIM models", len(endpoints))
        return logical_models, endpoints

    async def fetch_audio_models(
        self,
        api_key: str = "",
        account_id: str = "",
    ) -> list[dict[str, Any]]:
        key = (api_key or "").strip()
        if is_placeholder_secret(key):
            keys = key_manager.peek_keys("nvidia")
            key = keys[0] if keys else ""
        headers = {"Authorization": f"Bearer {key}"} if (key and not is_placeholder_secret(key)) else {}

        async with httpx.AsyncClient(timeout=20.0) as client:
            resp = await client.get("https://integrate.api.nvidia.com/v1/models", headers=headers)
            resp.raise_for_status()
            data = resp.json()

        audio_models: list[dict[str, Any]] = []
        seen: set[str] = set()
        for item in data.get("data", []):
            mid = str(item.get("id") or "").strip()
            if not mid or mid in seen:
                continue
            low = mid.lower()
            if any(bad in low for bad in ("embed", "bge", "rerank", "guard", "safety", "detector", "calibration", "translate")):
                continue
            if any(k in low for k in ("whisper", "parakeet", "canary", "asr", "omni")):
                kind = "stt"
            elif any(k in low for k in ("tts", "fastpitch", "magpie", "vocoder", "speech-synthesis")):
                kind = "tts"
            else:
                continue
            seen.add(mid)
            audio_models.append(
                {
                    "id": mid,
                    "provider": "nvidia",
                    "kind": kind,
                    "display_name": f"NVIDIA — {humanize_model_name(mid)}",
                    "owned_by": str(item.get("owned_by") or "NVIDIA NIM"),
                    "context_window": int(item.get("context_length") or 32_768),
                }
            )
        audio_models.sort(key=lambda m: (m["kind"], m["id"]))
        return audio_models
