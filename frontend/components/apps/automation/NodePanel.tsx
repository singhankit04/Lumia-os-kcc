"use client";

import clsx from "clsx";
import { AlertTriangle, CircleAlert, Copy, ExternalLink, FlaskConical, Loader2, Plus, RefreshCw, Trash2, Variable } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { automationApi, type Issue, type NodeType, type OnError, type Run, type TestNodeResult, type WfNode, type Workflow } from "@/lib/automation/api";
import { buildCron, formatFire, isValidTimezone, schedulePreview } from "@/lib/automation/cron";
import {
  blankFor,
  cleanParams,
  expressionVars,
  fieldsFromSchema,
  formatLoose,
  hasExpression,
  hookOf,
  issuesByField,
  itemJson,
  parseLoose,
  portItems,
  previewContext,
  webhookRecipe,
  type Field,
} from "@/lib/automation/graph";
import type { SchemaProp } from "@/lib/automation/api";
import { areaCls, btnCls, btnPrimary, groupColor, inputCls, JsonTree, NodeIcon, Section, Toggle, TONE_CLASS } from "./parts";

/* The node panel: a form generated from the node type's JSON schema, an expression editor with live preview,
   the connection picker, trigger helpers (cron builder, webhook URL), retry/timeout/error settings, pinned data
   and "Test node". It edits a WfNode through `onChange(patch)`; the parent owns saving. */

async function copy(text: string) {
  try {
    await navigator.clipboard.writeText(text);
  } catch {
    /* clipboard blocked: the text stays selectable on screen */
  }
}

interface FormCtx {
  wf: Workflow;
  nodeId: string;
  run: Run | null;
  readOnly: boolean;
}

/* ── expression-capable text field ─────────────────────────────────────────── */

function ExprField({ value, onChange, ctx, multiline, placeholder, mono, label }: { value: string; onChange: (v: string) => void; ctx: FormCtx; multiline?: boolean; placeholder?: string; mono?: boolean; label: string }) {
  const ref = useRef<HTMLTextAreaElement | HTMLInputElement>(null);
  const [menu, setMenu] = useState(false);
  const [prev, setPrev] = useState<{ ok: boolean; text: string } | null>(null);
  const expr = hasExpression(value);
  const vars = useMemo(() => expressionVars(ctx.wf, ctx.nodeId), [ctx.wf, ctx.nodeId]);

  useEffect(() => {
    if (!expr) return;
    let live = true;
    const t = window.setTimeout(() => {
      automationApi
        .preview(value, previewContext(ctx.wf, ctx.nodeId, ctx.run))
        .then((r) => live && setPrev({ ok: r.ok, text: r.ok ? (typeof r.value === "string" ? r.value : JSON.stringify(r.value)) : String(r.error ?? "error") }))
        .catch((e: unknown) => live && setPrev({ ok: false, text: e instanceof Error ? e.message : "preview failed" }));
    }, 350);
    return () => {
      live = false;
      window.clearTimeout(t);
    };
  }, [value, expr, ctx.wf, ctx.nodeId, ctx.run]);

  const insert = (snippet: string) => {
    const el = ref.current;
    const start = el?.selectionStart ?? value.length;
    const end = el?.selectionEnd ?? value.length;
    const next = value.slice(0, start) + snippet + value.slice(end);
    onChange(next);
    setMenu(false);
    requestAnimationFrame(() => {
      if (!el) return;
      el.focus();
      const caret = snippet.indexOf(". }}") >= 0 ? start + snippet.indexOf(". }}") + 1 : start + snippet.length;
      el.setSelectionRange(caret, caret);
    });
  };

  const common = {
    value,
    placeholder,
    disabled: ctx.readOnly,
    "aria-label": label,
    onChange: (e: { target: { value: string } }) => onChange(e.target.value),
    onKeyDown: (e: React.KeyboardEvent) => {
      if (e.key === "{" && !ctx.readOnly) setMenu(false);
    },
  };
  return (
    <div className="relative">
      <div className="flex items-start gap-1">
        {multiline ? (
          <textarea ref={ref as React.RefObject<HTMLTextAreaElement>} rows={Math.min(8, Math.max(3, value.split("\n").length))} className={clsx(areaCls, mono && "font-mono text-[12px]", expr && "text-[var(--accent-text)]")} {...common} />
        ) : (
          <input ref={ref as React.RefObject<HTMLInputElement>} className={clsx(inputCls, mono && "font-mono text-[12px]", expr && "text-[var(--accent-text)]")} {...common} />
        )}
        {!ctx.readOnly && (
          <button type="button" onClick={() => setMenu(!menu)} aria-label="Insert a variable" title="Insert a variable or expression" className="control grid size-8 shrink-0 place-items-center rounded-[10px] text-fg-2" aria-expanded={menu}>
            <Variable size={14} />
          </button>
        )}
      </div>
      {menu && (
        <div className="absolute right-0 z-30 mt-1 max-h-56 w-[260px] overflow-y-auto rounded-[12px] bg-[var(--glass-pop)] p-1 shadow-[var(--shadow-pop),inset_0_0_0_.5px_var(--edge)] backdrop-blur-xl">
          {vars.map((v) => (
            <button key={v.label} type="button" onClick={() => insert(v.insert)} className="flex w-full flex-col rounded-[8px] px-2 py-1 text-left hover:bg-[var(--glass-control)]">
              <span className="font-mono text-[12px]">{v.label}</span>
              <span className="text-[10.5px] text-fg-3">{v.hint}</span>
            </button>
          ))}
        </div>
      )}
      {expr && prev && (
        <div data-testid="expr-preview" className={clsx("mt-1 rounded-[8px] px-2 py-1 font-mono text-[11.5px] break-words whitespace-pre-wrap", prev.ok ? "bg-[rgb(0_0_0/0.22)] text-fg-2" : TONE_CLASS.danger)}>
          {prev.ok ? <><span className="text-fg-3">= </span>{prev.text.length > 400 ? `${prev.text.slice(0, 400)}…` : prev.text}</> : prev.text}
        </div>
      )}
    </div>
  );
}

