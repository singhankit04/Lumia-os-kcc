import { ApiError, API_URL, api } from "@/lib/api";
import type { IDEProject, IDETemplate, SandboxStatus, TreeEntry } from "./types";

const base = (id: string) => `/api/ide/projects/${id}`;
const q = encodeURIComponent;

export interface RunResult {
  exit_code: number;
  output: string;
  error?: string;
}

export const ideApi = {
  templates: () => api.get<IDETemplate[]>("/api/ide/templates"),
  projects: () => api.get<IDEProject[]>("/api/ide/projects"),
  create: (name: string, template: string) => api.post<IDEProject>("/api/ide/projects", { name, template }),
  get: (id: string) => api.get<IDEProject>(base(id)),
  remove: (id: string) => api.del<{ deleted: boolean }>(base(id)),
  tree: (id: string, path: string, showIgnored: boolean) =>
    api.get<{ path: string; entries: TreeEntry[] }>(`${base(id)}/tree?path=${q(path)}&show_ignored=${showIgnored}`),
  read: (id: string, path: string) => api.get<{ path: string; content: string }>(`${base(id)}/file?path=${q(path)}`),
  write: (id: string, path: string, content: string) => api.put<{ ok: boolean; path: string }>(`${base(id)}/file`, { path, content }),
  fs: (id: string, op: "mkdir" | "rename" | "delete", path: string, newPath?: string) =>
    api.post<{ ok: boolean }>(`${base(id)}/fs`, { op, path, ...(newPath ? { new_path: newPath } : {}) }),
  run: (id: string, command: string, cwd = "") => api.post<RunResult>(`${base(id)}/run`, { command, cwd, timeout: 120 }),
  preview: (id: string, port: number) => api.get<{ port: number; url: string }>(`${base(id)}/preview?port=${port}`),
  sandbox: (id: string) => api.get<SandboxStatus>(`${base(id)}/sandbox`),
  startSandbox: (id: string) => api.post<SandboxStatus>(`${base(id)}/sandbox/start`),
  stopSandbox: (id: string) => api.post<SandboxStatus>(`${base(id)}/sandbox/stop`),
  /** Downloads the project zip through an authenticated fetch and saves it. */
  download: async (id: string, name: string) => {
    const res = await fetch(`${API_URL}${base(id)}/download`, { credentials: "include" });
    if (!res.ok) throw new ApiError(res.status, res.status === 413 ? "Project too large to download" : "Download failed");
    const blob = await res.blob();
    const href = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = href;
    a.download = `${name.replace(/[^\w-]+/g, "_") || "project"}.zip`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(href), 1000);
  },
};

/** Human-readable message, with the sandbox-unavailable case called out. */
export function describeError(e: unknown): { message: string; sandbox: boolean } {
  if (e instanceof ApiError) {
    if (e.status === 503) return { message: e.message.replace(/^Sandbox unavailable:\s*/i, "The sandbox is unavailable: "), sandbox: true };
    if (e.status === 413) return { message: "That file is too large to open in the editor.", sandbox: false };
    return { message: e.message, sandbox: false };
  }
  return { message: "Could not reach Lumia.", sandbox: false };
}
