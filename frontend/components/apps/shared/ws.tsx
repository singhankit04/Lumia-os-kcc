"use client";

import clsx from "clsx";
import { useEffect, useState, type CSSProperties, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { APPS } from "@/lib/apps";
import type { AppId } from "@/lib/types";

/** Root of an app workspace: sets the per-app accent (focus ring, chips, art) and a size container. */
export function Workspace({ appId, className, children }: { appId: AppId; className?: string; children: ReactNode }) {
  return (
    <div
      data-ws={appId}
      className={clsx("ws @container relative h-full min-h-0 overflow-hidden", className)}
      style={{ "--ws-tone": APPS[appId].tone } as CSSProperties}
    >
      {children}
    </div>
  );
}

/**
 * Puts children in the window's title band (replacing the centered title), so each app owns its toolbar.
 * Interactive children must carry `data-nodrag` (use the `Tool` helpers below).
 */
export function WindowToolbar({ appId, children }: { appId: AppId; children: ReactNode }) {
  const [slot, setSlot] = useState<Element | null>(null);
  useEffect(() => {
    const raf = requestAnimationFrame(() => setSlot(document.querySelector(`[data-win-toolbar="${appId}"]`)));
    return () => cancelAnimationFrame(raf);
  }, [appId]);
  if (!slot) return null;
  return createPortal(
    <div data-toolbar className="flex min-w-0 flex-1 items-center gap-2">
      {children}
    </div>,
    slot,
  );
}

/** A small tone-tinted label. The tint is the app's own tone, kept low so it never reads as a wash. */
export function Chip({ children, className, title }: { children: ReactNode; className?: string; title?: string }) {
  return (
    <span title={title} className={clsx("ws-chip inline-flex h-[22px] max-w-full items-center gap-1 truncate rounded-full px-2 text-[11.5px] font-medium", className)}>
      {children}
    </span>
  );
}

/** Toolbar button: a control capsule that never starts a window drag. */
export function ToolButton({
  children,
  onClick,
  label,
  pressed,
  disabled,
  className,
  primary,
}: {
  children: ReactNode;
  onClick?: () => void;
  label: string;
  pressed?: boolean;
  disabled?: boolean;
  className?: string;
  primary?: boolean;
}) {
  return (
    <button
      data-nodrag
      onClick={onClick}
      aria-label={label}
      title={label}
      aria-pressed={pressed}
      data-selected={pressed || undefined}
      disabled={disabled}
      className={clsx(
        "pointer-events-auto flex h-7 shrink-0 items-center gap-1.5 rounded-full px-2.5 text-[12.5px] font-medium",
        primary ? "btn-primary" : "control",
        className,
      )}
    >
      {children}
    </button>
  );
}

/** Pulse that means "an agent is working here" (Lumen, by the Alive rule). */
export function AliveDot({ on, label }: { on: boolean; label?: string }) {
  return (
    <span role={on ? "status" : undefined} aria-label={on ? label ?? "Working" : undefined} className="relative grid size-3.5 place-items-center">
      {on && <span className="absolute inset-0 animate-ping rounded-full bg-[var(--accent)] opacity-40" />}
      <span className={clsx("size-1.5 rounded-full", on ? "bg-[var(--accent)]" : "bg-[var(--fg-3)]")} />
    </span>
  );
}

export function Lede({ children }: { children: ReactNode }) {
  return <p className="text-[14px] leading-relaxed text-fg-2">{children}</p>;
}
