"use client";

/**
 * Voice engine (module store, like useAgentSession). One pipeline for the wake word
 * ("OK Lumia" / "Hey Lumia") and push-to-talk (Alt+Space or the island): capture until a pause,
 * run the local grammar, else ask the hidden "voice" agent session, then speak the reply.
 *
 * The mic is OFF until the user enables it (prefs.voiceEnabled via enableVoice()). Push-to-talk is an
 * explicit one-shot and works without enabling the always-listening wake loop. The menu bar shows a
 * mic indicator whenever `micLive` is true.
 */

import { useEffect, useSyncExternalStore } from "react";
import { island } from "@/components/island/island";
import { handleMediaEvent, media } from "@/components/media/media";
import { api } from "@/lib/api";
import { askVoiceAgent } from "@/lib/voice/agent";
import { createSpeaker, type Speaker } from "@/lib/voice/speaker";
import { extractWake, parseCommand, parseYesNo, type VoiceCommand } from "@/lib/voice/commands";
import {
  APP_CATALOG,
  composerFocused,
  dictate,
  executeOsCommand,
  sendComposer,
  toOsCommand,
  type ExecResult,
} from "@/lib/voice/executor";
import type { Prefs } from "@/lib/types";

/* ── Types ────────────────────────────────────────────────────────────────── */

export type VoicePhase = "off" | "idle" | "listening" | "thinking" | "acting" | "speaking";

export interface VoiceState {
  state: VoicePhase;
  enabled: boolean;
  /** Any way to hear the user (SpeechRecognition or MediaRecorder + the transcribe endpoint). */
  supported: boolean;
  /** Browser SpeechRecognition exists: the wake word can work. */
  wakeSupported: boolean;
  /** Prefer Groq Whisper (/api/audio/transcribe) for push-to-talk commands. */
  useWhisper: boolean;
  /** The wake loop is running right now. */
  wakeActive: boolean;
  /** The microphone is open (wake loop or a capture). Drives the menu bar indicator. */
  micLive: boolean;
  /** Live words of the command being captured. */
  transcript: string;
  lastHeard: string;
  lastReply: string;
  /** What the island shows while acting/thinking ("Opening IDE"). */
  label: string;
  /** The last action failed (island tints the label). */
  failed: boolean;
  /** 0..1 mic level, throttled (the island draws from the analyser directly). */
  level: number;
  replies: boolean;
  shortcut: string;
  permission: "unknown" | "granted" | "denied";
  error: string | null;
  /** Increments each time the wake word is heard (Setup's "say OK Lumia" test). */
  wakeCount: number;
}

interface Cfg {
  enabled: boolean;
  wake: boolean;
  replies: boolean;
  lang?: string;
  voiceName?: string;
  ttsVoice?: string;
  shortcut: string;
  useWhisper: boolean;
}

interface SRResultEvent {
  results: ArrayLike<ArrayLike<{ transcript: string }>>;
}
interface SRInstance {
  continuous: boolean;
  interimResults: boolean;
  lang: string;
  onstart: (() => void) | null;
  onresult: ((e: SRResultEvent) => void) | null;
  onerror: ((e: { error: string }) => void) | null;
  onend: (() => void) | null;
  start(): void;
  abort(): void;
}
type SRCtor = new () => SRInstance;

/* ── Store ────────────────────────────────────────────────────────────────── */

const INITIAL: VoiceState = {
  state: "off",
  enabled: false,
  supported: false,
  wakeSupported: false,
  useWhisper: false,
  wakeActive: false,
  micLive: false,
  transcript: "",
  lastHeard: "",
  lastReply: "",
  label: "",
  failed: false,
  level: 0,
  replies: true,
  shortcut: "Alt+Space",
  permission: "unknown",
  error: null,
  wakeCount: 0,
};

let st: VoiceState = INITIAL;
const listeners = new Set<() => void>();
function set(patch: Partial<VoiceState>) {
  let changed = false;
  for (const k of Object.keys(patch) as (keyof VoiceState)[]) if (st[k] !== patch[k]) changed = true;
  if (!changed) return;
  st = { ...st, ...patch };
  listeners.forEach((l) => l());
}

