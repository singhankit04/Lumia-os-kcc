"use client";

import clsx from "clsx";
import { Diamond, EyeOff, Redo2, Trash2, Undo2 } from "lucide-react";
import { useCallback, useEffect, useId, useMemo, useState, type ReactNode } from "react";
import { api } from "@/lib/api";
import {
  DEFAULT_ARTBOARD, DEFAULT_PROP, EASING_PRESETS, GRADE_DEFAULTS, easingPreset,
  type Easing, type Grade, type KeyValue, type MotionComponent, type ParticleEmitter, type ShaderLayer, type TextAnimator,
} from "@/lib/video/motion-engine";
import type { MotionItem, VideoProject } from "@/lib/video/types";
import { Color, FIELD, Num, Pick, Row, Section, Slide } from "../fields";
import { usePlayhead } from "../usePlayhead";
import { useTimelineStore } from "../useTimelineStore";
import ExportMenu from "./ExportMenu";
import * as edit from "./motionEdit";
import {
  deleteMotionVersion, editMotion, editableSpec, fitClipToMotion, metaOf, progressAt, propsAt, restoreMotionVersion, saveMotionVersion,
  seekToOffset, selectedComponent, stepMotionHistory, useMotionUi,
} from "./useMotion";

const toNum = (v: KeyValue | undefined, d = 0) => (typeof v === "number" ? v : typeof v === "string" && /^\s*-?\d*\.?\d+/.test(v) ? parseFloat(v) : d);
const isHex = (v: unknown): v is string => typeof v === "string" && /^#[0-9a-f]{6}$/i.test(v);

interface Ctx {
  item: MotionItem;
  comp: MotionComponent;
  /** Evaluated properties at the playhead. */
  props: Record<string, KeyValue | undefined>;
  offset: number;
  set: (fn: (c: MotionComponent) => MotionComponent, key: string) => void;
}

function Toggle({ label, checked, onChange }: { label: string; checked: boolean; onChange: (v: boolean) => void }) {
  return (
    <Row label={label}>
      <input type="checkbox" aria-label={label} checked={checked} onChange={(e) => onChange(e.target.checked)} className="accent-[var(--accent)]" />
    </Row>
  );
}

function Text({ label, value, onChange }: { label: string; value: string; onChange: (v: string) => void }) {
  const id = useId();
  return (
    <Row label={label} htmlFor={id}>
      <input id={id} className={FIELD} value={value} onChange={(e) => onChange(e.target.value)} />
    </Row>
  );
}

/** A keyframable property: shows the value at the playhead; editing keys it (static when it has no keys yet); the diamond toggles a key here. */
function KeyField({ ctx, prop, label, step = 1, min, max, fallback }: { ctx: Ctx; prop: string; label: string; step?: number; min?: number; max?: number; fallback?: number }) {
  const { comp, props, offset, item } = ctx;
  const id = useId();
  const setKey = useMotionUi((s) => s.setKey);
  const value = toNum(props[prop], fallback ?? toNum(DEFAULT_PROP[prop], 0));
  const keys = edit.propertyKeys(comp.keyframes, prop);
  const here = edit.hasKeyAt(comp.keyframes, prop, offset);
  const write = (v: number) => ctx.set((c) => ({ ...c, keyframes: edit.autoKey(c.keyframes, prop, offset, v) }), prop);
  const toggle = () => {
    if (here) ctx.set((c) => ({ ...c, keyframes: edit.deleteKey(c.keyframes, prop, offset) }), `${prop}:key`);
    else {
      ctx.set((c) => ({ ...c, keyframes: edit.upsertKey(c.keyframes, prop, offset, value) }), `${prop}:key`);
      setKey({ prop, offset });
    }
  };
  return (
    <Row label={label} htmlFor={id}>
      <div className="flex items-center gap-1.5">
        <input
          id={id}
          type="number"
          step={step}
          min={min}
          max={max}
          className={`${FIELD} tnum`}
          value={Math.round(value * 1000) / 1000}
          onChange={(e) => Number.isFinite(e.target.valueAsNumber) && write(min !== undefined ? Math.max(min, e.target.valueAsNumber) : e.target.valueAsNumber)}
        />
        <button
          onClick={toggle}
          aria-pressed={here}
          aria-label={`${here ? "Remove" : "Add"} ${label} keyframe at the playhead`}
          title={keys.length ? `${keys.length} keyframe${keys.length > 1 ? "s" : ""}` : "Not animated"}
          className={clsx("grid size-7 shrink-0 place-items-center rounded-full", here ? "text-[var(--accent)]" : keys.length ? "text-fg-2" : "text-fg-3")}
          disabled={!item}
        >
          <Diamond size={13} fill={here ? "currentColor" : keys.length ? "none" : "none"} />
        </button>
      </div>
    </Row>
  );
}

