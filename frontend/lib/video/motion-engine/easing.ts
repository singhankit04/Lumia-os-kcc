// Easing presets, cubic-bezier/spring solvers, keyframe interpolation and a seeded PRNG.
// Ported from OpenMotion shared/motion/easing.ts + motion/frameRenderer.ts (MIT, (c) 2026 Yuan-Man; see NOTICE).
// Everything here is a pure function: no wall clock, no Math.random.
import type { Keyframe, KeyframeProps, KeyValue } from "./spec";

export const EASING_PRESETS = [
  "linear", "ease", "ease-in", "ease-out", "ease-in-out", "ease-in-quad", "ease-out-quad", "ease-in-out-quad",
  "ease-in-cubic", "ease-out-cubic", "ease-in-out-cubic", "bounce", "back", "elastic", "snappy", "smooth", "soft",
] as const;
export type EasingPreset = (typeof EASING_PRESETS)[number];

export type Easing =
  | { type: "preset"; name: EasingPreset }
  | { type: "bezier"; p1: [number, number]; p2: [number, number] }
  | { type: "spring"; stiffness: number; damping: number; mass?: number };

const NATIVE_BEZIER: Record<string, [number, number, number, number]> = {
  ease: [0.25, 0.1, 0.25, 1], "ease-in": [0.42, 0, 1, 1], "ease-out": [0, 0, 0.58, 1], "ease-in-out": [0.42, 0, 0.58, 1],
};
/** CSS cubic-bezier approximation for presets that aren't native CSS keywords. */
export const PRESET_BEZIER: Record<string, [number, number, number, number]> = {
  "ease-in-quad": [0.11, 0, 0.5, 0], "ease-out-quad": [0.5, 1, 0.89, 1], "ease-in-out-quad": [0.45, 0, 0.55, 1],
  "ease-in-cubic": [0.32, 0, 0.67, 0], "ease-out-cubic": [0.33, 1, 0.68, 1], "ease-in-out-cubic": [0.65, 0, 0.35, 1],
  bounce: [0.68, -0.6, 0.32, 1.6], back: [0.34, 1.56, 0.64, 1], elastic: [0.5, -0.6, 0.1, 1.4],
  snappy: [0.2, 0.8, 0.2, 1], smooth: [0.45, 0, 0.15, 1], soft: [0.4, 0, 0.6, 1],
};

export const easingPreset = (name: EasingPreset): Easing => ({ type: "preset", name });
export const easingBezier = (p1: [number, number], p2: [number, number]): Easing => ({ type: "bezier", p1, p2 });
export const easingSpring = (stiffness: number, damping: number, mass = 1): Easing => ({ type: "spring", stiffness, damping, mass });

/** Convert an easing to a CSS animation-timing-function string. */
export function easingToCss(easing: Easing): string {
  switch (easing.type) {
    case "preset": {
      if (["linear", "ease", "ease-in", "ease-out", "ease-in-out"].includes(easing.name)) return easing.name;
      const bz = PRESET_BEZIER[easing.name];
      return bz ? `cubic-bezier(${bz.join(", ")})` : "ease";
    }
    case "bezier":
      return `cubic-bezier(${easing.p1[0]}, ${easing.p1[1]}, ${easing.p2[0]}, ${easing.p2[1]})`;
    case "spring": {
      const r = easing.damping / (2 * Math.sqrt(easing.stiffness * (easing.mass ?? 1)));
      return r >= 1 ? "cubic-bezier(0.22, 1, 0.36, 1)" : "cubic-bezier(0.34, 1.56, 0.64, 1)";
    }
  }
}

export function isBouncyEasing(easing: Easing): boolean {
  if (easing.type === "preset") return ["bounce", "back", "elastic"].includes(easing.name);
  if (easing.type === "bezier") return easing.p2[1] > 1 || easing.p1[1] < 0;
  return easing.damping / (2 * Math.sqrt(easing.stiffness * (easing.mass ?? 1))) < 1;
}

const bez = (t: number, p1: number, p2: number) => {
  const c = 1 - t;
  return 3 * c * c * t * p1 + 3 * c * t * t * p2 + t * t * t;
};
const dbez = (t: number, p1: number, p2: number) => {
  const c = 1 - t;
  return 3 * c * c * p1 + 6 * c * t * (p2 - p1) + 3 * t * t * (1 - p2);
};

