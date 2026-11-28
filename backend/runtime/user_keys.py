"""Per-user provider credentials and Lumia model selection: Fernet-encrypted at rest."""
from __future__ import annotations

import base64
import hashlib
import json
import logging
import time
from typing import Any, Dict, List, Optional

from cryptography.fernet import Fernet, InvalidToken
from cryptography.hazmat.primitives import hashes
from cryptography.hazmat.primitives.kdf.hkdf import HKDF

from llm.rotation import SUPPORTED_PROVIDERS, format_cloudflare_key, normalize_provider, split_key_pool

logger = logging.getLogger(__name__)

PROVIDERS = SUPPORTED_PROVIDERS  # ("groq", "google", "cloudflare", "nvidia")
PLAIN_FIELDS = {
    "cloudflare": ("account_id", "model"),
    "groq": ("chat_model", "whisper_model"),
    "google": ("model",),
    "nvidia": ("model",),
}
CREDENTIAL_SOURCES = ("auto", "user", "lumia")


def derive_fernet(jwt_secret: str) -> Fernet:
    key = HKDF(algorithm=hashes.SHA256(), length=32, salt=None, info=b"lumia-user-keys-v1").derive(
        jwt_secret.encode("utf-8")
    )
    return Fernet(base64.urlsafe_b64encode(key))


def mask(secret: str) -> str:
    if not secret:
        return ""
    if len(secret) <= 8:
        return "****"
    return secret[:4] + "..." + secret[-4:]


