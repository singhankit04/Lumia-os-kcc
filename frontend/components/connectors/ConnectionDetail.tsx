"use client";

import clsx from "clsx";
import { ArrowLeft, CircleAlert, CircleCheck, LoaderCircle, RefreshCw, ShieldAlert } from "lucide-react";
import { useCallback, useEffect, useMemo, useState } from "react";
import { ApiError, connectorsApi, type ConnectionPatch } from "@/lib/api";
import {
  POLICIES,
  allowedPolicies,
  diffDescriptions,
  effectivePolicy,
  policyPatch,
  relativeTime,
  statusInfo,
  toolsNeedingApproval,
  togglePatch,
} from "@/lib/connectors";
import type { ConnectionDoc, ConnectorDoc, PendingChange, ToolDoc, ToolPolicy } from "@/lib/types";
import Activity from "./Activity";
import { ConnectorGlyph, StatusChip } from "./ConnectorCard";

const errText = (e: unknown, fallback: string) => (e instanceof ApiError ? e.message : fallback);

function Switch({ on, label, onChange }: { on: boolean; label: string; onChange: (v: boolean) => void }) {
  return (
    <button
      role="switch"
      aria-checked={on}
      aria-label={label}
      onClick={() => onChange(!on)}
      className={clsx("relative h-[22px] w-[38px] shrink-0 rounded-full transition-colors", on ? "bg-[var(--accent)]" : "bg-[var(--glass-control-hover)]")}
    >
      <span className={clsx("absolute top-[2px] size-[18px] rounded-full bg-[var(--pearl-0)] shadow transition-[left]", on ? "left-[18px]" : "left-[2px]")} />
    </button>
  );
}

function PolicyPicker({ tool, onPick }: { tool: ToolDoc; onPick: (p: ToolPolicy) => void }) {
  const current = effectivePolicy(tool);
  const allowed = allowedPolicies(tool.class);
  return (
    <div role="radiogroup" aria-label={`Policy for ${tool.name}`} className="control flex h-8 shrink-0 rounded-full p-0.5">
      {POLICIES.map((p) => {
        const ok = allowed.includes(p.id);
        return (
          <button
            key={p.id}
            role="radio"
            aria-checked={current === p.id}
            disabled={!ok}
            title={ok ? p.hint : "Destructive tools always ask"}
            onClick={() => onPick(p.id)}
            className={clsx(
              "rounded-full px-2.5 text-[12px] font-medium transition-colors disabled:opacity-35",
              current === p.id ? "bg-[var(--glass-selected)] shadow-[inset_0_0_0_.5px_var(--edge)]" : "text-fg-2 hover:text-[var(--fg)]",
            )}
          >
            {p.label}
          </button>
        );
      })}
    </div>
  );
}

function DescriptionChange({ change, busy, onApprove, onReject }: { change: PendingChange; busy: boolean; onApprove: () => void; onReject: () => void }) {
  const segs = useMemo(() => diffDescriptions(change.old, change.new), [change]);
  return (
    <div className="rounded-[12px] bg-[var(--glass-control)] p-3 shadow-[inset_0_0_0_.5px_var(--edge)]">
      <div className="font-mono text-[12.5px] font-medium">{change.tool}</div>
      {change.schema_changed && <p className="mt-1 text-[12px] text-fg-2">Its input parameters changed too.</p>}
      <p className="mt-1.5 text-[12.5px] leading-relaxed">
        {segs.map((s, i) => (
          <span
            key={i}
            className={clsx(
              s.t === "add" && "rounded-[4px] bg-[color-mix(in_oklch,var(--ok)_20%,transparent)] px-0.5",
              s.t === "del" && "rounded-[4px] bg-[color-mix(in_oklch,var(--danger)_18%,transparent)] px-0.5 line-through",
            )}
          >
            {s.text}{" "}
          </span>
        ))}
      </p>
      <div className="mt-2.5 flex gap-2">
        <button onClick={onApprove} disabled={busy} className="btn-primary h-8 rounded-full px-3.5 text-[12.5px] font-semibold disabled:opacity-60">
          Approve change
        </button>
        <button onClick={onReject} disabled={busy} className="control h-8 rounded-full px-3.5 text-[12.5px] font-medium">
          Keep tool off
        </button>
      </div>
    </div>
  );
}