let cfg: Cfg = { enabled: false, wake: true, replies: true, shortcut: "Alt+Space", useWhisper: false };
let prefSink: ((p: Partial<Prefs>) => void) | null = null;
let pendingPrefs: Partial<Prefs> | null = null;
let attached = 0;
let inited = false;

const PAUSE_MS = 1200;
const NO_SPEECH_MS = 6000;

/* engine state */
let rec: SRInstance | null = null;
let restartTimer: ReturnType<typeof setTimeout> | undefined;
let backoff = 0;
let startedAt = 0;
let srBroken = false;
let loopBlocked = false;
let armed = false;
let captureKind: "wake" | "push" | null = null;
let cmdText = "";
let pauseTimer: ReturnType<typeof setTimeout> | undefined;
let speaking = false;
let listenAfterSpeech = false;
let actingTimer: ReturnType<typeof setTimeout> | undefined;
let agentAbort: AbortController | null = null;

let stream: MediaStream | null = null;
let streamPending: Promise<MediaStream | null> | null = null;
let actx: AudioContext | null = null;
let analyser: AnalyserNode | null = null;
let levelTimer: ReturnType<typeof setInterval> | undefined;

let recorder: MediaRecorder | null = null;
let recChunks: Blob[] = [];
let recWatch: ReturnType<typeof setInterval> | undefined;

function srCtor(): SRCtor | null {
  if (typeof window === "undefined") return null;
  const w = window as unknown as { SpeechRecognition?: SRCtor; webkitSpeechRecognition?: SRCtor };
  return w.SpeechRecognition ?? w.webkitSpeechRecognition ?? null;
}
function recorderSupported() {
  return typeof window !== "undefined" && typeof MediaRecorder !== "undefined" && !!navigator.mediaDevices?.getUserMedia;
}
function wantWakeLoop() {
  return attached > 0 && cfg.enabled && cfg.wake && !!srCtor() && !srBroken && !loopBlocked;
}

/** Recompute derived flags (micLive, phase floor). */
function refresh() {
  const capturing = armed || recorder !== null;
  const wakeActive = wantWakeLoop();
  const micLive = wakeActive || capturing || stream !== null;
  const patch: Partial<VoiceState> = {
    wakeActive,
    micLive,
    enabled: cfg.enabled,
    replies: cfg.replies,
    shortcut: cfg.shortcut,
    useWhisper: cfg.useWhisper,
  };
  if (st.state === "off" && (cfg.enabled || capturing)) patch.state = "idle";
  if (st.state === "idle" && !cfg.enabled && !capturing) patch.state = "off";
  set(patch);
}

function floor(): VoicePhase {
  return cfg.enabled ? "idle" : "off";
}

/* ── Audio level + analyser ───────────────────────────────────────────────── */

export function getAnalyser(): AnalyserNode | null {
  return analyser;
}

async function ensureStream(): Promise<MediaStream | null> {
  if (stream) return stream;
  if (streamPending) return streamPending;
  if (typeof navigator === "undefined" || !navigator.mediaDevices?.getUserMedia) return null;
  streamPending = (async () => {
    try {
      const s = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true } });
      stream = s;
      try {
        const AC = window.AudioContext ?? (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
        actx = new AC();
        analyser = actx.createAnalyser();
        analyser.fftSize = 256;
        analyser.smoothingTimeConstant = 0.7;
        actx.createMediaStreamSource(s).connect(analyser);
        const buf = new Uint8Array(analyser.fftSize);
        levelTimer = setInterval(() => {
          if (!analyser) return;
          analyser.getByteTimeDomainData(buf);
          let sum = 0;
          for (const v of buf) sum += ((v - 128) / 128) ** 2;
          const lvl = Math.min(1, Math.sqrt(sum / buf.length) * 4);
          if (Math.abs(lvl - st.level) > 0.04) set({ level: lvl });
        }, 120);
      } catch {
        /* no analyser: the island falls back to a calm line */
      }
      set({ permission: "granted" });
      refresh();
      return s;
    } catch (e) {
      const name = (e as { name?: string })?.name;
      if (name === "NotAllowedError" || name === "SecurityError") set({ permission: "denied", error: "Microphone permission was denied." });
      else set({ error: "No microphone found." });
      return null;
    } finally {
      streamPending = null;
    }
  })();
  return streamPending;
}

