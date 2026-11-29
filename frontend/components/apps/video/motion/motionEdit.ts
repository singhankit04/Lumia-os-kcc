// Pure editing logic for the motion editor: keyframe ops, bezier handle math, gizmo math, durable history and named
// versions. No React, no engine runtime imports (type-only), so `node --experimental-strip-types --test` runs it.
import type { Easing } from "../../../../lib/video/motion-engine/easing";
import type { Keyframe, KeyValue, Mask, MotionComponent, MotionSpec } from "../../../../lib/video/motion-engine/spec";

export const EPS = 1e-4;
export const clamp = (n: number, lo: number, hi: number) => (n < lo ? lo : n > hi ? hi : n);
const same = (a: number, b: number) => Math.abs(a - b) < EPS;
const round = (n: number, d = 4) => Math.round(n * 10 ** d) / 10 ** d;

/* ── keyframe tracks ──────────────────────────────────────────────────────── */

export interface TrackKey {
  offset: number;
  value: KeyValue;
  /** Easing of the segment that starts at this key (undefined = component default). */
  easing?: Easing;
}

const has = (k: Keyframe, prop: string) => k.properties[prop] !== undefined;
const byOffset = (a: Keyframe, b: Keyframe) => a.offset - b.offset;

/** Property names animated by a component's keyframes, in first-seen order. */
export function trackNames(keyframes: Keyframe[]): string[] {
  const out: string[] = [];
  for (const k of [...keyframes].sort(byOffset)) for (const n of Object.keys(k.properties)) if (k.properties[n] !== undefined && !out.includes(n)) out.push(n);
  return out;
}

/** The keys of one property, sorted by offset. */
export function propertyKeys(keyframes: Keyframe[], prop: string): TrackKey[] {
  return keyframes
    .filter((k) => has(k, prop))
    .sort(byOffset)
    .map((k) => ({ offset: k.offset, value: k.properties[prop] as KeyValue, easing: k.easing }));
}

export function findKey(keyframes: Keyframe[], prop: string, offset: number): TrackKey | undefined {
  return propertyKeys(keyframes, prop).find((k) => same(k.offset, offset));
}

/** Drop keyframes that no longer animate anything. */
const prune = (kfs: Keyframe[]) => kfs.filter((k) => Object.values(k.properties).some((v) => v !== undefined));

/** Set `prop` to `value` at `offset`: updates an existing key of that property or inserts one (merging into a keyframe at the same offset). */
export function upsertKey(keyframes: Keyframe[], prop: string, offset: number, value: KeyValue, easing?: Easing): Keyframe[] {
  const off = round(clamp(offset, 0, 1));
  const kfs = keyframes.map((k) => ({ ...k, properties: { ...k.properties } }));
  const own = kfs.find((k) => has(k, prop) && same(k.offset, off));
  if (own) {
    own.properties[prop] = value;
    if (easing) own.easing = easing;
    return kfs.sort(byOffset);
  }
  const host = kfs.find((k) => same(k.offset, off) && !k.easing);
  if (host && !easing) {
    host.properties[prop] = value;
    return kfs.sort(byOffset);
  }
  const added: Keyframe = { offset: off, properties: { [prop]: value } };
  if (easing) added.easing = easing;
  return [...kfs, added].sort(byOffset);
}

export function deleteKey(keyframes: Keyframe[], prop: string, offset: number): Keyframe[] {
  return prune(
    keyframes.map((k) => {
      if (!has(k, prop) || !same(k.offset, offset)) return k;
      const properties = { ...k.properties };
      delete properties[prop];
      return { ...k, properties };
    }),
  );
}

/** Move the key of `prop` from `from` to `to` (offsets 0..1); an existing key of that property at `to` is replaced. */
export function moveKey(keyframes: Keyframe[], prop: string, from: number, to: number): Keyframe[] {
  const key = findKey(keyframes, prop, from);
  if (!key) return keyframes;
  const target = round(clamp(to, 0, 1));
  if (same(from, target)) return keyframes;
  const cleared = deleteKey(keyframes, prop, from);
  return upsertKey(deleteKey(cleared, prop, target), prop, target, key.value, key.easing);
}

/** Change the value of an existing key. */
export function setKeyValue(keyframes: Keyframe[], prop: string, offset: number, value: KeyValue): Keyframe[] {
  return findKey(keyframes, prop, offset) ? upsertKey(keyframes, prop, offset, value) : keyframes;
}

