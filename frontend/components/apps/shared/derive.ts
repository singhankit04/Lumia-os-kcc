import { API_URL } from "@/lib/api";
import type { MessagePart, UIMessage } from "@/lib/types";

/* Pure helpers that read what an app workspace needs out of an agent session's messages.
   Everything here works for live streams and for history restored from the event log. */

export type ToolPart = Extract<MessagePart, { type: "tool" }>;

export function assetSrc(url: string): string {
  return url.startsWith("http") ? url : `${API_URL}${url}`;
}

export function parseJSON(s?: string): unknown {
  if (!s) return null;
  try {
    return JSON.parse(s);
  } catch {
    return null;
  }
}

const obj = (v: unknown): Record<string, unknown> => (v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {});
const str = (v: unknown): string => (typeof v === "string" ? v : "");

export function toolsOf(messages: UIMessage[]): ToolPart[] {
  const out: ToolPart[] = [];
  for (const m of messages) for (const p of m.parts) if (p.type === "tool") out.push(p);
  return out;
}

export function textOf(m: UIMessage): string {
  return m.parts
    .filter((p): p is Extract<MessagePart, { type: "text" }> => p.type === "text")
    .map((p) => p.text)
    .join("");
}

export function domainOf(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./, "");
  } catch {
    return url;
  }
}

/* ── Research: sources ────────────────────────────────────────────────────── */

export interface Source {
  n: number;
  url: string;
  title: string;
  domain: string;
  snippet: string;
  /** True once the agent opened the page (not just saw it in search results). */
  read: boolean;
}

export interface SourceFeed {
  sources: Source[];
  /** Searches and page reads still in flight, for the live rail. */
  pending: Array<{ id: string; kind: "search" | "read"; label: string }>;
  searches: number;
}

export function extractSources(tools: ToolPart[]): SourceFeed {
  const byUrl = new Map<string, Source>();
  const pending: SourceFeed["pending"] = [];
  let searches = 0;
  const add = (url: string, title: string, snippet: string, read: boolean) => {
    if (!/^https?:/.test(url)) return;
    const key = url.replace(/#.*$/, "").replace(/\/$/, "");
    const cur = byUrl.get(key);
    if (cur) {
      cur.read = cur.read || read;
      if (!cur.title && title) cur.title = title;
      if (!cur.snippet && snippet) cur.snippet = snippet;
      return;
    }
    byUrl.set(key, { n: byUrl.size + 1, url, title: title || domainOf(url), domain: domainOf(url), snippet, read });
  };
  for (const t of tools) {
    const args = obj(t.args);
    if (t.name === "web_search") {
      searches++;
      if (t.status === "running") pending.push({ id: t.id, kind: "search", label: str(args.query) });
      const res = parseJSON(t.result);
      if (Array.isArray(res)) for (const r of res) add(str(obj(r).url), str(obj(r).title), str(obj(r).snippet), false);
    } else if (t.name === "open_page" || t.name === "fetch_page") {
      if (t.status === "running") pending.push({ id: t.id, kind: "read", label: str(args.url) });
      const res = obj(parseJSON(t.result));
      const url = str(res.url) || str(args.url);
      if (t.status === "done" && !res.error) add(url, str(res.title), "", true);
      else if (t.status === "done") add(str(args.url), "", "", false);
    }
  }
  return { sources: [...byUrl.values()], pending, searches };
}

/* ── Report turns ─────────────────────────────────────────────────────────── */

export interface Turn {
  id: string;
  question: string;
  /** The assistant's markdown for this question. */
  text: string;
  tools: ToolPart[];
  live: boolean;
}

/** Pair each user question with the assistant text that answers it. */
export function turnsOf(messages: UIMessage[], busy: boolean): Turn[] {
  const turns: Turn[] = [];
  for (let i = 0; i < messages.length; i++) {
    const m = messages[i];
    if (m.role !== "user") continue;
    const asst: UIMessage[] = [];
    let j = i + 1;
    while (j < messages.length && messages[j].role === "assistant") asst.push(messages[j++]);
    turns.push({
      id: m.id,
      question: textOf(m),
      text: asst.map(textOf).join("\n\n").trim(),
      tools: toolsOf(asst),
      live: busy && j >= messages.length,
    });
  }
  return turns;
}

export interface Heading {
  level: number;
  text: string;
}

/** Headings in document order, skipping code fences. Matches the h1-h3 elements the Markdown renders. */
export function outlineOf(md: string): Heading[] {
  const out: Heading[] = [];
  let fence = false;
  for (const line of md.split("\n")) {
    if (/^\s*```/.test(line)) fence = !fence;
    if (fence) continue;
    const m = /^(#{1,3})\s+(.+?)\s*#*\s*$/.exec(line);
    if (m) out.push({ level: m[1].length, text: m[2].replace(/[*_`[\]]/g, "") });
  }
  return out;
}

