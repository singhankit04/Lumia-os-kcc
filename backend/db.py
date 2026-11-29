from __future__ import annotations

from typing import Any


def create_client(uri: str) -> Any:
    """Motor client, or an in-process mongomock client when the URI is ``mongomock://``."""
    if uri.startswith("mongomock"):
        from mongomock_motor import AsyncMongoMockClient

        return AsyncMongoMockClient()
    from motor.motor_asyncio import AsyncIOMotorClient

    return AsyncIOMotorClient(uri, serverSelectionTimeoutMS=5000, uuidRepresentation="standard")


async def ensure_indexes(db: Any) -> None:
    await db.users.create_index("email", unique=True)
    await db.refresh_tokens.create_index("token_hash", unique=True)
    await db.refresh_tokens.create_index("user_id")
    await db.refresh_tokens.create_index("expires_at", expireAfterSeconds=0)
    await db.sessions.create_index([("user_id", 1), ("app_id", 1), ("created_at", -1)])
    await db.session_events.create_index([("session_id", 1), ("seq", 1)], unique=True)
    await db.ide_projects.create_index([("user_id", 1), ("last_opened_at", -1)])
    await db.ide_files.create_index([("project_id", 1), ("path", 1)], unique=True)
    await db.video_projects.create_index([("user_id", 1), ("updated_at", -1)])
    await db.video_versions.create_index([("project_id", 1), ("created_at", -1)])
    await db.assets.create_index([("user_id", 1), ("kind", 1), ("created_at", -1)])
    await db.render_jobs.create_index([("user_id", 1), ("created_at", -1)])
    await db.docs.create_index([("user_id", 1), ("updated_at", -1)])
    await db.memories.create_index([("user_id", 1), ("created_at", -1)])
    await db.memories.create_index([("user_id", 1), ("category", 1)])
    await db.session_summaries.create_index([("user_id", 1), ("updated_at", -1)])
    await db.model_catalog.create_index("logical_model_id", unique=True)
    await db.provider_endpoints.create_index("endpoint_id", unique=True)
    await db.provider_endpoints.create_index([("provider", 1), ("status", 1)])
    await db.catalog_sync_log.create_index("provider", unique=True)
    await db.invocation_traces.create_index([("user_id", 1), ("timestamp", -1)])
    await db.api_key_pool.create_index([("provider", 1), ("keyHash", 1)], unique=True)
    await db.approvals.create_index([("user_id", 1), ("status", 1), ("created_at", -1)])
    await db.usage.create_index([("user_id", 1), ("day", -1)])
    from connector.core import ensure_connector_indexes

    await ensure_connector_indexes(db)