export default function ConnectionDetail({
  connectionId,
  connector,
  onBack,
  onChanged,
  onReconnect,
}: {
  connectionId: string;
  connector?: ConnectorDoc;
  onBack: () => void;
  onChanged: () => void;
  onReconnect: (c: ConnectionDoc) => void;
}) {
  const [conn, setConn] = useState<ConnectionDoc | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [tab, setTab] = useState<"tools" | "activity">("tools");
  const [filter, setFilter] = useState("");
  const [busy, setBusy] = useState<string | null>(null);
  const [note, setNote] = useState<{ ok: boolean; text: string } | null>(null);
  const [confirm, setConfirm] = useState(false);
  const [dismissed, setDismissed] = useState<ReadonlySet<string>>(new Set());

  const load = useCallback(async () => {
    try {
      setConn(await connectorsApi.get(connectionId));
      setError(null);
    } catch (e) {
      setError(errText(e, "Could not load this connection."));
    }
  }, [connectionId]);

  useEffect(() => {
    const t = setTimeout(() => void load(), 0);
    return () => clearTimeout(t);
  }, [load]);

  const patchTools = async (name: string, body: NonNullable<ConnectionPatch["tools"]>[string], optimistic?: Partial<ToolDoc>) => {
    if (!conn) return;
    const before = conn;
    if (optimistic) setConn({ ...conn, tools: conn.tools?.map((t) => (t.name === name ? { ...t, ...optimistic } : t)) });
    try {
      await connectorsApi.patch(conn.id, { tools: { [name]: body } });
      if (!optimistic) await load();
    } catch (e) {
      setConn(before);
      setNote({ ok: false, text: errText(e, "Could not save that change.") });
    }
  };

  const run = async (key: string, fn: () => Promise<void>) => {
    setBusy(key);
    setNote(null);
    try {
      await fn();
    } catch (e) {
      setNote({ ok: false, text: errText(e, "That did not work.") });
    } finally {
      setBusy(null);
    }
  };

  const test = () =>
    run("test", async () => {
      const r = await connectorsApi.test(connectionId);
      setNote({ ok: r.ok, text: r.message || (r.ok ? "The connection works." : "The check failed.") });
      await load();
      onChanged();
    });

  const refreshTools = () =>
    run("refresh", async () => {
      const r = await connectorsApi.refreshTools(connectionId);
      await load();
      const changed = r.changed.length;
      setNote({ ok: true, text: changed ? `${changed} tool definition${changed === 1 ? "" : "s"} changed and need your review.` : `Tools are up to date (${r.tool_count}).` });
    });

  const disconnect = () =>
    run("remove", async () => {
      await connectorsApi.remove(connectionId);
      onChanged();
      onBack();
    });

  const tools = conn?.tools ?? [];
  const pending = toolsNeedingApproval(conn).filter((p) => !dismissed.has(p.tool));
  const shown = tools.filter((t) => !filter.trim() || `${t.name} ${t.description}`.toLowerCase().includes(filter.trim().toLowerCase()));
  const info = conn ? statusInfo(conn.status) : null;
  const glyph = connector ?? { id: conn?.connector ?? "x", name: conn?.server_name || conn?.label || "?", icon: undefined };

  return (
    <div>
      <button onClick={onBack} className="mb-3 flex items-center gap-1.5 text-[13px] font-medium text-fg-2 hover:text-[var(--fg)]">
        <ArrowLeft size={14} /> All connectors
      </button>

      {error && (
        <div role="alert" className="flex items-center gap-2 rounded-[14px] bg-[var(--glass-control)] px-3.5 py-2.5 text-[13px] text-danger">
          <CircleAlert size={15} /> {error}
        </div>
      )}
      {!conn && !error && (
        <p role="status" className="flex items-center gap-2 py-6 text-[13px] text-fg-2">
          <LoaderCircle size={14} className="animate-spin" /> Loading…
        </p>
      )}

      {conn && info && (
        <>
          <div className="flex flex-wrap items-center gap-3">
            <ConnectorGlyph connector={glyph} size={44} />
            <div className="min-w-0 flex-1">
              <h2 className="truncate text-[18px] leading-tight font-semibold tracking-[-0.01em]">{connector?.name ?? conn.server_name ?? conn.connector}</h2>
              <div className="mt-1 flex flex-wrap items-center gap-x-2.5 gap-y-1 text-[12.5px] text-fg-2">
                <StatusChip status={conn.status} />
                <span className="truncate">{conn.label}</span>
                <span>Last used {relativeTime(conn.last_used_at)}</span>
              </div>
            </div>
            <div className="flex shrink-0 gap-2">
              <button onClick={test} disabled={busy !== null} className="control flex h-8 items-center gap-1.5 rounded-full px-3 text-[12.5px] font-medium">
                {busy === "test" && <LoaderCircle size={13} className="animate-spin" />} Test
              </button>
              {info.needsAction && (
                <button onClick={() => onReconnect(conn)} className="btn-primary h-8 rounded-full px-3.5 text-[12.5px] font-semibold">
                  Reconnect
                </button>
              )}
            </div>
          </div>

          {info.needsAction && conn.status_reason && (
            <p role="status" className="mt-3 rounded-[12px] bg-[var(--glass-control)] px-3 py-2 text-[12.5px]">
              <span className="font-semibold">{info.label}.</span> <span className="text-fg-2">{conn.status_reason}</span>
            </p>
          )}
          {conn.step_up_scopes?.length ? (
            <div role="status" className="mt-3 flex flex-wrap items-center justify-between gap-2 rounded-[12px] bg-[var(--glass-control)] px-3 py-2 text-[12.5px]">
              <span>
                <span className="font-semibold">More access requested.</span> <span className="text-fg-2">{conn.step_up_scopes.join(", ")}</span>
              </span>
              <button onClick={() => onReconnect(conn)} className="btn-primary h-8 rounded-full px-3.5 text-[12.5px] font-semibold">
                Grant access
              </button>
            </div>
          ) : null}
          {note && (
            <p role="status" className={clsx("mt-3 flex items-center gap-2 text-[12.5px]", note.ok ? "text-fg-2" : "text-danger")}>
              {note.ok ? <CircleCheck size={14} className="text-ok" /> : <CircleAlert size={14} />} {note.text}
            </p>
          )}

          <div role="tablist" aria-label="Connection" className="mt-5 flex gap-1 border-b border-[var(--edge)]">
            {(["tools", "activity"] as const).map((t) => (
              <button
                key={t}
                role="tab"
                aria-selected={tab === t}
                onClick={() => setTab(t)}
                className={clsx("-mb-px h-9 border-b-2 px-3 text-[13.5px] font-medium capitalize", tab === t ? "border-[var(--accent)]" : "border-transparent text-fg-2")}
              >
                {t === "tools" ? `Tools${tools.length ? ` (${tools.length})` : ""}` : "Activity"}
              </button>
            ))}
          </div>

          {tab === "activity" ? (
            <div className="pt-3">
              <Activity connectionId={conn.id} />
            </div>
          ) : (
            <div className="pt-3">
              {pending.length > 0 && (
                <section className="mb-4" aria-label="Changed tool descriptions">
                  <h3 className="mb-2 flex items-center gap-2 text-[13.5px] font-semibold">
                    <ShieldAlert size={15} className="text-[var(--accent-text)]" /> The server changed {pending.length === 1 ? "a tool description" : `${pending.length} tool descriptions`}
                  </h3>
                  <p className="mb-2 text-[12.5px] text-fg-2">These tools stay off for agents until you approve the new wording. Review it for instructions that do not belong.</p>
                  <div className="space-y-2">
                    {pending.map((t) => (
                      <DescriptionChange
                        key={t.tool}
                        change={t}
                        busy={busy !== null}
                        onApprove={() =>
                          run(`approve:${t.tool}`, async () => {
                            await connectorsApi.approveChanges(conn.id, [t.tool]);
                            await load();
                            onChanged();
                          })
                        }
                        // The server withholds a changed tool until it is approved, so "keep off" just stops asking.
                        onReject={() => setDismissed((d) => new Set(d).add(t.tool))}
                      />
                    ))}
                  </div>
                </section>
              )}

              <div className="mb-2 flex items-center justify-between gap-3">
                {tools.length > 8 ? (
                  <input
                    value={filter}
                    onChange={(e) => setFilter(e.target.value)}
                    placeholder="Filter tools"
                    aria-label="Filter tools"
                    className="control h-8 w-48 rounded-full px-3 text-[12.5px] outline-none placeholder:text-fg-3 focus-visible:outline-2"
                  />
                ) : (
                  <span className="text-[12.5px] text-fg-2">Choose what agents may call, and when to ask.</span>
                )}
                <button onClick={refreshTools} disabled={busy !== null} className="control flex h-8 shrink-0 items-center gap-1.5 rounded-full px-3 text-[12.5px] font-medium">
                  <RefreshCw size={13} className={clsx(busy === "refresh" && "animate-spin")} /> Refresh tools
                </button>
              </div>

              {tools.length === 0 ? (
                <p className="py-6 text-[13px] text-fg-2">No tools reported for this connection.</p>
              ) : shown.length === 0 ? (
                <p className="py-6 text-[13px] text-fg-2">No tool matches that filter.</p>
              ) : (
                <ul className="divide-y divide-[var(--edge)]">
                  {shown.map((t) => (
                    <li key={t.name} className="flex flex-wrap items-center gap-x-3 gap-y-2 py-2.5">
                      <div className="min-w-[180px] flex-1">
                        <div className="flex items-center gap-2">
                          <span className="font-mono text-[12.5px] font-medium">{t.name}</span>
                          {t.class && t.class !== "read" && (
                            <span className="rounded-full bg-[var(--glass-control)] px-1.5 py-px text-[10.5px] font-semibold text-fg-2">{t.class}</span>
                          )}
                        </div>
                        {t.description && <p className="mt-0.5 line-clamp-2 text-[12px] leading-snug text-fg-2">{t.description}</p>}
                      </div>
                      <Switch on={t.enabled} label={`Enable ${t.name}`} onChange={(on) => void patchTools(t.name, togglePatch(t, on), togglePatch(t, on))} />
                      <PolicyPicker tool={t} onPick={(p) => void patchTools(t.name, policyPatch(p), policyPatch(p))} />
                    </li>
                  ))}
                </ul>
              )}
            </div>
          )}

          <div className="mt-8 border-t border-[var(--edge)] pt-4">
            {confirm ? (
              <div className="flex flex-wrap items-center gap-3">
                <span className="text-[13px]">Disconnect and delete the stored credentials?</span>
                <button onClick={disconnect} disabled={busy !== null} className="h-8 rounded-full bg-danger px-3.5 text-[12.5px] font-semibold text-[var(--pearl-0)]">
                  {busy === "remove" ? "Disconnecting…" : "Disconnect"}
                </button>
                <button onClick={() => setConfirm(false)} className="control h-8 rounded-full px-3.5 text-[12.5px] font-medium">
                  Cancel
                </button>
              </div>
            ) : (
              <button onClick={() => setConfirm(true)} className="control h-8 rounded-full px-3.5 text-[12.5px] font-medium text-danger">
                Disconnect
              </button>
            )}
          </div>
        </>
      )}
    </div>
  );
}
