"use client";

import { useCallback, useEffect, useSyncExternalStore } from "react";
import { inboxApi } from "@/lib/api";
import { unreadCount } from "@/lib/connectors";
import type { ApprovalStatus, ElicitationDoc, InboxDoc } from "@/lib/types";

/* The Inbox lives in a module-level store so the dock badge, the Inbox panel and the chat stream all
   see one list. It polls while anything is subscribed and is refreshed at once by approval SSE events. */

const READ_KEY = "lumia.inbox.read.v1";
const POLL_MS = 20_000;
const EMPTY: InboxDoc = { approvals: [], elicitations: [], notices: [] };

interface InboxState {
  inbox: InboxDoc;
  loaded: boolean;
  error: string | null;
  readNotices: ReadonlySet<string>;
  unread: number;
}

function loadRead(): Set<string> {
  try {
    const raw = JSON.parse(localStorage.getItem(READ_KEY) ?? "[]");
    return new Set(Array.isArray(raw) ? raw.map(String) : []);
  } catch {
    return new Set();
  }
}

let state: InboxState = { inbox: EMPTY, loaded: false, error: null, readNotices: new Set(), unread: 0 };
let hydrated = false;
const listeners = new Set<() => void>();
let timer: number | undefined;
let inflight: Promise<void> | null = null;

function set(patch: Partial<InboxState>) {
  const next = { ...state, ...patch };
  next.unread = unreadCount(next.inbox, next.readNotices);
  state = next;
  listeners.forEach((l) => l());
}

/** Fetch the inbox now. Concurrent calls share one request. */
export function refreshInbox(): Promise<void> {
  inflight ??= inboxApi
    .list()
    .then((inbox) => set({ inbox, loaded: true, error: null }))
    .catch((e: unknown) => set({ loaded: true, error: e instanceof Error ? e.message : "Could not load the inbox." }))
    .finally(() => {
      inflight = null;
    });
  return inflight;
}

/** Reflect a decision before the next poll lands. */
export function markApproval(id: string, status: ApprovalStatus) {
  set({ inbox: { ...state.inbox, approvals: state.inbox.approvals.map((a) => (a.id === id ? { ...a, status } : a)) } });
}

export function markElicitation(id: string, status: ElicitationDoc["status"]) {
  set({ inbox: { ...state.inbox, elicitations: state.inbox.elicitations.map((e) => (e.id === id ? { ...e, status } : e)) } });
}

/** Marks notices read on the server (`POST /api/notifications/{id}/read`) and remembers it here until the next poll lands. */
export function markNoticesRead(ids: string[]) {
  for (const id of ids) void inboxApi.markRead(id).catch(() => undefined);
  const read = new Set(state.readNotices);
  ids.forEach((i) => read.add(i));
  try {
    localStorage.setItem(READ_KEY, JSON.stringify([...read].slice(-300)));
  } catch {
    /* storage blocked: they come back as unread next visit */
  }
  set({ readNotices: read });
}

function subscribe(cb: () => void) {
  if (!hydrated) {
    hydrated = true;
    state = { ...state, readNotices: loadRead() };
    state.unread = unreadCount(state.inbox, state.readNotices);
  }
  listeners.add(cb);
  if (listeners.size === 1) {
    void refreshInbox();
    timer = window.setInterval(() => {
      if (!document.hidden) void refreshInbox();
    }, POLL_MS);
  }
  return () => {
    listeners.delete(cb);
    if (listeners.size === 0 && timer !== undefined) {
      window.clearInterval(timer);
      timer = undefined;
    }
  };
}

export function useInbox() {
  const s = useSyncExternalStore(
    subscribe,
    () => state,
    () => state,
  );
  const refresh = useCallback(() => refreshInbox(), []);
  useEffect(() => {
    const onVisible = () => {
      if (!document.hidden) void refreshInbox();
    };
    document.addEventListener("visibilitychange", onVisible);
    return () => document.removeEventListener("visibilitychange", onVisible);
  }, []);
  return { ...s, refresh };
}
