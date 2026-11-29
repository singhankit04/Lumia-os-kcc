"use client";

import clsx from "clsx";
import {
  Bell,
  Brain,
  Check,
  ChevronRight,
  CircleDot,
  Clock,
  Code,
  FileText,
  Filter,
  Globe,
  Link2,
  MessageSquare,
  Play,
  RefreshCw,
  Split,
  Webhook,
  X,
  Zap,
  type LucideIcon,
} from "lucide-react";
import { useCallback, useEffect, useState, type ReactNode } from "react";
import { automationApi, type NodeType } from "@/lib/automation/api";
import { indexTypes, statusTone, type RunTone } from "@/lib/automation/graph";

/* Small shared pieces of the Automation workspace: node-type catalog hook, icons, status badge, JSON tree, drawer. */

/* ── node-type catalog (one fetch, shared by every view; refreshed after a connection changes) ─────────── */

let cache: NodeType[] | null = null;
let inflight: Promise<void> | null = null;
let loadError: string | null = null;
const subs = new Set<() => void>();
const notify = () => subs.forEach((f) => f());

function load(force = false): Promise<void> {
  if (cache && !force) return Promise.resolve();
  inflight ??= automationApi
    .nodeTypes()
    .then((r) => {
      cache = r.node_types;
      loadError = null;
    })
    .catch((e: unknown) => {
      loadError = e instanceof Error ? e.message : "Could not load node types";
    })
    .finally(() => {
      inflight = null;
      notify();
    });
  return inflight;
}

export function useNodeTypes() {
  const [, bump] = useState(0);
  useEffect(() => {
    const f = () => bump((n) => n + 1);
    subs.add(f);
    void load();
    return () => {
      subs.delete(f);
    };
  }, []);
  const refresh = useCallback(() => load(true), []);
  const list = cache ?? [];
  return { list, byType: indexTypes(list), loading: !cache && !loadError, error: loadError, refresh };
}

/* ── icons and colour ─────────────────────────────────────────────────────── */

const ICONS: Record<string, LucideIcon> = {
  play: Play,
  clock: Clock,
  webhook: Webhook,
  form: FileText,
  link: Link2,
  refresh: RefreshCw,
  split: Split,
  filter: Filter,
  dot: CircleDot,
  globe: Globe,
  code: Code,
  check: Check,
  message: MessageSquare,
  bell: Bell,
  brain: Brain,
  ai: Brain,
  http: Globe,
  human: Check,
  lumia: Zap,
  triggers: Play,
  logic: Split,
  data: FileText,
};

export function NodeIcon({ icon, size = 15 }: { icon?: string; size?: number }) {
  const I = ICONS[(icon ?? "").toLowerCase()] ?? Zap;
  return <I size={size} strokeWidth={1.8} />;
}

const GROUP_HUE: Record<string, number> = { Triggers: 80, Logic: 250, Data: 160, AI: 300, Human: 350, Lumia: 50, Code: 210, HTTP: 190 };
export function groupColor(group: string): string {
  const h = GROUP_HUE[group] ?? (Array.from(group).reduce((a, c) => a + c.charCodeAt(0), 0) % 360);
  return `oklch(0.72 0.13 ${h})`;
}

/* ── status ───────────────────────────────────────────────────────────────── */

export const TONE_CLASS: Record<RunTone, string> = {
  ok: "text-[var(--ok)] bg-[color-mix(in_oklch,var(--ok)_16%,transparent)]",
  danger: "text-[var(--danger)] bg-[color-mix(in_oklch,var(--danger)_16%,transparent)]",
  warn: "text-[var(--accent-text)] bg-[var(--accent-soft)]",
  run: "text-[oklch(0.76_0.12_235)] bg-[oklch(0.76_0.12_235/0.16)]",
  muted: "text-fg-2 bg-[var(--glass-control)]",
};

export function StatusBadge({ status, className }: { status: string; className?: string }) {
  const tone = statusTone(status);
  return (
    <span className={clsx("inline-flex h-[20px] items-center gap-1 rounded-full px-2 text-[11px] font-medium capitalize", TONE_CLASS[tone], className)}>
      {tone === "run" && <span className="size-1.5 animate-pulse rounded-full bg-current" />}
      {status}
    </span>
  );
}

/* ── controls ─────────────────────────────────────────────────────────────── */

export function Toggle({ on, onChange, label, disabled }: { on: boolean; onChange: (v: boolean) => void; label: string; disabled?: boolean }) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={on}
      aria-label={label}
      title={label}
      disabled={disabled}
      onClick={() => onChange(!on)}
      className={clsx("relative h-[20px] w-[34px] shrink-0 rounded-full transition-colors disabled:opacity-40", on ? "bg-[var(--accent)]" : "bg-[var(--glass-control-hover)]")}
    >
      <span className={clsx("absolute top-[2px] size-4 rounded-full bg-white shadow transition-[left]", on ? "left-[16px]" : "left-[2px]")} />
    </button>
  );
}

export function Banner({ tone = "warn", children, onClose }: { tone?: "warn" | "danger" | "ok"; children: ReactNode; onClose?: () => void }) {
  return (
    <div
      role={tone === "danger" ? "alert" : "status"}
      className={clsx("flex items-start gap-2 rounded-[12px] px-3 py-2 text-[12.5px] leading-snug", TONE_CLASS[tone === "ok" ? "ok" : tone === "danger" ? "danger" : "warn"])}
    >
      <div className="min-w-0 flex-1">{children}</div>
      {onClose && (
        <button onClick={onClose} aria-label="Dismiss" className="shrink-0 opacity-70 hover:opacity-100">
          <X size={14} />
        </button>
      )}
    </div>
  );
}

