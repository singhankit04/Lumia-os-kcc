"use client";

import { Captions, LoaderCircle } from "lucide-react";
import { useId, useState, type ReactNode } from "react";
import { api } from "@/lib/api";
import { ASPECT_LABELS } from "@/lib/video/helpers";
import { addItem, findItem, makeCaption, setCanvas, updateItem } from "@/lib/video/ops";
import type { Caption, Item, Transition, TransitionType } from "@/lib/video/types";
import { useTimelineStore } from "./useTimelineStore";

const ASPECTS: Record<string, [number, number]> = { "16:9": [1920, 1080], "9:16": [1080, 1920], "1:1": [1080, 1080], "4:5": [1080, 1350] };
const FIELD = "control h-8 w-full rounded-[10px] px-2.5 text-[12.5px] outline-none focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[var(--ring)]";

function Row({ label, children, htmlFor }: { label: string; children: ReactNode; htmlFor?: string }) {
  return (
    <div className="grid grid-cols-[84px_1fr] items-center gap-2">
      <label htmlFor={htmlFor} className="text-[12px] text-fg-2">
        {label}
      </label>
      <div>{children}</div>
    </div>
  );
}

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="space-y-2.5 border-b border-[var(--edge)] px-3 py-3 last:border-0">
      <h3 className="text-[12px] font-semibold text-fg-2">{title}</h3>
      {children}
    </section>
  );
}

function Num({ label, value, onChange, step = 1, min, max }: { label: string; value: number; onChange: (v: number) => void; step?: number; min?: number; max?: number }) {
  const id = useId();
  return (
    <Row label={label} htmlFor={id}>
      <input
        id={id}
        type="number"
        className={`${FIELD} tnum`}
        value={Number.isFinite(value) ? Math.round(value * 1000) / 1000 : 0}
        step={step}
        min={min}
        max={max}
        onChange={(e) => {
          const v = Number(e.target.value);
          if (Number.isFinite(v)) onChange(min !== undefined ? Math.max(min, v) : v);
        }}
      />
    </Row>
  );
}

function Slide({ label, value, onChange, min, max, step }: { label: string; value: number; onChange: (v: number) => void; min: number; max: number; step: number }) {
  const id = useId();
  return (
    <Row label={label} htmlFor={id}>
      <div className="flex items-center gap-2">
        <input id={id} type="range" min={min} max={max} step={step} value={value} onChange={(e) => onChange(Number(e.target.value))} className="w-full accent-[var(--accent)]" />
        <span className="tnum w-9 shrink-0 text-right text-[11.5px] text-fg-2">{Math.round(value * 100) / 100}</span>
      </div>
    </Row>
  );
}

function Pick<T extends string>({ label, value, options, onChange }: { label: string; value: T; options: { id: T; label: string }[]; onChange: (v: T) => void }) {
  const id = useId();
  return (
    <Row label={label} htmlFor={id}>
      <select id={id} className={FIELD} value={value} onChange={(e) => onChange(e.target.value as T)}>
        {options.map((o) => (
          <option key={o.id} value={o.id}>
            {o.label}
          </option>
        ))}
      </select>
    </Row>
  );
}

