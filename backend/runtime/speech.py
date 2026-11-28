"""Natural text-to-speech: speech-ready text, sentence chunking, and a provider chain with caching.

Providers (tried in TTS_PROVIDERS order; a provider that fails with a quota/terms/auth error is skipped for a cooldown):
  groq        Orpheus via Groq's OpenAI-compatible /audio/speech (expressive; needs the org to accept the model terms once)
  cloudflare  Deepgram Aura (natural), then MeloTTS, via Workers AI
  openai      OpenAI-compatible /audio/speech (tts-1, gpt-4o-mini-tts, ...)
If every provider fails the endpoint answers 503 and the client falls back to a neural browser voice.
"""
from __future__ import annotations

import base64
import io
import logging
import re
import time
import wave
from collections import OrderedDict
from typing import Any, Callable, List, Optional, Tuple

import httpx

logger = logging.getLogger(__name__)

GROQ_SPEECH_URL = "https://api.groq.com/openai/v1/audio/speech"
GROQ_VOICES = ["autumn", "diana", "hannah", "austin", "daniel", "troy"]
AURA_VOICES = ["luna", "asteria", "stella", "athena", "hera", "orion", "arcas", "perseus", "angus", "orpheus", "helios", "zeus"]
OPENAI_VOICES = ["nova", "alloy", "shimmer", "echo", "fable", "onyx", "coral", "sage"]
GEMINI_TTS_VOICES = ["Kore", "Puck", "Charon", "Fenrir", "Aoede"]
MAX_CHARS = {"groq": 190, "cloudflare": 480, "google": 1200, "nvidia": 1000, "openai": 1500}  # per request, per provider
COOLDOWN_SEC = 600
CACHE_SIZE = 64


class SpeechUnavailable(RuntimeError):
    """No speech provider could produce audio."""


class ProviderError(RuntimeError):
    def __init__(self, message: str, sticky: bool = False) -> None:
        super().__init__(message)
        self.sticky = sticky  # quota / terms / auth: do not retry this provider for a while


VOICE_BLOCK = (
    "## Voice mode (overrides every formatting rule above)\n"
    "The user is talking to you out loud and your reply will be spoken by a voice, so write exactly how a warm, quick-witted "
    "person talks. Use short sentences and contractions (it's, you'll, I'd). One idea per sentence, usually two to four sentences "
    "in total unless they asked for depth. No Markdown, no lists, no headings, no code, no emoji, no URLs; say 'a link' and put "
    "anything long on screen instead. Write numbers, dates and symbols the way you would say them. Start with the answer, not a "
    "preamble. After an action, confirm it in a natural half-sentence ('Done, I've opened the editor.'). If something is "
    "ambiguous, ask one short question. Never say 'As an AI'."
)


# ── text preparation ────────────────────────────────────────────────────────

_ABBR = [
    (r"\be\.g\.", "for example"), (r"\bi\.e\.", "that is"), (r"\betc\.", "and so on"), (r"\bvs\.?(?=\s)", "versus"),
    (r"\bDr\.", "Doctor"), (r"\bMr\.", "Mister"), (r"\bMrs\.", "Missus"), (r"\bMs\.", "Miss"), (r"\bapprox\.", "approximately"),
]
_EMOJI = re.compile("[🀀-🫿☀-➿🇦-🇿" + chr(0x200D) + chr(0xFE0F) + "]")
_PROTECT = re.compile(r"\b(?:Dr|Mr|Mrs|Ms|St|vs|Jr|Sr|No|Inc|Ltd|approx)\.$|\b[A-Za-z]\.$")


def prepare_speech(text: str) -> str:
    """Turn model output (Markdown, URLs, symbols) into plain sentences a TTS voice reads naturally."""
    t = text or ""
    t = re.sub(r"```.*?```", " ", t, flags=re.S)                       # code blocks are not read aloud
    t = re.sub(r"!\[[^\]]*\]\([^)]*\)", " ", t)                        # images
    t = re.sub(r"\[([^\]]+)\]\((?:[^)]*)\)", r"\1", t)                 # links -> label
    t = re.sub(r"https?://[^\s]*[^\s.,;:!?)\]]", "a link", t)   # keep the sentence punctuation after a URL
    t = re.sub(r"`([^`]*)`", r"\1", t)
    t = re.sub(r"(?m)^\s{0,3}#{1,6}\s*(.+)$", r"\1.", t)               # headings become sentences
    t = re.sub(r"(?m)^\s*(?:[-*+•]|\d+[.)])\s+", "", t)                # list markers
    t = re.sub(r"(?m)^\s*>\s?", "", t)
    t = re.sub(r"(\*\*|__|\*|_|~~)", "", t)
    t = re.sub(r"(?m)^\s*\|.*\|\s*$", " ", t)                          # table rows are not readable aloud
    t = _EMOJI.sub("", t)
    for rx, rep in _ABBR:
        t = re.sub(rx, rep, t)
    t = re.sub(r"\$\s?(\d[\d,]*(?:\.\d+)?)", r"\1 dollars", t)
    t = re.sub(r"(\d)\s?%", r"\1 percent", t)
    t = t.replace("&", " and ").replace("→", " to ").replace("->", " to ").replace("…", "...")
    t = re.sub(r"\s*\n+\s*", ". ", t)                                  # line breaks become sentence breaks
    t = re.sub(r"([.!?:;])\s*\.(?=\s|$)", r"\1", t)                    # avoid ".." after headings and bullets
    return " ".join(t.split()).strip()


