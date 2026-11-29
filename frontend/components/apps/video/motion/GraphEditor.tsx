"use client";

import clsx from "clsx";
import { Diamond, Trash2 } from "lucide-react";
import { useMemo, useRef, type KeyboardEvent as ReactKeyboardEvent, type PointerEvent as ReactPointerEvent } from "react";
import {
  DEFAULT_PROP, GRADE_DEFAULTS, NON_TRANSFORM_PROPERTIES, TRANSFORM_PROPERTIES, easingBezierPoints, interpolateKeyframes, resolveEasing,
  type Easing, type KeyValue, type MotionComponent,
} from "@/lib/video/motion-engine";
import type { MotionItem } from "@/lib/video/types";
import { FIELD } from "../fields";
import { usePlayhead } from "../usePlayhead";
import { useTimelineStore } from "../useTimelineStore";
import { EasingFields } from "./MotionInspector";
import * as edit from "./motionEdit";
import { editMotion, editableSpec, progressAt, seekToOffset, selectedComponent, useMotionUi } from "./useMotion";

const LABEL_W = 132;
const ROW_H = 30;
const ALL_PROPS = [...TRANSFORM_PROPERTIES, ...NON_TRANSFORM_PROPERTIES, ...(Object.keys(GRADE_DEFAULTS) as (keyof typeof GRADE_DEFAULTS)[]).map((k) => `grade.${k}`)] as string[];

const numOf = (v: KeyValue | undefined) => (typeof v === "number" ? v : typeof v === "string" && /^\s*-?\d*\.?\d+/.test(v) ? parseFloat(v) : null);

function defaultValue(c: MotionComponent, prop: string): KeyValue {
  if (prop.startsWith("grade.")) return GRADE_DEFAULTS[prop.slice(6) as keyof typeof GRADE_DEFAULTS] ?? 0;
  return DEFAULT_PROP[prop] ?? c.style[prop] ?? (/color/i.test(prop) ? "#ffffff" : 0);
}

/** Value of `prop` at keyframe offset (engine interpolation), falling back to the neutral default. */
function valueAt(c: MotionComponent, prop: string, offset: number): KeyValue {
  return interpolateKeyframes(c.keyframes, offset, c.easing)[prop] ?? defaultValue(c, prop);
}

/** Value curve of a property across the component's progress, drawn behind the keys. */
function Curve({ c, prop, width }: { c: MotionComponent; prop: string; width: number }) {
  const d = useMemo(() => {
    const pts: [number, number][] = [];
    for (let i = 0; i <= 48; i++) {
      const v = numOf(valueAt(c, prop, i / 48));
      if (v === null) return null;
      pts.push([i / 48, v]);
    }
    const lo = Math.min(...pts.map((p) => p[1])), hi = Math.max(...pts.map((p) => p[1]));
    if (hi - lo < 1e-9) return null;
    return pts.map(([x, v], i) => `${i ? "L" : "M"}${(x * width).toFixed(1)} ${(ROW_H - 6 - ((v - lo) / (hi - lo)) * (ROW_H - 12)).toFixed(1)}`).join("");
  }, [c, prop, width]);
  return d ? <path d={d} fill="none" stroke="var(--accent)" strokeOpacity={0.55} strokeWidth={1.25} vectorEffect="non-scaling-stroke" /> : null;
}

/* ── bezier handle editor ─────────────────────────────────────────────────── */

const BOX: edit.HandleBox = { left: 16, top: 12, width: 148, height: 120, yMin: -0.5, yMax: 1.5 };

