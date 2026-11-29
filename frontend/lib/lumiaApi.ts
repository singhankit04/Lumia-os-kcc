import { api } from "./api";
import type { ConsentRequestDoc, CreatedPat, McpClientDoc, PatDoc } from "./lumiaMcp";
import { normalizeSearch, type SearchResponse, type SearchType } from "./search";

export const mcpApi = {
  clients: () => api.get<{ clients: McpClientDoc[]; endpoint: string }>("/api/mcp/clients"),
  revokeClient: (id: string) => api.del<unknown>(`/api/mcp/clients/${encodeURIComponent(id)}`),
  tokens: () => api.get<{ tokens: PatDoc[]; endpoint: string }>("/api/tokens"),
  createToken: (body: { name: string; scopes?: string[]; expires_in_days?: number }) => api.post<CreatedPat>("/api/tokens", body),
  revokeToken: (id: string) => api.del<unknown>(`/api/tokens/${encodeURIComponent(id)}`),
};

export const oauthApi = {
  request: (id: string) => api.get<ConsentRequestDoc>(`/api/oauth/requests/${encodeURIComponent(id)}`),
  consent: (body: { request_id: string; decision: "allow" | "deny"; scopes?: string[] }) => api.post<{ redirect_url: string }>("/api/oauth/consent", body),
};

export const searchApi = {
  async search(q: string, opts: { types?: SearchType[]; limit?: number; deep?: boolean; signal?: AbortSignal } = {}): Promise<SearchResponse> {
    const qs = new URLSearchParams({ q });
    if (opts.types?.length) qs.set("types", opts.types.join(","));
    if (opts.limit) qs.set("limit", String(opts.limit));
    if (opts.deep) qs.set("deep", "true");
    // api.get takes no AbortSignal, so go to fetch directly with the same cookie auth.
    const res = await fetch(api.url(`/api/search?${qs}`), { credentials: "include", signal: opts.signal });
    if (!res.ok) throw new Error(`search failed (${res.status})`);
    const data = (await res.json()) as Partial<SearchResponse>;
    return { query: data.query ?? q, results: normalizeSearch(data), groups: data.groups ?? {}, errors: data.errors ?? [] };
  },
};
