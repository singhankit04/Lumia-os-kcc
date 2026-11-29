import { normalizeActivity, normalizeCatalog, normalizeConnection, normalizeInbox, normalizeMcpAdd, normalizeRefresh, normalizeStart, unwrapList } from "./connectors";
import type {
  ApprovalDecision,
  AudioSelectionDoc,
  ConnectionDoc,
  ConnectorDoc,
  InboxDoc,
  SessionPermission,
  ToolPolicy,
  UsageSummary,
  CredentialSource,
  KeyProvider,
  LLMModelDoc,
  LLMProviderId,
  LLMProviderStatusDoc,
  LLMSelectionDoc,
  StreamEvent,
  User,
  WhisperModelDoc,
} from "./types";

/** Backend origin. Cookies are host-based (not port-based), so localhost:3000 → localhost:8000 is same-site. */
export const API_URL = (process.env.NEXT_PUBLIC_API_URL ?? "http://localhost:8000").replace(/\/$/, "");

export class ApiError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

/** Fired when a request is unauthorized and the refresh attempt also failed. */
type UnauthorizedHandler = () => void;
let onUnauthorized: UnauthorizedHandler | null = null;
export function setUnauthorizedHandler(fn: UnauthorizedHandler | null) {
  onUnauthorized = fn;
}

function detailOf(body: unknown, fallback: string): string {
  if (body && typeof body === "object" && "detail" in body) {
    const d = (body as { detail: unknown }).detail;
    if (typeof d === "string") return d;
    if (Array.isArray(d) && d[0] && typeof d[0] === "object" && "msg" in d[0]) {
      return String((d[0] as { msg: unknown }).msg);
    }
  }
  return fallback;
}

let refreshing: Promise<boolean> | null = null;

/** One refresh at a time; concurrent 401s share the same attempt (the backend rotates tokens). */
async function refreshSession(): Promise<boolean> {
  refreshing ??= fetch(`${API_URL}/api/auth/refresh`, { method: "POST", credentials: "include" })
    .then((r) => r.ok)
    .catch(() => false)
    .finally(() => {
      setTimeout(() => (refreshing = null), 0);
    });
  return refreshing;
}

async function raw(path: string, init: RequestInit = {}, retry = true): Promise<Response> {
  const res = await fetch(`${API_URL}${path}`, { credentials: "include", ...init });
  if (res.status === 401 && retry && !path.startsWith("/api/auth/")) {
    if (await refreshSession()) return raw(path, init, false);
    onUnauthorized?.();
  }
  return res;
}

async function request<T>(method: string, path: string, body?: unknown): Promise<T> {
  const isForm = typeof FormData !== "undefined" && body instanceof FormData;
  const res = await raw(path, {
    method,
    headers: body !== undefined && !isForm ? { "Content-Type": "application/json" } : undefined,
    body: body === undefined ? undefined : isForm ? (body as FormData) : JSON.stringify(body),
  });
  const text = await res.text();
  let data: unknown = null;
  if (text) {
    try {
      data = JSON.parse(text);
    } catch {
      data = text;
    }
  }
  if (!res.ok) throw new ApiError(res.status, detailOf(data, res.statusText || "Request failed"));
  return data as T;
}

export const api = {
  get: <T>(path: string) => request<T>("GET", path),
  post: <T>(path: string, body?: unknown) => request<T>("POST", path, body ?? {}),
  put: <T>(path: string, body?: unknown) => request<T>("PUT", path, body),
  patch: <T>(path: string, body?: unknown) => request<T>("PATCH", path, body),
  del: <T>(path: string) => request<T>("DELETE", path),
  /** Absolute URL for <img>/<video>/<a href>: cookies authorize it. */
  url: (path: string) => `${API_URL}${path}`,
};

/** WebSocket URL on the backend; the access cookie rides along. */
export function wsUrl(path: string): string {
  return API_URL.replace(/^http/, "ws") + path;
}

/* ── Auth ─────────────────────────────────────────────────────────────────── */