def split_sentences(text: str, max_chars: int = 240) -> List[str]:
    """Split into speakable chunks at sentence ends (not after 'Dr.', 'e.g.', decimals); long ones break at commas/spaces."""
    text = " ".join((text or "").split())
    if not text:
        return []
    pieces: List[str] = []
    start = 0
    for m in re.finditer(r"[.!?]+[\"')\]]*\s+", text):
        head = text[start:m.start() + 1]
        if _PROTECT.search(head.rstrip()) and not re.search(r"[!?]$", head):
            continue
        pieces.append(text[start:m.end()].strip())
        start = m.end()
    if start < len(text):
        pieces.append(text[start:].strip())
    out: List[str] = []
    for p in pieces:
        while len(p) > max_chars:
            cut = max(p.rfind(", ", 0, max_chars), p.rfind("; ", 0, max_chars), p.rfind(" ", 0, max_chars))
            cut = cut if cut > max_chars // 3 else max_chars
            out.append(p[:cut + (1 if p[cut:cut + 1] in ",;" else 0)].strip())
            p = p[cut + (1 if p[cut:cut + 1] in ",;" else 0):].strip()
        if p:
            out.append(p)
    merged: List[str] = []                                             # glue very short fragments onto the previous chunk
    for p in out:
        if merged and len(p) < 8 and len(merged[-1]) + len(p) + 1 <= max_chars:
            merged[-1] += " " + p
        else:
            merged.append(p)
    return merged


def concat_wav(parts: List[bytes]) -> bytes:
    """Join several WAV blobs with identical parameters into one (used when a long text is synthesized in chunks)."""
    if len(parts) == 1:
        return parts[0]
    frames, params = [], None
    for b in parts:
        with wave.open(io.BytesIO(b)) as w:
            params = params or w.getparams()
            frames.append(w.readframes(w.getnframes()))
    out = io.BytesIO()
    with wave.open(out, "wb") as w:
        w.setparams(params)
        for f in frames:
            w.writeframes(f)
    return out.getvalue()


# ── providers ───────────────────────────────────────────────────────────────

def _sticky(status: int, body: str) -> bool:
    low = body.lower()
    return status in (401, 402, 403, 429) or "terms" in low or "quota" in low or "allocation" in low or "decommission" in low


