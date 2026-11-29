"use client";

import clsx from "clsx";
import { ArrowDown, RotateCcw } from "lucide-react";
import Image from "next/image";
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { useAgentSession } from "@/hooks/useAgentSession";
import { API_URL } from "@/lib/api";
import { APPS } from "@/lib/apps";
import type { AppId, MessagePart, UIMessage } from "@/lib/types";
import { ApprovalCard, ConnectorAuthCard, ElicitationCard } from "../inbox/Inbox";
import { Composer, type ComposerVariant } from "./Composer";
import { Markdown } from "./Markdown";
import ModelPicker from "./ModelPicker";
import PermissionPicker from "./PermissionPicker";
import { ToolCard } from "./ToolCard";
import { TodoList, ToolGroup, type ToolPart } from "./ToolGroup";

export function greeting(): string {
  const h = new Date().getHours();
  return h < 5 ? "Still up?" : h < 12 ? "Good morning." : h < 18 ? "Good afternoon." : "Good evening.";
}

export function Mark({ size = 18 }: { size?: number }) {
  return (
    <Image
      src="/brand/lumia-mark-128.png"
      alt=""
      width={128}
      height={100}
      className="mark w-auto shrink-0"
      style={{ height: size }}
    />
  );
}

function PlanView({ plan }: { plan: unknown }) {
  const p = plan as { goal?: string; steps?: Array<{ app_id?: string; task?: string; title?: string }> };
  const steps = Array.isArray(p?.steps) ? p.steps : null;
  return (
    <div className="my-2 rounded-[14px] bg-[var(--glass-control)] p-3 shadow-[inset_0_0_0_.5px_var(--edge)]">
      {p?.goal && <div className="mb-1.5 text-[13px] font-semibold">{p.goal}</div>}
      {steps ? (
        <ol className="space-y-1 text-[13px]">
          {steps.map((s, i) => (
            <li key={i} className="flex gap-2">
              <span className="tnum w-4 shrink-0 text-fg-2">{i + 1}</span>
              <span>
                {s.app_id && <span className="mr-1.5 rounded-full bg-[var(--glass-control)] px-1.5 py-0.5 text-[11px] text-fg-2">{s.app_id}</span>}
                {s.task ?? s.title}
              </span>
            </li>
          ))}
        </ol>
      ) : (
        <pre className="font-mono text-[12px] whitespace-pre-wrap">{JSON.stringify(plan, null, 2)}</pre>
      )}
    </div>
  );
}

function assetSrc(url: string): string {
  return url.startsWith("http") ? url : `${API_URL}${url}`;
}

function DefaultPart({ part, large }: { part: MessagePart; large?: boolean }) {
  switch (part.type) {
    case "text":
      return <Markdown size={large ? "lg" : "md"}>{part.text}</Markdown>;
    case "tool":
      return <ToolCard tool={part} />;
    case "image":
      return (
        // eslint-disable-next-line @next/next/no-img-element
        <img
          src={assetSrc(part.url)}
          alt={part.kind === "chart" ? "Chart" : "Generated image"}
          className="my-2 max-h-[420px] max-w-full rounded-[14px] bg-[var(--glass-control)] object-contain shadow-[inset_0_0_0_.5px_var(--edge)]"
        />
      );
    case "plan":
      return <PlanView plan={part.plan} />;
    case "approval":
      return <ApprovalCard approval={part} />;
    case "elicitation":
      return <ElicitationCard elicitation={part} />;
    case "connector_auth":
      return <ConnectorAuthCard connector={part.connector} name={part.name} reason={part.reason} />;
  }
}

export function Thinking({ label, quiet }: { label: string; quiet?: boolean }) {
  return (
    <div className={clsx("flex items-center gap-2 py-1 text-fg-2", quiet ? "text-[15px]" : "text-[13px]")} role="status">
      <span className="relative grid size-4 place-items-center">
        <span className="absolute inset-0 animate-ping rounded-full bg-[var(--accent)] opacity-40" />
        <span className="size-2 rounded-full bg-[var(--accent)]" />
      </span>
      {label}…
    </div>
  );
}

/** Context handed to a `renderPart` slot. */
export interface PartContext {
  message: UIMessage;
  index: number;
  streaming: boolean;
}

type Block = { kind: "part"; part: MessagePart; index: number } | { kind: "group"; tools: ToolPart[]; index: number };

/** Runs of 2+ consecutive tool calls become one summarised group; only the newest task list is shown. */
function blocksOf(parts: MessagePart[]): Block[] {
  const lastTodo = parts.map((p) => p.type === "tool" && p.name === "todo_write").lastIndexOf(true);
  const out: Block[] = [];
  let run: ToolPart[] = [];
  let runStart = 0;
  const flush = () => {
    if (run.length === 1) out.push({ kind: "part", part: run[0], index: runStart });
    else if (run.length > 1) out.push({ kind: "group", tools: run, index: runStart });
    run = [];
  };
  parts.forEach((p, i) => {
    if (p.type === "tool" && p.name !== "todo_write") {
      if (!run.length) runStart = i;
      run.push(p);
      return;
    }
    flush();
    if (p.type === "tool" && i !== lastTodo) return; // earlier task lists are superseded
    out.push({ kind: "part", part: p, index: i });
  });
  flush();
  return out;
}

