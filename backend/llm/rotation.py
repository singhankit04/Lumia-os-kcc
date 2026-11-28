"""
backend/llm/rotation.py — API key pool management with weighted priority rotation.

Manages API key pools strictly for Lumia's 4 supported LLM providers:
  - groq
  - google
  - cloudflare
  - nvidia

Supports both:
  1. Server-wide pools seeded from .env (comma-separated) and MongoDB `api_key_pool`.
  2. Isolated per-user key pools (via `UserPoolRegistry`) when users add one or more
     personal API keys, so multi-key rotation and cooldown tracking work identically
     for BYOK users and Lumia-hosted pools.

State machine per key:
  hot -> cooling (429 / rate-limit, adaptive exponential backoff or Retry-After) -> hot
  hot -> dead    (quota exhausted / invalid auth; quota-dead keys probed after 60m)
"""

from __future__ import annotations

import asyncio
import base64
import hashlib
import logging
import os
import random
import re
import time
from dataclasses import dataclass, field
from datetime import datetime, timedelta, timezone
from typing import Any, Iterable, Optional

import httpx
from cryptography.hazmat.primitives import hashes
from cryptography.hazmat.primitives.ciphers.aead import AESGCM
from cryptography.hazmat.primitives.kdf.hkdf import HKDF

logger = logging.getLogger(__name__)

SUPPORTED_PROVIDERS: tuple[str, ...] = ("groq", "google", "cloudflare", "nvidia")

DEFAULT_COOLDOWN_SECONDS = 60.0

PROVIDER_COOLDOWN_SECONDS: dict[str, float] = {
    "groq": 30.0,
    "google": 60.0,
    "cloudflare": 60.0,
    "nvidia": 60.0,
}

# Initial soft limits used only until live provider response headers populate dynamic limits.
PROVIDER_RPM_SOFT_LIMITS: dict[str, int] = {
    "groq": 30,
    "google": 60,
    "cloudflare": 30,
    "nvidia": 40,
}

PROVIDER_TPM_LIMITS: dict[str, int] = {
    "groq": 6_000,
    "google": 32_000,
    "cloudflare": 100_000,
    "nvidia": 100_000,
}

_PLACEHOLDER_PREFIXES = ("your_", "<your", "changeme", "change_me", "placeholder")
_DURATION_RE = re.compile(r"(?:(\d+(?:\.\d+)?)h)?(?:(\d+(?:\.\d+)?)m(?!s))?(?:(\d+(?:\.\d+)?)ms)?(?:(\d+(?:\.\d+)?)s)?", re.I)


def normalize_provider(provider: str) -> str:
    """Canonicalize provider identifiers and known typo aliases."""
    p = (provider or "").strip().lower()
    if p == "cloudfare":
        return "cloudflare"
    if p in ("gemini", "google_genai", "google-genai"):
        return "google"
    if p in ("nim", "nvidia_nim", "nvidia-nim"):
        return "nvidia"
    return p


def is_placeholder_secret(value: str) -> bool:
    v = (value or "").strip()
    if not v:
        return True
    low = v.lower()
    return any(low.startswith(prefix) for prefix in _PLACEHOLDER_PREFIXES)


def split_key_pool(raw: str | Iterable[str] | None) -> list[str]:
    """Parse single or comma/newline-separated API keys, deduplicating while preserving order."""
    if raw is None:
        return []
    parts: list[str] = []
    items = [raw] if isinstance(raw, str) else list(raw)
    for item in items:
        if not item:
            continue
        for token in re.split(r"[\n,;]+", str(item)):
            clean = token.strip()
            if clean and not is_placeholder_secret(clean) and clean not in parts:
                parts.append(clean)
    return parts


def parse_cloudflare_key(raw_key: str, fallback_account_id: str = "") -> tuple[str, str]:
    """Return (account_id, api_token) from either `account_id:token` or raw token + fallback."""
    val = (raw_key or "").strip()
    if ":" in val:
        acct, tok = val.split(":", 1)
        return acct.strip(), tok.strip()
    return (fallback_account_id or "").strip(), val


def format_cloudflare_key(account_id: str, api_token: str) -> str:
    acct = (account_id or "").strip()
    tok = (api_token or "").strip()
    if not tok:
        return ""
    if ":" in tok:
        return tok
    return f"{acct}:{tok}" if acct else tok


def parse_duration_seconds(raw: str | float | int | None) -> float | None:
    """Parse numeric seconds or Go-style durations (`1m20s`, `2.5s`, `500ms`) into seconds."""
    if raw is None:
        return None
    if isinstance(raw, (int, float)):
        return max(1.0, float(raw))
    s = str(raw).strip()
    if not s:
        return None
    try:
        return max(1.0, float(s))
    except ValueError:
        pass
    m = _DURATION_RE.fullmatch(s)
    if not m or not any(m.groups()):
        return None
    hours, mins, millis, secs = m.groups()
    total = 0.0
    if hours:
        total += float(hours) * 3600.0
    if mins:
        total += float(mins) * 60.0
    if millis:
        total += float(millis) / 1000.0
    if secs:
        total += float(secs)
    return max(1.0, total) if total > 0 else None


def derive_pool_cipher_key(secret: str) -> bytes:
    """Derive a 32-byte AES-256-GCM key from ENCRYPTION_KEY (64-hex) or JWT_SECRET via HKDF."""
    s = (secret or "").strip()
    if len(s) == 64:
        try:
            return bytes.fromhex(s)
        except ValueError:
            pass
    return HKDF(
        algorithm=hashes.SHA256(),
        length=32,
        salt=None,
        info=b"lumia-api-key-pool-v1",
    ).derive((s or "lumia-ephemeral-key").encode("utf-8"))