/* ── schema-driven fields ──────────────────────────────────────────────────── */

function LooseField({ value, onChange, ctx, label }: { value: unknown; onChange: (v: unknown) => void; ctx: FormCtx; label: string }) {
  const [text, setText] = useState(() => formatLoose(value));
  return (
    <textarea
      rows={Math.min(8, Math.max(2, text.split("\n").length))}
      value={text}
      disabled={ctx.readOnly}
      aria-label={label}
      placeholder="JSON, text or {{ expression }}"
      onChange={(e) => {
        setText(e.target.value);
        onChange(parseLoose(e.target.value));
      }}
      className={clsx(areaCls, "font-mono text-[12px]")}
    />
  );
}

function FieldEditor({ field, value, onChange, ctx, depth = 0 }: { field: Field; value: unknown; onChange: (v: unknown) => void; ctx: FormCtx; depth?: number }) {
  const { kind, schema } = field;
  switch (kind) {
    case "boolean":
      return <Toggle on={value === true || (value === undefined && field.default === true)} onChange={onChange} label={field.label} disabled={ctx.readOnly} />;
    case "enum":
      return (
        <select value={value === undefined ? "" : String(value)} disabled={ctx.readOnly} aria-label={field.label} onChange={(e) => onChange(e.target.value === "" ? undefined : coerceEnum(schema, e.target.value))} className={inputCls}>
          {!field.required && field.default === undefined && <option value="">Not set</option>}
          {field.options.map((o) => (
            <option key={o} value={o}>
              {o}
            </option>
          ))}
        </select>
      );
    case "number":
      return (
        <input
          type="number"
          value={value === undefined || value === null ? "" : String(value)}
          placeholder={field.default !== undefined ? String(field.default) : undefined}
          min={typeof schema.minimum === "number" ? schema.minimum : undefined}
          max={typeof schema.maximum === "number" ? schema.maximum : undefined}
          disabled={ctx.readOnly}
          aria-label={field.label}
          onChange={(e) => onChange(e.target.value === "" ? undefined : Number(e.target.value))}
          className={inputCls}
        />
      );
    case "code":
      return <ExprField value={typeof value === "string" ? value : ""} onChange={onChange} ctx={ctx} multiline mono label={field.label} placeholder="return items" />;
    case "text":
      return <ExprField value={typeof value === "string" ? value : value === undefined ? "" : JSON.stringify(value)} onChange={onChange} ctx={ctx} multiline label={field.label} />;
    case "string":
      return <ExprField value={typeof value === "string" ? value : value === undefined ? "" : String(value)} onChange={onChange} ctx={ctx} label={field.label} placeholder={field.default !== undefined ? String(field.default) : undefined} />;
    case "object": {
      const obj = value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
      return (
        <div className="space-y-2 rounded-[10px] bg-[rgb(0_0_0/0.14)] p-2">
          <Fields schema={schema} values={obj} onChange={(next) => onChange(next)} ctx={ctx} depth={depth + 1} />
        </div>
      );
    }
    case "array": {
      const rows = Array.isArray(value) ? value : [];
      const item = schema.items;
      const itemFields = item && item.properties && Object.keys(item.properties).length ? fieldsFromSchema(item) : null;
      return (
        <div className="space-y-1.5">
          {rows.map((row, i) => (
            <div key={i} className="flex items-start gap-1.5 rounded-[10px] bg-[rgb(0_0_0/0.14)] p-2">
              <div className="min-w-0 flex-1 space-y-2">
                {itemFields ? (
                  <Fields schema={item!} values={(row && typeof row === "object" ? row : {}) as Record<string, unknown>} onChange={(next) => onChange(rows.map((r, j) => (j === i ? next : r)))} ctx={ctx} depth={depth + 1} />
                ) : (
                  <FieldEditor field={{ ...field, kind: item && item.type === "object" ? "json" : item?.type === "integer" || item?.type === "number" ? "number" : "string", label: `${field.label} ${i + 1}`, schema: item ?? {} }} value={row} onChange={(v) => onChange(rows.map((r, j) => (j === i ? v : r)))} ctx={ctx} depth={depth + 1} />
                )}
              </div>
              {!ctx.readOnly && (
                <button type="button" aria-label={`Remove ${field.label} ${i + 1}`} onClick={() => onChange(rows.filter((_, j) => j !== i))} className="grid size-7 shrink-0 place-items-center rounded-full text-fg-3 hover:text-[var(--danger)]">
                  <Trash2 size={13} />
                </button>
              )}
            </div>
          ))}
          {!ctx.readOnly && (
            <button type="button" onClick={() => onChange([...rows, blankFor(item)])} className={clsx(btnCls, "h-7")}>
              <Plus size={12} /> Add {field.label.toLowerCase().replace(/s$/, "")}
            </button>
          )}
        </div>
      );
    }
    default:
      return <LooseField value={value} onChange={onChange} ctx={ctx} label={field.label} />;
  }
}

