"use client";

import clsx from "clsx";
import { Film, ImageIcon, LoaderCircle, Music, Plus, Trash2, Upload } from "lucide-react";
import { useRef, useState } from "react";
import { formatBytes } from "@/lib/video/helpers";
import type { MediaAsset } from "@/lib/video/types";
import { addAssetAt, type AssetsApi } from "./media";
import { ASSET_DRAG_TYPE } from "./Timeline";
import { usePlayhead } from "./usePlayhead";

type Filter = "all" | "video" | "audio" | "image";
const FILTERS: { id: Filter; label: string }[] = [
  { id: "all", label: "All" },
  { id: "video", label: "Video" },
  { id: "audio", label: "Audio" },
  { id: "image", label: "Images" },
];

function Thumb({ asset }: { asset: MediaAsset }) {
  if (asset.kind === "image") {
    // eslint-disable-next-line @next/next/no-img-element
    return <img src={asset.url} alt="" className="size-full object-cover" draggable={false} />;
  }
  if (asset.kind === "video") {
    return <video src={`${asset.url}#t=0.1`} preload="metadata" muted playsInline className="size-full object-cover" />;
  }
  return (
    <span className="grid size-full place-items-center text-fg-2">
      {asset.kind === "audio" ? <Music size={18} /> : <Film size={18} />}
    </span>
  );
}

export default function MediaLibrary({ lib }: { lib: AssetsApi }) {
  const { assets, loading, error, upload, remove, refresh } = lib;
  const [filter, setFilter] = useState<Filter>("all");
  const [busy, setBusy] = useState(0);
  const [uploadError, setUploadError] = useState<string | null>(null);
  const [armed, setArmed] = useState<string | null>(null); // delete needs a second press
  const input = useRef<HTMLInputElement>(null);

  const shown = assets.filter((a) => a.kind !== "file" && (filter === "all" || a.kind === filter));

  const onFiles = async (files: FileList | null) => {
    if (!files?.length) return;
    setUploadError(null);
    for (const f of Array.from(files)) {
      setBusy((n) => n + 1);
      try {
        await upload(f);
      } catch (e) {
        setUploadError(e instanceof Error ? e.message : "Upload failed");
      } finally {
        setBusy((n) => n - 1);
      }
    }
  };

  return (
    <div
      className="flex h-full min-h-0 flex-col"
      onDragOver={(e) => {
        if (e.dataTransfer.types.includes("Files")) e.preventDefault();
      }}
      onDrop={(e) => {
        if (e.dataTransfer.files.length) {
          e.preventDefault();
          void onFiles(e.dataTransfer.files);
        }
      }}
    >
      <div className="flex flex-wrap items-center gap-2 p-3 pb-2">
        <div role="tablist" aria-label="Media type" className="flex flex-wrap gap-1">
          {FILTERS.map((f) => (
            <button
              key={f.id}
              role="tab"
              aria-selected={filter === f.id}
              data-selected={filter === f.id}
              onClick={() => setFilter(f.id)}
              className="control rounded-full px-2.5 py-1 text-[12px] font-medium"
            >
              {f.label}
            </button>
          ))}
        </div>
        <button onClick={() => input.current?.click()} className="btn-primary ml-auto flex h-7 shrink-0 items-center gap-1.5 rounded-full px-3 text-[12px] font-semibold">
          {busy ? <LoaderCircle size={13} className="animate-spin" /> : <Upload size={13} />} Upload
        </button>
        <input ref={input} type="file" multiple accept="video/*,audio/*,image/*" hidden onChange={(e) => { void onFiles(e.target.files); e.target.value = ""; }} />
      </div>

      {(uploadError || error) && (
        <p role="alert" className="mx-3 mb-2 flex items-center justify-between gap-2 rounded-[10px] bg-[var(--glass-control)] px-2.5 py-1.5 text-[12px] text-danger">
          {uploadError ?? error}
          {error && <button onClick={() => void refresh()} className="underline">Retry</button>}
        </p>
      )}

      <div className="min-h-0 flex-1 overflow-y-auto px-3 pb-3">
        {loading ? (
          <div className="space-y-2" aria-busy>
            {[0, 1, 2].map((i) => <div key={i} className="h-14 animate-pulse rounded-[12px] bg-[var(--glass-control)]" />)}
          </div>
        ) : shown.length === 0 ? (
          <div className="grid h-full place-items-center px-4 text-center">
            <div>
              <ImageIcon size={22} className="mx-auto text-fg-3" />
              <p className="mt-2 text-[13px] font-medium">{assets.length ? "Nothing in this filter" : "No media yet"}</p>
              <p className="mt-1 text-[12px] text-fg-2">Upload video, audio or images, or drop files here.</p>
            </div>
          </div>
        ) : (
          <ul className="space-y-1.5">
            {shown.map((a) => (
              <li
                key={a.id}
                draggable
                onDragStart={(e) => {
                  e.dataTransfer.setData(ASSET_DRAG_TYPE, JSON.stringify(a));
                  e.dataTransfer.effectAllowed = "copy";
                }}
                className="group flex items-center gap-2.5 rounded-[12px] p-1.5 hover:bg-[var(--glass-control)]"
              >
                <span className="relative size-12 shrink-0 overflow-hidden rounded-[8px] bg-[var(--glass-control)]">
                  <Thumb asset={a} />
                </span>
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-[12.5px] font-medium">{a.filename}</span>
                  <span className="block text-[11.5px] text-fg-2">
                    {a.kind} · {formatBytes(a.size)}
                  </span>
                </span>
                <button
                  onClick={() => void addAssetAt(a, usePlayhead.getState().frame)}
                  aria-label={`Add ${a.filename} at playhead`}
                  title="Add at playhead"
                  className="control grid size-7 place-items-center rounded-full"
                >
                  <Plus size={14} />
                </button>
                <button
                  onClick={() => {
                    if (armed === a.id) {
                      setArmed(null);
                      void remove(a.id);
                    } else setArmed(a.id);
                  }}
                  onBlur={() => setArmed(null)}
                  aria-label={armed === a.id ? `Confirm delete ${a.filename}` : `Delete ${a.filename}`}
                  className={clsx("grid size-7 place-items-center rounded-full", armed === a.id ? "bg-[var(--danger)] text-white" : "control opacity-0 group-hover:opacity-100 focus-visible:opacity-100")}
                >
                  <Trash2 size={13} />
                </button>
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}
