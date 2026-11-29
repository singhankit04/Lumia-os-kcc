"use client";

import { CircleAlert, CircleCheck, LoaderCircle } from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import { ApiError, connectorsApi } from "@/lib/api";
import { toMs } from "@/lib/connectors";
import type { ActivityRow } from "@/lib/types";

function when(ts: number): string {
  return new Date(toMs(ts)).toLocaleString("en-US", { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
}

/** "What did Lumia do with my Gmail": the audit log of one connection, newest first. */
export default function Activity({ connectionId }: { connectionId: string }) {
  const [rows, setRows] = useState<ActivityRow[]>([]);
  const [cursor, setCursor] = useState<number | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(
    async (next: number | null, replace: boolean) => {
      setLoading(true);
      try {
        const page = await connectorsApi.activity(connectionId, next ?? 0);
        setRows((cur) => (replace ? page.items : [...cur, ...page.items]));
        setCursor(page.next_skip ?? null);
        setError(null);
      } catch (e) {
        if (e instanceof ApiError && e.status === 404) {
          setRows([]);
          setCursor(null);
        } else setError(e instanceof ApiError ? e.message : "Could not load activity.");
      } finally {
        setLoading(false);
      }
    },
    [connectionId],
  );

  useEffect(() => {
    const t = setTimeout(() => void load(null, true), 0);
    return () => clearTimeout(t);
  }, [load]);

  if (error)
    return (
      <div role="alert" className="flex items-center justify-between gap-3 rounded-[14px] bg-[var(--glass-control)] px-3.5 py-2.5 text-[13px]">
        <span className="flex items-center gap-2 text-danger">
          <CircleAlert size={15} /> {error}
        </span>
        <button onClick={() => void load(null, true)} className="control h-8 rounded-full px-3 text-[12.5px] font-medium">
          Retry
        </button>
      </div>
    );

  if (loading && rows.length === 0)
    return (
      <p role="status" className="flex items-center gap-2 py-6 text-[13px] text-fg-2">
        <LoaderCircle size={14} className="animate-spin" /> Loading activity…
      </p>
    );

  if (rows.length === 0) return <p className="py-6 text-[13px] text-fg-2">No activity yet. Every tool call Lumia makes with this connection is listed here.</p>;

  return (
    <div>
      <ul className="divide-y divide-[var(--edge)]">
        {rows.map((r) => (
          <li key={r.id} className="flex items-start gap-3 py-2.5">
            {r.ok ? <CircleCheck size={15} className="mt-0.5 shrink-0 text-ok" aria-label="Succeeded" /> : <CircleAlert size={15} className="mt-0.5 shrink-0 text-danger" aria-label="Failed" />}
            <div className="min-w-0 flex-1">
              <div className="flex flex-wrap items-baseline gap-x-2">
                <span className="font-mono text-[12.5px] font-medium">{r.tool}</span>
                {!r.ok && r.error_kind && <span className="text-[12px] text-danger">{r.error_kind.replace(/_/g, " ")}</span>}
              </div>
              {r.args_preview && <div className="truncate font-mono text-[11.5px] text-fg-2">{r.args_preview}</div>}
            </div>
            <div className="shrink-0 text-right text-[11.5px] text-fg-2">
              <div>{when(r.ts)}</div>
              {typeof r.latency_ms === "number" && <div className="tnum">{r.latency_ms} ms</div>}
            </div>
          </li>
        ))}
      </ul>
      {cursor !== null && (
        <button onClick={() => void load(cursor, false)} disabled={loading} className="control mt-2 flex h-8 items-center gap-2 rounded-full px-3.5 text-[12.5px] font-medium">
          {loading && <LoaderCircle size={13} className="animate-spin" />} Load more
        </button>
      )}
    </div>
  );
}