function closeStream() {
  if (levelTimer) clearInterval(levelTimer);
  levelTimer = undefined;
  stream?.getTracks().forEach((t) => t.stop());
  stream = null;
  analyser = null;
  void actx?.close().catch(() => {});
  actx = null;
  set({ level: 0 });
  refresh();
}

/* ── Speech recognition loop ──────────────────────────────────────────────── */

function abortRec() {
  if (restartTimer) clearTimeout(restartTimer);
  restartTimer = undefined;
  const r = rec;
  rec = null;
  if (r) {
    try {
      r.abort();
    } catch {
      /* already stopped */
    }
  }
}

function langTag(): string {
  return cfg.lang || (typeof navigator !== "undefined" ? navigator.language : "") || "en-US";
}

function startRec() {
  const Ctor = srCtor();
  if (!Ctor || rec) return;
  const inst = new Ctor();
  inst.continuous = true;
  inst.interimResults = true;
  inst.lang = langTag();
  inst.onstart = () => {
    if (rec === inst) startedAt = Date.now();
  };
  inst.onresult = (e) => {
    if (rec === inst) onResult(e);
  };
  inst.onerror = (e) => {
    if (rec !== inst) return;
    switch (e.error) {
      case "not-allowed":
      case "service-not-allowed":
        loopBlocked = true;
        set({ permission: "denied", error: "Microphone permission was denied." });
        endCapture();
        break;
      case "network":
        if (++backoff >= 3) {
          srBroken = true;
          set({ error: "The speech service is unreachable. Hold the push-to-talk key to dictate instead." });
        }
        break;
      case "audio-capture":
        set({ error: "No microphone found." });
        loopBlocked = true;
        break;
      default:
        break; // no-speech / aborted: normal
    }
  };
  inst.onend = () => {
    if (rec !== inst) return;
    rec = null;
    if (Date.now() - startedAt < 1000) backoff++;
    else if (backoff > 0 && backoff < 3) backoff = 0;
    refresh();
    if (wantWakeLoop() || (armed && captureKind === "push" && srCtor() && !srBroken)) {
      const delay = Math.min(150 * 2 ** Math.min(backoff, 6), 8000);
      restartTimer = setTimeout(() => {
        restartTimer = undefined;
        if (wantWakeLoop() || armed) startRec();
      }, delay);
    }
  };
  rec = inst;
  try {
    inst.start();
  } catch {
    rec = null;
  }
  refresh();
}

function onResult(e: SRResultEvent) {
  if (speaking) return; // do not hear our own voice
  const parts: string[] = [];
  for (let i = 0; i < e.results.length; i++) parts.push(e.results[i][0]?.transcript ?? "");
  const text = parts.join(" ").replace(/\s+/g, " ").trim();
  backoff = 0;
  if (armed && captureKind === "push") {
    cmdText = text;
    set({ transcript: text });
    armPause();
    return;
  }
  const w = extractWake(text);
  if (!armed) {
    if (!w.matched) return; // ordinary speech is never stored or shown
    armed = true;
    captureKind = "wake";
    cancelSpeech();
    set({ state: "listening", wakeCount: st.wakeCount + 1, error: null, failed: false });
    void ensureStream();
    refresh();
  }
  cmdText = w.rest;
  set({ transcript: w.rest });
  armPause();
}

function armPause() {
  if (pauseTimer) clearTimeout(pauseTimer);
  pauseTimer = setTimeout(() => {
    if (cmdText.trim()) finalize();
    else cancelCapture();
  }, cmdText.trim() ? PAUSE_MS : NO_SPEECH_MS);
}

