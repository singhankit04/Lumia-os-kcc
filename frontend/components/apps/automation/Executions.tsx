"use client";

import clsx from "clsx";
import { ChevronRight, Loader2, RefreshCw, RotateCcw, Sparkles, Square, Workflow as WorkflowIcon } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ApprovalCard } from "@/components/inbox/Inbox";
import { useInbox } from "@/hooks/useInbox";
import { automationApi, streamRun, type ExplainResult, type NodeType, type Run, type RunStep } from "@/lib/automation/api";
import { fmtDuration, isActiveRun, itemJson, portItems, relTime } from "@/lib/automation/graph";
import { Banner, btnCls, inputCls, JsonTree, StatusBadge } from "./parts";

/* Executions: the run list with a status filter, and the run view with a per-step timeline (status, input,
   output, error, logs). An active run is followed live over SSE. Retry-from-node and cancel live here. */

const STATUSES = ["", "success", "error", "running", "waiting", "queued", "cancelled"];

function errText(e: unknown): string {
  return e instanceof Error ? e.message : "Something went wrong";
}

/** Steps in run order, plus placeholders for nodes the run reached that have no stored step yet (running, waiting). */
function timeline(run: Run, names: Record<string, string>): RunStep[] {
  const steps = run.steps ?? [];
  const have = new Set(steps.map((s) => s.node_id));
  const extra: RunStep[] = Object.entries(run.nodes ?? {})
    .filter(([id]) => !have.has(id))
    .map(([id, n]) => ({ node_id: id, node_name: names[id] ?? id, status: n.status, attempts: n.attempts, logs: [], counts: n.counts ?? [], input: null, output: null, error: n.error ?? null }));
  return [...steps, ...extra];
}

/** Items of the one port that produced output, or `{port n: items}` when several did (an If with both branches used). */
function outputView(out: unknown): unknown {
  if (Array.isArray(out) && out.length && out.every((x) => Array.isArray(x))) {
    const used = (out as unknown[][]).map((p, i) => [i, p] as const).filter(([, p]) => p.length);
    if (used.length > 1) return Object.fromEntries(used.map(([i, p]) => [`port ${i}`, p.map(itemJson)]));
    return (used[0]?.[1] ?? []).map(itemJson);
  }
  return Array.isArray(out) ? out.map(itemJson) : out;
}