/* ── Images and charts ────────────────────────────────────────────────────── */

export interface Picture {
  url: string;
  kind: "chart" | "image";
  prompt: string;
  /** Messages that produced pictures together form a batch (variations). */
  batch: string;
  seq: number;
}

/** Every image or chart in the session, oldest first, from message parts and tool results (history has no image parts). */
export function picturesOf(messages: UIMessage[]): Picture[] {
  const out: Picture[] = [];
  const seen = new Set<string>();
  let seq = 0;
  const push = (url: string, kind: Picture["kind"], prompt: string, batch: string) => {
    if (!url || seen.has(url)) return;
    seen.add(url);
    out.push({ url, kind, prompt, batch, seq: seq++ });
  };
  let lastPrompt = "";
  for (const m of messages) {
    if (m.role === "user") {
      lastPrompt = textOf(m);
      continue;
    }
    for (const p of m.parts) {
      if (p.type === "tool") {
        const args = obj(p.args);
        if (p.name === "generate_image") lastPrompt = str(args.prompt) || lastPrompt;
        const res = obj(parseJSON(p.result));
        if (p.name === "generate_image" && str(res.url)) push(str(res.url), "image", str(args.prompt) || lastPrompt, m.id);
        if (p.name === "run_python" && Array.isArray(res.charts)) {
          for (const c of res.charts) push(str(obj(c).url), "chart", "", m.id);
        }
      } else if (p.type === "image") {
        push(p.url, p.kind, lastPrompt, m.id);
      }
    }
  }
  return out;
}

/* ── Data: notebook ───────────────────────────────────────────────────────── */

export interface Cell {
  id: string;
  kind: "code" | "load";
  code: string;
  status: ToolPart["status"];
  stdout: string;
  stderr: string;
  error: string;
  results: string[];
}

export function cellsOf(tools: ToolPart[]): Cell[] {
  const out: Cell[] = [];
  for (const t of tools) {
    const args = obj(t.args);
    if (t.name === "run_python") {
      const res = obj(parseJSON(t.result));
      out.push({
        id: t.id,
        kind: "code",
        code: str(args.code),
        status: t.status,
        stdout: str(res.stdout),
        stderr: str(res.stderr),
        error: str(res.error) || (t.status === "error" ? str(t.result) : ""),
        results: Array.isArray(res.results) ? res.results.map((r) => (typeof r === "string" ? r : JSON.stringify(r))) : [],
      });
    } else if (t.name === "load_dataset") {
      const res = obj(parseJSON(t.result));
      out.push({
        id: t.id,
        kind: "load",
        code: `load_dataset(${JSON.stringify(str(res.filename) || str(args.asset_id))})`,
        status: t.status,
        stdout: str(res.preview),
        stderr: "",
        error: str(res.error),
        results: [],
      });
    }
  }
  return out;
}

/* ── Crew: plan board ─────────────────────────────────────────────────────── */

export interface PlanStep {
  index: number;
  appId: string;
  task: string;
  projectId: string | null;
  status: "queued" | "running" | "done" | "error";
  result: string;
}

