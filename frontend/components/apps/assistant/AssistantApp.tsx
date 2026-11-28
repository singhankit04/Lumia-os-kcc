"use client";

import { Mic, SquarePen } from "lucide-react";
import { useEffect, useState } from "react";
import AgentChat, { greeting, Mark } from "@/components/chat/AgentChat";
import { useAgentSession } from "@/hooks/useAgentSession";
import { APPS } from "@/lib/apps";
import { Workspace } from "../shared/ws";

/**
 * Voice slot. The voice agent (island + useVoice) listens for this window event and starts or stops
 * capture; the Assistant does not implement voice itself. `data-voice-slot` marks the affordances.
 */
export const VOICE_TOGGLE_EVENT = "lumia:voice-toggle";
function toggleVoice() {
  window.dispatchEvent(new CustomEvent(VOICE_TOGGLE_EVENT, { detail: { source: "assistant" } }));
}

function MicSlot({ big }: { big?: boolean }) {
  return (
    <button
      type="button"
      data-voice-slot="assistant-mic"
      onClick={toggleVoice}
      aria-label="Talk to Lumia"
      title="Talk to Lumia"
      className={
        big
          ? "ws-mic grid size-[84px] place-items-center rounded-full"
          : "control mb-0.5 grid size-9 shrink-0 place-items-center rounded-full text-fg-2 hover:text-fg"
      }
    >
      <Mic size={big ? 30 : 18} strokeWidth={1.6} />
    </button>
  );
}

function Hello({ send }: { send: (t: string) => void }) {
  const [hello, setHello] = useState("");
  useEffect(() => {
    const raf = requestAnimationFrame(() => setHello(greeting()));
    return () => cancelAnimationFrame(raf);
  }, []);
  const app = APPS.assistant;
  return (
    <div className="mx-auto flex h-full max-w-[640px] flex-col justify-center px-8 pb-6">
      <div className="mb-7 opacity-80">
        <Mark size={30} />
      </div>
      <h2 className="text-[clamp(34px,6.2cqi,56px)] leading-[1.04] font-semibold tracking-[-0.035em]">
        <span className="block min-h-[1.04em] text-fg-2">{hello}</span>
        {app.emptyTitle}
      </h2>
      <div className="mt-9 flex items-center gap-5">
        <MicSlot big />
        <p className="max-w-[230px] text-[15px] leading-snug text-fg-2">
          Talk to Lumia, or type below. It remembers, searches, and opens the right app.
        </p>
      </div>
      <ul className="mt-9 space-y-0.5">
        {app.suggestions.slice(0, 4).map((t) => (
          <li key={t}>
            <button onClick={() => send(t)} className="ws-suggest block w-full rounded-xl px-0 py-1.5 text-left text-[17px] text-fg-2 hover:text-fg">
              {t}
            </button>
          </li>
        ))}
      </ul>
    </div>
  );
}

/** Lumia Assistant: one conversation, full bleed, voice first. No sidebar, almost no chrome. */
export default function AssistantApp() {
  const s = useAgentSession("assistant");
  return (
    <Workspace appId="assistant" className="ws-assistant">
      {s.messages.length > 0 && (
        <button
          onClick={s.reset}
          aria-label="New conversation"
          title="New conversation"
          className="absolute top-3 right-4 z-10 grid size-8 place-items-center rounded-full text-fg-3 transition-colors hover:bg-[var(--glass-control)] hover:text-fg"
        >
          <SquarePen size={15} strokeWidth={1.75} />
        </button>
      )}
      <AgentChat
        appId="assistant"
        variant="hero"
        composer="hero"
        placeholder="Ask, or say “OK Lumia”"
        composerLeading={<MicSlot />}
        renderEmpty={({ send }) => <Hello send={send} />}
      />
    </Workspace>
  );
}