function coerceEnum(schema: SchemaProp, raw: string): unknown {
  const hit = (schema.enum ?? []).find((o) => String(o) === raw);
  return hit === undefined ? raw : hit;
}

function Fields({ schema, values, onChange, ctx, hide, issues, depth = 0 }: { schema: SchemaProp | { properties?: Record<string, SchemaProp>; required?: string[] }; values: Record<string, unknown>; onChange: (next: Record<string, unknown>) => void; ctx: FormCtx; hide?: Set<string>; issues?: Record<string, Issue[]>; depth?: number }) {
  const fields = useMemo(() => fieldsFromSchema(schema as SchemaProp), [schema]);
  return (
    <>
      {fields
        .filter((f) => !hide?.has(f.key))
        .map((f) => {
          const errs = issues?.[f.key];
          return (
            <div key={f.key} data-field={f.key}>
              <label className="mb-1 flex items-center gap-1 text-[12px] font-medium">
                {f.label}
                {f.required && <span className="text-[var(--accent-text)]" title="Required">*</span>}
              </label>
              <FieldEditor field={f} value={values[f.key]} onChange={(v) => onChange(depth === 0 ? cleanParams({ ...values, [f.key]: v }) : { ...values, [f.key]: v })} ctx={ctx} depth={depth} />
              {f.description && <p className="mt-1 text-[11px] leading-snug text-fg-3">{f.description}</p>}
              {errs?.map((i, k) => (
                <p key={k} className={clsx("mt-1 text-[11.5px] leading-snug", i.level === "warning" ? "text-fg-2" : "text-[var(--danger)]")}>
                  {i.message}
                  {i.hint ? ` ${i.hint}` : ""}
                </p>
              ))}
            </div>
          );
        })}
    </>
  );
}

/* ── trigger helpers ───────────────────────────────────────────────────────── */

const ZONES: string[] = (() => {
  try {
    return (Intl as unknown as { supportedValuesOf?: (k: string) => string[] }).supportedValuesOf?.("timeZone") ?? [];
  } catch {
    return [];
  }
})();
const DAYS = ["S", "M", "T", "W", "T", "F", "S"];
const SCHEDULE_KEYS = new Set(["mode", "cron", "every", "unit", "at", "timezone"]);

