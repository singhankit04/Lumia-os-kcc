"use client";

import { useSyncExternalStore } from "react";

/* The media player's module store (same shape as island.ts). The backend's `play_media` and
   `media_control` UI events, the voice grammar and the island all end up here; MediaPlayer owns the
   iframe and registers a controller so pause / resume / next reach the provider's embed. */

export type MediaProvider = "youtube" | "spotify";
export type MediaType = "video" | "track" | "album" | "playlist" | "artist" | "episode";
export type MediaAction = "pause" | "resume" | "stop" | "next";

export interface MediaItem {
  provider: MediaProvider;
  id: string;
  mediaType: MediaType;
  title: string;
  subtitle: string;
  thumbnail: string;
  url: string;
}

interface MediaState {
  item: MediaItem | null;
  /** Best knowledge of whether audio is running (YouTube reports it; Spotify is assumed). */
  playing: boolean;
  /** The browser refused to autoplay: the player shows "Press play". */
  blocked: boolean;
  collapsed: boolean;
  /** Bumps on every play(), so replaying the same item remounts the iframe. */
  nonce: number;
}

let state: MediaState = { item: null, playing: false, blocked: false, collapsed: false, nonce: 0 };
const SERVER: MediaState = state;
const listeners = new Set<() => void>();
let controller: ((a: MediaAction) => void) | null = null;

function set(patch: Partial<MediaState>) {
  state = { ...state, ...patch };
  listeners.forEach((l) => l());
}

const YT_ID = /^[A-Za-z0-9_-]{11}$/;
const YT_LIST = /^[A-Za-z0-9_-]{10,64}$/;
const SP_ID = /^[A-Za-z0-9]{22}$/;
const TYPES: Record<MediaProvider, MediaType[]> = {
  youtube: ["video", "playlist"],
  spotify: ["track", "album", "playlist", "artist", "episode"],
};

/** Validate an untrusted event payload into a MediaItem (ids are interpolated into iframe URLs). */
export function parseMediaItem(ev: Record<string, unknown>): MediaItem | null {
  const provider = ev.provider;
  if (provider !== "youtube" && provider !== "spotify") return null;
  const id = typeof ev.id === "string" ? ev.id : "";
  const mediaType = (typeof ev.mediaType === "string" ? ev.mediaType : provider === "youtube" ? "video" : "track") as MediaType;
  if (!TYPES[provider].includes(mediaType)) return null;
  const idOk = provider === "spotify" ? SP_ID.test(id) : mediaType === "playlist" ? YT_LIST.test(id) : YT_ID.test(id);
  if (!idOk) return null;
  const str = (v: unknown, n: number) => (typeof v === "string" ? v.slice(0, n) : "");
  const thumb = str(ev.thumbnail, 400);
  return {
    provider,
    id,
    mediaType,
    title: str(ev.title, 200) || "Now playing",
    subtitle: str(ev.subtitle, 200),
    thumbnail: /^https:\/\/i\.ytimg\.com\//.test(thumb) ? thumb : "",
    url: provider === "youtube"
      ? mediaType === "playlist" ? `https://www.youtube.com/playlist?list=${id}` : `https://www.youtube.com/watch?v=${id}`
      : `https://open.spotify.com/${mediaType}/${id}`,
  };
}

export function embedUrl(item: MediaItem): string {
  if (item.provider === "youtube") {
    const base = item.mediaType === "playlist" ? `https://www.youtube.com/embed/videoseries?list=${item.id}&` : `https://www.youtube.com/embed/${item.id}?`;
    return `${base}autoplay=1&enablejsapi=1&playsinline=1&rel=0`;
  }
  return `https://open.spotify.com/embed/${item.mediaType}/${item.id}?autoplay=1&theme=0`;
}

export const media = {
  play(item: MediaItem) {
    set({ item, playing: true, blocked: false, collapsed: false, nonce: state.nonce + 1 });
  },
  /** Run a transport action. No-ops when nothing is loaded. Returns whether it did anything. */
  control(action: MediaAction): boolean {
    if (!state.item) return false;
    if (action === "stop") {
      set({ item: null, playing: false, blocked: false });
      return true;
    }
    if (action === "pause") set({ playing: false });
    else if (action === "resume") set({ playing: true, blocked: false });
    controller?.(action);
    return true;
  },
  toggle() {
    return media.control(state.playing ? "pause" : "resume");
  },
  setCollapsed: (collapsed: boolean) => set({ collapsed }),
  /** Reported by the player from the provider's own state messages. */
  report(patch: Partial<Pick<MediaState, "playing" | "blocked">>) {
    set(patch);
  },
  setController(c: ((a: MediaAction) => void) | null) {
    controller = c;
  },
  get: () => state,
};

/** `{type:"play_media", ...}` / `{type:"media_control", action}` events from any agent session. */
export function handleMediaEvent(ev: { type?: unknown } & Record<string, unknown>): { ok: boolean; say: string } | null {
  if (ev.type === "play_media") {
    const item = parseMediaItem(ev);
    if (!item) return { ok: false, say: "Could not play that" };
    media.play(item);
    return { ok: true, say: `Playing ${item.title}` };
  }
  if (ev.type === "media_control") {
    const a = ev.action;
    if (a !== "pause" && a !== "resume" && a !== "stop" && a !== "next") return { ok: false, say: "Unknown media action" };
    const did = media.control(a);
    return { ok: did, say: did ? { pause: "Paused", resume: "Resuming", stop: "Stopped", next: "Next" }[a] : "Nothing is playing" };
  }
  return null;
}

export function useMedia(): MediaState {
  return useSyncExternalStore(
    (cb) => {
      listeners.add(cb);
      return () => listeners.delete(cb);
    },
    () => state,
    () => SERVER,
  );
}

if (process.env.NODE_ENV !== "production" && typeof window !== "undefined") {
  (window as unknown as { __media?: unknown }).__media = { media, handleMediaEvent };
}
