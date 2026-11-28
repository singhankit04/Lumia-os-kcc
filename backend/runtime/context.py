from __future__ import annotations

import logging
from dataclasses import dataclass, field
from typing import Any, Callable, Optional

from config import Settings

from .agent_runner import AgentRunner
from .audio import GroqWhisperService
from .data import Data
from .integrations import CodeRunner, MediaGenerator, RenderClient
from .llm import CloudflareAdapter, GroqAdapter, LLMProvider, OpenAICompatibleAdapter
from .models import parse_spec, spec_for
from .prompt import PromptAssembler
from .registry import AppRegistry
from .sandbox import SandboxManager
from .session import SessionStore
from .user_keys import UserKeyStore, fingerprint, is_configured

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
    browser: Optional[Any] = None  # BrowserManager (real Chromium in an E2B sandbox)
    media: Optional[MediaGenerator] = None
    speech: Optional[Any] = None  # SpeechService (assistant voice)
    render: Optional[RenderClient] = None
    code_runner: Optional[CodeRunner] = None
    tasks: set = field(default_factory=set)  # strong refs to background asyncio tasks
    global_tools: Optional[Callable] = None  # (ToolContext) -> [ToolDefinition] added to every app (memory)
    user_keys: Optional[UserKeyStore] = None
    memory: Optional[Any] = None  # MemoryService
    _user_llms: dict = field(default_factory=dict)      # user_id -> (fingerprint, adapter)
    _user_whispers: dict = field(default_factory=dict)  # user_id -> (fingerprint, service)
    _routed: dict = field(default_factory=dict)         # "uid|server:provider" -> (fingerprint, adapter) for model routing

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
        """Drop and close a user's cached adapters (call after their keys change)."""
        uid = self._uid(user)
        for cache in (self._user_llms, self._user_whispers):
            hit = cache.pop(uid, None)
            if hit is not None:
                await self._close_quietly(hit[1])

    async def close_user_adapters(self) -> None:
        for cache in (self._user_llms, self._user_whispers):
            for _, obj in list(cache.values()):
                await self._close_quietly(obj)
            cache.clear()

    async def llm_for(self, user: Any) -> LLMProvider:
        """The user's own chat adapter (their active provider + stored key), else the server default."""
        uid = self._uid(user)
        if not uid or self.user_keys is None:
            return self.llm_provider
        stored = await self.user_keys.get(uid)
        name = stored["active_provider"]
        entry = stored["providers"].get(name) if name else None
        if not is_configured(name or "", entry):
            await self.invalidate_user(uid)
            return self.llm_provider
        s = self.settings

        def build() -> LLMProvider:
            if name == "groq":
                return GroqAdapter(api_key=entry["api_key"], default_model=entry.get("chat_model") or s.groq_chat_model)
            if name == "openai":
                return OpenAICompatibleAdapter(base_url=entry.get("base_url") or s.openai_base_url,
                                               api_key=entry["api_key"],
                                               default_model=entry.get("model") or s.openai_model)
            return CloudflareAdapter(account_id=entry["account_id"], api_token=entry["api_key"],
                                     default_model=entry.get("model") or s.cf_model)

        return await self._cached(self._user_llms, uid, fingerprint(name, entry), build)

    def _build_adapter(self, provider: str, entry: dict) -> LLMProvider:
        s = self.settings
        if provider == "groq":
            return GroqAdapter(api_key=entry["api_key"], default_model=entry.get("chat_model") or s.groq_chat_model)
        if provider == "openai":
            return OpenAICompatibleAdapter(base_url=entry.get("base_url") or s.openai_base_url, api_key=entry["api_key"],
                                           default_model=entry.get("model") or s.openai_model)
        return CloudflareAdapter(account_id=entry["account_id"], api_token=entry["api_key"],
                                 default_model=entry.get("model") or s.cf_model)

    def _server_entry(self, provider: str) -> dict:
        s = self.settings
        return {"cloudflare": {"account_id": s.cf_account_id, "api_key": s.cf_api_token, "model": s.cf_model},
                "groq": {"api_key": s.groq_api_key, "chat_model": s.groq_chat_model},
                "openai": {"api_key": s.openai_api_key, "base_url": s.openai_base_url, "model": s.openai_model}}[provider]

    async def route(self, user: Any, app_id: str = "assistant") -> tuple:
        """(adapter, model) for an app: honours the per-app model spec (ASSISTANT_MODEL, IDE_MODEL, ...).

        ``provider:model`` picks that provider with the user's own key, else the server's key; a bare model
        name (or no spec) uses the user's active provider / server default.
        """
        provider, model = parse_spec(spec_for(self.settings, app_id))
        if provider is None:
            return await self.llm_for(user), (model or None)
        uid = self._uid(user)
        entry, scope = None, "server"
        if uid and self.user_keys is not None:
            own = (await self.user_keys.get(uid))["providers"].get(provider)
            if is_configured(provider, own):
                entry, scope = own, uid
        if entry is None:
            server = self._server_entry(provider)
            if not is_configured(provider, server):
                logger.warning("model spec for %s needs a %s key; falling back to the default provider", app_id, provider)
                return await self.llm_for(user), None
            entry = server
        adapter = await self._cached(self._routed, f"{scope}|{provider}", fingerprint(provider, entry),
                                     lambda: self._build_adapter(provider, entry))
        return adapter, model

    async def whisper_for(self, user: Any) -> GroqWhisperService:
        """Transcription with the user's own Groq key when they stored one, else the server default."""
        uid = self._uid(user)
        if not uid or self.user_keys is None:
            return self.whisper_service
        entry = (await self.user_keys.get(uid))["providers"].get("groq")
        if not is_configured("groq", entry):
            hit = self._user_whispers.pop(uid, None)
            if hit is not None:
                await self._close_quietly(hit[1])
            return self.whisper_service
        model = entry.get("whisper_model") or self.settings.groq_whisper_model
        return await self._cached(self._user_whispers, uid, fingerprint("groq", entry),
                                  lambda: GroqWhisperService(api_key=entry["api_key"], model=model))

    def make_runner(self, llm: Optional[LLMProvider] = None, model: Optional[str] = None) -> AgentRunner:
        return AgentRunner(
            llm_provider=llm or self.llm_provider,
            model=model,
            prompt_assembler=self.prompt_assembler,
            app_registry=self.app_registry,
            services=self,
        )
