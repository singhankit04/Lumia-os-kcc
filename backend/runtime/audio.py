from __future__ import annotations

import logging
from typing import Optional
import httpx

logger = logging.getLogger(__name__)

GROQ_AUDIO_URL = "https://api.groq.com/openai/v1/audio/transcriptions"


class GroqWhisperService:
    """
    Groq Cloud Whisper Audio Transcription Service.
    Powered by state-of-the-art multilingual Whisper models on Groq LPUs
    (e.g. whisper-large-v3-turbo, whisper-large-v3).
    """

    def __init__(self, api_key: str, model: str = "whisper-large-v3-turbo") -> None:
        self.api_key = api_key.strip()
        self.model = model.strip() or "whisper-large-v3-turbo"
        self._client = httpx.AsyncClient(timeout=60.0)

    @property
    def is_configured(self) -> bool:
        return bool(self.api_key and not self.api_key.startswith("your_"))

    async def transcribe(
        self,
        audio_bytes: bytes,
        filename: str = "recording.webm",
        content_type: str = "audio/webm",
        prompt: Optional[str] = None,
        language: Optional[str] = None,
    ) -> str:
        """Transcribe speech audio bytes to text using Groq Cloud Whisper."""
        if not self.is_configured:
            raise ValueError(
                "Groq API Key is not configured. Please add GROQ_API_KEY in Lumia OS Settings or backend/.env."
            )

        if not audio_bytes:
            raise ValueError("Audio data is empty.")

        headers = {
            "Authorization": f"Bearer {self.api_key}",
        }

        data: dict[str, str] = {
            "model": self.model,
            "response_format": "json",
        }
        if prompt:
            data["prompt"] = prompt
        if language:
            data["language"] = language

        files = {
            "file": (filename, audio_bytes, content_type),
        }

        try:
            resp = await self._client.post(GROQ_AUDIO_URL, headers=headers, data=data, files=files)
            if resp.status_code == 401:
                raise ValueError("Groq Authentication Error (401): Invalid GROQ_API_KEY.")
            if resp.status_code != 200:
                err_detail = resp.text
                try:
                    err_json = resp.json()
                    err_detail = err_json.get("error", {}).get("message", err_detail)
                except Exception:
                    pass
                raise ValueError(f"Groq Whisper API Error (HTTP {resp.status_code}): {err_detail}")

            payload = resp.json()
            text = payload.get("text", "").strip()
            return text

        except httpx.RequestError as exc:
            logger.error("Groq Whisper connection error: %s", exc)
            raise ValueError(f"Failed to connect to Groq Audio API: {exc}")

    async def transcribe_words(
        self,
        audio_bytes: bytes,
        filename: str = "audio.mp3",
        content_type: str = "audio/mpeg",
        language: Optional[str] = None,
    ) -> list:
        """Transcribe with word timestamps; returns Remotion-style captions [{text, startMs, endMs}]."""
        if not self.is_configured:
            raise ValueError("Groq API Key is not configured. Please add GROQ_API_KEY in Lumia OS Settings or backend/.env.")
        if not audio_bytes:
            raise ValueError("Audio data is empty.")
        data: dict = {"model": self.model, "response_format": "verbose_json", "timestamp_granularities[]": ["word"]}
        if language:
            data["language"] = language
        try:
            resp = await self._client.post(
                GROQ_AUDIO_URL, headers={"Authorization": f"Bearer {self.api_key}"}, data=data,
                files={"file": (filename, audio_bytes, content_type)},
            )
        except httpx.RequestError as exc:
            raise ValueError(f"Failed to connect to Groq Audio API: {exc}")
        if resp.status_code != 200:
            raise ValueError(f"Groq Whisper API Error (HTTP {resp.status_code}): {resp.text[:300]}")
        words = resp.json().get("words") or []
        return [
            {"text": (" " if i else "") + w["word"].strip(), "startMs": round(w["start"] * 1000),
             "endMs": round(w["end"] * 1000), "timestampMs": round((w["start"] + w["end"]) * 500),
             "confidence": None}
            for i, w in enumerate(words)
        ]

    async def aclose(self) -> None:
        await self._client.aclose()
