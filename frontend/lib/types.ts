/** Matches the backend `app_id` values (docs/prd2.md §6). */
export type AppId =
  | "assistant"
  | "ide"
  | "video"
  | "research"
  | "data"
  | "browser"
  | "docs"
  | "designer"
  | "files"
  | "crew"
  | "memory"
  | "codegen"
  | "automation"
  | "settings";

export interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface Size {
  w: number;
  h: number;
}

export type ThemePref = "auto" | "light" | "dark";
export type WallpaperPref = "auto" | "obsidian" | "dune" | "ember";

export interface Prefs {
  theme: ThemePref;
  wallpaper: WallpaperPref;
  /** 0.6 to 1.4, scales every backdrop blur (the "Clarity" slider). */
  clarity: number;
  reduceMotion: boolean;
  reduceTransparency: boolean;
  /** Voice (hooks/useVoice.ts). The mic stays off until the user enables it. */
  voiceEnabled: boolean;
  /** Listen for "OK Lumia" while voiceEnabled. */
  voiceWake: boolean;
  /** Speak replies aloud. */
  voiceReplies: boolean;
  /** BCP-47 tag for recognition; default is the browser language. */
  voiceLang?: string;
  /** Browser (fallback) voice name; default is the most natural voice for the language. */
  voiceName?: string;
  /** Assistant voice id on the server (e.g. "autumn", "luna"); empty = server default. */
  ttsVoice?: string;
  /** Push-to-talk shortcut, e.g. "Alt+Space". */
  voiceShortcut?: string;
  /** Prefer Groq Whisper (/api/audio/transcribe) for push-to-talk even when SpeechRecognition exists. */
  voiceUseWhisper?: boolean;
}

export interface WindowState {
  id: AppId;
  status: "open" | "minimized";
  maximized: boolean;
  rect: Rect;
  restoreRect?: Rect;
  z: number;
}

export type ExitKind = "close" | "minimize";

/** What the window renders for an app. */
export type AppKind =
  | "chat" /* generic agent chat fallback */
  | "assistant"
  | "research"
  | "data"
  | "designer"
  | "crew"
  | "create"
  | "browser"
  | "ide"
  | "video"
  | "docs"
  | "files"
  | "memory"
  | "automation"
  | "settings";

export interface AppMeta {
  id: AppId;
  name: string;
  short: string;
  description: string;
  kind: AppKind;
  /** Codicon name for small UI glyphs (menus, Spotlight). The dock mark is drawn by components/icons/AppIcon. */
  codicon: string;
  /** CSS color: the tint of this app's glass icon. */
  tone: string;
  /** Glyph color on the tone: dark ink for light tones. */
  glyph: "light" | "dark";
  size: Size;
  min: Size;
  /** Shown in the dock. Others stay reachable from Spotlight. */
  dock: boolean;
  emptyTitle: string;
  placeholder: string;
  suggestions: string[];
}

/* ── Auth ─────────────────────────────────────────────────────────────────── */

export interface User {
  id: string;
  email: string;
  name: string;
  role: "admin" | "user";
  /** Set once the Setup Assistant has been completed (server-side, so a new browser skips it). */
  onboarded?: boolean;
  prefs?: Record<string, unknown>;
}

/* ── Agent streaming (backend runtime/agent_runner.py + app UI events) ───── */

export type StreamEvent =
  | { type: "stream_start"; turn: number; step: number; session_id: string }
  | { type: "text_delta"; text: string; session_id: string }
  | { type: "tool_call_start"; tool_call_id: string; name: string; args: unknown; session_id: string }
  | { type: "tool_result"; tool_call_id: string; name: string; result: string; is_error: boolean; session_id: string }
  | { type: "stream_end"; reason: string; session_id: string }
  | { type: "file_changed"; path: string }
  | { type: "file_deleted"; path: string }
  | { type: "fs_changed" }
  | { type: "preview_ready"; url: string; port: number }
  | { type: "timeline_patch"; ops: TimelineOp[]; timeline: unknown }
  | { type: "doc_changed"; doc_id: string }
  | { type: "chart"; asset_id: string; url: string }
  | { type: "image_generated"; asset_id: string; url: string }
  | { type: "plan"; plan: unknown }
  | { type: "render_started"; job_id: string }
  | { type: "sub_agent_done"; app_id: string; sub_session_id: string; ui_events: number }
  | { type: "approval_required"; approval_id: string; tool: string; tool_call_id: string; preview: string; args: unknown; risk: string; tainted: boolean; session_id: string }
  | { type: "approval_resolved"; approval_id: string; status: string; tool: string; session_id: string }
  | { type: "connector_auth_required"; connector: string; connection_id: string }
  | { type: "elicitation_request"; id: string; connection_id: string; server: string; message: string; schema: unknown }
  | { type: "retry"; kind: string; attempt: number; delay: number; session_id: string }
  | { type: "error"; kind: string; message: string; retryable: boolean; session_id: string }
  | { type: "usage"; input_tokens?: number; output_tokens?: number; total_tokens?: number; turn?: number; step?: number; session_id: string }
  | { type: string; [k: string]: unknown };

