from __future__ import annotations

import logging
from typing import Optional

from fastapi import APIRouter, Depends, File, HTTPException, Request, UploadFile
from fastapi.responses import Response
from pydantic import BaseModel, Field

from api.auth import _limiter, current_user, get_ctx
from llm.catalog.synchronizer import synchronizer
from llm.rotation import SUPPORTED_PROVIDERS, normalize_provider
from runtime.context import RuntimeContext
from runtime.speech import SpeechUnavailable, prepare_speech, split_sentences
from runtime.user_keys import is_configured

logger = logging.getLogger(__name__)

router = APIRouter(tags=["audio"])


class SpeakBody(BaseModel):
    text: str = Field(min_length=1, max_length=4000)
    voice: str = Field(default="", max_length=40)
    prepare: bool = True  # clean Markdown/URLs/symbols into speakable sentences first


class AudioSelectionBody(BaseModel):
    stt_provider: Optional[str] = None
    stt_model: Optional[str] = None
    tts_provider: Optional[str] = None
    tts_model: Optional[str] = None


@router.post("/audio/speak")
async def speak(body: SpeakBody, user: dict = Depends(current_user), ctx: RuntimeContext = Depends(get_ctx)):
    """Natural speech for the assistant. Honors the user's selected TTS provider/model or server fallback chain."""
    _limiter.check(f"tts:{user['_id']}", ctx.settings.tts_rate_per_min)
    text = prepare_speech(body.text) if body.prepare else body.text
    if not text.strip():
        raise HTTPException(400, "Nothing speakable in that text")

    stored = (await ctx.user_keys.get(user["_id"])) if ctx.user_keys else {"providers": {}, "audio_selection": {}}
    u_provs = stored.get("providers") or {}
    audio_sel = stored.get("audio_selection") or {}
    groq_key = str((u_provs.get("groq") or {}).get("api_key") or "")
    google_key = str((u_provs.get("google") or {}).get("api_key") or "")
    nvidia_key = str((u_provs.get("nvidia") or {}).get("api_key") or "")

    try:
        audio, mime, provider = await ctx.speech.synthesize(
            text,
            body.voice,
            groq_key=groq_key,
            tts_provider=audio_sel.get("tts_provider") or "auto",
            tts_model=audio_sel.get("tts_model") or "auto",
            google_key=google_key,
            nvidia_key=nvidia_key,
        )
    except SpeechUnavailable as exc:
        raise HTTPException(503, f"Speech is unavailable right now: {exc}")
    return Response(content=audio, media_type=mime, headers={"X-TTS-Provider": provider, "Cache-Control": "private, max-age=3600"})


@router.post("/audio/prepare")
async def prepare(body: SpeakBody, user: dict = Depends(current_user)):
    """Speech-ready text split into sentences, so a client can fetch and play them one by one."""
    text = prepare_speech(body.text) if body.prepare else body.text
    return {"text": text, "sentences": split_sentences(text)}


@router.get("/audio/models")
async def audio_models(user: dict = Depends(current_user), ctx: RuntimeContext = Depends(get_ctx)):
    """Dynamically discover all STT (Whisper/ASR/Gemini/NIM) and TTS models across all 4 providers."""
    stored = (await ctx.user_keys.get(user["_id"])) if ctx.user_keys else {"providers": {}, "audio_selection": {}}
    u_provs = stored.get("providers") or {}
    audio_sel = stored.get("audio_selection") or {"stt_provider": "auto", "stt_model": "auto", "tts_provider": "auto", "tts_model": "auto"}

    creds: dict[str, tuple[str, str]] = {}
    for p in SUPPORTED_PROVIDERS:
        entry = u_provs.get(p) or {}
        if is_configured(p, entry):
            creds[p] = (str(entry.get("api_key") or ""), str(entry.get("account_id") or ""))

    stt_raw, tts_raw = await synchronizer.discover_all_audio_models(creds)

    def _annotate(items: list[dict]) -> list[dict]:
        out: list[dict] = []
        for item in items:
            pid = str(item.get("provider", ""))
            user_has = is_configured(pid, u_provs.get(pid))
            lumia_has = ctx.key_manager.has_keys(pid)
            out.append(
                {
                    **item,
                    "user_has_key": user_has,
                    "lumia_has_key": lumia_has,
                    "available": user_has or lumia_has,
                }
            )
        return out

    stt_models = _annotate(stt_raw)
    tts_models = _annotate(tts_raw)
    svc = await ctx.whisper_for(user)
    return {
        "stt_models": stt_models,
        "tts_models": tts_models,
        "models": [m for m in stt_models if m.get("provider") == "groq"],  # backward compatibility
        "selection": audio_sel,
        "active_model": svc.model,
        "configured": svc.is_configured,
    }


@router.put("/audio/selection")
async def set_audio_selection(
    body: AudioSelectionBody,
    user: dict = Depends(current_user),
    ctx: RuntimeContext = Depends(get_ctx),
):
    if ctx.user_keys is None:
        raise HTTPException(500, "User key store unavailable")
    try:
        sel = await ctx.user_keys.set_audio_selection(
            user["_id"],
            stt_provider=body.stt_provider,
            stt_model=body.stt_model,
            tts_provider=body.tts_provider,
            tts_model=body.tts_model,
        )
    except ValueError as exc:
        raise HTTPException(422, str(exc))
    await ctx.invalidate_user(user["_id"])
    return sel


@router.get("/audio/voices")
async def voices(user: dict = Depends(current_user), ctx: RuntimeContext = Depends(get_ctx)):
    groq_key = getattr(await ctx.whisper_for(user), "api_key", "")
    return {"providers": ctx.speech.status(groq_key), "voices": ctx.speech.voices(), "order": ctx.speech.order()}


@router.post("/audio/transcribe")
async def transcribe_audio_endpoint(
    file: UploadFile = File(...),
    prompt: Optional[str] = None,
    language: Optional[str] = None,
    user: dict = Depends(current_user),
    ctx: RuntimeContext = Depends(get_ctx),
):
    """
    Transcribe speech audio file or microphone recording into text
    using Groq Cloud Whisper Large V3.
    """
    whisper_service = await ctx.whisper_for(user)
    if not whisper_service.is_configured:
        raise HTTPException(
            status_code=400,
            detail="Groq API Key is not configured. Add your Groq key in Settings, or set GROQ_API_KEY in backend/.env.",
        )

    try:
        audio_bytes = await file.read(25 * 1024 * 1024 + 1)
        if len(audio_bytes) > 25 * 1024 * 1024:
            raise HTTPException(status_code=413, detail="Audio file exceeds 25 MB.")
        if not audio_bytes:
            raise HTTPException(status_code=400, detail="Uploaded audio file is empty.")

        filename = file.filename or "recording.webm"
        content_type = file.content_type or "audio/webm"

        text = await whisper_service.transcribe(
            audio_bytes=audio_bytes,
            filename=filename,
            content_type=content_type,
            prompt=prompt,
            language=language,
        )

        return {
            "text": text,
            "filename": filename,
            "model": whisper_service.last_used_model,
            "provider": whisper_service.last_used_provider,
        }

    except HTTPException:
        raise
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc))
    except Exception as exc:
        logger.error("Audio transcription failed: %s", exc, exc_info=True)
        raise HTTPException(status_code=500, detail=f"Audio transcription error: {exc}")