function ScheduleHelper({ node, wf, onParams, readOnly }: { node: WfNode; wf: Workflow; onParams: (p: Record<string, unknown>) => void; readOnly: boolean }) {
  const p = node.params as { mode?: string; cron?: string; every?: number; unit?: string; at?: string; timezone?: string };
  const mode = p.mode || "cron";
  const tz = p.timezone || wf.timezone || "UTC";
  const [kind, setKind] = useState<"everyMinutes" | "hourly" | "daily" | "weekly" | "monthly">("daily");
  const [b, setB] = useState({ every: 15, minute: 0, hour: 8, days: [] as number[], dom: 1 });
  const set = (patch: Record<string, unknown>) => onParams(cleanParams({ ...node.params, ...patch }));
  const preview = useMemo(() => schedulePreview(p, wf.timezone), [p, wf.timezone]);
  const zones = ZONES;
  const apply = (next: typeof b, k = kind) => {
    setB(next);
    set({ mode: "cron", cron: buildCron(k, next) });
  };
  return (
    <div className="space-y-2.5" data-testid="schedule-helper">
      <div>
        <label className="mb-1 block text-[12px] font-medium">Repeat</label>
        <select value={mode} disabled={readOnly} onChange={(e) => set({ mode: e.target.value })} aria-label="Schedule mode" className={inputCls}>
          <option value="cron">On a cron schedule</option>
          <option value="interval">Every N minutes, hours or days</option>
          <option value="once">Once, at a date and time</option>
        </select>
      </div>
      {mode === "cron" && (
        <>
          <div className="flex flex-wrap items-center gap-1.5 text-[12px]">
            <select value={kind} disabled={readOnly} onChange={(e) => { const k = e.target.value as typeof kind; setKind(k); apply(b, k); }} aria-label="Builder" className={clsx(inputCls, "!w-auto")}>
              <option value="everyMinutes">Every N minutes</option>
              <option value="hourly">Hourly</option>
              <option value="daily">Daily</option>
              <option value="weekly">Weekly</option>
              <option value="monthly">Monthly</option>
            </select>
            {kind === "everyMinutes" && <input type="number" min={1} max={59} value={b.every} disabled={readOnly} aria-label="Every N minutes" onChange={(e) => apply({ ...b, every: Number(e.target.value) })} className={clsx(inputCls, "!w-16")} />}
            {kind === "monthly" && <><span className="text-fg-2">on day</span><input type="number" min={1} max={31} value={b.dom} disabled={readOnly} aria-label="Day of month" onChange={(e) => apply({ ...b, dom: Number(e.target.value) })} className={clsx(inputCls, "!w-16")} /></>}
            {(kind === "daily" || kind === "weekly" || kind === "monthly") && (
              <>
                <span className="text-fg-2">at</span>
                <input type="number" min={0} max={23} value={b.hour} disabled={readOnly} aria-label="Hour" onChange={(e) => apply({ ...b, hour: Number(e.target.value) })} className={clsx(inputCls, "!w-14")} />
                <span>:</span>
                <input type="number" min={0} max={59} value={b.minute} disabled={readOnly} aria-label="Minute" onChange={(e) => apply({ ...b, minute: Number(e.target.value) })} className={clsx(inputCls, "!w-14")} />
              </>
            )}
            {kind === "hourly" && <><span className="text-fg-2">at minute</span><input type="number" min={0} max={59} value={b.minute} disabled={readOnly} aria-label="Minute" onChange={(e) => apply({ ...b, minute: Number(e.target.value) })} className={clsx(inputCls, "!w-14")} /></>}
          </div>
          {(kind === "daily" || kind === "weekly") && (
            <div className="flex gap-1" role="group" aria-label="Days of the week">
              {DAYS.map((d, i) => (
                <button key={i} type="button" disabled={readOnly} aria-pressed={b.days.includes(i)} aria-label={["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"][i]} onClick={() => apply({ ...b, days: b.days.includes(i) ? b.days.filter((x) => x !== i) : [...b.days, i] })} className={clsx("size-7 rounded-full text-[11.5px] font-medium", b.days.includes(i) ? "bg-[var(--accent)] text-[var(--on-accent)]" : "bg-[var(--glass-control)] text-fg-2")}>
                  {d}
                </button>
              ))}
            </div>
          )}
          <div>
            <label className="mb-1 block text-[12px] font-medium">Cron expression</label>
            <input value={p.cron ?? ""} disabled={readOnly} onChange={(e) => set({ cron: e.target.value })} placeholder="0 8 * * 1-5" aria-label="Cron expression" className={clsx(inputCls, "font-mono")} />
          </div>
        </>
      )}
      {mode === "interval" && (
        <div className="flex items-center gap-1.5">
          <span className="text-[12px] text-fg-2">Every</span>
          <input type="number" min={1} value={p.every ?? ""} disabled={readOnly} aria-label="Every" onChange={(e) => set({ every: e.target.value === "" ? undefined : Number(e.target.value) })} className={clsx(inputCls, "!w-20")} />
          <select value={p.unit || "minutes"} disabled={readOnly} aria-label="Unit" onChange={(e) => set({ unit: e.target.value })} className={clsx(inputCls, "!w-auto")}>
            <option value="minutes">minutes</option>
            <option value="hours">hours</option>
            <option value="days">days</option>
          </select>
        </div>
      )}
      {mode === "once" && (
        <div>
          <label className="mb-1 block text-[12px] font-medium">Run at</label>
          <input type="datetime-local" value={(p.at ?? "").slice(0, 16)} disabled={readOnly} aria-label="Run at" onChange={(e) => set({ at: e.target.value ? `${e.target.value}:00` : undefined })} className={inputCls} />
        </div>
      )}
      <div>
        <label className="mb-1 block text-[12px] font-medium">Time zone</label>
        <input list="lumia-zones" value={p.timezone ?? ""} disabled={readOnly} onChange={(e) => set({ timezone: e.target.value })} placeholder={wf.timezone} aria-label="Time zone" className={clsx(inputCls, p.timezone && !isValidTimezone(p.timezone) && "!shadow-[inset_0_0_0_1px_var(--danger)]")} />
        <datalist id="lumia-zones">
          {zones.map((z) => (
            <option key={z} value={z} />
          ))}
        </datalist>
        <p className="mt-1 text-[11px] text-fg-3">Empty uses the workflow time zone ({wf.timezone}).</p>
      </div>
      <div data-testid="cron-preview" className="rounded-[10px] bg-[rgb(0_0_0/0.18)] p-2">
        <div className="mb-1 text-[11px] font-semibold tracking-wide text-fg-2 uppercase">Next runs ({tz})</div>
        {preview.error && <p className="text-[12px] text-[var(--danger)]">{preview.error}</p>}
        <ul className="space-y-0.5 text-[12px]">
          {preview.fires.map((d) => (
            <li key={d.getTime()} className="font-mono">
              {formatFire(d, tz)}
            </li>
          ))}
        </ul>
      </div>
    </div>
  );
}

