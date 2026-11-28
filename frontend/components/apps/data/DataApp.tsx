"use client";

import clsx from "clsx";
import { Check, ChevronUp, FileSpreadsheet, LoaderCircle, SquarePen, Table2, Upload, X } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState, type DragEvent } from "react";
import { Composer } from "@/components/chat/Composer";
import { Markdown } from "@/components/chat/Markdown";
import { useAgentSession } from "@/hooks/useAgentSession";
import { api } from "@/lib/api";
import { APPS } from "@/lib/apps";
import { DataArt } from "../shared/art";
import { assetSrc, cellsOf, picturesOf, textOf, toolsOf, type Cell } from "../shared/derive";
import { Lightbox } from "../shared/Lightbox";
import { AliveDot, Chip, ToolButton, Workspace, WindowToolbar } from "../shared/ws";

interface Asset {
  id: string;
  filename: string;
  content_type: string;
  kind: "video" | "audio" | "image" | "file";
  size: number;
  url: string;
}

const isDataset = (a: Asset) => a.kind === "file" && !/^image\//.test(a.content_type);
const sizeOf = (n: number) => (n < 1024 ? `${n} B` : n < 1048576 ? `${(n / 1024).toFixed(1)} KB` : `${(n / 1048576).toFixed(1)} MB`);

function DatasetRail({
  assets,
  selected,
  onSelect,
  onUpload,
  uploading,
  error,
}: {
  assets: Asset[] | null;
  selected: string | null;
  onSelect: (id: string | null) => void;
  onUpload: (f: FileList | File[]) => void;
  uploading: number;
  error: string | null;
}) {
  const input = useRef<HTMLInputElement>(null);
  const [over, setOver] = useState(false);
  const drop = (e: DragEvent) => {
    e.preventDefault();
    setOver(false);
    onUpload(e.dataTransfer.files);
  };
  return (
    <aside aria-label="Datasets" className="ds-rail flex min-h-0 flex-col gap-3 p-3">
      <div
        role="button"
        tabIndex={0}
        aria-label="Add a dataset: drop a file or press Enter to choose"
        onClick={() => input.current?.click()}
        onKeyDown={(e) => (e.key === "Enter" || e.key === " ") && input.current?.click()}
        onDragOver={(e) => {
          e.preventDefault();
          setOver(true);
        }}
        onDragLeave={() => setOver(false)}
        onDrop={drop}
        className={clsx("ds-drop flex flex-col items-center justify-center gap-1 rounded-[14px] px-3 py-5 text-center", over && "is-over")}
      >
        {uploading > 0 ? <LoaderCircle size={20} className="animate-spin text-[var(--accent-text)]" /> : <Upload size={20} strokeWidth={1.6} />}
        <span className="text-[13px] font-medium">{uploading > 0 ? `Uploading ${uploading}…` : "Drop a dataset"}</span>
        <span className="text-[11.5px] text-fg-2">CSV, JSON, TSV or text</span>
        <input ref={input} type="file" multiple hidden onChange={(e) => e.target.files && onUpload(e.target.files)} />
      </div>
      {error && (
        <p role="alert" className="text-[12px] text-danger">
          {error}
        </p>
      )}
      <div className="ds-list min-h-0 flex-1 overflow-y-auto">
        <div className="mb-1 px-1 text-[12px] font-semibold text-fg-2">Datasets</div>
        {assets === null ? (
          <div className="space-y-1.5" aria-hidden>
            {[0, 1, 2].map((i) => (
              <div key={i} className="h-10 animate-pulse rounded-[10px] bg-[var(--glass-control)]" />
            ))}
          </div>
        ) : assets.length === 0 ? (
          <p className="px-1 text-[12.5px] leading-snug text-fg-3">No datasets yet. The agent can also generate sample data.</p>
        ) : (
          <ul className="space-y-0.5">
            {assets.map((a) => {
              const on = a.id === selected;
              return (
                <li key={a.id}>
                  <button
                    onClick={() => onSelect(on ? null : a.id)}
                    aria-pressed={on}
                    title={on ? "Stop using this dataset" : "Use this dataset in the next question"}
                    className={clsx("ds-file flex w-full items-center gap-2 rounded-[10px] px-2 py-1.5 text-left", on && "is-on")}
                  >
                    <FileSpreadsheet size={16} strokeWidth={1.6} className="shrink-0 text-fg-2" />
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-[12.5px] font-medium">{a.filename}</span>
                      <span className="tnum block text-[11px] text-fg-2">{sizeOf(a.size)}</span>
                    </span>
                    {on && <Check size={14} className="shrink-0 text-[var(--accent-text)]" />}
                  </button>
                </li>
              );
            })}
          </ul>
        )}
      </div>
    </aside>
  );
}

