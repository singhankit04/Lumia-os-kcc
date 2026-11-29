/* Unified search (PRD v3 section 9): types and pure helpers. No imports so node can test it directly. */

export type SearchType = "memory" | "doc" | "file" | "session" | "automation" | "connector";

export interface SearchResult {
  type: SearchType;
  id: string;
  title: string;
  snippet: string;
  score: number;
  link: string;
  meta: Record<string, unknown>;
}

export interface SearchResponse {
  query: string;
  results: SearchResult[];
  groups: Record<string, number>;
  errors: unknown[];
}

export const TYPE_LABEL: Record<SearchType, string> = {
  doc: "Documents",
  memory: "Memory",
  file: "Files",
  session: "Sessions",
  automation: "Automations",
  connector: "Connected apps",
};

export const TYPE_ORDER: SearchType[] = ["doc", "memory", "file", "session", "automation", "connector"];

export const TYPE_ICON: Record<SearchType, string> = {
  doc: "file-text",
  memory: "lightbulb",
  file: "file",
  session: "comment-discussion",
  automation: "zap",
  connector: "plug",
};

/** What to do when a result is chosen. The UI maps this onto launch()/handoff/window.open. */
export type SearchTarget = { kind: "doc"; id: string } | { kind: "automation"; id: string } | { kind: "app"; app: string } | { kind: "url"; url: string };

const APP_IDS = ["assistant", "ide", "video", "research", "data", "browser", "docs", "designer", "files", "crew", "memory", "codegen", "automation", "settings"];

export function targetFor(r: Pick<SearchResult, "type" | "id" | "link" | "meta">): SearchTarget {
  switch (r.type) {
    case "doc":
      return { kind: "doc", id: r.id };
    case "memory":
      return { kind: "app", app: "memory" };
    case "file":
      return { kind: "app", app: "files" };
    case "session": {
      const app = typeof r.meta?.app_id === "string" ? r.meta.app_id : "";
      return { kind: "app", app: APP_IDS.includes(app) ? app : "assistant" };
    }
    case "automation":
      return { kind: "automation", id: r.id }; // opens that workflow in the Automation app
    case "connector":
      return /^https?:\/\//i.test(r.link) ? { kind: "url", url: r.link } : { kind: "app", app: "settings" };
  }
}

/** Keep well-formed rows only; a stale backend should not crash the palette. */
export function normalizeSearch(raw: unknown): SearchResult[] {
  const rows = raw && typeof raw === "object" && Array.isArray((raw as { results?: unknown }).results) ? (raw as { results: unknown[] }).results : [];
  const out: SearchResult[] = [];
  for (const r of rows) {
    if (!r || typeof r !== "object") continue;
    const o = r as Record<string, unknown>;
    if (typeof o.type !== "string" || !TYPE_ORDER.includes(o.type as SearchType) || typeof o.id !== "string") continue;
    out.push({
      type: o.type as SearchType,
      id: o.id,
      title: typeof o.title === "string" && o.title ? o.title : "Untitled",
      snippet: typeof o.snippet === "string" ? o.snippet : "",
      score: typeof o.score === "number" ? o.score : 0,
      link: typeof o.link === "string" ? o.link : "",
      meta: o.meta && typeof o.meta === "object" ? (o.meta as Record<string, unknown>) : {},
    });
  }
  return out;
}

/** Group by type in TYPE_ORDER, best score first inside a group, at most `perType` per group. */
export function groupResults(results: SearchResult[], perType = 4): { type: SearchType; items: SearchResult[] }[] {
  return TYPE_ORDER.map((type) => ({
    type,
    items: results
      .filter((r) => r.type === type)
      .sort((a, b) => b.score - a.score)
      .slice(0, perType),
  })).filter((g) => g.items.length > 0);
}

/** Drop server rows the local palette already shows, so nothing appears twice. */
export function dedupe(results: SearchResult[], seen: Set<string>): SearchResult[] {
  return results.filter((r) => !seen.has(`${r.type}:${r.id}`));
}

/** Only worth a request once there are 2+ characters. */
export function shouldSearch(q: string): boolean {
  return q.trim().length >= 2;
}