function HookHelper({ node, wf, kind }: { node: WfNode; wf: Workflow; kind: "webhook" | "form" }) {
  const hook = hookOf(wf, node.id);
  const recipe = hook ? webhookRecipe(hook) : "";
  return (
    <div className="space-y-2" data-testid="hook-helper">
      {!hook ? (
        <p className="text-[12px] leading-snug text-fg-2">The {kind === "form" ? "form" : "webhook"} URL is created when you activate the workflow. It is secret: anyone with it can start a run.</p>
      ) : (
        <>
          <div className="flex items-center gap-1.5">
            <input readOnly value={hook.url} aria-label={kind === "form" ? "Form URL" : "Webhook URL"} onFocus={(e) => e.currentTarget.select()} className={clsx(inputCls, "font-mono text-[11.5px]")} />
            <button type="button" onClick={() => void copy(hook.url)} aria-label="Copy URL" title="Copy URL" className="control grid size-8 shrink-0 place-items-center rounded-full">
              <Copy size={13} />
            </button>
          </div>
          {kind === "webhook" && (
            <div className="relative">
              <pre className="max-h-48 overflow-auto rounded-[10px] bg-[rgb(0_0_0/0.25)] p-2 pr-8 font-mono text-[11px] leading-snug whitespace-pre-wrap text-fg-2">{recipe}</pre>
              <button type="button" onClick={() => void copy(recipe)} aria-label="Copy command" title="Copy command" className="absolute top-1.5 right-1.5 grid size-6 place-items-center rounded-full text-fg-2 hover:text-fg">
                <Copy size={12} />
              </button>
            </div>
          )}
          {hook.hmac && <p className="text-[11px] leading-snug text-fg-3">Requests must be signed: {hook.signature}. Requests older than 5 minutes are rejected.</p>}
        </>
      )}
    </div>
  );
}

/* ── connection picker ─────────────────────────────────────────────────────── */

function ConnectionPicker({ nt, node, onChange, onConnect, onRefresh, readOnly, errors }: { nt: NodeType; node: WfNode; onChange: (c: Record<string, string>) => void; onConnect: (connector: string) => void; onRefresh: () => void; readOnly: boolean; errors: Issue[] }) {
  const cred = nt.credentials!;
  const current = node.credentials?.[cred.connector] ?? "";
  const conns = nt.connections ?? [];
  const selected = conns.find((c) => c.id === current);
  const optional = !cred.required && conns.length === 0;
  const bad = !optional && (!selected || selected.status !== "active");
  return (
    <div className="space-y-1.5" data-testid="connection-picker">
      <div className="flex items-center gap-1.5">
        <select value={current} disabled={readOnly} aria-label={`${cred.connector} account`} onChange={(e) => onChange(e.target.value ? { ...node.credentials, [cred.connector]: e.target.value } : {})} className={inputCls}>
          <option value="">{conns.length ? "Choose an account" : "No account connected"}</option>
          {conns.map((c) => (
            <option key={c.id} value={c.id}>
              {c.label || c.id} ({c.status})
            </option>
          ))}
        </select>
        <button type="button" onClick={onRefresh} aria-label="Refresh accounts" title="Refresh accounts" className="control grid size-8 shrink-0 place-items-center rounded-full">
          <RefreshCw size={13} />
        </button>
      </div>
      {selected && <span className={clsx("inline-flex h-[20px] items-center rounded-full px-2 text-[11px] font-medium", selected.status === "active" ? TONE_CLASS.ok : TONE_CLASS.warn)}>{selected.status === "active" ? "Connected" : selected.status.replace(/_/g, " ")}</span>}
      {optional && <p className="text-[11.5px] text-fg-3">An account is optional for this node.</p>}
      {(bad || (conns.length === 0 && !optional)) && (
        <button type="button" onClick={() => onConnect(cred.connector)} className={clsx(btnPrimary, "!h-7")} data-testid="connect-button">
          <ExternalLink size={12} /> {selected ? "Reconnect" : "Connect"} {cred.connector}
        </button>
      )}
      {errors.map((i, k) => (
        <p key={k} className="text-[11.5px] text-[var(--danger)]">
          {i.message}
        </p>
      ))}
    </div>
  );
}

/* ── test node ─────────────────────────────────────────────────────────────── */

