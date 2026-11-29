"use client";

import clsx from "clsx";
import {
  Captions,
  Copy,
  Eye,
  EyeOff,
  Film,
  Image as ImageIcon,
  Lock,
  LockOpen,
  Music,
  Scissors,
  Sparkles,
  Shapes,
  Trash2,
  Type,
  Volume2,
  VolumeX,
  type LucideIcon,
} from "lucide-react";
import { useCallback, useEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from "react";
import { getTemplate } from "@/lib/video/motion-engine";
import { KIND_INK, KIND_TONE, secondsToFrames } from "@/lib/video/helpers";
import {
  duplicateItem,
  findItem,
  makeShape,
  makeText,
  moveItem,
  removeItem,
  splitItem,
  toggleTrack,
  trimItem,
  addItem,
} from "@/lib/video/ops";
import type { Item, ItemType, MediaAsset, Track } from "@/lib/video/types";
import { addAssetAt } from "./media";
import { usePlayhead } from "./usePlayhead";
import { useTimelineStore } from "./useTimelineStore";

const HEADER_W = 132;
const ROW_H = 40;
const RULER_H = 26;
const SNAP_PX = 7;

const KIND_ICON: Record<ItemType, LucideIcon> = {
  video: Film,
  audio: Music,
  image: ImageIcon,
  text: Type,
  caption: Captions,
  shape: Shapes,
  motion: Sparkles,
};

export const ASSET_DRAG_TYPE = "application/x-lumia-asset";

function rulerStep(pps: number): number {
  for (const s of [1, 2, 5, 10, 15, 30, 60, 120, 300]) if (s * pps >= 72) return s;
  return 600;
}

function fmtRuler(sec: number): string {
  const m = Math.floor(sec / 60);
  const s = sec % 60;
  return `${m}:${String(s).padStart(2, "0")}`;
}

function clipLabel(item: Item, names: Record<string, string>): string {
  switch (item.type) {
    case "text":
      return item.text || "Text";
    case "caption":
      return "Captions";
    case "motion":
      return item.templateId ? (getTemplate(item.templateId)?.name ?? "Motion") : (item.motion.components[0]?.name ?? "Motion");
    case "shape":
      return item.shape === "circle" ? "Circle" : "Rectangle";
    default:
      return names[item.src.replace("asset:", "")] ?? item.type[0].toUpperCase() + item.type.slice(1);
  }
}

function Playhead({ ppf, getScroller }: { ppf: number; getScroller: () => HTMLDivElement | null }) {
  const frame = usePlayhead((s) => s.frame);
  const playing = usePlayhead((s) => s.playing);
  const x = HEADER_W + frame * ppf;

  // Follow the playhead while playing.
  useEffect(() => {
    const el = getScroller();
    if (!playing || !el) return;
    if (x > el.scrollLeft + el.clientWidth - 48) el.scrollLeft = x - HEADER_W - 24;
    else if (x < el.scrollLeft + HEADER_W) el.scrollLeft = Math.max(0, x - HEADER_W - 24);
  }, [x, playing, getScroller]);

  return (
    <div aria-hidden className="pointer-events-none absolute top-0 bottom-0 z-30" style={{ left: x }}>
      <div className="absolute -top-px -left-[5px] h-3 w-[11px] rounded-b-[4px] bg-[var(--accent)]" />
      <div className="h-full w-px bg-[var(--accent)]" />
    </div>
  );
}

function TrackHeader({ track }: { track: Track }) {
  const Icon = KIND_ICON[track.kind];
  const audio = track.kind === "audio";
  const commit = useTimelineStore((s) => s.commit);
  const tl = useTimelineStore((s) => s.timeline);
  const Mute = audio ? (track.muted ? VolumeX : Volume2) : track.muted ? EyeOff : Eye;
  const small = "grid size-6 place-items-center rounded-full text-fg-2 hover:text-fg hover:bg-[var(--glass-control)]";
  return (
    <div
      className="sticky left-0 z-20 flex shrink-0 items-center gap-1 border-r border-b border-[var(--edge)] bg-[var(--glass-content)] pr-1.5 pl-2.5"
      style={{ width: HEADER_W, height: ROW_H }}
    >
      <span className="grid size-5 shrink-0 place-items-center rounded-md" style={{ background: KIND_TONE[track.kind], color: KIND_INK[track.kind] }}>
        <Icon size={12} strokeWidth={2} />
      </span>
      <span className="min-w-0 flex-1 truncate text-[12px] font-medium">{track.name}</span>
      <button
        aria-label={track.muted ? `Unmute ${track.name}` : `Mute ${track.name}`}
        aria-pressed={track.muted}
        onClick={() => tl && commit(toggleTrack(tl, track.id, "muted"))}
        className={small}
      >
        <Mute size={13} />
      </button>
      <button
        aria-label={track.locked ? `Unlock ${track.name}` : `Lock ${track.name}`}
        aria-pressed={track.locked}
        onClick={() => tl && commit(toggleTrack(tl, track.id, "locked"))}
        className={small}
      >
        {track.locked ? <Lock size={12} /> : <LockOpen size={12} />}
      </button>
    </div>
  );
}

export default function Timeline({ assets }: { assets: MediaAsset[] }) {
  const timeline = useTimelineStore((s) => s.timeline);
  const selectedId = useTimelineStore((s) => s.selectedId);
  const select = useTimelineStore((s) => s.select);
  const commit = useTimelineStore((s) => s.commit);
  const live = useTimelineStore((s) => s.live);
  const endGesture = useTimelineStore((s) => s.endGesture);
  const seek = usePlayhead((s) => s.seek);

  const [pps, setPps] = useState(60); // pixels per second
  const scroller = useRef<HTMLDivElement>(null);
  const laneOrigin = useRef<HTMLDivElement>(null);
  const getScroller = useCallback(() => scroller.current, []);

  if (!timeline) return null;
  const ppf = pps / timeline.fps;
  const names: Record<string, string> = {};
  for (const a of assets) names[a.id] = a.filename;
  const contentW = Math.max(timeline.durationInFrames * ppf + 240, 600);
  const selected = selectedId ? findItem(timeline, selectedId) : null;
  const playFrame = () => usePlayhead.getState().frame;

  /* ── scrubbing ──────────────────────────────────────────────────────────── */
  const frameAt = (clientX: number) => {
    const left = laneOrigin.current?.getBoundingClientRect().left ?? 0;
    return Math.max(0, Math.round((clientX - left) / ppf));
  };
  const scrub = (e: ReactPointerEvent) => {
    if (e.button !== 0) return;
    seek(frameAt(e.clientX));
    const move = (ev: PointerEvent) => seek(frameAt(ev.clientX));
    const up = () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
  };

  /* ── clip gestures ──────────────────────────────────────────────────────── */
  const startGesture = (e: ReactPointerEvent, item: Item, track: Track, mode: "move" | "l" | "r") => {
    if (e.button !== 0) return;
    e.stopPropagation();
    select(item.id);
    if (track.locked) return;
    const base = useTimelineStore.getState().timeline;
    if (!base) return;
    const sx = e.clientX;
    const sy = e.clientY;
    const start0 = item.from;
    const end0 = item.from + item.durationInFrames;
    const dur = item.durationInFrames;
    const snapPts = [0, playFrame()];
    for (const t of base.tracks) for (const o of t.items) if (o.id !== item.id) snapPts.push(o.from, o.from + o.durationInFrames);
    const snap = (f: number) => {
      let best = f;
      let d = SNAP_PX / ppf;
      for (const p of snapPts) if (Math.abs(p - f) < d) { d = Math.abs(p - f); best = p; }
      return best;
    };
    let moved = false;
    const rate = item.type === "video" ? item.playbackRate : 1;
    const minStart = item.type === "video" || item.type === "audio" ? Math.max(0, Math.ceil(start0 - item.trimStart / rate)) : 0;

    const move = (ev: PointerEvent) => {
      if (!moved && Math.hypot(ev.clientX - sx, ev.clientY - sy) < 3) return;
      moved = true;
      const df = (ev.clientX - sx) / ppf;
      if (mode === "move") {
        let nf = Math.max(0, Math.round(start0 + df));
        const a = snap(nf);
        const b = snap(nf + dur) - dur;
        nf = Math.abs(a - nf) <= Math.abs(b - nf) ? a : b;
        const under = document.elementsFromPoint(ev.clientX, ev.clientY).find((el) => el instanceof HTMLElement && el.dataset.trackId) as HTMLElement | undefined;
        live(moveItem(base, item.id, Math.max(0, nf), under?.dataset.trackId));
      } else if (mode === "l") {
        const ns = Math.min(end0 - 1, Math.max(minStart, snap(Math.round(start0 + df))));
        live(trimItem(base, item.id, ns, end0));
      } else {
        const ne = Math.max(start0 + 1, snap(Math.round(end0 + df)));
        live(trimItem(base, item.id, start0, ne));
      }
    };
    const up = () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      if (moved) endGesture(base);
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
  };

  /* ── toolbar actions ────────────────────────────────────────────────────── */
  const doSplit = () => {
    const at = playFrame();
    const target =
      selected && selected.item.from < at && at < selected.item.from + selected.item.durationInFrames
        ? selected.item
        : timeline.tracks.flatMap((t) => (t.locked ? [] : t.items)).find((i) => i.from < at && at < i.from + i.durationInFrames);
    if (!target) return;
    const res = splitItem(timeline, target.id, at);
    if (res.rightId) {
      commit(res.tl);
      select(res.rightId);
    }
  };
  const doDelete = (ripple: boolean) => {
    if (!selected || selected.track.locked) return;
    commit(removeItem(timeline, selected.item.id, ripple));
    select(null);
  };
  const doDuplicate = () => {
    if (!selected || selected.track.locked) return;
    const r = duplicateItem(timeline, selected.item.id);
    commit(r.tl);
    if (r.newId) select(r.newId);
  };
  const addText = () => {
    const it = makeText("Your title", playFrame(), secondsToFrames(3, timeline.fps), Math.round(timeline.height / 11));
    commit(addItem(timeline, it).tl);
    select(it.id);
  };
  const addShape = () => {
    const it = makeShape(playFrame(), secondsToFrames(3, timeline.fps));
    commit(addItem(timeline, it).tl);
    select(it.id);
  };

  const tb = "control flex h-7 items-center gap-1.5 rounded-full px-2.5 text-[12px] font-medium";
  const ticks: number[] = [];
  const step = rulerStep(pps);
  for (let s = 0; s * pps < contentW; s += step) ticks.push(s);
  const empty = !timeline.tracks.length;

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="flex h-10 shrink-0 items-center gap-1.5 overflow-x-auto px-2.5">
        <button className={tb} onClick={doSplit} title="Split at playhead (S)">
          <Scissors size={13} /> Split
        </button>
        <button className={tb} onClick={doDuplicate} disabled={!selected} title="Duplicate (Ctrl/Cmd+D)">
          <Copy size={13} /> Duplicate
        </button>
        <button className={tb} onClick={() => doDelete(false)} disabled={!selected} title="Delete (Del)">
          <Trash2 size={13} /> Delete
        </button>
        <button className={tb} onClick={() => doDelete(true)} disabled={!selected} title="Delete and close the gap (Shift+Del)">
          Ripple
        </button>
        <span className="mx-1 h-4 w-px bg-[var(--edge)]" />
        <button className={tb} onClick={addText}>
          <Type size={13} /> Text
        </button>
        <button className={tb} onClick={addShape}>
          <Shapes size={13} /> Shape
        </button>
        <label className="ml-auto flex items-center gap-2 pl-2 text-[12px] text-fg-2">
          Zoom
          <input
            type="range"
            min={15}
            max={320}
            value={pps}
            aria-label="Timeline zoom"
            onChange={(e) => setPps(Number(e.target.value))}
            className="w-24 accent-[var(--accent)]"
          />
        </label>
      </div>

      <div ref={scroller} className="relative min-h-0 flex-1 overflow-auto border-t border-[var(--edge)]">
        <div className="relative" style={{ width: HEADER_W + contentW, minHeight: "100%" }}>
          {/* Ruler */}
          <div className="sticky top-0 z-30 flex bg-[var(--glass-content)]" style={{ height: RULER_H }}>
            <div className="sticky left-0 z-40 shrink-0 border-r border-b border-[var(--edge)] bg-[var(--glass-content)]" style={{ width: HEADER_W }} />
            <div
              ref={laneOrigin}
              onPointerDown={scrub}
              className="relative cursor-pointer border-b border-[var(--edge)] select-none"
              style={{ width: contentW, height: RULER_H }}
            >
              {ticks.map((s) => (
                <div key={s} className="absolute top-0 bottom-0 border-l border-[var(--edge)] pl-1 text-[10.5px] leading-[26px] text-fg-2" style={{ left: s * pps }}>
                  <span className="tnum">{fmtRuler(s)}</span>
                </div>
              ))}
            </div>
          </div>

          {empty && (
            <div
              className="absolute inset-x-0 top-[26px] bottom-0 grid place-items-center px-6 text-center"
              onDragOver={(e) => e.preventDefault()}
              onDrop={async (e) => {
                const raw = e.dataTransfer.getData(ASSET_DRAG_TYPE);
                if (raw) await addAssetAt(JSON.parse(raw) as MediaAsset, 0);
              }}
            >
              <div>
                <p className="text-[13.5px] font-medium">The timeline is empty</p>
                <p className="mt-1 text-[12.5px] text-fg-2">Drop media here, add text, or ask the agent to build a cut.</p>
              </div>
            </div>
          )}

          {/* Tracks */}
          {timeline.tracks.map((track) => (
            <div key={track.id} className="flex">
              <TrackHeader track={track} />
              <div
                data-track-id={track.id}
                className={clsx("relative border-b border-[var(--edge)]", track.muted && "opacity-50")}
                style={{ width: contentW, height: ROW_H }}
                onPointerDown={(e) => {
                  if (e.target === e.currentTarget) {
                    select(null);
                    scrub(e);
                  }
                }}
                onDragOver={(e) => {
                  if (e.dataTransfer.types.includes(ASSET_DRAG_TYPE)) e.preventDefault();
                }}
                onDrop={async (e) => {
                  const raw = e.dataTransfer.getData(ASSET_DRAG_TYPE);
                  if (!raw) return;
                  e.preventDefault();
                  const asset = JSON.parse(raw) as MediaAsset;
                  const left = e.currentTarget.getBoundingClientRect().left;
                  const f = Math.max(0, Math.round((e.clientX - left) / ppf));
                  await addAssetAt(asset, f, asset.kind === track.kind ? track.id : undefined);
                }}
              >
                {track.items.map((item) => {
                  const sel = item.id === selectedId;
                  return (
                    <div
                      key={item.id}
                      role="button"
                      tabIndex={0}
                      aria-label={`${item.type} clip: ${clipLabel(item, names)}`}
                      aria-pressed={sel}
                      onPointerDown={(e) => startGesture(e, item, track, "move")}
                      onKeyDown={(e) => {
                        if (e.key === "Enter" || e.key === " ") {
                          e.preventDefault();
                          select(item.id);
                        }
                      }}
                      className={clsx(
                        "absolute top-1 flex h-[calc(100%-8px)] items-center overflow-hidden rounded-[8px] px-2 text-[11.5px] font-medium",
                        track.locked ? "cursor-not-allowed" : "cursor-grab active:cursor-grabbing",
                      )}
                      style={{
                        left: item.from * ppf,
                        width: Math.max(4, item.durationInFrames * ppf),
                        background: KIND_TONE[item.type],
                        color: KIND_INK[item.type],
                        outline: sel ? "2px solid var(--accent)" : "none",
                        outlineOffset: 1,
                        boxShadow: "inset 0 1px 0 rgb(255 255 255 / .28), inset 0 -1px 0 rgb(0 0 0 / .18)",
                        touchAction: "none",
                      }}
                    >
                      {item.transitionIn && <span aria-hidden className="absolute inset-y-0 left-0 w-2.5 bg-gradient-to-r from-black/35 to-transparent" />}
                      {item.transitionOut && <span aria-hidden className="absolute inset-y-0 right-0 w-2.5 bg-gradient-to-l from-black/35 to-transparent" />}
                      <span className="pointer-events-none truncate">{clipLabel(item, names)}</span>
                      {!track.locked && (
                        <>
                          <span
                            aria-hidden
                            onPointerDown={(e) => startGesture(e, item, track, "l")}
                            className="absolute inset-y-0 left-0 w-2 cursor-ew-resize"
                            style={{ touchAction: "none" }}
                          />
                          <span
                            aria-hidden
                            onPointerDown={(e) => startGesture(e, item, track, "r")}
                            className="absolute inset-y-0 right-0 w-2 cursor-ew-resize"
                            style={{ touchAction: "none" }}
                          />
                        </>
                      )}
                    </div>
                  );
                })}
              </div>
            </div>
          ))}

          <Playhead ppf={ppf} getScroller={getScroller} />
        </div>
      </div>
    </div>
  );
}
