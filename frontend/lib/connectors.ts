import type {
  ApprovalDoc,
  ConnectionDoc,
  ConnectionStatus,
  ConnectorCategory,
  ConnectorAuth,
  ConnectorDoc,
  ActivityPage,
  ActivityRow,
  ElicitationDoc,
  ElicitationField,
  InboxDoc,
  McpAddResponse,
  NoticeDoc,
  PendingChange,
  RefreshToolsResponse,
  StartConnectResponse,
  ToolClass,
  ToolDoc,
  ToolPolicy,
} from "./types";

/* Pure logic for the connector UI (docs/prd3.md §5.5). No React, no fetch: unit-tested with node. */

export const CATEGORIES: { id: ConnectorCategory | "all"; label: string }[] = [
  { id: "all", label: "All" },
  { id: "productivity", label: "Productivity" },
  { id: "communication", label: "Communication" },
  { id: "developer", label: "Developer" },
  { id: "data", label: "Data" },
  { id: "custom", label: "Custom" },
];

export const POLICIES: { id: ToolPolicy; label: string; hint: string }[] = [
  { id: "auto", label: "Auto", hint: "Runs without asking" },
  { id: "ask", label: "Ask", hint: "Needs your approval each time" },
  { id: "off", label: "Off", hint: "Hidden from agents" },
];

/** Default policy from the tool class (§5.1): read is auto, write and destructive ask. */
export function defaultPolicy(cls: ToolClass | undefined): ToolPolicy {
  return cls === "read" ? "auto" : "ask";
}

/** A destructive tool can never be set to run unasked (§5.4: destructive always confirmed). */
export function allowedPolicies(cls: ToolClass | undefined): ToolPolicy[] {
  return cls === "destructive" ? ["ask", "off"] : ["auto", "ask", "off"];
}

/** The policy to display: a disabled tool reads as Off whatever its stored policy. */
export function effectivePolicy(tool: Pick<ToolDoc, "enabled" | "policy">): ToolPolicy {
  return tool.enabled ? tool.policy : "off";
}

/** PATCH body for choosing a policy in the picker. */
export function policyPatch(policy: ToolPolicy): { enabled: boolean; policy: ToolPolicy } {
  return policy === "off" ? { enabled: false, policy: "off" } : { enabled: true, policy };
}

/** PATCH body for the enable toggle: turning a tool on restores a sensible policy. */
export function togglePatch(tool: ToolDoc, on: boolean): { enabled: boolean; policy: ToolPolicy } {
  if (!on) return { enabled: false, policy: "off" };
  const restored = tool.policy === "off" ? defaultPolicy(tool.class) : tool.policy;
  return { enabled: true, policy: allowedPolicies(tool.class).includes(restored) ? restored : "ask" };
}

export interface StatusInfo {
  label: string;
  tone: "ok" | "warn" | "danger" | "muted";
  needsAction: boolean;
}

export function statusInfo(status: ConnectionStatus | string): StatusInfo {
  switch (status) {
    case "active":
      return { label: "Active", tone: "ok", needsAction: false };
    case "needs_reauth":
      return { label: "Needs reconnect", tone: "warn", needsAction: true };
    case "error":
      return { label: "Error", tone: "danger", needsAction: true };
    case "pending":
      return { label: "Connecting", tone: "muted", needsAction: false };
    case "disabled":
      return { label: "Paused", tone: "muted", needsAction: false };
    default:
      return { label: "Unknown", tone: "muted", needsAction: false };
  }
}

/**
 * The catalog carries each user's connections, but MCP servers added by URL (and presets the user
 * connected) arrive as connections of the generic `mcp` connector. Merge `GET /api/connections` in:
 * attach connections the catalog row lacks, file MCP connections under their preset card, and give
 * every other MCP connection (or connection of an unknown connector) a Custom card of its own.
 */
