from __future__ import annotations

import logging
from typing import Optional

from fastapi import APIRouter, Depends, File, HTTPException, Request, UploadFile
from pydantic import BaseModel

from fastapi.responses import Response
from pydantic import Field

from api.auth import _limiter, current_user, get_ctx
from runtime.context import RuntimeContext
from runtime.speech import SpeechUnavailable, prepare_speech, split_sentences

logger = logging.getLogger(__name__)

router = APIRouter(tags=["audio"])


class SpeakBody(BaseModel):
    text: str = Field(min_length=1, max_length=4000)
    voice: str = Field(default="", max_length=40)
    prepare: bool = True  # clean Markdown/URLs/symbols into speakable sentences first


@router.post("/audio/speak")
async def speak(body: SpeakBody, user: dict = Depends(current_user), ctx: RuntimeContext = Depends(get_ctx)):
    """Natural speech for the assistant. Send one sentence at a time (see /audio/prepare) for low latency playback."""
    _limiter.check(f"tts:{user['_id']}", ctx.settings.tts_rate_per_min)
    text = prepare_speech(body.text) if body.prepare else body.text
    if not text.strip():
        raise HTTPException(400, "Nothing speakable in that text")
    groq_key = getattr(await ctx.whisper_for(user), "api_key", "")  # the user's own Groq key when stored, else the server's
    try:
        audio, mime, provider = await ctx.speech.synthesize(text, body.voice, groq_key=groq_key)
    except SpeechUnavailable as exc:
        raise HTTPException(503, f"Speech is unavailable right now: {exc}")
    return Response(content=audio, media_type=mime, headers={"X-TTS-Provider": provider, "Cache-Control": "private, max-age=3600"})


@router.post("/audio/prepare")
async def prepare(body: SpeakBody, user: dict = Depends(current_user)):
    """Speech-ready text split into sentences, so a client can fetch and play them one by one."""
    text = prepare_speech(body.text) if body.prepare else body.text
    return {"text": text, "sentences": split_sentences(text)}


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
            "model": whisper_service.model,
            "provider": "groq",
        }

    except HTTPException:
        raise
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc))
    except Exception as exc:
        logger.error("Audio transcription failed: %s", exc, exc_info=True)
        raise HTTPException(status_code=500, detail=f"Audio transcription error: {exc}")
