"use client";

import clsx from "clsx";
import { FolderOpen, LoaderCircle, Plus, RefreshCw, Trash2, TriangleAlert } from "lucide-react";
import { useEffect, useState, type FormEvent } from "react";
import { FileIcon } from "./fileIcons";
import { describeError, ideApi } from "./ideApi";
import type { IDEProject, IDETemplate } from "./types";

const TEMPLATE_INFO: Record<string, { label: string; blurb: string; sample: string }> = {
  "react-vite": { label: "React + Vite", blurb: "A fast React app with hot reload.", sample: "vite.config.js" },
  next: { label: "Next.js", blurb: "Full-stack React with routing.", sample: "next.config.js" },
  "node-express": { label: "Node + Express", blurb: "A small HTTP API in JavaScript.", sample: "package.json" },
  "python-fastapi": { label: "Python + FastAPI", blurb: "An async Python web API.", sample: "main.py" },
  "static-html": { label: "Static HTML", blurb: "Plain HTML, CSS and JavaScript.", sample: "index.html" },
  blank: { label: "Blank", blurb: "An empty project. Let the agent decide.", sample: "README.md" },
};

const info = (id: string) => TEMPLATE_INFO[id] ?? { label: id, blurb: "", sample: "file.txt" };

function ago(ts?: number): string {
  if (!ts) return "";
  const s = Math.max(0, Date.now() / 1000 - ts);
  if (s < 60) return "just now";
  if (s < 3600) return `${Math.floor(s / 60)} min ago`;
  if (s < 86400) return `${Math.floor(s / 3600)} h ago`;
  return `${Math.floor(s / 86400)} d ago`;
}

