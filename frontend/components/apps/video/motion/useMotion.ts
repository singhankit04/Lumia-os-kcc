"use client";

// Glue between the pure motion edit ops (motionEdit.ts), the motion engine and the timeline store. Every motion edit is a
// normal timeline commit, so it autosaves through PUT /api/video/projects/:id like any other edit, and the item itself
// carries its durable undo/redo history and named versions in `item.motion.editor`.
import { create } from "zustand";
import { findItem, newId, updateItem, addItem } from "@/lib/video/ops";
import { secondsToFrames } from "@/lib/video/helpers";
import {
  DEFAULT_ARTBOARD, instantiate, normalizeComponent, resolveMotionSpec, seekToFrame, specDurationFrames, timingAt, getTemplate,
  type MotionComponent, type MotionSpec,
} from "@/lib/video/motion-engine";
import type { Item, MotionItem } from "@/lib/video/types";
import { usePlayhead } from "../usePlayhead";
import { useTimelineStore } from "../useTimelineStore";
import * as edit from "./motionEdit";

export type BottomPane = "timeline" | "graph";
export interface KeySel { prop: string; offset: number }

export interface MotionPlan { goal: string; steps: { text: string; status: string }[] }

interface MotionUi {
  compId: string | null;
  keySel: KeySel | null;
  bottom: BottomPane;
  /** Latest plan the motion agent announced (plan_updated). */
  plan: MotionPlan | null;
  setPlan: (p: MotionPlan | null) => void;
  setComp: (id: string | null) => void;
  setKey: (k: KeySel | null) => void;
  setBottom: (b: BottomPane) => void;
}

export const useMotionUi = create<MotionUi>((set) => ({
  compId: null,
  keySel: null,
  bottom: "timeline",
  plan: null,
  setPlan: (plan) => set({ plan }),
  setComp: (compId) => set({ compId, keySel: null }),
  setKey: (keySel) => set({ keySel }),
  setBottom: (bottom) => set({ bottom }),
}));

export const isMotion = (i: Item | null | undefined): i is MotionItem => i?.type === "motion";

/** The spec an edit starts from: explicit components win (kept verbatim, tokens unresolved); otherwise the template is materialised. */
export function editableSpec(item: MotionItem): MotionSpec {
  const m = item.motion;
  const { editor: _editor, ...rest } = m as MotionSpec & { editor?: unknown };
  void _editor;
  if (rest.components?.length) return { ...rest, components: rest.components.map((c, i) => normalizeComponent(c, i)) };
  return resolveMotionSpec({ motion: rest, templateId: item.templateId, params: item.params ?? undefined });
}

/** The spec exactly as the engine renders it (tokens substituted) — used for previews and exports. */
export function renderSpec(item: MotionItem): MotionSpec {
  const { editor: _editor, ...rest } = item.motion as MotionSpec & { editor?: unknown };
  void _editor;
  return resolveMotionSpec({ motion: rest, templateId: item.templateId, params: item.params ?? undefined });
}

export const metaOf = (item: MotionItem) => edit.readMeta((item.motion as { editor?: unknown }).editor);

function withSpec(item: MotionItem, spec: MotionSpec, meta: edit.EditorMeta): MotionItem {
  const { editor: _editor, ...rest } = spec as MotionSpec & { editor?: unknown };
  void _editor;
  return { ...item, motion: { ...rest, editor: meta } as MotionSpec };
}

function currentItem(itemId: string): MotionItem | null {
  const tl = useTimelineStore.getState().timeline;
  const f = tl ? findItem(tl, itemId) : null;
  return f && isMotion(f.item) ? f.item : null;
}

/**
 * Apply `mutate` to the item's spec as one undoable step (merged with neighbouring edits sharing `key`). Returns whether
 * anything changed.
 */
export function editMotion(itemId: string, mutate: (spec: MotionSpec) => MotionSpec, key: string | null = null): boolean {
  const store = useTimelineStore.getState();
  const tl = store.timeline;
  const item = currentItem(itemId);
  if (!tl || !item) return false;
  const before = editableSpec(item);
  const after = mutate(before);
  if (after === before || JSON.stringify(edit.snapshotOf(after)) === JSON.stringify(edit.snapshotOf(before))) return false;
  const meta = edit.pushHistory(metaOf(item), edit.snapshotOf(before), key, Date.now());
  store.commit(updateItem(tl, itemId, withSpec(item, after, meta) as Partial<Item>), key ? `motion:${itemId}:${key}` : undefined);
  return true;
}

