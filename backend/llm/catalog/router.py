"""
backend/llm/catalog/router.py — Dynamic model resolver & health-aware router.
Ranks live discovered endpoints using Beta posterior reliability + speed + intelligence
and respects user explicit vs. auto routing rules. Zero hardcoded model fallbacks.
"""

from __future__ import annotations

import logging
from dataclasses import dataclass, field
from typing import Any

from ..rotation import KeyManager, SUPPORTED_PROVIDERS, key_manager, normalize_provider
from .models import ModelStatus
from .store import catalog_store

logger = logging.getLogger(__name__)


@dataclass
class RouteCandidate:
    provider: str
    model_id: str
    endpoint_id: str
    display_name: str
    capabilities: dict[str, Any] = field(default_factory=dict)
    score: float = 0.0


@dataclass
class RouterResult:
    provider: str
    model: str
    endpoint_id: str
    display_name: str
    routing_strategy: str
    provider_preference: str
    routing_reason: str
    fallback_allowed: bool
    candidates: list[RouteCandidate] = field(default_factory=list)


class ModelRouter:
    async def resolve_candidates(
        self,
        requested_model_id: str = "auto",
        provider_preference: str = "auto",
        required_capabilities: dict[str, Any] | None = None,
        available_providers: set[str] | None = None,
        strategy: str = "balanced",
    ) -> list[RouteCandidate]:
        pref = normalize_provider(provider_preference) if provider_preference else "auto"
        req_model = (requested_model_id or "auto").strip()
        req_low = req_model.lower()

        endpoints = await catalog_store.get_provider_endpoints(
            provider=None if pref == "auto" else pref,
        )
        active_eps = [ep for ep in endpoints if ep.get("status") != ModelStatus.RETIRED]

        if available_providers is not None and pref == "auto":
            active_eps = [ep for ep in active_eps if str(ep.get("provider", "")).lower() in available_providers]

        matched: list[dict[str, Any]] = []
        if req_low != "auto" and req_low:
            exact = [
                ep for ep in active_eps
                if str(ep.get("provider_model_id", "")).lower() == req_low
                or str(ep.get("logical_model_id", "")).lower() == req_low
                or str(ep.get("endpoint_id", "")).lower() == req_low
            ]
            if exact:
                matched = exact
            else:
                partial = [
                    ep for ep in active_eps
                    if req_low in str(ep.get("provider_model_id", "")).lower()
                    or req_low in str(ep.get("logical_model_id", "")).lower()
                ]
                matched = partial

            # If user explicitly picked a provider + model ID not yet in catalog, honor it dynamically
            if not matched and pref != "auto":
                matched = [
                    {
                        "endpoint_id": f"{pref}::{req_model}",
                        "provider": pref,
                        "provider_model_id": req_model,
                        "display_name": f"{pref.upper()} — {req_model}",
                        "capabilities": {
                            "supports_chat": True,
                            "supports_streaming": True,
                            "supports_tools": True,
                            "supports_structured_output": True,
                            "context_window": 128_000,
                            "max_output_tokens": 8_192,
                        },
                        "intelligence_score": 80.0,
                        "speed_score": 80.0,
                        "observed_metrics": {},
                    }
                ]
        else:
            matched = active_eps

        if required_capabilities and matched:
            req_tools = bool(required_capabilities.get("needs_tools"))
            req_vision = bool(required_capabilities.get("needs_vision"))
            min_ctx = int(required_capabilities.get("minimum_context") or 0)
            capable = []
            for ep in matched:
                caps = ep.get("capabilities") or {}
                if req_tools and not caps.get("supports_tools", True):
                    continue
                if req_vision and not caps.get("supports_vision", False):
                    continue
                if min_ctx and int(caps.get("context_window") or 128_000) < min_ctx:
                    continue
                capable.append(ep)
            if capable:
                matched = capable

        ranked = sorted(matched, key=lambda ep: self._score_endpoint(ep, strategy), reverse=True)
        return [
            RouteCandidate(
                provider=str(ep.get("provider", "")).lower(),
                model_id=str(ep.get("provider_model_id", "")),
                endpoint_id=str(ep.get("endpoint_id", "")),
                display_name=str(ep.get("display_name", ep.get("provider_model_id", ""))),
                capabilities=dict(ep.get("capabilities") or {}),
                score=self._score_endpoint(ep, strategy),
            )
            for ep in ranked
        ]

    async def route(
        self,
        provider_preference: str = "auto",
        requested_model: str = "auto",
        strategy: str = "balanced",
        required_capabilities: dict[str, Any] | None = None,
        pool_manager: KeyManager | None = None,
        allow_fallback: bool = True,
    ) -> RouterResult:
        pref = normalize_provider(provider_preference) if provider_preference else "auto"
        req_model = (requested_model or "auto").strip()
        mgr = pool_manager or key_manager

        configured_providers = {p for p in SUPPORTED_PROVIDERS if mgr.has_keys(p)}
        hot_providers = {p for p in SUPPORTED_PROVIDERS if mgr.has_hot_keys(p)}

        # Prefer hot providers first, fall back to any configured provider
        search_providers = hot_providers or configured_providers or set(SUPPORTED_PROVIDERS)

        candidates = await self.resolve_candidates(
            requested_model_id=req_model,
            provider_preference=pref,
            required_capabilities=required_capabilities,
            available_providers=search_providers if pref == "auto" else None,
            strategy=strategy,
        )

        # If specific provider has no discovered catalog models yet and requested_model == "auto"
        if not candidates and pref != "auto":
            raise RuntimeError(
                f"No models discovered yet for provider='{pref}'. "
                "Verify API credentials and run model discovery."
            )

        if not candidates and pref == "auto":
            # Retry across all configured providers without capability filter
            candidates = await self.resolve_candidates(
                requested_model_id="auto",
                provider_preference="auto",
                required_capabilities=None,
                available_providers=search_providers,
                strategy=strategy,
            )

        if not candidates:
            raise RuntimeError(
                "No LLM models discovered for any configured provider. "
                "Configure an API key for Groq, Google, Cloudflare, or NVIDIA NIM and sync the catalog."
            )

        # In auto mode, also rank hot-pool providers above cooling providers
        if pref == "auto" and hot_providers:
            hot_cands = [c for c in candidates if c.provider in hot_providers]
            other_cands = [c for c in candidates if c.provider not in hot_providers]
            candidates = hot_cands + other_cands

        top = candidates[0]
        is_explicit_provider = pref != "auto"
        reason = (
            f"Explicit provider='{top.provider}' model='{top.model_id}'"
            if is_explicit_provider
            else f"Auto ({strategy}): selected provider='{top.provider}' model='{top.model_id}' score={top.score:.1f}"
        )
        return RouterResult(
            provider=top.provider,
            model=top.model_id,
            endpoint_id=top.endpoint_id,
            display_name=top.display_name,
            routing_strategy=strategy,
            provider_preference=pref,
            routing_reason=reason,
            fallback_allowed=allow_fallback and not is_explicit_provider,
            candidates=candidates,
        )

    @staticmethod
    def _score_endpoint(ep: dict[str, Any], strategy: str = "balanced") -> float:
        weights_map = {
            "balanced": {"rel": 0.45, "spd": 0.25, "int": 0.30},
            "smartest": {"rel": 0.20, "spd": 0.10, "int": 0.70},
            "fastest": {"rel": 0.20, "spd": 0.70, "int": 0.10},
            "most_reliable": {"rel": 0.80, "spd": 0.10, "int": 0.10},
        }
        w = weights_map.get(strategy, weights_map["balanced"])
        intel = float(ep.get("intelligence_score") or 75.0)
        spd = float(ep.get("speed_score") or 75.0)
        obs = ep.get("observed_metrics") or {}
        tot_req = int(obs.get("total_requests") or 0)
        succ_rate = float(obs.get("success_rate_pct") if obs.get("success_rate_pct") is not None else 100.0)

        successes = (succ_rate / 100.0) * tot_req
        failures = max(0.0, tot_req - successes)
        expected_rel_pct = ((successes + 1.0) / (successes + failures + 2.0)) * 100.0

        caps = ep.get("capabilities") or {}
        tool_bonus = 5.0 if caps.get("supports_tools", True) else -20.0
        return (expected_rel_pct * w["rel"]) + (spd * w["spd"]) + (intel * w["int"]) + tool_bonus


model_router = ModelRouter()