/** Close the current capture without dispatching anything. */
function endCapture() {
  if (pauseTimer) clearTimeout(pauseTimer);
  pauseTimer = undefined;
  const wasArmed = armed;
  armed = false;
  captureKind = null;
  cmdText = "";
  stopRecorder(false);
  if (wasArmed) abortRec(); // the loop restarts itself with a clean transcript when wanted
  if (wasArmed && wantWakeLoop()) {
    restartTimer = setTimeout(() => {
      restartTimer = undefined;
      startRec();
    }, 80);
  }
  if (stream) closeStream();
  set({ transcript: "" });
  refresh();
}

function cancelCapture() {
  endCapture();
  if (st.state === "listening") set({ state: floor() });
}

function finalize() {
  const text = cmdText.trim();
  endCapture();
  if (text) void dispatch(text);
  else if (st.state === "listening") set({ state: floor() });
}

/* ── Push-to-talk and the MediaRecorder fallback ─────────────────────────── */

export function pushToTalk() {
  if (typeof window === "undefined") return;
  init();
  if (armed || recorder) {
    // second press: submit what we have
    if (recorder) stopRecorder(true);
    else finalize();
    return;
  }
  cancelSpeech();
  set({ error: null, failed: false, state: "listening", transcript: "" });
  armed = true;
  captureKind = "push";
  cmdText = "";
  if ((cfg.useWhisper && recorderSupported()) || !srCtor() || srBroken) {
    if (recorderSupported()) {
      void startRecorder();
    } else {
      armed = false;
      captureKind = null;
      set({ state: floor(), error: "This browser cannot capture speech." });
    }
  } else if (srCtor() && !srBroken) {
    void ensureStream();
    abortRec();
    startRec();
    armPause();
  } else {
    armed = false;
    captureKind = null;
    set({ state: floor(), error: "This browser cannot capture speech." });
  }
  refresh();
}

async function startRecorder() {
  const s = await ensureStream();
  if (!s || !armed) {
    endCapture();
    set({ state: floor() });
    return;
  }
  recChunks = [];
  let mr: MediaRecorder;
  try {
    mr = new MediaRecorder(s);
  } catch {
    endCapture();
    set({ state: floor(), error: "Recording is not supported here." });
    return;
  }
  recorder = mr;
  mr.ondataavailable = (ev) => ev.data.size && recChunks.push(ev.data);
  mr.onstop = () => void uploadRecording(mr);
  mr.start();
  refresh();
  const t0 = Date.now();
  let heard = false;
  let lastLoud = t0;
  recWatch = setInterval(() => {
    const now = Date.now();
    if (st.level > 0.06) {
      heard = true;
      lastLoud = now;
    }
    if ((heard && now - lastLoud > PAUSE_MS) || now - t0 > 20000) stopRecorder(true);
    else if (!heard && now - t0 > NO_SPEECH_MS) stopRecorder(false);
  }, 100);
}

let discardRecording = false;
function stopRecorder(upload: boolean) {
  if (recWatch) clearInterval(recWatch);
  recWatch = undefined;
  const mr = recorder;
  if (!mr) return;
  discardRecording = !upload;
  recorder = null;
  armed = false;
  captureKind = null;
  if (mr.state !== "inactive") mr.stop();
  if (upload) set({ state: "thinking", label: "Transcribing", failed: false, transcript: "" });
  else set({ state: floor(), transcript: "" });
}

async function uploadRecording(mr: MediaRecorder) {
  const blob = new Blob(recChunks, { type: mr.mimeType || "audio/webm" });
  recChunks = [];
  const discard = discardRecording;
  discardRecording = false;
  if (stream) closeStream();
  refresh();
  if (discard || blob.size < 800) return;
  try {
    const form = new FormData();
    form.append("file", blob, `speech.${blob.type.includes("ogg") ? "ogg" : blob.type.includes("mp4") ? "m4a" : "webm"}`);
    const lang = langTag().split("-")[0];
    const res = await api.post<{ text?: string }>(`/api/audio/transcribe?language=${encodeURIComponent(lang)}`, form);
    const text = (res.text ?? "").trim();
    if (!text) {
      fail("I did not catch that");
      return;
    }
    void dispatch(text);
  } catch (e) {
    fail(e instanceof Error && e.message ? e.message : "Transcription failed");
  }
}

