// Seek-driven deterministic evaluation: (spec, frame, fps) -> per-component state. No DOM, no clock, no randomness.
// Semantics follow OpenMotion motion/frameRenderer.ts `seekToFrame` (MIT, (c) 2026 Yuan-Man; see NOTICE) with these
// deliberate changes: components start at their own delayMs (as in the CSS export) instead of the tree-flattening
// heuristic; easing applies per keyframe segment (as CSS does) instead of once on the whole timeline; string values
// such as "90px" interpolate; parenting (parentId) is real transform inheritance; time remap is supported.
import { clamp01, interpolateKeyframes } from "./easing";
import type { KeyframeProps, KeyValue, MotionComponent, MotionSpec, TimeRemap } from "./spec";
import { DEFAULT_ARTBOARD, TRANSFORM_PROPERTIES, isTransformProperty } from "./spec";

export const DEFAULT_FPS = 30;
const MAX_PARENT_DEPTH = 32;

// ---- timing ----
export type Phase = "before" | "active" | "after";
export interface Timing {
  phase: Phase;
  /** Whether the component draws at this time (fill modes applied). */
  visible: boolean;
  /** 0..1 within the current iteration, direction applied. */
  progress: number;
  iteration: number;
}

/** Piecewise-linear frame mapping, `frame' = f(frame)`, including freeze (rate 0 / freezeAtMs). `local` and result are ms. */
export function remapTime(local: number, remap?: TimeRemap): number {
  if (!remap) return local;
  if (remap.points?.length) {
    const pts = [...remap.points].sort((a, b) => a[0] - b[0]);
    if (local <= pts[0][0]) return pts[0][1];
    for (let i = 0; i < pts.length - 1; i++) {
      const [t0, s0] = pts[i], [t1, s1] = pts[i + 1];
      if (local <= t1) return t1 === t0 ? s1 : s0 + ((s1 - s0) * (local - t0)) / (t1 - t0);
    }
    return pts[pts.length - 1][1];
  }
  const t = remap.freezeAtMs !== undefined ? Math.min(local, remap.freezeAtMs) : local;
  return t * (remap.rate ?? 1);
}

export function componentEndMs(c: Pick<MotionComponent, "delayMs" | "durationMs" | "iterationCount">): number {
  return c.iterationCount === "infinite" ? Infinity : c.delayMs + c.durationMs * c.iterationCount;
}

export function timingAt(c: MotionComponent, ms: number): Timing {
  const local = ms - c.delayMs;
  const dur = Math.max(1, c.durationMs);
  const n = c.iterationCount;
  const fill = c.fillMode;
  const before = local < 0;
  const raw = remapTime(Math.max(0, local), c.timeRemap) / dur;
  const finished = n !== "infinite" && raw >= n;
  const after = !before && finished;
  const phase: Phase = before ? "before" : after ? "after" : "active";
  if (before && fill !== "backwards" && fill !== "both") return { phase, visible: false, progress: 0, iteration: 0 };
  if (after && fill !== "forwards" && fill !== "both") return { phase, visible: false, progress: 1, iteration: Number(n) - 1 };
  let iteration = Math.floor(raw), frac = raw - iteration;
  if (finished) { iteration = Number(n) - 1; frac = 1; }
  const d = c.direction;
  const reversed = d === "reverse" || (d === "alternate" && iteration % 2 === 1) || (d === "alternate-reverse" && iteration % 2 === 0);
  return { phase, visible: true, progress: reversed ? 1 - frac : frac, iteration };
}

// ---- component state ----
export interface ComponentState {
  id: string;
  visible: boolean;
  progress: number;
  /** Interpolated keyframe properties (transform, opacity, blur, styles, "grade.*"). */
  props: KeyframeProps;
  opacity: number;
  /** Local CSS transform (position offset + keyframed transform), "none" if identity. */
  transform: string;
  /** Non-transform animated properties, ready to merge into the element style (blur excluded). */
  styles: Record<string, KeyValue>;
  blur: number;
}

const num = (v: KeyValue | undefined, fallback = 0): number => {
  if (typeof v === "number") return v;
  if (typeof v === "string") {
    const m = v.match(/^\s*(-?\d*\.?\d+)/);
    if (m) return parseFloat(m[1]);
  }
  return fallback;
};

function px(v: KeyValue | undefined, unit: string): string {
  if (v === undefined) return `0${unit}`;
  if (typeof v === "number") return `${v}${unit}`;
  return /[a-z%]$/i.test(v.trim()) ? v.trim() : `${v}${unit}`;
}