def encrypt_pool_key(plain_key: str, secret: str) -> str:
    """Encrypt an API key using AES-256-GCM: base64(nonce[12] + ciphertext + tag[16])."""
    aesgcm = AESGCM(derive_pool_cipher_key(secret))
    nonce = os.urandom(12)
    ct = aesgcm.encrypt(nonce, plain_key.encode("utf-8"), None)
    return base64.b64encode(nonce + ct).decode("ascii")


def decrypt_pool_key(encrypted_b64: str, secret: str) -> str:
    """Decrypt an AES-256-GCM encrypted key."""
    raw = base64.b64decode(encrypted_b64)
    nonce = raw[:12]
    ciphertext_and_tag = raw[12:]
    aesgcm = AESGCM(derive_pool_cipher_key(secret))
    return aesgcm.decrypt(nonce, ciphertext_and_tag, None).decode("utf-8")


class CoolingError(Exception):
    """
    Raised when every key in a provider pool is temporarily cooling (or circuit-broken),
    while none are permanently dead. Callers can wait briefly or fall back to another provider.
    """

    def __init__(self, pool_ready_at: float, provider: str = "") -> None:
        self.pool_ready_at = pool_ready_at
        self.provider = provider
        super().__init__(f"All keys cooling for provider='{provider}'" if provider else "All keys cooling")


@dataclass
class KeyLease:
    lease_id: str
    key: str
    provider: str
    provisional_tokens: int
    created_at: float


@dataclass
class _KeyState:
    key: str
    provider: str
    source: str = "env"  # "env" | "db" | "user"
    requests_this_minute: int = 0
    tokens_this_minute: int = 0
    requests_today: int = 0
    tokens_today: int = 0
    total_requests: int = 0
    total_tokens_used: int = 0
    total_errors: int = 0
    consecutive_errors: int = 0
    in_flight_count: int = 0
    provisional_tokens: int = 0
    cooldown_until: float = 0.0
    quota_exhausted_at: float = 0.0
    is_quota_exhausted: bool = False
    is_auth_failed: bool = False
    dynamic_rpm_limit: int | None = None
    dynamic_tpm_limit: int | None = None
    dynamic_rpd_limit: int | None = None
    remaining_requests: int | None = None
    remaining_tokens: int | None = None
    reset_at: float | None = None
    rate_limit_headers: dict[str, str] = field(default_factory=dict)
    active_leases: dict[str, KeyLease] = field(default_factory=dict)
    last_minute_reset: float = field(default_factory=time.monotonic)
    last_token_reset: float = field(default_factory=time.monotonic)
    last_day_reset_utc: str = field(default_factory=lambda: datetime.now(timezone.utc).strftime("%Y-%m-%d"))

    @property
    def is_on_cooldown(self) -> bool:
        return time.monotonic() < self.cooldown_until

    @property
    def key_status(self) -> str:
        if self.is_quota_exhausted or self.is_auth_failed:
            return "dead"
        if self.is_on_cooldown:
            return "cooling"
        return "hot"

    @property
    def masked_key(self) -> str:
        """Safe masked key label for logs and status APIs (no raw secret leak)."""
        raw = self.key
        if self.provider == "cloudflare" and ":" in raw:
            _, raw = raw.split(":", 1)
        if len(raw) <= 6:
            return f"key-{self.provider[:3]}-****"
        return f"key-{self.provider[:3]}-...{raw[-4:]}"

    @property
    def key_suffix(self) -> str:
        raw = self.key.split(":", 1)[1] if (self.provider == "cloudflare" and ":" in self.key) else self.key
        return raw[-6:] if len(raw) >= 6 else raw

    def maybe_reset_minute_counter(self) -> None:
        now = time.monotonic()
        if now - self.last_minute_reset >= 60:
            self.requests_this_minute = 0
            self.last_minute_reset = now

    def maybe_reset_token_counter(self) -> None:
        now = time.monotonic()
        if now - self.last_token_reset >= 60:
            self.tokens_this_minute = 0
            self.last_token_reset = now

    def maybe_reset_day_counter(self) -> None:
        current_day = datetime.now(timezone.utc).strftime("%Y-%m-%d")
        if current_day != self.last_day_reset_utc:
            self.requests_today = 0
            self.tokens_today = 0
            self.last_day_reset_utc = current_day
            if self.is_quota_exhausted and not self.is_auth_failed and (time.monotonic() - self.quota_exhausted_at) >= 1800:
                self.is_quota_exhausted = False
                self.quota_exhausted_at = 0.0