class UserKeyStore:
    """One document per user in ``user_keys``: ``{_id: user_id, active_provider, selection, providers: {...}}``."""

    def __init__(self, db: Any, settings: Any) -> None:
        self.db = db
        self.settings = settings
        self._fernet: Optional[Fernet] = None
        self._fernet_secret = ""

    @property
    def fernet(self) -> Fernet:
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

    def _decrypt_keys(self, entry: dict) -> List[str]:
        keys: List[str] = []
        if entry.get("api_keys_enc"):
            raw = self.decrypt(entry["api_keys_enc"])
            if raw:
                try:
                    parsed = json.loads(raw)
                    if isinstance(parsed, list):
                        keys = split_key_pool(parsed)
                except Exception:
                    keys = split_key_pool(raw)
        if not keys and entry.get("api_key_enc"):
            single = self.decrypt(entry["api_key_enc"])
            if single:
                keys = split_key_pool(single)
        return keys

    async def _doc(self, user_id: str) -> dict:
        return await self.db.user_keys.find_one({"_id": user_id}) or {"_id": user_id, "providers": {}}

    async def get(self, user_id: str) -> dict:
        """Decrypted view: ``{"active_provider", "selection", "providers": {name: {api_key, api_keys, ...}}}``."""
        doc = await self._doc(user_id)
        providers: Dict[str, dict] = {}
        for raw_name, entry in (doc.get("providers") or {}).items():
            name = normalize_provider(raw_name)
            if name not in PROVIDERS:
                continue
            item: dict[str, Any] = {f: entry.get(f, "") for f in PLAIN_FIELDS[name]}
            keys = self._decrypt_keys(entry)
            item["api_keys"] = keys
            item["api_key"] = keys[0] if keys else ""
            providers[name] = item

        active = normalize_provider(doc.get("active_provider") or "")
        if active not in PROVIDERS:
            active = None

        raw_sel = doc.get("selection") or {}
        sel_prov = normalize_provider(raw_sel.get("provider") or "")
        if sel_prov not in (*PROVIDERS, "auto"):
            sel_prov = active or "auto"
        sel_model = str(raw_sel.get("model") or "").strip() or "auto"
        cred_src = str(raw_sel.get("credential_source") or "auto").strip().lower()
        if cred_src not in CREDENTIAL_SOURCES:
            cred_src = "auto"

        raw_audio = doc.get("audio_selection") or {}
        groq_w = str((providers.get("groq") or {}).get("whisper_model") or "").strip()
        stt_prov = normalize_provider(raw_audio.get("stt_provider") or "")
        if stt_prov not in (*PROVIDERS, "auto"):
            stt_prov = "auto"
        stt_model = str(raw_audio.get("stt_model") or "").strip() or (groq_w if stt_prov in ("auto", "groq") and groq_w else "auto")
        tts_prov = normalize_provider(raw_audio.get("tts_provider") or "")
        if tts_prov not in (*PROVIDERS, "openai", "auto"):
            tts_prov = "auto"
        tts_model = str(raw_audio.get("tts_model") or "").strip() or "auto"

        return {
            "active_provider": active,
            "has_selection": bool(doc.get("selection")),
            "selection": {
                "provider": sel_prov or "auto",
                "model": sel_model,
                "credential_source": cred_src,
            },
            "audio_selection": {
                "stt_provider": stt_prov,
                "stt_model": stt_model,
                "tts_provider": tts_prov,
                "tts_model": tts_model,
            },
            "providers": providers,
        }

    async def save(
        self,
        user_id: str,
        provider: str,
        values: dict,
        make_active: bool = False,
        append: bool = False,
    ) -> None:
        """Merge ``values`` into the provider entry. Empty/absent keys keep existing stored keys."""
        prov = normalize_provider(provider)
        if prov not in PROVIDERS:
            raise ValueError(f"Unsupported provider '{provider}'")

        doc = await self._doc(user_id)
        entry = dict((doc.get("providers") or {}).get(prov, {}))

        # Support single `api_key` (comma/newline-separated keys) or `api_keys` list, with optional append
        incoming_keys: list[str] = []
        if values.get("api_keys") is not None:
            incoming_keys = split_key_pool(values.get("api_keys"))
        elif values.get("api_key"):
            incoming_keys = split_key_pool(values.get("api_key"))

        if incoming_keys:
            if append:
                existing = self._decrypt_keys(entry)
                incoming_keys = split_key_pool(existing + incoming_keys)
            entry["api_key_enc"] = self.encrypt(incoming_keys[0])
            entry["api_keys_enc"] = self.encrypt(json.dumps(incoming_keys))

        for f in PLAIN_FIELDS[prov]:
            v = values.get(f)
            if v is not None and (str(v).strip() or f in ("account_id", "model", "chat_model")):
                entry[f] = str(v).strip()

        update: dict[str, Any] = {f"providers.{prov}": entry, "updated_at": time.time()}
        if make_active:
            update["active_provider"] = prov
            chosen_model = (
                entry.get("model")
                or entry.get("chat_model")
                or (doc.get("selection") or {}).get("model")
                or "auto"
            )
            update["selection"] = {
                "provider": prov,
                "model": chosen_model if (doc.get("selection") or {}).get("provider") in (None, "", "auto", prov) else chosen_model,
                "credential_source": "user",
            }
        await self.db.user_keys.update_one({"_id": user_id}, {"$set": update}, upsert=True)

    async def set_selection(
        self,
        user_id: str,
        *,
        provider: str = "auto",
        model: str = "auto",
        credential_source: str = "auto",
    ) -> dict[str, str]:
        prov = normalize_provider(provider) if provider else "auto"
        if prov not in (*PROVIDERS, "auto"):
            raise ValueError(f"Unsupported provider '{provider}'")
        cred_src = (credential_source or "auto").strip().lower()
        if cred_src not in CREDENTIAL_SOURCES:
            raise ValueError(f"credential_source must be one of {CREDENTIAL_SOURCES}")
        clean_model = (model or "auto").strip() or "auto"
        selection = {"provider": prov, "model": clean_model, "credential_source": cred_src}
        update: dict[str, Any] = {"selection": selection, "updated_at": time.time()}
        if cred_src == "lumia":
            update["active_provider"] = None
        elif prov in PROVIDERS and cred_src == "user":
            update["active_provider"] = prov
        await self.db.user_keys.update_one({"_id": user_id}, {"$set": update}, upsert=True)
        return selection

    async def set_audio_selection(
        self,
        user_id: str,
        *,
        stt_provider: Optional[str] = None,
        stt_model: Optional[str] = None,
        tts_provider: Optional[str] = None,
        tts_model: Optional[str] = None,
    ) -> dict[str, str]:
        doc = await self._doc(user_id)
        cur = dict(doc.get("audio_selection") or {})
        if stt_provider is not None:
            p = normalize_provider(stt_provider) if stt_provider else "auto"
            if p not in (*PROVIDERS, "auto"):
                raise ValueError(f"Unsupported STT provider '{stt_provider}'")
            cur["stt_provider"] = p
        if stt_model is not None:
            cur["stt_model"] = stt_model.strip() or "auto"
        if tts_provider is not None:
            tp = normalize_provider(tts_provider) if tts_provider else "auto"
            if tp not in (*PROVIDERS, "openai", "auto"):
                raise ValueError(f"Unsupported TTS provider '{tts_provider}'")
            cur["tts_provider"] = tp
        if tts_model is not None:
            cur["tts_model"] = tts_model.strip() or "auto"

        out = {
            "stt_provider": cur.get("stt_provider") or "auto",
            "stt_model": cur.get("stt_model") or "auto",
            "tts_provider": cur.get("tts_provider") or "auto",
            "tts_model": cur.get("tts_model") or "auto",
        }
        await self.db.user_keys.update_one(
            {"_id": user_id},
            {"$set": {"audio_selection": out, "updated_at": time.time()}},
            upsert=True,
        )
        return out

    async def delete(self, user_id: str, provider: str) -> None:
        prov = normalize_provider(provider)
        doc = await self._doc(user_id)
        update: dict[str, Any] = {"updated_at": time.time()}
        if normalize_provider(doc.get("active_provider") or "") == prov:
            update["active_provider"] = None
        sel = doc.get("selection") or {}
        if normalize_provider(sel.get("provider") or "") == prov and sel.get("credential_source") == "user":
            update["selection"] = {"provider": prov, "model": sel.get("model") or "auto", "credential_source": "auto"}
        await self.db.user_keys.update_one(
            {"_id": user_id},
            {"$set": update, "$unset": {f"providers.{prov}": ""}},
            upsert=True,
        )


def is_configured(provider: str, entry: Optional[dict]) -> bool:
    prov = normalize_provider(provider)
    if prov not in PROVIDERS or not entry:
        return False
    has_key = bool(entry.get("api_keys") or entry.get("api_key"))
    if not has_key:
        return False
    if prov == "cloudflare":
        return bool(entry.get("account_id"))
    return True


def pool_keys_for_entry(provider: str, entry: Optional[dict]) -> list[str]:
    """Return normalized key strings ready for `KeyManager` (combining Cloudflare account_id:token)."""
    prov = normalize_provider(provider)
    if not entry:
        return []
    raw_keys = split_key_pool(entry.get("api_keys") or entry.get("api_key"))
    if prov == "cloudflare":
        acct = str(entry.get("account_id") or "").strip()
        return [
            k for k in (format_cloudflare_key(acct, tok) for tok in raw_keys)
            if ":" in k and k.split(":", 1)[0] and k.split(":", 1)[1]
        ]
    return raw_keys


def fingerprint(provider: str, entry: dict) -> str:
    raw = "|".join([normalize_provider(provider)] + [f"{k}={entry.get(k, '')}" for k in sorted(entry)])
    return hashlib.sha256(raw.encode("utf-8")).hexdigest()
