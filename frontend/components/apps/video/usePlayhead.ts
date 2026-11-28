"use client";

import type { PlayerRef } from "@remotion/player";
import { create } from "zustand";

/** Playback state kept apart from the timeline so only the playhead and timecode re-render each frame. */
interface PlayheadStore {
  frame: number;
  playing: boolean;
  player: PlayerRef | null;
  attach: (p: PlayerRef | null) => void;
  setFrame: (f: number) => void;
  setPlaying: (p: boolean) => void;
  seek: (f: number) => void;
  toggle: () => void;
}

export const usePlayhead = create<PlayheadStore>((set, get) => ({
  frame: 0,
  playing: false,
  player: null,
  attach: (player) => set({ player }),
  setFrame: (frame) => set({ frame }),
  setPlaying: (playing) => set({ playing }),
  seek: (f) => {
    const frame = Math.max(0, Math.round(f));
    get().player?.seekTo(frame);
    set({ frame });
  },
  toggle: () => get().player?.toggle(),
}));