function MessageView({
  msg,
  first,
  streaming,
  hero,
  renderPart,
}: {
  msg: UIMessage;
  first: boolean;
  streaming: boolean;
  hero: boolean;
  renderPart?: AgentChatProps["renderPart"];
}) {
  if (msg.role === "user") {
    const text = msg.parts.find((p) => p.type === "text");
    const body = text?.type === "text" ? text.text : "";
    if (hero) {
      return (
        <div className="flex justify-end py-3">
          <p className="max-w-[80%] text-right text-[21px] leading-[1.4] font-medium tracking-[-0.01em] whitespace-pre-wrap text-fg-2">{body}</p>
        </div>
      );
    }
    return (
      <div className="flex justify-end py-1.5">
        <div className="max-w-[82%] rounded-[20px] rounded-br-[8px] bg-[var(--user-bubble)] px-3.5 py-2 text-[15px] leading-[1.5] whitespace-pre-wrap text-[var(--on-user-bubble)]">
          {body}
        </div>
      </div>
    );
  }
  const blocks = blocksOf(msg.parts);
  return (
    <div className={clsx("flex py-1.5", hero ? "py-3" : "gap-2.5")}>
      {!hero && <div className="mt-[3px] w-6 shrink-0">{first && <Mark size={16} />}</div>}
      <div className="min-w-0 flex-1">
        {blocks.map((b) => {
          if (b.kind === "group") return <ToolGroup key={`g${b.index}`} tools={b.tools} />;
          const p = b.part;
          const i = b.index;
          const custom = renderPart?.(p, { message: msg, index: i, streaming });
          if (custom === null) return null;
          if (custom !== undefined) return <div key={i}>{custom}</div>;
          if (p.type === "tool" && p.name === "todo_write") return <TodoList key={i} tool={p} />;
          return <DefaultPart key={i} part={p} large={hero} />;
        })}
        {streaming && msg.parts.length === 0 && <Thinking label="Thinking" quiet={hero} />}
      </div>
    </div>
  );
}

export interface AgentChatProps {
  appId: AppId;
  projectId?: string | null;
  /**
   * `full`: the default window chat. `panel`: compact, embeddable beside another surface.
   * `hero`: large type, quiet chrome, no avatars (the Assistant workspace).
   */
  variant?: "full" | "panel" | "hero";
  className?: string;
  /** Replace the empty state. Return null for no empty state at all (a blank transcript). */
  renderEmpty?: (api: { send: (text: string) => void; ready: boolean }) => ReactNode;
  /** Look of the text box, or `hidden` when the host renders its own. Defaults follow `variant`. */
  composer?: ComposerVariant | "hidden";
  composerLeading?: ReactNode;
  composerTrailing?: ReactNode;
  placeholder?: string;
  /**
   * Message-renderer slot. Return a node to replace how a part renders, `null` to hide it,
   * or `undefined` to keep the default (markdown, tool card, image, plan).
   */
  renderPart?: (part: MessagePart, ctx: PartContext) => ReactNode | null | undefined;
  /** Rewrites what the person typed before it is sent (e.g. adds dataset context). */
  transformSend?: (text: string) => string;
  /** Widest the transcript and composer grow, in px. */
  maxWidth?: number;
  /** Hide the "Thinking" row under tool calls (hosts that show their own progress). */
  hideActivity?: boolean;
}