/** Set the easing of the segment that starts at `prop`'s key at `offset`, without touching other properties sharing that keyframe. */
export function setKeyEasing(keyframes: Keyframe[], prop: string, offset: number, easing: Easing | undefined): Keyframe[] {
  const idx = keyframes.findIndex((k) => has(k, prop) && same(k.offset, offset));
  if (idx < 0) return keyframes;
  const k = keyframes[idx];
  const others = Object.keys(k.properties).filter((n) => n !== prop && k.properties[n] !== undefined);
  const withEasing = (kf: Keyframe): Keyframe => {
    const { easing: _drop, ...rest } = kf;
    void _drop;
    return easing ? { ...rest, easing } : rest;
  };
  if (!others.length) return keyframes.map((x, i) => (i === idx ? withEasing(x) : x));
  const kept = { ...k, properties: { ...k.properties } };
  const value = kept.properties[prop];
  delete kept.properties[prop];
  const split = withEasing({ offset: k.offset, properties: { [prop]: value } });
  return [...keyframes.map((x, i) => (i === idx ? kept : x)), split].sort(byOffset);
}

/** Auto-key: with no keys the value becomes static (key at 0); otherwise it is keyed at the current offset. */
export function autoKey(keyframes: Keyframe[], prop: string, offset: number, value: KeyValue): Keyframe[] {
  const keys = propertyKeys(keyframes, prop);
  return upsertKey(keyframes, prop, keys.length ? offset : 0, value);
}

/** Does `prop` have a key at (about) this offset? */
export const hasKeyAt = (keyframes: Keyframe[], prop: string, offset: number) => !!findKey(keyframes, prop, offset);

/** Neighbouring key offsets of `prop` around `offset` (for prev / next key buttons). */
export function neighbourKeys(keyframes: Keyframe[], prop: string, offset: number): { prev: number | null; next: number | null } {
  const keys = propertyKeys(keyframes, prop);
  const prev = [...keys].reverse().find((k) => k.offset < offset - EPS);
  const next = keys.find((k) => k.offset > offset + EPS);
  return { prev: prev?.offset ?? null, next: next?.offset ?? null };
}

/* ── time <-> progress ────────────────────────────────────────────────────── */

/** Component progress (0..1 of the first iteration, ignoring direction/remap) at a motion-local time in ms. */
export const offsetAtMs = (c: Pick<MotionComponent, "delayMs" | "durationMs">, ms: number) => clamp((ms - c.delayMs) / Math.max(1, c.durationMs), 0, 1);
/** Inverse of offsetAtMs: the motion-local time (ms) where the component's progress equals `offset`. */
export const msAtOffset = (c: Pick<MotionComponent, "delayMs" | "durationMs">, offset: number) => c.delayMs + offset * Math.max(1, c.durationMs);
export const framesToMs = (frame: number, fps: number) => (frame / fps) * 1000;
export const msToFrames = (ms: number, fps: number) => Math.round((ms / 1000) * fps);

/* ── easing bezier handles ────────────────────────────────────────────────── */

export type Bezier4 = [number, number, number, number];

/** x of both handles stays in 0..1 (monotonic time); y may overshoot within a sane range. */
export function clampBezier([x1, y1, x2, y2]: Bezier4): Bezier4 {
  return [round(clamp(x1, 0, 1)), round(clamp(y1, -1, 2)), round(clamp(x2, 0, 1)), round(clamp(y2, -1, 2))];
}
export const easingFromBezier = (b: Bezier4): Easing => {
  const [x1, y1, x2, y2] = clampBezier(b);
  return { type: "bezier", p1: [x1, y1], p2: [x2, y2] };
};

export interface HandleBox { left: number; top: number; width: number; height: number; yMin: number; yMax: number }
/** Unit-space point -> pixel point inside the box (y up in unit space, down on screen). */
export const unitToBox = (b: HandleBox, x: number, y: number): [number, number] => [b.left + x * b.width, b.top + ((b.yMax - y) / (b.yMax - b.yMin)) * b.height];
export const boxToUnit = (b: HandleBox, px: number, py: number): [number, number] => [(px - b.left) / b.width, b.yMax - ((py - b.top) / b.height) * (b.yMax - b.yMin)];

/** Drag one handle (1 or 2) to a pixel position; returns the new clamped bezier. */
export function dragHandle(b: Bezier4, which: 1 | 2, box: HandleBox, px: number, py: number): Bezier4 {
  const [x, y] = boxToUnit(box, px, py);
  const next: Bezier4 = which === 1 ? [x, y, b[2], b[3]] : [b[0], b[1], x, y];
  return clampBezier(next);
}