export interface TimelineOp {
  op: "add" | "update" | "remove" | "add_track" | "canvas";
  [k: string]: unknown;
}

export type MessagePart =
  | { type: "text"; text: string }
  | {
      type: "tool";
      id: string;
      name: string;
      args: unknown;
      status: "running" | "done" | "error";
      result?: string;
    }
  | { type: "image"; url: string; kind: "chart" | "image" }
  | { type: "plan"; plan: unknown }
  | ({ type: "approval" } & ApprovalDoc)
  | ({ type: "elicitation" } & ElicitationDoc)
  | { type: "connector_auth"; connector: string; name: string; reason: string };

export interface UIMessage {
  id: string;
  role: "user" | "assistant";
  parts: MessagePart[];
}

export interface AgentSessionState {
  key: string;
  appId: AppId;
  projectId: string | null;
  sessionId: string | null;
  messages: UIMessage[];
  status: "idle" | "connecting" | "streaming" | "error";
  error: string | null;
  /** True once history was restored (or a fresh session confirmed). */
  ready: boolean;
  step: number;
  /** Latest human-readable activity, for the Control Center. */
  activity: string;
  /** Quiet status from `retry` / `error` stream events ("Retrying (2)", provider error text). */
  notice: string | null;
}

/* ── LLM Providers & Dynamic Catalog ──────────────────────────────────────── */

export type KeyProvider = "groq" | "google" | "cloudflare" | "nvidia";
export type LLMProviderId = "auto" | KeyProvider;
export type CredentialSource = "auto" | "user" | "lumia";

export interface LLMModelCapabilities {
  supports_chat: boolean;
  supports_streaming: boolean;
  supports_tools: boolean;
  supports_structured_output: boolean;
  supports_vision: boolean;
  supports_reasoning: boolean;
  context_window: number;
  max_output_tokens: number;
}

export interface LLMModelDoc {
  endpoint_id: string;
  provider: KeyProvider;
  model_id: string;
  logical_model_id: string;
  display_name: string;
  capabilities: LLMModelCapabilities;
  intelligence_score: number;
  speed_score: number;
  status: string;
  available: boolean;
  user_has_key: boolean;
  lumia_has_key: boolean;
  credential_source: "user" | "lumia" | "requires_key";
}

export interface LLMProviderStatusDoc {
  provider: KeyProvider;
  display_name: string;
  description: string;
  auth_strategy: "api_key" | "cloudflare_token";
  requires_key_for_discovery: boolean;
  user_configured: boolean;
  user_key_count: number;
  lumia_available: boolean;
  available: boolean;
  server_pool: {
    total_keys: number;
    hot_keys: number;
    cooling_keys: number;
    dead_keys: number;
  };
}

export interface LLMSelectionDoc {
  provider: LLMProviderId;
  model: string;
  credential_source: CredentialSource;
}

export interface WhisperModelDoc {
  id: string;
  provider?: KeyProvider;
  kind?: "stt" | "tts";
  display_name?: string;
  owned_by: string;
  context_window: number;
  available?: boolean;
  user_has_key?: boolean;
  lumia_has_key?: boolean;
}

export interface AudioSelectionDoc {
  stt_provider: LLMProviderId;
  stt_model: string;
  tts_provider: LLMProviderId | "openai";
  tts_model: string;
}

/* ── Connectors, approvals, inbox (docs/prd3.md §5, §13) ─────────────────── */

export type ConnectorCategory = "productivity" | "communication" | "developer" | "data" | "custom";
export type ConnectorAuth = "oauth" | "mcp" | "telegram" | "api_key" | "none";
export type ConnectionStatus = "active" | "needs_reauth" | "error" | "pending" | "disabled";
export type ToolPolicy = "auto" | "ask" | "off";
export type ToolClass = "read" | "write" | "destructive";

/** One catalog entry (normalised from `GET /api/connectors` and its `presets`). */
export interface ConnectorDoc {
  id: string;
  name: string;
  description: string;
  category: ConnectorCategory;
  /** How a user connects: OAuth popup, remote MCP URL, Telegram link, ... */
  auth: ConnectorAuth;
  icon?: string;
  /** Prefilled URL for MCP presets. */
  mcp_url?: string;
  /** Set on one-click MCP presets (`GET /api/connectors` `presets[]`). */
  preset?: string;
  /** What the connector can read and do, as plain sentences (catalog `access`). */
  access?: string[];
  /** The user's connections of this connector (empty when not connected). */
  connections?: ConnectionDoc[];
}

