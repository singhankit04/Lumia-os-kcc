"use client";

import { useCallback, useEffect, useSyncExternalStore } from "react";
import { ApiError, sessionsApi, streamMessage, type SessionEventDoc } from "@/lib/api";
import { resolveAppId } from "@/lib/apps";
import { handleOsCommandEvent } from "@/lib/voice/executor";
import { handleMediaEvent } from "@/components/media/media";
import type { AgentSessionState, AppId, MessagePart, StreamEvent, UIMessage } from "@/lib/types";

/* Agent sessions live in a module-level store so they outlive their windows: the user can close the
   Assistant mid-answer and it still finishes, and the dock shows activity. */

const STORAGE_KEY = "lumia.sessions.v1";
const store = new Map<string, AgentSessionState>();
const listeners = new Set<() => void>();
const aborters = new Map<string, AbortController>();
const textBuffers = new Map<string, string>();
const flushTimers = new Map<string, number>();
const uiHandlers = new Map<string, Set<(e: StreamEvent) => void>>();
let msgCounter = 0;
let launcher: ((id: AppId) => void) | null = null;

const keyOf = (appId: AppId, projectId?: string | null) => (projectId ? `${appId}:${projectId}` : appId);
const nextId = () => `m${++msgCounter}`;
const emit = () => listeners.forEach((l) => l());

function blank(appId: AppId, projectId: string | null): AgentSessionState {
  return {
    key: keyOf(appId, projectId),
    appId,
    projectId,
    sessionId: null,
    messages: [],
    status: "idle",
    error: null,
    ready: false,
    step: 0,
    activity: "",
  };
}

function entry(appId: AppId, projectId: string | null): AgentSessionState {
  const key = keyOf(appId, projectId);
  let s = store.get(key);
  if (!s) {
    s = blank(appId, projectId);
    store.set(key, s);
  }
  return s;
}

function update(key: string, patch: Partial<AgentSessionState>) {
  const cur = store.get(key);
  if (!cur) return;
  store.set(key, { ...cur, ...patch });
  emit();
}

/* ── persisted session ids ────────────────────────────────────────────────── */

function readIds(): Record<string, string> {
  try {
    return JSON.parse(localStorage.getItem(STORAGE_KEY) ?? "{}");
  } catch {
    return {};
  }
}
function writeId(key: string, id: string | null) {
  try {
    const ids = readIds();
    if (id) ids[key] = id;
    else delete ids[key];
    localStorage.setItem(STORAGE_KEY, JSON.stringify(ids));
  } catch {
    /* storage blocked: history just will not be restored */
  }
}

/** Forget everything (logout / expired session). */
export function resetAgentSessions() {
  aborters.forEach((a) => a.abort());
  aborters.clear();
  store.clear();
  textBuffers.clear();
  try {
    localStorage.removeItem(STORAGE_KEY);
  } catch {
    /* ignore */
  }
  emit();
}

/* ── history restore ──────────────────────────────────────────────────────── */

function parseArgs(a: unknown): unknown {
  if (typeof a !== "string") return a;
  try {
    return JSON.parse(a);
  } catch {
    return a;
  }
}

interface ToolCallDoc {
  id?: string;
  function?: { name?: string; arguments?: unknown };
}

/** Rebuild chat messages from the persisted event log. */
export function messagesFromEvents(events: SessionEventDoc[]): UIMessage[] {
  const out: UIMessage[] = [];
  let current: UIMessage | null = null;
  const toolParts = new Map<string, Extract<MessagePart, { type: "tool" }>>();
  for (const ev of [...events].sort((a, b) => a.seq - b.seq)) {
    const d = ev.data as Record<string, unknown>;
    if (ev.type === "user/message") {
      out.push({ id: nextId(), role: "user", parts: [{ type: "text", text: String(d.content ?? "") }] });
      current = null;
    } else if (ev.type === "assistant/message") {
      if (!current) {
        current = { id: nextId(), role: "assistant", parts: [] };
        out.push(current);
      }
      const text = String(d.content ?? "");
      if (text) current.parts.push({ type: "text", text });
      for (const tc of (d.tool_calls as ToolCallDoc[] | undefined) ?? []) {
        const part: Extract<MessagePart, { type: "tool" }> = {
          type: "tool",
          id: String(tc.id ?? ""),
          name: String(tc.function?.name ?? ""),
          args: parseArgs(tc.function?.arguments),
          status: "running",
        };
        toolParts.set(part.id, part);
        current.parts.push(part);
      }
    } else if (ev.type === "tool/result") {
      const part = toolParts.get(String(d.tool_call_id ?? ""));
      if (part) {
        part.status = d.is_error ? "error" : "done";
        part.result = String(d.result ?? "");
      }
    } else if (ev.type === "turn/end") {
      current = null;
    }
  }
  // A tool without a result in a finished log never completed.
  toolParts.forEach((p) => {
    if (p.status === "running") p.status = "error";
  });
  return out;
}