export const authApi = {
  me: () => api.get<User>("/api/auth/me"),
  login: (email: string, password: string) => api.post<User>("/api/auth/login", { email, password }),
  signup: (name: string, email: string, password: string) =>
    api.post<User>("/api/auth/signup", { name, email, password }),
  logout: () => api.post<{ ok: true }>("/api/auth/logout"),
  patchMe: (body: { onboarded?: boolean; prefs?: Record<string, unknown> }) => api.patch<User>("/api/auth/me", body),
  /** Try to resume a session from the refresh cookie. */
  refresh: refreshSession,
};

/* ── Agent sessions ───────────────────────────────────────────────────────── */

export interface SessionEventDoc {
  seq: number;
  type: string;
  data: Record<string, unknown>;
  timestamp: number;
  surface_op: string;
}

export interface SessionDoc {
  session_id: string;
  app_id: string;
  created_at: number;
  turn_count: number;
  meta: Record<string, unknown>;
  events: SessionEventDoc[];
}

export const sessionsApi = {
  create: (appId: string, projectId?: string | null, opts?: { provider?: string; model?: string }) =>
    api.post<{ session_id: string; app_id: string; project_id: string | null }>("/api/sessions", {
      app_id: appId,
      ...(projectId ? { project_id: projectId } : {}),
      ...(opts?.provider ? { provider: opts.provider } : {}),
      ...(opts?.model ? { model: opts.model } : {}),
    }),
  get: (id: string) => api.get<SessionDoc>(`/api/sessions/${id}`),
  setModel: (id: string, provider: string, model: string) =>
    api.patch<{ session_id: string; provider: string; model: string }>(`/api/sessions/${id}/model`, { provider, model }),
  remove: (id: string) => api.del<{ deleted: boolean }>(`/api/sessions/${id}`),
  /** Stop the running turn (model stream or tool); the turn ends with reason `cancelled`. */
  cancel: (id: string) => api.post<{ session_id: string; cancelled: boolean }>(`/api/sessions/${id}/cancel`),
  setPermissions: (id: string, permissions: SessionPermission) =>
    api.patch<{ session_id: string; permissions: SessionPermission }>(`/api/sessions/${id}/permissions`, { permissions }),
};

/* ── Dynamic LLM Catalog & Selection ──────────────────────────────────────── */

export const llmApi = {
  providers: () => api.get<{ providers: LLMProviderStatusDoc[] }>("/api/llm/providers"),
  models: (params?: { provider?: LLMProviderId; availableOnly?: boolean; refresh?: boolean; q?: string }) => {
    const qs = new URLSearchParams();
    if (params?.provider && params.provider !== "auto") qs.set("provider", params.provider);
    if (params?.availableOnly) qs.set("available_only", "true");
    if (params?.refresh) qs.set("refresh", "true");
    if (params?.q) qs.set("q", params.q);
    const suffix = qs.toString() ? `?${qs.toString()}` : "";
    return api.get<{ models: LLMModelDoc[]; count: number }>(`/api/llm/models${suffix}`);
  },
  discover: (body: { provider: KeyProvider; api_key?: string; account_id?: string }) =>
    api.post<{ provider: KeyProvider; count: number; models: Array<{ endpoint_id: string; provider: KeyProvider; model_id: string; display_name: string }> }>(
      "/api/llm/discover",
      body,
    ),
  getSelection: () => api.get<LLMSelectionDoc>("/api/llm/selection"),
  setSelection: (body: { provider: LLMProviderId; model: string; credential_source?: CredentialSource }) =>
    api.put<LLMSelectionDoc>("/api/llm/selection", body),
  status: () => api.get<{ providers: Record<string, unknown>; sync_logs: unknown[]; recent_traces: unknown[] }>("/api/llm/status"),
};

