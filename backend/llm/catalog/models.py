"""
backend/llm/catalog/models.py — Data models for Lumia's dynamic LLM catalog & routing.
Strictly scoped to: groq, google, cloudflare, nvidia.
"""

from __future__ import annotations

from datetime import datetime, timezone
from enum import StrEnum
from typing import Any
from pydantic import BaseModel, Field


class ModelStatus(StrEnum):
    ACTIVE = "active"
    DEGRADED = "degraded"
    UNAVAILABLE = "unavailable"
    DEPRECATED = "deprecated"
    RETIRED = "retired"


class ProviderName(StrEnum):
    GROQ = "groq"
    GOOGLE = "google"
    CLOUDFLARE = "cloudflare"
    NVIDIA = "nvidia"


class ModelCapabilities(BaseModel):
    supports_chat: bool = True
    supports_streaming: bool = True
    supports_tools: bool = True
    supports_structured_output: bool = True
    supports_vision: bool = False
    supports_reasoning: bool = False
    context_window: int = 128_000
    max_output_tokens: int = 8_192
    input_modalities: list[str] = Field(default_factory=lambda: ["text"])
    output_modalities: list[str] = Field(default_factory=lambda: ["text"])
    rpm_limit: int | None = None
    rpd_limit: int | None = None
    tpm_limit: int | None = None
    tpd_limit: int | None = None


class ObservedMetrics(BaseModel):
    """Runtime observed telemetry metrics updated from live executions."""
    total_requests: int = 0
    success_rate_pct: float = 100.0
    avg_latency_ms: float | None = None
    p95_latency_ms: float | None = None
    avg_ttft_ms: float | None = None
    last_seen_at: datetime | None = None


class LogicalModel(BaseModel):
    logical_model_id: str
    display_name: str
    family: str = "general"
    capabilities: ModelCapabilities = Field(default_factory=ModelCapabilities)
    intelligence_score: float = 75.0
    speed_score: float = 80.0
    status: ModelStatus = ModelStatus.ACTIVE
    observed_metrics: ObservedMetrics = Field(default_factory=ObservedMetrics)
    first_seen_at: datetime = Field(default_factory=lambda: datetime.now(timezone.utc))
    last_seen_at: datetime = Field(default_factory=lambda: datetime.now(timezone.utc))
    missing_count: int = 0


class ProviderEndpoint(BaseModel):
    endpoint_id: str  # e.g. "groq::llama-3.3-70b-versatile"
    logical_model_id: str
    provider: str
    provider_model_id: str
    display_name: str
    capabilities: ModelCapabilities = Field(default_factory=ModelCapabilities)
    intelligence_score: float = 75.0
    speed_score: float = 80.0
    status: ModelStatus = ModelStatus.ACTIVE
    observed_metrics: ObservedMetrics = Field(default_factory=ObservedMetrics)
    last_seen_at: datetime = Field(default_factory=lambda: datetime.now(timezone.utc))
    missing_count: int = 0
    metadata: dict[str, Any] = Field(default_factory=dict)


class UserModelSelection(BaseModel):
    provider: str = "auto"           # "auto" | "groq" | "google" | "cloudflare" | "nvidia"
    model_id: str = "auto"           # "auto" or provider_model_id
    credential_source: str = "auto"  # "auto" | "user" | "lumia"
    routing_strategy: str = "balanced"


class FallbackAttempt(BaseModel):
    step: int
    provider: str
    model_id: str
    outcome: str
    latency_ms: int = 0


class InvocationTrace(BaseModel):
    trace_id: str
    user_id: str | None = None
    app_id: str = "assistant"
    timestamp: datetime = Field(default_factory=lambda: datetime.now(timezone.utc))
    requested_model: str
    provider_preference: str
    selected_provider: str
    selected_model_id: str
    credential_source: str = "lumia"
    selected_key_identifier: str = "key-????"
    attempt_number: int = 1
    rotation_occurred: bool = False
    fallback_occurred: bool = False
    attempt_trail: list[FallbackAttempt] = Field(default_factory=list)
    status: str = "pending"
    latency_ms: int = 0
    time_to_first_token_ms: int | None = None
    input_tokens: int = 0
    output_tokens: int = 0
    total_tokens: int = 0
    tools_used: bool = False
    error_type: str | None = None
    routing_reason: str = ""