export interface ToolDoc {
  name: string;
  description: string;
  /** Backend `risk` of the tool. */
  class?: ToolClass;
  enabled: boolean;
  policy: ToolPolicy;
}

/** A changed MCP tool definition waiting for re-approval (`config.pending_changes`, rug-pull defence §6.2). */
export interface PendingChange {
  /** The server's own tool name (what `approve-changes` expects). */
  tool: string;
  old: string;
  new: string;
  schema_changed?: boolean;
}

export interface ConnectionDoc {
  id: string;
  connector: string;
  label: string;
  status: ConnectionStatus;
  status_reason?: string | null;
  enabled?: boolean;
  /** Epoch seconds. */
  last_used_at?: number | null;
  created_at?: number;
  server_name?: string | null;
  scopes?: string[];
  tool_count?: number;
  /** Present on the detail endpoint (`tool_list`). */
  tools?: ToolDoc[];
  /** MCP: tool definitions changed since approval. */
  pending_changes?: PendingChange[];
  /** MCP: scopes the server asked for that the user has not granted yet. */
  step_up_scopes?: string[];
  /** MCP: server capabilities (`prompts`, `resources`, ...). */
  capabilities?: Record<string, unknown>;
  mcp_url?: string;
  /** MCP preset id this connection was created from. */
  preset?: string;
}

/** Normalised `POST /api/connections/{connector}/start`. */
export interface StartConnectResponse {
  authorize_url?: string;
  /** Telegram deep link (`deep_link`). */
  telegram_link?: string;
  /** Telegram one-time code. */
  code?: string;
  expires_in?: number;
  /** Connectors without OAuth connect immediately and return the connection. */
  connection?: ConnectionDoc;
}

/** Normalised `POST /api/connections/mcp`: either an authorize URL, or a ready connection. */
export interface McpAddResponse {
  needs_oauth: boolean;
  authorize_url?: string | null;
  state?: string;
  connection_id?: string;
  server_name?: string;
  server_url?: string;
  tools?: ToolDoc[];
  pending_changes?: PendingChange[];
}

export interface RefreshToolsResponse {
  tool_count: number;
  added: string[];
  removed: string[];
  changed: PendingChange[];
  requires_approval: boolean;
}

export interface ActivityRow {
  id: string;
  /** Epoch seconds. */
  ts: number;
  tool: string;
  ok: boolean;
  error_kind?: string | null;
  latency_ms?: number | null;
  args_preview?: string | null;
}

export interface ActivityPage {
  items: ActivityRow[];
  /** Backend pages by `skip`; `next_skip` is set when a full page came back. */
  next_skip?: number | null;
}

export type ApprovalDecision = "approve" | "deny" | "always";
export type ApprovalStatus = "pending" | "approved" | "denied" | "always" | "expired";

export interface ApprovalDoc {
  id: string;
  tool: string;
  connector?: string;
  account?: string;
  preview: string;
  args?: unknown;
  risk?: string;
  session_id?: string;
  status: ApprovalStatus;
  created_at?: number;
}

export interface ElicitationField {
  key: string;
  title: string;
  type: "string" | "number" | "boolean" | "enum";
  description?: string;
  required: boolean;
  options?: string[];
  default?: string | number | boolean;
}

export interface ElicitationDoc {
  id: string;
  message: string;
  fields: ElicitationField[];
  connector?: string;
  status: "pending" | "answered" | "declined" | "expired";
  created_at?: number;
}

export interface NoticeDoc {
  id: string;
  title: string;
  body?: string;
  level: "info" | "warning" | "error";
  connector?: string;
  /** Backend notification `kind` (e.g. `mcp_tools_changed`). */
  kind?: string;
  /** In-app path such as `/connectors/<connection id>`. */
  link?: string;
  /** Connection the notice is about, parsed from `link`. */
  connection?: string;
  /** Epoch seconds. */
  created_at?: number;
  read?: boolean;
}

/* ── Permissions, usage ───────────────────────────────────────────────────── */

export type SessionPermission = "read-only" | "workspace-write" | "full";

export interface UsageDay {
  day: string;
  input_tokens: number;
  output_tokens: number;
  total_tokens: number;
  requests: number;
}

/** `GET /api/usage` */
export interface UsageSummary {
  today: UsageDay & { by_app: Record<string, number> };
  /** 0 = no budget. */
  daily_budget: number;
  /** null = unlimited. */
  remaining: number | null;
  days: UsageDay[];
}

export interface InboxDoc {
  approvals: ApprovalDoc[];
  elicitations: ElicitationDoc[];
  notices: NoticeDoc[];
}