export const audioApi = {
  whisperModels: () =>
    api.get<{
      stt_models: WhisperModelDoc[];
      tts_models: WhisperModelDoc[];
      models: WhisperModelDoc[];
      selection: AudioSelectionDoc;
      active_model: string;
      configured: boolean;
    }>("/api/audio/models"),
  setSelection: (body: Partial<AudioSelectionDoc>) => api.put<AudioSelectionDoc>("/api/audio/selection", body),
  /** Natural speech for one sentence. Rejects when the backend has no working voice (callers fall back to the browser's). */
  async speak(text: string, voice: string | undefined, signal: AbortSignal): Promise<Blob> {
    const res = await raw("/api/audio/speak", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ text, voice: voice ?? "" }),
      signal,
    });
    if (!res.ok) throw new ApiError(res.status, res.statusText || "Speech unavailable");
    return res.blob();
  },
};

/* ── Connectors, approvals, inbox (backend/connector/api.py, mcp.py, api/sessions.py) ─ */

export interface ConnectionPatch {
  label?: string;
  enabled?: boolean;
  /** Per-tool overrides; the backend keeps `enabled` and `policy` (auto | ask | off). */
  tools?: Record<string, { enabled?: boolean; policy?: ToolPolicy }>;
}

const missing = (e: unknown) => e instanceof ApiError && (e.status === 404 || e.status === 501);
const enc = encodeURIComponent;

export const connectorsApi = {
  /** Catalog (`connectors` + one-click MCP `presets`) with the user's connections folded in. */
  catalog: async (): Promise<ConnectorDoc[]> => {
    try {
      return normalizeCatalog(await api.get<unknown>("/api/connectors"));
    } catch (e) {
      if (missing(e)) return [];
      throw e;
    }
  },
  connections: async (): Promise<ConnectionDoc[]> => {
    try {
      return unwrapList<unknown>(await api.get<unknown>("/api/connections"), "connections").map(normalizeConnection);
    } catch (e) {
      if (missing(e)) return [];
      throw e;
    }
  },
  get: async (id: string) => normalizeConnection(await api.get<unknown>(`/api/connections/${enc(id)}`)),
  start: async (connector: string, body?: { connection_id?: string; redirect_after?: string }) =>
    normalizeStart(await api.post<unknown>(`/api/connections/${enc(connector)}/start`, body)),
  addMcp: async (body: {
    url: string;
    transport?: "auto" | "http" | "sse";
    headers?: Record<string, string>;
    client_id?: string;
    client_secret?: string;
    name?: string;
    redirect_after?: string;
  }) => normalizeMcpAdd(await api.post<unknown>("/api/connections/mcp", body)),
  /** Re-authorise an MCP connection with the scopes the server asked for (step-up). */
  stepUp: async (id: string, body?: { scopes?: string[]; redirect_after?: string }) =>
    normalizeStart(await api.post<unknown>(`/api/connections/mcp/${enc(id)}/step-up`, body)),
  /** Accept changed tool definitions (all, or the named server tools). */
  approveChanges: (id: string, tools?: string[]) =>
    api.post<{ approved: boolean; remaining: unknown[] }>(`/api/connections/mcp/${enc(id)}/approve-changes`, tools ? { tools } : {}),
  prompts: (id: string) => api.get<{ prompts: { name: string; description?: string; arguments: { name: string; description?: string; required: boolean }[] }[] }>(`/api/connections/mcp/${enc(id)}/prompts`),
  getPrompt: (id: string, name: string, args: Record<string, string>) =>
    api.post<{ description?: string; messages: { role: string; text: string }[] }>(`/api/connections/mcp/${enc(id)}/prompts/${enc(name)}`, { arguments: args }),
  resources: (id: string) => api.get<unknown>(`/api/connections/mcp/${enc(id)}/resources`),
  readResource: (id: string, uri: string) => api.post<unknown>(`/api/connections/mcp/${enc(id)}/resources/read`, { uri }),
  patch: async (id: string, body: ConnectionPatch) => normalizeConnection(await api.patch<unknown>(`/api/connections/${enc(id)}`, body)),
  test: async (id: string) => {
    const r = await api.post<{ ok: boolean; status?: string; detail?: string }>(`/api/connections/${enc(id)}/test`);
    return { ok: r.ok, status: r.status, message: r.detail || undefined };
  },
  /** MCP only (other connectors have a fixed tool list and answer 501). */
  refreshTools: async (id: string) => normalizeRefresh(await api.post<unknown>(`/api/connections/${enc(id)}/refresh-tools`)),
  remove: (id: string) => api.del<{ ok: boolean }>(`/api/connections/${enc(id)}`),
  activity: async (id: string, skip = 0, limit = 50) =>
    normalizeActivity(await api.get<unknown>(`/api/connections/${enc(id)}/activity?limit=${limit}&skip=${skip}`), skip, limit),
};

