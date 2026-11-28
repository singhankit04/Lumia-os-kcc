"use client";

import { CircleAlert, Download, Expand, Images, LoaderCircle, Sparkles, SquarePen } from "lucide-react";
import { useMemo, useState } from "react";
import { Composer } from "@/components/chat/Composer";
import { useAgentSession } from "@/hooks/useAgentSession";
import { APPS } from "@/lib/apps";
import { DesignerArt } from "../shared/art";
import { assetSrc, parseJSON, textOf, toolsOf } from "../shared/derive";
import { downloadAsset, Lightbox } from "../shared/Lightbox";
import { AliveDot, ToolButton, Workspace, WindowToolbar } from "../shared/ws";
import type { UIMessage } from "@/lib/types";

type Tile = { kind: "img"; url: string } | { kind: "pending" } | { kind: "error"; message: string };
interface Batch {
  id: string;
  prompt: string;
  tiles: Tile[];
}

const STYLES = ["Photoreal", "Illustration", "3D render", "Line art", "Minimal"];
const COUNTS = [1, 2, 4];

/** Each assistant turn that generates images is one batch: the variations of one brief. */
function batchesOf(messages: UIMessage[]): Batch[] {
  const out: Batch[] = [];
  for (const m of messages) {
    if (m.role !== "assistant") continue;
    const tiles: Tile[] = [];
    let prompt = "";
    const urls = new Set<string>();
    for (const t of toolsOf([m])) {
      if (t.name !== "generate_image") continue;
      const args = (t.args && typeof t.args === "object" ? t.args : {}) as { prompt?: string };
      if (!prompt && args.prompt) prompt = args.prompt;
      const res = (parseJSON(t.result) ?? {}) as { url?: string; error?: string };
      if (t.status === "running") tiles.push({ kind: "pending" });
      else if (res.url) {
        urls.add(res.url);
        tiles.push({ kind: "img", url: res.url });
      } else tiles.push({ kind: "error", message: res.error || "Could not generate this image." });
    }
    for (const p of m.parts) if (p.type === "image" && p.kind === "image" && !urls.has(p.url)) tiles.push({ kind: "img", url: p.url });
    if (tiles.length) out.push({ id: m.id, prompt, tiles });
  }
  return out;
}

