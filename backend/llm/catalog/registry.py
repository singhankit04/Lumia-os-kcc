"""
backend/llm/catalog/registry.py — Metadata registry for Lumia's 4 LLM providers.
"""

from __future__ import annotations

from dataclasses import dataclass

from ..rotation import normalize_provider


@dataclass(frozen=True)
class ProviderDefinition:
    provider_id: str
    display_name: str
    langchain_adapter: str
    base_url: str
    auth_strategy: str  # "api_key" | "cloudflare_token"
    model_discovery_endpoint: str
    requires_key_for_discovery: bool
    description: str


_PROVIDER_REGISTRY: dict[str, ProviderDefinition] = {
    "groq": ProviderDefinition(
        provider_id="groq",
        display_name="Groq Cloud",
        langchain_adapter="ChatGroq",
        base_url="https://api.groq.com/openai/v1",
        auth_strategy="api_key",
        model_discovery_endpoint="https://api.groq.com/openai/v1/models",
        requires_key_for_discovery=True,
        description="Ultra-fast LPU inference for chat, tool calling, and Whisper voice.",
    ),
    "google": ProviderDefinition(
        provider_id="google",
        display_name="Google Gemini",
        langchain_adapter="ChatGoogleGenerativeAI",
        base_url="https://generativelanguage.googleapis.com/v1beta",
        auth_strategy="api_key",
        model_discovery_endpoint="https://generativelanguage.googleapis.com/v1beta/models",
        requires_key_for_discovery=True,
        description="Google Gemini models via AI Studio API with native vision and tool calling.",
    ),
    "cloudflare": ProviderDefinition(
        provider_id="cloudflare",
        display_name="Cloudflare Workers AI",
        langchain_adapter="ChatOpenAI",
        base_url="https://api.cloudflare.com/client/v4/accounts/{account_id}/ai/v1",
        auth_strategy="cloudflare_token",
        model_discovery_endpoint="https://api.cloudflare.com/client/v4/accounts/{account_id}/ai/models/search",
        requires_key_for_discovery=False,
        description="Edge inference via Cloudflare Workers AI (requires Account ID and API Token).",
    ),
    "nvidia": ProviderDefinition(
        provider_id="nvidia",
        display_name="NVIDIA NIM",
        langchain_adapter="ChatOpenAI",
        base_url="https://integrate.api.nvidia.com/v1",
        auth_strategy="api_key",
        model_discovery_endpoint="https://integrate.api.nvidia.com/v1/models",
        requires_key_for_discovery=False,
        description="NVIDIA NIM hosted open-weights and reasoning models.",
    ),
}


def get_provider_definition(provider_id: str) -> ProviderDefinition | None:
    return _PROVIDER_REGISTRY.get(normalize_provider(provider_id))


def list_providers() -> list[ProviderDefinition]:
    return list(_PROVIDER_REGISTRY.values())
