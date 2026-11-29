"use client";

import clsx from "clsx";
import { Plus, Search } from "lucide-react";
import { memo, useEffect, useMemo, useRef, useState } from "react";
import {
  MotionFrame, findThumbnailFrame, instantiate, listTemplates, specDurationFrames, templateCategories,
  type MotionSpec, type TemplateCategory, type TemplateInfo,
} from "@/lib/video/motion-engine";
import { usePlayhead } from "../usePlayhead";
import { useTimelineStore } from "../useTimelineStore";
import { addTemplateAt } from "./useMotion";

const THUMB_W = 124;
const THUMB_H = 70;

/** One template rendered by the real engine: a still at the most telling frame, animating while hovered. Mounted only while visible (templates with shaders hold WebGL contexts). */
const Card = memo(function Card({ info, fps, onAdd }: { info: TemplateInfo; fps: number; onAdd: (id: string) => void }) {
  const ref = useRef<HTMLButtonElement>(null);
  const [visible, setVisible] = useState(false);
  const [hover, setHover] = useState(false);
  const [tick, setTick] = useState(0);

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const io = new IntersectionObserver(([e]) => setVisible(e.isIntersecting), { rootMargin: "120px" });
    io.observe(el);
    return () => io.disconnect();
  }, []);

  const spec = useMemo<MotionSpec | null>(() => (visible ? instantiate(info.id) : null), [visible, info.id]);
  const total = useMemo(() => (spec ? specDurationFrames(spec, fps) : 1), [spec, fps]);
  const still = useMemo(() => (spec ? findThumbnailFrame(spec, fps) : 0), [spec, fps]);

  useEffect(() => {
    if (!hover || !spec) return;
    let raf = 0;
    const t0 = performance.now();
    const loop = (now: number) => {
      setTick(Math.floor(((now - t0) / 1000) * fps));
      raf = requestAnimationFrame(loop);
    };
    raf = requestAnimationFrame(loop);
    return () => cancelAnimationFrame(raf);
  }, [hover, spec, fps]);

  const frame = hover ? tick % (total + Math.round(fps * 0.4)) : still;
  return (
    <button
      ref={ref}
      onClick={() => onAdd(info.id)}
      onMouseEnter={() => setHover(true)}
      onMouseLeave={() => {
        setHover(false);
        setTick(0);
      }}
      onFocus={() => setHover(true)}
      onBlur={() => setHover(false)}
      aria-label={`Add ${info.name} at the playhead`}
      title={info.description}
      className="group control relative flex flex-col overflow-hidden rounded-[12px] text-left"
    >
      <span className="relative block overflow-hidden bg-[oklch(0.14_0.004_250)]" style={{ width: "100%", height: THUMB_H }}>
        {spec && (
          <span className="absolute inset-0 block" aria-hidden>
            <MotionFrame spec={spec} frame={Math.min(frame, total)} fps={fps} width={THUMB_W} height={THUMB_H} />
          </span>
        )}
        <span className="absolute top-1 right-1 grid size-5 place-items-center rounded-full bg-black/55 text-white opacity-0 transition-opacity group-hover:opacity-100 group-focus-visible:opacity-100">
          <Plus size={12} />
        </span>
      </span>
      <span className="truncate px-2 pt-1 text-[12px] font-medium">{info.name}</span>
      <span className="tnum truncate px-2 pb-1.5 text-[11px] text-fg-2">
        {info.category} · {(info.durationMs / 1000).toFixed(1)}s
      </span>
    </button>
  );
});

export default function Gallery() {
  const fps = useTimelineStore((s) => s.timeline?.fps ?? 30);
  const [q, setQ] = useState("");
  const [cat, setCat] = useState<TemplateCategory | "all">("all");
  const cats = useMemo(() => templateCategories(), []);
  const all = useMemo(() => listTemplates().length, []);
  const shown = useMemo(() => listTemplates({ category: cat === "all" ? undefined : cat, search: q.trim() || undefined }), [cat, q]);
  const add = useMemo(() => (id: string) => void addTemplateAt(id, usePlayhead.getState().frame), []);

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="space-y-2 p-2 pt-0">
        <label className="control flex h-8 items-center gap-2 rounded-full px-3 text-[12.5px]">
          <Search size={13} className="shrink-0 text-fg-2" />
          <input
            aria-label="Search motion templates"
            value={q}
            onChange={(e) => setQ(e.target.value)}
            placeholder={`Search ${all} templates`}
            className="min-w-0 flex-1 bg-transparent outline-none placeholder:text-fg-3"
          />
        </label>
        <div role="group" aria-label="Template category" className="flex flex-wrap gap-1">
          {[{ category: "all" as const, count: all }, ...cats].map((c) => (
            <button
              key={c.category}
              onClick={() => setCat(c.category)}
              aria-pressed={cat === c.category}
              data-selected={cat === c.category}
              className="control rounded-full px-2.5 py-1 text-[11.5px] font-medium capitalize"
            >
              {c.category} <span className="text-fg-3">{c.count}</span>
            </button>
          ))}
        </div>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto p-2 pt-0">
        {shown.length === 0 ? (
          <p className="px-1 py-6 text-center text-[12.5px] text-fg-2">No templates match “{q}”.</p>
        ) : (
          <div className={clsx("grid grid-cols-2 gap-2")} role="list" aria-label="Motion templates">
            {shown.map((t) => (
              <div role="listitem" key={t.id}>
                <Card info={t} fps={fps} onAdd={add} />
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