@dataclass
class _ProviderPool:
    provider: str
    keys: list[_KeyState]
    lock: asyncio.Lock = field(default_factory=asyncio.Lock)
    consecutive_provider_errors: int = 0
    circuit_breaker_until: float = 0.0
    dynamic_rpm_limit: int | None = None
    dynamic_tpm_limit: int | None = None
    dynamic_rpd_limit: int | None = None

    def _priority_score(self, k: _KeyState, estimated_tokens: int = 0) -> float:
        """
        Lower score = higher selection priority.
        Combines current RPM load, in-flight concurrency, error streak,
        TPM headroom, and live provider rate-limit headers.
        """
        k.maybe_reset_minute_counter()
        k.maybe_reset_token_counter()
        k.maybe_reset_day_counter()

        score = float(k.requests_this_minute)
        score += k.in_flight_count * 10.0
        score += k.consecutive_errors * 5.0

        effective_tokens = k.tokens_this_minute + k.provisional_tokens + estimated_tokens
        tpm_limit = k.dynamic_tpm_limit or self.dynamic_tpm_limit or PROVIDER_TPM_LIMITS.get(self.provider, 0)
        if tpm_limit > 0:
            ratio = effective_tokens / tpm_limit
            if ratio > 0.90:
                score += 50.0
            elif ratio > 0.75:
                score += 20.0
            elif ratio > 0.50:
                score += 5.0

        if k.remaining_requests is not None:
            if k.remaining_requests <= 1:
                score += 50.0
            elif k.remaining_requests <= 5:
                score += 15.0

        if k.remaining_tokens is not None and estimated_tokens > 0 and k.remaining_tokens < estimated_tokens:
            score += 40.0

        return score

    def next_available(self, estimated_tokens: int = 0) -> _KeyState:
        now = time.monotonic()
        if now < self.circuit_breaker_until:
            raise CoolingError(pool_ready_at=self.circuit_breaker_until, provider=self.provider)

        for k in self.keys:
            k.maybe_reset_day_counter()

        hot = [k for k in self.keys if k.key_status == "hot"]
        if hot:
            ranked = sorted(
                hot,
                key=lambda k: (self._priority_score(k, estimated_tokens=estimated_tokens), random.random()),
            )
            return ranked[0]

        cooling = [k for k in self.keys if k.key_status == "cooling"]
        if cooling:
            earliest = min(k.cooldown_until for k in cooling)
            raise CoolingError(pool_ready_at=earliest, provider=self.provider)

        raise RuntimeError(
            f"All API keys for provider='{self.provider}' are quota-exhausted, invalid, or unconfigured."
        )