function TestBox({ wf, node, nt, run, dirty, ensureSaved, readOnly }: { wf: Workflow; node: WfNode; nt: NodeType | undefined; run: Run | null; dirty: boolean; ensureSaved: () => Promise<boolean>; readOnly: boolean }) {
  const [busy, setBusy] = useState(false);
  const [res, setRes] = useState<TestNodeResult | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [input, setInput] = useState("");
  const [writes, setWrites] = useState(false);
  const writesNode = !!nt && nt.risk !== "read";
  const step = run?.steps?.find((s) => s.node_id === node.id);
  const bad = input.trim() ? !validItems(input) : false;

  const go = async () => {
    setBusy(true);
    setErr(null);
    setRes(null);
    try {
      if (dirty && !(await ensureSaved())) return;
      const pinned = input.trim() ? (JSON.parse(input) as unknown[]) : undefined;
      setRes(await automationApi.testNode(wf.id, { node_id: node.id, ...(pinned ? { pinned } : {}), allow_writes: !writesNode || writes }));
    } catch (e) {
      setErr(e instanceof Error ? e.message : "Test failed");
    } finally {
      setBusy(false);
    }
  };

  const inputItems = input.trim() && !bad ? (JSON.parse(input) as unknown[]) : step ? portItems(step.input) : [];
  return (
    <div className="space-y-2" data-testid="test-box">
      <details>
        <summary className="cursor-pointer text-[12px] text-fg-2 hover:text-fg">Test input (optional)</summary>
        <textarea value={input} onChange={(e) => setInput(e.target.value)} rows={3} placeholder='[{"json": {"name": "Ada"}}] or [{"name": "Ada"}]' aria-label="Test input" className={clsx(areaCls, "mt-1.5 font-mono text-[12px]", bad && "!shadow-[inset_0_0_0_1px_var(--danger)]")} />
        <p className="mt-1 text-[11px] text-fg-3">Empty uses the output of the previous steps from the last run, or a sample.</p>
      </details>
      {writesNode && (
        <label className="flex items-center gap-2 text-[12px] text-fg-2">
          <Toggle on={writes} onChange={setWrites} label="Allow this test to change data" />
          This node changes data ({nt?.risk}). Allow it in the test.
        </label>
      )}
      <button type="button" onClick={() => void go()} disabled={busy || bad || readOnly || (writesNode && !writes)} className={btnPrimary} data-testid="test-node">
        {busy ? <Loader2 size={13} className="animate-spin" /> : <FlaskConical size={13} />} Test node
      </button>
      {dirty && <p className="text-[11px] text-fg-3">Unsaved changes are saved first.</p>}
      {err && <p className="text-[12px] text-[var(--danger)]">{err}</p>}
      {res && (
        <div className="space-y-2" data-testid="test-result">
          <div className="flex flex-wrap items-center gap-1.5 text-[12px]">
            <span className={clsx("rounded-full px-2 py-px font-medium", res.status === "success" ? TONE_CLASS.ok : TONE_CLASS.danger)}>{res.status}</span>
            {res.input_source && <span className="text-fg-2">input: {res.input_source} ({res.input_count ?? 0})</span>}
            {res.duration_ms != null && <span className="text-fg-3">{res.duration_ms} ms</span>}
          </div>
          {res.reason && <p className="text-[12px] text-fg-2">{res.reason}</p>}
          {res.error && <p className="text-[12px] text-[var(--danger)]">{res.error.kind ? `${res.error.kind}: ` : ""}{res.error.message}</p>}
          <div>
            <div className="mb-1 text-[11px] font-semibold tracking-wide text-fg-2 uppercase">Input</div>
            <JsonTree value={inputItems.map(itemJson)} empty="Input comes from the previous steps' last run" />
          </div>
          <div>
            <div className="mb-1 text-[11px] font-semibold tracking-wide text-fg-2 uppercase">Output {res.ports && res.ports.length > 1 ? "(by port)" : ""}</div>
            <JsonTree value={res.ports && res.ports.length > 1 ? res.ports.map((p) => p.map(itemJson)) : (res.output ?? []).map(itemJson)} empty="No output items" />
          </div>
          {res.logs && res.logs.length > 0 && <JsonTree value={res.logs} />}
        </div>
      )}
    </div>
  );
}

function validItems(text: string): boolean {
  try {
    return Array.isArray(JSON.parse(text));
  } catch {
    return false;
  }
}

/* ── pinned data ───────────────────────────────────────────────────────────── */