export default function ProjectLauncher({ onOpen, notice }: { onOpen: (p: IDEProject) => void; notice?: string | null }) {
  const [projects, setProjects] = useState<IDEProject[] | null>(null);
  const [templates, setTemplates] = useState<IDETemplate[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [name, setName] = useState("");
  const [template, setTemplate] = useState("react-vite");
  const [creating, setCreating] = useState(false);
  const [createError, setCreateError] = useState<string | null>(null);
  const [confirmDelete, setConfirmDelete] = useState<string | null>(null);
  const [now, setNow] = useState(0);

  const [tick, setTick] = useState(0);

  useEffect(() => {
    let live = true;
    Promise.all([ideApi.projects(), ideApi.templates()])
      .then(([p, t]) => {
        if (!live) return;
        setError(null);
        setProjects(p);
        setTemplates(t);
        setNow(Date.now());
      })
      .catch((e) => {
        if (!live) return;
        setError(describeError(e).message);
        setProjects((cur) => cur ?? []);
      });
    return () => {
      live = false;
    };
  }, [tick]);

  const create = async (e: FormEvent) => {
    e.preventDefault();
    if (creating) return;
    setCreating(true);
    setCreateError(null);
    try {
      const p = await ideApi.create(name.trim() || "untitled", template);
      onOpen(p);
    } catch (err) {
      setCreateError(describeError(err).message);
      setCreating(false);
    }
  };

  const remove = async (id: string) => {
    setConfirmDelete(null);
    try {
      await ideApi.remove(id);
      setProjects((ps) => (ps ?? []).filter((p) => p.id !== id));
    } catch (err) {
      setError(describeError(err).message);
    }
  };

  const ids = templates.length ? templates.map((t) => t.id) : Object.keys(TEMPLATE_INFO);

  return (
    <div className="h-full overflow-y-auto">
      <div className="mx-auto grid max-w-[880px] gap-8 px-7 py-8 md:grid-cols-[1.15fr_1fr]">
        <section aria-labelledby="ide-new">
          <h1 id="ide-new" className="text-[28px] leading-tight font-semibold tracking-[-0.02em]">
            What should we build?
          </h1>
          <p className="mt-1.5 text-[13.5px] text-fg-2">Start a project in a private sandbox. The agent can write code, run it and preview it with you.</p>

          <form onSubmit={create} className="mt-6 space-y-4">
            <div>
              <label htmlFor="ide-name" className="mb-1.5 block px-1 text-[12px] font-semibold text-fg-2">
                Project name
              </label>
              <input
                id="ide-name"
                value={name}
                maxLength={80}
                onChange={(e) => setName(e.target.value)}
                placeholder="my-todo-app"
                className="control h-10 w-full rounded-[14px] px-3.5 text-[14px] outline-none focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--ring)]"
              />
            </div>

            <fieldset>
              <legend className="mb-1.5 px-1 text-[12px] font-semibold text-fg-2">Template</legend>
              <div className="grid grid-cols-2 gap-2" role="radiogroup">
                {ids.map((id) => {
                  const t = info(id);
                  const on = template === id;
                  return (
                    <button
                      type="button"
                      key={id}
                      role="radio"
                      aria-checked={on}
                      data-selected={on}
                      onClick={() => setTemplate(id)}
                      className={clsx("control flex items-start gap-2.5 rounded-[14px] p-2.5 text-left", on && "outline-2 outline-offset-0 outline-[var(--accent)]")}
                    >
                      <span className="mt-0.5">
                        <FileIcon path={t.sample} type="file" size={20} />
                      </span>
                      <span className="min-w-0">
                        <span className="block truncate text-[13px] font-semibold">{t.label}</span>
                        <span className="block text-[11.5px] leading-snug text-fg-2">{t.blurb}</span>
                      </span>
                    </button>
                  );
                })}
              </div>
            </fieldset>

            {createError && (
              <p role="alert" className="flex items-start gap-1.5 text-[13px] text-danger">
                <TriangleAlert size={14} className="mt-0.5 shrink-0" /> {createError}
              </p>
            )}

            <button type="submit" disabled={creating} className="btn-primary flex h-10 items-center gap-2 rounded-full px-5 text-[14px] font-semibold disabled:opacity-70">
              {creating ? <LoaderCircle size={16} className="animate-spin" /> : <Plus size={16} strokeWidth={2.25} />}
              Create project
            </button>
          </form>
        </section>

        <section aria-labelledby="ide-recent">
          <div className="flex items-center justify-between">
            <h2 id="ide-recent" className="text-[12px] font-semibold text-fg-2">
              Recent projects
            </h2>
            <button onClick={() => setTick((n) => n + 1)} aria-label="Refresh projects" className="grid size-7 place-items-center rounded-lg text-fg-2 hover:bg-[var(--glass-control)] hover:text-fg">
              <RefreshCw size={13} />
            </button>
          </div>

          {notice && (
            <p role="status" className="mt-2 rounded-[12px] bg-[var(--glass-control)] px-3 py-2 text-[12.5px] text-fg-2">
              {notice}
            </p>
          )}
          {error && (
            <p role="alert" className="mt-2 text-[13px] text-danger">
              {error}
            </p>
          )}

          <div className="mt-2 space-y-1.5">
            {projects === null && [0, 1, 2].map((i) => <div key={i} className="h-[58px] animate-pulse rounded-[14px] bg-[var(--glass-control)]" />)}
            {projects?.length === 0 && !error && (
              <div className="rounded-[14px] bg-[var(--glass-control)] px-4 py-6 text-center text-[13px] text-fg-2">
                <FolderOpen size={24} strokeWidth={1.4} className="mx-auto mb-2 text-fg-3" />
                No projects yet. Create your first one.
              </div>
            )}
            {projects?.map((p) => {
              const t = info(p.template);
              return (
                <div key={p.id} className="group control flex items-center gap-1 rounded-[14px] pr-1.5">
                  <button onClick={() => onOpen(p)} className="flex min-w-0 flex-1 items-center gap-3 rounded-[14px] p-2.5 text-left">
                    <FileIcon path={t.sample} type="file" size={22} />
                    <span className="min-w-0">
                      <span className="block truncate text-[13.5px] font-semibold">{p.name}</span>
                      <span className="block truncate text-[11.5px] text-fg-2">
                        {t.label}
                        {now > 0 && p.last_opened_at ? ` · ${ago(p.last_opened_at)}` : ""}
                      </span>
                    </span>
                  </button>
                  {confirmDelete === p.id ? (
                    <span className="flex items-center gap-1">
                      <button autoFocus onClick={() => void remove(p.id)} className="rounded-full bg-danger px-2.5 py-1 text-[11.5px] font-semibold text-white">
                        Delete
                      </button>
                      <button onClick={() => setConfirmDelete(null)} className="rounded-full px-2 py-1 text-[11.5px] text-fg-2 hover:text-fg">
                        Cancel
                      </button>
                    </span>
                  ) : (
                    <button
                      aria-label={`Delete ${p.name}`}
                      onClick={() => setConfirmDelete(p.id)}
                      className="grid size-8 place-items-center rounded-full text-fg-2 opacity-0 transition-opacity group-hover:opacity-100 hover:text-danger focus-visible:opacity-100"
                    >
                      <Trash2 size={14} />
                    </button>
                  )}
                </div>
              );
            })}
          </div>
        </section>
      </div>
    </div>
  );
}