function CellView({ c, n }: { c: Cell; n: number }) {
  const out = [c.stdout, ...c.results].filter(Boolean).join("\n");
  return (
    <li className="ds-cell py-2.5">
      <div className="flex items-center gap-2 text-[11.5px] text-fg-2">
        <span className="tnum">[{n}]</span>
        <span>{c.kind === "load" ? "Load dataset" : "Python"}</span>
        {c.status === "running" && (
          <span className="flex items-center gap-1 text-[var(--accent-text)]">
            <LoaderCircle size={12} className="animate-spin" /> running
          </span>
        )}
        {c.status === "done" && !c.error && <Check size={12} className="text-ok" />}
        {(c.status === "error" || c.error) && <span className="text-danger">failed</span>}
      </div>
      <pre className="mt-1 max-h-48 overflow-auto rounded-[10px] bg-[var(--glass-control)] px-3 py-2 font-mono text-[12px] leading-relaxed whitespace-pre-wrap">{c.code}</pre>
      {out && <pre className="mt-1 max-h-40 overflow-auto px-3 py-1 font-mono text-[11.5px] leading-relaxed whitespace-pre-wrap text-fg-2">{out.slice(0, 4000)}</pre>}
      {(c.error || c.stderr) && <pre className="mt-1 max-h-32 overflow-auto px-3 py-1 font-mono text-[11.5px] leading-relaxed whitespace-pre-wrap text-danger">{(c.error || c.stderr).slice(0, 2000)}</pre>}
    </li>
  );
}

