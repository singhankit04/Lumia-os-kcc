from __future__ import annotations

import logging
from dataclasses import dataclass, field
from typing import Any, Callable, Optional

from config import Settings
from llm.client_factory import LLMProvider, LumiaLLMBridge
from llm.rotation import KeyManager, SUPPORTED_PROVIDERS, key_manager, normalize_provider, user_pools

from .agent_runner import AgentRunner
from .approvals import ApprovalBroker, UsageMeter
from .audio import GroqWhisperService
from .data import Data
from .integrations import CodeRunner, MediaGenerator, RenderClient
from .models import parse_spec, spec_for
from .prompt import PromptAssembler
from .registry import AppRegistry
from .sandbox import SandboxManager
from .session import SessionStore
from .user_keys import UserKeyStore, fingerprint, is_configured, pool_keys_for_entry

MAX_USER_ADAPTERS = 256
logger = logging.getLogger(__name__)


@dataclass
class RuntimeContext:
    """Everything the API layer and tools need; built once in main.lifespan."""
    session_store: SessionStore
    prompt_assembler: PromptAssembler
    llm_provider: LLMProvider
    app_registry: AppRegistry
    settings: Settings
    whisper_service: GroqWhisperService
    db: Any = None
    data: Optional[Data] = None
    sandbox: Optional[SandboxManager] = None
    browser: Optional[Any] = None
    media: Optional[MediaGenerator] = None
    speech: Optional[Any] = None
    render: Optional[RenderClient] = None
    code_runner: Optional[CodeRunner] = None
    tasks: set = field(default_factory=set)
    global_tools: Optional[Callable] = None
    user_keys: Optional[UserKeyStore] = None
    memory: Optional[Any] = None
    connectors: Optional[Any] = None  # connector.ConnectorService
    connector_tools: Optional[Callable] = None  # async (tool_ctx, app_def, user_message) -> list[ToolDefinition]
    approvals: Optional[ApprovalBroker] = None
    usage: Optional[UsageMeter] = None
    key_manager: KeyManager = field(default_factory=lambda: key_manager)
    _user_llms: dict = field(default_factory=dict)
    _user_whispers: dict = field(default_factory=dict)
    _routed: dict = field(default_factory=dict)

    @staticmethod
    def _uid(user: Any) -> str:
        return user if isinstance(user, str) else (user or {}).get("_id", "")

    @staticmethod
    async def _close_quietly(obj: Any) -> None:
        try:
            await obj.aclose()
        except Exception:
            pass

    async def _cached(self, cache: dict, uid: str, fp: str, build: Callable[[], Any]) -> Any:
        hit = cache.get(uid)
        if hit is not None and hit[0] == fp:
            return hit[1]
        if hit is not None:
            await self._close_quietly(hit[1])
        cache.pop(uid, None)
        while len(cache) >= MAX_USER_ADAPTERS:
            await self._close_quietly(cache.pop(next(iter(cache)))[1])
        obj = build()
        cache[uid] = (fp, obj)
        return obj

    async def invalidate_user(self, user: Any) -> None:
        """Drop cached user adapters and key pools (call after user keys/selection change)."""
        uid = self._uid(user)
        user_pools.invalidate_user(uid)
        for cache in (self._user_llms, self._user_whispers, self._routed):
            keys_to_drop = [k for k in cache if k == uid or k.startswith(f"{uid}|")]
            for k in keys_to_drop:
                hit = cache.pop(k, None)
                if hit is not None:
                    await self._close_quietly(hit[1])

    async def close_user_adapters(self) -> None:
        for cache in (self._user_llms, self._user_whispers, self._routed):
            for _, obj in list(cache.values()):
                await self._close_quietly(obj)
            cache.clear()

    def _user_pool_manager(self, uid: str, stored_providers: dict[str, dict]) -> Optional[KeyManager]:
        provider_keys: dict[str, list[str]] = {}
        for p in SUPPORTED_PROVIDERS:
            entry = stored_providers.get(p)
            if is_configured(p, entry):
                keys = pool_keys_for_entry(p, entry)
                if keys:
                    provider_keys[p] = keys
        if not provider_keys:
            return None
        return user_pools.get_user_manager(uid, provider_keys)

    def _default_model_for_provider(self, provider: str) -> str:
        s = self.settings
        mapping = {
            "cloudflare": getattr(s, "cf_model", ""),
            "groq": getattr(s, "groq_chat_model", ""),
            "google": getattr(s, "google_model", ""),
            "nvidia": getattr(s, "nvidia_model", ""),
        }
        return (mapping.get(provider) or "").strip() or "auto"

    async def llm_for(self, user: Any) -> LLMProvider:
        """Return a user-scoped `LumiaLLMBridge` honoring user keys & Lumia model selection."""
        uid = self._uid(user)
        if not uid or self.user_keys is None:
            return self.llm_provider

        stored = await self.user_keys.get(uid)
        sel = stored.get("selection") or {}
        sel_raw_prov = normalize_provider(sel.get("provider") or stored.get("active_provider") or "")
        if sel_raw_prov in SUPPORTED_PROVIDERS:
            prov = sel_raw_prov
        elif stored.get("has_selection") and sel_raw_prov == "auto":
            prov = "auto"
        else:
            configured_srv = [p for p in SUPPORTED_PROVIDERS if self.key_manager.has_keys(p)]
            if len(configured_srv) > 1:
                prov = "auto"
            else:
                prov = normalize_provider(self.settings.llm_provider or "auto")
                if prov not in SUPPORTED_PROVIDERS:
                    prov = "auto"

        cred_source = sel.get("credential_source") or "auto"
        model = (sel.get("model") or "auto").strip()
        if model == "auto" and prov in SUPPORTED_PROVIDERS:
            entry = stored["providers"].get(prov) or {}
            entry_model = (entry.get("model") or entry.get("chat_model") or "").strip()
            if entry_model:
                model = entry_model

        user_mgr = None if cred_source == "lumia" else self._user_pool_manager(uid, stored.get("providers") or {})
        if cred_source == "lumia":
            active_mgr = self.key_manager
            fallback_mgr = None
        elif cred_source == "user":
            active_mgr = user_mgr or KeyManager(scope=f"user:{uid}")
            fallback_mgr = None
        else:
            active_mgr = user_mgr if user_mgr is not None else self.key_manager
            fallback_mgr = self.key_manager if user_mgr is not None else None

        # Preserve injected mock LLMProviders in unit tests when user has no keys or selection
        if not isinstance(self.llm_provider, LumiaLLMBridge) and user_mgr is None and prov == "auto" and model == "auto":
            return self.llm_provider

        return LumiaLLMBridge(
            provider=prov,
            default_model=model or "auto",
            pool_manager=active_mgr,
            fallback_manager=fallback_mgr,
            credential_source=cred_source,
            user_id=uid,
            allow_provider_fallback=(prov == "auto"),
        )

    async def route(
        self,
        user: Any,
        app_id: str = "assistant",
        override_provider: Optional[str] = None,
        override_model: Optional[str] = None,
    ) -> tuple[LLMProvider, Optional[str]]:
        """
        Resolve `(LLMProvider, model)` for an app turn.
        Priority:
          1. Explicit session/request override (`override_provider` / `override_model`)
          2. User's stored model selection (`UserKeyStore.selection`)
          3. App-group settings (`IDE_MODEL`, `VIDEO_MODEL`, `MEMORY_MODEL`, `DEFAULT_MODEL`)
          4. Dynamic `auto` routing across Lumia's key pool & catalog
        """
        uid = self._uid(user)

        # Injected mock LLMProvider for tests when no explicit keys/overrides exist
        if not isinstance(self.llm_provider, LumiaLLMBridge) and not override_provider and not override_model:
            if not uid or self.user_keys is None:
                return self.llm_provider, None

        stored = await self.user_keys.get(uid) if (uid and self.user_keys is not None) else {"active_provider": None, "selection": {}, "providers": {}}
        sel = stored.get("selection") or {}

        app_prov, app_model = parse_spec(spec_for(self.settings, app_id))
        if (not isinstance(self.llm_provider, LumiaLLMBridge) and not override_provider and not override_model
                and not stored.get("has_selection") and not stored.get("providers")):
            return self.llm_provider, (app_model or None)  # injected provider (tests/embedding): keep the app-group model
        sel_prov = normalize_provider(sel.get("provider") or stored.get("active_provider") or "")
        sel_model = (sel.get("model") or "").strip()
        cred_source = (sel.get("credential_source") or "auto").strip().lower()

        chosen_prov = normalize_provider(override_provider) if override_provider else ""
        chosen_model = (override_model or "").strip()

        # Check if override_model contains "provider:model"
        if chosen_model and not chosen_prov:
            p_inline, m_inline = parse_spec(chosen_model)
            if p_inline:
                chosen_prov, chosen_model = p_inline, m_inline

        if not chosen_prov:
            if sel_prov in SUPPORTED_PROVIDERS:
                chosen_prov = sel_prov
            elif stored.get("has_selection") and sel_prov == "auto":
                chosen_prov = "auto"
            elif app_prov in SUPPORTED_PROVIDERS:
                chosen_prov = app_prov
            else:
                configured_srv = [p for p in SUPPORTED_PROVIDERS if self.key_manager.has_keys(p)]
                if len(configured_srv) > 1:
                    chosen_prov = "auto"
                else:
                    srv_prov = normalize_provider(getattr(self.settings, "llm_provider", "auto") or "auto")
                    chosen_prov = srv_prov if srv_prov in SUPPORTED_PROVIDERS else "auto"

        if not chosen_model or chosen_model == "auto":
            if sel_model and sel_model != "auto" and (not override_provider or override_provider == sel_prov):
                chosen_model = sel_model
            elif app_model:
                chosen_model = app_model
            elif chosen_prov in SUPPORTED_PROVIDERS:
                entry = (stored.get("providers") or {}).get(chosen_prov) or {}
                chosen_model = (entry.get("model") or entry.get("chat_model") or "").strip() or self._default_model_for_provider(chosen_prov)
            else:
                chosen_model = "auto"

        user_mgr = None if cred_source == "lumia" else self._user_pool_manager(uid, stored.get("providers") or {})
        if not isinstance(self.llm_provider, LumiaLLMBridge) and user_mgr is None and not override_provider and not override_model and sel_prov in ("", "auto") and chosen_model == "auto":
            return self.llm_provider, None

        if cred_source == "lumia":
            active_mgr = self.key_manager
            fallback_mgr = None
        elif cred_source == "user":
            active_mgr = user_mgr or KeyManager(scope=f"user:{uid or 'anon'}")
            fallback_mgr = None
        else:
            active_mgr = user_mgr if (user_mgr is not None and (chosen_prov == "auto" or user_mgr.has_keys(chosen_prov))) else self.key_manager
            fallback_mgr = self.key_manager if user_mgr is not None else None

        bridge = LumiaLLMBridge(
            provider=chosen_prov or "auto",
            default_model=chosen_model or "auto",
            pool_manager=active_mgr,
            fallback_manager=fallback_mgr,
            credential_source=cred_source,
            user_id=uid,
            app_id=app_id,
            allow_provider_fallback=(chosen_prov == "auto"),
        )
        return bridge, (None if chosen_model in ("", "auto") else chosen_model)

    async def whisper_for(self, user: Any) -> GroqWhisperService:
        """Multi-provider STT service honoring user `audio_selection` + user/Lumia rotated key pools."""
        uid = self._uid(user)
        if not uid or self.user_keys is None:
            return self.whisper_service
        stored = await self.user_keys.get(uid)
        providers = stored.get("providers") or {}
        audio_sel = stored.get("audio_selection") or {}
        groq_entry = providers.get("groq") or {}

        stt_prov = normalize_provider(audio_sel.get("stt_provider") or "") or "auto"
        if stt_prov not in (*SUPPORTED_PROVIDERS, "auto"):
            stt_prov = "auto"
        stt_model = (audio_sel.get("stt_model") or "").strip() or (groq_entry.get("whisper_model") or "").strip() or "auto"

        user_mgr = self._user_pool_manager(uid, providers)
        if user_mgr is None and stt_prov == "auto" and stt_model in ("auto", self.whisper_service.model):
            hit = self._user_whispers.pop(uid, None)
            if hit is not None:
                await self._close_quietly(hit[1])
            return self.whisper_service

        active_mgr = user_mgr if user_mgr is not None else self.key_manager
        fb_mgr = self.key_manager if user_mgr is not None else None
        fp_src = f"{stt_prov}|{stt_model}|" + "|".join(
            f"{p}:{fingerprint(p, providers[p])}" for p in sorted(providers)
        )
        return await self._cached(
            self._user_whispers,
            uid,
            fp_src,
            lambda: GroqWhisperService(
                api_key=groq_entry.get("api_key", ""),
                model=stt_model,
                provider=stt_prov,
                pool_manager=active_mgr,
                fallback_manager=fb_mgr,
            ),
        )

    def make_runner(self, llm: Optional[LLMProvider] = None, model: Optional[str] = None) -> AgentRunner:
        return AgentRunner(
            llm_provider=llm or self.llm_provider,
            model=model,
            prompt_assembler=self.prompt_assembler,
            app_registry=self.app_registry,
            services=self,
        )
