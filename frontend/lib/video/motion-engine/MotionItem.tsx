// Renders a motion spec as a pure function of the frame. `MotionFrame` has no Remotion hooks (so it works in
// renderToStaticMarkup and tests); `MotionItem` binds it to useCurrentFrame() for the Player and the MP4 renderer.
import React, { useMemo } from "react";
import { CameraMotionBlur } from "@remotion/motion-blur";
import { useCurrentFrame, useVideoConfig } from "remotion";
import {
  GradeFilter, MaskedLayer, type MatteSource, ParticleLayer, ShaderCanvas, isGradeIdentity, resolveGrade, resolveMasks, textAnimatorStates, textUnits,
} from "./effects";
import { DEFAULT_FPS, seekToFrame, specDurationFrames, type FrameSnapshot, type LayerSnapshot } from "./render";
import { DEFAULT_ARTBOARD, formatValue, normalizeComponent, type KeyframeProps, type MotionSpec } from "./spec";
import { instantiate, subst, type TemplateParams } from "./templates";

/** The `motion` timeline item payload (see types.ts MotionItem). */
export type MotionItemData = { motion?: MotionSpec; templateId?: string | null; params?: TemplateParams };

const UNITLESS = new Set(["fontWeight", "opacity", "zIndex", "flexGrow", "flexShrink", "order", "lineHeight"]);
const TAGS = new Set(["div", "span", "p", "h1", "h2", "h3", "button", "section", "figure"]);

/** Explicit components win; otherwise `templateId` (+ `params`) is instantiated. "$token" strings are substituted. */
export function resolveMotionSpec(item: MotionItemData): MotionSpec {
  const m = item.motion;
  const base: MotionSpec = m?.components?.length
    ? { ...m, components: m.components.map((c, i) => normalizeComponent(c, i)) }
    : item.templateId ? instantiate(item.templateId, { ...item.params, tokens: { ...m?.tokens, ...item.params?.tokens } }) : { components: [], ...m };
  const tokens = { ...m?.tokens, ...base.tokens };
  if (!Object.keys(tokens).length || !m?.components?.length) return base;
  return {
    ...base,
    components: base.components.map((c) => ({
      ...c,
      style: Object.fromEntries(Object.entries(c.style).map(([k, v]) => [k, subst(v, tokens)])),
      keyframes: c.keyframes.map((k) => ({
        ...k,
        properties: Object.fromEntries(Object.entries(k.properties).map(([p, v]) => [p, v === undefined ? v : subst(v, tokens)])),
      })),
    })),
  };
}

export const specFrames = (item: MotionItemData, fps = DEFAULT_FPS) => specDurationFrames(resolveMotionSpec(item), fps);

type Ctx = { timeMs: number; spec: MotionSpec; fps: number; interactive: boolean; aw: number; ah: number; byId: Map<string, LayerSnapshot> };

function cssStyle(style: Record<string, string | number>): React.CSSProperties {
  const out: Record<string, string | number> = {};
  for (const [k, v] of Object.entries(style)) {
    if (k.startsWith("_")) continue;
    out[k] = typeof v === "number" && !UNITLESS.has(k) ? `${v}px` : v;
  }
  return out as React.CSSProperties;
}

const safeId = (s: string) => s.replace(/[^a-zA-Z0-9_-]/g, "_");