/* ── Speaking ─────────────────────────────────────────────────────────────── */

let player: Speaker | null = null;

function finishSpeaking() {
  if (!speaking) return;
  speaking = false;
  if (st.state === "speaking") set({ state: floor() });
  if (listenAfterSpeech) {
    const still = !!island.get().confirm;
    listenAfterSpeech = false;
    if (still) pushToTalk();
  }
}

/** A speaker wired to the island: audio starts -> "speaking"; queue drained -> back to the resting state. */
function newSpeaker(): Speaker {
  player?.cancel();
  const sp = createSpeaker({
    lang: langTag(),
    voiceName: cfg.voiceName,
    ttsVoice: cfg.ttsVoice,
    onStart: () => {
      speaking = true;
      set({ state: "speaking", label: "" });
    },
    onEnd: (played) => {
      if (player === sp) player = null;
      if (played) finishSpeaking();
      else if (st.state === "thinking") acting("Done", true, 1400);
      else set({ state: floor() });
    },
  });
  player = sp;
  return sp;
}

function cancelSpeech() {
  listenAfterSpeech = false;
  player?.cancel();
  player = null;
  if (speaking) {
    speaking = false;
    if (st.state === "speaking") set({ state: floor() });
  }
}

function speak(text: string) {
  if (!cfg.replies || !text || typeof window === "undefined") {
    set({ state: floor() });
    return;
  }
  const sp = newSpeaker();
  sp.push(text);
  sp.finish();
}

/* ── Dispatch ─────────────────────────────────────────────────────────────── */

function acting(label: string, ok = true, ms = 1800) {
  if (actingTimer) clearTimeout(actingTimer);
  set({ state: "acting", label, failed: !ok });
  actingTimer = setTimeout(() => {
    if (st.state === "acting") set({ state: floor(), label: "", failed: false });
  }, ms);
}

function fail(message: string) {
  set({ error: message });
  acting(message, false, 2600);
}

function stopAll() {
  agentAbort?.abort();
  agentAbort = null;
  cancelSpeech();
  if (armed || recorder) endCapture();
  if (island.get().confirm) island.resolveConfirm(false);
  if (actingTimer) clearTimeout(actingTimer);
  set({ state: floor(), label: "", failed: false, transcript: "" });
}

function askConfirm(res: ExecResult) {
  if (!res.confirm) return;
  const { prompt, run } = res.confirm;
  island.confirm({
    prompt,
    onYes: () => {
      const r = run();
      acting(r.say, r.ok);
    },
    onNo: () => acting("Cancelled"),
  });
  set({ state: floor(), label: "" });
  if (cfg.replies && "speechSynthesis" in window) {
    listenAfterSpeech = cfg.enabled;
    speak(prompt);
  } else if (cfg.enabled) {
    pushToTalk();
  }
}

function runLocal(cmd: VoiceCommand, text: string, wasBusy: boolean) {
  switch (cmd.kind) {
    case "stop":
      stopAll();
      // A bare "stop" while Lumia was quiet means the music.
      if (!wasBusy && media.get().item) {
        media.control("stop");
        acting("Stopped");
      }
      return;
    case "media": {
      if (media.get().item) {
        const r = handleMediaEvent({ type: "media_control", action: cmd.action });
        if (r) acting(r.say, r.ok, 1400);
      } else if (cmd.action === "stop") {
        stopAll();
      } else {
        // "play" / "next" with nothing loaded: let the assistant work out what to play.
        void askAgent(text);
      }
      return;
    }
    case "send": {
      const r = sendComposer();
      acting(r.say, r.ok);
      return;
    }
    case "dictate": {
      const r = dictate(cmd.text);
      acting(r.say, r.ok);
      return;
    }
    case "nav":
      window.dispatchEvent(new CustomEvent("lumia:voice-nav", { detail: { action: cmd.action } }));
      acting(cmd.action === "back" ? "Going back" : cmd.action === "forward" ? "Going forward" : "Reloading");
      return;
    case "os": {
      const oc = toOsCommand(cmd);
      if (!oc) return;
      const res = executeOsCommand(oc);
      if (res.confirm) askConfirm(res);
      else acting(res.say, res.ok);
    }
  }
}

