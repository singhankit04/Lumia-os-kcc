"""
backend/llm — Lumia Multi-Provider LLM Engine, Key Rotation & Dynamic Catalog.
"""

from .client_factory import (
    ClientFactory,
    LLMProvider,
    LumiaLLMBridge,
    StreamChunk,
    close_all_cached_clients,
    get_llm_for_request,
    invalidate_client_cache,
    parse_text_tool_calls,
)
from .rotation import (
    CoolingError,
    KeyManager,
    SUPPORTED_PROVIDERS,
    UserPoolRegistry,
    key_manager,
    normalize_provider,
    split_key_pool,
    user_pools,
)

__all__ = [
    "ClientFactory",
    "LLMProvider",
    "LumiaLLMBridge",
    "StreamChunk",
    "close_all_cached_clients",
    "get_llm_for_request",
    "invalidate_client_cache",
    "parse_text_tool_calls",
    "CoolingError",
    "KeyManager",
    "SUPPORTED_PROVIDERS",
    "UserPoolRegistry",
    "key_manager",
    "normalize_provider",
    "split_key_pool",
    "user_pools",
]
