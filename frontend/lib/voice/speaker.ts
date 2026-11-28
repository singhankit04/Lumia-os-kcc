"use client";

/**
 * Speech output. Text deltas stream in while the model is still writing; every finished sentence is fetched from the
 * backend (/api/audio/speak: natural neural voice) and played back to back, so the first words are heard after the
 * first sentence instead of after the whole reply. If the backend has no working voice, the sentence is spoken by the
 * browser instead (preferring its neural voices) and the backend is not retried for a few minutes.
 */

import { audioApi } from "@/lib/api";
import { takeSentences } from "./sentences";

export interface SpeakerOptions {
  lang: string;
  /** Browser voice name (fallback engine). */
  voiceName?: string;
  /** Backend voice id (e.g. "autumn", "luna"). Empty = the server default. */
  ttsVoice?: string;
  /** Audio is about to be heard. */
  onStart: () => void;
  /** Everything queued has been spoken (`played` false when nothing was said). Not called after cancel(). */
  onEnd: (played: boolean) => void;
}

export interface Speaker {
  /** Feed text as it streams in. Complete sentences are spoken right away. */
  push: (text: string) => void;
  /** No more text is coming: speak what is left. */
  finish: () => void;
  /** Stop immediately and drop everything queued. */
  cancel: () => void;
}

const BACKEND_RETRY_MS = 5 * 60_000;
let backendDownUntil = 0;

const NEURAL = /natural|neural|online|premium|enhanced|google|siri/i;

/** Best browser voice for `lang`: the named one, else the most natural sounding (neural/network voices first). */
export function pickVoice(lang: string, name?: string): SpeechSynthesisVoice | undefined {
  if (typeof window === "undefined" || !("speechSynthesis" in window)) return undefined;
  const voices = window.speechSynthesis.getVoices();
  if (name) {
    const named = voices.find((v) => v.name === name);
    if (named) return named;
  }
  const want = lang.toLowerCase();
  const score = (v: SpeechSynthesisVoice) => (NEURAL.test(v.name) ? 4 : 0) + (v.localService ? 0 : 2);
  const best = (list: SpeechSynthesisVoice[]) => list.sort((a, b) => score(b) - score(a))[0];
  return (
    best(voices.filter((v) => v.lang.toLowerCase() === want)) ??
    best(voices.filter((v) => v.lang.toLowerCase().startsWith(want.split("-")[0])))
  );
}

function synth(text: string, lang: string, voiceName?: string): Promise<boolean> {
  return new Promise((resolve) => {
    if (typeof window === "undefined" || !("speechSynthesis" in window)) return resolve(false);
    const u = new SpeechSynthesisUtterance(text);
    const v = pickVoice(lang, voiceName);
    if (v) u.voice = v;
    u.lang = v?.lang ?? lang;
    u.rate = 1;
    u.pitch = 1;
    // some engines never fire onend (no voices installed): never hang the queue
    const guard = setTimeout(() => resolve(true), 2000 + text.length * 110);
    const done = () => {
      clearTimeout(guard);
      resolve(true);
    };
    u.onend = done;
    u.onerror = done;
    window.speechSynthesis.speak(u);
  });
}

interface Item {
  text: string;
  audio: Promise<Blob | null>;
}

export function createSpeaker(opts: SpeakerOptions): Speaker {
  const ac = new AbortController();
  const queue: Item[] = [];
  let buf = "";
  let finished = false;
  let cancelled = false;
  let running = false;
  let played = false;
  let current: HTMLAudioElement | null = null;
  let wake: (() => void) | null = null;

  const fetchAudio = (text: string): Promise<Blob | null> => {
    if (Date.now() < backendDownUntil) return Promise.resolve(null);
    return audioApi.speak(text, opts.ttsVoice, ac.signal).catch(() => {
      if (!ac.signal.aborted) backendDownUntil = Date.now() + BACKEND_RETRY_MS;
      return null;
    });
  };

  const drain = (final: boolean) => {
    if (cancelled) return;
    let text = buf.replace(/```[\s\S]*?```/g, " "); // code is never read aloud
    let hold = "";
    const open = text.indexOf("```");
    if (open >= 0) {
      hold = text.slice(open);
      text = text.slice(0, open);
    }
    const [sentences, rest] = takeSentences(text, final);
    buf = final ? "" : rest + hold;
    for (const s of sentences) {
      if (!/[\p{L}\p{N}]/u.test(s)) continue;
      queue.push({ text: s, audio: fetchAudio(s) });
    }
    wake?.();
    if (!running) void run();
  };

  const play = (blob: Blob): Promise<boolean> =>
    new Promise((resolve) => {
      const url = URL.createObjectURL(blob);
      const el = new Audio(url);
      current = el;
      const end = (ok: boolean) => {
        URL.revokeObjectURL(url);
        if (current === el) current = null;
        resolve(ok);
      };
      el.onended = () => end(true);
      el.onerror = () => end(false);
      el.play().catch(() => end(false)); // autoplay blocked or undecodable: caller falls back to the browser voice
    });

  async function run() {
    running = true;
    try {
      while (!cancelled) {
        const item = queue.shift();
        if (!item) {
          if (finished) break;
          await new Promise<void>((r) => (wake = r));
          wake = null;
          continue;
        }
        const blob = await item.audio;
        if (cancelled) return;
        if (!played) {
          played = true;
          opts.onStart();
        }
        const ok = blob ? await play(blob) : false;
        if (!ok && !cancelled) await synth(item.text, opts.lang, opts.voiceName);
      }
    } finally {
      running = false;
    }
    if (!cancelled) opts.onEnd(played);
  }

  return {
    push(text) {
      if (cancelled || finished) return;
      buf += text;
      drain(false);
    },
    finish() {
      if (cancelled || finished) return;
      finished = true;
      drain(true);
      if (!running) void run();
      wake?.();
    },
    cancel() {
      cancelled = true;
      queue.length = 0;
      ac.abort();
      current?.pause();
      current = null;
      if (typeof window !== "undefined" && "speechSynthesis" in window) window.speechSynthesis.cancel();
      wake?.();
    },
  };
}
