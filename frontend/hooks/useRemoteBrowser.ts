"use client";

import { useEffect, useSyncExternalStore } from "react";
import { island } from "@/components/island/island";
import { api, wsUrl } from "@/lib/api";

/* Remote browser: a real Chromium in the user's sandbox, streamed over one WebSocket.
   One module-level store owns the socket so the connection survives re-renders and is shared by
   every consumer. Frames never touch React state: painters subscribe with onFrame(). */

export interface RemoteTab {
  id: number;
  url: string;
  title: string;
  active: boolean;
}
export interface TabNav {
  url: string;
  title: string;
  loading: boolean;
  canBack: boolean;
  canForward: boolean;
}
export type Phase = "checking" | "stopped" | "starting" | "ready" | "reconnecting" | "error";

export interface BrowserSnapshot {
  phase: Phase;
  message: string;
  tabs: RemoteTab[];
  navs: Record<number, TabNav>;
  /** True once at least one frame arrived since the socket opened. */
  hasFrame: boolean;
  /** Frame coordinate space (page CSS pixels). */
  frameW: number;
  frameH: number;
}

export type ClientMsg =
  | { t: "goto"; url: string }
  | { t: "back" | "forward" | "reload" | "stop" }
  | { t: "mouse"; type: "move" | "down" | "up" | "wheel"; x: number; y: number; button?: "left" | "right" | "middle"; dx?: number; dy?: number }
  | { t: "key"; type: "down" | "up"; key: string; code: string; text?: string }
  | { t: "text"; text: string }
  | { t: "resize"; w: number; h: number }
  | { t: "tab"; op: "new" | "close" | "switch"; id?: number };

export interface FrameData {
  bitmap: ImageBitmap;
  w: number;
  h: number;
}

const EMPTY: BrowserSnapshot = { phase: "checking", message: "", tabs: [], navs: {}, hasFrame: false, frameW: 0, frameH: 0 };
let snap: BrowserSnapshot = EMPTY;
const listeners = new Set<() => void>();
const frameListeners = new Set<(f: FrameData) => void>();

let ws: WebSocket | null = null;
let refs = 0;
let attempt = 0;
let retryTimer: ReturnType<typeof setTimeout> | undefined;
let lastFrame: FrameData | null = null;
let lastSize: { w: number; h: number } | null = null;
let decoding = false;
let pending: { data: string; w: number; h: number } | null = null;
let generation = 0;

function set(patch: Partial<BrowserSnapshot>) {
  snap = { ...snap, ...patch };
  listeners.forEach((l) => l());
}

/* ── frames ───────────────────────────────────────────────────────────────── */

