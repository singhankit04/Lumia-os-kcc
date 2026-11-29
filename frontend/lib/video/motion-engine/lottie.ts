// Lottie (bodymovin 5.7) export. Ported from OpenMotion export/lottie.ts (MIT, (c) 2026 Yuan-Man; see NOTICE),
// decoupled from the database and fixed: in/out bezier handles were swapped, each layer now draws a shape (rect or
// ellipse filled with backgroundColor), % offsets resolve against the artboard, and parentId maps to Lottie parenting.
// Limits: one iteration of each component is exported; masks, shaders, particles and grading are not representable.
import { easingBezierPoints, interpolateKeyframes } from "./easing";
import type { KeyframeProps, MotionComponent, MotionSpec } from "./spec";
import { DEFAULT_ARTBOARD } from "./spec";
import { boxOf } from "./render";

type Num = { a: 0; k: number | number[] } | { a: 1; k: LottieKf[] };
interface LottieKf { t: number; s: number[]; i?: { x: number[]; y: number[] }; o?: { x: number[]; y: number[] } }

const n = (v: unknown, d = 0): number => (typeof v === "number" ? v : typeof v === "string" && /^-?\d*\.?\d+/.test(v) ? parseFloat(v) : d);

function colorOf(s: unknown): number[] {
  const m = String(s ?? "").match(/^#([0-9a-f]{3}|[0-9a-f]{6})$/i);
  if (!m) return [1, 1, 1, 1];
  let h = m[1];
  if (h.length === 3) h = h.split("").map((x) => x + x).join("");
  return [0, 2, 4].map((i) => +(parseInt(h.slice(i, i + 2), 16) / 255).toFixed(4)).concat(1);
}

/** Build one animated Lottie property from the keyframes that touch `names`; static `base` when none do. */
function prop(
  c: MotionComponent, fps: number, delayFrames: number, names: string[], value: (p: KeyframeProps) => number[], base: number[], scalar: boolean,
): Num {
  const offs = [...new Set(c.keyframes.filter((k) => names.some((nm) => k.properties[nm] !== undefined)).map((k) => k.offset))].sort((a, b) => a - b);
  if (offs.length < 2) {
    const v = offs.length === 1 ? value(interpolateKeyframes(c.keyframes, offs[0], c.easing)) : base;
    return { a: 0, k: scalar ? v[0] : v };
  }
  const frames = (c.durationMs / 1000) * fps;
  const kfs: LottieKf[] = offs.map((off, idx) => {
    const v = value(interpolateKeyframes(c.keyframes, off, c.easing));
    const src = c.keyframes.find((k) => k.offset === off && k.easing)?.easing ?? c.easing;
    const [x1, y1, x2, y2] = easingBezierPoints(src);
    const kf: LottieKf = { t: +(delayFrames + off * frames).toFixed(3), s: v };
    if (idx < offs.length - 1) { kf.o = { x: [x1], y: [y1] }; kf.i = { x: [x2], y: [y2] }; }
    return kf;
  });
  return { a: 1, k: kfs };
}

export interface LottieOptions { fps?: number; name?: string }

export function exportLottie(spec: MotionSpec, opts: LottieOptions = {}) {
  const fps = opts.fps ?? 30;
  const ab = spec.artboard ?? DEFAULT_ARTBOARD;
  const ordered = [...spec.components].sort((a, b) => b.orderIndex - a.orderIndex); // Lottie: first layer is on top
  const ind = new Map(ordered.map((c, i) => [c.id, i + 1]));
  let end = 1;
  const layers = ordered.map((c) => {
    const delay = Math.round((c.delayMs / 1000) * fps);
    const frames = Math.max(1, Math.round((c.durationMs / 1000) * fps));
    end = Math.max(end, delay + frames);
    const box = boxOf(c, ab);
    const parented = !!c.parentId && ind.has(c.parentId);
    const cx = parented ? 0 : ab.width / 2, cy = parented ? 0 : ab.height / 2;
    const px = (p: KeyframeProps) => {
      const tx = typeof p.translateX === "string" && p.translateX.endsWith("%") ? (n(p.translateX) / 100) * box.w : n(p.translateX);
      const ty = typeof p.translateY === "string" && p.translateY.endsWith("%") ? (n(p.translateY) / 100) * box.h : n(p.translateY);
      return [cx + (c.position?.x ?? 0) + tx, cy + (c.position?.y ?? 0) + ty, 0];
    };
    const sc = (p: KeyframeProps) => [100 * n(p.scaleX ?? p.scale, 1), 100 * n(p.scaleY ?? p.scale, 1), 100];
    const radius = n(c.style.borderRadius);
    const round = typeof c.style.borderRadius === "string" && c.style.borderRadius.includes("%");
    const shape = round && radius >= 50
      ? { ty: "el", p: { a: 0, k: [0, 0] }, s: { a: 0, k: [box.w, box.h] } }
      : { ty: "rc", p: { a: 0, k: [0, 0] }, s: { a: 0, k: [box.w, box.h] }, r: { a: 0, k: radius } };
    const layer: Record<string, unknown> = {
      ty: 4, ind: ind.get(c.id), nm: c.name, ip: c.fillMode === "backwards" || c.fillMode === "both" ? 0 : delay,
      op: c.fillMode === "forwards" || c.fillMode === "both" ? 1e5 : delay + frames, st: 0, sr: 1, ddd: 0, hd: !!c.hidden || !!c.isNull,
      ks: {
        o: prop(c, fps, delay, ["opacity"], (p) => [100 * n(p.opacity, c.style.opacity === undefined ? 1 : n(c.style.opacity, 1))], [100 * n(c.style.opacity, 1)], true),
        p: prop(c, fps, delay, ["translateX", "translateY"], px, px({}), false),
        a: { a: 0, k: [0, 0, 0] },
        s: prop(c, fps, delay, ["scale", "scaleX", "scaleY"], sc, [100, 100, 100], false),
        r: prop(c, fps, delay, ["rotate", "rotateZ"], (p) => [n(p.rotate ?? p.rotateZ)], [0], true),
      },
      shapes: [{
        ty: "gr", nm: "shape",
        it: [shape, { ty: "fl", c: { a: 0, k: colorOf(c.style.backgroundColor) }, o: { a: 0, k: c.style.backgroundColor ? 100 : 0 } },
          { ty: "tr", p: { a: 0, k: [0, 0] }, a: { a: 0, k: [0, 0] }, s: { a: 0, k: [100, 100] }, r: { a: 0, k: 0 }, o: { a: 0, k: 100 } }],
      }],
    };
    if (parented) layer.parent = ind.get(c.parentId!);
    return layer;
  });
  return { v: "5.7.4", fr: fps, ip: 0, op: end, w: ab.width, h: ab.height, nm: opts.name ?? "Lumia motion", ddd: 0, assets: [], layers };
}

export const exportLottieJson = (spec: MotionSpec, opts: LottieOptions = {}) => JSON.stringify(exportLottie(spec, opts));