function StyleNum({ ctx, prop, label, step, min }: { ctx: Ctx; prop: string; label: string; step?: number; min?: number }) {
  const v = ctx.comp.style[prop];
  return <Num label={label} value={toNum(v, 0)} step={step} min={min} onChange={(n) => ctx.set((c) => ({ ...c, style: { ...c.style, [prop]: n } }), `style:${prop}`)} />;
}

function StyleColor({ ctx, prop, label }: { ctx: Ctx; prop: string; label: string }) {
  const v = ctx.comp.style[prop];
  if (v === undefined) return null;
  const v6 = isHex(v) ? v : null;
  return v6 ? (
    <Color label={label} value={v6} onChange={(c) => ctx.set((x) => ({ ...x, style: { ...x.style, [prop]: c } }), `style:${prop}`)} />
  ) : (
    <Text label={label} value={String(v)} onChange={(c) => ctx.set((x) => ({ ...x, style: { ...x.style, [prop]: c } }), `style:${prop}`)} />
  );
}

/* ── easing ─────────────────────────────────────────────────────────────── */

const EASING_KINDS = [...EASING_PRESETS.map((p) => ({ id: p as string, label: p })), { id: "bezier", label: "custom bezier" }, { id: "spring", label: "spring" }];
const easingKind = (e: Easing) => (e.type === "preset" ? e.name : e.type);

export function EasingFields({ value, onChange, prefix }: { value: Easing; onChange: (e: Easing) => void; prefix?: string }) {
  const kind = easingKind(value);
  return (
    <>
      <Pick
        label={prefix ?? "Easing"}
        value={kind}
        options={EASING_KINDS}
        onChange={(k) => onChange(k === "bezier" ? { type: "bezier", p1: [0.42, 0], p2: [0.58, 1] } : k === "spring" ? { type: "spring", stiffness: 170, damping: 14, mass: 1 } : easingPreset(k as (typeof EASING_PRESETS)[number]))}
      />
      {value.type === "bezier" && (
        <>
          <Num label="x1" value={value.p1[0]} step={0.05} min={0} max={1} onChange={(n) => onChange(edit.easingFromBezier([n, value.p1[1], value.p2[0], value.p2[1]]))} />
          <Num label="y1" value={value.p1[1]} step={0.05} onChange={(n) => onChange(edit.easingFromBezier([value.p1[0], n, value.p2[0], value.p2[1]]))} />
          <Num label="x2" value={value.p2[0]} step={0.05} min={0} max={1} onChange={(n) => onChange(edit.easingFromBezier([value.p1[0], value.p1[1], n, value.p2[1]]))} />
          <Num label="y2" value={value.p2[1]} step={0.05} onChange={(n) => onChange(edit.easingFromBezier([value.p1[0], value.p1[1], value.p2[0], n]))} />
        </>
      )}
      {value.type === "spring" && (
        <>
          <Num label="Stiffness" value={value.stiffness} min={1} onChange={(n) => onChange({ ...value, stiffness: n })} />
          <Num label="Damping" value={value.damping} min={0.1} onChange={(n) => onChange({ ...value, damping: n })} />
          <Num label="Mass" value={value.mass ?? 1} step={0.1} min={0.1} onChange={(n) => onChange({ ...value, mass: n })} />
        </>
      )}
    </>
  );
}

/* ── effect groups ───────────────────────────────────────────────────────── */

const GRADE_RANGES: Record<keyof Grade, [number, number, number]> = {
  exposure: [-3, 3, 0.1], brightness: [0, 2, 0.05], contrast: [0, 2, 0.05], saturation: [0, 3, 0.05], hue: [-180, 180, 1],
  temperature: [-1, 1, 0.05], tint: [-1, 1, 0.05], gamma: [0.2, 3, 0.05], invert: [0, 1, 0.05], sepia: [0, 1, 0.05],
};

