"use client";

import { create } from "zustand";
import { api } from "@/lib/api";
import { applyPatchOps } from "@/lib/video/ops";
import type { PatchOp, Timeline, VideoProject } from "@/lib/video/types";

export type SaveState = "saved" | "dirty" | "saving" | "error";

const HISTORY_LIMIT = 100;
const COALESCE_MS = 700;

interface TimelineStore {
  projectId: string | null;
  name: string;
  timeline: Timeline | null;
  past: Timeline[];
  future: Timeline[];
  selectedId: string | null;
  /** Bumped on every change so autosave knows what it has persisted. */
  rev: number;
  savedRev: number;
  save: SaveState;
  saveError: string | null;
  lastKey: string | null;
  lastAt: number;

  load: (project: VideoProject) => void;
  unload: () => void;
  select: (id: string | null) => void;
  /** One undo step. `key` merges rapid consecutive edits of the same property into one step. */
  commit: (next: Timeline, key?: string) => void;
  /** Gesture (drag/resize): live updates without history; `endGesture` records one step. */
  live: (next: Timeline) => void;
  endGesture: (base: Timeline) => void;
  /** Backend patch: all ops land as ONE undo step. */
  applyPatch: (ops: PatchOp[], snapshot?: Timeline) => void;
  undo: () => void;
  redo: () => void;
  rename: (name: string) => void;
  persist: () => Promise<void>;
}

export const useTimelineStore = create<TimelineStore>((set, get) => ({
  projectId: null,
  name: "",
  timeline: null,
  past: [],
  future: [],
  selectedId: null,
  rev: 0,
  savedRev: 0,
  save: "saved",
  saveError: null,
  lastKey: null,
  lastAt: 0,

  load: (project) =>
    set({
      projectId: project.id,
      name: project.name,
      timeline: project.timeline,
      past: [],
      future: [],
      selectedId: null,
      rev: 0,
      savedRev: 0,
      save: "saved",
      saveError: null,
      lastKey: null,
    }),

  unload: () => set({ projectId: null, timeline: null, past: [], future: [], selectedId: null, save: "saved" }),

  select: (id) => set({ selectedId: id }),

  commit: (next, key) => {
    const { timeline, past, lastKey, lastAt, rev } = get();
    if (!timeline || next === timeline) return;
    const now = Date.now();
    const merge = key !== undefined && key === lastKey && now - lastAt < COALESCE_MS;
    set({
      timeline: next,
      past: merge ? past : [...past, timeline].slice(-HISTORY_LIMIT),
      future: [],
      rev: rev + 1,
      save: "dirty",
      lastKey: key ?? null,
      lastAt: now,
    });
  },

  live: (next) => {
    if (!get().timeline) return;
    set((s) => ({ timeline: next, rev: s.rev + 1, save: "dirty" }));
  },

  endGesture: (base) => {
    const { timeline, past } = get();
    if (!timeline || timeline === base) return;
    set({ past: [...past, base].slice(-HISTORY_LIMIT), future: [], lastKey: null });
  },

  applyPatch: (ops, snapshot) => {
    const { timeline } = get();
    if (!timeline) return;
    let next: Timeline;
    try {
      next = applyPatchOps(timeline, ops);
    } catch {
      if (!snapshot) return;
      next = snapshot;
    }
    // The backend's snapshot is authoritative when our replay drifted (missing ids, ordering).
    if (snapshot && JSON.stringify(next.tracks.map((t) => t.items.length)) !== JSON.stringify(snapshot.tracks.map((t) => t.items.length))) {
      next = snapshot;
    }
    get().commit(next);
    set({ lastKey: null });
  },

  undo: () => {
    const { past, future, timeline, rev } = get();
    if (!timeline || !past.length) return;
    set({ timeline: past[past.length - 1], past: past.slice(0, -1), future: [timeline, ...future], rev: rev + 1, save: "dirty", lastKey: null });
  },

  redo: () => {
    const { past, future, timeline, rev } = get();
    if (!timeline || !future.length) return;
    set({ timeline: future[0], future: future.slice(1), past: [...past, timeline], rev: rev + 1, save: "dirty", lastKey: null });
  },

  rename: (name) => {
    set((s) => ({ name, rev: s.rev + 1, save: "dirty" }));
  },

  persist: async () => {
    const { projectId, timeline, name, rev } = get();
    if (!projectId || !timeline) return;
    set({ save: "saving", saveError: null });
    try {
      await api.put(`/api/video/projects/${projectId}`, { name, timeline });
      // Edits made while the request was in flight stay dirty.
      set((s) => (s.projectId === projectId ? { savedRev: rev, save: s.rev === rev ? "saved" : "dirty" } : s));
    } catch (e) {
      set({ save: "error", saveError: e instanceof Error ? e.message : "Could not save" });
    }
  },
}));
