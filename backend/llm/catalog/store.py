"""
backend/llm/catalog/store.py — Async MongoDB + in-memory persistence for dynamic catalog & traces.
"""

from __future__ import annotations

import logging
from datetime import datetime, timezone
from typing import Any

from .models import LogicalModel, ModelStatus, ProviderEndpoint

logger = logging.getLogger(__name__)


def _sanitize_doc(doc: dict[str, Any] | None) -> dict[str, Any] | None:
    if not doc:
        return doc
    doc.pop("_id", None)
    for k, v in list(doc.items()):
        if isinstance(v, datetime):
            doc[k] = v.isoformat().replace("+00:00", "Z")
        elif isinstance(v, dict):
            _sanitize_doc(v)
    return doc


def _sanitize_docs(docs: list[dict[str, Any]]) -> list[dict[str, Any]]:
    for d in docs:
        _sanitize_doc(d)
    return docs


class CatalogStore:
    """Stores discovered models, provider endpoints, sync logs, and invocation traces."""

    def __init__(self) -> None:
        self._db: Any = None
        self._logical_models: dict[str, dict[str, Any]] = {}
        self._endpoints: dict[str, dict[str, Any]] = {}
        self._sync_logs: dict[str, dict[str, Any]] = {}
        self._traces: list[dict[str, Any]] = []

    def set_db(self, db: Any) -> None:
        self._db = db

    def clear_memory(self) -> None:
        self._logical_models.clear()
        self._endpoints.clear()
        self._sync_logs.clear()
        self._traces.clear()

    async def upsert_logical_model(self, model: LogicalModel) -> None:
        data = model.model_dump()
        self._logical_models[model.logical_model_id] = _sanitize_doc(data.copy()) or {}
        if self._db is None:
            return
        try:
            await self._db["model_catalog"].update_one(
                {"logical_model_id": model.logical_model_id},
                {"$set": data},
                upsert=True,
            )
        except Exception as exc:
            logger.debug("CatalogStore upsert_logical_model failed: %s", exc)

    async def upsert_provider_endpoint(self, endpoint: ProviderEndpoint) -> None:
        data = endpoint.model_dump()
        # Preserve existing runtime observed_metrics if we already recorded telemetry
        existing = self._endpoints.get(endpoint.endpoint_id)
        if existing and existing.get("observed_metrics", {}).get("total_requests", 0) > 0:
            if data.get("observed_metrics", {}).get("total_requests", 0) == 0:
                data["observed_metrics"] = existing["observed_metrics"]
        self._endpoints[endpoint.endpoint_id] = _sanitize_doc(data.copy()) or {}
        if self._db is None:
            return
        try:
            await self._db["provider_endpoints"].update_one(
                {"endpoint_id": endpoint.endpoint_id},
                {"$set": data},
                upsert=True,
            )
        except Exception as exc:
            logger.debug("CatalogStore upsert_provider_endpoint failed: %s", exc)

    async def get_all_logical_models(self, status_filter: str | None = None) -> list[dict[str, Any]]:
        if self._db is not None:
            try:
                query: dict[str, Any] = {}
                if status_filter:
                    query["status"] = status_filter
                docs = await self._db["model_catalog"].find(query, {"_id": 0}).sort("display_name", 1).to_list(length=2000)
                if docs:
                    return _sanitize_docs(docs)
            except Exception as exc:
                logger.debug("CatalogStore get_all_logical_models DB read failed: %s", exc)
        docs = list(self._logical_models.values())
        if status_filter:
            docs = [d for d in docs if d.get("status") == status_filter]
        docs.sort(key=lambda x: str(x.get("display_name", "")).lower())
        return [dict(d) for d in docs]

    async def get_provider_endpoints(
        self,
        provider: str | None = None,
        status_filter: str | None = None,
    ) -> list[dict[str, Any]]:
        if self._db is not None:
            try:
                query: dict[str, Any] = {}
                if provider:
                    query["provider"] = provider.lower()
                if status_filter:
                    query["status"] = status_filter
                docs = await self._db["provider_endpoints"].find(query, {"_id": 0}).to_list(length=3000)
                if docs:
                    sanitized = _sanitize_docs(docs)
                    for d in sanitized:
                        if d.get("endpoint_id"):
                            self._endpoints[d["endpoint_id"]] = d
                    return sanitized
            except Exception as exc:
                logger.debug("CatalogStore get_provider_endpoints DB read failed: %s", exc)
        docs = list(self._endpoints.values())
        if provider:
            p_low = provider.lower()
            docs = [d for d in docs if str(d.get("provider", "")).lower() == p_low]
        if status_filter:
            docs = [d for d in docs if d.get("status") == status_filter]
        return [dict(d) for d in docs]

    async def get_endpoint(self, provider: str, model_id: str) -> dict[str, Any] | None:
        eid = f"{provider.lower()}::{model_id}"
        if eid in self._endpoints:
            return dict(self._endpoints[eid])
        if self._db is not None:
            try:
                doc = await self._db["provider_endpoints"].find_one({"endpoint_id": eid}, {"_id": 0})
                if doc:
                    san = _sanitize_doc(doc) or {}
                    self._endpoints[eid] = san
                    return dict(san)
            except Exception:
                pass
        return None

    async def update_observed_metrics(
        self,
        endpoint_id: str,
        *,
        success: bool,
        latency_ms: int = 0,
        supports_tools: bool | None = None,
    ) -> None:
        ep = self._endpoints.get(endpoint_id)
        if not ep and self._db is not None:
            try:
                doc = await self._db["provider_endpoints"].find_one({"endpoint_id": endpoint_id}, {"_id": 0})
                if doc:
                    ep = _sanitize_doc(doc) or {}
            except Exception:
                ep = None
        if not ep:
            return

        obs = dict(ep.get("observed_metrics") or {})
        prev_total = int(obs.get("total_requests") or 0)
        prev_rate = float(obs.get("success_rate_pct") if obs.get("success_rate_pct") is not None else 100.0)
        prev_lat = obs.get("avg_latency_ms")

        new_total = prev_total + 1
        successes = (prev_rate / 100.0) * prev_total + (1.0 if success else 0.0)
        new_rate = round((successes / new_total) * 100.0, 2)
        new_lat = (
            round(((float(prev_lat) * prev_total) + latency_ms) / new_total, 1)
            if (prev_lat is not None and latency_ms > 0)
            else (float(latency_ms) if latency_ms > 0 else prev_lat)
        )

        obs["total_requests"] = new_total
        obs["success_rate_pct"] = new_rate
        obs["avg_latency_ms"] = new_lat
        obs["last_seen_at"] = datetime.now(timezone.utc).isoformat().replace("+00:00", "Z")
        ep["observed_metrics"] = obs

        update_set: dict[str, Any] = {"observed_metrics": obs}
        if supports_tools is not None:
            caps = dict(ep.get("capabilities") or {})
            caps["supports_tools"] = supports_tools
            ep["capabilities"] = caps
            update_set["capabilities.supports_tools"] = supports_tools

        self._endpoints[endpoint_id] = ep
        if self._db is not None:
            try:
                await self._db["provider_endpoints"].update_one({"endpoint_id": endpoint_id}, {"$set": update_set})
            except Exception:
                pass

    async def tombstone_endpoint(self, endpoint_doc: dict[str, Any]) -> None:
        missing_cnt = int(endpoint_doc.get("missing_count", 0)) + 1
        status = ModelStatus.RETIRED if missing_cnt >= 3 else (ModelStatus.DEGRADED if missing_cnt >= 2 else endpoint_doc.get("status", ModelStatus.ACTIVE))
        eid = endpoint_doc.get("endpoint_id", "")
        if not eid:
            return
        updated = {**endpoint_doc, "missing_count": missing_cnt, "status": str(status)}
        self._endpoints[eid] = updated
        if self._db is not None:
            try:
                await self._db["provider_endpoints"].update_one(
                    {"endpoint_id": eid},
                    {"$set": {"missing_count": missing_cnt, "status": str(status)}},
                )
            except Exception:
                pass

    async def log_catalog_sync(self, entry: dict[str, Any]) -> None:
        prov = str(entry.get("provider", "unknown")).lower()
        self._sync_logs[prov] = _sanitize_doc(dict(entry)) or {}
        if self._db is None:
            return
        try:
            await self._db["catalog_sync_log"].update_one({"provider": prov}, {"$set": entry}, upsert=True)
        except Exception as exc:
            logger.debug("CatalogStore log_catalog_sync failed: %s", exc)

    async def get_latest_sync_logs(self) -> list[dict[str, Any]]:
        if self._db is not None:
            try:
                docs = await self._db["catalog_sync_log"].find({}, {"_id": 0}).sort("sync_at", -1).to_list(length=20)
                if docs:
                    return _sanitize_docs(docs)
            except Exception:
                pass
        return list(self._sync_logs.values())

    async def log_invocation_trace(self, trace: dict[str, Any]) -> None:
        self._traces.insert(0, _sanitize_doc(dict(trace)) or {})
        if len(self._traces) > 500:
            self._traces.pop()
        if self._db is None:
            return
        try:
            await self._db["invocation_traces"].insert_one(trace)
        except Exception as exc:
            logger.debug("CatalogStore log_invocation_trace failed: %s", exc)

    async def get_recent_invocation_traces(self, limit: int = 50, user_id: str | None = None) -> list[dict[str, Any]]:
        if self._db is not None:
            try:
                query = {"user_id": user_id} if user_id else {}
                docs = await self._db["invocation_traces"].find(query, {"_id": 0}).sort("timestamp", -1).limit(limit).to_list(length=limit)
                if docs:
                    return _sanitize_docs(docs)
            except Exception:
                pass
        docs = self._traces
        if user_id:
            docs = [d for d in docs if d.get("user_id") == user_id]
        return [dict(d) for d in docs[:limit]]


catalog_store = CatalogStore()
