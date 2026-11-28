"use client";

import { ChevronLeft, ChevronRight, Download, X } from "lucide-react";
import { useCallback, useEffect, useRef } from "react";
import { assetSrc } from "./derive";

export interface LightboxItem {
  url: string;
  caption?: string;
}

/** Download an authorized asset (cookie auth makes the plain `download` attribute unreliable across origins). */
export async function downloadAsset(url: string, name: string) {
  try {
    const res = await fetch(assetSrc(url), { credentials: "include" });
    const blob = await res.blob();
    const href = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = href;
    a.download = name;
    a.click();
    setTimeout(() => URL.revokeObjectURL(href), 4000);
  } catch {
    window.open(assetSrc(url), "_blank", "noopener");
  }
}

/** Full-workspace viewer. Absolute (not fixed): windows are transformed, so fixed would be trapped anyway. */
export function Lightbox({
  items,
  index,
  onIndex,
  onClose,
  name = "lumia-image",
}: {
  items: LightboxItem[];
  index: number;
  onIndex: (i: number) => void;
  onClose: () => void;
  name?: string;
}) {
  const root = useRef<HTMLDivElement>(null);
  const item = items[index];
  const step = useCallback((d: number) => onIndex((index + d + items.length) % items.length), [index, items.length, onIndex]);

  useEffect(() => {
    root.current?.focus();
  }, []);

  if (!item) return null;
  return (
    <div
      ref={root}
      tabIndex={-1}
      role="dialog"
      aria-modal="true"
      aria-label="Image viewer"
      onKeyDown={(e) => {
        if (e.key === "Escape") onClose();
        else if (e.key === "ArrowRight") step(1);
        else if (e.key === "ArrowLeft") step(-1);
        e.stopPropagation();
      }}
      onClick={onClose}
      className="ws-lightbox absolute inset-0 z-40 flex flex-col outline-none"
    >
      <div className="flex shrink-0 items-center gap-2 px-4 pt-3 pb-2" onClick={(e) => e.stopPropagation()}>
        <span className="tnum text-[12.5px] text-[var(--lb-fg-2)]">
          {index + 1} / {items.length}
        </span>
        <span className="flex-1" />
        <button
          onClick={() => void downloadAsset(item.url, `${name}-${index + 1}.png`)}
          className="ws-lb-btn flex h-8 items-center gap-1.5 rounded-full px-3 text-[12.5px] font-medium"
        >
          <Download size={14} /> Download
        </button>
        <button onClick={onClose} aria-label="Close viewer" className="ws-lb-btn grid size-8 place-items-center rounded-full">
          <X size={15} />
        </button>
      </div>
      <div className="relative flex min-h-0 flex-1 items-center justify-center px-14 pb-3">
        {items.length > 1 && (
          <button
            onClick={(e) => {
              e.stopPropagation();
              step(-1);
            }}
            aria-label="Previous image"
            className="ws-lb-btn absolute left-3 grid size-9 place-items-center rounded-full"
          >
            <ChevronLeft size={18} />
          </button>
        )}
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img
          key={item.url}
          src={assetSrc(item.url)}
          alt={item.caption || "Generated image"}
          onClick={(e) => e.stopPropagation()}
          className="ws-lb-img max-h-full max-w-full rounded-[14px] object-contain"
        />
        {items.length > 1 && (
          <button
            onClick={(e) => {
              e.stopPropagation();
              step(1);
            }}
            aria-label="Next image"
            className="ws-lb-btn absolute right-3 grid size-9 place-items-center rounded-full"
          >
            <ChevronRight size={18} />
          </button>
        )}
      </div>
      {item.caption && (
        <p onClick={(e) => e.stopPropagation()} className="mx-auto mb-4 line-clamp-2 max-w-[640px] shrink-0 px-6 text-center text-[13px] leading-snug text-[var(--lb-fg)]">
          {item.caption}
        </p>
      )}
    </div>
  );
}