function toolLabel(name: string): string {
  const n = name.replace(/_/g, " ").trim();
  return n ? `Using ${n}` : "Working";
}

async function askAgent(text: string) {
  agentAbort?.abort();
  const ac = new AbortController();
  agentAbort = ac;
  set({ state: "thinking", label: "Thinking", failed: false });
  const sp = cfg.replies ? newSpeaker() : null;
  try {
    const reply = await askVoiceAgent(text, ac.signal, {
      onTool: (n) => !ac.signal.aborted && !speaking && set({ state: "acting", label: toolLabel(n) }),
      onAction: (say) => !ac.signal.aborted && !speaking && set({ state: "acting", label: say }),
      onDelta: (d) => sp?.push(d),
    });
    if (ac.signal.aborted) return;
    set({ lastReply: reply.trim().slice(0, 800) });
    if (/^\s*⚠|api error|traceback/i.test(reply)) {
      sp?.cancel();
      if (cfg.replies) speak("Sorry, something went wrong on my side.");
      else acting("Done", true, 1400);
    } else if (sp) sp.finish();
    else acting("Done", true, 1400);
  } catch (e) {
    sp?.cancel();
    if (ac.signal.aborted) return;
    fail(e instanceof Error && e.message ? e.message : "Could not reach Lumia");
  } finally {
    if (agentAbort === ac) agentAbort = null;
  }
}

/** The one pipeline every command takes: wake word, push-to-talk, island text field. */
export async function dispatch(raw: string) {
  const text = raw.trim();
  if (!text) return;
  const wasBusy = !!agentAbort || speaking;
  cancelSpeech();
  set({ lastHeard: text, lastReply: "", transcript: "", state: "thinking", label: "", failed: false, error: null });
  if (island.get().confirm) {
    const yn = parseYesNo(text);
    island.resolveConfirm(yn === true);
    if (yn !== null) return;
  }
  const cmd = parseCommand(text, APP_CATALOG);
  if (cmd) {
    runLocal(cmd, text, wasBusy);
    return;
  }
  if (composerFocused()) {
    const r = dictate(text);
    acting(r.say, r.ok);
    return;
  }
  await askAgent(text);
}

/* ── Shortcut ─────────────────────────────────────────────────────────────── */

function matchesShortcut(e: KeyboardEvent, spec: string): boolean {
  const parts = spec.split("+").map((p) => p.trim().toLowerCase());
  const key = parts[parts.length - 1];
  const mods = new Set(parts.slice(0, -1));
  if (mods.has("alt") !== e.altKey || mods.has("ctrl") !== e.ctrlKey || mods.has("shift") !== e.shiftKey || (mods.has("meta") || mods.has("cmd")) !== e.metaKey) return false;
  const code = key === "space" ? "space" : /^[a-z]$/.test(key) ? `key${key}` : /^\d$/.test(key) ? `digit${key}` : key;
  return e.code.toLowerCase() === code;
}

function onKeyDown(e: KeyboardEvent) {
  if (e.key === "Escape" && (armed || recorder)) {
    cancelCapture();
    return;
  }
  if (e.repeat || !matchesShortcut(e, cfg.shortcut)) return;
  e.preventDefault();
  pushToTalk();
}

/* ── Lifecycle / config ───────────────────────────────────────────────────── */

function init() {
  if (inited || typeof window === "undefined") return;
  inited = true;
  set({ supported: !!srCtor() || recorderSupported(), wakeSupported: !!srCtor() });
  window.addEventListener("keydown", onKeyDown, true);
  if (process.env.NODE_ENV !== "production") (window as unknown as { __voice?: unknown }).__voice = { speak: (t: string) => speak(t), dispatch };
  window.speechSynthesis?.getVoices();
}

function reconcile() {
  if (!inited) return;
  refresh();
  if (wantWakeLoop()) {
    if (!rec && !restartTimer && !(armed && captureKind === "push")) startRec();
  } else if (rec && !armed) {
    abortRec();
  }
  if (!cfg.enabled && !armed && !recorder && st.state !== "off" && st.state !== "speaking" && st.state !== "thinking" && st.state !== "acting") set({ state: "off" });
  refresh();
}