export function mergeCatalog(catalog: ConnectorDoc[], connections: ConnectionDoc[]): ConnectorDoc[] {
  const presetIds = new Set(catalog.filter((c) => c.preset).map((c) => c.preset));
  const owner = (c: ConnectionDoc) => (c.connector === "mcp" && c.preset && presetIds.has(c.preset) ? c.preset : c.connector);
  const byConnector = new Map<string, ConnectionDoc[]>();
  for (const c of connections) {
    const key = owner(c);
    byConnector.set(key, [...(byConnector.get(key) ?? []), c]);
  }
  const known = new Set(catalog.map((c) => c.id));
  const merged = catalog.map((c) => {
    const have = new Map((c.connections ?? []).map((x) => [x.id, x]));
    for (const x of byConnector.get(c.id) ?? []) have.set(x.id, x);
    return { ...c, connections: [...have.values()] };
  });
  const custom: ConnectorDoc[] = [];
  for (const [id, list] of byConnector) {
    if (known.has(id)) continue;
    // One card per custom MCP server; other unknown connectors group by id.
    const groups = id === "mcp" ? list.map((x) => [`mcp:${x.id}`, [x]] as const) : ([[id, list]] as const);
    for (const [gid, items] of groups) {
      custom.push({
        id: gid,
        name: items[0].server_name || items[0].label || id,
        description: id === "mcp" ? "Custom MCP server" : "Connector",
        category: "custom",
        auth: "mcp",
        connections: [...items],
      });
    }
  }
  return [...merged, ...custom];
}

/** Parse "Name: value" lines into request headers; lines without a colon are ignored. */
export function parseHeaders(textBlock: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const line of textBlock.split(/\r?\n/)) {
    const at = line.indexOf(":");
    if (at <= 0) continue;
    const name = line.slice(0, at).trim();
    const value = line.slice(at + 1).trim();
    if (/^[A-Za-z0-9-]+$/.test(name) && value) out[name] = value;
  }
  return out;
}

/** A remote MCP URL must be https (http only for localhost development). */
export function validMcpUrl(url: string): boolean {
  try {
    const u = new URL(url.trim());
    return u.protocol === "https:" || (u.protocol === "http:" && (u.hostname === "localhost" || u.hostname === "127.0.0.1"));
  } catch {
    return false;
  }
}

/** The connection that decides a card's state: a broken one outranks a healthy one. */
export function primaryConnection(c: ConnectorDoc): ConnectionDoc | null {
  const list = c.connections ?? [];
  return list.find((x) => statusInfo(x.status).needsAction) ?? list[0] ?? null;
}

export function filterConnectors(list: ConnectorDoc[], query: string, category: ConnectorCategory | "all"): ConnectorDoc[] {
  const q = query.trim().toLowerCase();
  return list.filter((c) => {
    if (category !== "all" && c.category !== category) return false;
    if (!q) return true;
    return `${c.name} ${c.id} ${c.description}`.toLowerCase().includes(q);
  });
}

/** Responses may be a bare array or `{<key>: [...]}`; anything else is empty. */
export function unwrapList<T>(raw: unknown, key: string): T[] {
  if (Array.isArray(raw)) return raw as T[];
  if (raw && typeof raw === "object" && Array.isArray((raw as Record<string, unknown>)[key])) {
    return (raw as Record<string, T[]>)[key];
  }
  return [];
}

/* ── Description diff (rug-pull defence, §6.2) ───────────────────────────── */

export interface DiffSeg {
  t: "same" | "add" | "del";
  text: string;
}

/** Word-level diff between an approved description and the server's new one. */
export function diffDescriptions(before: string, after: string): DiffSeg[] {
  const a = before.split(/\s+/).filter(Boolean).slice(0, 400);
  const b = after.split(/\s+/).filter(Boolean).slice(0, 400);
  const n = a.length;
  const m = b.length;
  const dp: number[][] = Array.from({ length: n + 1 }, () => new Array<number>(m + 1).fill(0));
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) {
      dp[i][j] = a[i] === b[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1]);
    }
  }
  const out: DiffSeg[] = [];
  const push = (t: DiffSeg["t"], w: string) => {
    const last = out[out.length - 1];
    if (last && last.t === t) last.text += ` ${w}`;
    else out.push({ t, text: w });
  };
  let i = 0;
  let j = 0;
  while (i < n && j < m) {
    if (a[i] === b[j]) {
      push("same", a[i]);
      i++;
      j++;
    } else if (dp[i + 1][j] >= dp[i][j + 1]) push("del", a[i++]);
    else push("add", b[j++]);
  }
  while (i < n) push("del", a[i++]);
  while (j < m) push("add", b[j++]);
  return out;
}

