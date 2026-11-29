"use client";

import clsx from "clsx";
import { ChevronLeft, CircleAlert, Download, Redo2, Undo2 } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import AgentChat from "@/components/chat/AgentChat";
import { subscribeSessionEvents } from "@/hooks/useAgentSession";
import { duplicateItem, findItem, removeItem, splitItem } from "@/lib/video/ops";
import type { PatchOp, Timeline } from "@/lib/video/types";
import Gallery from "./motion/Gallery";
import GraphEditor from "./motion/GraphEditor";
import { useMotionUi, useSelectedMotion, type MotionPlan } from "./motion/useMotion";
import ExportDialog from "./ExportDialog";
import Inspector from "./Inspector";
import MediaLibrary from "./MediaLibrary";
import { useAssets } from "./media";
import TimelineView from "./Timeline";
import VideoPreview from "./VideoPreview";
import { usePlayhead } from "./usePlayhead";
import { useTimelineStore } from "./useTimelineStore";

type Tab = "media" | "motion" | "inspector" | "agent";
const TABS: { id: Tab; label: string }[] = [
  { id: "media", label: "Media" },
  { id: "motion", label: "Motion" },
  { id: "inspector", label: "Inspector" },
  { id: "agent", label: "Agent" },
];

function SaveStatus() {
  const save = useTimelineStore((s) => s.save);
  const error = useTimelineStore((s) => s.saveError);
  const persist = useTimelineStore((s) => s.persist);
  if (save === "error") {
    return (
      <button onClick={() => void persist()} title={error ?? undefined} className="flex items-center gap-1.5 text-[12px] text-danger">
        <CircleAlert size={13} /> Save failed. Retry
      </button>
    );
  }
  return (
    <span className="text-[12px] text-fg-2" aria-live="polite">
      {save === "saving" ? "Saving…" : save === "dirty" ? "Unsaved changes" : "Saved"}
    </span>
  );
}

