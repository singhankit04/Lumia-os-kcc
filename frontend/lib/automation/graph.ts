/* Pure logic for the Automation UI: workflow <-> canvas conversion, edits, layout, validation-issue mapping,
   schema-driven form helpers, run overlays and small formatters. Types only from ./api (erased at runtime), so
   node can test this file directly (`node --experimental-strip-types --test lib/automation/automation.test.ts`). */
import type { ConnectionRef, Issue, NodeType, ParamsSchema, Run, RunStep, SchemaProp, TemplateCard, WfEdge, WfNode, Workflow, HookInfo } from "./api";

/* ── ports and handles ─────────────────────────────────────────────────────── */

export interface PortInfo {
  /** xyflow handle id: "o0", "o1"... or "err". */
  handle: string;
  /** What the edge stores: output index or "error". */
  port: number | "error";
  label: string;
}

export const IN_HANDLE = "in";

/** The switch node derives its outputs from its rules (mirrors the backend's `_switch_labels`). */
export function switchLabels(params: Record<string, unknown>): string[] {
  const rules = Array.isArray(params.rules) ? params.rules : [];
  const labels = rules.map((r, i) => String((r as { label?: unknown } | null)?.label || `rule ${i + 1}`));
  return params.fallback === false ? labels : [...labels, "fallback"];
}

/** Output ports of a node as drawn on the canvas (an error port appears with `on_error: branch`). */
export function portsOf(node: WfNode, nt: NodeType | undefined): PortInfo[] {
  let labels: string[];
  if (node.type === "logic.switch") labels = switchLabels(node.params ?? {});
  else if (nt) labels = nt.outputs.map((o) => o.label);
  else labels = ["main"];
  const ports: PortInfo[] = labels.map((label, i) => ({ handle: `o${i}`, port: i, label }));
  if (node.on_error === "branch") ports.push({ handle: "err", port: "error", label: "error" });
  return ports;
}

export function edgePort(e: WfEdge): number | "error" {
  const p = e[2];
  return p === "error" ? "error" : typeof p === "number" ? p : /^\d+$/.test(String(p ?? "")) ? Number(p) : 0;
}

export const portHandle = (p: number | "error"): string => (p === "error" ? "err" : `o${p}`);
export const handlePort = (h: string | null | undefined): number | "error" => (h === "err" ? "error" : h && /^o\d+$/.test(h) ? Number(h.slice(1)) : 0);
export const edgeId = (e: WfEdge): string => `${e[0]}:${portHandle(edgePort(e))}>${e[1]}`;

/* ── issues ────────────────────────────────────────────────────────────────── */

const RANK: Record<string, number> = { error: 3, incomplete: 2, warning: 1 };

export interface IssueIndex {
  byNode: Record<string, Issue[]>;
  global: Issue[];
  errors: number;
  incomplete: number;
  warnings: number;
}

export function indexIssues(issues: Issue[] | undefined): IssueIndex {
  const idx: IssueIndex = { byNode: {}, global: [], errors: 0, incomplete: 0, warnings: 0 };
  for (const i of issues ?? []) {
    if (i.level === "error") idx.errors++;
    else if (i.level === "incomplete") idx.incomplete++;
    else idx.warnings++;
    if (i.node_id) (idx.byNode[i.node_id] ??= []).push(i);
    else idx.global.push(i);
  }
  return idx;
}

export function worstLevel(issues: Issue[] | undefined): Issue["level"] | null {
  let best: Issue["level"] | null = null;
  for (const i of issues ?? []) if (!best || RANK[i.level] > RANK[best]) best = i.level;
  return best;
}

/** The top-level param an issue points at: `nodes[2].params.q` -> "q"; credentials -> "credentials". */
export function fieldOfIssue(i: Issue): string | null {
  const m = /(?:^|\.)params\.([A-Za-z0-9_-]+)/.exec(i.path ?? "");
  if (m) return m[1];
  if (/credentials/.test(i.path ?? "") || /connection/.test(i.code)) return "credentials";
  return null;
}