export default function DataApp() {
  const s = useAgentSession("data");
  const busy = s.status === "connecting" || s.status === "streaming";
  const [assets, setAssets] = useState<Asset[] | null>(null);
  const [selected, setSelected] = useState<string | null>(null);
  const [uploading, setUploading] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [notebook, setNotebook] = useState(false);
  const [plate, setPlate] = useState<number | null>(null);
  const [view, setView] = useState(0);
  const [drag, setDrag] = useState(false);

  const load = useCallback(async () => {
    try {
      const all = await api.get<Asset[]>("/api/assets");
      setAssets(all.filter(isDataset));
    } catch (e) {
      setAssets([]);
      setError(e instanceof Error ? e.message : "Could not load datasets");
    }
  }, []);
  useEffect(() => {
    const raf = requestAnimationFrame(() => void load());
    return () => cancelAnimationFrame(raf);
  }, [load]);

  const upload = async (files: FileList | File[]) => {
    const list = Array.from(files);
    if (!list.length) return;
    setError(null);
    setUploading((n) => n + list.length);
    let last: string | null = null;
    for (const f of list) {
      try {
        const form = new FormData();
        form.append("file", f);
        const made = await api.post<{ id?: string }>("/api/assets", form);
        if (made?.id) last = made.id;
      } catch (e) {
        setError(`${f.name}: ${e instanceof Error ? e.message : "upload failed"}`);
      } finally {
        setUploading((n) => n - 1);
      }
    }
    await load();
    if (last) setSelected(last);
  };

  const pictures = useMemo(() => picturesOf(s.messages), [s.messages]);
  const charts = useMemo(() => pictures.filter((p) => p.kind === "chart" || p.kind === "image"), [pictures]);
  const tools = useMemo(() => toolsOf(s.messages), [s.messages]);
  const cells = useMemo(() => cellsOf(tools), [tools]);
  const lastAssistant = [...s.messages].reverse().find((m) => m.role === "assistant");
  const findings = lastAssistant ? textOf(lastAssistant).trim() : "";
  const lastQuestion = [...s.messages].reverse().find((m) => m.role === "user");
  const dataset = assets?.find((a) => a.id === selected) ?? null;
  const running = cells.some((c) => c.status === "running");
  const shown = Math.min(view, Math.max(charts.length - 1, 0));
  const active = charts[shown];

  // New charts take the stage.
  const seen = useRef(0);
  useEffect(() => {
    if (charts.length > seen.current) {
      seen.current = charts.length;
      const raf = requestAnimationFrame(() => setView(charts.length - 1));
      return () => cancelAnimationFrame(raf);
    }
  }, [charts.length]);

  const send = (t: string) => s.send(dataset ? `[Dataset: ${dataset.filename}, asset_id ${dataset.id}] ${t}` : t);
  const empty = s.messages.length === 0;
  const app = APPS.data;

  return (
    <Workspace appId="data" className="ws-data">
      <WindowToolbar appId="data">
        <span className="pointer-events-none flex min-w-0 flex-1 items-center gap-2">
          <Table2 size={14} className="shrink-0 text-fg-2" />
          <span className="truncate text-[13px] font-semibold">{dataset ? dataset.filename : "Data"}</span>
          {!dataset && <span className="hidden text-[12px] text-fg-3 @min-[560px]:inline">no dataset selected</span>}
          {busy && <AliveDot on label={s.activity} />}
        </span>
        <ToolButton label={notebook ? "Hide notebook" : "Show notebook"} pressed={notebook} onClick={() => setNotebook((n) => !n)}>
          <span className="font-mono text-[11px]">{"</>"}</span>
          <span className="hidden @min-[620px]:inline">Notebook</span>
          <span className="tnum text-fg-2">{cells.length}</span>
        </ToolButton>
        {!empty && (
          <ToolButton label="New analysis" onClick={s.reset}>
            <SquarePen size={13} />
          </ToolButton>
        )}
      </WindowToolbar>

      <div
        className="ds-grid h-full min-h-0"
        onDragOver={(e) => {
          if (e.dataTransfer.types.includes("Files")) {
            e.preventDefault();
            setDrag(true);
          }
        }}
        onDragLeave={(e) => e.currentTarget === e.target && setDrag(false)}
        onDrop={(e) => {
          e.preventDefault();
          setDrag(false);
          void upload(e.dataTransfer.files);
        }}
      >
        <DatasetRail assets={assets} selected={selected} onSelect={setSelected} onUpload={upload} uploading={uploading} error={error} />

        <div className="ds-main flex min-h-0 min-w-0 flex-col">
          <div className="ds-canvas min-h-0 flex-1 overflow-y-auto">
            {empty && s.ready ? (
              <div className="mx-auto flex h-full max-w-[520px] flex-col items-center justify-center px-6 text-center">
                <DataArt />
                <h2 className="mt-4 text-[26px] leading-tight font-semibold tracking-[-0.02em]">{app.emptyTitle}</h2>
                <p className="mt-2 text-[14px] leading-relaxed text-fg-2">
                  Pick or drop a dataset, then ask in plain language. Charts land here; the Python behind them stays in the notebook.
                </p>
                <div className="mt-5 flex flex-wrap justify-center gap-2">
                  {app.suggestions.map((t) => (
                    <button key={t} onClick={() => send(t)} className="control rounded-full px-3 py-1.5 text-[12.5px]">
                      {t}
                    </button>
                  ))}
                </div>
              </div>
            ) : (
              <div className="mx-auto max-w-[860px] px-5 pt-4 pb-4">
                {lastQuestion && <p className="mb-3 text-[13px] text-fg-2">{textOf(lastQuestion).replace(/^\[Dataset:[^\]]*\]\s*/, "")}</p>}
                {active ? (
                  <figure className="ds-plate">
                    <button onClick={() => setPlate(shown)} aria-label="Expand chart" className="block w-full">
                      {/* eslint-disable-next-line @next/next/no-img-element */}
                      <img src={assetSrc(active.url)} alt={active.kind === "chart" ? "Chart" : "Image"} className="mx-auto max-h-[380px] w-auto max-w-full object-contain" />
                    </button>
                    {charts.length > 1 && (
                      <div className="mt-2 flex gap-1.5 overflow-x-auto pb-1" role="tablist" aria-label="Charts">
                        {charts.map((c, i) => (
                          <button key={c.url} role="tab" aria-selected={i === shown} onClick={() => setView(i)} className={clsx("ds-thumb shrink-0 rounded-lg", i === shown && "is-on")}>
                            {/* eslint-disable-next-line @next/next/no-img-element */}
                            <img src={assetSrc(c.url)} alt={`Chart ${i + 1}`} className="h-12 w-16 rounded-lg object-cover" />
                          </button>
                        ))}
                      </div>
                    )}
                  </figure>
                ) : (
                  busy && (
                    <div className="ds-plate grid h-[200px] place-items-center text-[13px] text-fg-2" role="status">
                      <span className="flex items-center gap-2">
                        <LoaderCircle size={15} className="animate-spin text-[var(--accent-text)]" /> {running ? "Running Python" : s.activity || "Working"}
                      </span>
                    </div>
                  )
                )}
                {findings && (
                  <div className="mt-5">
                    <div className="mb-1 text-[12px] font-semibold text-fg-2">Findings</div>
                    <Markdown>{findings}</Markdown>
                  </div>
                )}
                {s.status === "error" && (
                  <p role="alert" className="mt-4 text-[13px] text-danger">
                    {s.error} <button onClick={s.retry} className="underline">Retry</button>
                  </p>
                )}
              </div>
            )}
          </div>

          {notebook && (
            <section aria-label="Notebook" className="ds-notebook flex max-h-[44%] min-h-[120px] shrink-0 flex-col">
              <header className="flex shrink-0 items-center gap-2 px-4 py-2 text-[12px] font-semibold text-fg-2">
                <span className="font-mono text-[11px]">{"</>"}</span> Notebook
                <Chip>{cells.length} {cells.length === 1 ? "cell" : "cells"}</Chip>
                <span className="flex-1" />
                <button onClick={() => setNotebook(false)} aria-label="Collapse notebook" className="grid size-6 place-items-center rounded-full hover:bg-[var(--glass-control)]">
                  <ChevronUp size={14} />
                </button>
              </header>
              <ol className="min-h-0 flex-1 overflow-y-auto px-4 pb-3">
                {cells.length === 0 ? (
                  <li className="py-2 text-[12.5px] text-fg-3">Python the agent runs will appear here, cell by cell.</li>
                ) : (
                  cells.map((c, i) => <CellView key={c.id} c={c} n={i + 1} />)
                )}
              </ol>
            </section>
          )}

          <div className="ds-prompt shrink-0 px-3 pt-2 pb-3">
            <Composer
              variant="bar"
              busy={busy}
              onStop={s.stop}
              onSubmit={send}
              label="Ask about your data"
              placeholder={dataset ? `Ask about ${dataset.filename}` : app.placeholder}
              leading={
                dataset ? (
                  <button type="button" onClick={() => setSelected(null)} aria-label={`Remove ${dataset.filename} from the question`} className="ws-chip mb-0.5 flex h-7 max-w-[160px] shrink-0 items-center gap-1 rounded-full px-2.5 text-[12px] font-medium">
                    <span className="truncate">{dataset.filename}</span>
                    <X size={11} className="shrink-0" />
                  </button>
                ) : undefined
              }
            />
          </div>
        </div>
      </div>

      {drag && (
        <div className="ds-dropveil pointer-events-none absolute inset-2 z-30 grid place-items-center rounded-[16px] text-[15px] font-semibold">
          Drop to add a dataset
        </div>
      )}
      {plate !== null && charts.length > 0 && (
        <Lightbox
          items={charts.map((c, i) => ({ url: c.url, caption: c.kind === "chart" ? `Chart ${i + 1}` : c.prompt }))}
          index={plate}
          onIndex={setPlate}
          onClose={() => setPlate(null)}
          name="lumia-chart"
        />
      )}
    </Workspace>
  );
}