function StepRow({ step, run, open, onToggle, canRetry, onRetry, onOpenNode, busy }: { step: RunStep; run: Run; open: boolean; onToggle: () => void; canRetry: boolean; onRetry: () => void; onOpenNode: () => void; busy: boolean }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (open && ref.current) ref.current.scrollIntoView({ block: "nearest" });
  }, [open]);
  const wait = (run.waits ?? []).find((w) => w.node_id === step.node_id && w.approval_id);
  const { inbox } = useInbox();
  const approval = wait ? inbox.approvals.find((a) => a.id === wait.approval_id) : undefined;
  const items = step.counts.length ? step.counts.slice(0, Math.max(1, step.counts.length - 1)).reduce((a, b) => a + b, 0) : null;
  return (
    <div ref={ref} data-testid={`step-${step.node_id}`} data-status={step.status} className={clsx("rounded-[12px] bg-[var(--glass-control)] shadow-[inset_0_0_0_.5px_var(--edge)]", open && "bg-[var(--glass-selected)]")}>
      <button onClick={onToggle} aria-expanded={open} className="flex w-full items-center gap-2 px-3 py-2 text-left">
        <ChevronRight size={14} className={clsx("shrink-0 text-fg-2 transition-transform", open && "rotate-90")} />
        <span className="min-w-0 flex-1 truncate text-[13px] font-medium">{step.node_name || step.node_id}</span>
        {step.seeded && <span className="text-[11px] text-fg-3">reused</span>}
        {items !== null && <span className="text-[11.5px] text-fg-2">{items} item{items === 1 ? "" : "s"}</span>}
        {step.duration_ms != null && <span className="text-[11.5px] text-fg-3">{fmtDuration(step.duration_ms)}</span>}
        {(step.attempts ?? 1) > 1 && <span className="text-[11.5px] text-fg-3">x{step.attempts}</span>}
        <StatusBadge status={step.handled_error ? "handled" : step.status} />
      </button>
      {open && (
        <div className="space-y-2.5 px-3 pt-0.5 pb-3">
          {step.error && (
            <Banner tone="danger">
              <div className="font-semibold">{step.error.kind ?? "error"}</div>
              <div className="break-words">{step.error.message}</div>
            </Banner>
          )}
          {wait && (
            <div data-testid="approval-wait">
              <p className="mb-1 text-[12px] text-fg-2">Waiting for your approval. Decide here or in the Inbox.</p>
              {approval ? <ApprovalCard approval={approval} /> : <p className="text-[12px] text-fg-3">The request is not in your Inbox any more; it may have been decided or expired.</p>}
            </div>
          )}
          <div className="flex flex-wrap gap-1.5">
            <button onClick={onOpenNode} className={clsx(btnCls, "!h-7")}>
              <WorkflowIcon size={12} /> Show on canvas
            </button>
            {canRetry && (
              <button onClick={onRetry} disabled={busy} className={clsx(btnCls, "!h-7")} data-testid={`retry-${step.node_id}`}>
                <RotateCcw size={12} /> Retry from this step
              </button>
            )}
          </div>
          <div className="grid gap-2.5 @[560px]:grid-cols-2">
            <div className="min-w-0">
              <div className="mb-1 text-[11px] font-semibold tracking-wide text-fg-2 uppercase">Input</div>
              <JsonTree value={portItems(step.input).map(itemJson)} empty={step.input ? "No input items" : "Not recorded"} />
            </div>
            <div className="min-w-0">
              <div className="mb-1 text-[11px] font-semibold tracking-wide text-fg-2 uppercase">
                Output{step.output_truncated ? " (truncated)" : ""}
              </div>
              <JsonTree value={outputView(step.output)} empty="No output items" />
            </div>
          </div>
          {step.logs.length > 0 && (
            <div>
              <div className="mb-1 text-[11px] font-semibold tracking-wide text-fg-2 uppercase">Logs</div>
              <JsonTree value={step.logs} />
            </div>
          )}
        </div>
      )}
    </div>
  );
}