export function issuesByField(issues: Issue[] | undefined): Record<string, Issue[]> {
  const out: Record<string, Issue[]> = {};
  for (const i of issues ?? []) {
    const f = fieldOfIssue(i);
    if (f) (out[f] ??= []).push(i);
  }
  return out;
}

/** Issues that stop a run or an activation. */
export const blocking = (issues: Issue[] | undefined): Issue[] => (issues ?? []).filter((i) => i.level === "error" || i.level === "incomplete");

/* ── workflow edits (all immutable) ────────────────────────────────────────── */

export function uniqueId(wf: Pick<Workflow, "nodes">, prefix = "n"): string {
  const used = new Set(wf.nodes.map((n) => n.id));
  for (let i = wf.nodes.length + 1; ; i++) if (!used.has(`${prefix}${i}`)) return `${prefix}${i}`;
}

export function uniqueName(wf: Pick<Workflow, "nodes">, base: string): string {
  const used = new Set(wf.nodes.map((n) => n.name));
  if (!used.has(base)) return base;
  for (let i = 2; ; i++) if (!used.has(`${base} ${i}`)) return `${base} ${i}`;
}

/** Explicit `default`s of the schema's top-level properties (nothing is invented for properties without one). */
export function defaultsFromSchema(schema: ParamsSchema | undefined): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, p] of Object.entries(schema?.properties ?? {})) if (p && p.default !== undefined) out[k] = structuredCloneSafe(p.default);
  return out;
}

function structuredCloneSafe<T>(v: T): T {
  return v === undefined ? v : (JSON.parse(JSON.stringify(v)) as T);
}

/** Pick the first active connection for a node type's connector. */
export function defaultCredentials(nt: NodeType | undefined): Record<string, string> {
  if (!nt?.credentials) return {};
  const c = (nt.connections ?? []).find((x) => x.status === "active") ?? nt.connections?.[0];
  return c ? { [nt.credentials.connector]: c.id } : {};
}

export function makeNode(wf: Pick<Workflow, "nodes">, nt: NodeType, position?: { x: number; y: number }): WfNode {
  return {
    id: uniqueId(wf),
    type: nt.type,
    name: uniqueName(wf, nt.name),
    params: defaultsFromSchema(nt.params_schema),
    credentials: defaultCredentials(nt),
    ...(position ? { position: { x: Math.round(position.x), y: Math.round(position.y) } } : {}),
  };
}

export function addNode(wf: Workflow, node: WfNode): Workflow {
  return { ...wf, nodes: [...wf.nodes, node] };
}

export function updateNode(wf: Workflow, id: string, patch: Partial<WfNode>): Workflow {
  let edges = wf.edges;
  const nodes = wf.nodes.map((n) => (n.id === id ? { ...n, ...patch } : n));
  // Leaving "branch" removes the error output, so edges on it must go too (the backend rejects them).
  if (patch.on_error !== undefined && patch.on_error !== "branch") edges = edges.filter((e) => !(e[0] === id && edgePort(e) === "error"));
  return { ...wf, nodes, edges };
}

export function removeNode(wf: Workflow, id: string): Workflow {
  return { ...wf, nodes: wf.nodes.filter((n) => n.id !== id), edges: wf.edges.filter((e) => e[0] !== id && e[1] !== id) };
}

export function setPositions(wf: Workflow, pos: Record<string, { x: number; y: number }>): Workflow {
  return { ...wf, nodes: wf.nodes.map((n) => (pos[n.id] ? { ...n, position: { x: Math.round(pos[n.id].x), y: Math.round(pos[n.id].y) } } : n)) };
}

export type ConnectResult = { ok: true; wf: Workflow } | { ok: false; reason: string };