function GradeGroup({ ctx }: { ctx: Ctx }) {
  const g = { ...GRADE_DEFAULTS, ...ctx.comp.grade };
  return (
    <Section title="Grade">
      {(Object.keys(GRADE_RANGES) as (keyof Grade)[]).map((k) => (
        <Slide
          key={k}
          label={k[0].toUpperCase() + k.slice(1)}
          value={g[k]}
          min={GRADE_RANGES[k][0]}
          max={GRADE_RANGES[k][1]}
          step={GRADE_RANGES[k][2]}
          onChange={(v) => ctx.set((c) => ({ ...c, grade: { ...c.grade, [k]: v } }), `grade:${k}`)}
        />
      ))}
      {ctx.comp.grade && (
        <button onClick={() => ctx.set((c) => ({ ...c, grade: undefined }), "grade:reset")} className="control h-8 w-full rounded-full text-[12.5px] font-medium">
          Reset grade
        </button>
      )}
      <p className="text-[11.5px] text-fg-3">Animate a grade value by adding a “grade.*” property in the graph.</p>
    </Section>
  );
}

function MaskGroup({ ctx }: { ctx: Ctx }) {
  const masks = ctx.comp.masks ?? [];
  const ab = editableSpec(ctx.item).artboard ?? DEFAULT_ARTBOARD;
  const upd = (i: number, fn: (m: NonNullable<MotionComponent["masks"]>[number]) => NonNullable<MotionComponent["masks"]>[number], key: string) =>
    ctx.set((c) => ({ ...c, masks: (c.masks ?? []).map((m, j) => (j === i ? fn(m) : m)) }), `mask:${i}:${key}`);
  return (
    <Section title="Masks">
      {masks.map((m, i) => (
        <div key={m.id} className="space-y-2 rounded-[12px] border border-[var(--edge)] p-2">
          <div className="flex items-center justify-between text-[12px] font-medium">
            <span>{m.shape.type} · {m.id}</span>
            <button aria-label={`Delete mask ${m.id}`} onClick={() => ctx.set((c) => ({ ...c, masks: (c.masks ?? []).filter((_, j) => j !== i) }), "mask:del")} className="text-fg-2 hover:text-danger">
              <Trash2 size={13} />
            </button>
          </div>
          <Pick label="Mode" value={m.mode ?? "add"} options={[{ id: "add", label: "Add" }, { id: "subtract", label: "Subtract" }]} onChange={(v) => upd(i, (x) => ({ ...x, mode: v }), "mode")} />
          {m.shape.type === "rect" && (["x", "y", "width", "height"] as const).map((f) => {
            const s = m.shape as Extract<typeof m.shape, { type: "rect" }>;
            return <Num key={f} label={f} value={s[f]} onChange={(v) => upd(i, (x) => ({ ...x, shape: { ...(x.shape as typeof s), [f]: v } }), f)} />;
          })}
          {m.shape.type === "ellipse" && (["cx", "cy", "rx", "ry"] as const).map((f) => {
            const s = m.shape as Extract<typeof m.shape, { type: "ellipse" }>;
            return <Num key={f} label={f} value={s[f]} onChange={(v) => upd(i, (x) => ({ ...x, shape: { ...(x.shape as typeof s), [f]: v } }), f)} />;
          })}
          <Num label="Feather" value={m.feather ?? 0} min={0} onChange={(v) => upd(i, (x) => ({ ...x, feather: v }), "feather")} />
          <Slide label="Opacity" value={m.opacity ?? 1} min={0} max={1} step={0.05} onChange={(v) => upd(i, (x) => ({ ...x, opacity: v }), "opacity")} />
        </div>
      ))}
      <div className="flex gap-2">
        <button onClick={() => ctx.set((c) => edit.addMask(c, "rect", ab), "mask:add")} className="control h-8 flex-1 rounded-full text-[12.5px] font-medium">Add rectangle</button>
        <button onClick={() => ctx.set((c) => edit.addMask(c, "ellipse", ab), "mask:add")} className="control h-8 flex-1 rounded-full text-[12.5px] font-medium">Add ellipse</button>
      </div>
    </Section>
  );
}

const DEFAULT_TEXT_ANIM: TextAnimator = {
  unit: "char", staggerMs: 40, order: "forward", durationMs: 500, easing: easingPreset("ease-out"),
  keyframes: [{ offset: 0, properties: { opacity: 0, translateY: 24 } }, { offset: 1, properties: { opacity: 1, translateY: 0 } }],
};