function ElementView({ layer, ctx }: { layer: LayerSnapshot; ctx: Ctx }) {
  const c = layer.component;
  const style: Record<string, unknown> = { ...cssStyle(c.style) };
  for (const [k, v] of Object.entries(layer.styles)) style[k] = formatValue(k, v);
  style.opacity = layer.opacity;
  if (layer.worldTransform) { style.transform = layer.worldTransform; style.transformOrigin = "50% 50%"; }
  else if (layer.transform !== "none") style.transform = layer.transform;
  const grade = resolveGrade(c.grade, layer.props as KeyframeProps);
  const gradeOn = !!c.grade || Object.keys(layer.props).some((k) => k.startsWith("grade."));
  const filters = [c.style.filter, layer.blur > 0 ? `blur(${layer.blur}px)` : "", gradeOn && !isGradeIdentity(grade) ? `url(#om-g-${safeId(c.id)})` : ""].filter(Boolean);
  if (filters.length) style.filter = filters.join(" ");

  const content = typeof c.style._content === "string" ? c.style._content : "";
  const tag = typeof c.style._tag === "string" && TAGS.has(c.style._tag) ? c.style._tag : "div";
  let children: React.ReactNode = content || null;
  if (c.textAnimator && content) {
    const units = textUnits(content, c.textAnimator.unit ?? "char");
    const states = textAnimatorStates(c.textAnimator, c, units.length, layer.progress);
    children = units.map((u, i) => {
      if (!u.animate) return <span key={i} style={{ whiteSpace: "pre" }}>{u.text}</span>;
      const p = states[i];
      const s: Record<string, unknown> = { display: "inline-block", whiteSpace: "pre" };
      const t = layerTransform(p);
      if (t !== "none") s.transform = t;
      if (p.opacity !== undefined) s.opacity = p.opacity;
      if (p.blur !== undefined) s.filter = `blur(${p.blur}px)`;
      return <span key={i} style={s}>{u.text}</span>;
    });
  }
  const ms = Math.max(0, layer.progress * c.durationMs);
  const extra: React.ReactNode[] = [];
  if (c.particles) extra.push(<ParticleLayer key="p" cfg={c.particles} ms={ctxTimeMs(ctx, layer)} />);
  if (c.shader) extra.push(<ShaderCanvas key="s" layer={c.shader} timeSec={(ctxTimeMs(ctx, layer) || ms) / 1000} width={num(c.style.width, ctx.aw)} height={num(c.style.height, ctx.ah)} />);
  return (
    <>
      {gradeOn && !isGradeIdentity(grade) && <GradeFilter id={`om-g-${safeId(c.id)}`} grade={grade} />}
      {React.createElement(tag, { style, "data-om-id": c.id }, children, ...extra)}
    </>
  );
}

const num = (v: unknown, d: number) => (typeof v === "number" ? v : typeof v === "string" && /^-?\d*\.?\d+/.test(v) ? parseFloat(v) : d);
const ctxTimeMs = (ctx: Ctx, layer: LayerSnapshot) => Math.max(0, ctx.timeMs - layer.component.delayMs);

function layerTransform(p: KeyframeProps): string {
  const parts: string[] = [];
  const u = (k: string, unit: string) => (p[k] === undefined ? null : `${k}(${typeof p[k] === "number" ? `${p[k]}${unit}` : p[k]})`);
  for (const [k, unit] of [["translateX", "px"], ["translateY", "px"], ["scale", ""], ["scaleX", ""], ["scaleY", ""], ["rotate", "deg"], ["skewX", "deg"], ["skewY", "deg"]] as const) {
    const s = u(k, unit);
    if (s) parts.push(s);
  }
  return parts.length ? parts.join(" ") : "none";
}

/** In-flow components share one centred flex row (like the OpenMotion HTML export); absolute/masked ones get their own layer. */
const isFlow = (l: LayerSnapshot) => {
  const c = l.component;
  return c.style.position !== "absolute" && c.style.position !== "fixed" && !c.masks?.length && !c.matte && !c.position && !c.shader && !c.particles && !c.motionBlur;
};

function matteSource(l: LayerSnapshot): MatteSource {
  const s = l.component.style;
  const r = typeof s.borderRadius === "string" && s.borderRadius.trim() === "50%";
  return {
    width: num(s.width, 100), height: num(s.height, 100), radius: r ? 0 : num(s.borderRadius, 0), ellipse: r,
    fill: typeof s.backgroundColor === "string" ? s.backgroundColor : "#fff", opacity: l.visible ? l.opacity : 0, transform: l.transform,
  };
}