/** Add an edge `from -> to` on an output port. Refuses self loops, edges into triggers and duplicates. */
export function connect(wf: Workflow, types: Record<string, NodeType>, from: string, to: string, port: number | "error" = 0): ConnectResult {
  if (from === to) return { ok: false, reason: "A node cannot connect to itself." };
  const a = wf.nodes.find((n) => n.id === from);
  const b = wf.nodes.find((n) => n.id === to);
  if (!a || !b) return { ok: false, reason: "Unknown node." };
  if (types[b.type]?.trigger) return { ok: false, reason: "A trigger starts the workflow, so nothing can feed into it." };
  if (wf.edges.some((e) => e[0] === from && e[1] === to && edgePort(e) === port)) return { ok: false, reason: "Already connected." };
  if (reachable(wf.edges, to).has(from)) return { ok: false, reason: "That would create a loop." };
  const e: WfEdge = port === 0 ? [from, to] : [from, to, port];
  return { ok: true, wf: { ...wf, edges: [...wf.edges, e] } };
}

export function disconnect(wf: Workflow, id: string): Workflow {
  return { ...wf, edges: wf.edges.filter((e) => edgeId(e) !== id) };
}

/** Insert a node in the middle of an edge (the "+" on an edge). */
export function insertOnEdge(wf: Workflow, id: string, node: WfNode): Workflow {
  const e = wf.edges.find((x) => edgeId(x) === id);
  if (!e) return addNode(wf, node);
  const port = edgePort(e);
  const into: WfEdge = port === 0 ? [e[0], node.id] : [e[0], node.id, port];
  return { ...wf, nodes: [...wf.nodes, node], edges: [...wf.edges.filter((x) => x !== e), into, [node.id, e[1]]] };
}

export function reachable(edges: WfEdge[], start: string): Set<string> {
  const seen = new Set<string>();
  const stack = [start];
  while (stack.length) {
    const n = stack.pop()!;
    if (seen.has(n)) continue;
    seen.add(n);
    for (const e of edges) if (e[0] === n) stack.push(e[1]);
  }
  return seen;
}

export function dropDanglingEdges(wf: Workflow): Workflow {
  const ids = new Set(wf.nodes.map((n) => n.id));
  return { ...wf, edges: wf.edges.filter((e) => ids.has(e[0]) && ids.has(e[1])) };
}

/* ── layout ────────────────────────────────────────────────────────────────── */

export const NODE_W = 220;
export const NODE_H = 76;

/** Layered left-to-right layout: column = longest path from a source, rows ordered by their parents' average row. */
export function autoLayout(nodes: { id: string }[], edges: WfEdge[], gapX = 90, gapY = 40): Record<string, { x: number; y: number }> {
  const ids = nodes.map((n) => n.id);
  const preds: Record<string, string[]> = Object.fromEntries(ids.map((i) => [i, []]));
  for (const e of edges) if (preds[e[1]] && preds[e[0]] && e[0] !== e[1]) preds[e[1]].push(e[0]);
  const layer: Record<string, number> = {};
  const visiting = new Set<string>();
  const depth = (n: string): number => {
    if (layer[n] !== undefined) return layer[n];
    if (visiting.has(n)) return 0; // a cycle: the backend rejects it, just do not hang
    visiting.add(n);
    let d = 0;
    for (const p of preds[n]) d = Math.max(d, depth(p) + 1);
    visiting.delete(n);
    return (layer[n] = d);
  };
  ids.forEach(depth);
  const cols: string[][] = [];
  for (const id of ids) (cols[layer[id]] ??= []).push(id);
  const row: Record<string, number> = {};
  const out: Record<string, { x: number; y: number }> = {};
  cols.forEach((col, ci) => {
    if (!col) return;
    const score = (id: string) => {
      const ps = preds[id].filter((p) => row[p] !== undefined);
      return ps.length ? ps.reduce((s, p) => s + row[p], 0) / ps.length : ids.indexOf(id);
    };
    const ordered = ci === 0 ? col : [...col].sort((a, b) => score(a) - score(b));
    ordered.forEach((id, ri) => {
      row[id] = ri;
      out[id] = { x: ci * (NODE_W + gapX), y: ri * (NODE_H + gapY) };
    });
  });
  // centre each column vertically on the tallest one
  const tallest = Math.max(1, ...cols.map((c) => (c ? c.length : 0)));
  cols.forEach((col) => {
    if (!col) return;
    const shift = ((tallest - col.length) * (NODE_H + gapY)) / 2;
    for (const id of col) out[id].y += shift;
  });
  return out;
}

