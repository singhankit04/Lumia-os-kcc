export interface IDEProject {
  id: string;
  name: string;
  template: string;
  created_at?: number;
  last_opened_at?: number;
}

export interface IDETemplate {
  id: string;
  files: string[];
}

export interface TreeEntry {
  name: string;
  path: string;
  type: "file" | "dir";
  size?: number;
}

/** Live project events (WebSocket + agent session events), normalized. */
export type IDEEvent =
  | { type: "file_changed"; path: string }
  | { type: "file_deleted"; path: string }
  | { type: "file_renamed"; path: string; old_path: string }
  | { type: "fs_changed" }
  | { type: "preview_ready"; url: string; port: number }
  | { type: "terminal_output"; data: string }
  | { type: "sandbox_stopped"; reason: string }
  | { type: "sandbox_expiring"; seconds: number };

export type BottomTab = "terminal" | "preview" | "output";

export class Emitter<T> {
  private subs = new Set<(e: T) => void>();
  emit(e: T) {
    this.subs.forEach((s) => s(e));
  }
  subscribe(fn: (e: T) => void): () => void {
    this.subs.add(fn);
    return () => {
      this.subs.delete(fn);
    };
  }
}

export function basename(path: string): string {
  const i = path.lastIndexOf("/");
  return i < 0 ? path : path.slice(i + 1);
}

export function dirname(path: string): string {
  const i = path.lastIndexOf("/");
  return i < 0 ? "" : path.slice(0, i);
}

export function joinPath(dir: string, name: string): string {
  return dir ? `${dir}/${name}` : name;
}

const LANGS: Record<string, string> = {
  ts: "typescript", tsx: "typescript", js: "javascript", jsx: "javascript", mjs: "javascript", cjs: "javascript",
  json: "json", md: "markdown", mdx: "markdown", css: "css", scss: "scss", less: "less", html: "html", htm: "html",
  py: "python", rs: "rust", go: "go", java: "java", c: "c", h: "c", cpp: "cpp", cc: "cpp", cs: "csharp", rb: "ruby",
  php: "php", sh: "shell", bash: "shell", zsh: "shell", yml: "yaml", yaml: "yaml", toml: "ini", ini: "ini", xml: "xml",
  svg: "xml", sql: "sql", vue: "html", txt: "plaintext", env: "ini", dockerfile: "dockerfile", graphql: "graphql",
};

export function languageOf(path: string): string {
  const name = basename(path).toLowerCase();
  if (name === "dockerfile") return "dockerfile";
  if (name === "makefile") return "makefile";
  const ext = name.includes(".") ? name.slice(name.lastIndexOf(".") + 1) : "";
  return LANGS[ext] ?? "plaintext";
}

/** Sandboxes are killed after 15 idle minutes; the files live on in the database and are restored on start. */
export interface SandboxStatus {
  status: "running" | "stopped";
  expires_at: string | null;
  idle_sec: number;
}