/** Local CSS transform string in OpenMotion's canonical order (translate, scale, rotate, skew). */
export function transformCss(props: KeyframeProps, position?: { x: number; y: number }): string {
  const parts: string[] = [];
  if (position && (position.x || position.y)) parts.push(`translate(${position.x}px, ${position.y}px)`);
  const { translateX: tx, translateY: ty, translateZ: tz } = props;
  if (tx !== undefined || ty !== undefined || tz !== undefined) {
    if (tz !== undefined && num(tz) !== 0) parts.push(`translate3d(${px(tx, "px")}, ${px(ty, "px")}, ${px(tz, "px")})`);
    else parts.push(`translate(${px(tx, "px")}, ${px(ty, "px")})`);
  }
  if (props.scale !== undefined) parts.push(`scale(${num(props.scale, 1)})`);
  else if (props.scaleX !== undefined || props.scaleY !== undefined) parts.push(`scale(${num(props.scaleX, 1)}, ${num(props.scaleY, 1)})`);
  for (const r of ["rotate", "rotateX", "rotateY", "rotateZ", "skewX", "skewY"] as const) {
    if (props[r] !== undefined) parts.push(`${r}(${px(props[r], "deg")})`);
  }
  return parts.length ? parts.join(" ") : "none";
}

/** Evaluate one component at `ms` (timeline milliseconds relative to the motion item start). */
export function evalComponent(c: MotionComponent, ms: number): ComponentState {
  const t = timingAt(c, ms);
  const props: KeyframeProps = c.keyframes.length ? interpolateKeyframes(c.keyframes, t.progress, c.easing) : {};
  const styles: Record<string, KeyValue> = {};
  let opacity = props.opacity !== undefined ? num(props.opacity, 1) : c.style.opacity !== undefined ? num(c.style.opacity, 1) : 1;
  if (c.keyframes.length === 0) opacity = c.style.opacity !== undefined ? num(c.style.opacity, 1) : 1;
  for (const [k, v] of Object.entries(props)) {
    if (v === undefined || k === "opacity" || k === "blur" || isTransformProperty(k) || k.startsWith("grade.")) continue;
    styles[k] = v;
  }
  return {
    id: c.id, visible: t.visible, progress: t.progress, props, opacity: clamp01(opacity), styles,
    transform: transformCss(props, c.position), blur: num(props.blur, 0),
  };
}

// ---- matrices / parenting (column-major 4x4, same layout as CSS matrix3d) ----
export type Mat4 = number[];
export const IDENTITY: Mat4 = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];