/** Nodes without a saved position (templates, the copilot) get an auto layout. */
export function withPositions(wf: Workflow): Workflow {
  if (wf.nodes.every((n) => n.position)) return wf;
  const lay = autoLayout(wf.nodes, wf.edges);
  return { ...wf, nodes: wf.nodes.map((n) => (n.position ? n : { ...n, position: lay[n.id] })) };
}

/* ── canvas conversion ─────────────────────────────────────────────────────── */

export type RunTone = "ok" | "danger" | "warn" | "run" | "muted";

export function statusTone(status: string | undefined): RunTone {
  switch (status) {
    case "success":
    case "handled":
      return "ok";
    case "error":
      return "danger";
    case "running":
    case "queued":
      return "run";
    case "waiting":
    case "cancelled":
      return "warn";
    default:
      return "muted";
  }
}

export interface NodeOverlay {
  status: string;
  /** Items produced on the main outputs. */
  count: number | null;
  error?: string;
  attempts?: number;
}

/** Per-node overlay from a run (works with the summary `nodes` map; steps refine it when present). */
export function runOverlay(run: Run | null | undefined): Record<string, NodeOverlay> {
  const out: Record<string, NodeOverlay> = {};
  if (!run) return out;
  for (const [id, s] of Object.entries(run.nodes ?? {})) {
    const counts = Array.isArray(s.counts) ? s.counts : null;
    out[id] = { status: s.status, count: counts ? counts.slice(0, Math.max(1, counts.length - 1)).reduce((a, b) => a + b, 0) : null, error: s.error?.message, attempts: s.attempts };
  }
  for (const st of run.steps ?? []) {
    const o = out[st.node_id] ?? { status: st.status, count: null };
    out[st.node_id] = { ...o, status: st.status, error: st.error?.message ?? o.error, attempts: st.attempts ?? o.attempts };
  }
  return out;
}

export interface FlowNodeData extends Record<string, unknown> {
  node: WfNode;
  nt?: NodeType;
  ports: PortInfo[];
  level: Issue["level"] | null;
  issueCount: number;
  overlay?: NodeOverlay;
  account?: string;
}

export interface FlowNode {
  id: string;
  type: "step";
  position: { x: number; y: number };
  selected: boolean;
  data: FlowNodeData;
}
export interface FlowEdge {
  id: string;
  source: string;
  target: string;
  sourceHandle: string;
  targetHandle: string;
  label?: string;
  data: { port: number | "error" };
}

function accountLabel(node: WfNode, nt: NodeType | undefined): string | undefined {
  const cid = nt?.credentials ? node.credentials?.[nt.credentials.connector] : undefined;
  if (!cid) return undefined;
  const c: ConnectionRef | undefined = nt?.connections?.find((x) => x.id === cid);
  return c?.label || cid;
}

export function toFlowNodes(wf: Workflow, types: Record<string, NodeType>, idx: IssueIndex, overlay: Record<string, NodeOverlay>, selected: string | null, drag: Record<string, { x: number; y: number }> = {}): FlowNode[] {
  const fallback = autoLayout(wf.nodes, wf.edges);
  return wf.nodes.map((n) => {
    const nt = types[n.type];
    const issues = idx.byNode[n.id];
    return {
      id: n.id,
      type: "step",
      position: drag[n.id] ?? n.position ?? fallback[n.id] ?? { x: 0, y: 0 },
      selected: selected === n.id,
      data: { node: n, nt, ports: portsOf(n, nt), level: worstLevel(issues), issueCount: issues?.length ?? 0, overlay: overlay[n.id], account: accountLabel(n, nt) },
    };
  });
}