function BezierEditor({ easing, onChange }: { easing: Easing; onChange: (e: Easing) => void }) {
  const svg = useRef<SVGSVGElement>(null);
  const b = easingBezierPoints(easing);
  const fn = resolveEasing(easing); // cached by the engine
  const [p1x, p1y] = edit.unitToBox(BOX, b[0], b[1]);
  const [p2x, p2y] = edit.unitToBox(BOX, b[2], b[3]);
  const [ox, oy] = edit.unitToBox(BOX, 0, 0);
  const [ex, ey] = edit.unitToBox(BOX, 1, 1);
  const curvePts: string[] = [];
  for (let i = 0; i <= 40; i++) {
    const [x, y] = edit.unitToBox(BOX, i / 40, fn(i / 40));
    curvePts.push(`${i ? "L" : "M"}${x.toFixed(1)} ${y.toFixed(1)}`);
  }
  const curve = curvePts.join("");

  const drag = (which: 1 | 2, e: ReactPointerEvent<SVGCircleElement>) => {
    e.preventDefault();
    e.stopPropagation();
    const el = svg.current;
    if (!el) return;
    el.setPointerCapture(e.pointerId);
    const at = (ev: PointerEvent | ReactPointerEvent) => {
      const r = el.getBoundingClientRect();
      const k = 180 / r.width; // viewBox px per screen px
      return [(ev.clientX - r.left) * k, (ev.clientY - r.top) * k] as const;
    };
    let cur = b;
    const move = (ev: PointerEvent) => {
      const [x, y] = at(ev);
      cur = edit.dragHandle(cur, which, BOX, x, y);
      onChange(edit.easingFromBezier(cur));
    };
    const up = () => {
      el.removeEventListener("pointermove", move);
      el.removeEventListener("pointerup", up);
      el.removeEventListener("pointercancel", up);
    };
    el.addEventListener("pointermove", move);
    el.addEventListener("pointerup", up);
    el.addEventListener("pointercancel", up);
  };

  return (
    <svg ref={svg} viewBox="0 0 180 144" role="group" aria-label="Easing curve. Drag the two handles." className="w-full max-w-[220px] touch-none select-none rounded-[12px] border border-[var(--edge)] bg-[var(--glass-control)]">
      <rect x={BOX.left} y={BOX.top} width={BOX.width} height={BOX.height} fill="none" stroke="var(--edge)" strokeDasharray="2 3" />
      <line x1={ox} y1={oy} x2={ex} y2={ey} stroke="var(--edge)" />
      <line x1={ox} y1={oy} x2={p1x} y2={p1y} stroke="var(--fg-3, #888)" strokeWidth={1} />
      <line x1={ex} y1={ey} x2={p2x} y2={p2y} stroke="var(--fg-3, #888)" strokeWidth={1} />
      <path d={curve} fill="none" stroke="var(--accent)" strokeWidth={2} />
      <circle cx={ox} cy={oy} r={3} fill="var(--fg-2, #aaa)" />
      <circle cx={ex} cy={ey} r={3} fill="var(--fg-2, #aaa)" />
      <circle data-testid="bezier-h1" cx={p1x} cy={p1y} r={6} fill="var(--accent)" stroke="#000" strokeOpacity={0.4} className="cursor-grab" onPointerDown={(e) => drag(1, e)} />
      <circle data-testid="bezier-h2" cx={p2x} cy={p2y} r={6} fill="var(--accent)" stroke="#000" strokeOpacity={0.4} className="cursor-grab" onPointerDown={(e) => drag(2, e)} />
    </svg>
  );
}

/* ── graph ────────────────────────────────────────────────────────────────── */