class KeyManager:
    """
    Async-safe API key pool manager with weighted priority rotation, cooldown backoff,
    concurrency leases, live header rate-limit tracking, and MongoDB persistence.
    """

    def __init__(self, scope: str = "server") -> None:
        self.scope = scope
        self._pools: dict[str, _ProviderPool] = {}
        self._call_history: list[dict[str, Any]] = []
        self._max_history: int = 200
        self._db: Any = None
        self._encryption_secret: str = ""
        self._settings: Any = None

    def configure_persistence(self, db: Any = None, encryption_secret: str = "", settings: Any = None) -> None:
        self._db = db
        if encryption_secret:
            self._encryption_secret = encryption_secret
        if settings is not None:
            self._settings = settings

    def record_api_event(
        self,
        provider: str,
        key: str,
        event_type: str,
        status_code: int = 200,
        latency_ms: int = 0,
        tokens_used: int = 0,
        details: str = "",
    ) -> None:
        raw = key.split(":", 1)[1] if (provider == "cloudflare" and ":" in key) else key
        key_suffix = f"...{raw[-4:]}" if len(raw) >= 4 else "****"
        event = {
            "id": f"evt-{int(time.time() * 1000)}-{random.randint(1000, 9999)}",
            "timestamp": datetime.now(timezone.utc).isoformat().replace("+00:00", "Z"),
            "scope": self.scope,
            "provider": provider,
            "key_suffix": key_suffix,
            "event_type": event_type,
            "status_code": status_code,
            "latency_ms": latency_ms,
            "tokens_used": tokens_used,
            "details": details,
        }
        self._call_history.insert(0, event)
        if len(self._call_history) > self._max_history:
            self._call_history.pop()

    def get_api_history(self, limit: int = 50) -> list[dict[str, Any]]:
        return self._call_history[:limit]

    # ── Startup / Dynamic Pool Loading ────────────────────────────────────────

    async def load_from_db(self, db: Any = None, encryption_secret: str = "") -> int:
        """Load active encrypted keys from MongoDB `api_key_pool`. DB keys take precedence."""
        target_db = db if db is not None else self._db
        secret = encryption_secret or self._encryption_secret
        if target_db is None or not secret:
            return 0
        self._db = target_db
        self._encryption_secret = secret

        cursor = target_db["api_key_pool"].find({"status": "active"})
        loaded: dict[str, int] = {}
        total = 0

        async for doc in cursor:
            provider = normalize_provider(doc.get("provider", ""))
            encrypted_key = doc.get("encryptedKey", "")
            if provider not in SUPPORTED_PROVIDERS or not encrypted_key:
                continue
            try:
                plain_key = decrypt_pool_key(encrypted_key, secret)
            except Exception as exc:
                logger.error("KeyManager(%s): decrypt failed provider=%s: %s", self.scope, provider, exc)
                continue

            if not plain_key or is_placeholder_secret(plain_key):
                continue
            pool = self._pools.setdefault(provider, _ProviderPool(provider=provider, keys=[]))
            existing = {k.key for k in pool.keys}
            if plain_key not in existing:
                pool.keys.append(_KeyState(key=plain_key, provider=provider, source="db"))
                loaded[provider] = loaded.get(provider, 0) + 1
                total += 1

        for p, n in loaded.items():
            logger.info("KeyManager(%s): loaded %d db key(s) for provider=%s", self.scope, n, p)
        return total

    def load_from_settings(self, settings: Any = None) -> None:
        """Load env-var key pools from Lumia `Settings`. Safe to call repeatedly — deduplicates."""
        s = settings or self._settings
        if s is None:
            from config import get_settings
            s = get_settings()
        self._settings = s

        cf_acct_primary = (getattr(s, "cf_account_id", "") or "").strip()
        cf_acct_alt = (getattr(s, "cloudfare_account_id", "") or "").strip()
        if is_placeholder_secret(cf_acct_primary):
            cf_acct_primary = ""
        if is_placeholder_secret(cf_acct_alt):
            cf_acct_alt = ""

        cf_keys_raw: list[str] = []
        # Pair CLOUDFARE_API_KEY with CLOUDFARE_ACCOUNT_ID first when present
        alt_toks = split_key_pool(getattr(s, "cloudfare_api_key", ""))
        alt_acct = cf_acct_alt or cf_acct_primary
        for tok in alt_toks:
            cf_keys_raw.append(format_cloudflare_key(alt_acct, tok))

        # Pair explicit pools (entries may already be "account_id:token" or raw tokens)
        default_cf_acct = cf_acct_alt or cf_acct_primary
        for tok in split_key_pool([getattr(s, "cf_key_pool", ""), getattr(s, "cf_key_pool_alt", "")]):
            cf_keys_raw.append(format_cloudflare_key(default_cf_acct, tok))

        # Pair CF_API_TOKEN with CF_ACCOUNT_ID (falling back to CLOUDFARE_ACCOUNT_ID)
        prim_acct = cf_acct_primary or cf_acct_alt
        for tok in split_key_pool(getattr(s, "cf_api_token", "")):
            cf_keys_raw.append(format_cloudflare_key(prim_acct, tok))

        cf_keys = [k for k in split_key_pool(cf_keys_raw) if ":" in k and k.split(":", 1)[0] and k.split(":", 1)[1]]

        provider_keys: dict[str, list[str]] = {
            "groq": split_key_pool([getattr(s, "groq_key_pool", ""), getattr(s, "groq_api_key", "")]),
            "google": split_key_pool([getattr(s, "google_key_pool", ""), getattr(s, "google_api_key", "")]),
            "cloudflare": cf_keys,
            "nvidia": split_key_pool([getattr(s, "nvidia_key_pool", ""), getattr(s, "nvidia_api_key", "")]),
        }

        for provider, keys in provider_keys.items():
            pool = self._pools.setdefault(provider, _ProviderPool(provider=provider, keys=[]))
            existing = {k.key for k in pool.keys}
            new_states = [_KeyState(key=k, provider=provider, source="env") for k in keys if k not in existing]
            pool.keys.extend(new_states)
            if new_states:
                logger.info("KeyManager(%s): loaded %d env key(s) for provider=%s", self.scope, len(new_states), provider)

    def reload_env_provider(self, provider: str, keys: list[str]) -> None:
        """Replace env-sourced keys for a provider (after admin /api/settings update) while keeping DB keys."""
        prov = normalize_provider(provider)
        if prov not in SUPPORTED_PROVIDERS:
            return
        pool = self._pools.setdefault(prov, _ProviderPool(provider=prov, keys=[]))
        db_keys = [k for k in pool.keys if k.source == "db"]
        existing_db = {k.key for k in db_keys}
        clean_env = [
            _KeyState(key=k, provider=prov, source="env")
            for k in split_key_pool(keys)
            if k not in existing_db
        ]
        pool.keys = db_keys + clean_env
        pool.consecutive_provider_errors = 0
        pool.circuit_breaker_until = 0.0

    def register_key(self, provider: str, key: str, source: str = "env") -> None:
        prov = normalize_provider(provider)
        if prov not in SUPPORTED_PROVIDERS or not key or is_placeholder_secret(key):
            return
        pool = self._pools.setdefault(prov, _ProviderPool(provider=prov, keys=[]))
        if key not in {k.key for k in pool.keys}:
            pool.keys.append(_KeyState(key=key.strip(), provider=prov, source=source))

    def replace_pool(self, provider: str, keys: Iterable[str], source: str = "user") -> None:
        prov = normalize_provider(provider)
        if prov not in SUPPORTED_PROVIDERS:
            return
        clean = split_key_pool(keys)
        pool = self._pools.setdefault(prov, _ProviderPool(provider=prov, keys=[]))
        old_by_key = {k.key: k for k in pool.keys}
        new_states: list[_KeyState] = []
        for k in clean:
            if k in old_by_key:
                new_states.append(old_by_key[k])
            else:
                new_states.append(_KeyState(key=k, provider=prov, source=source))
        pool.keys = new_states

    def has_keys(self, provider: str) -> bool:
        prov = normalize_provider(provider)
        pool = self._pools.get(prov)
        return bool(pool and pool.keys)

    def has_hot_keys(self, provider: str) -> bool:
        prov = normalize_provider(provider)
        pool = self._pools.get(prov)
        if not pool or not pool.keys:
            return False
        if time.monotonic() < pool.circuit_breaker_until:
            return False
        return any(k.key_status == "hot" for k in pool.keys)

    def peek_keys(self, provider: str) -> list[str]:
        """Return configured keys ordered with hot keys first (does not allocate a lease)."""
        prov = normalize_provider(provider)
        pool = self._pools.get(prov)
        if not pool or not pool.keys:
            return []
        hot = [k.key for k in pool.keys if k.key_status == "hot"]
        cooling = [k.key for k in pool.keys if k.key_status == "cooling"]
        return hot + cooling

    async def add_pool_key_to_db(self, provider: str, raw_key: str, label: str = "") -> dict[str, Any]:
        prov = normalize_provider(provider)
        if prov not in SUPPORTED_PROVIDERS:
            raise ValueError(f"Unsupported provider '{provider}'")
        clean = raw_key.strip()
        if not clean or is_placeholder_secret(clean):
            raise ValueError("Invalid API key")
        self.register_key(prov, clean, source="db")
        raw_secret = clean.split(":", 1)[1] if (prov == "cloudflare" and ":" in clean) else clean
        suffix = raw_secret[-6:] if len(raw_secret) >= 6 else raw_secret
        key_hash = hashlib.sha256(clean.encode("utf-8")).hexdigest()[:16]
        if self._db is not None and self._encryption_secret:
            enc = encrypt_pool_key(clean, self._encryption_secret)
            await self._db["api_key_pool"].update_one(
                {"provider": prov, "keyHash": key_hash},
                {
                    "$set": {
                        "provider": prov,
                        "keyHash": key_hash,
                        "keySuffix": suffix,
                        "label": label.strip(),
                        "encryptedKey": enc,
                        "status": "active",
                        "updatedAt": datetime.now(timezone.utc),
                    },
                    "$setOnInsert": {"createdAt": datetime.now(timezone.utc)},
                },
                upsert=True,
            )
        return {"provider": prov, "key_suffix": suffix, "key_hash": key_hash, "label": label.strip()}

    async def remove_pool_key_from_db(self, provider: str, key_suffix_or_hash: str) -> bool:
        prov = normalize_provider(provider)
        pool = self._pools.get(prov)
        removed = False
        if pool:
            before = len(pool.keys)
            pool.keys = [
                k for k in pool.keys
                if not (
                    k.source == "db"
                    and (k.key_suffix == key_suffix_or_hash or hashlib.sha256(k.key.encode()).hexdigest()[:16] == key_suffix_or_hash)
                )
            ]
            removed = len(pool.keys) < before
        if self._db is not None:
            res = await self._db["api_key_pool"].delete_many(
                {
                    "provider": prov,
                    "$or": [{"keyHash": key_suffix_or_hash}, {"keySuffix": key_suffix_or_hash}],
                }
            )
            removed = removed or res.deleted_count > 0
        return removed

    # ── Key Retrieval & Concurrency Leases ────────────────────────────────────

    async def get_key(self, provider: str, estimated_tokens: int = 1000) -> str:
        key, _ = await self.acquire_key_with_lease(provider, estimated_tokens=estimated_tokens)
        return key

    async def acquire_key_with_lease(self, provider: str, estimated_tokens: int = 1000) -> tuple[str, str]:
        prov = normalize_provider(provider)
        if prov not in SUPPORTED_PROVIDERS:
            raise ValueError(f"Unsupported provider: '{provider}'")

        pool = self._pools.get(prov)
        if (pool is None or not pool.keys) and self._settings is not None:
            self.load_from_settings(self._settings)
            pool = self._pools.get(prov)

        if pool is None or not pool.keys:
            raise RuntimeError(f"No API keys configured for provider='{prov}'.")

        async with pool.lock:
            ks = pool.next_available(estimated_tokens=estimated_tokens)
            lease_id = f"lease-{int(time.time() * 1000)}-{random.randint(1000, 9999)}"
            lease = KeyLease(
                lease_id=lease_id,
                key=ks.key,
                provider=prov,
                provisional_tokens=estimated_tokens,
                created_at=time.monotonic(),
            )
            ks.active_leases[lease_id] = lease
            ks.requests_this_minute += 1
            ks.requests_today += 1
            ks.total_requests += 1
            ks.in_flight_count += 1
            ks.provisional_tokens += estimated_tokens
            self.record_api_event(prov, ks.key, "request", status_code=100, details=f"Lease {lease_id} acquired")
            return ks.key, lease_id

    async def release_lease(self, provider: str, key: str, lease_id: str) -> None:
        """Idempotently release an active concurrency lease and clean up provisional tokens."""
        prov = normalize_provider(provider)
        pool = self._pools.get(prov)
        if pool is None or not lease_id:
            return
        async with pool.lock:
            for ks in pool.keys:
                if ks.key == key:
                    lease = ks.active_leases.pop(lease_id, None)
                    if lease is not None:
                        ks.in_flight_count = max(0, ks.in_flight_count - 1)
                        ks.provisional_tokens = max(0, ks.provisional_tokens - lease.provisional_tokens)
                    break

    async def release_key(self, provider: str, key: str, estimated_tokens: int = 1000) -> None:
        prov = normalize_provider(provider)
        pool = self._pools.get(prov)
        if pool is None:
            return
        async with pool.lock:
            for ks in pool.keys:
                if ks.key == key:
                    if ks.active_leases:
                        first_id = next(iter(ks.active_leases))
                        lease = ks.active_leases.pop(first_id)
                        ks.in_flight_count = max(0, ks.in_flight_count - 1)
                        ks.provisional_tokens = max(0, ks.provisional_tokens - lease.provisional_tokens)
                    else:
                        ks.in_flight_count = max(0, ks.in_flight_count - 1)
                        ks.provisional_tokens = max(0, ks.provisional_tokens - estimated_tokens)
                    break

    # ── Outcomes & Rate-Limit Header Reporting ────────────────────────────────

    async def report_rate_limit(
        self,
        provider: str,
        key: str,
        cooldown_seconds: float | None = None,
        lease_id: str | None = None,
    ) -> None:
        prov = normalize_provider(provider)
        pool = self._pools.get(prov)
        if pool is None:
            return

        effective_cooldown = cooldown_seconds
        async with pool.lock:
            pool.consecutive_provider_errors += 1
            if pool.consecutive_provider_errors >= 5:
                pool.circuit_breaker_until = time.monotonic() + 300.0
                logger.warning("KeyManager(%s): provider '%s' triggered 300s circuit breaker", self.scope, prov)

            for ks in pool.keys:
                if ks.key == key:
                    if lease_id:
                        lease = ks.active_leases.pop(lease_id, None)
                        if lease is not None:
                            ks.in_flight_count = max(0, ks.in_flight_count - 1)
                            ks.provisional_tokens = max(0, ks.provisional_tokens - lease.provisional_tokens)
                    ks.consecutive_errors += 1
                    ks.total_errors += 1

                    if effective_cooldown is None:
                        base = PROVIDER_COOLDOWN_SECONDS.get(prov, DEFAULT_COOLDOWN_SECONDS)
                        backoff = min(300.0, base * (2.0 ** (ks.consecutive_errors - 1)))
                        effective_cooldown = backoff + random.uniform(0.0, 2.0)

                    ks.cooldown_until = time.monotonic() + effective_cooldown
                    logger.warning(
                        "KeyManager(%s): %s cooling for %.1fs (errors=%d)",
                        self.scope, ks.masked_key, effective_cooldown, ks.consecutive_errors,
                    )
                    break

        cd = effective_cooldown or DEFAULT_COOLDOWN_SECONDS
        self.record_api_event(prov, key, "rate_limit", status_code=429, details=f"Rate limit (cooling {cd:.0f}s)")
        if self._db is not None and self.scope == "server":
            self._schedule_persist(self._persist_cooldown(prov, key, cd))

    async def report_quota_exhausted(
        self,
        provider: str,
        key: str,
        *,
        auth_failed: bool = False,
        lease_id: str | None = None,
    ) -> None:
        prov = normalize_provider(provider)
        pool = self._pools.get(prov)
        if pool is None:
            return

        async with pool.lock:
            pool.consecutive_provider_errors += 1
            if pool.consecutive_provider_errors >= 5:
                pool.circuit_breaker_until = time.monotonic() + 300.0
                logger.warning("KeyManager(%s): provider '%s' triggered 300s circuit breaker", self.scope, prov)

            for ks in pool.keys:
                if ks.key == key:
                    if lease_id:
                        lease = ks.active_leases.pop(lease_id, None)
                        if lease is not None:
                            ks.in_flight_count = max(0, ks.in_flight_count - 1)
                            ks.provisional_tokens = max(0, ks.provisional_tokens - lease.provisional_tokens)
                    if auth_failed:
                        ks.is_auth_failed = True
                    else:
                        ks.is_quota_exhausted = True
                    ks.quota_exhausted_at = time.monotonic()
                    ks.total_errors += 1
                    logger.warning(
                        "KeyManager(%s): %s marked dead (auth_failed=%s)",
                        self.scope, ks.masked_key, auth_failed,
                    )
                    break

        self.record_api_event(
            prov,
            key,
            "auth_error" if auth_failed else "quota_exhausted",
            status_code=401 if auth_failed else 402,
            details="Invalid credentials" if auth_failed else "Quota exhausted",
        )
        if self._db is not None and self.scope == "server":
            self._schedule_persist(self._persist_quota_exhausted(prov, key, auth_failed=auth_failed))

    async def report_success(
        self,
        provider: str,
        key: str,
        tokens_used: int = 0,
        latency_ms: int = 0,
        lease_id: str | None = None,
    ) -> None:
        prov = normalize_provider(provider)
        pool = self._pools.get(prov)
        if pool is None:
            return

        async with pool.lock:
            pool.consecutive_provider_errors = 0
            pool.circuit_breaker_until = 0.0
            for ks in pool.keys:
                if ks.key == key:
                    ks.consecutive_errors = 0
                    if lease_id:
                        lease = ks.active_leases.pop(lease_id, None)
                        if lease is not None:
                            ks.in_flight_count = max(0, ks.in_flight_count - 1)
                            ks.provisional_tokens = max(0, ks.provisional_tokens - lease.provisional_tokens)
                    ks.total_tokens_used += max(0, int(tokens_used))
                    ks.tokens_this_minute += max(0, int(tokens_used))
                    ks.tokens_today += max(0, int(tokens_used))
                    break

        self.record_api_event(
            prov, key, "success", status_code=200, latency_ms=latency_ms, tokens_used=tokens_used, details="Success"
        )

    async def report_headers(self, provider: str, key: str, headers: dict[str, Any] | Any) -> None:
        if not headers:
            return
        prov = normalize_provider(provider)
        pool = self._pools.get(prov)
        if pool is None:
            return
        try:
            norm_headers = {str(k).lower(): str(v) for k, v in headers.items()} if hasattr(headers, "items") else {}
        except Exception:
            return
        if not norm_headers:
            return

        async with pool.lock:
            for ks in pool.keys:
                if ks.key == key:
                    ks.rate_limit_headers = norm_headers

                    for r_key in ("x-ratelimit-remaining-requests", "ratelimit-remaining-requests", "x-ratelimit-remaining"):
                        if r_key in norm_headers:
                            try:
                                ks.remaining_requests = int(float(norm_headers[r_key]))
                                break
                            except (ValueError, TypeError):
                                pass

                    for lim_r in ("x-ratelimit-limit-requests", "ratelimit-limit-requests", "x-ratelimit-limit"):
                        if lim_r in norm_headers:
                            try:
                                ks.dynamic_rpm_limit = int(float(norm_headers[lim_r]))
                                pool.dynamic_rpm_limit = ks.dynamic_rpm_limit
                                break
                            except (ValueError, TypeError):
                                pass

                    for t_key in ("x-ratelimit-remaining-tokens", "ratelimit-remaining-tokens"):
                        if t_key in norm_headers:
                            try:
                                ks.remaining_tokens = int(float(norm_headers[t_key]))
                                break
                            except (ValueError, TypeError):
                                pass

                    for lim_t in ("x-ratelimit-limit-tokens", "ratelimit-limit-tokens"):
                        if lim_t in norm_headers:
                            try:
                                ks.dynamic_tpm_limit = int(float(norm_headers[lim_t]))
                                pool.dynamic_tpm_limit = ks.dynamic_tpm_limit
                                break
                            except (ValueError, TypeError):
                                pass

                    for reset_key in ("retry-after", "x-ratelimit-reset-requests", "ratelimit-reset"):
                        if reset_key in norm_headers:
                            secs = parse_duration_seconds(norm_headers[reset_key])
                            if secs is not None:
                                ks.reset_at = time.monotonic() + secs
                                break
                    break

    # ── Status & Metrics ──────────────────────────────────────────────────────

    def get_dynamic_provider_metrics(self, provider: str) -> dict[str, Any]:
        prov = normalize_provider(provider)
        pool = self._pools.get(prov)
        if not pool:
            return {
                "provider": prov,
                "total_keys": 0,
                "hot_keys": 0,
                "cooling_keys": 0,
                "dead_keys": 0,
                "dynamic_rpm_limit": PROVIDER_RPM_SOFT_LIMITS.get(prov, 30),
                "dynamic_tpm_limit": PROVIDER_TPM_LIMITS.get(prov, 10000),
                "requests_today": 0,
                "tokens_today": 0,
                "total_tokens_used": 0,
                "in_flight_count": 0,
                "remaining_requests": None,
                "remaining_tokens": None,
                "keys_detail": [],
            }

        total_keys = len(pool.keys)
        hot_keys = sum(1 for k in pool.keys if k.key_status == "hot")
        cooling_keys = sum(1 for k in pool.keys if k.key_status == "cooling")
        dead_keys = sum(1 for k in pool.keys if k.key_status == "dead")
        effective_rpm = pool.dynamic_rpm_limit or PROVIDER_RPM_SOFT_LIMITS.get(prov, 30)
        effective_tpm = pool.dynamic_tpm_limit or PROVIDER_TPM_LIMITS.get(prov, 10000)

        remaining_reqs = [k.remaining_requests for k in pool.keys if k.remaining_requests is not None]
        remaining_toks = [k.remaining_tokens for k in pool.keys if k.remaining_tokens is not None]

        now = time.monotonic()
        keys_detail = []
        for k in pool.keys:
            cooldown_left = max(0.0, k.cooldown_until - now) if k.cooldown_until > now else 0.0
            keys_detail.append(
                {
                    "masked_key": k.masked_key,
                    "source": k.source,
                    "status": k.key_status,
                    "requests_today": k.requests_today,
                    "tokens_today": k.tokens_today,
                    "total_tokens_used": k.total_tokens_used,
                    "in_flight_count": k.in_flight_count,
                    "consecutive_errors": k.consecutive_errors,
                    "cooldown_remaining_seconds": round(cooldown_left, 1),
                    "remaining_requests": k.remaining_requests,
                    "remaining_tokens": k.remaining_tokens,
                    "dynamic_rpm_limit": k.dynamic_rpm_limit,
                    "dynamic_tpm_limit": k.dynamic_tpm_limit,
                }
            )

        return {
            "provider": prov,
            "total_keys": total_keys,
            "hot_keys": hot_keys,
            "cooling_keys": cooling_keys,
            "dead_keys": dead_keys,
            "dynamic_rpm_limit": effective_rpm * max(1, hot_keys),
            "dynamic_tpm_limit": effective_tpm * max(1, hot_keys),
            "requests_today": sum(k.requests_today for k in pool.keys),
            "tokens_today": sum(k.tokens_today for k in pool.keys),
            "total_tokens_used": sum(k.total_tokens_used for k in pool.keys),
            "in_flight_count": sum(k.in_flight_count for k in pool.keys),
            "remaining_requests": sum(remaining_reqs) if remaining_reqs else None,
            "remaining_tokens": sum(remaining_toks) if remaining_toks else None,
            "keys_detail": keys_detail,
        }

    def provider_stats(self) -> dict[str, dict[str, Any]]:
        stats: dict[str, dict[str, Any]] = {}
        for provider in SUPPORTED_PROVIDERS:
            pool = self._pools.get(provider)
            if not pool:
                stats[provider] = {
                    "total_keys": 0,
                    "hot_keys": 0,
                    "cooling_keys": 0,
                    "dead_keys": 0,
                    "total_requests": 0,
                    "total_errors": 0,
                    "total_tokens": 0,
                }
                continue
            categorized = {"hot": 0, "cooling": 0, "dead": 0}
            for k in pool.keys:
                categorized[k.key_status] += 1
            stats[provider] = {
                "total_keys": len(pool.keys),
                "hot_keys": categorized["hot"],
                "cooling_keys": categorized["cooling"],
                "dead_keys": categorized["dead"],
                "total_requests": sum(k.total_requests for k in pool.keys),
                "total_errors": sum(k.total_errors for k in pool.keys),
                "total_tokens": sum(k.total_tokens_used for k in pool.keys),
            }
        return stats

    # ── Zero-Hardcoded Health Probing & DB Background Sync ────────────────────

    async def run_health_prober(self, interval_seconds: float = 3600.0) -> None:
        while True:
            await asyncio.sleep(interval_seconds)
            try:
                await self._probe_dead_keys()
            except asyncio.CancelledError:
                raise
            except Exception as exc:
                logger.debug("KeyManager health prober error: %s", exc)

    async def _probe_dead_keys(self, min_dead_seconds: float = 3600.0) -> None:
        now = time.monotonic()
        for provider, pool in list(self._pools.items()):
            dead_candidates = [
                ks for ks in pool.keys
                if ks.is_quota_exhausted
                and not ks.is_auth_failed
                and ks.quota_exhausted_at > 0
                and (now - ks.quota_exhausted_at) >= min_dead_seconds
            ]
            for ks in dead_candidates:
                try:
                    await self._probe_key(provider, ks)
                except Exception as exc:
                    logger.debug("KeyManager probe error provider=%s key=%s: %s", provider, ks.masked_key, exc)

    async def _probe_key(self, provider: str, ks: _KeyState) -> None:
        """
        Validate a previously quota-dead key using a zero-token models/auth check
        (no hardcoded probe model strings).
        """
        prov = normalize_provider(provider)
        status_code = 0
        async with httpx.AsyncClient(timeout=15.0) as client:
            if prov == "groq":
                resp = await client.get(
                    "https://api.groq.com/openai/v1/models",
                    headers={"Authorization": f"Bearer {ks.key}"},
                )
                status_code = resp.status_code
            elif prov == "google":
                resp = await client.get(
                    f"https://generativelanguage.googleapis.com/v1beta/models?pageSize=1&key={ks.key}",
                )
                status_code = resp.status_code
            elif prov == "cloudflare":
                acct_id, token = parse_cloudflare_key(ks.key)
                if not acct_id or not token:
                    return
                resp = await client.get(
                    f"https://api.cloudflare.com/client/v4/accounts/{acct_id}/ai/models/search?per_page=1",
                    headers={"Authorization": f"Bearer {token}"},
                )
                status_code = resp.status_code
            elif prov == "nvidia":
                resp = await client.get(
                    "https://integrate.api.nvidia.com/v1/models",
                    headers={"Authorization": f"Bearer {ks.key}"},
                )
                status_code = resp.status_code

        pool = self._pools.get(prov)
        if pool is None:
            return
        if 200 <= status_code < 300:
            async with pool.lock:
                ks.is_quota_exhausted = False
                ks.quota_exhausted_at = 0.0
                ks.consecutive_errors = 0
            logger.info("KeyManager: revived %s provider=%s", ks.masked_key, prov)
        elif status_code in (401, 403):
            async with pool.lock:
                ks.is_auth_failed = True
        elif status_code == 429:
            async with pool.lock:
                ks.quota_exhausted_at = time.monotonic()

    async def sync_stats_to_db(self, interval_seconds: float = 300.0) -> None:
        while True:
            await asyncio.sleep(interval_seconds)
            if self._db is None or self.scope != "server":
                continue
            try:
                for provider, pool in list(self._pools.items()):
                    for ks in list(pool.keys):
                        await self._db["api_key_pool"].update_one(
                            {"provider": provider, "keySuffix": ks.key_suffix},
                            {
                                "$set": {
                                    "totalRequests": ks.total_requests,
                                    "totalTokensUsed": ks.total_tokens_used,
                                    "consecutiveErrors": ks.consecutive_errors,
                                    "lastSyncAt": datetime.now(timezone.utc),
                                }
                            },
                        )
            except asyncio.CancelledError:
                raise
            except Exception as exc:
                logger.debug("KeyManager stats sync error: %s", exc)

    def _schedule_persist(self, coro: Any) -> None:
        try:
            loop = asyncio.get_running_loop()
            loop.create_task(coro)
        except RuntimeError:
            if asyncio.iscoroutine(coro):
                coro.close()

    async def _persist_cooldown(self, provider: str, key: str, cooldown_seconds: float) -> None:
        if self._db is None:
            return
        try:
            raw = key.split(":", 1)[1] if (provider == "cloudflare" and ":" in key) else key
            suffix = raw[-6:] if len(raw) >= 6 else raw
            await self._db["api_key_pool"].update_one(
                {"provider": provider, "keySuffix": suffix},
                {
                    "$set": {
                        "cooldownUntil": datetime.now(timezone.utc) + timedelta(seconds=cooldown_seconds),
                        "lastErrorAt": datetime.now(timezone.utc),
                    }
                },
            )
        except Exception as exc:
            logger.debug("KeyManager: cooldown persist failed: %s", exc)

    async def _persist_quota_exhausted(self, provider: str, key: str, auth_failed: bool = False) -> None:
        if self._db is None:
            return
        try:
            raw = key.split(":", 1)[1] if (provider == "cloudflare" and ":" in key) else key
            suffix = raw[-6:] if len(raw) >= 6 else raw
            await self._db["api_key_pool"].update_one(
                {"provider": provider, "keySuffix": suffix},
                {
                    "$set": {
                        "status": "auth_failed" if auth_failed else "quota_exhausted",
                        "lastErrorAt": datetime.now(timezone.utc),
                    }
                },
            )
        except Exception as exc:
            logger.debug("KeyManager: quota persist failed: %s", exc)