function LayerView({ layer, ctx }: { layer: LayerSnapshot; ctx: Ctx }): React.ReactElement | null {
  const c = layer.component;
  if (c.isNull || !layer.visible || c.hidden) return null;
  if (isFlow(layer)) return <ElementView key={c.id} layer={layer} ctx={ctx} />;
  let node: React.ReactNode = (
    <div key={c.id} style={{ position: "absolute", inset: 0, display: "flex", alignItems: "center", justifyContent: "center" }}>
      <ElementView layer={layer} ctx={ctx} />
    </div>
  );
  if (c.matte) {
    const src = ctx.byId.get(c.matte.sourceId);
    if (src) {
      node = (
        <MaskedLayer id={`om-${safeId(c.id)}-t`} width={ctx.aw} height={ctx.ah} matte={{ mode: c.matte.mode, source: matteSource(src) }}>
          {node}
        </MaskedLayer>
      );
    }
  }
  if (c.masks?.length) {
    node = (
      <MaskedLayer id={`om-${safeId(c.id)}`} width={ctx.aw} height={ctx.ah} masks={resolveMasks(c.masks, layer.progress, c)}>
        {node}
      </MaskedLayer>
    );
  }
  return <React.Fragment key={c.id}>{node}</React.Fragment>;
}

/** A layer re-evaluated at whatever frame Remotion's CameraMotionBlur gives it (sub-frame sampling). */
const LiveLayer: React.FC<{ id: string; spec: MotionSpec; fps: number; aw: number; ah: number }> = ({ id, spec, fps, aw, ah }) => {
  const frame = useCurrentFrame();
  const snap = seekToFrame(spec, frame, fps);
  const ctx = makeCtx(spec, snap, fps, true, aw, ah);
  const layer = ctx.byId.get(id);
  return layer ? <LayerView layer={layer} ctx={ctx} /> : null;
};

function makeCtx(spec: MotionSpec, snap: FrameSnapshot, fps: number, interactive: boolean, aw: number, ah: number): Ctx {
  const ctx: Ctx = { timeMs: snap.timeMs, spec, fps, interactive, aw, ah, byId: new Map(snap.layers.map((l) => [l.id, l])) };
  return ctx;
}

/**
 * One frame of a motion spec. Pure: identical props give identical markup (hash-testable).
 * `interactive` enables Remotion-hook based effects (motion blur); leave false for server rendering of static markup.
 */
export const MotionFrame: React.FC<{ spec: MotionSpec; frame: number; fps?: number; width?: number; height?: number; interactive?: boolean }> = ({
  spec, frame, fps = DEFAULT_FPS, width, height, interactive = false,
}) => {
  const ab = spec.artboard ?? DEFAULT_ARTBOARD;
  const snap = seekToFrame(spec, frame, fps);
  const ctx = makeCtx(spec, snap, fps, interactive, ab.width, ab.height);
  const renderLayer = (l: LayerSnapshot) => {
    const blur = l.component.motionBlur;
    if (interactive && blur && !l.component.isNull && l.visible && !l.component.matte) {
      const o = typeof blur === "object" ? blur : {};
      return (
        <CameraMotionBlur key={l.id} samples={o.samples ?? 10} shutterAngle={o.shutterAngle ?? 180}>
          <LiveLayer id={l.id} spec={spec} fps={fps} aw={ab.width} ah={ab.height} />
        </CameraMotionBlur>
      );
    }
    return <LayerView key={l.id} layer={l} ctx={ctx} />;
  };
  const scale = width && height ? Math.min(width / ab.width, height / ab.height) : 1;
  return (
    <div style={{ position: "absolute", inset: 0, overflow: "hidden" }}>
      <div
        style={{
          position: "absolute", left: "50%", top: "50%", width: ab.width, height: ab.height,
          transform: `translate(-50%, -50%) scale(${+scale.toFixed(6)})`, transformOrigin: "50% 50%",
          background: (ab as { background?: string }).background, overflow: "hidden",
        }}
      >
        <div style={{ position: "absolute", inset: 0, display: "flex", flexWrap: "nowrap", alignItems: "center", justifyContent: "center", gap: 24 }}>
          {snap.layers.filter(isFlow).map((l) => renderLayer(l))}
        </div>
        {snap.layers.filter((l) => !isFlow(l)).map((l) => renderLayer(l))}
      </div>
    </div>
  );
};

/** The Remotion-facing component for `{type:"motion"}` timeline items. Time is local to the item's Sequence. */
export const MotionItem: React.FC<{ item: MotionItemData }> = ({ item }) => {
  const frame = useCurrentFrame();
  const { fps, width, height } = useVideoConfig();
  const spec = useMemo(() => resolveMotionSpec(item), [item]);
  return <MotionFrame spec={spec} frame={frame} fps={fps} width={width} height={height} interactive />;
};