export const approvalsApi = {
  decide: (id: string, decision: ApprovalDecision) => api.post<{ approval_id: string; status: string }>(`/api/approvals/${enc(id)}`, { decision }),
  /** Answer an MCP elicitation; `null` declines it. */
  answer: (id: string, response: Record<string, string | number | boolean> | null) =>
    api.post<{ ok: boolean }>(`/api/elicitations/${enc(id)}`, { response }),
};

export const inboxApi = {
  /** Pending approvals + notifications from `/api/inbox`, and open MCP elicitations from `/api/elicitations`. */
  list: async (): Promise<InboxDoc> => {
    try {
      const [inbox, asks] = await Promise.all([
        api.get<unknown>("/api/inbox"),
        api.get<unknown>("/api/elicitations").catch((e: unknown) => {
          if (missing(e)) return null;
          throw e;
        }),
      ]);
      return normalizeInbox(inbox, asks);
    } catch (e) {
      if (missing(e)) return normalizeInbox(null);
      throw e;
    }
  },
  markRead: (id: string) => api.post<{ ok: boolean }>(`/api/notifications/${enc(id)}/read`),
};

export const usageApi = {
  get: (days = 30) => api.get<UsageSummary>(`/api/usage?days=${days}`),
};

/**
 * POST a message and yield the SSE events. `EventSource` cannot POST, so this reads the
 * response body stream and splits on blank lines.
 */
export async function* streamMessage(
  sessionId: string,
  content: string,
  signal: AbortSignal,
  opts: { voice?: boolean; provider?: string; model?: string } = {},
): AsyncGenerator<StreamEvent> {
  const res = await raw(`/api/sessions/${sessionId}/message`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Accept: "text/event-stream" },
    body: JSON.stringify({
      content,
      ...(opts.voice ? { voice: true } : {}),
      ...(opts.provider ? { provider: opts.provider } : {}),
      ...(opts.model ? { model: opts.model } : {}),
    }),
    signal,
  });
  if (!res.ok || !res.body) {
    let msg = res.statusText || "Request failed";
    try {
      msg = detailOf(await res.json(), msg);
    } catch {
      /* not json */
    }
    throw new ApiError(res.status, msg);
  }
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buf = "";
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    buf += decoder.decode(value, { stream: true });
    let idx: number;
    while ((idx = buf.indexOf("\n\n")) >= 0) {
      const chunk = buf.slice(0, idx);
      buf = buf.slice(idx + 2);
      for (const line of chunk.split("\n")) {
        if (!line.startsWith("data:")) continue;
        const payload = line.slice(5).trim();
        if (!payload || payload === "[DONE]") continue;
        try {
          yield JSON.parse(payload) as StreamEvent;
        } catch {
          /* ignore a malformed frame */
        }
      }
    }
  }
}

/* ── Misc ─────────────────────────────────────────────────────────────────── */

export const healthApi = {
  ping: async () => {
    const t = performance.now();
    const res = await fetch(`${API_URL}/api/health`, { cache: "no-store" });
    if (!res.ok) throw new ApiError(res.status, "Backend unavailable");
    const body = (await res.json()) as { status: string; database?: boolean };
    return { ...body, ms: Math.round(performance.now() - t) };
  },
};