/** Tools whose definition changed since the user approved them (`config.pending_changes`). */
export function toolsNeedingApproval(conn: Pick<ConnectionDoc, "pending_changes"> | null | undefined): PendingChange[] {
  return (conn?.pending_changes ?? []).filter((p) => p && typeof p.tool === "string" && (p.old !== p.new || p.schema_changed === true));
}

/* ── Time ─────────────────────────────────────────────────────────────────── */

/** Timestamps arrive as epoch seconds (the rest of the API) or milliseconds. */
export function toMs(ts: number): number {
  return ts > 1e11 ? ts : ts * 1000;
}

export function relativeTime(ts: number | null | undefined, now = Date.now()): string {
  if (!ts) return "never";
  const s = Math.max(0, Math.round((now - toMs(ts)) / 1000));
  if (s < 45) return "just now";
  if (s < 3600) return `${Math.max(1, Math.round(s / 60))} min ago`;
  if (s < 86400) return `${Math.round(s / 3600)} h ago`;
  if (s < 86400 * 30) return `${Math.round(s / 86400)} d ago`;
  return new Date(toMs(ts)).toLocaleDateString("en-US", { month: "short", day: "numeric" });
}

/* ── OAuth popup handshake ────────────────────────────────────────────────── */

export interface OAuthResult {
  ok: boolean;
  connectionId?: string;
  connector?: string;
  error?: string;
}

/** The callback page (`GET /api/oauth/callback`) posts `{type: "lumia-oauth", ok, connector, connection_id, label}` or `{type, ok: false, error}` to its opener. */
export function parseOAuthMessage(data: unknown): OAuthResult | null {
  if (!data || typeof data !== "object") return null;
  const d = data as Record<string, unknown>;
  if (d.type !== "lumia-oauth") return null;
  return {
    ok: d.ok === true || d.status === "ok",
    connectionId: typeof d.connection_id === "string" ? d.connection_id : undefined,
    connector: typeof d.connector === "string" ? d.connector : undefined,
    error: typeof d.error === "string" ? d.error : undefined,
  };
}

/** Telegram linking is done once a new connection of that connector reports active. */
export function telegramLinked(connections: ConnectionDoc[], knownBefore: ReadonlySet<string>): ConnectionDoc | null {
  return connections.find((c) => c.connector === "telegram" && c.status === "active" && !knownBefore.has(c.id)) ?? null;
}