export function toFlowEdges(wf: Workflow, types: Record<string, NodeType>): FlowEdge[] {
  const byId = new Map(wf.nodes.map((n) => [n.id, n]));
  return wf.edges
    .filter((e) => byId.has(e[0]) && byId.has(e[1]))
    .map((e) => {
      const src = byId.get(e[0])!;
      const port = edgePort(e);
      const ports = portsOf(src, types[src.type]);
      const info = ports.find((p) => p.port === port);
      const branching = ports.length > 1;
      return { id: edgeId(e), source: e[0], target: e[1], sourceHandle: portHandle(port), targetHandle: IN_HANDLE, label: branching && info ? info.label : undefined, data: { port } };
    });
}

/** From an xyflow connection to workflow edge arguments. */
export function connectionToEdge(c: { source: string | null; target: string | null; sourceHandle?: string | null }): { from: string; to: string; port: number | "error" } | null {
  if (!c.source || !c.target) return null;
  return { from: c.source, to: c.target, port: handlePort(c.sourceHandle) };
}

/* ── palette and templates ─────────────────────────────────────────────────── */

export const GROUP_ORDER = ["Triggers", "Logic", "Data", "AI", "Human", "Lumia", "Code", "HTTP"];

export function filterNodeTypes(types: NodeType[], q: string, group: string): NodeType[] {
  const words = q.toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);
  return types.filter((t) => {
    if (group && group !== "all" && t.group !== group) return false;
    const hay = `${t.type} ${t.name} ${t.group} ${t.description} ${t.connector ?? ""}`.toLowerCase();
    return words.every((w) => hay.includes(w));
  });
}

/** Groups in display order; connector groups (Google, Notion, ...) follow the built-ins. */
export function groupsOf(types: NodeType[]): string[] {
  const seen = new Set(types.map((t) => t.group));
  const known = GROUP_ORDER.filter((g) => seen.has(g));
  return [...known, ...[...seen].filter((g) => !GROUP_ORDER.includes(g)).sort()];
}

export function indexTypes(types: NodeType[]): Record<string, NodeType> {
  return Object.fromEntries(types.map((t) => [t.type, t]));
}

export function templateCategories(cards: TemplateCard[]): string[] {
  return [...new Set(cards.map((c) => c.category))];
}

/* ── schema-driven forms ───────────────────────────────────────────────────── */

export type FieldKind = "string" | "text" | "code" | "number" | "boolean" | "enum" | "object" | "array" | "json";

export interface Field {
  key: string;
  label: string;
  kind: FieldKind;
  required: boolean;
  description: string;
  options: string[];
  default: unknown;
  schema: SchemaProp;
}

export function humanize(key: string): string {
  const s = key.replace(/[_-]+/g, " ").trim();
  return s.charAt(0).toUpperCase() + s.slice(1);
}

function typeOf(p: SchemaProp): string {
  const t = Array.isArray(p.type) ? p.type.find((x) => x !== "null") : p.type;
  return t ?? "";
}

export function kindOf(key: string, p: SchemaProp): FieldKind {
  if (Array.isArray(p.enum) && p.enum.length) return "enum";
  switch (typeOf(p)) {
    case "boolean":
      return "boolean";
    case "integer":
    case "number":
      return "number";
    case "array":
      return "array";
    case "object":
      return p.properties && Object.keys(p.properties).length ? "object" : "json";
    case "string":
      if (key === "code" || /\bcode\b/i.test(p.description ?? "") && /(script|python|javascript)/i.test(p.description ?? "")) return "code";
      if (key === "body" || key === "prompt" || key === "text" || key === "message" || (p.description ?? "").length > 90 || /\n/.test(String(p.default ?? ""))) return "text";
      return "string";
    default:
      return "json"; // no type: any JSON value or an expression
  }
}

export function fieldsFromSchema(schema: ParamsSchema | SchemaProp | undefined): Field[] {
  const props = schema?.properties ?? {};
  const req = new Set(schema?.required ?? []);
  const fields: Field[] = Object.entries(props).map(([key, p]) => ({
    key,
    label: humanize(key),
    kind: kindOf(key, p ?? {}),
    required: req.has(key),
    description: p?.description ?? "",
    options: Array.isArray(p?.enum) ? p.enum.map(String) : [],
    default: p?.default,
    schema: p ?? {},
  }));
  return fields.sort((a, b) => Number(b.required) - Number(a.required));
}

