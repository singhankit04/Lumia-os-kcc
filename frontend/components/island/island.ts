"use client";

import { useSyncExternalStore } from "react";

/* The island's own module store: toasts (notify), a pending confirmation and the expanded panel.
   Voice state lives in hooks/useVoice.ts; DynamicIsland merges the two. */

export interface NotifyOptions {
  title: string;
  detail?: string;
  actionLabel?: string;
  onAction?: () => void;
  /** Milliseconds on screen. 0 keeps it until dismissed. Default 5000. */
  ttl?: number;
}

export interface Toast extends NotifyOptions {
  id: number;
}

export interface Confirmation {
  id: number;
  prompt: string;
  yesLabel: string;
  noLabel: string;
  onYes: () => void;
  onNo?: () => void;
}

interface IslandState {
  toasts: Toast[];
  confirm: Confirmation | null;
  open: boolean;
}

let state: IslandState = { toasts: [], confirm: null, open: false };
const SERVER: IslandState = state;
const listeners = new Set<() => void>();
const timers = new Map<number, ReturnType<typeof setTimeout>>();
let seq = 0;

function set(patch: Partial<IslandState>) {
  state = { ...state, ...patch };
  listeners.forEach((l) => l());
}

function dismiss(id: number) {
  const t = timers.get(id);
  if (t) clearTimeout(t);
  timers.delete(id);
  if (state.toasts.some((x) => x.id === id)) set({ toasts: state.toasts.filter((x) => x.id !== id) });
}

/** Imperative API for any code (sandbox expiring, render finished, ...). */
export const island = {
  /** Show a toast. Returns its id (pass to `dismiss`). */
  notify(opts: NotifyOptions): number {
    const id = ++seq;
    set({ toasts: [...state.toasts, { ...opts, id }].slice(-4) });
    const ttl = opts.ttl ?? 5000;
    if (ttl > 0) timers.set(id, setTimeout(() => dismiss(id), ttl));
    return id;
  },
  dismiss,
  /** Ask the user to confirm something risky; resolved by buttons or a spoken yes/no. */
  confirm(c: { prompt: string; yesLabel?: string; noLabel?: string; onYes: () => void; onNo?: () => void }): number {
    const id = ++seq;
    set({ confirm: { id, yesLabel: "Yes", noLabel: "No", ...c } });
    return id;
  },
  resolveConfirm(yes: boolean) {
    const c = state.confirm;
    if (!c) return false;
    set({ confirm: null });
    (yes ? c.onYes : c.onNo)?.();
    return true;
  },
  open: () => set({ open: true }),
  close: () => set({ open: false }),
  toggle: () => set({ open: !state.open }),
  get: () => state,
};

export function useIsland(): IslandState {
  return useSyncExternalStore(
    (cb) => {
      listeners.add(cb);
      return () => listeners.delete(cb);
    },
    () => state,
    () => SERVER,
  );
}

// Dev-only handle so headless tests can raise toasts without importing the module.
if (process.env.NODE_ENV !== "production" && typeof window !== "undefined") {
  (window as unknown as { __island?: typeof island }).__island = island;
}