/** Called by <VoiceRuntime/> whenever prefs change. */
export function voiceConfigure(next: Partial<Cfg>, sink?: (p: Partial<Prefs>) => void) {
  init();
  if (sink && sink !== prefSink) {
    prefSink = sink;
    if (pendingPrefs) {
      sink(pendingPrefs);
      pendingPrefs = null;
    }
  }
  const was = cfg.enabled;
  cfg = { ...cfg, ...next };
  if (!was && cfg.enabled) {
    loopBlocked = false;
    srBroken = false;
    backoff = 0;
  }
  if (was && !cfg.enabled) stopAll();
  reconcile();
}

/** Mount-count for the runtime component; the last unmount silences the mic (logout). */
export function attachVoiceRuntime(): () => void {
  init();
  attached++;
  reconcile();
  return () => {
    attached--;
    if (attached <= 0) {
      attached = 0;
      stopAll();
      abortRec();
      closeStream();
      refresh();
    }
  };
}

function writePrefs(p: Partial<Prefs>) {
  if (prefSink) prefSink(p);
  else pendingPrefs = { ...pendingPrefs, ...p };
}

/** Ask for mic permission (call from a click), then turn the wake loop on. Resolves to success. */
export async function enableVoice(): Promise<boolean> {
  init();
  loopBlocked = false;
  srBroken = false;
  set({ error: null });
  // A throwaway grant: lets the browser persist the permission for this origin.
  try {
    if (navigator.mediaDevices?.getUserMedia) {
      const s = await navigator.mediaDevices.getUserMedia({ audio: true });
      s.getTracks().forEach((t) => t.stop());
    }
    set({ permission: "granted" });
  } catch (e) {
    const name = (e as { name?: string })?.name;
    if (name === "NotAllowedError" || name === "SecurityError") {
      set({ permission: "denied", error: "Microphone permission was denied." });
      return false;
    }
    // No device but SpeechRecognition may still work; keep going.
  }
  cfg = { ...cfg, enabled: true };
  writePrefs({ voiceEnabled: true });
  reconcile();
  return true;
}

export function disableVoice() {
  cfg = { ...cfg, enabled: false };
  writePrefs({ voiceEnabled: false });
  stopAll();
  abortRec();
  closeStream();
  reconcile();
}

export function setVoiceReplies(on: boolean) {
  cfg = { ...cfg, replies: on };
  if (!on) cancelSpeech();
  writePrefs({ voiceReplies: on });
  refresh();
}

export function setWakeWord(on: boolean) {
  cfg = { ...cfg, wake: on };
  writePrefs({ voiceWake: on });
  reconcile();
}

/** Speak arbitrary text (Setup's voice test). */
export function speakText(text: string) {
  init();
  speak(text);
}

/* ── Hook ─────────────────────────────────────────────────────────────────── */

export interface VoiceApi extends VoiceState {
  enable: typeof enableVoice;
  disable: typeof disableVoice;
  /** Start / submit push-to-talk. */
  pushToTalk: typeof pushToTalk;
  /** Run a typed prompt through the same pipeline as speech. */
  submitText: (text: string) => void;
  stop: () => void;
  setReplies: typeof setVoiceReplies;
  setWake: typeof setWakeWord;
  speak: typeof speakText;
  getAnalyser: typeof getAnalyser;
}

const api_: Omit<VoiceApi, keyof VoiceState> = {
  enable: enableVoice,
  disable: disableVoice,
  pushToTalk,
  submitText: (t) => void dispatch(t),
  stop: stopAll,
  setReplies: setVoiceReplies,
  setWake: setWakeWord,
  speak: speakText,
  getAnalyser,
};

export function useVoice(): VoiceApi {
  const s = useSyncExternalStore(
    (cb) => {
      listeners.add(cb);
      return () => listeners.delete(cb);
    },
    () => st,
    () => INITIAL,
  );
  useEffect(() => {
    init();
  }, []);
  return { ...s, ...api_ };
}