/* ── gizmo math (artboard px, y down, degrees clockwise like CSS) ─────────── */

export interface Pt { x: number; y: number }
export const screenToArtboardDelta = (dx: number, dy: number, pxPerUnit: number): Pt => ({ x: dx / pxPerUnit, y: dy / pxPerUnit });
export const angleDeg = (center: Pt, p: Pt) => (Math.atan2(p.y - center.y, p.x - center.x) * 180) / Math.PI;

/** Rotation after dragging the rotate handle from `start` to `cur` around `center`; `snap` rounds to 15 degrees. */
export function rotateFromDrag(center: Pt, start: Pt, cur: Pt, startRotation: number, snap = false): number {
  let d = angleDeg(center, cur) - angleDeg(center, start);
  d = ((((d + 180) % 360) + 360) % 360) - 180; // shortest way round
  const r = startRotation + d;
  return round(snap ? Math.round(r / 15) * 15 : r, 2);
}

/** Uniform scale after dragging a corner handle: ratio of pointer distances from the centre. */
export function scaleFromDrag(center: Pt, start: Pt, cur: Pt, startScale: number): number {
  const d0 = Math.hypot(start.x - center.x, start.y - center.y);
  if (d0 < 1) return startScale;
  const d1 = Math.hypot(cur.x - center.x, cur.y - center.y);
  return round(clamp(startScale * (d1 / d0), 0.01, 50), 3);
}

/** New translate values after a screen drag (snaps to whole px when `snap`). */
export function moveFromDrag(startX: number, startY: number, dx: number, dy: number, pxPerUnit: number, snap = false): Pt {
  const d = screenToArtboardDelta(dx, dy, pxPerUnit);
  const r = (n: number) => (snap ? Math.round(n) : round(n, 2));
  return { x: r(startX + d.x), y: r(startY + d.y) };
}

/* ── component helpers ────────────────────────────────────────────────────── */

export function updateComponent(spec: MotionSpec, id: string, fn: (c: MotionComponent) => MotionComponent): MotionSpec {
  return { ...spec, components: spec.components.map((c) => (c.id === id ? fn(c) : c)) };
}

/** Ids of every component below `id` in the parent tree (cycle-safe). */
export function descendants(components: Pick<MotionComponent, "id" | "parentId">[], id: string): Set<string> {
  const out = new Set<string>();
  let frontier = [id];
  while (frontier.length) {
    const next: string[] = [];
    for (const c of components) {
      if (c.parentId && frontier.includes(c.parentId) && !out.has(c.id) && c.id !== id) {
        out.add(c.id);
        next.push(c.id);
      }
    }
    frontier = next;
  }
  return out;
}

/** Valid parents for `id`: everything except itself and its descendants (so no cycles). */
export const parentCandidates = (components: MotionComponent[], id: string) => {
  const banned = descendants(components, id);
  return components.filter((c) => c.id !== id && !banned.has(c.id));
};

/** Re-parent with cycle protection; returns the spec unchanged when the move would create a cycle. */
export function setParent(spec: MotionSpec, id: string, parentId: string | null): MotionSpec {
  if (parentId !== null && !parentCandidates(spec.components, id).some((c) => c.id === parentId)) return spec;
  return updateComponent(spec, id, (c) => ({ ...c, parentId }));
}

/** Remove a component; its children are re-parented to its parent. */
export function removeComponent(spec: MotionSpec, id: string): MotionSpec {
  const gone = spec.components.find((c) => c.id === id);
  if (!gone) return spec;
  return { ...spec, components: spec.components.filter((c) => c.id !== id).map((c) => (c.parentId === id ? { ...c, parentId: gone.parentId } : c)) };
}

export function addMask(c: MotionComponent, kind: "rect" | "ellipse", artboard: { width: number; height: number }): MotionComponent {
  const id = `mask-${(c.masks?.length ?? 0) + 1}-${Math.abs(Math.round(artboard.width + artboard.height)) % 997}`;
  const w = artboard.width, h = artboard.height;
  const shape: Mask["shape"] = kind === "rect" ? { type: "rect", x: w * 0.25, y: h * 0.25, width: w * 0.5, height: h * 0.5 } : { type: "ellipse", cx: w / 2, cy: h / 2, rx: w * 0.25, ry: h * 0.25 };
  const taken = new Set((c.masks ?? []).map((m) => m.id));
  let uid = id, n = 1;
  while (taken.has(uid)) uid = `${id}-${n++}`;
  return { ...c, masks: [...(c.masks ?? []), { id: uid, mode: "add", shape }] };
}