function PinnedBox({ node, run, onChange, readOnly }: { node: WfNode; run: Run | null; onChange: (p: unknown[] | undefined) => void; readOnly: boolean }) {
  const [text, setText] = useState(() => (node.pinned ? JSON.stringify(node.pinned, null, 2) : ""));
  const [bad, setBad] = useState(false);
  const last = run?.steps?.find((s) => s.node_id === node.id && s.status === "success");
  const commit = (t: string) => {
    setText(t);
    if (!t.trim()) {
      setBad(false);
      onChange(undefined);
      return;
    }
    try {
      const v = JSON.parse(t);
      if (!Array.isArray(v)) throw new Error("not a list");
      setBad(false);
      onChange(v);
    } catch {
      setBad(true);
    }
  };
  return (
    <div className="space-y-1.5">
      <p className="text-[11.5px] leading-snug text-fg-3">Pinned items replace this node&apos;s real output while you build. They are ignored when the workflow is active.</p>
      <textarea value={text} disabled={readOnly} onChange={(e) => commit(e.target.value)} rows={4} aria-label="Pinned data" placeholder='[{"json": {"name": "Ada"}}]' className={clsx(areaCls, "font-mono text-[12px]", bad && "!shadow-[inset_0_0_0_1px_var(--danger)]")} />
      {bad && <p className="text-[11.5px] text-[var(--danger)]">Pinned data must be a JSON list of items.</p>}
      <div className="flex gap-1.5">
        {last && (
          <button type="button" disabled={readOnly} onClick={() => commit(JSON.stringify(portItems(last.output), null, 2))} className={clsx(btnCls, "!h-7")}>
            Pin last output
          </button>
        )}
        {node.pinned && (
          <button type="button" disabled={readOnly} onClick={() => commit("")} className={clsx(btnCls, "!h-7")}>
            Clear
          </button>
        )}
      </div>
    </div>
  );
}

/* ── the panel ─────────────────────────────────────────────────────────────── */

export interface NodePanelProps {
  wf: Workflow;
  node: WfNode;
  nt: NodeType | undefined;
  issues: Issue[];
  run: Run | null;
  dirty: boolean;
  readOnly?: boolean;
  onChange: (patch: Partial<WfNode>) => void;
  onDelete: () => void;
  onConnect: (connector: string) => void;
  onRefreshTypes: () => void;
  ensureSaved: () => Promise<boolean>;
}

