"use client";

import clsx from "clsx";
import {
  Brain,
  Calculator,
  ChevronDown,
  CircleAlert,
  CircleCheck,
  Clock,
  FilePen,
  FileText,
  FolderTree,
  Globe,
  ImagePlus,
  LoaderCircle,
  PlayCircle,
  Search,
  Send,
  Users,
  Wrench,
  type LucideIcon,
} from "lucide-react";
import { useState } from "react";
import { useOS } from "@/hooks/useOS";
import { APPS, resolveAppId } from "@/lib/apps";
import { describeConnectorTool } from "@/lib/connectors";
import { requestOpenProject } from "@/lib/handoff";
import type { MessagePart } from "@/lib/types";

type Tool = Extract<MessagePart, { type: "tool" }>;

interface Meta {
  icon: LucideIcon;
  running: string;
  done: string;
  /** Pick the most telling argument for the subtitle. */
  hint?: (args: Record<string, unknown>) => string;
}

const str = (v: unknown) => (typeof v === "string" ? v : v == null ? "" : JSON.stringify(v));

const META: Record<string, Meta> = {
  web_search: { icon: Search, running: "Searching the web", done: "Searched the web", hint: (a) => str(a.query) },
  fetch_page: { icon: Globe, running: "Reading a page", done: "Read a page", hint: (a) => str(a.url) },
  open_page: { icon: Globe, running: "Reading a page", done: "Read a page", hint: (a) => str(a.url) },
  run_python: { icon: Wrench, running: "Running Python", done: "Ran Python", hint: (a) => str(a.code).split("\n")[0] },
  load_dataset: { icon: FileText, running: "Loading a dataset", done: "Loaded a dataset", hint: (a) => str(a.asset_id) },
  create_plan: { icon: Users, running: "Drafting a plan", done: "Drafted a plan", hint: (a) => str(a.goal) },
  create_doc: { icon: FilePen, running: "Writing a document", done: "Wrote a document", hint: (a) => str(a.title) },
  get_datetime: { icon: Clock, running: "Checking the time", done: "Checked the time" },
  calculate: { icon: Calculator, running: "Calculating", done: "Calculated", hint: (a) => str(a.expression) },
  open_app: { icon: PlayCircle, running: "Opening an app", done: "Opened an app", hint: (a) => str(a.app_name) },
  remember: { icon: Brain, running: "Remembering", done: "Remembered", hint: (a) => str(a.text) },
  recall: { icon: Brain, running: "Recalling", done: "Recalled", hint: (a) => str(a.query) },
  forget: { icon: Brain, running: "Forgetting", done: "Forgot" },
  delegate_to_app: { icon: Send, running: "Handing off", done: "Handed off", hint: (a) => `${str(a.app_id)}: ${str(a.task)}` },
  delegate_parallel: { icon: Users, running: "Delegating in parallel", done: "Delegated in parallel" },
  create_ide_project: { icon: FolderTree, running: "Creating a project", done: "Created a project", hint: (a) => str(a.name) },
  create_video_project: { icon: FolderTree, running: "Creating a video", done: "Created a video", hint: (a) => str(a.name) },
  read_file: { icon: FileText, running: "Reading a file", done: "Read a file", hint: (a) => str(a.path ?? a.asset_id) },
  write_file: { icon: FilePen, running: "Writing a file", done: "Wrote a file", hint: (a) => str(a.path) },
  edit_file: { icon: FilePen, running: "Editing a file", done: "Edited a file", hint: (a) => str(a.path) },
  list_directory: { icon: FolderTree, running: "Listing a folder", done: "Listed a folder", hint: (a) => str(a.path) || "/" },
  run_command: { icon: Wrench, running: "Running a command", done: "Ran a command", hint: (a) => str(a.command) },
  install_packages: { icon: Wrench, running: "Installing packages", done: "Installed packages", hint: (a) => str(a.packages) },
  start_server: { icon: PlayCircle, running: "Starting the server", done: "Started the server", hint: (a) => str(a.command) },
  write_files: { icon: FilePen, running: "Writing files", done: "Wrote files", hint: (a) => (Array.isArray(a.files) ? a.files.map((f: { path?: string }) => f.path).join(", ") : "") },
  search_code: { icon: Search, running: "Searching the code", done: "Searched the code", hint: (a) => str(a.pattern) },
  list_tree: { icon: FolderTree, running: "Listing the project", done: "Listed the project", hint: (a) => str(a.path) || "/" },
  check_url: { icon: Globe, running: "Checking the server", done: "Checked the server", hint: (a) => `:${str(a.port)}${str(a.path)}` },
  verify_page: { icon: Globe, running: "Testing the page in a browser", done: "Tested the page in a browser", hint: (a) => `:${str(a.port)}${str(a.path)}` },
  get_logs: { icon: Wrench, running: "Reading logs", done: "Read logs" },
  delete_path: { icon: FilePen, running: "Deleting", done: "Deleted", hint: (a) => str(a.path) },
  todo_write: { icon: CircleCheck, running: "Updating the plan", done: "Updated the plan", hint: (a) => (Array.isArray(a.todos) ? `${a.todos.length} tasks` : "") },
  generate_image: { icon: ImagePlus, running: "Generating an image", done: "Generated an image", hint: (a) => str(a.prompt) },
};