function TextAnimatorGroup({ ctx }: { ctx: Ctx }) {
  const a = ctx.comp.textAnimator;
  const upd = (p: Partial<TextAnimator>, key: string) => ctx.set((c) => ({ ...c, textAnimator: { ...(c.textAnimator ?? DEFAULT_TEXT_ANIM), ...p } }), `ta:${key}`);
  return (
    <Section title="Text animator">
      <Toggle label="Enabled" checked={!!a} onChange={(on) => ctx.set((c) => ({ ...c, textAnimator: on ? { ...DEFAULT_TEXT_ANIM } : undefined }), "ta:toggle")} />
      {a && (
        <>
          {typeof ctx.comp.style._content !== "string" && <p className="text-[11.5px] text-fg-3">This layer has no text; set Text under Style.</p>}
          <Pick label="Unit" value={a.unit ?? "char"} options={[{ id: "char", label: "Character" }, { id: "word", label: "Word" }, { id: "line", label: "Line" }]} onChange={(v) => upd({ unit: v }, "unit")} />
          <Pick label="Order" value={a.order ?? "forward"} options={[{ id: "forward", label: "Forward" }, { id: "reverse", label: "Reverse" }, { id: "center", label: "From centre" }, { id: "random", label: "Random" }]} onChange={(v) => upd({ order: v }, "order")} />
          <Num label="Stagger (ms)" value={a.staggerMs ?? 40} min={0} onChange={(v) => upd({ staggerMs: v }, "stagger")} />
          <Num label="Per unit (ms)" value={a.durationMs ?? 500} min={1} onChange={(v) => upd({ durationMs: v }, "dur")} />
          <EasingFields value={a.easing ?? easingPreset("ease-out")} onChange={(e) => upd({ easing: e }, "ease")} />
        </>
      )}
    </Section>
  );
}

const DEFAULT_PARTICLES: ParticleEmitter = {
  count: 40, lifeMs: 1200, spawnMs: 1000, loop: true, angle: -90, spread: 90, speed: [60, 160], gravity: 80, size: [3, 7],
  colors: ["#ffd60a", "#ff6b6b", "#6bd0ff"], shape: "circle", fadeOut: true,
};

function ParticlesGroup({ ctx }: { ctx: Ctx }) {
  const p = ctx.comp.particles;
  const upd = (v: Partial<ParticleEmitter>, key: string) => ctx.set((c) => ({ ...c, particles: { ...(c.particles ?? DEFAULT_PARTICLES), ...v } }), `pt:${key}`);
  return (
    <Section title="Particles">
      <Toggle label="Enabled" checked={!!p} onChange={(on) => ctx.set((c) => ({ ...c, particles: on ? { ...DEFAULT_PARTICLES } : undefined }), "pt:toggle")} />
      {p && (
        <>
          <Num label="Count" value={p.count} min={1} onChange={(v) => upd({ count: Math.round(v) }, "count")} />
          <Num label="Life (ms)" value={p.lifeMs} min={50} onChange={(v) => upd({ lifeMs: v }, "life")} />
          <Num label="Spawn (ms)" value={p.spawnMs ?? p.lifeMs} min={0} onChange={(v) => upd({ spawnMs: v }, "spawn")} />
          <Toggle label="Loop" checked={!!p.loop} onChange={(v) => upd({ loop: v }, "loop")} />
          <Num label="Origin X" value={p.originX ?? 0} onChange={(v) => upd({ originX: v }, "ox")} />
          <Num label="Origin Y" value={p.originY ?? 0} onChange={(v) => upd({ originY: v }, "oy")} />
          <Num label="Angle" value={p.angle ?? -90} onChange={(v) => upd({ angle: v }, "angle")} />
          <Num label="Spread" value={p.spread ?? 360} min={0} max={360} onChange={(v) => upd({ spread: v }, "spread")} />
          <Num label="Speed min" value={(p.speed ?? [60, 160])[0]} onChange={(v) => upd({ speed: [v, (p.speed ?? [60, 160])[1]] }, "s0")} />
          <Num label="Speed max" value={(p.speed ?? [60, 160])[1]} onChange={(v) => upd({ speed: [(p.speed ?? [60, 160])[0], v] }, "s1")} />
          <Num label="Gravity" value={p.gravity ?? 0} onChange={(v) => upd({ gravity: v }, "grav")} />
          <Num label="Size min" value={(p.size ?? [4, 10])[0]} min={0.5} onChange={(v) => upd({ size: [v, (p.size ?? [4, 10])[1]] }, "z0")} />
          <Num label="Size max" value={(p.size ?? [4, 10])[1]} min={0.5} onChange={(v) => upd({ size: [(p.size ?? [4, 10])[0], v] }, "z1")} />
          <Pick label="Shape" value={p.shape ?? "circle"} options={[{ id: "circle", label: "Circle" }, { id: "square", label: "Square" }]} onChange={(v) => upd({ shape: v }, "shape")} />
          <Toggle label="Fade out" checked={p.fadeOut !== false} onChange={(v) => upd({ fadeOut: v }, "fade")} />
          <Num label="Seed" value={p.seed ?? 1} onChange={(v) => upd({ seed: Math.round(v) }, "seed")} />
          <Text label="Colours" value={(p.colors ?? []).join(", ")} onChange={(v) => upd({ colors: v.split(",").map((s) => s.trim()).filter(Boolean) }, "colors")} />
        </>
      )}
    </Section>
  );
}