async function restore(key: string) {
  const s = store.get(key);
  if (!s || s.ready) return;
  const savedId = readIds()[key];
  if (!savedId) {
    update(key, { ready: true });
    return;
  }
  try {
    const doc = await sessionsApi.get(savedId);
    const cur = store.get(key);
    if (!cur || cur.status !== "idle" || cur.sessionId) return; // the user already started something
    update(key, { sessionId: doc.session_id, messages: messagesFromEvents(doc.events), ready: true });
  } catch {
    writeId(key, null); // expired or not ours: start fresh
    update(key, { ready: true });
  }
}

/* ── streaming ────────────────────────────────────────────────────────────── */

function mutateAssistant(key: string, fn: (parts: MessagePart[]) => MessagePart[]) {
  const s = store.get(key);
  if (!s) return;
  const msgs = s.messages.slice();
  const last = msgs[msgs.length - 1];
  if (!last || last.role !== "assistant") return;
  msgs[msgs.length - 1] = { ...last, parts: fn(last.parts) };
  store.set(key, { ...s, messages: msgs });
  emit();
}

function flushText(key: string) {
  const t = flushTimers.get(key);
  if (t !== undefined) {
    cancelAnimationFrame(t);
    flushTimers.delete(key);
  }
  const text = textBuffers.get(key);
  if (!text) return;
  textBuffers.set(key, "");
  mutateAssistant(key, (parts) => {
    const last = parts[parts.length - 1];
    if (last && last.type === "text") return [...parts.slice(0, -1), { type: "text", text: last.text + text }];
    return [...parts, { type: "text", text }];
  });
}

function queueText(key: string, text: string) {
  textBuffers.set(key, (textBuffers.get(key) ?? "") + text);
  if (!flushTimers.has(key)) flushTimers.set(key, requestAnimationFrame(() => flushText(key)));
}

function dispatchUI(key: string, ev: StreamEvent) {
  uiHandlers.get(key)?.forEach((h) => h(ev));
}

function handleEvent(key: string, ev: StreamEvent) {
  switch (ev.type) {
    case "stream_start":
      update(key, { status: "streaming", step: Number((ev as { step?: number }).step ?? 0), activity: "Thinking" });
      break;
    case "text_delta":
      queueText(key, String((ev as { text: string }).text));
      update(key, { activity: "Writing" });
      break;
    case "tool_call_start": {
      flushText(key);
      const e = ev as Extract<StreamEvent, { type: "tool_call_start" }>;
      const args = parseArgs(e.args);
      mutateAssistant(key, (parts) => [
        ...parts,
        { type: "tool", id: e.tool_call_id, name: e.name, args, status: "running" },
      ]);
      update(key, { activity: `Using ${e.name.replace(/_/g, " ")}` });
      if (e.name === "open_app" && launcher) {
        const target = resolveAppId(String((args as { app_name?: string })?.app_name ?? ""));
        if (target) launcher(target);
      }
      break;
    }
    case "tool_result": {
      const e = ev as Extract<StreamEvent, { type: "tool_result" }>;
      mutateAssistant(key, (parts) =>
        parts.map((p) =>
          p.type === "tool" && p.id === e.tool_call_id
            ? { ...p, status: e.is_error ? "error" : "done", result: e.result }
            : p,
        ),
      );
      break;
    }
    case "chart":
    case "image_generated": {
      const e = ev as { url?: string };
      if (e.url) {
        flushText(key);
        mutateAssistant(key, (parts) => [...parts, { type: "image", url: e.url!, kind: ev.type === "chart" ? "chart" : "image" }]);
      }
      dispatchUI(key, ev);
      break;
    }
    case "plan":
      flushText(key);
      mutateAssistant(key, (parts) => [...parts, { type: "plan", plan: (ev as { plan: unknown }).plan }]);
      dispatchUI(key, ev);
      break;
    case "stream_end": {
      flushText(key);
      const reason = String((ev as { reason?: string }).reason ?? "completed");
      if (reason === "max_steps") {
        mutateAssistant(key, (parts) => [...parts, { type: "text", text: "\n\n_Stopped after reaching the step limit. Ask me to continue._" }]);
      }
      update(key, reason === "error" ? { status: "error", error: "The agent hit an error. You can retry.", activity: "" } : { status: "idle", activity: "" });
      break;
    }
    case "os_command":
      // Voice / agent control of the OS: allowlisted, run by the single executor.
      handleOsCommandEvent(ev as { action?: unknown; args?: unknown });
      break;
    case "play_media":
    case "media_control":
      // Played in the user's own browser by the provider's embed (components/media).
      handleMediaEvent(ev as { type: string });
      break;
    default:
      dispatchUI(key, ev);
  }
}

