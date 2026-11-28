"use client";

import { SquarePen } from "lucide-react";
import AgentChat from "@/components/chat/AgentChat";
import { useAgentSession } from "@/hooks/useAgentSession";
import type { AppId } from "@/lib/types";

/** A full-window agent chat (Assistant, Research, Data, Browser, Designer, Crew, Create). */
export default function ChatApp({ appId }: { appId: AppId }) {
  const s = useAgentSession(appId);
  return (
    <div className="relative h-full">
      {s.messages.length > 0 && (
        <button
          onClick={s.reset}
          aria-label="New chat"
          title="New chat"
          className="control absolute top-2.5 right-3 z-10 grid size-8 place-items-center rounded-full"
        >
          <SquarePen size={15} strokeWidth={1.75} />
        </button>
      )}
      <AgentChat appId={appId} />
    </div>
  );
}
