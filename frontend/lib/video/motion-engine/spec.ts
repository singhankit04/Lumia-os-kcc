// Motion spec types + unit helpers. Ported from OpenMotion shared/motion/{spec,transform}.ts and motion/units.ts
// (MIT, (c) 2026 Yuan-Man; see NOTICE). zod was dropped: the backend validates, `normalizeComponent` fills defaults.
import type { Easing } from "./easing";
import { easingPreset } from "./easing";

export const TRANSFORM_PROPERTIES = [
  "translateX", "translateY", "translateZ", "scale", "scaleX", "scaleY",
  "rotate", "rotateX", "rotateY", "rotateZ", "skewX", "skewY",
] as const;
export const NON_TRANSFORM_PROPERTIES = [
  "opacity", "blur", "color", "backgroundColor", "width", "height", "borderRadius", "fontSize",
  "letterSpacing", "boxShadow", "clipPath",
] as const;
export type TransformProperty = (typeof TRANSFORM_PROPERTIES)[number] | (typeof NON_TRANSFORM_PROPERTIES)[number];
export const isTransformProperty = (p: string): boolean => (TRANSFORM_PROPERTIES as readonly string[]).includes(p);

/** Numbers are unitless (unit inferred per property), strings pass through. */
export type KeyValue = number | string;
/** Keyframe property bag. Besides TransformProperty, "grade.<param>" keys animate colour grading. */
export type KeyframeProps = Record<string, KeyValue | undefined>;
export type Keyframe = { offset: number; properties: KeyframeProps; easing?: Easing };

export type Direction = "normal" | "reverse" | "alternate" | "alternate-reverse";
export type FillMode = "none" | "forwards" | "backwards" | "both";
export type IterationCount = number | "infinite";
export type Style = Record<string, string | number>;

// ---- effects (declared by OpenMotion, implemented in effects.tsx / MotionItem.tsx) ----
export type MaskShape =
  | { type: "rect"; x: number; y: number; width: number; height: number; radius?: number }
  | { type: "ellipse"; cx: number; cy: number; rx: number; ry: number }
  | { type: "polygon"; points: [number, number][] }
  | { type: "path"; d: string };
/** Coordinates are artboard px (top-left origin). `animate` keyframes (offset over the component's progress) tween numeric
 *  shape fields (x,y,width,height,cx,cy,rx,ry), plus `feather` (px blur) and `opacity`. */
export type Mask = { id: string; mode?: "add" | "subtract"; shape: MaskShape; feather?: number; opacity?: number; animate?: Keyframe[] };
/** Track matte: another component (usually `hidden`) defines this layer's visibility. */
export type Matte = { sourceId: string; mode: "alpha" | "alpha-inverted" | "luma" | "luma-inverted" };
export type MotionBlur = { samples?: number; shutterAngle?: number };
/** Frame mapping. `rate` scales time, `freezeAtMs` holds a frame; `points` is a piecewise-linear curve [localMs, sourceMs]. */
export type TimeRemap = { rate?: number; freezeAtMs?: number; points?: [number, number][] };
export type Grade = {
  exposure?: number; brightness?: number; contrast?: number; saturation?: number; hue?: number;
  temperature?: number; tint?: number; gamma?: number; invert?: number; sepia?: number;
};
export type TextAnimator = {
  unit?: "char" | "word" | "line"; staggerMs?: number; order?: "forward" | "reverse" | "center" | "random";
  seed?: number; durationMs?: number; easing?: Easing; keyframes: Keyframe[];
};
export type ParticleEmitter = {
  count: number; seed?: number; lifeMs: number; spawnMs?: number; loop?: boolean;
  originX?: number; originY?: number; angle?: number; spread?: number;
  speed?: [number, number]; gravity?: number; size?: [number, number]; sizeEnd?: number;
  colors?: string[]; shape?: "circle" | "square"; fadeOut?: boolean;
};
export type ShaderLayer = {
  id?: "plasma" | "gradient" | "noise" | "rings" | "aurora"; fragment?: string;
  uniforms?: Record<string, number>; colors?: [string, string]; blend?: string;
};

/** One animatable element (or null object / emitter / shader layer). */
export type MotionComponent = {
  id: string;
  name: string;
  templateId?: string | null;
  durationMs: number;
  delayMs: number;
  iterationCount: IterationCount;
  direction: Direction;
  fillMode: FillMode;
  easing: Easing;
  keyframes: Keyframe[];
  style: Style;
  orderIndex: number;
  /** Transform inheritance: world = parent world x local. Opacity/masks do not inherit. */
  parentId: string | null;
  /** Offset (artboard px) from artboard centre, applied before the keyframed transform. */
  position?: { x: number; y: number };
  /** Null object: contributes a transform to its children, draws nothing. */
  isNull?: boolean;
  hidden?: boolean;
  motionBlur?: MotionBlur | boolean;
  masks?: Mask[];
  matte?: Matte;
  timeRemap?: TimeRemap;
  grade?: Grade;
  textAnimator?: TextAnimator;
  particles?: ParticleEmitter;
  shader?: ShaderLayer;
};

export type MotionSpec = {
  components: MotionComponent[];
  tokens?: Record<string, string | number>;
  /** Design canvas the templates are authored for (px). Scaled to fit the video frame. Default 640x360. */
  artboard?: { width: number; height: number; background?: string };
};

export const DEFAULT_ARTBOARD = { width: 640, height: 360 };

/** Fill defaults on a (possibly partial) component, e.g. one coming from the agent or the editor. */
export function normalizeComponent(c: Partial<MotionComponent> & { id: string }, index = 0): MotionComponent {
  return {
    name: c.id, templateId: null, durationMs: 800, delayMs: 0, iterationCount: 1, direction: "normal", fillMode: "forwards",
    easing: easingPreset("ease-out"), keyframes: [], style: {}, orderIndex: index, parentId: null,
    ...c,
  } as MotionComponent;
}

// ---- units (OpenMotion motion/units.ts) ----
const UNITS: Record<string, string> = {
  translateX: "px", translateY: "px", translateZ: "px", rotate: "deg", rotateX: "deg", rotateY: "deg", rotateZ: "deg",
  skewX: "deg", skewY: "deg", borderRadius: "px", width: "px", height: "px", fontSize: "px", letterSpacing: "px", blur: "px",
};
export function formatValue(prop: string, value: KeyValue): string {
  return typeof value === "string" ? value : `${value}${UNITS[prop] ?? ""}`;
}
/** Build a CSS `transform` string from transform-family properties present in a frame. */
export function buildTransformString(props: Record<string, KeyValue | undefined>): string | null {
  const parts: string[] = [];
  for (const p of TRANSFORM_PROPERTIES) {
    const v = props[p];
    if (v !== undefined) parts.push(`${p}(${formatValue(p, v)})`);
  }
  return parts.length ? parts.join(" ") : null;
}