function RunDetail({ runId, names, focusNode, onOpenNode, onChanged, onOverlay, onSelectRun }: { runId: string; names: Record<string, string>; focusNode: string | null; onOpenNode: (id: string) => void; onChanged: () => void; onOverlay: (r: Run | null) => void; onSelectRun: (id: string) => void }) {
  const [run, setRun] = useState<Run | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [explain, setExplain] = useState<ExplainResult | null>(null);
  const [userOpen, setUserOpen] = useState<Set<string> | null>(null);

  const apply = useCallback(
    (r: Run) => {
      setRun(r);
      onOverlay(r);
    },
    [onOverlay],
  );

  useEffect(() => {
    let live = true;
    let stop: (() => void) | null = null;
    const done = () => {
      onChanged();
      automationApi.getRun(runId).then((r) => live && apply(r)).catch(() => {});
    };
    automationApi
      .getRun(runId)
      .then((r) => {
        if (!live) return;
        apply(r);
        setErr(null);
        if (isActiveRun(r.status)) stop = streamRun(runId, (x) => live && apply(x), done);
      })
      .catch((e: unknown) => live && setErr(errText(e)));
    return () => {
      live = false;
      stop?.();
      onOverlay(null);
    };
  }, [runId, apply, onChanged, onOverlay]);

  const steps = useMemo(() => (run ? timeline(run, names) : []), [run, names]);
  // default: the focused node, else the failing step of a finished run; the first click takes over
  const openIds = useMemo(() => {
    if (userOpen) return userOpen;
    if (focusNode) return new Set([focusNode]);
    const bad = run && !isActiveRun(run.status) ? (run.steps ?? []).find((s) => s.status === "error") : undefined;
    return new Set(bad ? [bad.node_id] : []);
  }, [userOpen, focusNode, run]);
  const toggle = (id: string) =>
    setUserOpen(() => {
      const n = new Set(openIds);
      if (n.has(id)) n.delete(id);
      else n.add(id);
      return n;
    });

  const act = async (f: () => Promise<unknown>, then?: (r: unknown) => void) => {
    setBusy(true);
    setErr(null);
    try {
      const r = await f();
      then?.(r);
      onChanged();
    } catch (e) {
      setErr(errText(e));
    } finally {
      setBusy(false);
    }
  };

  if (!run) return <div className="grid h-full place-items-center text-[13px] text-fg-2">{err ? <Banner tone="danger">{err}</Banner> : <Loader2 className="animate-spin" size={18} />}</div>;
  const active = isActiveRun(run.status);
  return (
    <div className="@container flex h-full min-h-0 flex-col" data-testid="run-detail" data-run-status={run.status}>
      <div className="flex flex-wrap items-center gap-2 px-4 py-3">
        <StatusBadge status={run.status} />
        <span className="text-[12.5px] text-fg-2">
          {run.mode ?? "run"}
          {run.version ? ` · v${run.version}` : ""}
          {run.duration_ms != null ? ` · ${fmtDuration(run.duration_ms)}` : ""}
          {run.started_at ? ` · ${relTime(run.started_at)}` : ""}
        </span>
        <span className="font-mono text-[11px] text-fg-3">{run.id}</span>
        <div className="ml-auto flex gap-1.5">
          {run.status === "error" && (
            <button disabled={busy} onClick={() => void act(() => automationApi.explain(run.id), (r) => setExplain(r as ExplainResult))} className={btnCls} data-testid="explain-run">
              <Sparkles size={13} /> Explain
            </button>
          )}
          {active ? (
            <button disabled={busy} onClick={() => void act(() => automationApi.cancel(run.id), (r) => apply({ ...run, ...(r as Run), steps: run.steps }))} className={btnCls} data-testid="cancel-run">
              <Square size={12} /> Cancel
            </button>
          ) : (
            <button disabled={busy} onClick={() => void act(() => automationApi.retry(run.id), (r) => onSelectRun((r as Run).id))} className={btnCls} data-testid="retry-run">
              <RotateCcw size={13} /> {run.status === "error" ? "Retry from failed step" : "Run again"}
            </button>
          )}
        </div>
      </div>
      <div className="min-h-0 flex-1 space-y-2 overflow-y-auto px-4 pb-4">
        {err && <Banner tone="danger" onClose={() => setErr(null)}>{err}</Banner>}
        {run.error && !steps.some((s) => s.error) && <Banner tone="danger">{run.error.kind ? `${run.error.kind}: ` : ""}{run.error.message}</Banner>}
        {run.stopped && <Banner tone="warn">Stopped by a Stop node: {run.stopped}</Banner>}
        {explain && (
          <div className="rounded-[12px] bg-[var(--accent-soft)] p-3 text-[12.5px] leading-snug" data-testid="explain-box">
            <pre className="font-sans whitespace-pre-wrap">{explain.summary}</pre>
            {explain.suggestion && <p className="mt-2 font-medium text-[var(--accent-text)]">{explain.suggestion}</p>}
          </div>
        )}
        {steps.length === 0 && <p className="py-6 text-center text-[13px] text-fg-2">{active ? "Starting…" : "No steps were recorded."}</p>}
        {steps.map((s) => (
          <StepRow
            key={s.node_id}
            step={s}
            run={run}
            open={openIds.has(s.node_id)}
            onToggle={() => toggle(s.node_id)}
            canRetry={!active && s.status !== "skipped"}
            busy={busy}
            onRetry={() => void act(() => automationApi.retry(run.id, s.node_id), (r) => onSelectRun((r as Run).id))}
            onOpenNode={() => onOpenNode(s.node_id)}
          />
        ))}
        {run.trigger?.items && run.trigger.items.length > 0 && (
          <details className="rounded-[12px] bg-[var(--glass-control)] px-3 py-2">
            <summary className="cursor-pointer text-[12.5px] text-fg-2">Trigger data</summary>
            <div className="mt-2">
              <JsonTree value={run.trigger.items.map(itemJson)} />
            </div>
          </details>
        )}
        {run.result != null && (
          <details className="rounded-[12px] bg-[var(--glass-control)] px-3 py-2">
            <summary className="cursor-pointer text-[12.5px] text-fg-2">Result</summary>
            <div className="mt-2">
              <JsonTree value={run.result} />
            </div>
          </details>
        )}
      </div>
    </div>
  );
}

export interface ExecutionsProps {
  workflowId: string;
  types: Record<string, NodeType>;
  nodeNames: Record<string, string>;
  runId: string | null;
  focusNode: string | null;
  /** Bumped by the parent after a run starts so the list reloads. */
  refreshKey: number;
  onRunId: (id: string | null) => void;
  onOpenNode: (id: string, run: Run | null) => void;
  onOverlay: (r: Run | null) => void;
}