function Color({ label, value, onChange }: { label: string; value: string; onChange: (v: string) => void }) {
  const id = useId();
  return (
    <Row label={label} htmlFor={id}>
      <div className="flex items-center gap-2">
        <input id={id} type="color" value={/^#[0-9a-f]{6}$/i.test(value) ? value : "#ffffff"} onChange={(e) => onChange(e.target.value)} className="h-8 w-10 cursor-pointer rounded-[8px] bg-transparent" />
        <span className="tnum text-[12px] text-fg-2">{value}</span>
      </div>
    </Row>
  );
}

const TR_OPTS: { id: TransitionType | "none"; label: string }[] = [
  { id: "none", label: "None" },
  { id: "fade", label: "Fade" },
  { id: "slide", label: "Slide" },
  { id: "wipe", label: "Wipe" },
  { id: "zoom", label: "Zoom" },
];

function TransitionRow({ label, value, onChange }: { label: string; value?: Transition | null; onChange: (t: Transition | null) => void }) {
  return (
    <>
      <Pick label={label} value={value?.type ?? "none"} options={TR_OPTS} onChange={(t) => onChange(t === "none" ? null : { type: t, durationInFrames: value?.durationInFrames ?? 15 })} />
      {value && <Num label="Frames" value={value.durationInFrames} min={1} onChange={(n) => onChange({ ...value, durationInFrames: Math.round(n) })} />}
    </>
  );
}

function CaptionButton({ item }: { item: Extract<Item, { type: "video" | "audio" }> }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const commit = useTimelineStore((s) => s.commit);
  const select = useTimelineStore((s) => s.select);
  const run = async () => {
    const tl = useTimelineStore.getState().timeline;
    if (!tl || !item.src.startsWith("asset:")) {
      setError("Captions need an uploaded clip.");
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const res = await api.post<{ captions: Caption[] }>("/api/video/transcribe", { asset_id: item.src.slice(6) });
      const shift = (item.trimStart / tl.fps) * 1000; // caption times are relative to the clip's start on the timeline
      const caps = res.captions
        .map((c) => ({ ...c, startMs: c.startMs - shift, endMs: c.endMs - shift, timestampMs: c.timestampMs != null ? c.timestampMs - shift : null }))
        .filter((c) => c.endMs > 0);
      if (!caps.length) {
        setError("No speech was found.");
        return;
      }
      const cap = makeCaption(caps, item.from, item.durationInFrames);
      const latest = useTimelineStore.getState().timeline ?? tl;
      commit(addItem(latest, cap).tl);
      select(cap.id);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Transcription failed");
    } finally {
      setBusy(false);
    }
  };
  return (
    <div>
      <button onClick={() => void run()} disabled={busy} className="control flex h-8 w-full items-center justify-center gap-2 rounded-full text-[12.5px] font-medium">
        {busy ? <LoaderCircle size={14} className="animate-spin" /> : <Captions size={14} />} Generate captions
      </button>
      {error && <p role="alert" className="mt-1.5 text-[12px] text-danger">{error}</p>}
    </div>
  );
}

function CanvasPanel() {
  const tl = useTimelineStore((s) => s.timeline);
  const commit = useTimelineStore((s) => s.commit);
  if (!tl) return null;
  const aspect = Object.entries(ASPECTS).find(([, [w, h]]) => w === tl.width && h === tl.height)?.[0] ?? "custom";
  return (
    <>
      <Section title="Canvas">
        <Pick
          label="Aspect"
          value={aspect}
          options={[...Object.keys(ASPECTS).map((k) => ({ id: k, label: `${k} · ${ASPECT_LABELS[k]}` })), ...(aspect === "custom" ? [{ id: "custom", label: `${tl.width}×${tl.height}` }] : [])]}
          onChange={(k) => ASPECTS[k] && commit(setCanvas(tl, ASPECTS[k][0], ASPECTS[k][1]))}
        />
        <Pick label="Frame rate" value={String(tl.fps)} options={[{ id: "24", label: "24 fps" }, { id: "30", label: "30 fps" }, { id: "60", label: "60 fps" }]} onChange={(f) => commit(setCanvas(tl, tl.width, tl.height, Number(f)))} />
        <Color label="Background" value={tl.background} onChange={(c) => commit({ ...tl, background: c }, "bg")} />
      </Section>
      <p className="px-3 pt-2 text-[12px] text-fg-2">Select a clip on the timeline to edit its properties.</p>
    </>
  );
}

export default function Inspector() {
  const tl = useTimelineStore((s) => s.timeline);
  const selectedId = useTimelineStore((s) => s.selectedId);
  const commit = useTimelineStore((s) => s.commit);
  const found = tl && selectedId ? findItem(tl, selectedId) : null;
  if (!tl || !found) return <CanvasPanel />;
  const item = found.item;
  const fps = tl.fps;
  const patch = (p: Partial<Item>, key: string) => commit(updateItem(tl, item.id, p), `${item.id}:${key}`);
  const dur = (frames: number) => {
    const d = Math.max(1, Math.round(frames));
    if (item.type === "video") patch({ durationInFrames: d, trimEnd: item.trimStart + Math.round(d * item.playbackRate) }, "dur");
    else patch({ durationInFrames: d }, "dur");
  };

  return (
    <div>
      <Section title={`${item.type[0].toUpperCase()}${item.type.slice(1)} clip`}>
        <Num label="Start (s)" value={item.from / fps} step={0.1} min={0} onChange={(v) => patch({ from: Math.round(v * fps) }, "from")} />
        <Num label="Length (s)" value={item.durationInFrames / fps} step={0.1} min={1 / fps} onChange={(v) => dur(v * fps)} />
      </Section>

      {item.type === "video" && (
        <Section title="Video">
          <Slide label="Speed" value={item.playbackRate} min={0.25} max={4} step={0.25} onChange={(v) => patch({ playbackRate: v, trimEnd: item.trimStart + Math.round(item.durationInFrames * v) }, "rate")} />
          <Slide label="Volume" value={item.volume} min={0} max={2} step={0.05} onChange={(v) => patch({ volume: v }, "vol")} />
          <Slide label="Opacity" value={item.opacity} min={0} max={1} step={0.05} onChange={(v) => patch({ opacity: v }, "op")} />
          <Pick label="Fit" value={item.fit} options={[{ id: "cover", label: "Fill" }, { id: "contain", label: "Fit" }]} onChange={(v) => patch({ fit: v }, "fit")} />
          <Slide label="Scale" value={item.scale} min={0.1} max={3} step={0.05} onChange={(v) => patch({ scale: v }, "scale")} />
          <Num label="X (px)" value={item.x} onChange={(v) => patch({ x: v }, "x")} />
          <Num label="Y (px)" value={item.y} onChange={(v) => patch({ y: v }, "y")} />
          <CaptionButton item={item} />
        </Section>
      )}

      {item.type === "audio" && (
        <Section title="Audio">
          <Slide label="Volume" value={item.volume} min={0} max={2} step={0.05} onChange={(v) => patch({ volume: v }, "vol")} />
          <Num label="Fade in (s)" value={(item.fadeInFrames ?? 0) / fps} step={0.1} min={0} onChange={(v) => patch({ fadeInFrames: Math.round(v * fps) }, "fi")} />
          <Num label="Fade out (s)" value={(item.fadeOutFrames ?? 0) / fps} step={0.1} min={0} onChange={(v) => patch({ fadeOutFrames: Math.round(v * fps) }, "fo")} />
          <CaptionButton item={item} />
        </Section>
      )}

      {item.type === "image" && (
        <Section title="Image">
          <Pick label="Fit" value={item.fit} options={[{ id: "cover", label: "Fill" }, { id: "contain", label: "Fit" }]} onChange={(v) => patch({ fit: v }, "fit")} />
          <Slide label="Scale" value={item.scale} min={0.1} max={3} step={0.05} onChange={(v) => patch({ scale: v }, "scale")} />
          <Num label="X (px)" value={item.x} onChange={(v) => patch({ x: v }, "x")} />
          <Num label="Y (px)" value={item.y} onChange={(v) => patch({ y: v }, "y")} />
          <Row label="Slow zoom">
            <label className="flex items-center gap-2 text-[12.5px]">
              <input type="checkbox" checked={item.kenBurns} onChange={(e) => patch({ kenBurns: e.target.checked }, "kb")} className="accent-[var(--accent)]" /> Ken Burns
            </label>
          </Row>
        </Section>
      )}

      {item.type === "text" && (
        <Section title="Text">
          <textarea
            aria-label="Text content"
            value={item.text}
            rows={3}
            onChange={(e) => patch({ text: e.target.value }, "text")}
            className="control w-full resize-y rounded-[10px] px-2.5 py-2 text-[13px] outline-none focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[var(--ring)]"
          />
          <Num label="Size (px)" value={item.fontSize} min={1} onChange={(v) => patch({ fontSize: Math.round(v) }, "fs")} />
          <Color label="Color" value={item.color} onChange={(v) => patch({ color: v }, "color")} />
          <Pick label="Align" value={item.align} options={[{ id: "left", label: "Left" }, { id: "center", label: "Center" }, { id: "right", label: "Right" }]} onChange={(v) => patch({ align: v }, "align")} />
          <Pick
            label="Animation"
            value={item.animation}
            options={[{ id: "none", label: "None" }, { id: "fade", label: "Fade" }, { id: "slide-up", label: "Slide up" }, { id: "pop", label: "Pop" }, { id: "typewriter", label: "Typewriter" }]}
            onChange={(v) => patch({ animation: v }, "anim")}
          />
          <Num label="X (px)" value={item.x} onChange={(v) => patch({ x: v }, "x")} />
          <Num label="Y (px)" value={item.y} onChange={(v) => patch({ y: v }, "y")} />
        </Section>
      )}

      {item.type === "caption" && (
        <Section title="Captions">
          <p className="text-[12px] text-fg-2">{item.captions.length} words</p>
          <Num label="Size (px)" value={item.style.fontSize} min={1} onChange={(v) => patch({ style: { ...item.style, fontSize: Math.round(v) } }, "cs")} />
          <Color label="Text" value={item.style.color} onChange={(v) => patch({ style: { ...item.style, color: v } }, "cc")} />
          <Color label="Highlight" value={item.style.activeColor} onChange={(v) => patch({ style: { ...item.style, activeColor: v } }, "ca")} />
          <Num label="Group (ms)" value={item.style.groupMs} step={100} min={200} onChange={(v) => patch({ style: { ...item.style, groupMs: Math.round(v) } }, "cg")} />
        </Section>
      )}

      {item.type === "shape" && (
        <Section title="Shape">
          <Pick label="Shape" value={item.shape} options={[{ id: "rect", label: "Rectangle" }, { id: "circle", label: "Circle" }]} onChange={(v) => patch({ shape: v }, "shape")} />
          <Color label="Fill" value={item.fill} onChange={(v) => patch({ fill: v }, "fill")} />
          <Num label="X (px)" value={item.x} onChange={(v) => patch({ x: v }, "x")} />
          <Num label="Y (px)" value={item.y} onChange={(v) => patch({ y: v }, "y")} />
          <Num label="Width" value={item.width} min={1} onChange={(v) => patch({ width: v }, "w")} />
          <Num label="Height" value={item.height} min={1} onChange={(v) => patch({ height: v }, "h")} />
        </Section>
      )}

      <Section title="Transitions">
        <TransitionRow label="In" value={item.transitionIn} onChange={(t) => patch({ transitionIn: t }, "tin")} />
        <TransitionRow label="Out" value={item.transitionOut} onChange={(t) => patch({ transitionOut: t }, "tout")} />
      </Section>
    </div>
  );
}