/** Durable motion undo/redo: swaps the item's spec with its persisted history and commits the result. */
export function stepMotionHistory(itemId: string, dir: "undo" | "redo"): boolean {
  const store = useTimelineStore.getState();
  const tl = store.timeline;
  const item = currentItem(itemId);
  if (!tl || !item) return false;
  const present = edit.snapshotOf(editableSpec(item));
  const r = (dir === "undo" ? edit.undoMeta : edit.redoMeta)(metaOf(item), present);
  if (!r) return false;
  store.commit(updateItem(tl, itemId, withSpec(item, { ...r.snapshot, components: r.snapshot.components }, r.meta) as Partial<Item>));
  return true;
}

export function saveMotionVersion(itemId: string, name: string): boolean {
  const store = useTimelineStore.getState();
  const tl = store.timeline;
  const item = currentItem(itemId);
  if (!tl || !item) return false;
  const meta = edit.saveVersion(metaOf(item), name, edit.snapshotOf(editableSpec(item)), Date.now(), newId("v"));
  store.commit(updateItem(tl, itemId, withSpec(item, editableSpec(item), meta) as Partial<Item>));
  return true;
}

export function restoreMotionVersion(itemId: string, versionId: string): boolean {
  const item = currentItem(itemId);
  const v = item && metaOf(item).versions.find((x) => x.id === versionId);
  if (!v) return false;
  return editMotion(itemId, (spec) => ({ ...spec, ...edit.structuredCloneJson(v.snapshot) }));
}

export function deleteMotionVersion(itemId: string, versionId: string): boolean {
  const store = useTimelineStore.getState();
  const tl = store.timeline;
  const item = currentItem(itemId);
  if (!tl || !item) return false;
  store.commit(updateItem(tl, itemId, withSpec(item, editableSpec(item), edit.deleteVersion(metaOf(item), versionId)) as Partial<Item>));
  return true;
}

/** Stretch / shrink the clip on the timeline to the motion's own length. */
export function fitClipToMotion(itemId: string): void {
  const store = useTimelineStore.getState();
  const tl = store.timeline;
  const item = currentItem(itemId);
  if (!tl || !item) return;
  store.commit(updateItem(tl, itemId, { durationInFrames: specDurationFrames(editableSpec(item), tl.fps) }));
}

/** Gallery action: instantiate a template as a (fully editable) motion clip at `frame`. */
export function addTemplateAt(templateId: string, frame: number): string | null {
  const store = useTimelineStore.getState();
  const tl = store.timeline;
  if (!tl || !getTemplate(templateId)) return null;
  const spec = instantiate(templateId, { idPrefix: `${templateId.replace(/^tpl-/, "")}-${newId("m").slice(2, 6)}` });
  const item: MotionItem = {
    id: newId(), type: "motion", from: Math.max(0, Math.round(frame)),
    durationInFrames: Math.max(secondsToFrames(1, tl.fps), specDurationFrames(spec, tl.fps)),
    motion: { ...spec, artboard: spec.artboard ?? DEFAULT_ARTBOARD }, templateId,
  };
  store.commit(addItem(tl, item).tl);
  store.select(item.id);
  useMotionUi.getState().setComp(spec.components.find((c) => !c.isNull)?.id ?? spec.components[0]?.id ?? null);
  return item.id;
}

/* ── time helpers used by the inspector, graph and gizmos ─────────────────── */

/** Component progress (keyframe offset, direction/iterations applied) at the playhead. */
export function progressAt(item: MotionItem, comp: MotionComponent, frame: number, fps: number): number {
  return timingAt(comp, edit.framesToMs(frame - item.from, fps)).progress;
}

/** Current evaluated property bag of a component at the playhead. */
export function propsAt(item: MotionItem, compId: string, frame: number, fps: number) {
  const snap = seekToFrame(editableSpec(item), frame - item.from, fps);
  return snap.layers.find((l) => l.id === compId)?.props ?? {};
}

/** Playhead frame (timeline) at which `comp`'s progress equals `offset` during its first iteration. */
export function frameAtOffset(item: MotionItem, comp: MotionComponent, offset: number, fps: number): number {
  return item.from + edit.msToFrames(edit.msAtOffset(comp, offset), fps);
}

export function seekToOffset(item: MotionItem, comp: MotionComponent, offset: number, fps: number): void {
  const f = Math.min(item.from + Math.max(0, item.durationInFrames - 1), Math.max(item.from, frameAtOffset(item, comp, offset, fps)));
  usePlayhead.getState().seek(f);
}

/** Selected timeline item when it is motion. */
export function useSelectedMotion(): MotionItem | null {
  return useTimelineStore((s) => {
    const f = s.timeline && s.selectedId ? findItem(s.timeline, s.selectedId) : null;
    return f && isMotion(f.item) ? f.item : null;
  });
}

/** Selected component of a motion item (falls back to the first drawable one). */
export function selectedComponent(item: MotionItem, compId: string | null): MotionComponent | undefined {
  const comps = editableSpec(item).components;
  return comps.find((c) => c.id === compId) ?? comps.find((c) => !c.isNull) ?? comps[0];
}