export default function GraphEditor({ item }: { item: MotionItem }) {
  const fps = useTimelineStore((s) => s.timeline?.fps ?? 30);
  const frame = usePlayhead((s) => s.frame);
  const compId = useMotionUi((s) => s.compId);
  const setComp = useMotionUi((s) => s.setComp);
  const keySel = useMotionUi((s) => s.keySel);
  const setKey = useMotionUi((s) => s.setKey);
  const spec = useMemo(() => editableSpec(item), [item]);
  const comp = selectedComponent(item, compId);
  const area = useRef<HTMLDivElement>(null);
  const dragging = useRef<{ prop: string; offset: number } | null>(null);

  if (!comp) return <p className="p-4 text-[12.5px] text-fg-2">This motion clip has no layers.</p>;

  const names = edit.trackNames(comp.keyframes);
  const playOffset = progressAt(item, comp, frame, fps);
  const frameMs = 1000 / fps;
  const snap = (offset: number, free: boolean) => {
    const o = edit.clamp(offset, 0, 1);
    if (free) return Math.round(o * 1e4) / 1e4;
    const ms = Math.round((o * comp.durationMs) / frameMs) * frameMs;
    return Math.round((ms / Math.max(1, comp.durationMs)) * 1e4) / 1e4;
  };
  const offsetAtX = (clientX: number) => {
    const r = area.current?.getBoundingClientRect();
    return r && r.width ? edit.clamp((clientX - r.left) / r.width, 0, 1) : 0;
  };
  const write = (fn: (kfs: MotionComponent["keyframes"]) => MotionComponent["keyframes"], key: string | null) =>
    editMotion(item.id, (s) => edit.updateComponent(s, comp.id, (c) => ({ ...c, keyframes: fn(c.keyframes) })), key ? `${comp.id}:${key}` : null);

  const scrub = (e: ReactPointerEvent<HTMLElement>) => {
    const target = e.currentTarget;
    target.setPointerCapture(e.pointerId);
    seekToOffset(item, comp, snap(offsetAtX(e.clientX), false), fps);
    const move = (ev: PointerEvent) => seekToOffset(item, comp, snap(offsetAtX(ev.clientX), false), fps);
    const up = () => {
      target.removeEventListener("pointermove", move);
      target.removeEventListener("pointerup", up);
      target.removeEventListener("pointercancel", up);
    };
    target.addEventListener("pointermove", move);
    target.addEventListener("pointerup", up);
    target.addEventListener("pointercancel", up);
  };

  const startKeyDrag = (prop: string, offset: number) => (e: ReactPointerEvent<HTMLButtonElement>) => {
    e.stopPropagation();
    const target = e.currentTarget;
    target.setPointerCapture(e.pointerId);
    setKey({ prop, offset });
    dragging.current = { prop, offset };
    const move = (ev: PointerEvent) => {
      const d = dragging.current;
      if (!d) return;
      const to = snap(offsetAtX(ev.clientX), ev.altKey);
      if (Math.abs(to - d.offset) < edit.EPS) return;
      const from = d.offset;
      write((k) => edit.moveKey(k, prop, from, to), `gk:${prop}`);
      dragging.current = { prop, offset: to };
      setKey({ prop, offset: to });
      seekToOffset(item, comp, to, fps);
    };
    const up = () => {
      dragging.current = null;
      target.removeEventListener("pointermove", move);
      target.removeEventListener("pointerup", up);
      target.removeEventListener("pointercancel", up);
    };
    target.addEventListener("pointermove", move);
    target.addEventListener("pointerup", up);
    target.addEventListener("pointercancel", up);
  };

  const keyKey = (prop: string, offset: number) => (e: ReactKeyboardEvent<HTMLButtonElement>) => {
    // Keep the editor-level shortcuts (delete clip, step playhead) from firing while editing a key.
    if (e.key === "Delete" || e.key === "Backspace") {
      e.preventDefault();
      e.stopPropagation();
      write((k) => edit.deleteKey(k, prop, offset), null);
      setKey(null);
    } else if (e.key === "ArrowLeft" || e.key === "ArrowRight") {
      e.preventDefault();
      e.stopPropagation();
      const step = (e.shiftKey ? 5 : 1) * (frameMs / Math.max(1, comp.durationMs)) * (e.key === "ArrowRight" ? 1 : -1);
      const to = snap(offset + step, false);
      write((k) => edit.moveKey(k, prop, offset, to), `gk:${prop}`);
      setKey({ prop, offset: to });
    } else if (e.key === "Enter" || e.key === " ") {
      e.preventDefault();
      e.stopPropagation();
      setKey({ prop, offset });
      seekToOffset(item, comp, offset, fps);
    }
  };

  const addAt = (prop: string, offset: number) => {
    const v = valueAt(comp, prop, offset);
    write((k) => edit.upsertKey(k, prop, offset, v), null);
    setKey({ prop, offset });
  };

  const sel = keySel && edit.findKey(comp.keyframes, keySel.prop, keySel.offset) ? { ...keySel, key: edit.findKey(comp.keyframes, keySel.prop, keySel.offset)! } : null;
  const addable = ALL_PROPS.filter((p) => !names.includes(p));
  const ticks = [0, 0.25, 0.5, 0.75, 1];
  const areaW = 400; // curve drawn in a fixed viewBox, stretched to the row

  return (
    <div className="flex h-full min-h-0 text-[12px]">
      <div className="flex min-w-0 flex-1 flex-col">
        <div className="flex h-9 shrink-0 items-center gap-2 border-b border-[var(--edge)] px-2">
          <select aria-label="Layer" value={comp.id} onChange={(e) => setComp(e.target.value)} className={clsx(FIELD, "max-w-[160px]")}>
            {spec.components.map((c) => (
              <option key={c.id} value={c.id}>{c.name}</option>
            ))}
          </select>
          <select
            aria-label="Animate another property"
            value=""
            onChange={(e) => e.target.value && addAt(e.target.value, edit.clamp(Math.round(playOffset * 1e4) / 1e4, 0, 1))}
            className={clsx(FIELD, "max-w-[170px]")}
          >
            <option value="">Animate property…</option>
            {addable.map((p) => (
              <option key={p} value={p}>{p}</option>
            ))}
          </select>
          <span className="tnum ml-auto text-fg-2">{Math.round(playOffset * comp.durationMs)} / {comp.durationMs} ms · {Math.round(playOffset * 100)}%</span>
        </div>

        <div className="relative min-h-0 flex-1 overflow-auto">
          {/* ruler */}
          <div className="sticky top-0 z-20 flex h-6 border-b border-[var(--edge)] bg-[var(--glass-control)] backdrop-blur-md">
            <div style={{ width: LABEL_W }} className="shrink-0 px-2 leading-6 text-fg-3">Property</div>
            <div className="relative mr-3 flex-1 cursor-col-resize" onPointerDown={scrub} role="slider" aria-label="Scrub motion time" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(playOffset * 100)} tabIndex={-1}>
              {ticks.map((t) => (
                <span key={t} className="tnum absolute top-0 h-full border-l border-[var(--edge)] pl-1 leading-6 text-fg-3" style={{ left: `${t * 100}%` }}>
                  {Math.round(t * comp.durationMs)}
                </span>
              ))}
            </div>
          </div>

          {names.length === 0 && <p className="px-3 py-4 text-fg-2">No keyframes yet. Pick “Animate property…” to start, or edit a value in the Inspector.</p>}

          <div className="flex">
            <div style={{ width: LABEL_W }} className="shrink-0">
              {names.map((p) => (
                <div key={p} style={{ height: ROW_H }} className={clsx("flex items-center gap-1.5 truncate border-b border-[var(--edge)] px-2", sel?.prop === p && "bg-[var(--accent-soft)]")}>
                  <span className="min-w-0 flex-1 truncate">{p}</span>
                  <button
                    aria-label={`Add ${p} keyframe at the playhead`}
                    onClick={() => addAt(p, edit.clamp(Math.round(playOffset * 1e4) / 1e4, 0, 1))}
                    className="grid size-5 place-items-center rounded-full text-fg-2 hover:text-[var(--accent)]"
                  >
                    <Diamond size={11} />
                  </button>
                </div>
              ))}
            </div>
            <div ref={area} className="relative mr-3 flex-1">
              {names.map((p) => (
                <div
                  key={p}
                  style={{ height: ROW_H }}
                  className={clsx("relative border-b border-[var(--edge)]", sel?.prop === p && "bg-[var(--accent-soft)]")}
                  onPointerDown={scrub}
                  onDoubleClick={(e) => addAt(p, snap(offsetAtX(e.clientX), e.altKey))}
                  data-prop={p}
                >
                  <svg className="pointer-events-none absolute inset-0 size-full" viewBox={`0 0 ${areaW} ${ROW_H}`} preserveAspectRatio="none" aria-hidden>
                    <Curve c={comp} prop={p} width={areaW} />
                  </svg>
                  {edit.propertyKeys(comp.keyframes, p).map((k) => {
                    const on = sel?.prop === p && Math.abs(sel.offset - k.offset) < edit.EPS;
                    return (
                      <button
                        key={k.offset}
                        data-key={`${p}@${k.offset}`}
                        aria-label={`${p} keyframe at ${Math.round(k.offset * comp.durationMs)} ms, value ${String(k.value)}`}
                        aria-pressed={on}
                        onPointerDown={startKeyDrag(p, k.offset)}
                        onKeyDown={keyKey(p, k.offset)}
                        onFocus={() => setKey({ prop: p, offset: k.offset })}
                        className="absolute top-1/2 grid size-4 -translate-x-1/2 -translate-y-1/2 cursor-grab place-items-center focus-visible:outline-2 focus-visible:outline-[var(--ring)]"
                        style={{ left: `${k.offset * 100}%` }}
                      >
                        <span className={clsx("block size-2.5 rotate-45 border", on ? "border-white bg-[var(--accent)]" : "border-[var(--accent)] bg-[var(--accent-sel)]")} />
                      </button>
                    );
                  })}
                </div>
              ))}
              <div aria-hidden className="pointer-events-none absolute top-0 bottom-0 w-px bg-[var(--accent)]" style={{ left: `${edit.clamp(playOffset, 0, 1) * 100}%`, minHeight: ROW_H }} />
            </div>
          </div>
        </div>
      </div>

      <aside aria-label="Keyframe" className="w-[232px] shrink-0 space-y-2 overflow-y-auto border-l border-[var(--edge)] p-2.5">
        {!sel ? (
          <p className="text-fg-2">Select a keyframe to edit its value and easing curve. Double-click a row to add one. Drag to move (Alt: free), Delete removes.</p>
        ) : (
          <>
            <div className="flex items-center justify-between font-semibold">
              <span className="truncate">{sel.prop}</span>
              <button aria-label="Delete keyframe" onClick={() => { write((k) => edit.deleteKey(k, sel.prop, sel.offset), null); setKey(null); }} className="text-fg-2 hover:text-danger">
                <Trash2 size={14} />
              </button>
            </div>
            <label className="grid grid-cols-[52px_1fr] items-center gap-2">
              <span className="text-fg-2">Value</span>
              {typeof sel.key.value === "number" ? (
                <input
                  type="number"
                  step={0.1}
                  className={`${FIELD} tnum`}
                  value={Math.round(sel.key.value * 1000) / 1000}
                  onChange={(e) => Number.isFinite(e.target.valueAsNumber) && write((k) => edit.setKeyValue(k, sel.prop, sel.offset, e.target.valueAsNumber), `gv:${sel.prop}`)}
                />
              ) : (
                <input className={FIELD} value={String(sel.key.value)} onChange={(e) => write((k) => edit.setKeyValue(k, sel.prop, sel.offset, e.target.value), `gv:${sel.prop}`)} />
              )}
            </label>
            <label className="grid grid-cols-[52px_1fr] items-center gap-2">
              <span className="text-fg-2">Time (ms)</span>
              <input
                type="number"
                step={Math.round(frameMs)}
                className={`${FIELD} tnum`}
                value={Math.round(sel.offset * comp.durationMs)}
                onChange={(e) => {
                  if (!Number.isFinite(e.target.valueAsNumber)) return;
                  const to = snap(e.target.valueAsNumber / Math.max(1, comp.durationMs), true);
                  write((k) => edit.moveKey(k, sel.prop, sel.offset, to), `gt:${sel.prop}`);
                  setKey({ prop: sel.prop, offset: to });
                }}
              />
            </label>
            <p className="font-medium text-fg-2">Curve to the next key</p>
            <BezierEditor easing={sel.key.easing ?? comp.easing} onChange={(e) => write((k) => edit.setKeyEasing(k, sel.prop, sel.offset, e), `ge:${sel.prop}`)} />
            <EasingFields value={sel.key.easing ?? comp.easing} onChange={(e) => write((k) => edit.setKeyEasing(k, sel.prop, sel.offset, e), `ge:${sel.prop}`)} prefix="Preset" />
            {sel.key.easing && (
              <button onClick={() => write((k) => edit.setKeyEasing(k, sel.prop, sel.offset, undefined), null)} className="control h-7 w-full rounded-full text-[12px] font-medium">
                Use layer default
              </button>
            )}
          </>
        )}
      </aside>
    </div>
  );
}