class SpeechService:
    def __init__(self, settings: Any, client: Optional[httpx.AsyncClient] = None) -> None:
        self.s = settings
        self._client = client or httpx.AsyncClient(timeout=45.0)
        self._cache: "OrderedDict[tuple, Tuple[bytes, str, str]]" = OrderedDict()
        self._cooldown: dict = {}
        self._now: Callable[[], float] = time.monotonic

    # configuration -----------------------------------------------------
    def order(self) -> List[str]:
        names = [n.strip().lower() for n in (self.s.tts_providers or "").split(",") if n.strip()]
        return [n for n in names if n in MAX_CHARS] or ["cloudflare"]

    def voices(self) -> dict:
        return {"groq": GROQ_VOICES, "cloudflare": AURA_VOICES, "openai": OPENAI_VOICES}

    def _cf_creds(self) -> Tuple[str, str]:
        acct_alt = (getattr(self.s, "cloudfare_account_id", "") or "").strip()
        tok_alt = (getattr(self.s, "cloudfare_api_key", "") or "").strip()
        if acct_alt and tok_alt and not tok_alt.startswith("your_"):
            return acct_alt, tok_alt
        acct = (getattr(self.s, "cf_account_id", "") or acct_alt).strip()
        tok = (getattr(self.s, "cf_api_token", "") or tok_alt).strip()
        return acct, tok

    def _configured(self, name: str, groq_key: str = "", google_key: str = "", nvidia_key: str = "") -> bool:
        if name == "groq":
            return bool((groq_key or self.s.groq_api_key) and not (groq_key or self.s.groq_api_key).startswith("your_"))
        if name == "cloudflare":
            acct, tok = self._cf_creds()
            return bool(acct and tok and not tok.startswith("your_"))
        if name == "google":
            k = (google_key or getattr(self.s, "google_api_key", "")).strip()
            return bool(k and not k.startswith("your_"))
        if name == "nvidia":
            k = (nvidia_key or getattr(self.s, "nvidia_api_key", "")).strip()
            return bool(k and not k.startswith("your_"))
        if name == "openai":
            k = self.s.openai_api_key
            return bool(k and not k.startswith("your_"))
        return False

    def status(self, groq_key: str = "") -> dict:
        now = self._now()
        return {n: {"configured": self._configured(n, groq_key),
                    "cooling_down": self._cooldown.get(n, 0) > now} for n in self.order()}

    # public API --------------------------------------------------------
    async def synthesize(
        self,
        text: str,
        voice: str = "",
        groq_key: str = "",
        *,
        tts_provider: str = "auto",
        tts_model: str = "auto",
        google_key: str = "",
        nvidia_key: str = "",
    ) -> Tuple[bytes, str, str]:
        """Returns (audio bytes, mime type, provider used). Raises SpeechUnavailable when every provider failed."""
        text = " ".join((text or "").split())
        if not text:
            raise ValueError("nothing to speak")
        pref = (tts_provider or "auto").strip().lower()
        pref_model = (tts_model or "auto").strip() or "auto"
        key = (pref, pref_model, tuple(self.order()), voice, text)
        hit = self._cache.get(key)
        if hit is not None:
            self._cache.move_to_end(key)
            return hit

        chain = [pref] if pref in MAX_CHARS else self.order()
        if pref == "auto":
            for extra in ("google", "nvidia"):
                if extra not in chain and self._configured(extra, groq_key, google_key, nvidia_key):
                    chain.append(extra)

        errors: List[str] = []
        for name in chain:
            if not self._configured(name, groq_key, google_key, nvidia_key):
                continue
            if pref != name and self._cooldown.get(name, 0) > self._now():
                continue
            try:
                model_override = pref_model if (pref == name and pref_model != "auto") else ""
                result = await self._run_provider(
                    name, text, voice, groq_key,
                    model_override=model_override, google_key=google_key, nvidia_key=nvidia_key,
                )
            except ProviderError as exc:
                errors.append(f"{name}: {exc}")
                if exc.sticky:
                    self._cooldown[name] = self._now() + COOLDOWN_SEC
                logger.warning("TTS provider %s failed: %s", name, exc)
                continue
            self._cache[key] = result
            while len(self._cache) > CACHE_SIZE:
                self._cache.popitem(last=False)
            return result
        raise SpeechUnavailable("; ".join(errors) or "no speech provider is configured")

    async def _run_provider(
        self,
        name: str,
        text: str,
        voice: str,
        groq_key: str,
        *,
        model_override: str = "",
        google_key: str = "",
        nvidia_key: str = "",
    ) -> Tuple[bytes, str, str]:
        chunks = split_sentences(text, MAX_CHARS[name]) or [text]
        if name == "groq":
            parts = [await self._groq(c, voice, groq_key, model_override=model_override) for c in chunks]
            return concat_wav(parts), "audio/wav", name
        if name == "cloudflare":
            if len(chunks) > 1:
                parts = [await self._cloudflare(c, voice, model_override=model_override) for c in chunks]
                return b"".join(p[0] for p in parts), parts[0][1], name
            audio, mime = await self._cloudflare(chunks[0], voice, model_override=model_override)
            return audio, mime, name
        if name == "google":
            parts = [await self._google(c, voice, google_key or getattr(self.s, "google_api_key", ""), model_override=model_override) for c in chunks]
            return concat_wav(parts), "audio/wav", name
        if name == "nvidia":
            audio = b"".join([await self._nvidia(c, voice, nvidia_key or getattr(self.s, "nvidia_api_key", ""), model_override=model_override) for c in chunks])
            return audio, "audio/mpeg", name
        audio = b"".join([await self._openai(c, voice) for c in chunks])
        return audio, "audio/mpeg", name

    # providers ---------------------------------------------------------
    async def _post(self, url: str, **kw: Any) -> httpx.Response:
        try:
            return await self._client.post(url, **kw)
        except httpx.HTTPError as exc:
            raise ProviderError(f"network error: {exc}") from exc

    async def _groq(self, text: str, voice: str, key: str, *, model_override: str = "") -> bytes:
        voice = voice if voice in GROQ_VOICES else self.s.tts_groq_voice
        r = await self._post(GROQ_SPEECH_URL, headers={"Authorization": f"Bearer {key or self.s.groq_api_key}"},
                             json={"model": model_override or self.s.tts_groq_model, "input": text, "voice": voice, "response_format": "wav"})
        if r.status_code != 200:
            raise ProviderError(f"{r.status_code} {r.text[:160]}", sticky=_sticky(r.status_code, r.text))
        return r.content

    async def _cloudflare(self, text: str, voice: str, *, model_override: str = "") -> Tuple[bytes, str]:
        errors = []
        cf_acct, cf_tok = self._cf_creds()
        voice = voice if voice in AURA_VOICES else self.s.tts_cf_voice
        candidates = ((model_override, {"text": text, "speaker": voice, "encoding": "mp3"}),) if model_override else (
            (self.s.tts_cf_model, {"text": text, "speaker": voice, "encoding": "mp3"}),
            (self.s.cf_tts_model, {"prompt": text, "lang": "en"}),
        )
        for model, payload in candidates:
            if not model:
                continue
            url = f"https://api.cloudflare.com/client/v4/accounts/{cf_acct}/ai/run/{model.lstrip('/')}"
            r = await self._post(url, json=payload, headers={"Authorization": f"Bearer {cf_tok}"})
            ctype = r.headers.get("content-type", "")
            if r.status_code == 200 and not ctype.startswith("application/json") and r.content:
                return r.content, ctype.split(";")[0] or "audio/mpeg"
            if r.status_code == 200:
                audio = (r.json().get("result") or {}).get("audio")
                if audio:
                    return base64.b64decode(audio), "audio/mpeg"
            errors.append(f"{model}: {r.status_code} {r.text[:120]}")
            if _sticky(r.status_code, r.text):
                raise ProviderError("; ".join(errors), sticky=True)
        raise ProviderError("; ".join(errors) or "no Cloudflare TTS model configured")

    async def _google(self, text: str, voice: str, key: str, *, model_override: str = "") -> bytes:
        model = model_override or "gemini-2.5-flash-preview-tts"
        vname = voice if voice in GEMINI_TTS_VOICES else "Kore"
        url = f"https://generativelanguage.googleapis.com/v1beta/models/{model}:generateContent?key={key}"
        r = await self._post(
            url,
            json={
                "contents": [{"parts": [{"text": text}]}],
                "generationConfig": {
                    "responseModalities": ["AUDIO"],
                    "speechConfig": {"voiceConfig": {"prebuiltVoiceConfig": {"voiceName": vname}}},
                },
            },
        )
        if r.status_code != 200:
            raise ProviderError(f"{r.status_code} {r.text[:160]}", sticky=_sticky(r.status_code, r.text))
        cands = r.json().get("candidates") or []
        parts = ((cands[0].get("content") or {}).get("parts") or []) if cands else []
        for p in parts:
            inline = p.get("inlineData") if isinstance(p, dict) else None
            if inline and inline.get("data"):
                raw = base64.b64decode(inline["data"])
                mime = str(inline.get("mimeType") or "")
                if "wav" in mime:
                    return raw
                # Wrap raw 24kHz 16-bit mono PCM returned by Gemini TTS into WAV
                out = io.BytesIO()
                with wave.open(out, "wb") as w:
                    w.setnchannels(1)
                    w.setsampwidth(2)
                    w.setframerate(24000)
                    w.writeframes(raw)
                return out.getvalue()
        raise ProviderError("Google TTS returned no audio bytes")

    async def _nvidia(self, text: str, voice: str, key: str, *, model_override: str = "") -> bytes:
        if not model_override:
            raise ProviderError("Select an NVIDIA TTS model in Settings -> Voice & Audio")
        r = await self._post(
            "https://integrate.api.nvidia.com/v1/audio/speech",
            headers={"Authorization": f"Bearer {key}"},
            json={"model": model_override, "input": text, "voice": voice or "default", "response_format": "mp3"},
        )
        if r.status_code != 200:
            raise ProviderError(f"{r.status_code} {r.text[:160]}", sticky=_sticky(r.status_code, r.text))
        return r.content

    async def _openai(self, text: str, voice: str) -> bytes:
        voice = voice if voice in OPENAI_VOICES else self.s.tts_openai_voice
        r = await self._post(f"{self.s.openai_base_url.rstrip('/')}/audio/speech",
                             headers={"Authorization": f"Bearer {self.s.openai_api_key}"},
                             json={"model": self.s.tts_openai_model, "input": text, "voice": voice, "response_format": "mp3"})
        if r.status_code != 200:
            raise ProviderError(f"{r.status_code} {r.text[:160]}", sticky=_sticky(r.status_code, r.text))
        return r.content

    async def aclose(self) -> None:
        await self._client.aclose()