/** An empty value for a new array row. */
export function blankFor(p: SchemaProp | undefined): unknown {
  if (!p) return "";
  const d = defaultsFromSchema({ properties: p.properties });
  switch (typeOf(p)) {
    case "object":
      return d;
    case "array":
      return [];
    case "boolean":
      return false;
    case "integer":
    case "number":
      return p.default ?? 0;
    default:
      return p.default ?? "";
  }
}

/** Text typed into a json/number field -> the stored value. Strings that are not valid JSON stay strings (expressions). */
export function parseLoose(text: string): unknown {
  const t = text.trim();
  if (t === "") return undefined;
  if (/^\{\{[\s\S]*\}\}$/.test(t)) return text; // an expression
  try {
    return JSON.parse(t);
  } catch {
    return text;
  }
}

export function formatLoose(v: unknown): string {
  if (v === undefined || v === null) return "";
  return typeof v === "string" ? v : JSON.stringify(v, null, 2);
}

export const hasExpression = (v: unknown): boolean => typeof v === "string" && /\{\{[\s\S]*?\}\}|\{%[\s\S]*?%\}/.test(v);

/** Drop undefined and empty-string params so the saved document stays small. */
export function cleanParams(p: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(p)) if (v !== undefined && v !== "") out[k] = v;
  return out;
}

/* ── expression preview context ────────────────────────────────────────────── */

/** Items of the first output port from a step output (`[[items...], [error items]]`) or a plain items list. */
export function portItems(output: unknown, port = 0): unknown[] {
  if (!Array.isArray(output)) return [];
  if (output.length && output.every((x) => Array.isArray(x))) return (output[port] as unknown[]) ?? [];
  return port === 0 ? output : [];
}

export const itemJson = (it: unknown): unknown => (it && typeof it === "object" && "json" in (it as object) ? (it as { json: unknown }).json : it);

/** `{json, nodes}` for the expression preview: real data from a run when there is one, else pinned or empty. */
export function previewContext(wf: Workflow, nodeId: string, run: Run | null | undefined, preds?: string[]): Record<string, unknown> {
  const nodes: Record<string, unknown[]> = {};
  const steps = new Map<string, RunStep>((run?.steps ?? []).map((s) => [s.node_id, s]));
  for (const n of wf.nodes) {
    const s = steps.get(n.id);
    const items = s && s.status === "success" ? portItems(s.output).map(itemJson) : Array.isArray(n.pinned) ? n.pinned.map(itemJson) : [];
    if (items.length) nodes[n.name] = items;
  }
  const direct = (preds ?? wf.edges.filter((e) => e[1] === nodeId).map((e) => e[0])).map((id) => wf.nodes.find((n) => n.id === id)).filter(Boolean) as WfNode[];
  let json: unknown = {};
  for (const p of direct) {
    const first = nodes[p.name]?.[0];
    if (first !== undefined) {
      json = first;
      break;
    }
  }
  const trig = run?.trigger?.items?.[0];
  return { json, nodes, trigger: trig !== undefined ? itemJson(trig) : {}, timezone: wf.timezone, vars: wf.settings?.vars ?? {} };
}

/** Variables offered by the expression picker, with upstream node names. */
export function expressionVars(wf: Workflow, nodeId: string): { label: string; insert: string; hint: string }[] {
  const up = [...ancestors(wf.edges, nodeId)].map((id) => wf.nodes.find((n) => n.id === id)).filter(Boolean) as WfNode[];
  return [
    { label: "json", insert: "{{ json. }}", hint: "the current item" },
    { label: "trigger", insert: "{{ trigger. }}", hint: "what started the run" },
    ...up.map((n) => ({ label: `nodes['${n.name}']`, insert: `{{ nodes['${n.name.replace(/'/g, "\\'")}'][0]. }}`, hint: `output of ${n.name}` })),
    { label: "now", insert: "{{ now | date('%Y-%m-%d') }}", hint: "the current time" },
    { label: "vars", insert: "{{ vars. }}", hint: "workflow variables" },
    { label: "run", insert: "{{ run.id }}", hint: "this run" },
  ];
}

