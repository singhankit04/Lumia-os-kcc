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
  const supported = v.wakeSupported;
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
          Say <span className="font-semibold text-fg">&ldquo;OK Lumia&rdquo;</span> to ask a question, open apps, change the theme or run the OS hands-free.
        </p>
      </div>
      <div className="rounded-[18px] bg-[var(--glass-control)] p-4">
        <div className="flex items-center gap-3">
          <span className="grid size-10 shrink-0 place-items-center rounded-full bg-[var(--glass-selected)]">
            {state === "on" ? <Check size={18} /> : <Mic size={18} />}
          </span>
          <div className="min-w-0 flex-1">
            <div className="text-[14px] font-semibold">{state === "on" ? "Listening for “OK Lumia”" : "Microphone"}</div>
            <div className="text-[12.5px] text-fg-2">
              {state === "denied"
                ? "Microphone access was blocked. You can allow it in the browser's site settings and turn voice on in Settings later."
                : state === "on"
                  ? v.wakeCount > 0
                    ? "Heard you. “OK Lumia” works."
                    : "Say “OK Lumia” to test it. A mic indicator stays visible whenever Lumia is listening."
                  : "Off until you turn it on."}
            </div>
          </div>
          {state !== "on" && (
            <button onClick={() => void enable()} disabled={state === "asking" || !supported} className="btn-primary h-9 shrink-0 rounded-full px-4 text-[13px] font-semibold disabled:opacity-50">
              {state === "asking" ? "Asking…" : "Turn on"}
            </button>
          )}
        </div>
        {!supported && (
          <p className="mt-3 text-[12.5px] text-fg-2">This browser has no built-in speech recognition. Use Chrome or Edge for the wake word; push-to-talk still works everywhere.</p>
        )}
      </div>
      <p className="mt-3 flex items-start gap-2 text-[12px] leading-relaxed text-fg-3">
        <ShieldCheck size={14} className="mt-0.5 shrink-0" />
        Speech is transcribed by your browser&apos;s speech service. Lumia never records audio in the background.
      </p>
    </>
  );
}
