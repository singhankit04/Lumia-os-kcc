import { API_URL, authApi } from "@/lib/api";

/* Automation REST client (backend connector/automation.py, mounted under /api). Types mirror the JSON the
   backend returns; the pure helpers in ./graph.ts and ./cron.ts depend only on these types. */

export type IssueLevel = "error" | "incomplete" | "warning";
export interface Issue {
  level: IssueLevel;
  code: string;
  message: string;
  node_id?: string | null;
  path?: string;
  hint?: string;
}

export interface OutputPort {
  id: number;
  label: string;
}
export interface ConnectionRef {
  id: string;
  label: string;
  status: string;
}
export interface SchemaProp {
  type?: string | string[];
  description?: string;
  enum?: unknown[];
  default?: unknown;
  items?: SchemaProp;
  properties?: Record<string, SchemaProp>;
  required?: string[];
  minimum?: number;
  maximum?: number;
  [k: string]: unknown;
}
export interface ParamsSchema {
  type?: string;
  properties?: Record<string, SchemaProp>;
  required?: string[];
}
export interface NodeType {
  type: string;
  name: string;
  group: string;
  description: string;
  icon: string;
  trigger: boolean;
  inputs: number;
  multi_input: boolean;
  outputs: OutputPort[];
  dynamic_outputs: boolean;
  params_schema: ParamsSchema;
  risk: string;
  run_mode: "each" | "all";
  connector: string | null;
  credentials: { connector: string; required: boolean } | null;
  defaults: { timeout_sec: number; retry: RetryPolicy };
  examples: unknown[];
  connections?: ConnectionRef[];
}

export interface RetryPolicy {
  max: number;
  backoff: "exponential" | "fixed";
  base_sec: number;
}
export type OnError = "stop" | "continue" | "branch";

export interface WfNode {
  id: string;
  type: string;
  name: string;
  params: Record<string, unknown>;
  credentials: Record<string, string>;
  retry?: RetryPolicy;
  timeout_sec?: number;
  disabled?: boolean;
  on_error?: OnError;
  always_output?: boolean;
  mode?: "each" | "once";
  pinned?: unknown[];
  position?: { x: number; y: number };
  notes?: string;
  allow_destructive?: boolean;
}
/** [from, to] or [from, to, port] where port is an output index or "error". */
export type WfEdge = [string, string] | [string, string, number | string];
export interface WfSettings {
  timeout_sec: number;
  max_concurrency: number;
  on_error: "notify" | "ignore";
  error_workflow: string | null;
  misfire: "run_once" | "skip";
  vars: Record<string, unknown>;
}
export interface HookInfo {
  node_id: string;
  kind: "webhook" | "form";
  token: string;
  url: string;
  hmac?: boolean;
  secret?: string;
  signature?: string;
}
export interface Workflow {
  id: string;
  name: string;
  description?: string;
  active: boolean;
  paused_reason?: string | null;
  timezone: string;
  version: number;
  nodes: WfNode[];
  edges: WfEdge[];
  settings: WfSettings;
  next_run_at?: string | null;
  success_rate?: number | null;
  hooks?: HookInfo[];
  issues?: Issue[];
  updated_at?: string;
  created_at?: string;
}
export interface WorkflowSummary {
  id: string;
  name: string;
  description: string;
  active: boolean;
  paused_reason: string | null;
  timezone: string;
  version: number;
  node_count: number;
  triggers: string[];
  updated_at: string;
  next_run_at: string | null;
  last_run: { status?: string; at?: string; run_id?: string; [k: string]: unknown } | null;
  success_rate: number | null;
  runs_total: number;
  consecutive_failures: number;
}