/* ── durable history + named versions ─────────────────────────────────────── */

/** What an edit changes: the spec minus editor bookkeeping. */
export type Snapshot = Pick<MotionSpec, "components" | "tokens" | "artboard">;
export interface Version { id: string; name: string; at: number; snapshot: Snapshot }
export interface EditorMeta {
  past: Snapshot[];
  future: Snapshot[];
  versions: Version[];
  /** Key + time of the last pushed step so rapid edits of one control coalesce. */
  lastKey?: string | null;
  lastAt?: number;
}

export const HISTORY_LIMIT = 30;
export const VERSION_LIMIT = 20;
export const COALESCE_MS = 700;
export const emptyMeta = (): EditorMeta => ({ past: [], future: [], versions: [] });

export function snapshotOf(spec: MotionSpec): Snapshot {
  const snap: Snapshot = { components: spec.components };
  if (spec.tokens) snap.tokens = spec.tokens;
  if (spec.artboard) snap.artboard = spec.artboard;
  return snap;
}

/** Read bookkeeping out of an untrusted persisted blob (item.motion.editor). */
export function readMeta(raw: unknown): EditorMeta {
  const r = (raw && typeof raw === "object" ? raw : {}) as Partial<EditorMeta>;
  const snaps = (v: unknown): Snapshot[] => (Array.isArray(v) ? v.filter((s): s is Snapshot => !!s && typeof s === "object" && Array.isArray((s as Snapshot).components)) : []);
  const versions = Array.isArray(r.versions)
    ? r.versions.filter((v): v is Version => !!v && typeof v.id === "string" && typeof v.name === "string" && !!v.snapshot && Array.isArray(v.snapshot.components))
    : [];
  return { past: snaps(r.past).slice(-HISTORY_LIMIT), future: snaps(r.future).slice(0, HISTORY_LIMIT), versions: versions.slice(-VERSION_LIMIT), lastKey: r.lastKey ?? null, lastAt: r.lastAt ?? 0 };
}

/** Record `before` as an undo step (clears redo). Edits with the same `key` within COALESCE_MS merge into the previous step. */
export function pushHistory(meta: EditorMeta, before: Snapshot, key: string | null, now: number): EditorMeta {
  const merge = key !== null && key === meta.lastKey && now - (meta.lastAt ?? 0) < COALESCE_MS && meta.past.length > 0;
  return { ...meta, past: merge ? meta.past : [...meta.past, before].slice(-HISTORY_LIMIT), future: [], lastKey: key, lastAt: now };
}

export function undoMeta(meta: EditorMeta, present: Snapshot): { meta: EditorMeta; snapshot: Snapshot } | null {
  if (!meta.past.length) return null;
  const snapshot = meta.past[meta.past.length - 1];
  return { snapshot, meta: { ...meta, past: meta.past.slice(0, -1), future: [present, ...meta.future].slice(0, HISTORY_LIMIT), lastKey: null } };
}

export function redoMeta(meta: EditorMeta, present: Snapshot): { meta: EditorMeta; snapshot: Snapshot } | null {
  if (!meta.future.length) return null;
  const snapshot = meta.future[0];
  return { snapshot, meta: { ...meta, future: meta.future.slice(1), past: [...meta.past, present].slice(-HISTORY_LIMIT), lastKey: null } };
}

/** Save the current state under a name (an existing name is replaced). Oldest versions fall off past VERSION_LIMIT. */
export function saveVersion(meta: EditorMeta, name: string, snapshot: Snapshot, at: number, id: string): EditorMeta {
  const clean = name.trim() || `Version ${meta.versions.length + 1}`;
  const rest = meta.versions.filter((v) => v.name !== clean);
  return { ...meta, versions: [...rest, { id, name: clean, at, snapshot: structuredCloneJson(snapshot) }].slice(-VERSION_LIMIT) };
}
export const deleteVersion = (meta: EditorMeta, id: string): EditorMeta => ({ ...meta, versions: meta.versions.filter((v) => v.id !== id) });

/** JSON-safe deep copy (snapshots must not alias live state). */
export function structuredCloneJson<T>(v: T): T {
  return JSON.parse(JSON.stringify(v)) as T;
}
