"use client";

import { LoaderCircle, Play } from "lucide-react";
import type { useSandbox } from "./useSandbox";

type Sandbox = ReturnType<typeof useSandbox>;

const mmss = (s: number) => `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;

/** Chip for the toolbar: whether the sandbox is up. */
export function SandboxChip({ sb }: { sb: Sandbox }) {
  if (!sb.status) return null;
  return (
    <span className="flex items-center gap-1 text-[11.5px] text-fg-2" title={sb.running ? "The sandbox stops after 15 idle minutes. Your files are kept." : "The sandbox is stopped. Your files are saved."}>
      <span className={sb.running ? "size-1.5 rounded-full bg-[var(--accent)]" : "size-1.5 rounded-full bg-[var(--fg-3)]"} />
      {sb.running ? "Sandbox" : "Sandbox stopped"}
    </span>
  );
}

/** Banner under the toolbar when the sandbox is stopped or about to stop. */
export function SandboxBanner({ sb }: { sb: Sandbox }) {
  if (!sb.status) return null;
  const stopped = !sb.running;
  if (!stopped && !sb.warning) return null;
  return (
    <div role="status" className="flex shrink-0 flex-wrap items-center gap-x-3 gap-y-1 border-b border-[var(--edge)] bg-[var(--glass-control)] px-3.5 py-2 text-[12.5px]">
      <span className="min-w-0 flex-1 text-fg-2">
        {stopped
          ? "The sandbox is stopped after being idle. Your files are saved and the editor is read-only. Start it to run, edit or use the terminal."
          : `The sandbox stops in ${sb.remaining !== null ? mmss(sb.remaining) : "about 2 minutes"} unless you keep working.`}
      </span>
      {sb.error && <span className="text-danger">{sb.error}</span>}
      <button onClick={() => void sb.start()} disabled={sb.busy} className="btn-primary flex h-7 items-center gap-1.5 rounded-full px-3.5 text-[12px] font-semibold disabled:opacity-60">
        {sb.busy ? <LoaderCircle size={12} className="animate-spin" /> : stopped ? <Play size={10} fill="currentColor" /> : null}
        {stopped ? "Start sandbox" : "Keep alive"}
      </button>
    </div>
  );
}
