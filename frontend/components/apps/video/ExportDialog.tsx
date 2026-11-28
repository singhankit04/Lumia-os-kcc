"use client";

import { CircleAlert, Download, LoaderCircle, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { api, ApiError } from "@/lib/api";
import type { RenderJob } from "@/lib/video/types";
import { useTimelineStore } from "./useTimelineStore";

const FORMATS = [
  { id: "mp4", label: "MP4 (H.264)" },
  { id: "webm", label: "WebM" },
  { id: "gif", label: "GIF" },
] as const;
const QUALITY = [
  { id: 0.5, label: "Draft (half size)" },
  { id: 1, label: "Full size" },
  { id: 1.5, label: "High (1.5×)" },
] as const;

/** Export sheet: starts a render and follows its progress. `followJobId` attaches to a job the agent started. */
export default function ExportDialog({ onClose, followJobId }: { onClose: () => void; followJobId?: string }) {
  const projectId = useTimelineStore((s) => s.projectId);
  const [format, setFormat] = useState<(typeof FORMATS)[number]["id"]>("mp4");
  const [scale, setScale] = useState<number>(1);
  const [jobId, setJobId] = useState<string | null>(followJobId ?? null);
  const [job, setJob] = useState<RenderJob | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [starting, setStarting] = useState(false);
  const closeRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    closeRef.current?.focus();
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  // Poll the job until it settles.
  useEffect(() => {
    if (!jobId) return;
    let stop = false;
    let timer: ReturnType<typeof setTimeout>;
    const tick = async () => {
      try {
        const j = await api.get<RenderJob>(`/api/video/render/${jobId}`);
        if (stop) return;
        setJob(j);
        if (j.status === "queued" || j.status === "rendering") timer = setTimeout(tick, 1200);
      } catch (e) {
        if (!stop) setError(e instanceof Error ? e.message : "Lost track of the render");
      }
    };
    void tick();
    return () => {
      stop = true;
      clearTimeout(timer);
    };
  }, [jobId]);

  const start = async () => {
    if (!projectId) return;
    setStarting(true);
    setError(null);
    try {
      await useTimelineStore.getState().persist(); // render the latest edit
      const j = await api.post<RenderJob>(`/api/video/projects/${projectId}/render`, { format, scale });
      setJob(j);
      setJobId(j.id);
    } catch (e) {
      setError(
        e instanceof ApiError && e.status === 409
          ? "A render is already running. Wait for it to finish."
          : e instanceof ApiError && e.status === 400
            ? e.message
            : e instanceof Error
              ? e.message
              : "Could not start the render",
      );
    } finally {
      setStarting(false);
    }
  };

  const running = job && (job.status === "queued" || job.status === "rendering");
  const failed = job?.status === "error";
  const done = job?.status === "done";
  const pct = Math.round((job?.progress ?? 0) * 100);

  return (
    <div className="absolute inset-0 z-50 grid place-items-center bg-black/30 p-4" onPointerDown={(e) => e.target === e.currentTarget && onClose()}>
      <div role="dialog" aria-modal="true" aria-label="Export video" className="relative w-full max-w-[420px] rounded-[22px]">
        <div aria-hidden className="glass glass-pop pointer-events-none absolute inset-0 rounded-[22px]" />
        <div className="relative z-10 p-5">
          <div className="flex items-center justify-between">
            <h2 className="text-[17px] font-semibold tracking-[-0.01em]">Export video</h2>
            <button ref={closeRef} onClick={onClose} aria-label="Close" className="control grid size-7 place-items-center rounded-full">
              <X size={14} />
            </button>
          </div>

          {!jobId && (
            <div className="mt-4 space-y-3">
              <div>
                <label htmlFor="exp-format" className="mb-1 block text-[12px] font-semibold text-fg-2">Format</label>
                <select id="exp-format" value={format} onChange={(e) => setFormat(e.target.value as typeof format)} className="control h-9 w-full rounded-[12px] px-3 text-[13px] outline-none">
                  {FORMATS.map((f) => <option key={f.id} value={f.id}>{f.label}</option>)}
                </select>
              </div>
              <div>
                <label htmlFor="exp-scale" className="mb-1 block text-[12px] font-semibold text-fg-2">Quality</label>
                <select id="exp-scale" value={scale} onChange={(e) => setScale(Number(e.target.value))} className="control h-9 w-full rounded-[12px] px-3 text-[13px] outline-none">
                  {QUALITY.map((q) => <option key={q.id} value={q.id}>{q.label}</option>)}
                </select>
              </div>
              {error && (
                <p role="alert" className="flex gap-2 rounded-[12px] bg-[var(--glass-control)] px-3 py-2 text-[12.5px] text-danger">
                  <CircleAlert size={15} className="mt-px shrink-0" /> {error}
                </p>
              )}
              <button onClick={() => void start()} disabled={starting} className="btn-primary flex h-10 w-full items-center justify-center gap-2 rounded-full text-[14px] font-semibold">
                {starting && <LoaderCircle size={15} className="animate-spin" />} Start export
              </button>
            </div>
          )}

          {jobId && (
            <div className="mt-4" aria-live="polite">
              {running && (
                <>
                  <div className="flex justify-between text-[12.5px]">
                    <span>{job?.status === "queued" ? "Queued…" : "Rendering…"}</span>
                    <span className="tnum text-fg-2">{pct}%</span>
                  </div>
                  <div className="mt-2 h-2 overflow-hidden rounded-full bg-[var(--glass-control)]" role="progressbar" aria-valuenow={pct} aria-valuemin={0} aria-valuemax={100}>
                    <div className="h-full rounded-full bg-[var(--accent)] transition-[width] duration-300" style={{ width: `${Math.max(3, pct)}%` }} />
                  </div>
                  <p className="mt-3 text-[12px] text-fg-2">You can close this; the render keeps going.</p>
                </>
              )}
              {!job && !error && <p className="flex items-center gap-2 text-[13px] text-fg-2"><LoaderCircle size={14} className="animate-spin" /> Starting…</p>}
              {done && (
                <div className="text-center">
                  <p className="text-[14px] font-medium">Your video is ready.</p>
                  <a href={api.url(job?.download_url ?? `/api/video/render/${jobId}/download`)} download className="btn-primary mt-3 inline-flex h-10 items-center gap-2 rounded-full px-5 text-[14px] font-semibold">
                    <Download size={15} /> Download .{job?.format}
                  </a>
                </div>
              )}
              {(failed || error) && (
                <div role="alert" className="rounded-[12px] bg-[var(--glass-control)] px-3 py-2.5 text-[12.5px]">
                  <p className="flex gap-2 text-danger"><CircleAlert size={15} className="mt-px shrink-0" /> {job?.error || error || "The render failed."}</p>
                  {/render service|unreachable|connect|refused/i.test(job?.error ?? error ?? "") && (
                    <p className="mt-1.5 text-fg-2">The render service (Remotion, default http://localhost:4000) is not reachable. Start it and try again.</p>
                  )}
                  <button onClick={() => { setJobId(null); setJob(null); setError(null); }} className="control mt-2.5 rounded-full px-3 py-1 text-[12.5px] font-medium">
                    Try again
                  </button>
                </div>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
