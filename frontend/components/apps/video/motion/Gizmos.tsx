"use client";

import { useEffect, useLayoutEffect, useMemo, useState, type PointerEvent as ReactPointerEvent, type RefObject } from "react";
import { DEFAULT_ARTBOARD, type KeyValue } from "@/lib/video/motion-engine";
import { usePlayhead } from "../usePlayhead";
import { useTimelineStore } from "../useTimelineStore";
import * as edit from "./motionEdit";
import { editMotion, editableSpec, progressAt, propsAt, selectedComponent, useMotionUi, useSelectedMotion } from "./useMotion";

interface Box { left: number; top: number; width: number; height: number }
const num = (v: KeyValue | undefined, d: number) => (typeof v === "number" ? v : typeof v === "string" && /^\s*-?\d*\.?\d+/.test(v) ? parseFloat(v) : d);

/**
 * Move / scale / rotate handles over the selected motion layer. The layer's on-screen box is read from the engine's own
 * markup (data-om-id), and every drag writes translateX/Y, scale or rotate keyframes at the playhead's time.
 * Clicking elsewhere in the picture selects the layer under the pointer.
 */
export default function Gizmos({ stage }: { stage: RefObject<HTMLDivElement | null> }) {
  const item = useSelectedMotion();
  const tl = useTimelineStore((s) => s.timeline);
  const frame = usePlayhead((s) => s.frame);
  const compId = useMotionUi((s) => s.compId);
  const setComp = useMotionUi((s) => s.setComp);
  const [size, setSize] = useState({ w: 0, h: 0 });
  const [box, setBox] = useState<Box | null>(null);

  useEffect(() => {
    const el = stage.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setSize({ w: el.clientWidth, h: el.clientHeight }));
    ro.observe(el);
    return () => ro.disconnect();
  }, [stage]);

  const comp = item ? selectedComponent(item, compId) : undefined;
  const live = !!item && !!tl && frame >= item.from && frame < item.from + item.durationInFrames;

  // Composition rect inside the stage (the Player letterboxes it) and screen px per artboard px.
  const geo = useMemo(() => {
    if (!tl || !item || !size.w) return null;
    const scale = Math.min(size.w / tl.width, size.h / tl.height);
    const ab = editableSpec(item).artboard ?? DEFAULT_ARTBOARD;
    const artScale = Math.min(tl.width / ab.width, tl.height / ab.height);
    return { scale, pxPerUnit: scale * artScale, left: (size.w - tl.width * scale) / 2, top: (size.h - tl.height * scale) / 2, w: tl.width * scale, h: tl.height * scale };
  }, [tl, item, size]);

  // Measure after the Player has painted this frame (it updates asynchronously after a seek).
  useLayoutEffect(() => {
    const stageEl = stage.current;
    if (!stageEl || !comp || !live) return;
    let raf = 0, tries = 0;
    const measure = () => {
      const el = stageEl.querySelector<HTMLElement>(`[data-om-id="${CSS.escape(comp.id)}"]`);
      if (!el) return setBox(null);
      const r = el.getBoundingClientRect(), s = stageEl.getBoundingClientRect();
      const next = { left: r.left - s.left, top: r.top - s.top, width: r.width, height: r.height };
      setBox((prev) => (prev && Math.abs(prev.left - next.left) < 0.25 && Math.abs(prev.top - next.top) < 0.25 && Math.abs(prev.width - next.width) < 0.25 && Math.abs(prev.height - next.height) < 0.25 ? prev : next));
      if (++tries < 3) raf = requestAnimationFrame(measure);
    };
    raf = requestAnimationFrame(measure);
    return () => cancelAnimationFrame(raf);
  }, [stage, comp, live, frame, item, size]);

  if (!item || !comp || !live || !geo || !tl) return null;
  const shown = box;

  const offset = progressAt(item, comp, frame, tl.fps);
  const start = () => {
    const p = propsAt(item, comp.id, frame, tl.fps);
    return { x: num(p.translateX, 0), y: num(p.translateY, 0), scale: num(p.scale, 1), rotate: num(p.rotate, 0) };
  };
  const write = (props: Record<string, number>, key: string) =>
    editMotion(item.id, (s) => edit.updateComponent(s, comp.id, (c) => ({ ...c, keyframes: Object.entries(props).reduce((k, [p, v]) => edit.autoKey(k, p, offset, v), c.keyframes) })), `gizmo:${comp.id}:${key}`);

  const begin = (e: ReactPointerEvent<HTMLElement>, onMove: (ev: PointerEvent, s: ReturnType<typeof start>) => void) => {
    e.preventDefault();
    e.stopPropagation();
    const target = e.currentTarget;
    target.setPointerCapture(e.pointerId);
    const base = start();
    const move = (ev: PointerEvent) => onMove(ev, base);
    const up = () => {
      target.removeEventListener("pointermove", move);
      target.removeEventListener("pointerup", up);
      target.removeEventListener("pointercancel", up);
    };
    target.addEventListener("pointermove", move);
    target.addEventListener("pointerup", up);
    target.addEventListener("pointercancel", up);
  };

  const origin = (e: { clientX: number; clientY: number }) => {
    const r = stage.current!.getBoundingClientRect();
    return { x: e.clientX - r.left, y: e.clientY - r.top };
  };
  const center = shown ? { x: shown.left + shown.width / 2, y: shown.top + shown.height / 2 } : { x: 0, y: 0 };

  const onMoveStart = (e: ReactPointerEvent<HTMLElement>) => {
    const from = { x: e.clientX, y: e.clientY };
    begin(e, (ev, b) => {
      const p = edit.moveFromDrag(b.x, b.y, ev.clientX - from.x, ev.clientY - from.y, geo.pxPerUnit, ev.shiftKey);
      write({ translateX: p.x, translateY: p.y }, "move");
    });
  };
  const onScaleStart = (e: ReactPointerEvent<HTMLElement>) => {
    const from = origin(e);
    begin(e, (ev, b) => write({ scale: edit.scaleFromDrag(center, from, origin(ev), b.scale) }, "scale"));
  };
  const onRotateStart = (e: ReactPointerEvent<HTMLElement>) => {
    const from = origin(e);
    begin(e, (ev, b) => write({ rotate: edit.rotateFromDrag(center, from, origin(ev), b.rotate, ev.shiftKey) }, "rotate"));
  };

  // Click anywhere in the picture to pick the layer under the pointer.
  const pick = (e: ReactPointerEvent<HTMLDivElement>) => {
    const hit = document.elementsFromPoint(e.clientX, e.clientY).find((el) => el instanceof HTMLElement && el.dataset.omId && stage.current?.contains(el));
    if (hit instanceof HTMLElement && hit.dataset.omId) setComp(hit.dataset.omId);
  };

  const handle = "absolute size-3 -translate-x-1/2 -translate-y-1/2 rounded-[3px] border border-white bg-[var(--accent)] shadow touch-none";
  return (
    <div className="pointer-events-none absolute inset-0" data-testid="motion-gizmos">
      <div className="pointer-events-auto absolute" style={{ left: geo.left, top: geo.top, width: geo.w, height: geo.h }} onPointerDown={pick} />
      {shown && (
        <div className="pointer-events-none absolute" style={{ left: shown.left, top: shown.top, width: shown.width, height: shown.height }}>
          <div
            role="button"
            aria-label={`Move ${comp.name}. Drag; hold Shift to snap to whole pixels.`}
            data-gizmo="move"
            onPointerDown={onMoveStart}
            className="pointer-events-auto absolute inset-0 cursor-move touch-none outline outline-1 outline-[var(--accent)]"
          />
          {([[0, 0], [1, 0], [0, 1], [1, 1]] as const).map(([x, y]) => (
            <div key={`${x}${y}`} role="button" aria-label="Scale" data-gizmo="scale" onPointerDown={onScaleStart} className={`${handle} pointer-events-auto cursor-nwse-resize`} style={{ left: `${x * 100}%`, top: `${y * 100}%` }} />
          ))}
          <div className="absolute left-1/2 -top-6 h-6 w-px -translate-x-1/2 bg-[var(--accent)]" />
          <div role="button" aria-label="Rotate. Hold Shift to snap to 15 degrees." data-gizmo="rotate" onPointerDown={onRotateStart} className="pointer-events-auto absolute left-1/2 -top-6 size-3 -translate-x-1/2 -translate-y-1/2 cursor-grab touch-none rounded-full border border-white bg-[var(--accent)] shadow" />
        </div>
      )}
    </div>
  );
}
