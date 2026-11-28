"""
backend/llm/catalog/synchronizer.py — Concurrent dynamic catalog discovery and sync.
"""

from __future__ import annotations

import asyncio
import logging
import time
from datetime import datetime, timezone
from typing import Any

from ..rotation import normalize_provider
from .models import ProviderEndpoint
from .providers import (
    BaseCatalogSource,
    CloudflareCatalogSource,
    GoogleCatalogSource,
    GroqCatalogSource,
    NvidiaCatalogSource,
)
from .store import catalog_store

logger = logging.getLogger(__name__)


class CatalogSynchronizer:
    def __init__(self) -> None:
        self.sources: dict[str, BaseCatalogSource] = {
            "groq": GroqCatalogSource(),
            "google": GoogleCatalogSource(),
            "cloudflare": CloudflareCatalogSource(),
            "nvidia": NvidiaCatalogSource(),
        }
        self._discovery_cache: dict[str, tuple[float, list[dict[str, Any]]]] = {}

    async def sync_provider(
        self,
        provider_id: str,
        api_key: str = "",
        account_id: str = "",
    ) -> dict[str, Any]:
        prov = normalize_provider(provider_id)
        source = self.sources.get(prov)
        if not source:
            return {"provider": prov, "status": "failed", "error": f"Unknown provider '{provider_id}'"}

        start_t = time.monotonic()
        sync_time = datetime.now(timezone.utc)
        try:
            logical_models, endpoints = await asyncio.wait_for(
                source.fetch_models(api_key=api_key, account_id=account_id),
                timeout=30.0,
            )

            existing_eps = await catalog_store.get_provider_endpoints(provider=prov)
            fetched_ids = {ep.endpoint_id for ep in endpoints}

            for lm in logical_models:
                await catalog_store.upsert_logical_model(lm)
            for ep in endpoints:
                await catalog_store.upsert_provider_endpoint(ep)

            if endpoints:
                for old_ep in existing_eps:
                    eid = old_ep.get("endpoint_id")
                    if eid and eid not in fetched_ids:
                        await catalog_store.tombstone_endpoint(old_ep)

            duration_ms = int((time.monotonic() - start_t) * 1000)
            entry = {
                "provider": prov,
                "sync_at": sync_time.isoformat().replace("+00:00", "Z"),
                "status": "success" if endpoints else "empty",
                "models_discovered": len(endpoints),
                "error": None,
                "duration_ms": duration_ms,
            }
            await catalog_store.log_catalog_sync(entry)
            return entry
        except Exception as exc:
            duration_ms = int((time.monotonic() - start_t) * 1000)
            logger.warning("CatalogSynchronizer: %s sync failed: %s", prov, exc)
            entry = {
                "provider": prov,
                "sync_at": sync_time.isoformat().replace("+00:00", "Z"),
                "status": "failed",
                "models_discovered": 0,
                "error": str(exc)[:300],
                "duration_ms": duration_ms,
            }
            await catalog_store.log_catalog_sync(entry)
            return entry

    async def discover_for_credentials(
        self,
        provider_id: str,
        api_key: str = "",
        account_id: str = "",
        persist_to_catalog: bool = True,
    ) -> list[dict[str, Any]]:
        """
        Live dynamic discovery using specific credentials (e.g. a user's personal API key).
        Caches results briefly and optionally merges discovered endpoints into `catalog_store`.
        """
        prov = normalize_provider(provider_id)
        source = self.sources.get(prov)
        if not source:
            raise ValueError(f"Unsupported provider '{provider_id}'")

        logical_models, endpoints = await asyncio.wait_for(
            source.fetch_models(api_key=api_key, account_id=account_id),
            timeout=25.0,
        )
        if persist_to_catalog:
            for lm in logical_models:
                await catalog_store.upsert_logical_model(lm)
            for ep in endpoints:
                await catalog_store.upsert_provider_endpoint(ep)

        return [ep.model_dump(mode="json") for ep in endpoints]

    async def discover_all_audio_models(
        self,
        credentials_by_provider: dict[str, tuple[str, str]] | None = None,
    ) -> tuple[list[dict[str, Any]], list[dict[str, Any]]]:
        """Concurrently discover STT (Whisper/ASR) and TTS models across all 4 providers."""
        creds = credentials_by_provider or {}

        async def _one(pid: str, src: BaseCatalogSource) -> list[dict[str, Any]]:
            key, acct = creds.get(pid, ("", ""))
            try:
                return await asyncio.wait_for(src.fetch_audio_models(api_key=key, account_id=acct), timeout=15.0)
            except Exception as exc:
                logger.debug("CatalogSynchronizer: audio discovery skipped for %s: %s", pid, exc)
                return []

        batches = await asyncio.gather(*(_one(pid, src) for pid, src in self.sources.items()))
        stt: list[dict[str, Any]] = []
        tts: list[dict[str, Any]] = []
        for items in batches:
            for item in items:
                if item.get("kind") == "tts":
                    tts.append(item)
                else:
                    stt.append(item)
        return stt, tts

    async def sync_all_providers(self) -> dict[str, Any]:
        start_t = time.monotonic()
        results = await asyncio.gather(
            *(self.sync_provider(p) for p in self.sources),
            return_exceptions=True,
        )
        details: list[dict[str, Any]] = []
        total = 0
        for r in results:
            if isinstance(r, dict):
                details.append(r)
                total += int(r.get("models_discovered", 0))
            else:
                details.append({"status": "failed", "error": str(r)})
        elapsed_ms = int((time.monotonic() - start_t) * 1000)
        logger.info("CatalogSynchronizer: synced %d providers (%d endpoints in %dms)", len(self.sources), total, elapsed_ms)
        return {
            "sync_at": datetime.now(timezone.utc).isoformat().replace("+00:00", "Z"),
            "providers_synced": len(self.sources),
            "models_discovered": total,
            "details": details,
        }

    async def start_periodic_sync(self, interval_hours: int = 6) -> None:
        while True:
            try:
                await self.sync_all_providers()
            except asyncio.CancelledError:
                raise
            except Exception as exc:
                logger.warning("Periodic catalog sync error: %s", exc)
            await asyncio.sleep(interval_hours * 3600)


synchronizer = CatalogSynchronizer()
