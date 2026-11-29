"use client";

import { Player, type PlayerRef } from "@remotion/player";
import { Pause, Play, Repeat, SkipBack } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { API_URL } from "@/lib/api";
import { timecode } from "@/lib/video/helpers";
import type { TimelineCompositionProps } from "@/lib/video/types";
import Gizmos from "./motion/Gizmos";
import { TimelineComposition } from "./remotion/TimelineComposition";
import { usePlayhead } from "./usePlayhead";
import { useTimelineStore } from "./useTimelineStore";

function Timecode({ fps, total }: { fps: number; total: number }) {
  const frame = usePlayhead((s) => s.frame);
  return (
    <span className="tnum text-[12px] text-fg-2">
      {timecode(frame, fps)} <span className="text-fg-3">/ {timecode(total, fps)}</span>
    </span>
  );
}

function PlayButton() {
  const playing = usePlayhead((s) => s.playing);
  const toggle = usePlayhead((s) => s.toggle);
  return (
    <button onClick={toggle} aria-label={playing ? "Pause" : "Play"} className="btn-primary grid size-8 place-items-center rounded-full">
      {playing ? <Pause size={14} fill="currentColor" /> : <Play size={14} fill="currentColor" className="ml-0.5" />}
    </button>
  );
}

/** @remotion/player rendering the same TimelineComposition the server uses for export. */
export default function VideoPreview({ assetUrls }: { assetUrls: Record<string, string> }) {
  const timeline = useTimelineStore((s) => s.timeline);
  const attach = usePlayhead((s) => s.attach);
  const setFrame = usePlayhead((s) => s.setFrame);
  const setPlaying = usePlayhead((s) => s.setPlaying);
  const seek = usePlayhead((s) => s.seek);
  const playerRef = useRef<PlayerRef>(null);
  const stage = useRef<HTMLDivElement>(null);
  const [loop, setLoop] = useState(false);

  const inputProps = useMemo<TimelineCompositionProps | null>(
    () => (timeline ? { timeline, assetBase: API_URL, assetUrls } : null),
    [timeline, assetUrls],
  );

  const bind = useCallback(
    (p: PlayerRef | null) => {
      playerRef.current = p;
      attach(p);
    },
    [attach],
  );

  useEffect(() => {
    const p = playerRef.current;
    if (!p) return;
    attach(p);
    const onFrame = (e: { detail: { frame: number } }) => setFrame(e.detail.frame);
    const onPlay = () => setPlaying(true);
    const onPause = () => setPlaying(false);
    p.addEventListener("frameupdate", onFrame);
    p.addEventListener("play", onPlay);
    p.addEventListener("pause", onPause);
    p.addEventListener("ended", onPause);
    return () => {
      p.removeEventListener("frameupdate", onFrame);
      p.removeEventListener("play", onPlay);
      p.removeEventListener("pause", onPause);
      p.removeEventListener("ended", onPause);
    };
  }, [setFrame, setPlaying, attach, timeline?.fps]);

  if (!timeline || !inputProps) return null;
  const empty = !timeline.tracks.some((t) => t.items.length);

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div ref={stage} className="relative min-h-0 flex-1 bg-[oklch(0.1_0.003_250)]">
        <Player
          ref={bind}
          component={TimelineComposition}
          inputProps={inputProps}
          durationInFrames={Math.max(1, timeline.durationInFrames)}
          fps={timeline.fps}
          compositionWidth={timeline.width}
          compositionHeight={timeline.height}
          loop={loop}
          clickToPlay
          acknowledgeRemotionLicense
          style={{ width: "100%", height: "100%" }}
        />
        <Gizmos stage={stage} />
        {empty && (
          <div className="pointer-events-none absolute inset-0 grid place-items-center text-center">
            <div>
              <p className="text-[14px] font-medium text-white/85">Nothing here yet</p>
              <p className="mt-1 text-[12.5px] text-white/60">Add media or text, or ask the agent to make something.</p>
            </div>
          </div>
        )}
      </div>
      <div className="flex h-11 shrink-0 items-center gap-2.5 px-3">
        <button onClick={() => seek(0)} aria-label="Back to start" className="control grid size-8 place-items-center rounded-full">
          <SkipBack size={14} />
        </button>
        <PlayButton />
        <Timecode fps={timeline.fps} total={timeline.durationInFrames} />
        <button
          onClick={() => setLoop((l) => !l)}
          aria-pressed={loop}
          aria-label="Loop"
          data-selected={loop}
          className="control ml-auto grid size-8 place-items-center rounded-full"
        >
          <Repeat size={14} />
        </button>
        <span className="tnum text-[12px] text-fg-2">
          {timeline.width}×{timeline.height} · {timeline.fps}fps
        </span>
      </div>
    </div>
  );
}
