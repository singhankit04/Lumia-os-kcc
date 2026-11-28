"use client";

import clsx from "clsx";
import { CircleAlert, PanelRightClose, PanelRightOpen, RotateCcw } from "lucide-react";
import { useEffect, useState, type ReactNode } from "react";
import AgentChat from "@/components/chat/AgentChat";
import type { AppId } from "@/lib/types";

export function Skeleton({ className }: { className?: string }) {
  return <div aria-hidden className={clsx("animate-pulse rounded-[10px] bg-[var(--glass-control)]", className)} />;
}

export function ErrorRow({ message, onRetry }: { message: string; onRetry?: () => void }) {
  return (
    <div role="alert" className="m-3 flex items-center justify-between gap-3 rounded-[14px] bg-[var(--glass-control)] px-3.5 py-2.5 text-[13px] shadow-[inset_0_0_0_.5px_var(--edge)]">
      <span className="flex items-center gap-2 text-danger">
        <CircleAlert size={15} /> {message}
      </span>
      {onRetry && (
        <button onClick={onRetry} className="control flex items-center gap-1.5 rounded-full px-3 py-1 text-[12.5px] font-medium">
          <RotateCcw size={13} /> Retry
        </button>
      )}
    </div>
  );
}

/** A value that settles after `ms` of no changes. */
export function useDebounced<T>(value: T, ms: number): T {
  const [v, setV] = useState(value);
  useEffect(() => {
    const t = setTimeout(() => setV(value), ms);
    return () => clearTimeout(t);
  }, [value, ms]);
  return v;
}

export function formatDate(ts: number): string {
  return new Date(ts * 1000).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" });
}

export function formatSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

/** Layout: main content plus a collapsible agent chat panel on the right. */
export function WithAgent({ appId, children, defaultOpen = true }: { appId: AppId; children: ReactNode; defaultOpen?: boolean }) {
  const [open, setOpen] = useState(defaultOpen);
  return (
    <div className="flex h-full min-h-0">
      <div className="relative min-w-0 flex-1">
        {children}
        <button
          onClick={() => setOpen((o) => !o)}
          aria-label={open ? "Hide agent" : "Show agent"}
          aria-expanded={open}
          title={open ? "Hide agent" : "Show agent"}
          className="control absolute top-2.5 right-3 z-10 grid size-8 place-items-center rounded-full"
        >
          {open ? <PanelRightClose size={15} strokeWidth={1.75} /> : <PanelRightOpen size={15} strokeWidth={1.75} />}
        </button>
      </div>
      {open && (
        <aside aria-label="Agent" className="w-[320px] shrink-0 border-l border-[var(--edge)] max-[900px]:w-[260px]">
          <AgentChat appId={appId} variant="panel" />
        </aside>
      )}
    </div>
  );
}

export function EmptyState({ icon, title, body, action }: { icon: ReactNode; title: string; body: string; action?: ReactNode }) {
  return (
    <div className="mx-auto flex h-full max-w-[380px] flex-col items-center justify-center px-6 text-center">
      <div className="grid size-12 place-items-center rounded-full bg-[var(--glass-control)] text-fg-2">{icon}</div>
      <h3 className="mt-4 text-[17px] font-semibold tracking-[-0.01em]">{title}</h3>
      <p className="mt-1.5 text-[13.5px] leading-relaxed text-fg-2">{body}</p>
      {action && <div className="mt-4">{action}</div>}
    </div>
  );
}