const SHADERS: NonNullable<ShaderLayer["id"]>[] = ["plasma", "gradient", "noise", "rings", "aurora"];

function ShaderGroup({ ctx }: { ctx: Ctx }) {
  const s = ctx.comp.shader;
  const upd = (v: Partial<ShaderLayer>, key: string) => ctx.set((c) => ({ ...c, shader: { id: "plasma", ...(c.shader ?? {}), ...v } }), `sh:${key}`);
  const colors = s?.colors ?? ["#ff7a00", "#2b6bff"];
  return (
    <Section title="Shader">
      <Toggle label="Enabled" checked={!!s} onChange={(on) => ctx.set((c) => ({ ...c, shader: on ? { id: "plasma", colors: ["#ff7a00", "#2b6bff"] } : undefined }), "sh:toggle")} />
      {s && (
        <>
          <Pick label="Effect" value={s.id ?? "plasma"} options={SHADERS.map((id) => ({ id, label: id }))} onChange={(v) => upd({ id: v }, "id")} />
          <Color label="Colour A" value={isHex(colors[0]) ? colors[0] : "#ff7a00"} onChange={(v) => upd({ colors: [v, colors[1]] }, "c0")} />
          <Color label="Colour B" value={isHex(colors[1]) ? colors[1] : "#2b6bff"} onChange={(v) => upd({ colors: [colors[0], v] }, "c1")} />
          <Text label="Blend" value={s.blend ?? ""} onChange={(v) => upd({ blend: v || undefined }, "blend")} />
          <p className="text-[11.5px] text-fg-3">Shaders render with WebGL; without it the layer is skipped.</p>
        </>
      )}
    </Section>
  );
}

/* ── versions ────────────────────────────────────────────────────────────── */

function VersionsGroup({ item }: { item: MotionItem }) {
  const [name, setName] = useState("");
  const meta = metaOf(item);
  return (
    <Section title="Versions">
      <form
        className="flex gap-1.5"
        onSubmit={(e) => {
          e.preventDefault();
          if (saveMotionVersion(item.id, name)) setName("");
        }}
      >
        <input aria-label="Version name" value={name} onChange={(e) => setName(e.target.value)} placeholder="Name this version" className={FIELD} />
        <button type="submit" className="btn-primary h-8 shrink-0 rounded-full px-3 text-[12.5px] font-semibold">Save</button>
      </form>
      {meta.versions.length === 0 ? (
        <p className="text-[12px] text-fg-3">Saved versions travel with the project.</p>
      ) : (
        <ul className="space-y-1">
          {[...meta.versions].reverse().map((v) => (
            <li key={v.id} className="flex items-center gap-1.5 text-[12.5px]">
              <span className="min-w-0 flex-1 truncate" title={new Date(v.at).toLocaleString()}>{v.name}</span>
              <button onClick={() => restoreMotionVersion(item.id, v.id)} className="control h-7 rounded-full px-2.5 text-[12px]">Restore</button>
              <button aria-label={`Delete version ${v.name}`} onClick={() => deleteMotionVersion(item.id, v.id)} className="grid size-7 place-items-center rounded-full text-fg-2 hover:text-danger">
                <Trash2 size={13} />
              </button>
            </li>
          ))}
        </ul>
      )}
    </Section>
  );
}

