"use client";

import clsx from "clsx";
import { Check, Copy, ExternalLink, File, Folder, FileText, Film, ImageIcon, LoaderCircle, Music, Sparkles, Trash2, Upload, X } from "lucide-react";
import { useCallback, useEffect, useRef, useState, type DragEvent } from "react";
import { sendAgentMessage } from "@/hooks/useAgentSession";
import { api } from "@/lib/api";
import { ToolButton, WindowToolbar } from "../shared/ws";
import { EmptyState, ErrorRow, formatDate, formatSize, Skeleton, WithAgent } from "./shared";

interface Asset {
  id: string;
  filename: string;
  content_type: string;
  kind: "video" | "audio" | "image" | "file";
  size: number;
  url: string;
  created_at: number;
}

const KIND_ICON = { image: ImageIcon, video: Film, audio: Music, file: FileText } as const;
const isText = (a: Asset) => a.content_type.startsWith("text/") || /json|xml|javascript|csv/.test(a.content_type);

function Thumb({ asset, large }: { asset: Asset; large?: boolean }) {
  const Icon = KIND_ICON[asset.kind] ?? File;
  if (asset.kind === "image") {
    // eslint-disable-next-line @next/next/no-img-element
    return <img src={asset.url} alt={asset.filename} loading="lazy" className={clsx("w-full rounded-[10px] object-cover", large ? "max-h-full object-contain" : "h-full")} />;
  }
  return (
    <div className="grid h-full w-full place-items-center rounded-[10px] bg-[var(--glass-control)] text-fg-2">
      <Icon size={large ? 36 : 24} strokeWidth={1.5} />
    </div>
  );
}

function TextPreview({ asset }: { asset: Asset }) {
  const [text, setText] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let live = true;
    fetch(asset.url)
      .then((r) => (r.ok ? r.text() : Promise.reject(new Error("failed"))))
      .then((t) => live && setText(t.slice(0, 20000)))
      .catch(() => live && setFailed(true));
    return () => {
      live = false;
    };
  }, [asset.url]);
  if (failed) return <p className="text-[13px] text-fg-2">Could not load a preview.</p>;
  if (text === null) return <Skeleton className="h-24 w-full" />;
  return <pre className="h-full overflow-auto font-mono text-[12px] leading-relaxed whitespace-pre-wrap">{text}</pre>;
}