export default function NodePanel({ wf, node, nt, issues, run, dirty, readOnly = false, onChange, onDelete, onConnect, onRefreshTypes, ensureSaved }: NodePanelProps) {
  const ctx = useMemo<FormCtx>(() => ({ wf, nodeId: node.id, run, readOnly }), [wf, node.id, run, readOnly]);
  const byField = useMemo(() => issuesByField(issues), [issues]);
  const general = useMemo(() => {
    const tied = new Set(Object.values(byField).flat());
    return issues.filter((i) => !tied.has(i));
  }, [issues, byField]);
  const retry = node.retry ?? nt?.defaults.retry ?? { max: 0, backoff: "exponential" as const, base_sec: 5 };
  const isSchedule = node.type === "trigger.schedule";
  const hookKind = node.type === "trigger.webhook" ? "webhook" : node.type === "trigger.form" ? "form" : null;
  const [name, setName] = useState(node.name);
  const color = groupColor(nt?.group ?? "");
  const schemaHas = Object.keys(nt?.params_schema.properties ?? {}).length > 0;

  return (
    <div className="flex h-full min-h-0 flex-col" data-testid="node-panel">
      <div className="flex items-center gap-2.5 px-3.5 py-3">
        <span className="grid size-8 shrink-0 place-items-center rounded-[10px] text-[oklch(0.2_0.02_250)]" style={{ background: color }}>
          <NodeIcon icon={nt?.icon} size={16} />
        </span>
        <div className="min-w-0 flex-1">
          <input
            value={name}
            disabled={readOnly}
            aria-label="Node name"
            onChange={(e) => setName(e.target.value)}
            onBlur={() => (name.trim() && name !== node.name ? onChange({ name: name.trim() }) : setName(node.name))}
            onKeyDown={(e) => e.key === "Enter" && e.currentTarget.blur()}
            className="w-full bg-transparent text-[14px] font-semibold outline-none focus:underline"
          />
          <div className="truncate text-[11.5px] text-fg-2">{nt ? `${nt.name} · ${nt.group}` : node.type}</div>
        </div>
        {!readOnly && (
          <button onClick={onDelete} aria-label="Delete node" title="Delete node" className="grid size-8 place-items-center rounded-full text-fg-2 hover:bg-[var(--glass-control)] hover:text-[var(--danger)]" data-testid="delete-node">
            <Trash2 size={15} />
          </button>
        )}
      </div>
      <div className="min-h-0 flex-1 divide-y divide-[var(--edge)] overflow-y-auto">
        {!nt && <p className="px-3.5 py-3 text-[12.5px] text-[var(--danger)]">Unknown node type {node.type}. It may need a connector that is no longer enabled.</p>}
        {nt?.description && <p className="px-3.5 py-2.5 text-[12px] leading-snug text-fg-2">{nt.description}</p>}
        {general.length > 0 && (
          <div className="space-y-1 px-3.5 py-2.5" data-testid="node-issues">
            {general.map((i, k) => (
              <p key={k} className={clsx("flex items-start gap-1.5 text-[12px] leading-snug", i.level === "warning" ? "text-fg-2" : "text-[var(--danger)]")}>
                {i.level === "error" ? <CircleAlert size={13} className="mt-px shrink-0" /> : <AlertTriangle size={13} className="mt-px shrink-0" />}
                <span>{i.message}</span>
              </p>
            ))}
          </div>
        )}

        {isSchedule && (
          <Section title="Schedule">
            <ScheduleHelper node={node} wf={wf} readOnly={readOnly} onParams={(params) => onChange({ params })} />
          </Section>
        )}
        {hookKind && (
          <Section title={hookKind === "form" ? "Form link" : "Webhook"}>
            <HookHelper node={node} wf={wf} kind={hookKind} />
          </Section>
        )}

        {nt?.credentials && (
          <Section title="Connection">
            <ConnectionPicker nt={nt} node={node} readOnly={readOnly} errors={byField.credentials ?? []} onChange={(credentials) => onChange({ credentials })} onConnect={onConnect} onRefresh={onRefreshTypes} />
          </Section>
        )}

        {nt && schemaHas && (
          <Section title="Parameters">
            <div className="space-y-3">
              <Fields schema={nt.params_schema} values={node.params ?? {}} ctx={ctx} issues={byField} hide={isSchedule ? SCHEDULE_KEYS : undefined} onChange={(params) => onChange({ params })} />
            </div>
          </Section>
        )}

        <Section title="Settings">
          <div className="space-y-3 text-[12px]">
            {!nt?.trigger && (
              <div className="grid grid-cols-[1fr_auto] items-center gap-2">
                <span>
                  Run mode
                  <span className="block text-[11px] text-fg-3">Once per item, or once for all items together.</span>
                </span>
                <select value={node.mode ?? (nt?.run_mode === "all" ? "once" : "each")} disabled={readOnly} aria-label="Run mode" onChange={(e) => onChange({ mode: e.target.value as "each" | "once" })} className={clsx(inputCls, "!w-auto")}>
                  <option value="each">For each item</option>
                  <option value="once">Once for all items</option>
                </select>
              </div>
            )}
            <div className="grid grid-cols-[1fr_auto] items-center gap-2">
              <span>
                On error
                <span className="block text-[11px] text-fg-3">Branch adds an error output you can connect.</span>
              </span>
              <select value={node.on_error ?? "stop"} disabled={readOnly} aria-label="On error" onChange={(e) => onChange({ on_error: e.target.value as OnError })} className={clsx(inputCls, "!w-auto")}>
                <option value="stop">Stop the run</option>
                <option value="continue">Continue</option>
                <option value="branch">Error output</option>
              </select>
            </div>
            <div className="grid grid-cols-[1fr_auto] items-center gap-2">
              <span>Timeout (seconds)</span>
              <input type="number" min={1} max={3600} value={node.timeout_sec ?? ""} placeholder={String(nt?.defaults.timeout_sec ?? 120)} disabled={readOnly} aria-label="Timeout seconds" onChange={(e) => onChange({ timeout_sec: e.target.value === "" ? undefined : Number(e.target.value) })} className={clsx(inputCls, "!w-24")} />
            </div>
            <div>
              <div className="mb-1">Retries (transient errors only)</div>
              <div className="flex items-center gap-1.5">
                <input type="number" min={0} max={10} value={retry.max} disabled={readOnly} aria-label="Retry count" onChange={(e) => onChange({ retry: { ...retry, max: Number(e.target.value) } })} className={clsx(inputCls, "!w-16")} />
                <select value={retry.backoff} disabled={readOnly} aria-label="Backoff" onChange={(e) => onChange({ retry: { ...retry, backoff: e.target.value as "fixed" | "exponential" } })} className={clsx(inputCls, "!w-auto")}>
                  <option value="exponential">exponential</option>
                  <option value="fixed">fixed</option>
                </select>
                <input type="number" min={0} max={3600} value={retry.base_sec} disabled={readOnly} aria-label="Retry delay seconds" onChange={(e) => onChange({ retry: { ...retry, base_sec: Number(e.target.value) } })} className={clsx(inputCls, "!w-16")} />
                <span className="text-fg-3">s</span>
              </div>
            </div>
            {nt?.risk === "destructive" && (
              <label className="flex items-center gap-2">
                <Toggle on={!!node.allow_destructive} onChange={(v) => onChange({ allow_destructive: v })} label="Allow destructive action" disabled={readOnly} />
                Allow this destructive action
              </label>
            )}
            <label className="flex items-center gap-2">
              <Toggle on={!!node.disabled} onChange={(v) => onChange({ disabled: v })} label="Disable node" disabled={readOnly} />
              Disabled (skipped, items pass through)
            </label>
          </div>
        </Section>

        <Section title="Pinned data">
          <PinnedBox key={node.id} node={node} run={run} readOnly={readOnly} onChange={(pinned) => onChange({ pinned })} />
        </Section>

        <Section title="Test">
          <TestBox wf={wf} node={node} nt={nt} run={run} dirty={dirty} ensureSaved={ensureSaved} readOnly={readOnly} />
        </Section>
      </div>
    </div>
  );
}