/** Server-side checkpoints (one per agent turn) from /api/video/projects/:id/versions. */
function AgentCheckpoints() {
  const projectId = useTimelineStore((s) => s.projectId);
  const plan = useMotionUi((s) => s.plan);
  const [list, setList] = useState<{ id: string; label?: string; created_at?: number }[]>([]);
  const [error, setError] = useState<string | null>(null);
  const load = useCallback(async () => {
    if (!projectId) return;
    try {
      setList(await api.get(`/api/video/projects/${projectId}/versions`));
    } catch {
      setList([]);
    }
  }, [projectId]);
  useEffect(() => {
    let live = true;
    if (projectId) {
      api
        .get<{ id: string; label?: string; created_at?: number }[]>(`/api/video/projects/${projectId}/versions`)
        .then((v) => live && setList(v))
        .catch(() => live && setList([]));
    }
    return () => {
      live = false;
    };
  }, [projectId, plan]); // an agent plan means a turn is running; its checkpoint exists by the next one
  const apply = async (path: string) => {
    const s = useTimelineStore.getState();
    if (!projectId) return;
    setError(null);
    try {
      await s.persist(); // the server restores over its saved copy: save local edits first so they are checkpointed, not lost
      const p = await api.post<VideoProject>(`/api/video/projects/${projectId}/${path}`);
      useTimelineStore.getState().commit(p.timeline);
      await load();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not restore");
    }
  };
  return (
    <Section title="Agent checkpoints">
      {list.length === 0 ? (
        <p className="text-[12px] text-fg-3">The agent saves one checkpoint per turn.</p>
      ) : (
        <>
          <button onClick={() => void apply("undo")} className="control h-8 w-full rounded-full text-[12.5px] font-medium">Undo last agent turn</button>
          <ul className="space-y-1">
            {list.map((v) => (
              <li key={v.id} className="flex items-center gap-1.5 text-[12.5px]">
                <span className="min-w-0 flex-1 truncate" title={v.created_at ? new Date(v.created_at * 1000).toLocaleString() : undefined}>{v.label || "Checkpoint"}</span>
                <button onClick={() => void apply(`versions/${v.id}/restore`)} className="control h-7 rounded-full px-2.5 text-[12px]">Restore</button>
              </li>
            ))}
          </ul>
        </>
      )}
      {error && <p role="alert" className="text-[12px] text-danger">{error}</p>}
    </Section>
  );
}

function PlanCard() {
  const plan = useMotionUi((s) => s.plan);
  if (!plan) return null;
  return (
    <Section title="Agent plan">
      <p className="text-[12.5px] font-medium">{plan.goal}</p>
      <ol className="list-decimal space-y-0.5 pl-4 text-[12px] text-fg-2">
        {plan.steps.map((st, i) => (
          <li key={i} className={st.status === "done" ? "line-through" : undefined}>{st.text}</li>
        ))}
      </ol>
    </Section>
  );
}

function Group({ title, children }: { title: string; children: ReactNode }) {
  return <Section title={title}>{children}</Section>;
}

/* ── inspector ───────────────────────────────────────────────────────────── */