export default function FilesApp() {
  const [assets, setAssets] = useState<Asset[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [uploadError, setUploadError] = useState<string | null>(null);
  const [uploading, setUploading] = useState(0);
  const [dragging, setDragging] = useState(false);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [confirm, setConfirm] = useState(false);
  const input = useRef<HTMLInputElement>(null);

  const load = useCallback(async () => {
    try {
      setAssets(await api.get<Asset[]>("/api/assets"));
      setError(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not load files");
    }
  }, []);

  useEffect(() => {
    let live = true;
    api
      .get<Asset[]>("/api/assets")
      .then((l) => live && setAssets(l))
      .catch((e: unknown) => live && setError(e instanceof Error ? e.message : "Could not load files"));
    return () => {
      live = false;
    };
  }, []);

  const upload = async (files: FileList | File[]) => {
    const list = Array.from(files);
    if (!list.length) return;
    setUploadError(null);
    setUploading((n) => n + list.length);
    for (const f of list) {
      try {
        const form = new FormData();
        form.append("file", f);
        await api.post("/api/assets", form);
      } catch (e) {
        setUploadError(`${f.name}: ${e instanceof Error ? e.message : "upload failed"}`);
      } finally {
        setUploading((n) => n - 1);
      }
    }
    await load();
  };

  const onDrop = (e: DragEvent) => {
    e.preventDefault();
    setDragging(false);
    void upload(e.dataTransfer.files);
  };

  const selected = assets?.find((a) => a.id === selectedId) ?? null;

  const remove = async (a: Asset) => {
    try {
      await api.del(`/api/assets/${a.id}`);
      setSelectedId(null);
      setConfirm(false);
      await load();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not delete the file");
    }
  };

  return (
    <WithAgent appId="files">
      <div
        className="relative flex h-full min-h-0 flex-col pr-12"
        onDragOver={(e) => {
          e.preventDefault();
          setDragging(true);
        }}
        onDragLeave={(e) => e.currentTarget === e.target && setDragging(false)}
        onDrop={onDrop}
      >
        <WindowToolbar appId="files">
          <span className="pointer-events-none flex min-w-0 flex-1 items-center gap-2">
            <Folder size={14} className="shrink-0 text-fg-2" />
            <span className="truncate text-[13px] font-semibold">Files</span>
            <span className="tnum text-[12px] text-fg-2">{assets ? `${assets.length} items` : ""}</span>
          </span>
          {uploading > 0 && (
            <span role="status" className="flex items-center gap-1.5 text-[12px] text-fg-2">
              <LoaderCircle size={13} className="animate-spin text-[var(--accent-text)]" /> Uploading {uploading}…
            </span>
          )}
          <ToolButton label="Upload files" primary onClick={() => input.current?.click()}>
            <Upload size={13} /> Upload
          </ToolButton>
        </WindowToolbar>
        <input ref={input} type="file" multiple hidden onChange={(e) => e.target.files && void upload(e.target.files)} />

        {uploadError && (
          <div role="alert" className="mx-4 mb-2 flex items-center justify-between rounded-[12px] bg-[var(--glass-control)] px-3 py-2 text-[12.5px] text-danger">
            {uploadError}
            <button aria-label="Dismiss" onClick={() => setUploadError(null)}>
              <X size={13} />
            </button>
          </div>
        )}
        {error && <ErrorRow message={error} onRetry={() => void load()} />}

        <div className="min-h-0 flex-1 overflow-y-auto px-4 pt-1 pb-3">
          {assets === null && !error ? (
            <div className="grid grid-cols-[repeat(auto-fill,minmax(120px,1fr))] gap-3">
              {[0, 1, 2, 3, 4, 5].map((i) => (
                <Skeleton key={i} className="h-[132px]" />
              ))}
            </div>
          ) : assets && assets.length === 0 ? (
            <EmptyState
              icon={<Upload size={20} />}
              title="Drop files here"
              body="Upload documents, images or data. Then ask the agent to read, summarize or answer questions about them."
              action={
                <button onClick={() => input.current?.click()} className="btn-primary h-9 rounded-full px-5 text-[13px] font-semibold">
                  Choose files
                </button>
              }
            />
          ) : (
            <ul className="grid grid-cols-[repeat(auto-fill,minmax(120px,1fr))] gap-3">
              {assets?.map((a) => (
                <li key={a.id}>
                  <button
                    onClick={() => {
                      setSelectedId(a.id);
                      setConfirm(false);
                    }}
                    aria-pressed={a.id === selectedId}
                    data-selected={a.id === selectedId}
                    className={clsx("control block w-full rounded-[14px] p-2 text-left", a.id === selectedId && "outline-2 outline-[var(--ring)]")}
                  >
                    <span className="block h-[84px] overflow-hidden rounded-[10px]">
                      <Thumb asset={a} />
                    </span>
                    <span className="mt-1.5 block truncate text-[12.5px] font-medium">{a.filename}</span>
                    <span className="tnum block text-[11.5px] text-fg-2">{formatSize(a.size)}</span>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>

        {selected && (
          <section aria-label="Preview" className="flex h-[230px] shrink-0 gap-3 border-t border-[var(--edge)] p-3">
            <div className="min-w-0 flex-1 overflow-hidden rounded-[12px] bg-[var(--glass-control)] p-2">
              {selected.kind === "image" ? (
                <Thumb asset={selected} large />
              ) : isText(selected) ? (
                <TextPreview asset={selected} />
              ) : selected.kind === "video" ? (
                <video src={selected.url} controls className="h-full w-full rounded-[8px]" />
              ) : selected.kind === "audio" ? (
                <div className="grid h-full place-items-center">
                  <audio src={selected.url} controls />
                </div>
              ) : (
                <Thumb asset={selected} large />
              )}
            </div>
            <div className="flex w-[190px] shrink-0 flex-col gap-1.5 text-[12.5px]">
              <div className="truncate text-[13px] font-semibold">{selected.filename}</div>
              <div className="text-fg-2">
                {formatSize(selected.size)} · {formatDate(selected.created_at)}
              </div>
              <div className="truncate font-mono text-[11px] text-fg-2" title={selected.id}>
                {selected.id}
              </div>
              <div className="mt-auto flex flex-wrap gap-1.5">
                <button
                  onClick={() => {
                    void navigator.clipboard?.writeText(selected.id);
                    setCopied(true);
                    setTimeout(() => setCopied(false), 1400);
                  }}
                  className="control flex items-center gap-1 rounded-full px-2.5 py-1 font-medium"
                >
                  {copied ? <Check size={12} /> : <Copy size={12} />} {copied ? "Copied" : "Copy ID"}
                </button>
                <a href={selected.url} target="_blank" rel="noreferrer noopener" className="control flex items-center gap-1 rounded-full px-2.5 py-1 font-medium">
                  <ExternalLink size={12} /> Open
                </a>
                <button
                  onClick={() => sendAgentMessage("files", `Tell me about the file "${selected.filename}" (asset id: ${selected.id}). Read it and give me a short summary.`)}
                  className="control flex items-center gap-1 rounded-full px-2.5 py-1 font-medium"
                >
                  <Sparkles size={12} /> Ask about this file
                </button>
                {confirm ? (
                  <button onClick={() => void remove(selected)} className="control rounded-full px-2.5 py-1 font-medium text-danger">
                    Confirm delete
                  </button>
                ) : (
                  <button onClick={() => setConfirm(true)} aria-label="Delete file" className="control grid size-7 place-items-center rounded-full">
                    <Trash2 size={12} />
                  </button>
                )}
              </div>
            </div>
          </section>
        )}

        {dragging && (
          <div aria-hidden className="pointer-events-none absolute inset-2 z-20 grid place-items-center rounded-[16px] bg-[var(--glass-pop)] text-[14px] font-semibold shadow-[inset_0_0_0_2px_var(--accent)]">
            Drop to upload
          </div>
        )}
      </div>
    </WithAgent>
  );
}
