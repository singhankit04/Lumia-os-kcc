"use client";

import { Check, Mic, ShieldCheck } from "lucide-react";
import { useState } from "react";
import VoiceRuntime from "@/components/island/VoiceRuntime";
import { enableVoice, useVoice } from "@/hooks/useVoice";

/* Voice step. Browser speech recognition is Chrome/Edge only and the browser vendor's service
   transcribes the audio, so say that plainly and keep it opt-in. Switching on goes through the
   voice engine (hooks/useVoice). */

export default function VoiceStep() {
  const v = useVoice();
  const [asking, setAsking] = useState(false);
  const [denied, setDenied] = useState(false);
  const supported = v.supported;
  const wakeSupported = v.wakeSupported;
  const state: "idle" | "asking" | "on" | "denied" = asking ? "asking" : v.enabled ? "on" : denied ? "denied" : "idle";

  const enable = async () => {
    setAsking(true);
    setDenied(false);
    const ok = await enableVoice();
    setAsking(false);
    setDenied(!ok);
  };

  return (
    <>
      {/* The engine normally lives on the desktop; Setup runs before it mounts. */}
      <VoiceRuntime />
      <div className="mb-5">
        <h1 className="text-[26px] leading-tight font-semibold tracking-[-0.02em] max-[520px]:text-[22px]">Talk to Lumia</h1>
        <p className="mt-1.5 max-w-[46ch] text-[14px] leading-relaxed text-fg-2">
          Say <span className="font-semibold text-fg">&ldquo;OK Lumia&rdquo;</span> or press <kbd className="control rounded px-1.5 py-0.5 font-mono text-[11.5px]">{v.shortcut}</kbd> to run voice commands via Groq, Cloudflare, Google Gemini, or NVIDIA NIM.
        </p>
      </div>
      <div className="rounded-[18px] bg-[var(--glass-control)] p-4">
        <div className="flex items-center gap-3">
          <span className="grid size-10 shrink-0 place-items-center rounded-full bg-[var(--glass-selected)]">
            {state === "on" ? <Check size={18} /> : <Mic size={18} />}
          </span>
          <div className="min-w-0 flex-1">
            <div className="text-[14px] font-semibold">
              {state === "on" ? (wakeSupported ? "Listening for “OK Lumia”" : "Microphone ready") : "Microphone"}
            </div>
            <div className="text-[12.5px] text-fg-2">
              {state === "denied"
                ? "Microphone access was blocked. Allow it in your browser settings and turn voice on in Settings later."
                : state === "on"
                  ? wakeSupported
                    ? v.wakeCount > 0
                      ? "Heard you. “OK Lumia” works."
                      : "Say “OK Lumia” to test it, or use push-to-talk with Groq Whisper."
                    : `Microphone enabled. Use ${v.shortcut} to send voice commands via Groq Whisper.`
                  : "Off until you turn it on."}
            </div>
          </div>
          {state !== "on" && (
            <button onClick={() => void enable()} disabled={state === "asking" || !supported} className="btn-primary h-9 shrink-0 rounded-full px-4 text-[13px] font-semibold disabled:opacity-50">
              {state === "asking" ? "Asking…" : "Turn on"}
            </button>
          )}
        </div>
        {!wakeSupported && supported && (
          <p className="mt-3 text-[12.5px] text-fg-2">This browser has no built-in wake word recognition. Push-to-talk ({v.shortcut}) works via Groq Whisper.</p>
        )}
        {!supported && (
          <p className="mt-3 text-[12.5px] text-fg-2">Audio capture is not supported in this browser.</p>
        )}
      </div>
      <p className="mt-3 flex items-start gap-2 text-[12px] leading-relaxed text-fg-3">
        <ShieldCheck size={14} className="mt-0.5 shrink-0" />
        Chrome/Edge wake-word listening uses browser speech recognition; push-to-talk and fallback voice capture transcribe via your selected STT provider (Groq Whisper, Cloudflare ASR, Gemini, or NVIDIA NIM) in Settings.
      </p>
    </>
  );
}
