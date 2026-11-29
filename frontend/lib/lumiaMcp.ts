/* Lumia everywhere (PRD v3 section 6.5): types and pure helpers for the MCP server settings, tokens and OAuth consent.
   No imports, so node's test runner can load it directly (see lumiaMcp.test.ts). */

export interface McpClientDoc {
  id: string;
  client_id: string;
  name: string;
  scopes: string[];
  created_at: string | null;
  last_used_at: string | null;
}

export interface PatDoc {
  id: string;
  name: string;
  prefix: string;
  scopes: string[];
  created_at: string | null;
  last_used_at: string | null;
  expires_at: string | null;
}

export interface CreatedPat extends PatDoc {
  /** The full secret. Only ever returned by the create call. */
  token: string;
}

export interface ConsentRequestDoc {
  id: string;
  client_id: string;
  client_name: string;
  redirect_host: string;
  scopes: string[];
  descriptions: Record<string, string>;
  expires_at: string;
}

export type ServerScope = "read" | "write";

export const SCOPE_LABELS: Record<string, string> = {
  read: "Read your memory, documents, files and sessions",
  write: "Create and change documents and memory, and run automations",
};

export function scopeLabel(scope: string, descriptions?: Record<string, string>): string {
  return descriptions?.[scope] || SCOPE_LABELS[scope] || scope;
}

/** 'write' implies 'read'; unknown scopes are dropped. Mirrors the server's norm_scopes. */
export function normScopes(raw: string[]): ServerScope[] {
  const set = new Set(raw);
  if (set.has("write")) set.add("read");
  return (["read", "write"] as const).filter((s) => set.has(s));
}

/** Scopes to send after the user toggles `scope` on or off in the consent screen. */
export function toggleScope(current: string[], scope: ServerScope, on: boolean): ServerScope[] {
  const set = new Set<string>(current);
  if (on) set.add(scope);
  else {
    set.delete(scope);
    if (scope === "read") set.delete("write");
  }
  return normScopes([...set]);
}

/* Config snippets */

export interface Snippet {
  id: "claude-desktop" | "claude-code" | "cursor";
  title: string;
  hint: string;
  language: "json" | "bash";
  text: string;
}

export function buildSnippets(url: string): Snippet[] {
  const desktop = { mcpServers: { lumia: { command: "npx", args: ["-y", "mcp-remote", url] } } };
  const cursor = { mcpServers: { lumia: { url } } };
  return [
    {
      id: "claude-desktop",
      title: "Claude Desktop",
      hint: "Settings, Developer, Edit config (claude_desktop_config.json). Restart Claude Desktop, then sign in to Lumia when it asks. Or add it as a custom connector with this URL.",
      language: "json",
      text: JSON.stringify(desktop, null, 2),
    },
    {
      id: "claude-code",
      title: "Claude Code",
      hint: "Run once in a terminal, then use /mcp inside Claude Code to sign in.",
      language: "bash",
      text: `claude mcp add --transport http lumia ${url}`,
    },
    {
      id: "cursor",
      title: "Cursor",
      hint: "Add to ~/.cursor/mcp.json (or .cursor/mcp.json in a project).",
      language: "json",
      text: JSON.stringify(cursor, null, 2),
    },
  ];
}

/** For a client that cannot do OAuth: authenticate with a personal access token header. */
export function patHeaderSnippet(url: string): string {
  return JSON.stringify({ mcpServers: { lumia: { url, headers: { Authorization: "Bearer <your token>" } } } }, null, 2);
}

/* Dates */

export function relTime(iso: string | null | undefined, now: number = Date.now()): string {
  if (!iso) return "never";
  const t = Date.parse(iso);
  if (Number.isNaN(t)) return "never";
  const s = Math.max(0, Math.round((now - t) / 1000));
  if (s < 60) return "just now";
  if (s < 3600) return `${Math.floor(s / 60)} min ago`;
  if (s < 86400) return `${Math.floor(s / 3600)} h ago`;
  if (s < 86400 * 30) return `${Math.floor(s / 86400)} d ago`;
  return new Date(t).toLocaleDateString();
}

export function expiryLabel(iso: string | null | undefined, now: number = Date.now()): string {
  if (!iso) return "no expiry";
  const t = Date.parse(iso);
  if (Number.isNaN(t)) return "no expiry";
  if (t <= now) return "expired";
  const d = Math.ceil((t - now) / 86400000);
  return d <= 1 ? "expires today" : `expires in ${d} d`;
}

/* Login redirect (`/login?next=`) */

/** Where to go after signing in. Only same-origin paths and the backend's /oauth/authorize URL are honoured. */
export function safeNext(next: string | null | undefined, apiUrl: string, pageOrigin: string): { kind: "path" | "external"; url: string } | null {
  if (!next || next.length > 4000) return null;
  if (next.startsWith("/") && !next.startsWith("//") && !next.startsWith("/\\")) return { kind: "path", url: next };
  try {
    const u = new URL(next);
    const api = new URL(apiUrl);
    if (u.origin === api.origin && u.pathname === "/oauth/authorize") return { kind: "external", url: u.toString() };
    if (u.origin === pageOrigin) return { kind: "path", url: u.pathname + u.search + u.hash };
  } catch {
    /* not a URL */
  }
  return null;
}
