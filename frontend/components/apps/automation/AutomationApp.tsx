"use client";

import clsx from "clsx";
import { ArrowLeft, Bot, ChevronDown, History, Loader2, Play, Plus, Save, ShieldCheck, Trash2, X } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import AgentChat from "@/components/chat/AgentChat";
import { subscribeSessionEvents } from "@/hooks/useAgentSession";
import { useOS } from "@/hooks/useOS";
import { onAutomationRequest, requestSettings, takePendingAutomation, type AutomationRequest } from "@/lib/handoff";
import {
  AutomationError,
  automationApi,
  type Issue,
  type Run,
  type TemplateCard,
  type Version,
  type WfNode,
  type Workflow,
  type WorkflowSummary,
} from "@/lib/automation/api";
import { blocking, dropDanglingEdges, fmtDuration, indexIssues, pct, relTime, removeNode, runOverlay, updateNode, withPositions } from "@/lib/automation/graph";
import { Workspace } from "../shared/ws";
import Canvas from "./Canvas";
import Executions from "./Executions";
import NodePanel from "./NodePanel";
import { Banner, btnCls, btnPrimary, Drawer, inputCls, NodeIcon, StatusBadge, Toggle, useNodeTypes } from "./parts";

/* Lumia Automation (PRD v3 section 8.8): the workflows list with a templates gallery, and the editor with
   the canvas, node panel, executions, versions and the copilot drawer. */

const msg = (e: unknown) => (e instanceof Error ? e.message : "Something went wrong");
const browserTz = () => {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
  } catch {
    return "UTC";
  }
};

function IssueList({ issues, onPick }: { issues: Issue[]; onPick?: (nodeId: string) => void }) {
  return (
    <ul className="mt-1 space-y-0.5">
      {issues.slice(0, 8).map((i, k) => (
        <li key={k} className="text-[12px]">
          {i.node_id && onPick ? (
            <button className="text-left underline-offset-2 hover:underline" onClick={() => onPick(i.node_id!)}>
              {i.message}
            </button>
          ) : (
            i.message
          )}
        </li>
      ))}
      {issues.length > 8 && <li className="text-[12px] opacity-70">and {issues.length - 8} more</li>}
    </ul>
  );
}

/* ── templates gallery ─────────────────────────────────────────────────────── */

function Gallery({ onClose, onCreated }: { onClose: () => void; onCreated: (wf: Workflow) => void }) {
  const [cards, setCards] = useState<TemplateCard[] | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [pick, setPick] = useState<TemplateCard | null>(null);
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let live = true;
    automationApi
      .templates()
      .then((c) => live && setCards(c))
      .catch((e: unknown) => live && setErr(msg(e)));
    return () => {
      live = false;
    };
  }, []);

  const create = async () => {
    if (!pick) return;
    setBusy(true);
    setErr(null);
    try {
      onCreated(await automationApi.instantiate(pick.id, { name: name.trim() || pick.name, timezone: browserTz() }));
    } catch (e) {
      setErr(msg(e));
      setBusy(false);
    }
  };

  return (
    <div className="absolute inset-0 z-30 flex items-center justify-center bg-[rgb(0_0_0/0.4)] p-4 backdrop-blur-sm" role="dialog" aria-label="Templates" aria-modal="true">
      <div className="flex max-h-full w-full max-w-[860px] flex-col rounded-[22px] bg-[var(--glass-pop)] shadow-[var(--shadow-pop),inset_0_0_0_.5px_var(--edge)] backdrop-blur-xl" data-testid="gallery">
        <header className="flex items-center gap-2 px-5 pt-4 pb-2">
          <h2 className="flex-1 text-[16px] font-semibold">Start from a template</h2>
          <button onClick={onClose} aria-label="Close templates" className="grid size-8 place-items-center rounded-full text-fg-2 hover:bg-[var(--glass-control)]">
            <X size={16} />
          </button>
        </header>
        {err && (
          <div className="px-5 pb-2">
            <Banner tone="danger">{err}</Banner>
          </div>
        )}
        <div className="min-h-0 flex-1 overflow-y-auto px-5 pb-5">
          {!cards && !err && <Loader2 className="mx-auto my-10 animate-spin text-fg-2" />}
          <div className="grid gap-2.5 sm:grid-cols-2">
            {cards?.map((c) => (
              <button
                key={c.id}
                data-testid={`template-${c.id}`}
                onClick={() => {
                  setPick(c);
                  setName(c.name);
                }}
                aria-pressed={pick?.id === c.id}
                className={clsx("flex flex-col gap-1.5 rounded-[16px] bg-[var(--glass-control)] p-3.5 text-left shadow-[inset_0_0_0_.5px_var(--edge)] hover:bg-[var(--glass-control-hover)]", pick?.id === c.id && "!shadow-[inset_0_0_0_1.5px_var(--accent)]")}
              >
                <span className="flex items-center gap-2">
                  <span className="grid size-7 place-items-center rounded-[9px] bg-[var(--accent-soft)] text-[var(--accent-text)]">
                    <NodeIcon icon="lumia" />
                  </span>
                  <span className="text-[13.5px] font-semibold">{c.name}</span>
                  <span className="ml-auto text-[11px] text-fg-3">{c.node_count} nodes</span>
                </span>
                <span className="text-[12px] leading-snug text-fg-2">{c.description}</span>
                <span className="flex flex-wrap gap-1">
                  {c.requires.map((r) => (
                    <span key={r} className={clsx("rounded-full px-1.5 py-px text-[10.5px] font-medium", c.ready ? "bg-[color-mix(in_oklch,var(--ok)_16%,transparent)] text-[var(--ok)]" : "bg-[var(--accent-soft)] text-[var(--accent-text)]")}>
                      {r}
                    </span>
                  ))}
                  {!c.ready && <span className="text-[10.5px] text-fg-3">connect these in Settings to run it</span>}
                </span>
              </button>
            ))}
          </div>
        </div>
        {pick && (
          <footer className="flex items-center gap-2 border-t border-[var(--edge)] px-5 py-3">
            <input value={name} onChange={(e) => setName(e.target.value)} aria-label="Workflow name" placeholder={pick.name} className={clsx(inputCls, "max-w-[320px]")} />
            <button onClick={() => void create()} disabled={busy} className={btnPrimary} data-testid="create-from-template">
              {busy && <Loader2 size={13} className="animate-spin" />} Create workflow
            </button>
          </footer>
        )}
      </div>
    </div>
  );
}