export default function VideoEditor({ onBack }: { onBack: () => void }) {
  const projectId = useTimelineStore((s) => s.projectId);
  const name = useTimelineStore((s) => s.name);
  const canUndo = useTimelineStore((s) => s.past.length > 0);
  const canRedo = useTimelineStore((s) => s.future.length > 0);
  const undo = useTimelineStore((s) => s.undo);
  const redo = useTimelineStore((s) => s.redo);
  const rename = useTimelineStore((s) => s.rename);
  const lib = useAssets();
  const [tab, setTab] = useState<Tab>("media");
  const motionSel = useSelectedMotion();
  const bottom = useMotionUi((s) => s.bottom);
  const setBottom = useMotionUi((s) => s.setBottom);
  const [exporting, setExporting] = useState<{ jobId?: string } | null>(null);
  const [title, setTitle] = useState(name);
  const root = useRef<HTMLDivElement>(null);
  const refreshAssets = lib.refresh;

  // Debounced autosave: 3s after the last change, and a final save when the editor closes.
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const unsub = useTimelineStore.subscribe((s, prev) => {
      if (s.rev !== prev.rev && s.save === "dirty") {
        clearTimeout(timer);
        timer = setTimeout(() => void useTimelineStore.getState().persist(), 3000);
      }
      // Selecting a clip brings its properties forward.
      if (s.selectedId && s.selectedId !== prev.selectedId) setTab("inspector");
    });
    return () => {
      unsub();
      clearTimeout(timer);
      const s = useTimelineStore.getState();
      if (s.projectId && s.rev !== s.savedRev) void s.persist();
    };
  }, []);

  // The agent edits the timeline: apply its patch as one undo step.
  useEffect(() => {
    if (!projectId) return;
    return subscribeSessionEvents("video", projectId, (ev) => {
      if (ev.type === "timeline_patch") {
        const e = ev as { ops?: PatchOp[]; timeline?: Timeline };
        useTimelineStore.getState().applyPatch(e.ops ?? [], e.timeline);
        void refreshAssets(); // generated media (images, voiceover) may be new
      } else if (ev.type === "plan_updated") {
        useMotionUi.getState().setPlan((ev as { plan?: MotionPlan }).plan ?? null);
      } else if (ev.type === "render_started") {
        setExporting({ jobId: String((ev as { job_id?: string }).job_id ?? "") || undefined });
      }
    });
  }, [projectId, refreshAssets]);

  const back = useCallback(async () => {
    const s = useTimelineStore.getState();
    if (s.rev !== s.savedRev) await s.persist();
    s.unload();
    onBack();
  }, [onBack]);

  const onKeyDown = (e: React.KeyboardEvent) => {
    const t = e.target as HTMLElement;
    if (t.matches("input, textarea, select, [contenteditable=true]")) return;
    const s = useTimelineStore.getState();
    const tl = s.timeline;
    if (!tl) return;
    const mod = e.metaKey || e.ctrlKey;
    const ph = usePlayhead.getState();
    if (e.key === " ") {
      e.preventDefault();
      ph.toggle();
    } else if (mod && e.key.toLowerCase() === "z") {
      e.preventDefault();
      if (e.shiftKey) s.redo();
      else s.undo();
    } else if (mod && e.key.toLowerCase() === "y") {
      e.preventDefault();
      s.redo();
    } else if (mod && e.key.toLowerCase() === "d" && s.selectedId) {
      e.preventDefault();
      const r = duplicateItem(tl, s.selectedId);
      s.commit(r.tl);
      if (r.newId) s.select(r.newId);
    } else if (e.key.toLowerCase() === "s" && !mod) {
      e.preventDefault();
      const at = ph.frame;
      const pick =
        (s.selectedId ? findItem(tl, s.selectedId)?.item : undefined) ??
        tl.tracks.flatMap((tr) => (tr.locked ? [] : tr.items)).find((i) => i.from < at && at < i.from + i.durationInFrames);
      if (pick) {
        const r = splitItem(tl, pick.id, at);
        if (r.rightId) {
          s.commit(r.tl);
          s.select(r.rightId);
        }
      }
    } else if ((e.key === "Delete" || e.key === "Backspace") && s.selectedId) {
      e.preventDefault();
      const f = findItem(tl, s.selectedId);
      if (f && !f.track.locked) {
        s.commit(removeItem(tl, s.selectedId, e.shiftKey));
        s.select(null);
      }
    } else if (e.key === "ArrowLeft" || e.key === "ArrowRight") {
      e.preventDefault();
      ph.seek(ph.frame + (e.key === "ArrowRight" ? 1 : -1) * (e.shiftKey ? tl.fps : 1));
    }
  };

  if (!projectId) return null;

  return (
    <div ref={root} tabIndex={-1} onKeyDown={onKeyDown} className="relative flex h-full min-h-0 flex-col outline-none">
      <header className="flex h-12 shrink-0 items-center gap-2 border-b border-[var(--edge)] px-3">
        <button onClick={() => void back()} aria-label="Back to projects" className="control grid size-8 place-items-center rounded-full">
          <ChevronLeft size={16} />
        </button>
        <input
          aria-label="Project name"
          value={title}
          onChange={(e) => setTitle(e.target.value)}
          onBlur={() => title.trim() && title !== name && rename(title.trim())}
          onKeyDown={(e) => e.key === "Enter" && e.currentTarget.blur()}
          className="h-8 min-w-0 max-w-[260px] flex-1 rounded-[10px] bg-transparent px-2 text-[14px] font-semibold outline-none hover:bg-[var(--glass-control)] focus-visible:bg-[var(--glass-control)]"
        />
        <SaveStatus />
        <div className="ml-auto flex items-center gap-1.5">
          <button onClick={undo} disabled={!canUndo} aria-label="Undo" title="Undo (Ctrl/Cmd+Z)" className="control grid size-8 place-items-center rounded-full">
            <Undo2 size={14} />
          </button>
          <button onClick={redo} disabled={!canRedo} aria-label="Redo" title="Redo (Ctrl/Cmd+Shift+Z)" className="control grid size-8 place-items-center rounded-full">
            <Redo2 size={14} />
          </button>
          <button onClick={() => setExporting({})} className="btn-primary ml-1 flex h-8 items-center gap-1.5 rounded-full px-3.5 text-[13px] font-semibold">
            <Download size={14} /> Export
          </button>
        </div>
      </header>

      <div className="flex min-h-0 flex-1">
        <div className="flex min-w-0 flex-1 flex-col">
          <div className="min-h-[190px] flex-[3]">
            <VideoPreview assetUrls={lib.urls} />
          </div>
          <div className="flex min-h-[190px] flex-[2] flex-col border-t border-[var(--edge)]">
            {motionSel && (
              <div role="tablist" aria-label="Bottom panel" className="flex shrink-0 gap-1 px-2 py-1">
                {(["timeline", "graph"] as const).map((b) => (
                  <button key={b} role="tab" aria-selected={bottom === b} data-selected={bottom === b} onClick={() => setBottom(b)} className="control rounded-full px-3 py-1 text-[12px] font-medium capitalize">
                    {b}
                  </button>
                ))}
              </div>
            )}
            <div className="min-h-0 flex-1">{motionSel && bottom === "graph" ? <GraphEditor item={motionSel} /> : <TimelineView assets={lib.assets} />}</div>
          </div>
        </div>

        <aside className="flex w-[292px] shrink-0 flex-col border-l border-[var(--edge)]" aria-label="Studio panels">
          <div role="tablist" className="flex shrink-0 gap-1 p-2">
            {TABS.map((t) => (
              <button
                key={t.id}
                role="tab"
                id={`vt-${t.id}`}
                aria-selected={tab === t.id}
                aria-controls={`vp-${t.id}`}
                data-selected={tab === t.id}
                onClick={() => setTab(t.id)}
                className="control flex-1 rounded-full py-1.5 text-[12.5px] font-medium"
              >
                {t.label}
              </button>
            ))}
          </div>
          <div className="min-h-0 flex-1">
            <div role="tabpanel" id="vp-media" aria-labelledby="vt-media" className={clsx("h-full", tab !== "media" && "hidden")}>
              <MediaLibrary lib={lib} />
            </div>
            <div role="tabpanel" id="vp-motion" aria-labelledby="vt-motion" className={clsx("h-full", tab !== "motion" && "hidden")}>
              <Gallery />
            </div>
            <div role="tabpanel" id="vp-inspector" aria-labelledby="vt-inspector" className={clsx("h-full overflow-y-auto", tab !== "inspector" && "hidden")}>
              <Inspector />
            </div>
            <div role="tabpanel" id="vp-agent" aria-labelledby="vt-agent" className={clsx("h-full", tab !== "agent" && "hidden")}>
              <AgentChat appId="video" projectId={projectId} variant="panel" />
            </div>
          </div>
        </aside>
      </div>

      {exporting && <ExportDialog followJobId={exporting.jobId} onClose={() => setExporting(null)} />}
    </div>
  );
}