export default function AgentChat({
  appId,
  projectId = null,
  variant = "full",
  className,
  renderEmpty,
  composer,
  composerLeading,
  composerTrailing,
  placeholder,
  renderPart,
  transformSend,
  maxWidth,
  hideActivity,
}: AgentChatProps) {
  const app = APPS[appId];
  const s = useAgentSession(appId, projectId);
  const [hello, setHello] = useState("");
  const scroller = useRef<HTMLDivElement>(null);
  const stick = useRef(true);
  const [showJump, setShowJump] = useState(false);
  const busy = s.status === "connecting" || s.status === "streaming";
  const panel = variant === "panel";
  const hero = variant === "hero";
  const composerVariant: ComposerVariant | "hidden" = composer ?? (hero ? "hero" : "bubble");
  const width = maxWidth ?? (hero ? 760 : 720);

  useEffect(() => {
    const raf = requestAnimationFrame(() => setHello(greeting()));
    return () => cancelAnimationFrame(raf);
  }, []);

  // Keep the newest content in view unless the person scrolled up.
  useLayoutEffect(() => {
    const el = scroller.current;
    if (s.status === "connecting") stick.current = true; // a new message always follows
    if (el && stick.current) el.scrollTop = el.scrollHeight;
  }, [s.messages, s.status]);

  const onScroll = () => {
    const el = scroller.current;
    if (!el) return;
    const near = el.scrollHeight - el.scrollTop - el.clientHeight < 80;
    stick.current = near;
    setShowJump(!near);
  };

  const send = (text: string) => {
    const t = text.trim();
    if (!t || busy) return;
    s.send(transformSend ? transformSend(t) : t);
  };

  const empty = s.messages.length === 0;
  const lastAssistant = [...s.messages].reverse().find((m) => m.role === "assistant");
  const lastIsTool = !!lastAssistant && lastAssistant.parts.length > 0 && lastAssistant.parts[lastAssistant.parts.length - 1].type === "tool";

  const defaultEmpty = (
    <div className={clsx("mx-auto flex h-full max-w-[560px] flex-col items-center justify-center px-6 text-center", panel && "px-4")}>
      <Mark size={panel ? 34 : 54} />
      <h2 className={clsx("mt-5 font-semibold tracking-[-0.02em]", panel ? "text-[17px]" : "text-[28px] leading-tight")}>
        {!panel && hello && <span className="block text-fg-2">{hello}</span>}
        {app.emptyTitle}
      </h2>
      <div className="mt-5 flex flex-wrap justify-center gap-2">
        {app.suggestions.slice(0, panel ? 3 : 4).map((t) => (
          <button key={t} onClick={() => send(t)} className="control rounded-full px-3.5 py-1.5 text-[13px]">
            {t}
          </button>
        ))}
      </div>
    </div>
  );

  return (
    <div className={clsx("relative flex h-full min-h-0 flex-col", className)}>
      <div ref={scroller} onScroll={onScroll} role="log" aria-live="polite" aria-label={`${app.name} conversation`} className="min-h-0 flex-1 overflow-y-auto">
        {empty && s.ready ? (
          renderEmpty ? renderEmpty({ send, ready: s.ready }) : defaultEmpty
        ) : (
          <div className={clsx("mx-auto w-full pt-4 pb-3", panel ? "px-3" : hero ? "px-6 pt-10" : "px-5")} style={{ maxWidth: width }}>
            {s.messages.map((m, i) => (
              <MessageView
                key={m.id}
                msg={m}
                first={m.role === "assistant" && s.messages[i - 1]?.role !== "assistant"}
                streaming={busy && m === lastAssistant}
                hero={hero}
                renderPart={renderPart}
              />
            ))}
            {!hideActivity && busy && (lastIsTool || /KB$|^Thinking · /.test(s.activity)) && (
              <div className={hero ? "" : "pl-[34px]"}>
                <Thinking label={s.activity || "Working"} quiet={hero} />
              </div>
            )}
            {busy && s.notice && (
              <p role="status" className={clsx("py-0.5 text-[12px] text-fg-3", hero ? "" : "pl-[34px]")}>
                {s.notice}
              </p>
            )}
            {s.status === "error" && (
              <div className="my-2 flex items-center justify-between gap-3 rounded-[14px] bg-[var(--glass-control)] px-3.5 py-2.5 text-[13px] shadow-[inset_0_0_0_.5px_var(--edge)]">
                <span className="text-danger">{s.error ?? "Something went wrong."}</span>
                <button onClick={s.retry} className="control flex items-center gap-1.5 rounded-full px-3 py-1 text-[12.5px] font-medium">
                  <RotateCcw size={13} /> Retry
                </button>
              </div>
            )}
          </div>
        )}
      </div>

      {showJump && (
        <button
          onClick={() => {
            const el = scroller.current;
            if (el) el.scrollTo({ top: el.scrollHeight, behavior: "smooth" });
          }}
          className="control absolute bottom-[78px] left-1/2 flex -translate-x-1/2 items-center gap-1.5 rounded-full px-3 py-1.5 text-[12px] font-medium shadow-[var(--shadow-pop)]"
        >
          <ArrowDown size={13} /> New content
        </button>
      )}

      {composerVariant !== "hidden" && (
        <div className={clsx("shrink-0", hero ? "px-6 pt-2 pb-5" : "pb-3", !hero && (panel ? "px-3" : "px-5"))}>
          <div className="mx-auto mb-1.5 flex items-center justify-between gap-2" style={{ maxWidth: composerVariant === "hero" ? 760 : composerVariant === "bubble" ? 720 : undefined }}>
            <div className="flex items-center gap-1.5">
              <ModelPicker sessionId={s.sessionId} compact={panel} />
              <PermissionPicker sessionId={s.sessionId} compact={panel} />
            </div>
          </div>
          <Composer
            variant={composerVariant}
            busy={busy}
            onStop={s.stop}
            placeholder={placeholder ?? app.placeholder}
            leading={composerLeading}
            trailing={composerTrailing}
            onSubmit={send}
          />
        </div>
      )}
    </div>
  );
}
