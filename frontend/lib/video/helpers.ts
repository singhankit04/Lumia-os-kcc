import type { ItemType } from "./types";

export const secondsToFrames = (s: number, fps: number) => Math.max(1, Math.round(s * fps));

/** 00:03.20 style timecode. */
export function timecode(frame: number, fps: number): string {
  const total = Math.max(0, frame) / fps;
  const m = Math.floor(total / 60);
  const s = Math.floor(total % 60);
  const cs = Math.floor((total % 1) * 100);
  return `${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}.${String(cs).padStart(2, "0")}`;
}

/** Clip colors by kind: graphite for video, one tone per other kind. No purple, no blue. */
export const KIND_TONE: Record<ItemType, string> = {
  video: "oklch(0.5 0.01 250)",
  audio: "oklch(0.7 0.11 195)",
  image: "oklch(0.7 0.14 150)",
  text: "oklch(0.76 0.15 82)",
  caption: "oklch(0.68 0.15 12)",
  shape: "oklch(0.74 0.13 45)",
  motion: "oklch(0.72 0.13 305)",
};

/** Text on a clip: dark ink on light tones, white on graphite. */
export const KIND_INK: Record<ItemType, string> = {
  video: "#fff",
  audio: "var(--ink-1000)",
  image: "var(--ink-1000)",
  text: "var(--ink-1000)",
  caption: "var(--ink-1000)",
  shape: "var(--ink-1000)",
  motion: "var(--ink-1000)",
};

export const ASPECT_LABELS: Record<string, string> = {
  "16:9": "Landscape",
  "9:16": "Vertical",
  "1:1": "Square",
  "4:5": "Portrait",
};

export function formatBytes(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(0)} KB`;
  return `${(n / 1024 / 1024).toFixed(1)} MB`;
}

/** Read a media file's duration in seconds from its URL (null when it cannot be probed). */
export function probeDuration(url: string, kind: "video" | "audio"): Promise<number | null> {
  return new Promise((resolve) => {
    const el = document.createElement(kind);
    el.preload = "metadata";
    const done = (v: number | null) => {
      el.removeAttribute("src");
      el.load();
      resolve(v);
    };
    el.onloadedmetadata = () => done(Number.isFinite(el.duration) ? el.duration : null);
    el.onerror = () => done(null);
    el.src = url;
    setTimeout(() => done(null), 6000);
  });
}
