"use client";

import { Eraser, ScrollText } from "lucide-react";
import { useEffect, useRef } from "react";

/** Command output from the toolbar runner and the agent's terminal activity. */
export default function OutputPanel({ text, onClear }: { text: string; onClear: () => void }) {
  const ref = useRef<HTMLPreElement>(null);
  useEffect(() => {
    const el = ref.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [text]);

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="flex h-7 shrink-0 items-center justify-between px-3">
        <span className="text-[11.5px] text-fg-2">Output</span>
        <button
          onClick={onClear}
          disabled={!text}
          aria-label="Clear output"
          title="Clear"
          className="grid size-6 place-items-center rounded-md text-fg-2 hover:bg-[var(--glass-control)] hover:text-fg disabled:opacity-40"
        >
          <Eraser size={12} />
        </button>
      </div>
      {text ? (
        <pre ref={ref} className="min-h-0 flex-1 overflow-auto px-3 pb-2 font-mono text-[12px] leading-[1.45] whitespace-pre-wrap" role="log" aria-live="polite">
          {text}
        </pre>
      ) : (
        <div className="grid flex-1 place-items-center px-6 text-center">
          <div>
            <ScrollText size={24} strokeWidth={1.4} className="mx-auto text-fg-3" />
            <p className="mt-2 text-[12.5px] text-fg-2">Output from commands you run here, and from the agent, shows up in this tab.</p>
          </div>
        </div>
      )}
    </div>
  );
}
