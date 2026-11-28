"use client";

import { useVoice } from "@/hooks/useVoice";
import { island } from "./island";

/** Menu bar mic indicator: an always-on dot shown only while the microphone is live, so it is never a
 *  surprise. The notch's listening state is the primary indicator; this stays as the quiet reminder. */
export default function MicIndicator() {
  const { micLive, state } = useVoice();
  if (!micLive) return null;
  return (
    <button
      type="button"
      data-island-trigger
      aria-label={state === "listening" ? "Microphone is listening. Open voice panel" : "Microphone is on. Open voice panel"}
      title="Microphone is on"
      onClick={island.toggle}
      className="grid h-[22px] w-5 place-items-center rounded-md"
    >
      <span aria-hidden className="size-1.5 rounded-full bg-[var(--accent)]" />
    </button>
  );
}