export type RunStatus = "queued" | "running" | "waiting" | "success" | "error" | "cancelled" | string;
export interface RunError {
  kind?: string;
  message?: string;
  node_id?: string;
  [k: string]: unknown;
}
export interface NodeStatus {
  status: string;
  attempts?: number;
  counts?: number[];
  error?: RunError;
  started_at?: number | string;
  finished_at?: number | string;
}
export interface RunStep {
  node_id: string;
  node_name?: string;
  type?: string;
  status: string;
  attempts?: number;
  started_at?: string | null;
  finished_at?: string | null;
  duration_ms?: number | null;
  error?: RunError | null;
  logs: unknown[];
  counts: number[];
  input: unknown;
  output: unknown;
  output_truncated?: boolean;
  handled_error?: boolean;
  seeded?: boolean;
}
export interface RunWait {
  node_id: string;
  type?: string;
  approval_id?: string;
  deadline?: number;
  [k: string]: unknown;
}
export interface Run {
  id: string;
  workflow_id: string;
  workflow_name?: string | null;
  version?: number | null;
  status: RunStatus;
  mode?: string;
  created_at: string | null;
  started_at: string | null;
  finished_at: string | null;
  duration_ms: number | null;
  error: RunError | null;
  trigger: { node_id?: string | null; type?: string | null; items?: unknown[] };
  nodes: Record<string, NodeStatus>;
  retry_of?: string | null;
  stopped?: string | null;
  waits?: RunWait[];
  response?: unknown;
  result?: unknown;
  steps?: RunStep[];
}
export interface Version {
  version: number;
  label: string;
  name: string;
  node_count: number;
  created_at: string | null;
}
export interface TemplateCard {
  id: string;
  name: string;
  description: string;
  category: string;
  icon: string;
  requires: string[];
  ready: boolean;
  node_count: number;
  nodes: { id: string; type: string; name: string }[];
  edges: WfEdge[];
}
export interface TestNodeResult {
  status: string;
  run_id?: string;
  input_source?: string;
  input_count?: number;
  error?: RunError | null;
  output?: unknown[] | null;
  ports?: unknown[][] | null;
  logs?: unknown[];
  duration_ms?: number | null;
  reason?: string;
}
export interface ExplainResult {
  summary: string;
  suggestion: string;
  failing_node: { node_id: string; name: string; input?: unknown; error?: RunError; logs?: unknown[] } | null;
}

export class AutomationError extends Error {
  status: number;
  issues: Issue[];
  constructor(status: number, message: string, issues: Issue[] = []) {
    super(message);
    this.status = status;
    this.issues = issues;
  }
}

/** Turn a FastAPI error body (`{detail: string | {message, issues} | [{msg}]}`) into an AutomationError. */
export function toError(status: number, body: unknown, fallback: string): AutomationError {
  const d = body && typeof body === "object" ? (body as { detail?: unknown }).detail : undefined;
  if (typeof d === "string") return new AutomationError(status, d);
  if (Array.isArray(d) && d[0] && typeof d[0] === "object") return new AutomationError(status, String((d[0] as { msg?: unknown }).msg ?? fallback));
  if (d && typeof d === "object") {
    const o = d as { message?: unknown; issues?: unknown };
    return new AutomationError(status, typeof o.message === "string" ? o.message : fallback, Array.isArray(o.issues) ? (o.issues as Issue[]) : []);
  }
  return new AutomationError(status, fallback);
}

