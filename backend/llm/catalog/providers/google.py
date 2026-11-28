"""
backend/llm/catalog/providers/google.py — Dynamic Google Gemini model discovery.
Endpoint: GET https://generativelanguage.googleapis.com/v1beta/models
Zero hardcoded fallback lists: models are discovered strictly from the live API.
"""

from __future__ import annotations

import logging
from typing import Any

import httpx

from ...rotation import is_placeholder_secret, key_manager
from ..models import LogicalModel, ModelCapabilities, ModelStatus, ProviderEndpoint
from .base import BaseCatalogSource, humanize_model_name

logger = logging.getLogger(__name__)

_GOOGLE_SKIP_KEYWORDS = ("embedding", "aqa", "imagen", "veo", "tts", "robotics", "native-audio")


class GoogleCatalogSource(BaseCatalogSource):
    def __init__(self) -> None:
        super().__init__("google")

    async def fetch_models(
        self,
        api_key: str = "",
        account_id: str = "",
    ) -> tuple[list[LogicalModel], list[ProviderEndpoint]]:
        key = (api_key or "").strip()
        if is_placeholder_secret(key):
            keys = key_manager.peek_keys("google")
            key = keys[0] if keys else ""
        if not key or is_placeholder_secret(key):
            return [], []

        base_url = f"https://generativelanguage.googleapis.com/v1beta/models?key={key}"
        logical_models: list[LogicalModel] = []
        endpoints: list[ProviderEndpoint] = []
        seen: set[str] = set()

        async with httpx.AsyncClient(timeout=20.0) as client:
            page_token: str | None = None
            while True:
                fetch_url = f"{base_url}&pageToken={page_token}" if page_token else base_url
                resp = await client.get(fetch_url)
                resp.raise_for_status()
                data = resp.json()

                for item in data.get("models", []):
                    raw_name = str(item.get("name") or "")
                    model_id = raw_name.removeprefix("models/").strip()
                    if not model_id or model_id in seen:
                        continue

                    methods = item.get("supportedGenerationMethods") or []
                    if "generateContent" not in methods:
                        continue

                    mid_lower = model_id.lower()
                    if any(sk in mid_lower for sk in _GOOGLE_SKIP_KEYWORDS):
                        continue
                    seen.add(model_id)

                    input_tok = int(item.get("inputTokenLimit") or 1_048_576)
                    output_tok = int(item.get("outputTokenLimit") or 8_192)
                    is_gemini = "gemini" in mid_lower
                    is_pro = "pro" in mid_lower
                    is_flash = "flash" in mid_lower
                    supports_reasoning = bool(item.get("thinking")) or "2.5" in mid_lower or "thinking" in mid_lower

                    caps = ModelCapabilities(
                        supports_chat=True,
                        supports_streaming=True,
                        supports_tools=is_gemini,
                        supports_structured_output=is_gemini,
                        supports_vision=is_gemini,
                        supports_reasoning=supports_reasoning,
                        context_window=input_tok,
                        max_output_tokens=output_tok,
                        input_modalities=["text", "image"] if is_gemini else ["text"],
                        output_modalities=["text"],
                        rpm_limit=15 if is_flash else 2,
                        rpd_limit=1500 if is_flash else 50,
                        tpm_limit=1_000_000 if is_flash else 32_000,
                    )

                    clean_id = mid_lower
                    disp = str(item.get("displayName") or humanize_model_name(model_id)).strip()
                    intel_score = 92.0 if is_pro else (86.0 if is_flash else 78.0)
                    speed_score = 94.0 if is_flash else 76.0

                    logical_models.append(
                        LogicalModel(
                            logical_model_id=clean_id,
                            display_name=disp,
                            family="gemini" if is_gemini else "gemma",
                            capabilities=caps,
                            intelligence_score=intel_score,
                            speed_score=speed_score,
                            status=ModelStatus.ACTIVE,
                        )
                    )
                    endpoints.append(
                        ProviderEndpoint(
                            endpoint_id=f"google::{model_id}",
                            logical_model_id=clean_id,
                            provider="google",
                            provider_model_id=model_id,
                            display_name=f"Google — {disp}",
                            capabilities=caps,
                            intelligence_score=intel_score,
                            speed_score=speed_score,
                            status=ModelStatus.ACTIVE,
                            metadata={"version": item.get("version", "")},
                        )
                    )

                page_token = data.get("nextPageToken")
                if not page_token:
                    break

        logger.info("Google catalog sync: discovered %d models", len(endpoints))
        return logical_models, endpoints

    async def fetch_audio_models(
        self,
        api_key: str = "",
        account_id: str = "",
    ) -> list[dict[str, Any]]:
        key = (api_key or "").strip()
        if is_placeholder_secret(key):
            keys = key_manager.peek_keys("google")
            key = keys[0] if keys else ""
        if not key or is_placeholder_secret(key):
            return []

        base_url = f"https://generativelanguage.googleapis.com/v1beta/models?key={key}"
        audio_models: list[dict[str, Any]] = []
        seen: set[str] = set()

        async with httpx.AsyncClient(timeout=20.0) as client:
            page_token: str | None = None
            while True:
                fetch_url = f"{base_url}&pageToken={page_token}" if page_token else base_url
                resp = await client.get(fetch_url)
                resp.raise_for_status()
                data = resp.json()

                for item in data.get("models", []):
                    mid = str(item.get("name") or "").removeprefix("models/").strip()
                    if not mid or mid in seen:
                        continue
                    methods = item.get("supportedGenerationMethods") or []
                    if "generateContent" not in methods:
                        continue
                    low = mid.lower()
                    if any(k in low for k in ("embedding", "aqa", "imagen", "veo", "robotics")):
                        continue
                    if "tts" in low:
                        kind = "tts"
                    elif "gemini" in low and "native-audio" not in low:
                        kind = "stt"
                    else:
                        continue
                    seen.add(mid)
                    disp = str(item.get("displayName") or humanize_model_name(mid)).strip()
                    audio_models.append(
                        {
                            "id": mid,
                            "provider": "google",
                            "kind": kind,
                            "display_name": f"Google — {disp}",
                            "owned_by": "Google Gemini",
                            "context_window": int(item.get("inputTokenLimit") or 1_048_576),
                        }
                    )

                page_token = data.get("nextPageToken")
                if not page_token:
                    break

        audio_models.sort(key=lambda m: (m["kind"], 0 if "flash" in m["id"].lower() else 1, m["id"]))
        return audio_models
