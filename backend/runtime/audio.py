"""
backend/runtime/audio.py — Multi-provider Speech-to-Text (Groq Whisper, Cloudflare ASR, Google Gemini, NVIDIA NIM).
Supports dynamic model discovery across all 4 providers and multi-key rotation via `KeyManager`.
"""
from __future__ import annotations

import base64
import logging
import time
from typing import Any, Optional

import httpx

from llm.catalog.synchronizer import synchronizer
from llm.rotation import SUPPORTED_PROVIDERS, CoolingError, normalize_provider, parse_cloudflare_key

logger = logging.getLogger(__name__)

GROQ_AUDIO_URL = "https://api.groq.com/openai/v1/audio/transcriptions"
NVIDIA_AUDIO_URL = "https://integrate.api.nvidia.com/v1/audio/transcriptions"
NVIDIA_CHAT_URL = "https://integrate.api.nvidia.com/v1/chat/completions"


class GroqWhisperService:
    """
    Multi-provider STT service (keeps `GroqWhisperService` class name for backward compatibility).
    Supports Groq Whisper, Cloudflare Workers AI (Whisper / Deepgram), Google Gemini, and NVIDIA NIM.
    """

    def __init__(
        self,
        api_key: str = "",
        model: str = "whisper-large-v3-turbo",
        *,
        provider: str = "auto",
        pool_manager: Any = None,
        fallback_manager: Any = None,
    ) -> None:
        self.api_key = (api_key or "").strip()
        self.model = (model or "").strip() or "auto"
        norm_p = normalize_provider(provider) if provider else "auto"
        self.provider = norm_p if norm_p in (*SUPPORTED_PROVIDERS, "auto") else "auto"
        self.pool_manager = pool_manager
        self.fallback_manager = fallback_manager
        self.last_used_provider: str = "groq"
        self.last_used_model: str = self.model
        self._client = httpx.AsyncClient(timeout=60.0)

    def _managers_for(self, provider: str) -> list[Any]:
        mgrs: list[Any] = []
        for m in (self.pool_manager, self.fallback_manager):
            if m is not None and m not in mgrs and m.has_keys(provider):
                mgrs.append(m)
        return mgrs

    def _configured_providers(self) -> list[str]:
        provs: list[str] = []
        for p in SUPPORTED_PROVIDERS:
            if self._managers_for(p):
                provs.append(p)
        if not provs and self.api_key and not self.api_key.startswith("your_"):
            provs.append("groq" if self.provider == "auto" else self.provider)
        return provs

    @property
    def is_configured(self) -> bool:
        return bool(self._configured_providers())

    async def discover_models(self, provider: Optional[str] = None) -> list[dict[str, Any]]:
        """Dynamically discover active STT models (Groq Whisper, Cloudflare ASR, Gemini, NVIDIA)."""
        target = normalize_provider(provider) if provider else None
        if target in SUPPORTED_PROVIDERS:
            src = synchronizer.sources.get(target)
            if not src:
                return []
            items = await src.fetch_audio_models()
            return [m for m in items if m.get("kind") == "stt"]
        stt, _ = await synchronizer.discover_all_audio_models()
        return stt

    async def _resolve_model(self, provider: str) -> str:
        if self.model and self.model != "auto":
            # Only reuse explicit model if it matches the chosen provider or provider wasn't auto-switched
            if self.provider == provider or provider == "groq" and "whisper" in self.model.lower() and not self.model.startswith("@cf/"):
                return self.model
            if self.provider == "auto":
                if (provider == "cloudflare" and self.model.startswith("@cf/")) or (
                    provider == "google" and "gemini" in self.model.lower()
                ) or (provider == "nvidia" and "/" in self.model and not self.model.startswith("@cf/")):
                    return self.model

        # Dynamically discover first active STT model for this provider
        key_hint = ""
        acct_hint = ""
        mgrs = self._managers_for(provider)
        if mgrs:
            keys = mgrs[0].peek_keys(provider)
            if keys:
                if provider == "cloudflare":
                    acct_hint, key_hint = parse_cloudflare_key(keys[0])
                else:
                    key_hint = keys[0]
        src = synchronizer.sources.get(provider)
        if src:
            try:
                items = await src.fetch_audio_models(api_key=key_hint, account_id=acct_hint)
                stt_items = [m for m in items if m.get("kind") == "stt"]
                if stt_items:
                    return stt_items[0]["id"]
            except Exception as exc:
                logger.debug("Dynamic STT resolve failed for %s: %s", provider, exc)

        if provider == "groq":
            return "whisper-large-v3-turbo"
        raise ValueError(f"No STT model discovered for provider '{provider}'.")

    async def _call_provider_stt(
        self,
        provider: str,
        api_key: str,
        model: str,
        audio_bytes: bytes,
        filename: str,
        content_type: str,
        *,
        prompt: Optional[str] = None,
        language: Optional[str] = None,
        words: bool = False,
    ) -> tuple[int, Any, dict[str, str]]:
        if provider == "groq":
            data: dict[str, Any] = {
                "model": model,
                "response_format": "verbose_json" if words else "json",
            }
            if words:
                data["timestamp_granularities[]"] = ["word"]
            if prompt and not words:
                data["prompt"] = prompt
            if language:
                data["language"] = language
            resp = await self._client.post(
                GROQ_AUDIO_URL,
                headers={"Authorization": f"Bearer {api_key}"},
                data=data,
                files={"file": (filename, audio_bytes, content_type)},
            )
            return resp.status_code, resp, dict(resp.headers)

        if provider == "cloudflare":
            acct, tok = parse_cloudflare_key(api_key)
            if not acct or not tok:
                return 401, None, {}
            url = f"https://api.cloudflare.com/client/v4/accounts/{acct}/ai/run/{model.lstrip('/')}"
            headers_auth = {"Authorization": f"Bearer {tok}"}
            # whisper-large-v3-turbo expects JSON {"audio": base64}; whisper & deepgram expect raw audio bytes
            prefer_b64 = "turbo" in model.lower()
            if prefer_b64:
                payload: dict[str, Any] = {"audio": base64.b64encode(audio_bytes).decode("ascii")}
                if language:
                    payload["language"] = language
                resp = await self._client.post(url, headers=headers_auth, json=payload)
                if resp.status_code == 400:
                    resp = await self._client.post(
                        url,
                        headers={**headers_auth, "Content-Type": content_type or "application/octet-stream"},
                        content=audio_bytes,
                    )
            else:
                resp = await self._client.post(
                    url,
                    headers={**headers_auth, "Content-Type": "application/octet-stream"},
                    content=audio_bytes,
                )
                if resp.status_code == 400:
                    resp = await self._client.post(
                        url,
                        headers=headers_auth,
                        json={"audio": base64.b64encode(audio_bytes).decode("ascii")},
                    )
            return resp.status_code, resp, dict(resp.headers)

        if provider == "google":
            url = f"https://generativelanguage.googleapis.com/v1beta/models/{model}:generateContent?key={api_key}"
            instr = (
                "Transcribe the spoken audio verbatim into plain text. Return ONLY the transcript without commentary."
            )
            if language:
                instr += f" Language hint: {language}."
            if prompt:
                instr += f" Context: {prompt}"
            body = {
                "contents": [
                    {
                        "parts": [
                            {"text": instr},
                            {
                                "inlineData": {
                                    "mimeType": content_type or "audio/webm",
                                    "data": base64.b64encode(audio_bytes).decode("ascii"),
                                }
                            },
                        ]
                    }
                ],
                "generationConfig": {"temperature": 0.0},
            }
            resp = await self._client.post(url, json=body)
            return resp.status_code, resp, dict(resp.headers)

        if provider == "nvidia":
            headers_nv = {"Authorization": f"Bearer {api_key}"}
            if "omni" in model.lower():
                ext = filename.rsplit(".", 1)[-1].lower() if "." in filename else "wav"
                fmt = ext if ext in ("wav", "mp3", "webm", "ogg", "m4a") else "wav"
                body_chat = {
                    "model": model,
                    "messages": [
                        {
                            "role": "user",
                            "content": [
                                {"type": "text", "text": "Transcribe the spoken audio verbatim. Output only the spoken words."},
                                {"type": "input_audio", "input_audio": {"data": base64.b64encode(audio_bytes).decode("ascii"), "format": fmt}},
                            ],
                        }
                    ],
                    "max_tokens": 1024,
                }
                resp = await self._client.post(NVIDIA_CHAT_URL, headers=headers_nv, json=body_chat)
            else:
                data_nv: dict[str, Any] = {"model": model, "response_format": "verbose_json" if words else "json"}
                if language:
                    data_nv["language"] = language
                resp = await self._client.post(
                    NVIDIA_AUDIO_URL,
                    headers=headers_nv,
                    data=data_nv,
                    files={"file": (filename, audio_bytes, content_type)},
                )
            return resp.status_code, resp, dict(resp.headers)

        raise ValueError(f"Unsupported STT provider: {provider}")

    @staticmethod
    def _extract_result(provider: str, payload: Any, *, words: bool) -> Any:
        if provider == "groq" or provider == "nvidia":
            if "choices" in payload:
                text = str(((payload.get("choices") or [{}])[0].get("message") or {}).get("content") or "").strip()
                if not words:
                    return text
                return _synthetic_words(text)
            if words:
                raw_words = payload.get("words") or []
                if raw_words:
                    return [
                        {
                            "text": (" " if i else "") + str(w.get("word", "")).strip(),
                            "startMs": round(float(w.get("start", 0)) * 1000),
                            "endMs": round(float(w.get("end", 0)) * 1000),
                            "timestampMs": round((float(w.get("start", 0)) + float(w.get("end", 0))) * 500),
                            "confidence": None,
                        }
                        for i, w in enumerate(raw_words)
                    ]
                return _synthetic_words(str(payload.get("text") or "").strip())
            return str(payload.get("text") or "").strip()

        if provider == "cloudflare":
            res = payload.get("result") or payload
            # Deepgram format: result.results.channels[0].alternatives[0]
            channels = ((res.get("results") or {}).get("channels")) if isinstance(res, dict) else None
            if isinstance(channels, list) and channels:
                alt = ((channels[0].get("alternatives")) or [{}])[0]
                if words:
                    dg_words = alt.get("words") or []
                    if dg_words:
                        return [
                            {
                                "text": (" " if i else "") + str(w.get("punctuated_word") or w.get("word") or "").strip(),
                                "startMs": round(float(w.get("start", 0)) * 1000),
                                "endMs": round(float(w.get("end", 0)) * 1000),
                                "timestampMs": round((float(w.get("start", 0)) + float(w.get("end", 0))) * 500),
                                "confidence": w.get("confidence"),
                            }
                            for i, w in enumerate(dg_words)
                        ]
                    return _synthetic_words(str(alt.get("transcript") or "").strip())
                return str(alt.get("transcript") or "").strip()

            # Whisper format: result.text & result.words
            text = str(res.get("text") or "").strip() if isinstance(res, dict) else ""
            if words:
                cf_words = res.get("words") or [] if isinstance(res, dict) else []
                if cf_words:
                    return [
                        {
                            "text": (" " if i else "") + str(w.get("word", "")).strip(),
                            "startMs": round(float(w.get("start", 0)) * 1000),
                            "endMs": round(float(w.get("end", 0)) * 1000),
                            "timestampMs": round((float(w.get("start", 0)) + float(w.get("end", 0))) * 500),
                            "confidence": None,
                        }
                        for i, w in enumerate(cf_words)
                    ]
                return _synthetic_words(text)
            return text

        if provider == "google":
            cands = payload.get("candidates") or []
            parts = ((cands[0].get("content") or {}).get("parts") or []) if cands else []
            text = " ".join(str(p.get("text") or "") for p in parts if isinstance(p, dict)).strip()
            return _synthetic_words(text) if words else text

        return [] if words else ""

    async def _run_stt(
        self,
        audio_bytes: bytes,
        filename: str,
        content_type: str,
        *,
        prompt: Optional[str] = None,
        language: Optional[str] = None,
        words: bool = False,
    ) -> Any:
        if not self.is_configured:
            raise ValueError(
                "No STT API key is configured. Add a key for Groq, Google, Cloudflare, or NVIDIA NIM in Settings -> Models."
            )
        if not audio_bytes:
            raise ValueError("Audio data is empty.")

        ordered_providers: list[str]
        if self.provider != "auto":
            ordered_providers = [self.provider]
        else:
            configured = self._configured_providers()
            preferred_order = [p for p in ("groq", "cloudflare", "google", "nvidia") if p in configured]
            ordered_providers = preferred_order

        errors: list[str] = []
        for prov in ordered_providers:
            try:
                model_id = await self._resolve_model(prov)
            except Exception as exc:
                errors.append(f"{prov}: {exc}")
                continue

            mgrs = self._managers_for(prov)
            if not mgrs and self.api_key and prov == (ordered_providers[0]):
                status, resp, _ = await self._call_provider_stt(
                    prov, self.api_key, model_id, audio_bytes, filename, content_type,
                    prompt=prompt, language=language, words=words,
                )
                if status == 200 and resp is not None:
                    self.last_used_provider = prov
                    self.last_used_model = model_id
                    return self._extract_result(prov, resp.json(), words=words)
                errors.append(f"{prov} ({model_id}) HTTP {status}")
                continue

            for mgr in mgrs:
                for _ in range(3):
                    key = ""
                    lease_id = ""
                    t0 = time.monotonic()
                    try:
                        key, lease_id = await mgr.acquire_key_with_lease(prov)
                    except (CoolingError, RuntimeError) as exc:
                        errors.append(f"{prov}: {exc}")
                        break

                    try:
                        status, resp, hdrs = await self._call_provider_stt(
                            prov, key, model_id, audio_bytes, filename, content_type,
                            prompt=prompt, language=language, words=words,
                        )
                    except httpx.RequestError as exc:
                        await mgr.release_lease(prov, key, lease_id)
                        errors.append(f"{prov} network error: {exc}")
                        continue

                    if status == 200 and resp is not None:
                        await mgr.report_success(prov, key, latency_ms=int((time.monotonic() - t0) * 1000), lease_id=lease_id)
                        self.last_used_provider = prov
                        self.last_used_model = model_id
                        return self._extract_result(prov, resp.json(), words=words)

                    if status == 429:
                        await mgr.report_headers(prov, key, hdrs)
                        await mgr.report_rate_limit(prov, key, lease_id=lease_id)
                        errors.append(f"{prov} rate limit (429)")
                        continue
                    if status in (401, 402, 403):
                        await mgr.report_quota_exhausted(prov, key, auth_failed=(status in (401, 403)), lease_id=lease_id)
                        errors.append(f"{prov} auth/quota ({status})")
                        continue

                    await mgr.release_lease(prov, key, lease_id)
                    body_txt = resp.text[:180] if resp is not None else ""
                    errors.append(f"{prov} ({model_id}) HTTP {status}: {body_txt}")
                    break

        raise ValueError("; ".join(errors) or "All configured STT providers failed.")

    async def transcribe(
        self,
        audio_bytes: bytes,
        filename: str = "recording.webm",
        content_type: str = "audio/webm",
        prompt: Optional[str] = None,
        language: Optional[str] = None,
    ) -> str:
        return await self._run_stt(
            audio_bytes, filename, content_type, prompt=prompt, language=language, words=False
        )

    async def transcribe_words(
        self,
        audio_bytes: bytes,
        filename: str = "audio.mp3",
        content_type: str = "audio/mpeg",
        language: Optional[str] = None,
    ) -> list:
        return await self._run_stt(
            audio_bytes, filename, content_type, language=language, words=True
        )

    async def aclose(self) -> None:
        await self._client.aclose()


def _synthetic_words(text: str) -> list[dict[str, Any]]:
    toks = [t for t in (text or "").split() if t]
    out: list[dict[str, Any]] = []
    cur_ms = 0
    for i, tok in enumerate(toks):
        dur = max(180, len(tok) * 55)
        out.append(
            {
                "text": (" " if i else "") + tok,
                "startMs": cur_ms,
                "endMs": cur_ms + dur,
                "timestampMs": cur_ms + dur // 2,
                "confidence": None,
            }
        )
        cur_ms += dur + 40
    return out
