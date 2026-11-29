"use client";

import clsx from "clsx";
import { ChevronDown, CircleCheck, CircleDashed, LoaderCircle } from "lucide-react";
import { useState } from "react";
import type { MessagePart } from "@/lib/types";
import { ToolCard } from "./ToolCard";

export type ToolPart = Extract<MessagePart, { type: "tool" }>;

interface Todo {
  content: string;
  status: "pending" | "in_progress" | "completed";
}

const WRITE = new Set(["write_file", "write_files", "scaffold"]);
const EDIT = new Set(["edit_file", "delete_path"]);
const READ = new Set(["read_file", "list_directory", "list_tree", "search_code", "get_logs"]);
const RUN = new Set(["run_command", "install_packages", "start_server"]);
const CHECK = new Set(["check_url", "verify_page"]);

const str = (v: unknown) => (typeof v === "string" ? v : "");

/** What the agent is doing right now, in plain words (the most telling argument of the newest call). */
function currentLine(t: ToolPart): string {
  const a = (t.args && typeof t.args === "object" ? t.args : {}) as Record<string, unknown>;
  const files = Array.isArray(a.files) ? (a.files as Array<{ path?: string }>).map((f) => f.path).filter(Boolean) : [];
  switch (t.name) {
    case "write_files":
      return `Writing ${files.slice(0, 3).join(", ")}${files.length > 3 ? ` +${files.length - 3}` : ""}`;
    case "write_file":
      return `Writing ${str(a.path)}`;
    case "edit_file":
      return `Editing ${str(a.path)}`;
    case "read_file":
      return `Reading ${str(a.path)}`;
    case "scaffold":
      return `Setting up the ${str(a.kind)} starter`;
    case "run_command":
      return `Running ${str(a.command).slice(0, 60)}`;
    case "install_packages":
      return "Installing packages";
    case "start_server":
      return "Starting the preview server";
    case "verify_page":
      return "Testing the page in a browser";
    case "check_url":
      return "Checking the server";
    case "search_code":
      return `Searching for ${str(a.pattern).slice(0, 40)}`;
    default:
      return t.name.replace(/_/g, " ");
  }
}

function summarize(tools: ToolPart[]): string {
  const n = (set: Set<string>) => tools.filter((t) => set.has(t.name)).length;
  const files = tools.reduce((sum, t) => {
    if (!WRITE.has(t.name)) return sum;
    const a = (t.args && typeof t.args === "object" ? t.args : {}) as { files?: unknown };
    return sum + (Array.isArray(a.files) ? a.files.length : 1);
  }, 0);
  const bits = [
    files && `wrote ${files} file${files > 1 ? "s" : ""}`,
    n(EDIT) && `edited ${n(EDIT)}×`,
    n(READ) && `read ${n(READ)}`,
    n(RUN) && `ran ${n(RUN)} command${n(RUN) > 1 ? "s" : ""}`,
    n(CHECK) && `checked ${n(CHECK)}×`,
  ].filter(Boolean) as string[];
  const text = bits.length ? bits.join(" · ") : `${tools.length} steps`;
  return text.charAt(0).toUpperCase() + text.slice(1);
}

/** A run of consecutive tool calls collapsed into one row that says what happened and what is happening now. */
export function ToolGroup({ tools }: { tools: ToolPart[] }) {
  const [open, setOpen] = useState(false);
  const running = tools.filter((t) => t.status === "running");
  const failed = tools.filter((t) => t.status === "error").length;
  const latest = running[running.length - 1] ?? tools[tools.length - 1];
  return (
    <div className="my-1.5 overflow-hidden rounded-[14px] bg-[var(--glass-control)] shadow-[inset_0_0_0_.5px_var(--edge)]">
      <button onClick={() => setOpen((o) => !o)} aria-expanded={open} className="flex min-h-11 w-full items-center gap-2.5 px-3 py-2 text-left">
        <span className="grid size-7 shrink-0 place-items-center rounded-full bg-[var(--glass-control)] text-fg-2">
          {running.length ? <LoaderCircle size={14} className="animate-spin text-[var(--accent-text)]" /> : <CircleCheck size={14} className="text-ok" />}
        </span>
        <span className="min-w-0 flex-1">
          <span className="block truncate text-[13px] leading-tight font-medium">{running.length ? currentLine(latest) : summarize(tools)}</span>
          <span className="block truncate text-[12px] leading-tight text-fg-2">
            {running.length ? summarize(tools) : failed ? `${failed} step${failed > 1 ? "s" : ""} needed a retry` : `${tools.length} steps`}
          </span>
        </span>
        <ChevronDown size={14} className={clsx("shrink-0 text-fg-2 transition-transform", open && "rotate-180")} />
      </button>
      {open && (
        <div className="border-t border-[var(--edge)] px-2 py-1">
          {tools.map((t) => (
            <ToolCard key={t.id} tool={t} />
          ))}
        </div>
      )}
    </div>
  );
}

/** The agent's task list (todo_write), rendered as a live checklist instead of a raw tool call. */
export function TodoList({ tool }: { tool: ToolPart }) {
  const a = (tool.args && typeof tool.args === "object" ? tool.args : {}) as { todos?: unknown };
  const raw = typeof a.todos === "string" ? safeJson(a.todos) : a.todos;
  const todos = (Array.isArray(raw) ? raw : []) as Todo[];
  if (!todos.length) return null;
  const done = todos.filter((t) => t.status === "completed").length;
  return (
    <div className="my-2 rounded-[14px] bg-[var(--glass-control)] p-3 shadow-[inset_0_0_0_.5px_var(--edge)]">
      <div className="mb-1.5 flex items-center justify-between text-[12px] font-semibold tracking-wide text-fg-2 uppercase">
        <span>Plan</span>
        <span className="tnum">
          {done}/{todos.length}
        </span>
      </div>
      <ul className="space-y-1.5">
        {todos.map((t, i) => (
          <li key={i} className={clsx("flex items-start gap-2 text-[13px] leading-snug", t.status === "completed" && "text-fg-2 line-through decoration-[var(--edge)]")}>
            <span className="mt-[2px] shrink-0">
              {t.status === "completed" ? (
                <CircleCheck size={14} className="text-ok" />
              ) : t.status === "in_progress" ? (
                <LoaderCircle size={14} className="animate-spin text-[var(--accent-text)]" />
              ) : (
                <CircleDashed size={14} className="text-fg-2" />
              )}
            </span>
            <span className={clsx(t.status === "in_progress" && "font-medium")}>{t.content}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}

function safeJson(s: string): unknown {
  try {
    return JSON.parse(s);
  } catch {
    return [];
  }
}
