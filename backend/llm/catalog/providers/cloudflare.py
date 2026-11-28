"""
backend/llm/catalog/providers/cloudflare.py — Dynamic Cloudflare Workers AI model discovery.
Uses authenticated `/accounts/{account_id}/ai/models/search` when credentials exist,
and falls back dynamically to Cloudflare's public Workers AI catalog page otherwise.
"""

from __future__ import annotations

import logging
import re
from typing import Any

import httpx

from ...rotation import is_placeholder_secret, key_manager, parse_cloudflare_key
from ..models import LogicalModel, ModelCapabilities, ModelStatus, ProviderEndpoint
from .base import BaseCatalogSource, humanize_model_name

logger = logging.getLogger(__name__)

_CLOUDFLARE_SKIP_KEYWORDS = (
    "whisper", "flux", "melotts", "embedding", "rerank", "stable-diffusion",
    "bge", "aura", "tts", "resnet", "distilbert", "lucid-origin", "dreamshaper",
    "phoenix", "smart-turn", "indictrans", "m2m100", "bart",
)


class CloudflareCatalogSource(BaseCatalogSource):
    def __init__(self) -> None:
        super().__init__("cloudflare")

    async def fetch_models(
        self,
        api_key: str = "",
        account_id: str = "",
    ) -> tuple[list[LogicalModel], list[ProviderEndpoint]]:
        acct_id, token = parse_cloudflare_key(api_key, fallback_account_id=account_id)
        if not is_placeholder_secret(token) and not is_placeholder_secret(acct_id) and acct_id and token:
            try:
                models = await self._fetch_authenticated_catalog(acct_id, token)
                if models[1]:
                    return models
            except Exception as exc:
                logger.warning("Cloudflare authenticated discovery failed (%s); falling back to public catalog", exc)
        else:
            for pool_key in key_manager.peek_keys("cloudflare"):
                p_acct, p_tok = parse_cloudflare_key(pool_key)
                if p_acct and p_tok and not is_placeholder_secret(p_acct) and not is_placeholder_secret(p_tok):
                    try:
                        models = await self._fetch_authenticated_catalog(p_acct, p_tok)
                        if models[1]:
                            return models
                    except Exception as exc:
                        logger.warning("Cloudflare authenticated discovery failed (%s); trying next/public catalog", exc)

        return await self._fetch_public_dynamic_catalog()

    async def _fetch_authenticated_catalog(
        self,
        account_id: str,
        api_token: str,
    ) -> tuple[list[LogicalModel], list[ProviderEndpoint]]:
        headers = {"Authorization": f"Bearer {api_token}"}
        all_items: list[dict[str, Any]] = []
        page = 1

        async with httpx.AsyncClient(timeout=25.0) as client:
            while page <= 10:
                url = (
                    f"https://api.cloudflare.com/client/v4/accounts/{account_id}"
                    f"/ai/models/search?task=Text%20Generation&per_page=100&page={page}"
                )
                resp = await client.get(url, headers=headers)
                resp.raise_for_status()
                payload = resp.json()
                results = payload.get("result") or []
                if not results:
                    break
                all_items.extend(results)
                info = payload.get("result_info") or {}
                total_pages = int(info.get("total_pages") or 1)
                if page >= total_pages:
                    break
                page += 1

        logger.info("Cloudflare authenticated catalog: discovered %d raw entries", len(all_items))
        return self._parse_items(all_items)

    async def _fetch_public_dynamic_catalog(self) -> tuple[list[LogicalModel], list[ProviderEndpoint]]:
        doc_url = "https://developers.cloudflare.com/workers-ai/models/"
        slugs: list[str] = []
        try:
            async with httpx.AsyncClient(timeout=20.0, follow_redirects=True) as client:
                resp = await client.get(doc_url)
                if resp.status_code == 200:
                    found = re.findall(r"@(?:cf|hf)/[a-zA-Z0-9_\-\.]+/[a-zA-Z0-9_\-\.]+", resp.text)
                    slugs = sorted(set(found))
        except Exception as exc:
            logger.warning("Cloudflare public catalog fetch failed: %s", exc)

        if not slugs:
            return [], []

        items = [
            {"name": slug, "task": {"name": "Text Generation"}, "properties": []}
            for slug in slugs
        ]
        logger.info("Cloudflare public catalog: discovered %d candidate slugs", len(items))
        return self._parse_items(items)

    def _parse_items(self, items: list[dict[str, Any]]) -> tuple[list[LogicalModel], list[ProviderEndpoint]]:
        logical_models: list[LogicalModel] = []
        endpoints: list[ProviderEndpoint] = []
        seen: set[str] = set()

        for item in items:
            model_name = str(item.get("name") or "").strip()
            if not model_name or model_name in seen:
                continue

            m_lower = model_name.lower()
            if any(sk in m_lower for sk in _CLOUDFLARE_SKIP_KEYWORDS):
                continue

            task = item.get("task") or {}
            task_name = str(task.get("name") if isinstance(task, dict) else task).lower()
            if task_name and not any(k in task_name for k in ("text", "chat", "image-to-text", "generation")):
                continue

            seen.add(model_name)

            # Parse Cloudflare `properties` list dynamically when present
            props: dict[str, Any] = {}
            for p in item.get("properties") or []:
                if isinstance(p, dict) and p.get("property_id"):
                    props[str(p["property_id"]).lower()] = p.get("value")

            raw_ctx = item.get("context_window") or props.get("context_window") or props.get("max_input_tokens")
            try:
                ctx_len = int(raw_ctx) if raw_ctx else (128_000 if ("glm" in m_lower or "70b" in m_lower) else 32_768)
            except (TypeError, ValueError):
                ctx_len = 32_768

            fn_prop = props.get("function_calling")
            supports_tools = (str(fn_prop).lower() != "false") if fn_prop is not None else True
            supports_vision = "image" in task_name or any(k in m_lower for k in ("vl", "vision", "llava", "moondream"))
            supports_reasoning = any(k in m_lower for k in ("r1", "reasoning", "glm-5", "qwq", "think"))
            max_out = 16_384 if supports_reasoning else 8_192

            caps = ModelCapabilities(
                supports_chat=True,
                supports_streaming=True,
                supports_tools=supports_tools,
                supports_structured_output=supports_tools,
                supports_vision=supports_vision,
                supports_reasoning=supports_reasoning,
                context_window=ctx_len,
                max_output_tokens=max_out,
                input_modalities=["text", "image"] if supports_vision else ["text"],
                output_modalities=["text"],
            )

            clean_id = model_name.removeprefix("@cf/").removeprefix("@hf/").replace("/", "-").lower()
            disp = humanize_model_name(model_name)
            intel_score = 92.0 if supports_reasoning else (88.0 if "70b" in m_lower or "glm-4.7" in m_lower else 80.0)
            speed_score = 90.0 if ("flash" in m_lower or "fast" in m_lower) else 84.0

            logical_models.append(
                LogicalModel(
                    logical_model_id=clean_id,
                    display_name=disp,
                    family="cloudflare",
                    capabilities=caps,
                    intelligence_score=intel_score,
                    speed_score=speed_score,
                    status=ModelStatus.ACTIVE,
                )
            )
            endpoints.append(
                ProviderEndpoint(
                    endpoint_id=f"cloudflare::{model_name}",
                    logical_model_id=clean_id,
                    provider="cloudflare",
                    provider_model_id=model_name,
                    display_name=f"Cloudflare — {disp}",
                    capabilities=caps,
                    intelligence_score=intel_score,
                    speed_score=speed_score,
                    status=ModelStatus.ACTIVE,
                    metadata={"description": str(item.get("description") or "")[:240]},
                )
            )

        return logical_models, endpoints

    async def fetch_audio_models(
        self,
        api_key: str = "",
        account_id: str = "",
    ) -> list[dict[str, Any]]:
        acct_id, token = parse_cloudflare_key(api_key, fallback_account_id=account_id)
        candidates: list[tuple[str, str]] = []
        if acct_id and token and not is_placeholder_secret(acct_id) and not is_placeholder_secret(token):
            candidates.append((acct_id, token))
        else:
            for pool_key in key_manager.peek_keys("cloudflare"):
                pa, pt = parse_cloudflare_key(pool_key)
                if pa and pt and not is_placeholder_secret(pa) and not is_placeholder_secret(pt):
                    candidates.append((pa, pt))

        raw_items: list[dict[str, Any]] = []
        for pa, pt in candidates:
            try:
                async with httpx.AsyncClient(timeout=20.0) as client:
                    page = 1
                    while page <= 5:
                        url = (
                            f"https://api.cloudflare.com/client/v4/accounts/{pa}"
                            f"/ai/models/search?per_page=100&page={page}"
                        )
                        resp = await client.get(url, headers={"Authorization": f"Bearer {pt}"})
                        resp.raise_for_status()
                        payload = resp.json()
                        results = payload.get("result") or []
                        if not results:
                            break
                        raw_items.extend(results)
                        info = payload.get("result_info") or {}
                        if page >= int(info.get("total_pages") or 1):
                            break
                        page += 1
                if raw_items:
                    break
            except Exception as exc:
                logger.warning("Cloudflare audio model discovery failed (%s); trying next/public", exc)

        if not raw_items:
            try:
                async with httpx.AsyncClient(timeout=20.0, follow_redirects=True) as client:
                    resp = await client.get("https://developers.cloudflare.com/workers-ai/models/")
                    if resp.status_code == 200:
                        found = sorted(set(re.findall(r"@(?:cf|hf)/[a-zA-Z0-9_\-\.]+/[a-zA-Z0-9_\-\.]+", resp.text)))
                        raw_items = [{"name": s, "task": {"name": ""}} for s in found]
            except Exception as exc:
                logger.warning("Cloudflare public audio discovery failed: %s", exc)

        audio_models: list[dict[str, Any]] = []
        seen: set[str] = set()
        for item in raw_items:
            mid = str(item.get("name") or "").strip()
            if not mid or mid in seen:
                continue
            task = item.get("task") or {}
            task_name = str(task.get("name") if isinstance(task, dict) else task).lower()
            low = mid.lower()
            if "automatic speech recognition" in task_name or any(k in low for k in ("whisper", "nova-3", "deepgram/flux")):
                kind = "stt"
            elif "text-to-speech" in task_name or any(k in low for k in ("aura", "melotts")):
                kind = "tts"
            else:
                continue
            seen.add(mid)
            audio_models.append(
                {
                    "id": mid,
                    "provider": "cloudflare",
                    "kind": kind,
                    "display_name": f"Cloudflare — {humanize_model_name(mid)}",
                    "owned_by": "Cloudflare Workers AI",
                    "context_window": 448,
                }
            )
        audio_models.sort(key=lambda m: (m["kind"], 0 if "whisper" in m["id"].lower() else 1, m["id"]))
        return audio_models