class UserPoolRegistry:
    """Maintains isolated per-user `KeyManager` instances keyed by `(user_id, key_fingerprint)`."""

    MAX_POOLS = 512

    def __init__(self) -> None:
        self._managers: dict[str, tuple[str, KeyManager]] = {}

    def get_manager(self, user_id: str, provider: str, keys: Iterable[str]) -> KeyManager:
        prov = normalize_provider(provider)
        return self.get_user_manager(user_id, {prov: list(keys)})

    def get_user_manager(self, user_id: str, provider_keys: dict[str, Iterable[str]]) -> KeyManager:
        normalized: dict[str, list[str]] = {}
        fp_parts: list[str] = []
        for raw_p, keys in sorted(provider_keys.items()):
            p = normalize_provider(raw_p)
            if p not in SUPPORTED_PROVIDERS:
                continue
            clean = split_key_pool(keys)
            if clean:
                normalized[p] = clean
                fp_parts.append(f"{p}:" + "|".join(clean))

        fp = hashlib.sha256(";".join(fp_parts).encode("utf-8")).hexdigest()[:20]
        hit = self._managers.get(user_id)
        if hit is not None and hit[0] == fp:
            return hit[1]
        while len(self._managers) >= self.MAX_POOLS:
            self._managers.pop(next(iter(self._managers)))
        km = KeyManager(scope=f"user:{user_id}")
        for p, clean in normalized.items():
            km.replace_pool(p, clean, source="user")
        self._managers[user_id] = (fp, km)
        return km

    def invalidate_user(self, user_id: str) -> None:
        self._managers.pop(user_id, None)


# Module-level singletons
key_manager = KeyManager(scope="server")
user_pools = UserPoolRegistry()