/** Same algorithm as CSS cubic-bezier (Newton-Raphson with bisection fallback). */
export function cubicBezier(x1: number, y1: number, x2: number, y2: number): (t: number) => number {
  return (x) => {
    if (x <= 0) return 0;
    if (x >= 1) return 1;
    let t = x;
    for (let i = 0; i < 8; i++) {
      const err = bez(t, x1, x2) - x;
      if (Math.abs(err) < 1e-6) return bez(t, y1, y2);
      const d = dbez(t, x1, x2);
      if (Math.abs(d) < 1e-6) break;
      t -= err / d;
    }
    let lo = 0, hi = 1;
    t = x;
    for (let i = 0; i < 40; i++) {
      const v = bez(t, x1, x2);
      if (Math.abs(v - x) < 1e-6) break;
      if (v < x) lo = t; else hi = t;
      t = (lo + hi) / 2;
    }
    return bez(t, y1, y2);
  };
}

/** Spring easing (under/critically/over-damped). Progress 1 maps to the ~2% settling time, so the overshoot is visible. */
export function springFn(stiffness: number, damping: number, mass = 1): (t: number) => number {
  const w0 = Math.sqrt(stiffness / mass);
  const zeta = damping / (2 * Math.sqrt(stiffness * mass));
  return (p) => {
    if (p <= 0) return 0;
    if (p >= 1) return 1;
    const slow = zeta >= 1 ? w0 * (zeta - Math.sqrt(zeta * zeta - 1)) : zeta * w0;
    const t = (p * 4) / Math.max(1e-6, slow);
    if (zeta >= 1) {
      if (zeta === 1) return 1 - (1 + w0 * t) * Math.exp(-w0 * t);
      const s = Math.sqrt(zeta * zeta - 1);
      const a = -w0 * (zeta - s), b = -w0 * (zeta + s);
      return 1 - (b * Math.exp(a * t) - a * Math.exp(b * t)) / (b - a);
    }
    const wd = w0 * Math.sqrt(1 - zeta * zeta);
    return 1 - Math.exp(-zeta * w0 * t) * (Math.cos(wd * t) + ((zeta * w0) / wd) * Math.sin(wd * t));
  };
}

const easeCache = new Map<string, (t: number) => number>();
/** Easing -> progress function (0..1 in, ~0..1 out; may overshoot for back/elastic/spring). */
export function resolveEasing(easing: Easing | undefined): (t: number) => number {
  if (!easing) return (t) => t;
  const key = JSON.stringify(easing);
  const hit = easeCache.get(key);
  if (hit) return hit;
  let fn: (t: number) => number = (t) => t;
  if (easing.type === "preset") {
    const b = NATIVE_BEZIER[easing.name] ?? PRESET_BEZIER[easing.name];
    if (b) fn = cubicBezier(b[0], b[1], b[2], b[3]);
  } else if (easing.type === "bezier") fn = cubicBezier(easing.p1[0], easing.p1[1], easing.p2[0], easing.p2[1]);
  else if (easing.type === "spring") fn = springFn(easing.stiffness, easing.damping, easing.mass ?? 1);
  easeCache.set(key, fn);
  return fn;
}

export const clamp01 = (n: number) => (n < 0 ? 0 : n > 1 ? 1 : n);
export const lerp = (a: number, b: number, t: number) => a + (b - a) * t;

// ---- value interpolation ----
const NUM = /-?\d*\.?\d+(?:e-?\d+)?/gi;

function hexToRgba(s: string): string {
  return s.replace(/#([0-9a-f]{8}|[0-9a-f]{6}|[0-9a-f]{3,4})\b/gi, (_, h: string) => {
    if (h.length <= 4) h = h.split("").map((c) => c + c).join("");
    const n = (i: number) => parseInt(h.slice(i, i + 2), 16);
    return `rgba(${n(0)}, ${n(2)}, ${n(4)}, ${h.length === 8 ? +(n(6) / 255).toFixed(4) : 1})`;
  });
}
const round = (n: number) => Math.round(n * 10000) / 10000;