async function call<T>(method: string, path: string, body?: unknown, retry = true): Promise<T> {
  const res = await fetch(`${API_URL}/api${path}`, {
    method,
    credentials: "include",
    headers: body !== undefined ? { "Content-Type": "application/json" } : undefined,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  if (res.status === 401 && retry && (await authApi.refresh())) return call<T>(method, path, body, false);
  const text = await res.text();
  let data: unknown = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    data = text;
  }
  if (!res.ok) throw toError(res.status, data, res.statusText || "Request failed");
  return data as T;
}

const enc = encodeURIComponent;
type WfBody = Partial<Pick<Workflow, "name" | "description" | "timezone" | "nodes" | "edges" | "settings">>;

export const automationApi = {
  list: () => call<{ workflows: WorkflowSummary[] }>("GET", "/automations").then((r) => r.workflows),
  get: (id: string) => call<Workflow>("GET", `/automations/${enc(id)}`),
  create: (body: WfBody & { template?: string }) => call<Workflow>("POST", "/automations", body),
  save: (id: string, body: WfBody & { version?: number }) => call<Workflow>("PUT", `/automations/${enc(id)}`, body),
  remove: (id: string) => call<{ ok: boolean }>("DELETE", `/automations/${enc(id)}`),
  activate: (id: string) => call<Workflow>("POST", `/automations/${enc(id)}/activate`, {}),
  deactivate: (id: string) => call<Workflow>("POST", `/automations/${enc(id)}/deactivate`, {}),
  validate: (wf: WfBody & { activation?: boolean }) => call<{ ok: boolean; workflow: Workflow; issues: Issue[] }>("POST", "/automations/validate", wf),
  run: (id: string, body: { input?: unknown; trigger_node?: string; wait?: boolean } = {}) => call<Run>("POST", `/automations/${enc(id)}/run`, body),
  runs: (id: string, status = "", limit = 50) => call<{ runs: Run[] }>("GET", `/automations/${enc(id)}/runs?limit=${limit}${status ? `&status=${enc(status)}` : ""}`).then((r) => r.runs),
  getRun: (runId: string) => call<Run>("GET", `/runs/${enc(runId)}`),
  explain: (runId: string) => call<ExplainResult>("GET", `/runs/${enc(runId)}/explain`),
  cancel: (runId: string) => call<Run>("POST", `/runs/${enc(runId)}/cancel`, {}),
  retry: (runId: string, fromNode = "") => call<Run>("POST", `/runs/${enc(runId)}/retry`, fromNode ? { from_node: fromNode } : {}),
  testNode: (id: string, body: { node_id: string; pinned?: unknown[]; allow_writes?: boolean }) => call<TestNodeResult>("POST", `/automations/${enc(id)}/test-node`, body),
  versions: (id: string) => call<{ versions: Version[] }>("GET", `/automations/${enc(id)}/versions`).then((r) => r.versions),
  restore: (id: string, version: number) => call<Workflow>("POST", `/automations/${enc(id)}/versions/${version}/restore`, {}),
  nodeTypes: (q = "") => call<{ node_types: NodeType[]; groups: string[] }>("GET", `/automation/node-types${q ? `?q=${enc(q)}` : ""}`),
  templates: () => call<{ templates: TemplateCard[] }>("GET", "/automation/templates").then((r) => r.templates),
  instantiate: (templateId: string, body: { name?: string; timezone?: string; connections?: Record<string, string> } = {}) =>
    call<Workflow>("POST", `/automation/templates/${enc(templateId)}/instantiate`, body),
  preview: (template: string, context: Record<string, unknown>) =>
    call<{ ok: boolean; value?: unknown; error?: string }>("POST", "/automation/expressions/preview", { template, context }),
};

/** Live run updates (SSE `{type:"run", run}` then `{type:"done"}`). Returns a stop function. */
export function streamRun(runId: string, onRun: (r: Run) => void, onDone: (status: string) => void): () => void {
  const ac = new AbortController();
  void (async () => {
    try {
      const res = await fetch(`${API_URL}/api/runs/${enc(runId)}/stream`, { credentials: "include", signal: ac.signal });
      if (!res.ok || !res.body) return;
      const reader = res.body.getReader();
      const dec = new TextDecoder();
      let buf = "";
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        buf += dec.decode(value, { stream: true });
        let i: number;
        while ((i = buf.indexOf("\n\n")) >= 0) {
          const chunk = buf.slice(0, i);
          buf = buf.slice(i + 2);
          const line = chunk.split("\n").find((l) => l.startsWith("data:"));
          if (!line) continue;
          try {
            const ev = JSON.parse(line.slice(5).trim()) as { type: string; run?: Run; status?: string };
            if (ev.type === "run" && ev.run) onRun(ev.run);
            else if (ev.type === "done") onDone(String(ev.status ?? ""));
          } catch {
            /* ignore a malformed frame */
          }
        }
      }
    } catch {
      /* aborted or network gone: the caller polls once more on its own */
    }
  })();
  return () => ac.abort();
}