export default function MotionInspector({ item }: { item: MotionItem }) {
  const fps = useTimelineStore((s) => s.timeline?.fps ?? 30);
  const frame = usePlayhead((s) => s.frame);
  const compId = useMotionUi((s) => s.compId);
  const setComp = useMotionUi((s) => s.setComp);
  const spec = useMemo(() => editableSpec(item), [item]);
  const comp = selectedComponent(item, compId);
  const meta = metaOf(item);

  const ctx = useMemo<Ctx | null>(() => {
    if (!comp) return null;
    return {
      item,
      comp,
      props: propsAt(item, comp.id, frame, fps),
      offset: Math.round(progressAt(item, comp, frame, fps) * 1000) / 1000,
      set: (fn, key) => editMotion(item.id, (s) => edit.updateComponent(s, comp.id, fn), `${comp.id}:${key}`),
    };
  }, [item, comp, frame, fps]);

  const parents = comp ? edit.parentCandidates(spec.components, comp.id) : [];
  const name = (spec.components.find((c) => !c.isNull)?.name ?? "motion");

  return (
    <>
      <PlanCard />
      <Section title="Motion">
        <div className="flex gap-1.5">
          <button onClick={() => stepMotionHistory(item.id, "undo")} disabled={!meta.past.length} className="control flex h-8 flex-1 items-center justify-center gap-1.5 rounded-full text-[12.5px] font-medium" title="Undo the last motion edit (saved with the project)">
            <Undo2 size={13} /> Undo
          </button>
          <button onClick={() => stepMotionHistory(item.id, "redo")} disabled={!meta.future.length} className="control flex h-8 flex-1 items-center justify-center gap-1.5 rounded-full text-[12.5px] font-medium">
            <Redo2 size={13} /> Redo
          </button>
        </div>
        <p className="text-[11.5px] text-fg-3">{meta.past.length} undo step{meta.past.length === 1 ? "" : "s"} saved with the project.</p>
        <button onClick={() => fitClipToMotion(item.id)} className="control h-8 w-full rounded-full text-[12.5px] font-medium">Fit clip length to motion</button>
        <ExportMenu item={item} name={item.templateId ? (name || item.templateId) : name} />
      </Section>

      <Section title="Layers">
        <ul className="space-y-1" aria-label="Motion layers">
          {spec.components.map((c) => (
            <li key={c.id}>
              <button
                onClick={() => setComp(c.id)}
                aria-pressed={comp?.id === c.id}
                data-selected={comp?.id === c.id}
                className="control flex h-8 w-full items-center gap-2 rounded-[10px] px-2.5 text-left text-[12.5px]"
                style={{ paddingLeft: 10 + (c.parentId ? 12 : 0) }}
              >
                <span className="min-w-0 flex-1 truncate">{c.name}</span>
                {c.isNull && <span className="text-[11px] text-fg-3">null</span>}
                {c.hidden && <EyeOff size={12} className="text-fg-3" />}
              </button>
            </li>
          ))}
        </ul>
        <div className="flex gap-1.5">
          <button
            onClick={() =>
              editMotion(item.id, (s) => {
                const id = `null-${s.components.length + 1}`;
                const base = { id, name: "Null object", isNull: true, orderIndex: s.components.length } as Partial<MotionComponent> & { id: string };
                return { ...s, components: [...s.components, { durationMs: 800, delayMs: 0, iterationCount: 1, direction: "normal", fillMode: "forwards", easing: easingPreset("ease-out"), keyframes: [], style: {}, parentId: null, templateId: null, ...base } as MotionComponent] };
              })
            }
            className="control h-8 flex-1 rounded-full text-[12.5px] font-medium"
          >
            Add null object
          </button>
          {comp && (
            <button aria-label="Delete layer" onClick={() => { editMotion(item.id, (s) => edit.removeComponent(s, comp.id)); setComp(null); }} className="control grid size-8 place-items-center rounded-full text-fg-2 hover:text-danger">
              <Trash2 size={13} />
            </button>
          )}
        </div>
      </Section>

      {comp && ctx && (
        <>
          <Group title={`Layer · ${comp.name}`}>
            <Text label="Name" value={comp.name} onChange={(v) => ctx.set((c) => ({ ...c, name: v }), "name")} />
            <Toggle label="Hidden" checked={!!comp.hidden} onChange={(v) => ctx.set((c) => ({ ...c, hidden: v || undefined }), "hidden")} />
            <Toggle label="Null object" checked={!!comp.isNull} onChange={(v) => ctx.set((c) => ({ ...c, isNull: v || undefined }), "null")} />
            <Pick
              label="Parent"
              value={comp.parentId && parents.some((p) => p.id === comp.parentId) ? comp.parentId : "none"}
              options={[{ id: "none", label: "None" }, ...parents.map((p) => ({ id: p.id, label: p.name }))]}
              onChange={(v) => editMotion(item.id, (s) => edit.setParent(s, comp.id, v === "none" ? null : v), `${comp.id}:parent`)}
            />
            <p className="text-[11.5px] text-fg-3">A child inherits its parent’s animated transform. Opacity and masks do not inherit.</p>
          </Group>

          <Group title="Transform">
            <Num label="Offset X" value={comp.position?.x ?? 0} onChange={(v) => ctx.set((c) => ({ ...c, position: { x: v, y: c.position?.y ?? 0 } }), "posx")} />
            <Num label="Offset Y" value={comp.position?.y ?? 0} onChange={(v) => ctx.set((c) => ({ ...c, position: { x: c.position?.x ?? 0, y: v } }), "posy")} />
            <KeyField ctx={ctx} prop="translateX" label="Move X" />
            <KeyField ctx={ctx} prop="translateY" label="Move Y" />
            <KeyField ctx={ctx} prop="scale" label="Scale" step={0.05} />
            <KeyField ctx={ctx} prop="rotate" label="Rotate" />
            <KeyField ctx={ctx} prop="rotateX" label="Rotate X" />
            <KeyField ctx={ctx} prop="rotateY" label="Rotate Y" />
            <KeyField ctx={ctx} prop="skewX" label="Skew X" />
            <KeyField ctx={ctx} prop="skewY" label="Skew Y" />
          </Group>

          <Group title="Style">
            <KeyField ctx={ctx} prop="opacity" label="Opacity" step={0.05} min={0} max={1} fallback={toNum(comp.style.opacity, 1)} />
            <KeyField ctx={ctx} prop="blur" label="Blur" min={0} />
            {typeof comp.style._content === "string" && (
              <Row label="Text">
                <textarea
                  aria-label="Layer text"
                  rows={2}
                  value={comp.style._content}
                  onChange={(e) => ctx.set((c) => ({ ...c, style: { ...c.style, _content: e.target.value } }), "text")}
                  className="control w-full resize-y rounded-[10px] px-2.5 py-2 text-[12.5px] outline-none focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[var(--ring)]"
                />
              </Row>
            )}
            <StyleColor ctx={ctx} prop="backgroundColor" label="Fill" />
            <StyleColor ctx={ctx} prop="color" label="Text colour" />
            {comp.style.width !== undefined && <StyleNum ctx={ctx} prop="width" label="Width" min={0} />}
            {comp.style.height !== undefined && <StyleNum ctx={ctx} prop="height" label="Height" min={0} />}
            {comp.style.fontSize !== undefined && <StyleNum ctx={ctx} prop="fontSize" label="Font size" min={1} />}
            {comp.style.borderRadius !== undefined && <StyleNum ctx={ctx} prop="borderRadius" label="Radius" min={0} />}
          </Group>

          <Group title="Timing">
            <Num label="Delay (ms)" value={comp.delayMs} min={0} step={50} onChange={(v) => ctx.set((c) => ({ ...c, delayMs: Math.round(v) }), "delay")} />
            <Num label="Length (ms)" value={comp.durationMs} min={1} step={50} onChange={(v) => ctx.set((c) => ({ ...c, durationMs: Math.max(1, Math.round(v)) }), "dur")} />
            <Pick
              label="Repeat"
              value={comp.iterationCount === "infinite" ? "infinite" : String(comp.iterationCount)}
              options={[{ id: "1", label: "Once" }, { id: "2", label: "Twice" }, { id: "3", label: "3 times" }, { id: "infinite", label: "Forever" }]}
              onChange={(v) => ctx.set((c) => ({ ...c, iterationCount: v === "infinite" ? "infinite" : Number(v) }), "iter")}
            />
            <Pick
              label="Direction"
              value={comp.direction}
              options={[{ id: "normal", label: "Normal" }, { id: "reverse", label: "Reverse" }, { id: "alternate", label: "Alternate" }, { id: "alternate-reverse", label: "Alternate reverse" }]}
              onChange={(v) => ctx.set((c) => ({ ...c, direction: v }), "dir")}
            />
            <Pick
              label="Fill"
              value={comp.fillMode}
              options={[{ id: "none", label: "None" }, { id: "forwards", label: "Hold end" }, { id: "backwards", label: "Hold start" }, { id: "both", label: "Both" }]}
              onChange={(v) => ctx.set((c) => ({ ...c, fillMode: v }), "fill")}
            />
            <button onClick={() => seekToOffset(item, comp, 0, fps)} className="control h-8 w-full rounded-full text-[12.5px] font-medium">Jump to layer start</button>
          </Group>

          <Group title="Easing">
            <EasingFields value={comp.easing} onChange={(e) => ctx.set((c) => ({ ...c, easing: e }), "easing")} prefix="Default" />
            <p className="text-[11.5px] text-fg-3">Applies to keyframes without their own curve. Edit single curves in the Graph.</p>
          </Group>

          <GradeGroup ctx={ctx} />
          <MaskGroup ctx={ctx} />
          <TextAnimatorGroup ctx={ctx} />
          <ParticlesGroup ctx={ctx} />
          <ShaderGroup ctx={ctx} />
        </>
      )}
      <VersionsGroup item={item} />
      <AgentCheckpoints />
    </>
  );
}