/** Pull the one-time code out of a t.me deep link. */
export function telegramCode(link: string): string | null {
  const m = /[?&]start=([^&#]+)/.exec(link);
  return m ? decodeURIComponent(m[1]) : null;
}

/* ── Backend response shapes -> UI docs (backend/connector/api.py, mcp.py) ─ */

const STATUSES = ["active", "needs_reauth", "error", "pending", "disabled"] as const;
const CATEGORY_IDS = ["productivity", "communication", "developer", "data", "custom"] as const;
const MCP_DESC_PREFIX = "Server-provided description: ";

function categoryOf(v: unknown): ConnectorCategory {
  const c = text(v).toLowerCase();
  return (CATEGORY_IDS as readonly string[]).includes(c) ? (c as ConnectorCategory) : "custom";
}

/** Catalog `auth_type` (oauth2 | bot | api_key | ...) to how the UI connects. */
export function authKind(id: string, authType: unknown): ConnectorAuth {
  if (id === "mcp") return "mcp";
  if (id === "telegram" || authType === "bot") return "telegram";
  if (authType === "oauth2") return "oauth";
  if (authType === "api_key") return "api_key";
  return "none";
}

export function normalizeTool(raw: unknown): ToolDoc {
  const r = rec(raw);
  const policy = r.policy === "auto" || r.policy === "ask" || r.policy === "off" ? r.policy : "ask";
  const risk = r.risk === "read" || r.risk === "write" || r.risk === "destructive" ? r.risk : undefined;
  const desc = text(r.description);
  return {
    name: text(r.name),
    description: desc.startsWith(MCP_DESC_PREFIX) ? desc.slice(MCP_DESC_PREFIX.length) : desc,
    class: risk,
    enabled: r.enabled !== false && policy !== "off",
    policy,
  };
}

function normalizePending(raw: unknown): PendingChange[] {
  return (Array.isArray(raw) ? raw : [])
    .map((x) => rec(x))
    .filter((x) => typeof x.tool === "string")
    .map((x) => ({ tool: text(x.tool), old: text(x.old), new: text(x.new), schema_changed: x.schema_changed === true }));
}

/** A connection row as `Connection.public()` (+ `tool_list` on the detail endpoint). */
export function normalizeConnection(raw: unknown): ConnectionDoc {
  const r = rec(raw);
  const cfg = rec(r.config);
  const auth = rec(r.auth);
  const status = text(r.status, "active");
  const tools = Array.isArray(r.tool_list) ? (r.tool_list as unknown[]).map(normalizeTool).filter((t) => t.name) : undefined;
  const pending = normalizePending(cfg.pending_changes);
  const stepUp = Array.isArray(cfg.step_up_scopes) ? (cfg.step_up_scopes as unknown[]).map(String) : [];
  return {
    id: text(r.id),
    connector: text(r.connector),
    label: text(r.label),
    status: (STATUSES as readonly string[]).includes(status) ? (status as ConnectionDoc["status"]) : "error",
    status_reason: text(r.status_detail) || null,
    enabled: status !== "disabled",
    last_used_at: toSeconds(r.last_used_at) ?? null,
    created_at: toSeconds(r.created_at),
    server_name: text(cfg.server_name) || null,
    scopes: Array.isArray(auth.scopes) ? (auth.scopes as unknown[]).map(String) : undefined,
    tool_count: tools?.length,
    tools,
    pending_changes: pending.length ? pending : undefined,
    step_up_scopes: stepUp.length ? stepUp : undefined,
    capabilities: cfg.capabilities && typeof cfg.capabilities === "object" ? (cfg.capabilities as Record<string, unknown>) : undefined,
    mcp_url: text(cfg.mcp_url) || undefined,
    preset: text(cfg.preset) || undefined,
  };
}

export function normalizeConnector(raw: unknown): ConnectorDoc {
  const r = rec(raw);
  const id = text(r.id);
  return {
    id,
    name: text(r.name, id),
    description: text(r.description),
    category: categoryOf(r.category),
    auth: authKind(id, r.auth_type),
    icon: text(r.icon) || undefined,
    access: Array.isArray(r.access) ? (r.access as unknown[]).map(String) : undefined,
    connections: Array.isArray(r.connections) ? (r.connections as unknown[]).map(normalizeConnection) : undefined,
  };
}

/** One-click MCP preset (`GET /api/connectors` `presets[]`: `{id, name, category, icon, url, description, connected}`). */
export function normalizePreset(raw: unknown): ConnectorDoc {
  const r = rec(raw);
  const id = text(r.id);
  return {
    id,
    name: text(r.name, id),
    description: text(r.description),
    category: categoryOf(r.category),
    auth: "mcp",
    icon: text(r.icon) || id,
    mcp_url: text(r.url) || undefined,
    preset: id,
  };
}

/**
 * `GET /api/connectors` is `{connectors, presets}`. The generic `mcp` entry is dropped (the "Add a
 * custom connector" tile covers it); presets become their own MCP cards.
 */
export function normalizeCatalog(raw: unknown): ConnectorDoc[] {
  const r = rec(raw);
  const base = unwrapList<unknown>(raw, "connectors").map(normalizeConnector).filter((c) => c.id && c.id !== "mcp");
  const ids = new Set(base.map((c) => c.id));
  const presets = unwrapList<unknown>(r.presets, "presets").map(normalizePreset).filter((c) => c.id && !ids.has(c.id));
  return [...base, ...presets];
}

/** `POST /api/connections/{connector}/start`: `{authorize_url, state}`, a Telegram `{deep_link, code, ...}`, or `{connection}`. */
export function normalizeStart(raw: unknown): StartConnectResponse {
  const r = rec(raw);
  return {
    authorize_url: typeof r.authorize_url === "string" ? r.authorize_url : undefined,
    telegram_link: typeof r.deep_link === "string" ? r.deep_link : undefined,
    code: typeof r.code === "string" ? r.code : undefined,
    expires_in: typeof r.expires_in === "number" ? r.expires_in : undefined,
    connection: r.connection ? normalizeConnection(r.connection) : undefined,
  };
}

/** `POST /api/connections/mcp`: `{needs_oauth: true, authorize_url, state, label, server}` or `{needs_oauth: false, connection, server}`. */
export function normalizeMcpAdd(raw: unknown): McpAddResponse {
  const r = rec(raw);
  const server = rec(r.server);
  const conn = r.connection ? normalizeConnection(r.connection) : undefined;
  const serverTools = Array.isArray(server.tools) ? (server.tools as unknown[]).map(normalizeTool) : undefined;
  return {
    needs_oauth: r.needs_oauth === true,
    authorize_url: typeof r.authorize_url === "string" ? r.authorize_url : null,
    state: typeof r.state === "string" ? r.state : undefined,
    connection_id: conn?.id,
    server_name: text(server.name) || conn?.server_name || text(r.label) || undefined,
    server_url: text(server.url) || conn?.mcp_url || undefined,
    tools: conn?.tools ?? serverTools,
    pending_changes: conn?.pending_changes,
  };
}

/** `POST /api/connections/{id}/refresh-tools` (MCP): `{tools: <count>, added, removed, changed, requires_approval}`. */
export function normalizeRefresh(raw: unknown): RefreshToolsResponse {
  const r = rec(raw);
  const names = (v: unknown) => (Array.isArray(v) ? v.map(String) : []);
  return {
    tool_count: typeof r.tools === "number" ? r.tools : 0,
    added: names(r.added),
    removed: names(r.removed),
    changed: normalizePending(r.changed),
    requires_approval: r.requires_approval === true,
  };
}

/** `GET /api/connections/{id}/activity`: `{activity: [{id, tool, ok, error_kind, ms, source, args_preview, at}]}`, paged by `skip`. */
export function normalizeActivity(raw: unknown, skip = 0, limit = 50): ActivityPage {
  const rows: ActivityRow[] = unwrapList<unknown>(raw, "activity").map((x) => {
    const r = rec(x);
    return {
      id: text(r.id),
      ts: toSeconds(r.at ?? r.ts) ?? 0,
      tool: text(r.tool),
      ok: r.ok === true,
      error_kind: text(r.error_kind) || null,
      latency_ms: typeof r.ms === "number" ? r.ms : null,
      args_preview: typeof r.args_preview === "string" ? r.args_preview : r.args_preview ? JSON.stringify(r.args_preview) : null,
    };
  });
  return { items: rows, next_skip: rows.length >= limit ? skip + rows.length : null };
}

/* ── Inbox ────────────────────────────────────────────────────────────────── */

type Rec = Record<string, unknown>;
const rec = (v: unknown): Rec => (v && typeof v === "object" ? (v as Rec) : {});
const text = (v: unknown, fallback = ""): string => (typeof v === "string" ? v : fallback);

/** Turn a JSON-schema `properties` object (MCP elicitation) into flat form fields. */
export function fieldsFromSchema(schema: unknown): ElicitationField[] {
  const s = rec(schema);
  const props = rec(s.properties);
  const required = Array.isArray(s.required) ? (s.required as unknown[]).map(String) : [];
  return Object.entries(props).map(([key, raw]) => {
    const p = rec(raw);
    const options = Array.isArray(p.enum) ? (p.enum as unknown[]).map(String) : undefined;
    const type: ElicitationField["type"] = options
      ? "enum"
      : p.type === "boolean"
        ? "boolean"
        : p.type === "number" || p.type === "integer"
          ? "number"
          : "string";
    const def = p.default;
    return {
      key,
      title: text(p.title, key),
      type,
      description: typeof p.description === "string" ? p.description : undefined,
      required: required.includes(key),
      options,
      default: typeof def === "string" || typeof def === "number" || typeof def === "boolean" ? def : undefined,
    };
  });
}

const APPROVAL_STATUSES = ["pending", "approved", "denied", "always", "expired"] as const;
const ELICIT_STATUSES = ["pending", "answered", "declined", "expired"] as const;

/** ISO string or number to epoch seconds. */
export function toSeconds(v: unknown): number | undefined {
  if (typeof v === "number" && Number.isFinite(v)) return v > 1e11 ? v / 1000 : v;
  if (typeof v === "string" && v) {
    const t = Date.parse(v);
    if (Number.isFinite(t)) return t / 1000;
  }
  return undefined;
}

/** `GET /api/approvals` / `/api/inbox` rows: `{id, tool, args_preview, args, risk, status, source, session_id, created_at}`. SSE `approval_required` uses `approval_id` and `preview`. */
export function normalizeApproval(raw: unknown): ApprovalDoc {
  const r = rec(raw);
  const status = text(r.status, "pending");
  const source = text(r.source);
  const connector = typeof r.connector === "string" ? r.connector : source.includes(":") ? source.split(":")[0] : undefined;
  return {
    id: text(r.id ?? r.approval_id),
    tool: text(r.tool ?? r.tool_name),
    connector: connector || undefined,
    account: typeof r.account === "string" ? r.account : undefined,
    preview: text(r.preview ?? r.args_preview ?? r.summary, text(r.tool)),
    args: r.args,
    risk: typeof r.risk === "string" && r.risk ? r.risk : undefined,
    session_id: typeof r.session_id === "string" ? r.session_id : undefined,
    status: (APPROVAL_STATUSES as readonly string[]).includes(status) ? (status as ApprovalDoc["status"]) : "pending",
    created_at: toSeconds(r.created_at),
  };
}

/** `GET /api/elicitations` rows and the SSE `elicitation_request`: `{id, connection_id, server, message, schema}`. */
export function normalizeElicitation(raw: unknown): ElicitationDoc {
  const r = rec(raw);
  const status = text(r.status, "pending");
  const server = text(r.server ?? r.connector);
  return {
    id: text(r.id ?? r.elicitation_id),
    message: text(r.message),
    fields: Array.isArray(r.fields) ? (r.fields as ElicitationField[]) : fieldsFromSchema(r.schema ?? r.requested_schema),
    connector: server || undefined,
    status: (ELICIT_STATUSES as readonly string[]).includes(status) ? (status as ElicitationDoc["status"]) : "pending",
    created_at: toSeconds(r.created_at),
  };
}

/** Notification rows: `{id, kind, title, body, link, read, created_at}` (no level; derived from the kind). */
export function normalizeNotice(raw: unknown): NoticeDoc {
  const r = rec(raw);
  const kind = text(r.kind);
  const level = text(r.level) || (/error|fail|reauth|expired/.test(kind) ? "error" : /changed|elicitation|approval/.test(kind) ? "warning" : "info");
  const link = text(r.link);
  const m = /^\/connectors\/([^/?#]+)/.exec(link);
  return {
    id: text(r.id),
    title: text(r.title ?? r.message, "Notice"),
    body: typeof r.body === "string" && r.body ? r.body : undefined,
    level: level === "warning" || level === "error" ? level : "info",
    kind: kind || undefined,
    link: link || undefined,
    connection: m ? decodeURIComponent(m[1]) : undefined,
    connector: typeof r.connector === "string" ? r.connector : undefined,
    created_at: toSeconds(r.created_at),
    read: r.read === true,
  };
}

/**
 * `GET /api/inbox` is `{approvals, notifications, unread}` (pending approvals only). MCP elicitations
 * live at `GET /api/elicitations` and are passed in separately. Unknown or id-less rows are dropped.
 */
export function normalizeInbox(raw: unknown, elicitations: unknown = null): InboxDoc {
  const r = rec(raw);
  return {
    approvals: unwrapList<unknown>(r.approvals, "approvals").map(normalizeApproval).filter((a) => a.id),
    elicitations: unwrapList<unknown>(elicitations, "elicitations").map(normalizeElicitation).filter((e) => e.id),
    notices: unwrapList<unknown>(r.notifications, "notifications").map(normalizeNotice).filter((n) => n.id),
  };
}

/** Badge count: things waiting on the person. Notices count until read. */
export function unreadCount(inbox: InboxDoc, readNotices: ReadonlySet<string> = new Set()): number {
  return (
    inbox.approvals.filter((a) => a.status === "pending").length +
    inbox.elicitations.filter((e) => e.status === "pending").length +
    inbox.notices.filter((n) => !n.read && !readNotices.has(n.id)).length
  );
}

/** Form values to the typed answer the server expects; null when a required field is empty or invalid. */
export function elicitationAnswer(
  fields: ElicitationField[],
  values: Record<string, string | boolean>,
): Record<string, string | number | boolean> | null {
  const out: Record<string, string | number | boolean> = {};
  for (const f of fields) {
    const v = values[f.key] ?? f.default ?? (f.type === "boolean" ? false : "");
    if (f.type === "boolean") {
      out[f.key] = Boolean(v);
    } else if (v === "") {
      if (f.required) return null;
    } else if (f.type === "number") {
      const n = Number(v);
      if (!Number.isFinite(n)) return null;
      out[f.key] = n;
    } else out[f.key] = String(v);
  }
  return out;
}

/* ── Compact tool-call cards for connector tools ─────────────────────────── */

const LABELS: Record<string, string> = {
  gmail: "Gmail",
  calendar: "Calendar",
  drive: "Drive",
  docs: "Google Docs",
  sheets: "Sheets",
  google: "Google",
  notion: "Notion",
  telegram: "Telegram",
  github: "GitHub",
  linear: "Linear",
  slack: "Slack",
  discord: "Discord",
  sentry: "Sentry",
  vercel: "Vercel",
  supabase: "Supabase",
  cloudflare: "Cloudflare",
  asana: "Asana",
  atlassian: "Atlassian",
  jira: "Jira",
  confluence: "Confluence",
  monday: "monday",
  airtable: "Airtable",
  stripe: "Stripe",
  hubspot: "HubSpot",
  intercom: "Intercom",
  webhook: "Webhook",
  http: "HTTP",
};

const VERBS: Record<string, [string, string]> = {
  search: ["Searching", "Searched"],
  find: ["Searching", "Searched"],
  query: ["Querying", "Queried"],
  list: ["Listing", "Listed"],
  get: ["Reading", "Read"],
  read: ["Reading", "Read"],
  fetch: ["Reading", "Read"],
  create: ["Creating", "Created"],
  add: ["Adding", "Added"],
  append: ["Appending to", "Appended to"],
  update: ["Updating", "Updated"],
  send: ["Sending", "Sent"],
  post: ["Posting", "Posted"],
  reply: ["Replying", "Replied"],
  delete: ["Deleting", "Deleted"],
  remove: ["Removing", "Removed"],
  ask: ["Asking", "Asked"],
};

const READ_VERBS = new Set(["search", "find", "query", "list", "get", "read", "fetch"]);

export interface ConnectorToolInfo {
  connector: string;
  label: string;
  title: string;
  /** e.g. "12 results"; null when the result has no countable shape. */
  summary: string | null;
}

export function resultCount(result: string | undefined): number | null {
  if (!result) return null;
  let v: unknown;
  try {
    v = JSON.parse(result);
  } catch {
    return null;
  }
  if (Array.isArray(v)) return v.length;
  const r = rec(v);
  if (typeof r.total === "number") return r.total;
  if (Array.isArray(r.items)) return r.items.length;
  if (Array.isArray(r.results)) return r.results.length;
  return null;
}

/** `gmail_search` becomes "Searched Gmail · 12 results". Null when the name is not a known connector tool. */
export function describeConnectorTool(name: string, status: "running" | "done" | "error", result?: string): ConnectorToolInfo | null {
  const [prefix, verb, ...rest] = name.toLowerCase().split("_");
  const label = LABELS[prefix];
  if (!label || !verb) return null;
  const v = VERBS[verb];
  const object = rest.join(" ");
  const phrase = v ? v[status === "running" ? 0 : 1] : verb.charAt(0).toUpperCase() + verb.slice(1);
  const title = object ? `${phrase} ${object} in ${label}` : `${phrase} ${label}`;
  const n = status === "done" && READ_VERBS.has(verb) ? resultCount(result) : null;
  return { connector: prefix, label, title, summary: n === null ? null : `${n} ${n === 1 ? "result" : "results"}` };
}