async function run(key: string, text: string, retrying = false) {
  const s = store.get(key);
  if (!s || s.status === "connecting" || s.status === "streaming") return;
  const clean = text.trim();
  if (!clean) return;

  const userMsg: UIMessage = { id: nextId(), role: "user", parts: [{ type: "text", text: clean }] };
  const asstMsg: UIMessage = { id: nextId(), role: "assistant", parts: [] };
  update(key, {
    status: "connecting",
    error: null,
    activity: "Connecting",
    messages: retrying ? [...s.messages, asstMsg] : [...s.messages, userMsg, asstMsg],
  });

  const ac = new AbortController();
  aborters.set(key, ac);
  try {
    let sessionId = store.get(key)!.sessionId;
    if (!sessionId) {
      const made = await sessionsApi.create(s.appId, s.projectId);
      sessionId = made.session_id;
      writeId(key, sessionId);
      update(key, { sessionId });
    }
    for await (const ev of streamMessage(sessionId, clean, ac.signal)) handleEvent(key, ev);
    if (store.get(key)?.status === "streaming" || store.get(key)?.status === "connecting") {
      flushText(key);
      update(key, { status: "idle", activity: "" });
    }
  } catch (e) {
    flushText(key);
    if (ac.signal.aborted) {
      update(key, { status: "idle", activity: "" });
    } else {
      const msg = e instanceof ApiError ? e.message : "Could not reach Lumia.";
      // The backend forgot the session (restart): drop it so the retry creates a new one.
      if (e instanceof ApiError && e.status === 404) {
        writeId(key, null);
        update(key, { sessionId: null });
      }
      update(key, { status: "error", error: msg, activity: "" });
    }
  } finally {
    aborters.delete(key);
  }
}

/* ── public API ───────────────────────────────────────────────────────────── */

/** Used by the OS: `open_app` tool calls launch real windows. */
export function setAppLauncher(fn: ((id: AppId) => void) | null) {
  launcher = fn;
}

/** Send a message without needing the chat window mounted (Spotlight "Ask Lumia", delegation). */
export function sendAgentMessage(appId: AppId, text: string, projectId?: string | null) {
  const s = entry(appId, projectId ?? null);
  void (async () => {
    await restore(s.key);
    await run(s.key, text);
  })();
}

/** Subscribe to non-chat UI events of one session (file_changed, timeline_patch, preview_ready ...). */
export function subscribeSessionEvents(appId: AppId, projectId: string | null, fn: (e: StreamEvent) => void) {
  const key = keyOf(appId, projectId);
  let set = uiHandlers.get(key);
  if (!set) uiHandlers.set(key, (set = new Set()));
  set.add(fn);
  return () => {
    set!.delete(fn);
  };
}

/** Sessions currently working, for the dock and Control Center. */
export function useActivity(): AgentSessionState[] {
  const snap = useSyncExternalStore(
    (cb) => {
      listeners.add(cb);
      return () => listeners.delete(cb);
    },
    () => activitySnapshot(),
    () => EMPTY,
  );
  return snap;
}

const EMPTY: AgentSessionState[] = [];
let lastActivity: AgentSessionState[] = EMPTY;
function activitySnapshot(): AgentSessionState[] {
  const active = [...store.values()].filter((s) => s.status === "connecting" || s.status === "streaming");
  const same =
    active.length === lastActivity.length && active.every((s, i) => s === lastActivity[i]);
  if (!same) lastActivity = active.length ? active : EMPTY;
  return lastActivity;
}

export interface AgentSessionApi extends AgentSessionState {
  send: (text: string) => void;
  stop: () => void;
  retry: () => void;
  reset: () => void;
}

export function useAgentSession(appId: AppId, projectId: string | null = null): AgentSessionApi {
  const key = keyOf(appId, projectId);
  const state = useSyncExternalStore(
    (cb) => {
      listeners.add(cb);
      return () => listeners.delete(cb);
    },
    () => entry(appId, projectId),
    () => blankServer(appId, projectId),
  );

  useEffect(() => {
    void restore(key);
  }, [key]);

  const send = useCallback((text: string) => void run(key, text), [key]);
  const stop = useCallback(() => aborters.get(key)?.abort(), [key]);
  const retry = useCallback(() => {
    const s = store.get(key);
    if (!s) return;
    const lastUser = [...s.messages].reverse().find((m) => m.role === "user");
    const text = lastUser?.parts.find((p) => p.type === "text");
    if (!text || text.type !== "text") return;
    // Drop the failed assistant turn, then resend the same prompt.
    const msgs = s.messages.slice();
    while (msgs.length && msgs[msgs.length - 1].role === "assistant") msgs.pop();
    msgs.pop(); // the user message is re-added by run()
    update(key, { messages: msgs, status: "idle", error: null });
    void run(key, text.text);
  }, [key]);
  const reset = useCallback(() => {
    aborters.get(key)?.abort();
    writeId(key, null);
    update(key, { sessionId: null, messages: [], status: "idle", error: null, activity: "", ready: true });
  }, [key]);

  return { ...state, send, stop, retry, reset };
}

const serverBlank = new Map<string, AgentSessionState>();
function blankServer(appId: AppId, projectId: string | null): AgentSessionState {
  const key = keyOf(appId, projectId);
  let s = serverBlank.get(key);
  if (!s) serverBlank.set(key, (s = blank(appId, projectId)));
  return s;
}