export const inputCls =
  "h-8 w-full min-w-0 rounded-[10px] bg-[var(--glass-control)] px-2.5 text-[13px] text-fg shadow-[inset_0_0_0_.5px_var(--edge)] outline-none placeholder:text-fg-3 focus:shadow-[inset_0_0_0_1px_var(--accent)]";
export const areaCls =
  "w-full min-w-0 resize-y rounded-[10px] bg-[var(--glass-control)] px-2.5 py-1.5 text-[13px] leading-snug text-fg shadow-[inset_0_0_0_.5px_var(--edge)] outline-none placeholder:text-fg-3 focus:shadow-[inset_0_0_0_1px_var(--accent)]";
export const btnCls = "control inline-flex h-8 shrink-0 items-center justify-center gap-1.5 rounded-full px-3 text-[12.5px] font-medium disabled:opacity-45";
export const btnPrimary = "btn-primary inline-flex h-8 shrink-0 items-center justify-center gap-1.5 rounded-full px-3.5 text-[12.5px] font-semibold disabled:opacity-50";

/** A right-side panel inside the workspace (versions, copilot). Not a modal: the canvas stays usable. */
export function Drawer({ title, onClose, children, width = 380, actions }: { title: string; onClose: () => void; children: ReactNode; width?: number; actions?: ReactNode }) {
  return (
    <aside
      aria-label={title}
      className="absolute inset-y-0 right-0 z-20 flex max-w-full flex-col bg-[var(--glass-pop)] shadow-[inset_.5px_0_0_var(--edge),-18px_0_40px_-20px_rgb(0_0_0/0.5)] backdrop-blur-xl"
      style={{ width }}
    >
      <header className="flex h-11 shrink-0 items-center gap-2 px-3.5">
        <h2 className="min-w-0 flex-1 truncate text-[13.5px] font-semibold">{title}</h2>
        {actions}
        <button onClick={onClose} aria-label={`Close ${title}`} className="grid size-7 place-items-center rounded-full text-fg-2 hover:bg-[var(--glass-control)] hover:text-fg">
          <X size={15} />
        </button>
      </header>
      <div className="min-h-0 flex-1 overflow-y-auto">{children}</div>
    </aside>
  );
}

/* ── JSON tree (collapsible, used for node input and output) ──────────────── */

function Leaf({ v }: { v: unknown }) {
  if (v === null) return <span className="text-fg-3">null</span>;
  if (typeof v === "string") return <span className="break-all text-[oklch(0.78_0.1_150)]">&quot;{v.length > 600 ? `${v.slice(0, 600)}…` : v}&quot;</span>;
  if (typeof v === "number") return <span className="text-[oklch(0.8_0.1_60)]">{String(v)}</span>;
  if (typeof v === "boolean") return <span className="text-[oklch(0.78_0.1_300)]">{String(v)}</span>;
  return <span>{String(v)}</span>;
}

function JNode({ k, v, depth }: { k?: string; v: unknown; depth: number }) {
  const [open, setOpen] = useState(depth < 2);
  const isArr = Array.isArray(v);
  const isObj = v !== null && typeof v === "object";
  const label = k !== undefined && <span className="text-fg-2">{k}: </span>;
  if (!isObj) {
    return (
      <div className="py-px pl-4">
        {label}
        <Leaf v={v} />
      </div>
    );
  }
  const entries = isArr ? (v as unknown[]).map((x, i) => [String(i), x] as const) : Object.entries(v as object);
  return (
    <div>
      <button type="button" onClick={() => setOpen(!open)} className="flex items-center gap-0.5 py-px text-left hover:text-fg" aria-expanded={open}>
        <ChevronRight size={12} className={clsx("shrink-0 transition-transform", open && "rotate-90")} />
        {label}
        <span className="text-fg-3">{isArr ? `[${entries.length}]` : `{${entries.length}}`}</span>
      </button>
      {open && (
        <div className="ml-[5px] border-l border-[var(--edge)] pl-2.5">
          {entries.map(([ek, ev]) => (
            <JNode key={ek} k={ek} v={ev} depth={depth + 1} />
          ))}
        </div>
      )}
    </div>
  );
}

export function JsonTree({ value, empty = "No data" }: { value: unknown; empty?: string }) {
  if (value === undefined || value === null || (Array.isArray(value) && value.length === 0)) return <p className="px-1 text-[12px] text-fg-3">{empty}</p>;
  return (
    <div className="max-h-[320px] overflow-auto rounded-[10px] bg-[rgb(0_0_0/0.22)] p-2 font-mono text-[11.5px] leading-[1.5] text-fg">
      <JNode v={value} depth={0} />
    </div>
  );
}

export function Section({ title, children, aside }: { title: string; children: ReactNode; aside?: ReactNode }) {
  return (
    <section className="px-3.5 py-3">
      <div className="mb-2 flex items-center gap-2">
        <h3 className="flex-1 text-[11px] font-semibold tracking-wide text-fg-2 uppercase">{title}</h3>
        {aside}
      </div>
      {children}
    </section>
  );
}
