"""Per-user provider credentials: Fernet-encrypted at rest (key derived from JWT_SECRET via HKDF)."""
from __future__ import annotations

import base64
import hashlib
import logging
import time
from typing import Any, Dict, Optional

from cryptography.fernet import Fernet, InvalidToken
from cryptography.hazmat.primitives import hashes
from cryptography.hazmat.primitives.kdf.hkdf import HKDF

logger = logging.getLogger(__name__)

PROVIDERS = ("cloudflare", "groq", "openai")
# Non-secret fields stored in clear, per provider.
PLAIN_FIELDS = {
    "cloudflare": ("account_id", "model"),
    "groq": ("chat_model", "whisper_model"),
    "openai": ("base_url", "model"),
}


def derive_fernet(jwt_secret: str) -> Fernet:
    key = HKDF(algorithm=hashes.SHA256(), length=32, salt=None, info=b"lumia-user-keys-v1").derive(
        jwt_secret.encode("utf-8"))
    return Fernet(base64.urlsafe_b64encode(key))


def mask(secret: str) -> str:
    if not secret:
        return ""
    if len(secret) <= 8:
        return "****"
    return secret[:4] + "..." + secret[-4:]


class UserKeyStore:
    """One document per user in ``user_keys``: ``{_id: user_id, active_provider, providers: {...}}``."""

    def __init__(self, db: Any, settings: Any) -> None:
        self.db = db
        self.settings = settings
        self._fernet: Optional[Fernet] = None
        self._fernet_secret = ""

    @property
    def fernet(self) -> Fernet:
        # Derived lazily so a late-generated ephemeral JWT secret is picked up.
        if self._fernet is None or self._fernet_secret != self.settings.jwt_secret:
            self._fernet_secret = self.settings.jwt_secret
            self._fernet = derive_fernet(self._fernet_secret)
        return self._fernet

    def encrypt(self, value: str) -> str:
        return self.fernet.encrypt(value.encode("utf-8")).decode("ascii")

    def decrypt(self, token: str) -> str:
        try:
            return self.fernet.decrypt(token.encode("ascii")).decode("utf-8")
        except InvalidToken:
            logger.warning("a stored user key could not be decrypted (JWT_SECRET changed?)")
            return ""

    async def _doc(self, user_id: str) -> dict:
        return await self.db.user_keys.find_one({"_id": user_id}) or {"_id": user_id, "providers": {}}

    async def get(self, user_id: str) -> dict:
        """Decrypted view: ``{"active_provider": str|None, "providers": {name: {api_key, ...plain fields}}}``."""
        doc = await self._doc(user_id)
        providers: Dict[str, dict] = {}
        for name, entry in (doc.get("providers") or {}).items():
            if name not in PROVIDERS:
                continue
            item = {f: entry.get(f, "") for f in PLAIN_FIELDS[name]}
            item["api_key"] = self.decrypt(entry["api_key_enc"]) if entry.get("api_key_enc") else ""
            providers[name] = item
        return {"active_provider": doc.get("active_provider"), "providers": providers}

    async def save(self, user_id: str, provider: str, values: dict, make_active: bool = False) -> None:
        """Merge ``values`` into the provider entry. Empty/absent ``api_key`` keeps the stored one."""
        doc = await self._doc(user_id)
        entry = dict((doc.get("providers") or {}).get(provider, {}))
        api_key = (values.get("api_key") or "").strip()
        if api_key:
            entry["api_key_enc"] = self.encrypt(api_key)
        for f in PLAIN_FIELDS[provider]:
            v = values.get(f)
            if v is not None and (v.strip() or f == "account_id"):
                entry[f] = v.strip()
        update: dict = {f"providers.{provider}": entry, "updated_at": time.time()}
        if make_active:
            update["active_provider"] = provider
        await self.db.user_keys.update_one({"_id": user_id}, {"$set": update}, upsert=True)

    async def delete(self, user_id: str, provider: str) -> None:
        doc = await self._doc(user_id)
        update: dict = {"updated_at": time.time()}
        if doc.get("active_provider") == provider:
            update["active_provider"] = None
        await self.db.user_keys.update_one(
            {"_id": user_id}, {"$set": update, "$unset": {f"providers.{provider}": ""}}, upsert=True)


def is_configured(provider: str, entry: Optional[dict]) -> bool:
    if not entry or not entry.get("api_key"):
        return False
    if provider == "cloudflare":
        return bool(entry.get("account_id"))
    return True


def fingerprint(provider: str, entry: dict) -> str:
    """Stable cache key that changes whenever any credential or model changes (never logged)."""
    raw = "|".join([provider] + [f"{k}={entry.get(k, '')}" for k in sorted(entry)])
    return hashlib.sha256(raw.encode("utf-8")).hexdigest()