export interface PlanView {
  goal: string;
  steps: PlanStep[];
  outputs: Array<{ appId: string; projectId: string; name: string }>;
}

interface Dispatch {
  appId: string;
  task: string;
  status: PlanStep["status"];
  result: string;
  projectId: string | null;
  used: boolean;
}

function dispatchesOf(tools: ToolPart[]): Dispatch[] {
  const out: Dispatch[] = [];
  const settle = (t: ToolPart, r: Record<string, unknown>): Pick<Dispatch, "status" | "result" | "projectId"> => ({
    status: t.status === "running" ? "running" : str(r.error) || t.status === "error" ? "error" : "done",
    result: str(r.result) || str(r.error),
    projectId: str(r.project_id) || null,
  });
  for (const t of tools) {
    const args = obj(t.args);
    if (t.name === "delegate_to_app") {
      out.push({ appId: str(args.app_id), task: str(args.task), used: false, ...settle(t, obj(parseJSON(t.result))) });
    } else if (t.name === "delegate_parallel") {
      const tasks = Array.isArray(args.tasks) ? args.tasks : [];
      const res = parseJSON(t.result);
      tasks.forEach((task, i) => {
        const r = Array.isArray(res) ? obj(res[i]) : {};
        out.push({ appId: str(obj(task).app_id), task: str(obj(task).task), used: false, ...settle(t, r) });
      });
    }
  }
  return out;
}

export function planOf(messages: UIMessage[]): PlanView | null {
  let plan: Record<string, unknown> | null = null;
  const tools = toolsOf(messages);
  for (const m of messages) for (const p of m.parts) if (p.type === "plan") plan = obj(p.plan);
  if (!plan) {
    // History restore has no plan parts: the create_plan call carries the same payload.
    for (const t of tools) if (t.name === "create_plan" && t.args && typeof t.args === "object") plan = obj(t.args);
  }
  if (!plan) return null;
  const rawSteps = Array.isArray(plan.steps) ? plan.steps : [];
  const dispatches = dispatchesOf(tools);
  const steps: PlanStep[] = rawSteps.map((s, index) => {
    const step = obj(s);
    const appId = str(step.app_id);
    const d = dispatches.find((x) => !x.used && x.appId === appId);
    if (d) d.used = true;
    return {
      index,
      appId,
      task: str(step.task) || str(step.title),
      projectId: str(step.project_id) || d?.projectId || null,
      status: d ? d.status : "queued",
      result: d?.result ?? "",
    };
  });
  const outputs: PlanView["outputs"] = [];
  for (const t of tools) {
    if (t.name !== "create_ide_project" && t.name !== "create_video_project") continue;
    const r = obj(parseJSON(t.result));
    if (str(r.project_id)) outputs.push({ appId: t.name === "create_ide_project" ? "ide" : "video", projectId: str(r.project_id), name: str(r.name) });
  }
  return { goal: str(plan.goal), steps, outputs };
}

/* ── Create: build progress ───────────────────────────────────────────────── */

export interface BuildState {
  project: { id: string; name: string; template: string } | null;
  scaffolded: boolean;
  building: boolean;
  built: boolean;
  failed: string;
}

export function buildOf(tools: ToolPart[]): BuildState {
  const st: BuildState = { project: null, scaffolded: false, building: false, built: false, failed: "" };
  for (const t of tools) {
    const args = obj(t.args);
    const res = obj(parseJSON(t.result));
    if (t.name === "create_ide_project") {
      if (t.status === "done" && str(res.project_id)) {
        st.scaffolded = true;
        st.project = { id: str(res.project_id), name: str(res.name) || str(args.name), template: str(res.template) || str(args.template) };
      } else if (t.status === "error" || str(res.error)) st.failed = str(res.error) || "Could not create the project";
    } else if (t.name === "delegate_to_app" && str(args.app_id) === "ide") {
      if (t.status === "running") st.building = true;
      else if (t.status === "done" && !str(res.error)) st.built = true;
      else st.failed = str(res.error) || "The build stopped early";
    }
  }
  return st;
}