function b64ToBlob(b64: string): Blob {
  const bin = atob(b64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return new Blob([bytes], { type: "image/jpeg" });
}

/** Decode off the main path; if frames arrive faster than we decode, only the newest is kept. */
async function drain() {
  if (decoding) return;
  decoding = true;
  const gen = generation;
  try {
    while (pending) {
      const f = pending;
      pending = null;
      try {
        const bitmap = await createImageBitmap(b64ToBlob(f.data));
        if (gen !== generation) {
          bitmap.close();
          continue;
        }
        const prev = lastFrame;
        lastFrame = { bitmap, w: f.w || bitmap.width, h: f.h || bitmap.height };
        if (!snap.hasFrame || snap.frameW !== lastFrame.w || snap.frameH !== lastFrame.h) set({ hasFrame: true, frameW: lastFrame.w, frameH: lastFrame.h });
        frameListeners.forEach((fn) => fn(lastFrame!));
        // Painters draw synchronously inside fn, so the previous bitmap can be released now.
        prev?.bitmap.close();
      } catch {
        /* a corrupt frame is skipped */
      }
    }
  } finally {
    decoding = false;
  }
}

function dropFrames() {
  generation += 1;
  pending = null;
  lastFrame?.bitmap.close();
  lastFrame = null;
}

/* ── socket ───────────────────────────────────────────────────────────────── */

function send(msg: ClientMsg): boolean {
  if (ws?.readyState !== WebSocket.OPEN) return false;
  ws.send(JSON.stringify(msg));
  return true;
}

function onMessage(raw: string) {
  let m: Record<string, unknown>;
  try {
    m = JSON.parse(raw);
  } catch {
    return;
  }
  switch (m.t) {
    case "status": {
      const state = m.state;
      const message = typeof m.message === "string" ? m.message : "";
      if (state === "ready") {
        set({ phase: "ready", message });
        if (lastSize) send({ t: "resize", ...lastSize });
      } else if (state === "starting") set({ phase: "starting", message });
      else if (state === "stopped") {
        // A stopped sandbox is a calm state, not an error; no reconnecting until the user starts it.
        clearTimeout(retryTimer);
        const w = ws;
        ws = null;
        w?.close();
        dropFrames();
        set({ phase: "stopped", message, tabs: [], navs: {}, hasFrame: false });
      }
      break;
    }
    case "frame":
      if (typeof m.data === "string") {
        pending = { data: m.data, w: Number(m.w) || 0, h: Number(m.h) || 0 };
        void drain();
      }
      break;
    case "nav": {
      const id = Number(m.tab);
      if (!Number.isFinite(id)) break;
      set({
        navs: {
          ...snap.navs,
          [id]: { url: String(m.url ?? ""), title: String(m.title ?? ""), loading: !!m.loading, canBack: !!m.canBack, canForward: !!m.canForward },
        },
      });
      break;
    }
    case "tabs":
      if (Array.isArray(m.tabs)) {
        const tabs = (m.tabs as RemoteTab[]).map((t) => ({ id: Number(t.id), url: String(t.url ?? ""), title: String(t.title ?? ""), active: !!t.active }));
        const live = new Set(tabs.map((t) => t.id));
        const navs: Record<number, TabNav> = {};
        for (const k of Object.keys(snap.navs)) if (live.has(Number(k))) navs[Number(k)] = snap.navs[Number(k)];
        set({ tabs, navs });
      }
      break;
    case "expiring":
      island.notify({
        title: "Browser sleeps in 2 minutes",
        actionLabel: "Keep alive",
        onAction: () => void api.post("/api/browser/start").catch(() => {}),
        ttl: 20000,
      });
      break;
    default:
      break; // browser_action and unknown types are ignored
  }
}

function scheduleRetry() {
  attempt += 1;
  set({ phase: "reconnecting", message: "Reconnecting to your browser..." });
  retryTimer = setTimeout(() => void begin(), Math.min(15000, 600 * 2 ** Math.min(attempt, 5)));
}

function connect() {
  if (refs === 0 || ws) return;
  const sock = new WebSocket(wsUrl("/api/browser/ws"));
  ws = sock;
  sock.onopen = () => {
    attempt = 0;
    if (snap.phase === "reconnecting" || snap.phase === "checking" || snap.phase === "error") set({ phase: "starting", message: "" });
    if (lastSize) send({ t: "resize", ...lastSize });
  };
  sock.onmessage = (e) => typeof e.data === "string" && onMessage(e.data);
  sock.onclose = (ev) => {
    if (ws !== sock) return; // replaced or closed on purpose
    ws = null;
    if (refs === 0) return;
    if (ev.code >= 4400 && ev.code < 4500) {
      // Not signed in / forbidden / no such browser: retrying would only hammer the server.
      set({ phase: "error", message: ev.code === 4401 ? "Sign in again to use the browser." : ev.reason || "The browser refused the connection." });
      return;
    }
    scheduleRetry();
  };
  sock.onerror = () => {};
}

interface StatusDoc {
  state: "stopped" | "starting" | "running";
}

/** Ask the REST API first: a stopped sandbox shows a Start button instead of silently waking it. */
async function begin() {
  if (refs === 0) return;
  try {
    const s = await api.get<StatusDoc>("/api/browser/status");
    if (refs === 0) return;
    if (s.state === "stopped") {
      set({ phase: "stopped", message: "" });
      return;
    }
    connect();
  } catch {
    if (refs === 0) return;
    scheduleRetry();
  }
}

export async function startBrowser() {
  clearTimeout(retryTimer);
  attempt = 0;
  set({ phase: "starting", message: "Starting your browser..." });
  try {
    await api.post("/api/browser/start");
    connect();
  } catch (e) {
    set({ phase: "error", message: e instanceof Error ? e.message : "Could not start the browser." });
  }
}

export async function stopBrowser() {
  try {
    await api.post("/api/browser/stop");
  } catch {
    /* the socket will report the final state */
  }
}

/** Re-attempt after an error panel. */
export function retryBrowser() {
  clearTimeout(retryTimer);
  attempt = 0;
  set({ phase: "checking", message: "" });
  void begin();
}

function acquire() {
  refs += 1;
  if (refs === 1) {
    attempt = 0;
    set({ phase: "checking", message: "" });
    void begin();
  }
}

function release() {
  refs -= 1;
  if (refs > 0) return;
  clearTimeout(retryTimer);
  const w = ws;
  ws = null;
  w?.close();
  dropFrames();
  snap = EMPTY;
}

/* ── public hook ──────────────────────────────────────────────────────────── */

export const browserSend = send;

/** Tell the remote page how big the content area is (CSS pixels). Remembered and replayed on reconnect. */
export function browserResize(w: number, h: number) {
  lastSize = { w, h };
  send({ t: "resize", w, h });
}

export function onFrame(fn: (f: FrameData) => void): () => void {
  frameListeners.add(fn);
  if (lastFrame) fn(lastFrame);
  return () => {
    frameListeners.delete(fn);
  };
}

const subscribe = (cb: () => void) => {
  listeners.add(cb);
  return () => listeners.delete(cb);
};

export function useRemoteBrowser(): BrowserSnapshot {
  useEffect(() => {
    acquire();
    return release;
  }, []);
  return useSyncExternalStore(subscribe, () => snap, () => EMPTY);
}
