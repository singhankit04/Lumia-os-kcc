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
  | { type: "plan"; plan: unknown };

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