export function ancestors(edges: WfEdge[], id: string): Set<string> {
  const seen = new Set<string>();
  const stack = [id];
  while (stack.length) {
    const n = stack.pop()!;
    for (const e of edges) if (e[1] === n && !seen.has(e[0])) {
      seen.add(e[0]);
      stack.push(e[0]);
    }
  }
  return seen;
}

/* ── triggers and hooks ────────────────────────────────────────────────────── */

export const hookOf = (wf: Pick<Workflow, "hooks">, nodeId: string): HookInfo | undefined => (wf.hooks ?? []).find((h) => h.node_id === nodeId);

/** Copy-paste recipe for calling a webhook; with `hmac` it signs the body as the backend verifies it. */
export function webhookRecipe(h: HookInfo): string {
  if (h.kind === "form") return h.url;
  const body = `'{"hello":"world"}'`;
  if (!h.hmac) return `curl -X POST '${h.url}' \\\n  -H 'Content-Type: application/json' \\\n  -d ${body}`;
  return [
    `BODY=${body}`,
    `TS=$(date +%s)`,
    `SIG=$(printf '%s.%s' "$TS" "$BODY" | openssl dgst -sha256 -hmac '${h.secret ?? "<secret>"}' | sed 's/^.* //')`,
    `curl -X POST '${h.url}' \\`,
    `  -H 'Content-Type: application/json' -H "X-Lumia-Timestamp: $TS" \\`,
    `  -H "X-Lumia-Signature: sha256=$SIG" -d "$BODY"`,
  ].join("\n");
}

/* ── deep links and formatters ─────────────────────────────────────────────── */

export interface AutomationLink {
  workflow: string;
  run?: string;
  node?: string;
}

/** `/automation/{wf}`, `/automation/{wf}/runs/{run}?node=`, absolute URLs included (the failure alert's link). */
export function parseAutomationLink(url: string): AutomationLink | null {
  const m = /(?:^|\/\/[^/]+)?\/automation\/([^/?#]+)(?:\/runs\/([^/?#]+))?(?:\?([^#]*))?/.exec(url.trim());
  if (!m) return null;
  const node = m[3] ? new URLSearchParams(m[3]).get("node") : null;
  return { workflow: decodeURIComponent(m[1]), ...(m[2] ? { run: decodeURIComponent(m[2]) } : {}), ...(node ? { node } : {}) };
}

export function relTime(iso: string | null | undefined, now = Date.now()): string {
  if (!iso) return "";
  const t = Date.parse(iso);
  if (Number.isNaN(t)) return "";
  const s = Math.round((t - now) / 1000);
  const a = Math.abs(s);
  const unit = a < 60 ? [a, "s"] : a < 3600 ? [Math.round(a / 60), "m"] : a < 86400 ? [Math.round(a / 3600), "h"] : [Math.round(a / 86400), "d"];
  const txt = `${unit[0]}${unit[1]}`;
  if (a < 5) return "now";
  return s < 0 ? `${txt} ago` : `in ${txt}`;
}

export function fmtDuration(ms: number | null | undefined): string {
  if (ms === null || ms === undefined) return "";
  if (ms < 1000) return `${ms} ms`;
  if (ms < 60000) return `${(ms / 1000).toFixed(ms < 10000 ? 1 : 0)} s`;
  return `${Math.floor(ms / 60000)}m ${Math.round((ms % 60000) / 1000)}s`;
}

export function pct(rate: number | null | undefined): string {
  return rate === null || rate === undefined ? "-" : `${Math.round(rate * 100)}%`;
}

/** Steps in display order with the failing one first when there is a `?node=` focus. */
export function focusStep(run: Run | null | undefined, node: string | null | undefined): RunStep | null {
  const steps = run?.steps ?? [];
  if (node) return steps.find((s) => s.node_id === node) ?? null;
  return steps.find((s) => s.status === "error") ?? null;
}

export function isActiveRun(status: string): boolean {
  return status === "queued" || status === "running" || status === "waiting";
}
