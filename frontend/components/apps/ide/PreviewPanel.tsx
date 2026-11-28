"use client";

import { ExternalLink, Globe, LoaderCircle, RefreshCw, TriangleAlert } from "lucide-react";
import { useState } from "react";
import { describeError, ideApi } from "./ideApi";

export interface PreviewPanelProps {
  projectId: string;
  /** URL announced by `preview_ready` (agent or terminal). */
  url: string | null;
  onUrl: (url: string, port: number) => void;
}

/** Live preview of a dev server running in the sandbox, in an isolated iframe. */
export default function PreviewPanel({ projectId, url, onUrl }: PreviewPanelProps) {
  const [port, setPort] = useState("5173");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // Bumping the key reloads the iframe without changing the URL.
  const [reloadKey, setReloadKey] = useState(0);
  const [loaded, setLoaded] = useState(false);

  const resolve = async () => {
    const n = Number(port);
    if (!Number.isInteger(n) || n < 1 || n > 65535) {
      setError("Enter a port between 1 and 65535.");
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const res = await ideApi.preview(projectId, n);
      setLoaded(false);
      onUrl(res.url, n);
    } catch (e) {
      setError(describeError(e).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="flex h-9 shrink-0 items-center gap-1.5 border-b border-[var(--edge)] px-2">
        <button
          aria-label="Reload preview"
          title="Reload"
          disabled={!url}
          onClick={() => {
            setLoaded(false);
            setReloadKey((k) => k + 1);
          }}
          className="grid size-7 place-items-center rounded-lg text-fg-2 hover:bg-[var(--glass-control-hover)] hover:text-fg disabled:opacity-40"
        >
          <RefreshCw size={13} />
        </button>
        <div className="control flex h-7 min-w-0 flex-1 items-center gap-1.5 rounded-full px-3 text-[12px]">
          <Globe size={12} className="shrink-0 text-fg-2" />
          <span className="truncate text-fg-2" title={url ?? undefined}>
            {url ?? "No preview yet"}
          </span>
        </div>
        <form
          className="flex items-center gap-1"
          onSubmit={(e) => {
            e.preventDefault();
            void resolve();
          }}
        >
          <label className="sr-only" htmlFor="preview-port">
            Port
          </label>
          <input
            id="preview-port"
            inputMode="numeric"
            value={port}
            onChange={(e) => setPort(e.target.value.replace(/\D/g, "").slice(0, 5))}
            className="control tnum h-7 w-[64px] rounded-full px-2.5 text-center text-[12px]"
          />
          <button type="submit" disabled={busy} className="control flex h-7 items-center gap-1 rounded-full px-3 text-[12px] font-medium">
            {busy && <LoaderCircle size={12} className="animate-spin" />} Open
          </button>
        </form>
        {url && (
          <a href={url} target="_blank" rel="noreferrer noopener" aria-label="Open in a new tab" title="Open in a new tab" className="grid size-7 place-items-center rounded-lg text-fg-2 hover:bg-[var(--glass-control-hover)] hover:text-fg">
            <ExternalLink size={13} />
          </a>
        )}
      </div>

      {error && (
        <p role="alert" className="flex items-center gap-1.5 px-3 py-1.5 text-[12.5px] text-danger">
          <TriangleAlert size={13} /> {error}
        </p>
      )}

      <div className="relative min-h-0 flex-1 bg-white">
        {url ? (
          <>
            <iframe
              key={`${url}|${reloadKey}`}
              src={url}
              title="Project preview"
              sandbox="allow-scripts allow-forms allow-same-origin allow-popups"
              onLoad={() => setLoaded(true)}
              className="h-full w-full border-0"
            />
            {!loaded && (
              <div className="pointer-events-none absolute inset-0 grid place-items-center bg-[var(--glass-content)] text-[12.5px] text-fg-2" role="status">
                <span className="flex items-center gap-2">
                  <LoaderCircle size={15} className="animate-spin" /> Loading preview…
                </span>
              </div>
            )}
          </>
        ) : (
          <div className="content-tier grid h-full place-items-center px-6 text-center">
            <div className="max-w-[44ch]">
              <Globe size={28} strokeWidth={1.4} className="mx-auto text-fg-3" />
              <p className="mt-3 text-[14px] font-medium">Nothing is running yet</p>
              <p className="mt-1 text-[12.5px] leading-relaxed text-fg-2">
                Ask the agent to start the dev server, or run it yourself (for example <code className="rounded bg-[var(--glass-control)] px-1 font-mono text-[11.5px]">npm run dev</code>) and open its port above.
              </p>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