export default function Executions({ workflowId, nodeNames, runId, focusNode, refreshKey, onRunId, onOpenNode, onOverlay }: ExecutionsProps) {
  const [runs, setRuns] = useState<Run[] | null>(null);
  const [filter, setFilter] = useState("");
  const [err, setErr] = useState<string | null>(null);
  const lastRun = useRef<Run | null>(null);

  const reload = useCallback(() => {
    automationApi
      .runs(workflowId, filter)
      .then((r) => {
        setRuns(r);
        setErr(null);
      })
      .catch((e: unknown) => setErr(errText(e)));
  }, [workflowId, filter]);

  useEffect(() => {
    reload();
  }, [reload, refreshKey]);

  // follow runs that are still going
  const anyActive = !!runs?.some((r) => isActiveRun(r.status));
  useEffect(() => {
    if (!anyActive) return;
    const t = window.setInterval(reload, 3000);
    return () => window.clearInterval(t);
  }, [anyActive, reload]);

  // open the newest run when none is chosen
  useEffect(() => {
    if (!runId && runs && runs.length) onRunId(runs[0].id);
  }, [runId, runs, onRunId]);

  const setOverlay = useCallback(
    (r: Run | null) => {
      if (!r) return; // leaving a run keeps the overlay; the canvas has its own "hide" control
      lastRun.current = r;
      onOverlay(r);
    },
    [onOverlay],
  );

  return (
    <div className="@container flex h-full min-h-0">
      <div className="flex w-[260px] shrink-0 flex-col shadow-[inset_-.5px_0_0_var(--edge)]">
        <div className="flex items-center gap-1.5 px-3 py-2.5">
          <select value={filter} onChange={(e) => setFilter(e.target.value)} aria-label="Filter runs" className={clsx(inputCls, "flex-1")}>
            {STATUSES.map((s) => (
              <option key={s} value={s}>
                {s ? s[0].toUpperCase() + s.slice(1) : "All runs"}
              </option>
            ))}
          </select>
          <button onClick={reload} aria-label="Reload runs" title="Reload runs" className="control grid size-8 shrink-0 place-items-center rounded-full">
            <RefreshCw size={13} />
          </button>
        </div>
        <div className="min-h-0 flex-1 space-y-1 overflow-y-auto px-2 pb-3" data-testid="run-list">
          {err && <Banner tone="danger">{err}</Banner>}
          {runs && runs.length === 0 && <p className="px-2 py-6 text-center text-[12.5px] text-fg-2">No runs yet. Press Run to start one.</p>}
          {!runs && !err && <Loader2 className="mx-auto mt-6 animate-spin text-fg-2" size={16} />}
          {runs?.map((r) => (
            <button
              key={r.id}
              data-testid={`run-${r.id}`}
              onClick={() => onRunId(r.id)}
              aria-current={r.id === runId}
              className={clsx("flex w-full flex-col gap-1 rounded-[12px] px-2.5 py-2 text-left hover:bg-[var(--glass-control)]", r.id === runId && "bg-[var(--glass-selected)]")}
            >
              <span className="flex items-center gap-1.5">
                <StatusBadge status={r.status} />
                <span className="text-[11.5px] text-fg-2">{r.mode}</span>
                <span className="ml-auto text-[11px] text-fg-3">{relTime(r.created_at)}</span>
              </span>
              <span className="truncate text-[12px] text-fg-2">
                {r.duration_ms != null ? fmtDuration(r.duration_ms) : r.status === "waiting" ? "waiting" : ""}
                {r.error?.message ? ` · ${r.error.message}` : ""}
              </span>
            </button>
          ))}
        </div>
      </div>
      <div className="min-w-0 flex-1">
        {runId ? (
          <RunDetail key={runId} runId={runId} names={nodeNames} focusNode={focusNode} onOpenNode={(id) => onOpenNode(id, lastRun.current)} onChanged={reload} onOverlay={setOverlay} onSelectRun={onRunId} />
        ) : (
          <div className="grid h-full place-items-center px-6 text-center text-[13px] text-fg-2">Select a run to see its steps.</div>
        )}
      </div>
    </div>
  );
}
