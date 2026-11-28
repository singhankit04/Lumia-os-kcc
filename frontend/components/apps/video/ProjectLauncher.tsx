"use client";

import clsx from "clsx";
import { Clapperboard, LoaderCircle, Plus, Trash2 } from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import { api } from "@/lib/api";
import { ASPECT_LABELS, timecode } from "@/lib/video/helpers";
import type { VideoProject } from "@/lib/video/types";

interface AspectMap {
  [k: string]: { width: number; height: number };
}

function ago(ts?: number): string {
  if (!ts) return "";
  const s = Math.max(0, Date.now() / 1000 - ts);
  if (s < 60) return "just now";
  if (s < 3600) return `${Math.floor(s / 60)} min ago`;
  if (s < 86400) return `${Math.floor(s / 3600)} h ago`;
  return `${Math.floor(s / 86400)} d ago`;
}

function aspectOf(p: VideoProject): string {
  const t = p.timeline;
  if (!t) return "";
  const g = (a: number, b: number): number => (b ? g(b, a % b) : a);
  const d = g(t.width, t.height);
  const key = `${t.width / d}:${t.height / d}`;
  return key === "16:9" || key === "9:16" || key === "1:1" || key === "4:5" ? key : `${t.width}×${t.height}`;
}

export default function ProjectLauncher({ onOpen, notice }: { onOpen: (id: string) => void; notice?: string | null }) {
  const [projects, setProjects] = useState<VideoProject[] | null>(null);
  const [aspects, setAspects] = useState<AspectMap>({ "16:9": { width: 1920, height: 1080 } });
  const [error, setError] = useState<string | null>(null);
  const [name, setName] = useState("");
  const [aspect, setAspect] = useState("16:9");
  const [fps, setFps] = useState(30);
  const [creating, setCreating] = useState(false);
  const [armed, setArmed] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      setProjects(await api.get<VideoProject[]>("/api/video/projects"));
      setError(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not load projects");
    }
  }, []);

  useEffect(() => {
    let live = true;
    api
      .get<VideoProject[]>("/api/video/projects")
      .then((d) => live && setProjects(d))
      .catch((e: unknown) => live && setError(e instanceof Error ? e.message : "Could not load projects"));
    api
      .get<AspectMap>("/api/video/aspects")
      .then((a) => live && setAspects(a))
      .catch(() => undefined);
    return () => {
      live = false;
    };
  }, []);

  const create = async () => {
    setCreating(true);
    setError(null);
    try {
      const p = await api.post<VideoProject>("/api/video/projects", { name: name.trim() || "Untitled video", aspect, fps });
      onOpen(p.id);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not create the project");
      setCreating(false);
    }
  };

  const remove = async (id: string) => {
    setArmed(null);
    try {
      await api.del(`/api/video/projects/${id}`);
      setProjects((ps) => ps?.filter((p) => p.id !== id) ?? null);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not delete");
    }
  };

  return (
    <div className="h-full overflow-y-auto">
      <div className="mx-auto max-w-[640px] px-6 py-8">
        <div className="flex items-center gap-3">
          <span className="grid size-10 place-items-center rounded-[12px] bg-[var(--glass-control)]">
            <Clapperboard size={20} strokeWidth={1.75} />
          </span>
          <div>
            <h1 className="text-[22px] leading-tight font-semibold tracking-[-0.02em]">Lumia Studio</h1>
            <p className="text-[13px] text-fg-2">Edit by hand, or tell the agent what to cut.</p>
          </div>
        </div>

        {notice && <p role="status" className="mt-4 rounded-[12px] bg-[var(--glass-control)] px-3 py-2 text-[13px]">{notice}</p>}

        <form
          onSubmit={(e) => {
            e.preventDefault();
            void create();
          }}
          className="mt-6 rounded-[18px] bg-[var(--glass-control)] p-4 shadow-[inset_0_0_0_.5px_var(--edge)]"
        >
          <label htmlFor="vp-name" className="mb-1.5 block text-[12px] font-semibold text-fg-2">New project</label>
          <div className="flex gap-2">
            <input
              id="vp-name"
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="Untitled video"
              maxLength={80}
              className="control h-10 min-w-0 flex-1 rounded-[12px] px-3 text-[14px] outline-none focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[var(--ring)]"
            />
            <button type="submit" disabled={creating} className="btn-primary flex h-10 items-center gap-1.5 rounded-full px-4 text-[13.5px] font-semibold">
              {creating ? <LoaderCircle size={15} className="animate-spin" /> : <Plus size={15} />} Create
            </button>
          </div>
          <div className="mt-3 flex flex-wrap items-center gap-2">
            <div role="radiogroup" aria-label="Aspect ratio" className="flex gap-1">
              {Object.keys(aspects).map((k) => (
                <button
                  key={k}
                  type="button"
                  role="radio"
                  aria-checked={aspect === k}
                  data-selected={aspect === k}
                  onClick={() => setAspect(k)}
                  className="control rounded-full px-3 py-1 text-[12.5px] font-medium"
                >
                  {k} <span className="text-fg-2">{ASPECT_LABELS[k] ?? ""}</span>
                </button>
              ))}
            </div>
            <select aria-label="Frame rate" value={fps} onChange={(e) => setFps(Number(e.target.value))} className="control ml-auto h-8 rounded-full px-3 text-[12.5px] outline-none">
              {[24, 30, 60].map((f) => <option key={f} value={f}>{f} fps</option>)}
            </select>
          </div>
        </form>

        {error && (
          <p role="alert" className="mt-4 flex items-center justify-between gap-3 rounded-[12px] bg-[var(--glass-control)] px-3 py-2 text-[13px] text-danger">
            {error}
            <button onClick={() => void load()} className="underline">Retry</button>
          </p>
        )}

        <h2 className="mt-8 mb-2 text-[12px] font-semibold text-fg-2">Projects</h2>
        {projects === null && !error ? (
          <div className="space-y-2" aria-busy>
            {[0, 1, 2].map((i) => <div key={i} className="h-14 animate-pulse rounded-[14px] bg-[var(--glass-control)]" />)}
          </div>
        ) : projects && projects.length === 0 ? (
          <p className="rounded-[14px] bg-[var(--glass-control)] px-4 py-6 text-center text-[13px] text-fg-2">No projects yet. Create one above.</p>
        ) : (
          <ul className="space-y-1.5">
            {projects?.map((p) => {
              const frames = p.timeline?.durationInFrames ?? 0;
              return (
                <li key={p.id} className="group flex items-center gap-2 rounded-[14px] hover:bg-[var(--glass-control)]">
                  <button onClick={() => onOpen(p.id)} className="flex min-w-0 flex-1 items-center gap-3 rounded-[14px] px-3 py-2.5 text-left">
                    <span className="grid size-9 shrink-0 place-items-center rounded-[10px] bg-[var(--glass-control)] text-fg-2">
                      <Clapperboard size={16} />
                    </span>
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-[14px] font-medium">{p.name}</span>
                      <span className="tnum block text-[12px] text-fg-2">
                        {[aspectOf(p), p.timeline ? timecode(frames, p.timeline.fps) : "", ago(p.updated_at)].filter(Boolean).join(" · ")}
                      </span>
                    </span>
                  </button>
                  <button
                    onClick={() => (armed === p.id ? void remove(p.id) : setArmed(p.id))}
                    onBlur={() => setArmed(null)}
                    aria-label={armed === p.id ? `Confirm delete ${p.name}` : `Delete ${p.name}`}
                    className={clsx("mr-2 grid h-8 shrink-0 place-items-center rounded-full px-2.5 text-[12px] font-medium", armed === p.id ? "bg-[var(--danger)] text-white" : "control opacity-0 group-hover:opacity-100 focus-visible:opacity-100")}
                  >
                    {armed === p.id ? "Delete?" : <Trash2 size={13} />}
                  </button>
                </li>
              );
            })}
          </ul>
        )}
      </div>
    </div>
  );
}
