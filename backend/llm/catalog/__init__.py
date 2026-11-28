"""
backend/llm/catalog/__init__.py — Dynamic model catalog & routing package.
"""

from .models import (
    FallbackAttempt,
    InvocationTrace,
    LogicalModel,
    ModelCapabilities,
    ModelStatus,
    ObservedMetrics,
    ProviderEndpoint,
    ProviderName,
    UserModelSelection,
)
from .registry import ProviderDefinition, get_provider_definition, list_providers
from .router import ModelRouter, RouteCandidate, RouterResult, model_router
from .store import CatalogStore, catalog_store
from .synchronizer import CatalogSynchronizer, synchronizer

__all__ = [
    "FallbackAttempt",
    "InvocationTrace",
    "LogicalModel",
    "ModelCapabilities",
    "ModelStatus",
    "ObservedMetrics",
    "ProviderEndpoint",
    "ProviderName",
    "UserModelSelection",
    "ProviderDefinition",
    "get_provider_definition",
    "list_providers",
    "ModelRouter",
    "RouteCandidate",
    "RouterResult",
    "model_router",
    "CatalogStore",
    "catalog_store",
    "CatalogSynchronizer",
    "synchronizer",
]