export default function DesignerApp() {
  const s = useAgentSession("designer");
  const busy = s.status === "connecting" || s.status === "streaming";
  const [draft, setDraft] = useState("");
  const [count, setCount] = useState(1);
  const [style, setStyle] = useState<string | null>(null);
  const [open, setOpen] = useState<number | null>(null);
  const app = APPS.designer;

  const batches = useMemo(() => batchesOf(s.messages).reverse(), [s.messages]);
  const flat = useMemo(() => {
    const items: Array<{ url: string; caption: string }> = [];
    for (const b of batches) for (const t of b.tiles) if (t.kind === "img") items.push({ url: t.url, caption: b.prompt });
    return items;
  }, [batches]);
  const total = flat.length;
  const lastReply = useMemo(() => {
    const m = [...s.messages].reverse().find((x) => x.role === "assistant");
    return m ? textOf(m).trim() : "";
  }, [s.messages]);

  const send = (text: string) => {
    const styled = style ? `${text}. Style: ${style}.` : text;
    s.send(count > 1 ? `${styled}\n\nMake ${count} distinct variations: call generate_image ${count} times with different compositions.` : styled);
  };

  const downloadAll = async () => {
    for (let i = 0; i < flat.length; i++) await downloadAsset(flat[i].url, `lumia-design-${i + 1}.png`);
  };

  let cursor = -1;
  const empty = batches.length === 0 && s.messages.length === 0;

  return (
    <Workspace appId="designer" className="ws-designer">
      <WindowToolbar appId="designer">
        <span className="pointer-events-none flex min-w-0 flex-1 items-center gap-2">
          <Images size={14} className="shrink-0 text-fg-2" />
          <span className="truncate text-[13px] font-semibold">Gallery</span>
          <span className="tnum text-[12px] text-fg-2">{total === 0 ? "empty" : `${total} ${total === 1 ? "image" : "images"}`}</span>
          {busy && <AliveDot on label={s.activity} />}
        </span>
        {total > 1 && (
          <ToolButton label="Download all" onClick={() => void downloadAll()}>
            <Download size={13} /> <span className="hidden @min-[620px]:inline">Download all</span>
          </ToolButton>
        )}
        {s.messages.length > 0 && (
          <ToolButton label="New gallery" onClick={s.reset}>
            <SquarePen size={13} />
          </ToolButton>
        )}
      </WindowToolbar>

      <div className="flex h-full min-h-0 flex-col">
        <div className="dz-canvas min-h-0 flex-1 overflow-y-auto">
          {empty && s.ready ? (
            <div className="mx-auto flex min-h-full max-w-[820px] flex-col justify-center px-6 py-6">
              <h2 className="text-[26px] leading-tight font-semibold tracking-[-0.02em]">{app.emptyTitle}</h2>
              <p className="mt-1.5 mb-5 max-w-[460px] text-[14px] leading-relaxed text-fg-2">
                Pick a starter or describe your own below. Variations land here as a contact sheet you can open, compare and download.
              </p>
              <div className="dz-batch" data-n="3" aria-label="Prompt starters">
                {app.suggestions.slice(0, 3).map((t, i) => (
                  <button key={t} onClick={() => setDraft(t)} className="dz-tile dz-ghost flex flex-col items-start justify-end gap-1.5 p-4 text-left">
                    {i === 0 ? <DesignerArt /> : <Sparkles size={16} strokeWidth={1.6} className="text-[var(--ws-ink)]" />}
                    <span className={i === 0 ? "text-[15px] font-medium" : "text-[12.5px] leading-snug font-medium"}>{t}</span>
                  </button>
                ))}
              </div>
            </div>
          ) : (
            <div className="mx-auto max-w-[980px] space-y-8 px-5 pt-5 pb-6">
              {batches.map((b, bi) => (
                <section key={b.id} aria-label={b.prompt || "Generation"}>
                  <header className="mb-2.5 flex items-baseline gap-3">
                    <h3 className="line-clamp-2 min-w-0 flex-1 text-[13px] leading-snug font-medium">{b.prompt || "Generating"}</h3>
                    <span className="tnum shrink-0 text-[11.5px] text-fg-2">{b.tiles.length > 1 ? `${b.tiles.length} variations` : bi === 0 ? "latest" : ""}</span>
                  </header>
                  <div className="dz-batch" data-n={Math.min(b.tiles.length, 5)}>
                    {b.tiles.map((t, ti) => {
                      if (t.kind === "pending")
                        return (
                          <div key={ti} className="dz-tile dz-pending grid place-items-center" role="status" aria-label="Generating an image">
                            <LoaderCircle size={20} className="animate-spin text-[var(--accent-text)]" />
                          </div>
                        );
                      if (t.kind === "error")
                        return (
                          <div key={ti} role="alert" className="dz-tile grid place-items-center p-4 text-center text-[12.5px] leading-snug text-fg-2">
                            <span className="flex flex-col items-center gap-1.5">
                              <CircleAlert size={18} className="text-danger" /> {t.message}
                            </span>
                          </div>
                        );
                      cursor++;
                      const at = cursor;
                      return (
                        <div key={ti} className="dz-tile group relative overflow-hidden">
                          <button onClick={() => setOpen(at)} aria-label={`Open image ${at + 1}`} className="absolute inset-0">
                            {/* eslint-disable-next-line @next/next/no-img-element */}
                            <img src={assetSrc(t.url)} alt={b.prompt || "Generated image"} loading="lazy" className="size-full object-cover" />
                          </button>
                          <div className="dz-actions pointer-events-none absolute right-2 bottom-2 flex gap-1.5">
                            <span aria-hidden className="dz-act grid size-8 place-items-center rounded-full">
                              <Expand size={14} />
                            </span>
                            <button onClick={() => void downloadAsset(t.url, `lumia-design-${at + 1}.png`)} aria-label="Download image" className="dz-act pointer-events-auto grid size-8 place-items-center rounded-full">
                              <Download size={14} />
                            </button>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </section>
              ))}
              {!busy && lastReply && batches.length > 0 && <p className="max-w-[640px] text-[13px] leading-relaxed text-fg-2">{lastReply}</p>}
              {s.status === "error" && (
                <p role="alert" className="text-[13px] text-danger">
                  {s.error} <button onClick={s.retry} className="underline">Retry</button>
                </p>
              )}
            </div>
          )}
        </div>

        <div className="dz-bar shrink-0 px-3 pt-2.5 pb-3">
          <div className="mx-auto mb-2 flex max-w-[860px] flex-wrap items-center gap-x-3 gap-y-1.5">
            <div role="radiogroup" aria-label="Variations" className="flex items-center gap-1">
              <span className="mr-1 text-[11.5px] text-fg-2">Variations</span>
              {COUNTS.map((n) => (
                <button key={n} role="radio" aria-checked={count === n} data-selected={count === n} onClick={() => setCount(n)} className="control tnum grid h-6 min-w-6 place-items-center rounded-full px-1.5 text-[12px] font-medium">
                  {n}
                </button>
              ))}
            </div>
            <div role="group" aria-label="Style" className="flex flex-wrap items-center gap-1">
              {STYLES.map((st) => (
                <button key={st} aria-pressed={style === st} data-selected={style === st} onClick={() => setStyle(style === st ? null : st)} className="control h-6 rounded-full px-2.5 text-[12px] font-medium">
                  {st}
                </button>
              ))}
            </div>
          </div>
          <Composer
            variant="bar"
            className="max-w-[860px]"
            value={draft}
            onChange={setDraft}
            busy={busy}
            onStop={s.stop}
            onSubmit={send}
            label="Describe the image"
            placeholder={app.placeholder}
            sendLabel="Generate"
          />
        </div>
      </div>

      {open !== null && flat.length > 0 && <Lightbox items={flat} index={open} onIndex={setOpen} onClose={() => setOpen(null)} name="lumia-design" />}
    </Workspace>
  );
}