function humanize(name: string): string {
  const s = name.replace(/_/g, " ");
  return s.charAt(0).toUpperCase() + s.slice(1);
}

function pretty(v: unknown): string {
  if (typeof v === "string") {
    try {
      return JSON.stringify(JSON.parse(v), null, 2);
    } catch {
      return v;
    }
  }
  try {
    return JSON.stringify(v, null, 2);
  } catch {
    return String(v);
  }
}

function jsonOf(s?: string): Record<string, unknown> | null {
  if (!s) return null;
  try {
    const v = JSON.parse(s);
    return v && typeof v === "object" ? (v as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

/** Inline card for one tool call. Status is a glyph and text, never a colored stripe. */
export function ToolCard({ tool }: { tool: Tool }) {
  const [open, setOpen] = useState(false);
  const { launch } = useOS();
  const meta = META[tool.name];
  const Icon = meta?.icon ?? Wrench;
  const args = (tool.args && typeof tool.args === "object" ? tool.args : {}) as Record<string, unknown>;
  // Connector tools (gmail_search, notion_create_page ...) read as "Searched Gmail" with a result count.
  const connectorInfo = meta ? null : describeConnectorTool(tool.name, tool.status, tool.result);
  const title = meta ? (tool.status === "running" ? meta.running : meta.done) : (connectorInfo?.title ?? humanize(tool.name));
  const hint = meta?.hint?.(args) ?? connectorInfo?.summary ?? "";

  // Project-producing tools get an "Open" action that jumps to the app.
  const result = jsonOf(tool.result);
  let openAction: { label: string; run: () => void } | null = null;
  if (tool.status === "done" && result) {
    const projectId = typeof result.project_id === "string" ? result.project_id : null;
    const target =
      tool.name === "create_ide_project" ? "ide" : tool.name === "create_video_project" ? "video" : resolveAppId(str(result.app_id ?? ""));
    if (projectId && (target === "ide" || target === "video")) {
      openAction = {
        label: `Open in ${APPS[target].short}`,
        run: () => {
          requestOpenProject(target, projectId);
          launch(target);
        },
      };
    }
  }

  return (
    <div className="my-1.5 overflow-hidden rounded-[14px] bg-[var(--glass-control)] shadow-[inset_0_0_0_.5px_var(--edge)]">
      <button
        onClick={() => setOpen((o) => !o)}
        aria-expanded={open}
        className="relative flex min-h-11 w-full items-center gap-2.5 px-3 py-2 text-left"
      >
        {tool.status === "running" && (
          <span aria-hidden className="pointer-events-none absolute inset-0 overflow-hidden">
            <span className="absolute inset-y-0 -left-full w-full animate-[shimmer_1.6s_var(--ease)_infinite] bg-gradient-to-r from-transparent via-[var(--accent-soft)] to-transparent" />
          </span>
        )}
        <span className="relative grid size-7 shrink-0 place-items-center rounded-full bg-[var(--glass-control)] text-fg-2">
          <Icon size={14} strokeWidth={1.75} />
        </span>
        <span className="relative min-w-0 flex-1">
          <span className="block truncate text-[13px] leading-tight font-medium">{title}</span>
          {hint && <span className="block truncate text-[12px] leading-tight text-fg-2">{hint}</span>}
        </span>
        <span className="relative flex items-center gap-1.5 text-fg-2">
          {tool.status === "running" && <LoaderCircle size={15} className="animate-spin text-[var(--accent-text)]" />}
          {tool.status === "done" && <CircleCheck size={15} className="text-ok" />}
          {tool.status === "error" && <CircleAlert size={15} className="text-danger" />}
          <ChevronDown size={14} className={clsx("transition-transform", open && "rotate-180")} />
        </span>
      </button>
      {openAction && (
        <div className="px-3 pb-2.5">
          <button onClick={openAction.run} className="btn-primary h-8 rounded-full px-3.5 text-[12.5px] font-semibold">
            {openAction.label}
          </button>
        </div>
      )}
      {open && (
        <div className="border-t border-[var(--edge)] px-3 py-2.5 font-mono text-[11.5px] leading-relaxed">
          <div className="mb-1 text-fg-2">Arguments</div>
          <pre className="max-h-40 overflow-auto whitespace-pre-wrap">{pretty(tool.args)}</pre>
          {tool.result !== undefined && (
            <>
              <div className="mt-2 mb-1 text-fg-2">{tool.status === "error" ? "Error" : "Result"}</div>
              <pre className="max-h-60 overflow-auto whitespace-pre-wrap">{pretty(tool.result).slice(0, 8000)}</pre>
            </>
          )}
        </div>
      )}
    </div>
  );
}