/** Interpolate numbers, "12px"/"-50%" strings, colours and numeric function strings (inset(), box-shadow...). Otherwise snaps at 0.5. */
export function interpolateValue(a: KeyValue, b: KeyValue, t: number): KeyValue {
  if (typeof a === "number" && typeof b === "number") return round(lerp(a, b, t));
  const sa = hexToRgba(String(a)), sb = hexToRgba(String(b));
  const na = sa.match(NUM), nb = sb.match(NUM);
  const skeletonA = sa.replace(NUM, "#"), skeletonB = sb.replace(NUM, "#");
  if (na && nb && na.length === nb.length && skeletonA === skeletonB) {
    let i = 0;
    return skeletonA.replace(/#/g, () => {
      const v = lerp(parseFloat(na[i]), parseFloat(nb[i]), t);
      i++;
      return String(round(v));
    });
  }
  // number <-> "<number><unit>": treat the number as carrying the other side's unit
  if (na && nb && na.length === 1 && nb.length === 1) {
    const ua = sa.replace(NUM, ""), ub = sb.replace(NUM, "");
    if (ua === "" || ub === "" || ua === ub) return `${round(lerp(parseFloat(na[0]), parseFloat(nb[0]), t))}${ua || ub}`;
  }
  return t >= 0.5 ? b : a;
}

export const DEFAULT_PROP: Record<string, KeyValue> = {
  opacity: 1, scale: 1, scaleX: 1, scaleY: 1, translateX: 0, translateY: 0, translateZ: 0, rotate: 0, rotateX: 0, rotateY: 0,
  rotateZ: 0, skewX: 0, skewY: 0, blur: 0,
};

/**
 * Resolve every property at `progress` (0..1 of one animation cycle). CSS semantics: each property tweens between the
 * keyframes that define it, with the easing of the keyframe that starts the segment (falling back to `defaultEasing`).
 */
export function interpolateKeyframes(keyframes: Keyframe[], progress: number, defaultEasing?: Easing): KeyframeProps {
  const out: KeyframeProps = {};
  if (!keyframes.length) return out;
  const sorted = [...keyframes].sort((a, b) => a.offset - b.offset);
  const names = new Set<string>();
  for (const k of sorted) for (const n of Object.keys(k.properties)) if (k.properties[n] !== undefined) names.add(n);
  const p = clamp01(progress);
  for (const name of names) {
    const pts = sorted.filter((k) => k.properties[name] !== undefined);
    if (pts[0].offset > 0 && name in DEFAULT_PROP) pts.unshift({ offset: 0, properties: { [name]: DEFAULT_PROP[name] } });
    if (p <= pts[0].offset) { out[name] = pts[0].properties[name]; continue; }
    const last = pts[pts.length - 1];
    if (p >= last.offset) { out[name] = last.properties[name]; continue; }
    for (let i = 0; i < pts.length - 1; i++) {
      const a = pts[i], b = pts[i + 1];
      if (p >= a.offset && p <= b.offset) {
        const span = b.offset - a.offset;
        const raw = span > 0 ? (p - a.offset) / span : 1;
        out[name] = interpolateValue(a.properties[name]!, b.properties[name]!, resolveEasing(a.easing ?? defaultEasing)(raw));
        break;
      }
    }
  }
  return out;
}

// ---- seeded PRNG (the only randomness allowed in motion code) ----
export function hashString(s: string): number {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); }
  return h >>> 0;
}
/** mulberry32: returns a function yielding floats in [0,1), identical on every platform. */
export function seededRandom(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Cubic-bezier control points [x1,y1,x2,y2] approximating any easing (used by Lottie / CSS exporters). */
export function easingBezierPoints(easing: Easing | undefined): [number, number, number, number] {
  if (!easing) return [0, 0, 1, 1];
  if (easing.type === "bezier") return [easing.p1[0], easing.p1[1], easing.p2[0], easing.p2[1]];
  if (easing.type === "spring") return isBouncyEasing(easing) ? [0.34, 1.56, 0.64, 1] : [0.22, 1, 0.36, 1];
  if (easing.name === "linear") return [0, 0, 1, 1];
  return NATIVE_BEZIER[easing.name] ?? PRESET_BEZIER[easing.name] ?? [0, 0, 1, 1];
}