export function mul(a: Mat4, b: Mat4): Mat4 {
  const o = new Array<number>(16).fill(0);
  for (let c = 0; c < 4; c++) for (let r = 0; r < 4; r++) {
    let s = 0;
    for (let k = 0; k < 4; k++) s += a[k * 4 + r] * b[c * 4 + k];
    o[c * 4 + r] = s;
  }
  return o;
}
const T = (x: number, y: number, z = 0): Mat4 => [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, x, y, z, 1];
const S = (x: number, y: number): Mat4 => [x, 0, 0, 0, 0, y, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
const rad = (d: number) => (d * Math.PI) / 180;
const RZ = (d: number): Mat4 => { const c = Math.cos(rad(d)), s = Math.sin(rad(d)); return [c, s, 0, 0, -s, c, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]; };
const RX = (d: number): Mat4 => { const c = Math.cos(rad(d)), s = Math.sin(rad(d)); return [1, 0, 0, 0, 0, c, s, 0, 0, -s, c, 0, 0, 0, 0, 1]; };
const RY = (d: number): Mat4 => { const c = Math.cos(rad(d)), s = Math.sin(rad(d)); return [c, 0, -s, 0, 0, 1, 0, 0, s, 0, c, 0, 0, 0, 0, 1]; };
const SKX = (d: number): Mat4 => [1, 0, 0, 0, Math.tan(rad(d)), 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
const SKY = (d: number): Mat4 => [1, Math.tan(rad(d)), 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];

/** Percent translate resolves against the element's own box. */
function lenPx(v: KeyValue | undefined, basis: number): number {
  if (typeof v === "string" && v.trim().endsWith("%")) return (num(v) / 100) * basis;
  return num(v);
}
export function boxOf(c: MotionComponent, artboard = DEFAULT_ARTBOARD): { w: number; h: number } {
  return { w: num(c.style.width, artboard.width), h: num(c.style.height, artboard.height) };
}

/** Local matrix about the element centre: position, then translate, scale, rotate, skew (CSS order). */
export function localMatrix(props: KeyframeProps, position?: { x: number; y: number }, box = { w: 0, h: 0 }): Mat4 {
  let m = IDENTITY;
  if (position) m = mul(m, T(position.x, position.y));
  m = mul(m, T(lenPx(props.translateX, box.w), lenPx(props.translateY, box.h), num(props.translateZ)));
  if (props.scale !== undefined) m = mul(m, S(num(props.scale, 1), num(props.scale, 1)));
  else m = mul(m, S(num(props.scaleX, 1), num(props.scaleY, 1)));
  for (const [k, f] of [["rotate", RZ], ["rotateX", RX], ["rotateY", RY], ["rotateZ", RZ], ["skewX", SKX], ["skewY", SKY]] as const) {
    if (props[k] !== undefined) m = mul(m, f(num(props[k])));
  }
  return m;
}

/** World matrix = parent world x local, walking `parentId` (cycle-safe). Returns IDENTITY-based chain for unknown parents. */
export function worldMatrix(
  comps: Map<string, MotionComponent>, states: Map<string, ComponentState>, id: string, artboard = DEFAULT_ARTBOARD,
): Mat4 {
  const chain: MotionComponent[] = [];
  const seen = new Set<string>();
  let cur = comps.get(id);
  while (cur && !seen.has(cur.id) && chain.length < MAX_PARENT_DEPTH) {
    seen.add(cur.id);
    chain.push(cur);
    cur = cur.parentId ? comps.get(cur.parentId) : undefined;
  }
  let m = IDENTITY;
  for (let i = chain.length - 1; i >= 0; i--) {
    const c = chain[i];
    const st = states.get(c.id);
    m = mul(m, localMatrix(st?.props ?? {}, c.position, boxOf(c, artboard)));
  }
  return m;
}

export const isIdentity = (m: Mat4) => m.every((v, i) => Math.abs(v - IDENTITY[i]) < 1e-9);
export const matrix3d = (m: Mat4) => `matrix3d(${m.map((v) => +v.toFixed(6)).join(",")})`;

export function hasParent(c: MotionComponent, comps: Map<string, MotionComponent>): boolean {
  return !!c.parentId && comps.has(c.parentId);
}

// ---- frame snapshot ----
export interface LayerSnapshot extends ComponentState {
  component: MotionComponent;
  /** Present only for parented components: the full inherited transform as matrix3d. */
  worldTransform: string | null;
}
export interface FrameSnapshot { frame: number; timeMs: number; fps: number; layers: LayerSnapshot[] }

export function specDurationMs(spec: MotionSpec): number {
  let end = 0;
  for (const c of spec.components) {
    const e = componentEndMs(c);
    end = Math.max(end, e === Infinity ? c.delayMs + c.durationMs : e);
  }
  return end;
}
export const specDurationFrames = (spec: MotionSpec, fps = DEFAULT_FPS) => Math.max(1, Math.ceil((specDurationMs(spec) / 1000) * fps));

/** The deterministic core: same (spec, frame, fps) always yields the same snapshot. Layers are in orderIndex order. */
export function seekToFrame(spec: MotionSpec, frame: number, fps = DEFAULT_FPS): FrameSnapshot {
  const ms = (frame / fps) * 1000;
  const comps = new Map(spec.components.map((c) => [c.id, c]));
  const states = new Map(spec.components.map((c) => [c.id, evalComponent(c, ms)]));
  const artboard = spec.artboard ?? DEFAULT_ARTBOARD;
  const ordered = [...spec.components].sort((a, b) => a.orderIndex - b.orderIndex);
  const layers = ordered.map((c): LayerSnapshot => {
    const st = states.get(c.id)!;
    const parented = hasParent(c, comps);
    return { ...st, component: c, worldTransform: parented ? matrix3d(worldMatrix(comps, states, c.id, artboard)) : null };
  });
  return { frame, timeMs: ms, fps, layers };
}

export function renderFrameRange(spec: MotionSpec, start: number, end: number, fps = DEFAULT_FPS): FrameSnapshot[] {
  const out: FrameSnapshot[] = [];
  for (let f = start; f <= end; f++) out.push(seekToFrame(spec, f, fps));
  return out;
}

/** The frame with the most visible, mid-animation content: a good gallery thumbnail. */
export function findThumbnailFrame(spec: MotionSpec, fps = DEFAULT_FPS): number {
  const total = specDurationFrames(spec, fps);
  const step = Math.max(1, Math.floor(total / 60));
  let best = 0, bestScore = -1;
  for (let f = 0; f < total; f += step) {
    const score = seekToFrame(spec, f, fps).layers.reduce(
      (s, l) => s + (l.visible && !l.component.isNull ? l.opacity * (1 - Math.abs(l.progress - 0.6)) : 0), 0);
    if (score > bestScore) { bestScore = score; best = f; }
  }
  return best;
}

export { TRANSFORM_PROPERTIES };