/* ── workflows list ────────────────────────────────────────────────────────── */

function List({ onOpen }: { onOpen: (id: string) => void }) {
  const [rows, setRows] = useState<WorkflowSummary[] | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [gallery, setGallery] = useState(false);
  const [menu, setMenu] = useState(false);
  const [confirm, setConfirm] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);

  const reload = useCallback(() => {
    automationApi
      .list()
      .then((r) => {
        setRows(r);
        setErr(null);
      })
      .catch((e: unknown) => setErr(msg(e)));
  }, []);
  useEffect(() => {
    reload();
    const t = window.setInterval(reload, 15000);
    return () => window.clearInterval(t);
  }, [reload]);

  const blank = async () => {
    setMenu(false);
    try {
      const wf = await automationApi.create({ name: "Untitled workflow", timezone: browserTz(), nodes: [] });
      onOpen(wf.id);
    } catch (e) {
      setErr(msg(e));
    }
  };

  const toggle = async (w: WorkflowSummary, on: boolean) => {
    setBusy(w.id);
    try {
      if (on) await automationApi.activate(w.id);
      else await automationApi.deactivate(w.id);
      setErr(null);
      reload();
    } catch (e) {
      const issues = e instanceof AutomationError ? blocking(e.issues) : [];
      setErr(issues.length ? `Cannot activate "${w.name}": ${issues.map((i) => i.message).join(" ")}` : msg(e));
    } finally {
      setBusy(null);
    }
  };

  const remove = async (id: string) => {
    try {
      await automationApi.remove(id);
      setConfirm(null);
      reload();
    } catch (e) {
      setErr(msg(e));
    }
  };

  return (
    <div className="@container relative flex h-full min-h-0 flex-col" data-testid="automation-list">
      <header className="flex items-center gap-3 px-5 pt-4 pb-3">
        <div className="min-w-0 flex-1">
          <h1 className="text-[18px] font-semibold tracking-tight">Workflows</h1>
          <p className="text-[12.5px] text-fg-2">Draw a flow, or ask the copilot. It runs on a schedule or when something happens.</p>
        </div>
        <div className="relative">
          <button onClick={() => setMenu(!menu)} className={btnPrimary} aria-haspopup="menu" aria-expanded={menu} data-testid="new-workflow">
            <Plus size={14} /> New <ChevronDown size={13} />
          </button>
          {menu && (
            <div role="menu" className="absolute right-0 z-20 mt-1 w-[210px] rounded-[14px] bg-[var(--glass-pop)] p-1 shadow-[var(--shadow-pop),inset_0_0_0_.5px_var(--edge)] backdrop-blur-xl">
              <button role="menuitem" onClick={() => { setMenu(false); setGallery(true); }} className="block w-full rounded-[10px] px-3 py-2 text-left text-[13px] hover:bg-[var(--glass-control)]" data-testid="from-template">
                From a template
              </button>
              <button role="menuitem" onClick={() => void blank()} className="block w-full rounded-[10px] px-3 py-2 text-left text-[13px] hover:bg-[var(--glass-control)]" data-testid="blank-workflow">
                Blank workflow
              </button>
            </div>
          )}
        </div>
      </header>
      {err && (
        <div className="px-5 pb-2">
          <Banner tone="danger" onClose={() => setErr(null)}>{err}</Banner>
        </div>
      )}
      <div className="min-h-0 flex-1 overflow-y-auto px-3 pb-4">
        {!rows && !err && <Loader2 className="mx-auto mt-16 animate-spin text-fg-2" />}
        {rows && rows.length === 0 && (
          <div className="mx-auto mt-16 max-w-[360px] text-center">
            <p className="text-[15px] font-semibold">No workflows yet</p>
            <p className="mt-1 text-[13px] text-fg-2">Start from a template like the Morning briefing, or begin with a blank canvas.</p>
            <button onClick={() => setGallery(true)} className={clsx(btnPrimary, "mt-4")}>
              Browse templates
            </button>
          </div>
        )}
        {rows && rows.length > 0 && (
          <table className="w-full border-separate border-spacing-y-1 text-left text-[13px]">
            <thead className="text-[11px] tracking-wide text-fg-3 uppercase">
              <tr>
                <th className="px-3 py-1 font-semibold">Name</th>
                <th className="px-2 py-1 font-semibold">Active</th>
                <th className="hidden px-2 py-1 font-semibold @[640px]:table-cell">Last run</th>
                <th className="hidden px-2 py-1 font-semibold @[760px]:table-cell">Next run</th>
                <th className="hidden px-2 py-1 font-semibold @[520px]:table-cell">Success</th>
                <th className="w-10" />
              </tr>
            </thead>
            <tbody>
              {rows.map((w) => (
                <tr key={w.id} data-testid={`wf-${w.id}`} className="group cursor-pointer bg-[var(--glass-control)] hover:bg-[var(--glass-control-hover)]" onClick={() => onOpen(w.id)}>
                  <td className="rounded-l-[12px] px-3 py-2.5">
                    <div className="font-medium">{w.name}</div>
                    <div className="text-[11.5px] text-fg-3">
                      {w.node_count} nodes · {w.timezone}
                      {w.paused_reason ? ` · paused: ${w.paused_reason}` : ""}
                    </div>
                  </td>
                  <td className="px-2" onClick={(e) => e.stopPropagation()}>
                    {busy === w.id ? <Loader2 size={14} className="animate-spin text-fg-2" /> : <Toggle on={w.active} onChange={(v) => void toggle(w, v)} label={w.active ? `Deactivate ${w.name}` : `Activate ${w.name}`} />}
                  </td>
                  <td className="hidden px-2 @[640px]:table-cell">
                    {w.last_run?.status ? (
                      <span className="inline-flex items-center gap-1.5">
                        <StatusBadge status={String(w.last_run.status)} />
                        <span className="text-[11.5px] text-fg-3">{relTime(w.last_run.at as string | undefined)}</span>
                      </span>
                    ) : (
                      <span className="text-fg-3">never</span>
                    )}
                  </td>
                  <td className="hidden px-2 text-fg-2 @[760px]:table-cell">{w.active && w.next_run_at ? relTime(w.next_run_at) : "-"}</td>
                  <td className="hidden px-2 text-fg-2 @[520px]:table-cell">
                    {pct(w.success_rate)}
                    <span className="text-fg-3"> · {w.runs_total}</span>
                  </td>
                  <td className="rounded-r-[12px] px-2 text-right" onClick={(e) => e.stopPropagation()}>
                    {confirm === w.id ? (
                      <span className="inline-flex gap-1">
                        <button onClick={() => void remove(w.id)} className="h-6 rounded-full bg-[var(--danger)] px-2 text-[11px] font-semibold text-white">
                          Delete
                        </button>
                        <button onClick={() => setConfirm(null)} className="h-6 rounded-full px-2 text-[11px] text-fg-2">
                          Keep
                        </button>
                      </span>
                    ) : (
                      <button onClick={() => setConfirm(w.id)} aria-label={`Delete ${w.name}`} title="Delete" className="grid size-7 place-items-center rounded-full text-fg-3 opacity-0 group-hover:opacity-100 hover:text-[var(--danger)] focus:opacity-100">
                        <Trash2 size={14} />
                      </button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
      {gallery && <Gallery onClose={() => setGallery(false)} onCreated={(wf) => onOpen(wf.id)} />}
    </div>
  );
}

/* ── editor ────────────────────────────────────────────────────────────────── */

const sig = (w: Workflow) => JSON.stringify([w.name, w.description ?? "", w.timezone, w.nodes, w.edges, w.settings]);

/** Keep positions the person set when the server (or the copilot) returns a workflow without them. */
function mergePositions(next: Workflow, prev: Workflow | null): Workflow {
  if (!prev) return withPositions(next);
  const pos = new Map(prev.nodes.map((n) => [n.id, n.position]));
  return withPositions({ ...next, nodes: next.nodes.map((n) => (n.position ? n : { ...n, position: pos.get(n.id) })) });
}

interface EditorProps {
  id: string;
  initialRun?: string;
  initialNode?: string;
  onBack: () => void;
  onOpenOther: (id: string) => void;
}

function Editor({ id, initialRun, initialNode, onBack, onOpenOther }: EditorProps) {
  const { launch } = useOS();
  const types = useNodeTypes();
  const [saved, setSaved] = useState<Workflow | null>(null);
  const [draft, setDraft] = useState<Workflow | null>(null);
  const [loadErr, setLoadErr] = useState<string | null>(null);
  const [issues, setIssues] = useState<Issue[]>([]);
  const [tab, setTab] = useState<"canvas" | "runs">(initialRun ? "runs" : "canvas");
  const [selected, setSelected] = useState<string | null>(initialNode ?? null);
  const [run, setRun] = useState<Run | null>(null);
  const [runSel, setRunSel] = useState<string | null>(initialRun ?? null);
  const [runsKey, setRunsKey] = useState(0);
  const [drawer, setDrawer] = useState<"versions" | "copilot" | null>(null);
  const [versions, setVersions] = useState<Version[] | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [notice, setNotice] = useState<{ tone: "warn" | "danger" | "ok"; text: string; issues?: Issue[] } | null>(null);
  const [incoming, setIncoming] = useState<Workflow | null>(null);
  const [restoreV, setRestoreV] = useState<number | null>(null);
  const draftRef = useRef<Workflow | null>(null);
  const savedRef = useRef<Workflow | null>(null);
  const focusNode = initialNode ?? null;

  useEffect(() => {
    draftRef.current = draft;
    savedRef.current = saved;
  }, [draft, saved]);

  const dirty = !!draft && !!saved && sig(draft) !== sig(saved);
  const byType = types.byType;
  const idx = useMemo(() => indexIssues(issues), [issues]);
  const overlay = useMemo(() => runOverlay(run), [run]);

  // load the workflow and its last run
  useEffect(() => {
    let live = true;
    automationApi
      .get(id)
      .then((wf) => {
        if (!live) return;
        const w = withPositions(wf);
        setSaved(w);
        setDraft(w);
        setIssues(wf.issues ?? []);
      })
      .catch((e: unknown) => live && setLoadErr(msg(e)));
    automationApi
      .runs(id, "", 1)
      .then((r) => (r[0] ? automationApi.getRun(r[0].id) : null))
      .then((r) => live && r && setRun((cur) => cur ?? r))
      .catch(() => {});
    return () => {
      live = false;
    };
  }, [id]);

  // live validation of the draft (badges on nodes)
  useEffect(() => {
    if (!draft) return;
    let live = true;
    const t = window.setTimeout(() => {
      automationApi
        .validate({ name: draft.name, description: draft.description, timezone: draft.timezone, nodes: draft.nodes, edges: draft.edges, settings: draft.settings })
        .then((r) => live && setIssues(r.issues))
        .catch(() => {});
    }, 500);
    return () => {
      live = false;
      window.clearTimeout(t);
    };
  }, [draft]);

  // the copilot edits workflows through the session stream
  useEffect(
    () =>
      subscribeSessionEvents("automation", null, (ev) => {
        if (ev.type !== "automation_updated") return;
        const w = ev.workflow as Workflow | undefined;
        if (!w || typeof w !== "object") return;
        if (w.id !== id) {
          setNotice({ tone: "ok", text: `The copilot changed "${w.name}".` });
          setIncoming(w);
          return;
        }
        if (draftRef.current && savedRef.current && sig(draftRef.current) !== sig(savedRef.current)) {
          setIncoming(w);
          setNotice({ tone: "warn", text: "The copilot changed this workflow while you have unsaved edits." });
          return;
        }
        const merged = mergePositions(w, savedRef.current);
        setSaved(merged);
        setDraft(merged);
        setIncoming(null);
        setNotice(null);
        if (w.issues) setIssues(w.issues);
      }),
    [id],
  );

  const change = useCallback((next: Workflow) => setDraft(dropDanglingEdges(next)), []);

  const save = useCallback(async (): Promise<boolean> => {
    const d = draftRef.current;
    const s = savedRef.current;
    if (!d || !s) return false;
    if (sig(d) === sig(s)) return true;
    setBusy("save");
    try {
      const sent = sig(d);
      const res = await automationApi.save(id, { name: d.name, description: d.description, timezone: d.timezone, nodes: d.nodes, edges: d.edges, settings: d.settings, version: s.version });
      const w = mergePositions(res, d);
      setSaved(w);
      if (draftRef.current && sig(draftRef.current) === sent) setDraft(w);
      setIssues(res.issues ?? []);
      setNotice(null);
      return true;
    } catch (e) {
      if (e instanceof AutomationError && e.status === 422) setNotice({ tone: "danger", text: "Could not save:", issues: blocking(e.issues).length ? blocking(e.issues) : e.issues });
      else if (e instanceof AutomationError && e.status === 400 && /version|changed|stale/i.test(e.message)) setNotice({ tone: "danger", text: "This workflow was changed elsewhere (the copilot, another window). Reload to get the latest version; your unsaved edits will be discarded." });
      else setNotice({ tone: "danger", text: msg(e) });
      return false;
    } finally {
      setBusy(null);
    }
  }, [id]);

  const reloadFromServer = useCallback(async () => {
    try {
      const wf = await automationApi.get(id);
      const w = withPositions(wf);
      setSaved(w);
      setDraft(w);
      setIssues(wf.issues ?? []);
      setIncoming(null);
      setNotice(null);
    } catch (e) {
      setNotice({ tone: "danger", text: msg(e) });
    }
  }, [id]);

  const validateNow = async () => {
    const d = draftRef.current;
    if (!d) return;
    setBusy("validate");
    try {
      const r = await automationApi.validate({ name: d.name, description: d.description, timezone: d.timezone, nodes: d.nodes, edges: d.edges, settings: d.settings, activation: true });
      setIssues(r.issues.filter((i) => i.code !== "no_active_trigger" || true));
      const bad = blocking(r.issues);
      setNotice(bad.length ? { tone: "warn", text: `${bad.length} thing${bad.length === 1 ? "" : "s"} to fix before this can run:`, issues: bad } : { tone: "ok", text: r.issues.length ? "Valid. A few notes:" : "Valid. Ready to run and to activate.", issues: r.issues.length ? r.issues : undefined });
    } catch (e) {
      setNotice({ tone: "danger", text: msg(e) });
    } finally {
      setBusy(null);
    }
  };

  const setActive = async (on: boolean) => {
    if (!draft) return;
    setBusy("active");
    try {
      if (!(await save())) return;
      const wf = on ? await automationApi.activate(id) : await automationApi.deactivate(id);
      const w = mergePositions(wf, draftRef.current);
      setSaved(w);
      setDraft((d) => (d && saved && sig(d) === sig(saved) ? w : d ? { ...d, active: w.active, hooks: w.hooks, next_run_at: w.next_run_at } : w));
      setNotice(on ? { tone: "ok", text: wf.next_run_at ? `Active. Next run ${relTime(wf.next_run_at)}.` : "Active." } : null);
    } catch (e) {
      const bad = e instanceof AutomationError ? blocking(e.issues) : [];
      setNotice({ tone: "danger", text: bad.length ? "Cannot activate yet:" : msg(e), issues: bad.length ? bad : undefined });
    } finally {
      setBusy(null);
    }
  };

  const runNow = async () => {
    setBusy("run");
    try {
      if (!(await save())) return;
      const r = await automationApi.run(id, {});
      setRun(r);
      setRunSel(r.id);
      setRunsKey((k) => k + 1);
      setTab("runs");
      setNotice(null);
    } catch (e) {
      const bad = e instanceof AutomationError ? blocking(e.issues) : [];
      setNotice({ tone: "danger", text: bad.length ? "Cannot run yet:" : msg(e), issues: bad.length ? bad : undefined });
    } finally {
      setBusy(null);
    }
  };

  const openVersions = async () => {
    setDrawer("versions");
    setVersions(null);
    try {
      setVersions(await automationApi.versions(id));
    } catch (e) {
      setNotice({ tone: "danger", text: msg(e) });
    }
  };

  const restore = async (v: number) => {
    setBusy("restore");
    try {
      const wf = await automationApi.restore(id, v);
      const w = withPositions({ ...wf, nodes: wf.nodes.map((n) => ({ ...n, position: n.position ?? draftRef.current?.nodes.find((x) => x.id === n.id)?.position })) });
      setSaved(w);
      setDraft(w);
      setIssues(wf.issues ?? []);
      setRestoreV(null);
      setVersions(await automationApi.versions(id));
      setNotice({ tone: "ok", text: `Restored version ${v} as version ${wf.version}.` });
    } catch (e) {
      setNotice({ tone: "danger", text: msg(e) });
    } finally {
      setBusy(null);
    }
  };

  const connectAccount = (connector: string) => {
    requestSettings({ tab: "connectors", connect: connector });
    launch("settings");
  };

  if (loadErr)
    return (
      <div className="grid h-full place-items-center p-6">
        <div className="max-w-[360px] text-center">
          <Banner tone="danger">{loadErr}</Banner>
          <button onClick={onBack} className={clsx(btnCls, "mt-4")}>
            <ArrowLeft size={14} /> Back to workflows
          </button>
        </div>
      </div>
    );
  if (!draft || !saved) return <div className="grid h-full place-items-center"><Loader2 className="animate-spin text-fg-2" /></div>;

  const node: WfNode | undefined = selected ? draft.nodes.find((n) => n.id === selected) : undefined;
  const nodeNames = Object.fromEntries(draft.nodes.map((n) => [n.id, n.name]));
  const hasBlocking = blocking(issues).length > 0;
  const copilotCtx = (t: string) => `[Open workflow: ${saved.id} "${saved.name}" v${saved.version}] ${t}`;

  return (
    <div
      className="relative flex h-full min-h-0 flex-col"
      data-testid="automation-editor"
      onKeyDown={(e) => {
        if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "s") {
          e.preventDefault();
          void save();
        }
      }}
    >
      <header className="flex flex-wrap items-center gap-x-2 gap-y-1.5 px-3 py-2 shadow-[inset_0_-.5px_0_var(--edge)]">
        <button onClick={onBack} aria-label="Back to workflows" title="Back to workflows" className="grid size-8 shrink-0 place-items-center rounded-full text-fg-2 hover:bg-[var(--glass-control)] hover:text-fg" data-testid="back">
          <ArrowLeft size={16} />
        </button>
        <input
          value={draft.name}
          onChange={(e) => change({ ...draft, name: e.target.value })}
          aria-label="Workflow name"
          className="h-8 w-[180px] min-w-0 shrink rounded-[10px] bg-transparent px-2 text-[14px] font-semibold outline-none hover:bg-[var(--glass-control)] focus:bg-[var(--glass-control)]"
          data-testid="wf-name"
        />
        <div className="flex rounded-full bg-[var(--glass-control)] p-0.5" role="tablist">
          {(["canvas", "runs"] as const).map((t) => (
            <button key={t} role="tab" aria-selected={tab === t} onClick={() => setTab(t)} className={clsx("h-7 rounded-full px-3 text-[12.5px] font-medium", tab === t ? "bg-[var(--glass-selected)] text-fg" : "text-fg-2 hover:text-fg")} data-testid={`tab-${t}`}>
              {t === "canvas" ? "Canvas" : "Executions"}
            </button>
          ))}
        </div>
        <div className="ml-auto flex flex-wrap items-center gap-1.5">
          <span className="text-[11.5px] text-fg-3" data-testid="save-state">{dirty ? "Unsaved changes" : `v${saved.version}`}</span>
          <button onClick={() => void save()} disabled={!dirty || busy === "save"} className={btnCls} data-testid="save">
            {busy === "save" ? <Loader2 size={13} className="animate-spin" /> : <Save size={13} />} Save
          </button>
          <button onClick={() => void validateNow()} disabled={busy === "validate"} className={btnCls} data-testid="validate">
            <ShieldCheck size={13} /> Validate
          </button>
          <button onClick={() => void runNow()} disabled={busy === "run" || hasBlocking} title={hasBlocking ? "Fix the issues on the canvas first" : "Run now"} className={btnCls} data-testid="run">
            {busy === "run" ? <Loader2 size={13} className="animate-spin" /> : <Play size={13} />} Run
          </button>
          <label className="flex items-center gap-1.5 pl-1 text-[12.5px] text-fg-2">
            <Toggle on={saved.active} onChange={(v) => void setActive(v)} label={saved.active ? "Deactivate workflow" : "Activate workflow"} disabled={busy === "active"} />
            <span data-testid="active-label">{saved.active ? "Active" : "Inactive"}</span>
          </label>
          <button onClick={() => void openVersions()} aria-label="Versions" title="Versions" className={btnCls} aria-pressed={drawer === "versions"} data-testid="versions">
            <History size={13} />
          </button>
          <button onClick={() => setDrawer(drawer === "copilot" ? null : "copilot")} className={clsx(btnCls, drawer === "copilot" && "!bg-[var(--accent-soft)]")} aria-pressed={drawer === "copilot"} data-testid="copilot">
            <Bot size={13} /> Copilot
          </button>
        </div>
      </header>

      {(notice || incoming || saved.paused_reason) && (
        <div className="space-y-1.5 px-3 pt-2">
          {saved.paused_reason && <Banner tone="warn">Paused: {saved.paused_reason}. Fix the cause, then activate it again.</Banner>}
          {notice && (
            <Banner tone={notice.tone} onClose={() => setNotice(null)}>
              <div data-testid="notice">{notice.text}</div>
              {notice.issues && <IssueList issues={notice.issues} onPick={(nid) => { setSelected(nid); setTab("canvas"); }} />}
            </Banner>
          )}
          {incoming && (
            <Banner tone="warn" onClose={() => setIncoming(null)}>
              <span>{incoming.id === id ? "Load the copilot's version? Your unsaved edits will be replaced." : `Open "${incoming.name}"?`}</span>{" "}
              <button className="font-semibold underline" onClick={() => (incoming.id === id ? void reloadFromServer() : onOpenOther(incoming.id))}>
                {incoming.id === id ? "Load" : "Open"}
              </button>
            </Banner>
          )}
        </div>
      )}

      <div className="relative min-h-0 flex-1">
        {tab === "canvas" ? (
          <div className="flex h-full min-h-0">
            <div className="relative min-w-0 flex-1">
              <Canvas
                wf={draft}
                types={types.list}
                issues={idx}
                overlay={overlay}
                selected={selected}
                onSelect={setSelected}
                onChange={change}
                onNotice={(text) => setNotice({ tone: "warn", text })}
              />
              {run && (
                <div className="pointer-events-none absolute top-2.5 right-3 z-10" data-testid="overlay-chip">
                  <span className="control pointer-events-auto inline-flex h-7 items-center gap-1.5 rounded-full pr-1 pl-3 text-[12px]">
                    <StatusBadge status={run.status} />
                    <button onClick={() => { setRunSel(run.id); setTab("runs"); }} className="text-fg-2 hover:text-fg">
                      Last run {relTime(run.started_at ?? run.created_at)}
                      {run.duration_ms != null ? ` · ${fmtDuration(run.duration_ms)}` : ""}
                    </button>
                    <button onClick={() => setRun(null)} aria-label="Hide run overlay" className="grid size-5 place-items-center rounded-full text-fg-3 hover:text-fg">
                      <X size={11} />
                    </button>
                  </span>
                </div>
              )}
              {types.error && (
                <div className="absolute inset-x-3 bottom-3 z-10">
                  <Banner tone="danger">Could not load the node catalog: {types.error}</Banner>
                </div>
              )}
            </div>
            {node && (
              <div className="w-[340px] shrink-0 shadow-[inset_.5px_0_0_var(--edge)]" data-testid="node-side">
                <NodePanel
                  key={node.id}
                  wf={draft}
                  node={node}
                  nt={byType[node.type]}
                  issues={idx.byNode[node.id] ?? []}
                  run={run}
                  dirty={dirty}
                  onChange={(patch) => change(updateNode(draft, node.id, patch))}
                  onDelete={() => {
                    change(removeNode(draft, node.id));
                    setSelected(null);
                  }}
                  onConnect={connectAccount}
                  onRefreshTypes={() => void types.refresh()}
                  ensureSaved={save}
                />
              </div>
            )}
          </div>
        ) : (
          <Executions
            workflowId={id}
            types={byType}
            nodeNames={nodeNames}
            runId={runSel}
            focusNode={focusNode}
            refreshKey={runsKey}
            onRunId={setRunSel}
            onOverlay={setRun}
            onOpenNode={(nid) => {
              setSelected(nid);
              setTab("canvas");
            }}
          />
        )}

        {drawer === "versions" && (
          <Drawer title="Versions" onClose={() => setDrawer(null)}>
            <div className="space-y-1 p-2.5" data-testid="versions-drawer">
              {!versions && <Loader2 className="mx-auto mt-6 animate-spin text-fg-2" size={16} />}
              {versions?.map((v) => (
                <div key={v.version} className="flex items-center gap-2 rounded-[12px] bg-[var(--glass-control)] px-3 py-2">
                  <div className="min-w-0 flex-1">
                    <div className="text-[13px] font-medium">
                      Version {v.version}
                      {v.version === saved.version && <span className="ml-1.5 text-[11px] text-[var(--accent-text)]">current</span>}
                    </div>
                    <div className="truncate text-[11.5px] text-fg-2">
                      {v.label || "saved"} · {v.node_count} nodes · {relTime(v.created_at)}
                    </div>
                  </div>
                  {v.version !== saved.version &&
                    (restoreV === v.version ? (
                      <span className="inline-flex gap-1">
                        <button onClick={() => void restore(v.version)} disabled={busy === "restore"} className="h-7 rounded-full bg-[var(--accent)] px-2.5 text-[11.5px] font-semibold text-[var(--on-accent)]" data-testid={`confirm-restore-${v.version}`}>
                          {dirty ? "Discard edits and restore" : "Restore"}
                        </button>
                        <button onClick={() => setRestoreV(null)} className="h-7 rounded-full px-2 text-[11.5px] text-fg-2">
                          Cancel
                        </button>
                      </span>
                    ) : (
                      <button onClick={() => setRestoreV(v.version)} className={clsx(btnCls, "!h-7")} data-testid={`restore-${v.version}`}>
                        Restore
                      </button>
                    ))}
                </div>
              ))}
              {versions && <p className="px-2 pt-2 text-[11.5px] text-fg-3">Restoring saves the old version as a new one, so nothing is lost.</p>}
            </div>
          </Drawer>
        )}
        {drawer === "copilot" && (
          <Drawer title="Copilot" onClose={() => setDrawer(null)} width={400}>
            <div className="h-full" data-testid="copilot-drawer">
              <AgentChat appId="automation" variant="panel" transformSend={copilotCtx} placeholder="Describe a workflow, or ask to change this one" />
            </div>
          </Drawer>
        )}
      </div>
    </div>
  );
}

/* ── app shell ─────────────────────────────────────────────────────────────── */

interface View extends AutomationRequest {
  nonce: number;
}

export default function AutomationApp() {
  const [view, setView] = useState<View | null>(null);
  const nonce = useRef(0);

  useEffect(() => {
    const open = (r: AutomationRequest) => setView({ ...r, nonce: ++nonce.current });
    // a link made before this app mounted is taken after mount (like Settings does). Taking it inside the
    // frame callback keeps it safe when React strict mode runs this effect twice in development.
    const raf = requestAnimationFrame(() => {
      const pending = takePendingAutomation();
      if (pending) open(pending);
    });
    const off = onAutomationRequest(open);
    return () => {
      cancelAnimationFrame(raf);
      off();
    };
  }, []);

  return (
    <Workspace appId="automation" className="ws-automation">
      {view ? (
        <Editor key={`${view.workflow}:${view.nonce}`} id={view.workflow} initialRun={view.run} initialNode={view.node} onBack={() => setView(null)} onOpenOther={(id) => setView({ workflow: id, nonce: ++nonce.current })} />
      ) : (
        <List onOpen={(id) => setView({ workflow: id, nonce: ++nonce.current })} />
      )}
    </Workspace>
  );
}
