"use client";

import clsx from "clsx";
import { BookOpenCheck, Check, Copy, ExternalLink, FileCheck2, Globe, LoaderCircle, Search, SquarePen } from "lucide-react";
import { Fragment, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Composer } from "@/components/chat/Composer";
import { Markdown } from "@/components/chat/Markdown";
import { useAgentSession } from "@/hooks/useAgentSession";
import { useOS } from "@/hooks/useOS";
import { APPS } from "@/lib/apps";
import { ResearchArt } from "../shared/art";
import { extractSources, outlineOf, parseJSON, toolsOf, turnsOf, type Source, type Turn } from "../shared/derive";
import { AliveDot, Chip, ToolButton, Workspace, WindowToolbar } from "../shared/ws";

/** The depth hint travels with the first message; it is not part of the question the reader sees. */
const HINT_TAIL = /\n\n\((Keep it brief|Be thorough)[^)]*\)$/;

type Depth = "quick" | "deep";
const DEPTH: Record<Depth, { label: string; hint: string }> = {
  quick: { label: "Quick scan", hint: "Keep it brief: 2 searches, a short report, the 3 best sources." },
  deep: { label: "Deep dive", hint: "Be thorough: at least 5 searches, open the key pages and cross-check claims." },
};

function Launcher({ onSend, depth, setDepth }: { onSend: (t: string) => void; depth: Depth; setDepth: (d: Depth) => void }) {
  const app = APPS.research;
  return (
    <div className="mx-auto flex h-full max-w-[640px] flex-col items-center justify-center px-6 text-center">
      <ResearchArt />
      <h2 className="mt-5 text-[28px] leading-tight font-semibold tracking-[-0.02em]">{app.emptyTitle}</h2>
      <p className="mt-2 max-w-[420px] text-[14px] leading-relaxed text-fg-2">
        Ask a question. Lumia searches, reads the pages, and writes a cited report you can scroll like a document.
      </p>
      <Composer
        variant="hero"
        className="mt-6 w-full"
        placeholder="Describe what you want researched"
        label="Research question"
        onSubmit={onSend}
        sendLabel="Start research"
      />
      <div role="radiogroup" aria-label="Depth" className="mt-3 flex items-center gap-1.5">
        {(Object.keys(DEPTH) as Depth[]).map((d) => (
          <button
            key={d}
            role="radio"
            aria-checked={depth === d}
            data-selected={depth === d}
            onClick={() => setDepth(d)}
            className="control rounded-full px-3 py-1 text-[12.5px] font-medium"
          >
            {DEPTH[d].label}
          </button>
        ))}
      </div>
      <ol className="mt-7 w-full max-w-[460px] space-y-0.5 text-left">
        {app.suggestions.map((t, i) => (
          <li key={t}>
            <button onClick={() => onSend(t)} className="ws-suggest flex w-full items-baseline gap-3 rounded-xl py-1.5 text-left text-[14px] text-fg-2 hover:text-fg">
              <span className="tnum w-4 text-[12px] text-fg-3">{i + 1}</span>
              {t}
            </button>
          </li>
        ))}
      </ol>
    </div>
  );
}

function Outline({ items, active, onJump }: { items: Array<{ text: string; level: number }>; active: number; onJump: (i: number) => void }) {
  return (
    <nav aria-label="Outline" className="rs-outline min-h-0 overflow-y-auto py-4 pr-2 pl-4">
      <div className="mb-2 text-[12px] font-semibold text-fg-2">Outline</div>
      {items.length === 0 ? (
        <p className="text-[12.5px] leading-snug text-fg-3">Headings appear here as the report is written.</p>
      ) : (
        <ul className="space-y-0.5">
          {items.map((h, i) => (
            <li key={i}>
              <button
                onClick={() => onJump(i)}
                aria-current={i === active ? "location" : undefined}
                className={clsx(
                  "ws-outline-item block w-full truncate rounded-lg py-1 pr-2 text-left text-[12.5px] leading-snug",
                  h.level === 0 ? "font-semibold" : h.level === 1 ? "pl-2.5" : "pl-5",
                  i === active ? "text-fg" : "text-fg-2 hover:text-fg",
                )}
                style={h.level === 0 ? { paddingLeft: 8 } : undefined}
              >
                {h.text}
              </button>
            </li>
          ))}
        </ul>
      )}
    </nav>
  );
}

function SourceRow({ s }: { s: Source }) {
  return (
    <li>
      <a
        href={s.url}
        target="_blank"
        rel="noreferrer noopener"
        className="ws-source group block rounded-[12px] px-2.5 py-2 hover:bg-[var(--glass-control)]"
      >
        <span className="flex items-start gap-2">
          <span className="tnum mt-px grid size-[18px] shrink-0 place-items-center rounded-md bg-[var(--glass-control)] text-[11px] font-semibold text-fg-2">{s.n}</span>
          <span className="min-w-0 flex-1">
            <span className="line-clamp-2 text-[13px] leading-snug font-medium">{s.title}</span>
            <span className="mt-0.5 flex items-center gap-1.5 text-[11.5px] text-fg-2">
              <span className="truncate">{s.domain}</span>
              {s.read ? (
                <Chip className="shrink-0">
                  <BookOpenCheck size={11} /> Read
                </Chip>
              ) : null}
              <ExternalLink size={11} className="ml-auto shrink-0 opacity-0 transition-opacity group-hover:opacity-70" />
            </span>
            {s.snippet && <span className="mt-1 line-clamp-2 block text-[12px] leading-snug text-fg-2">{s.snippet}</span>}
          </span>
        </span>
      </a>
    </li>
  );
}

function SourcesRail({ feed, live }: { feed: ReturnType<typeof extractSources>; live: boolean }) {
  return (
    <aside aria-label="Sources" className="rs-sources flex min-h-0 flex-col py-4 pr-3 pl-2">
      <div className="mb-2 flex items-center gap-2 px-2.5">
        <span className="text-[12px] font-semibold text-fg-2">Sources</span>
        <span className="tnum text-[12px] text-fg-3">{feed.sources.length}</span>
        <span className="flex-1" />
        <AliveDot on={live && feed.pending.length > 0} label="Gathering sources" />
      </div>
      <ul className="min-h-0 flex-1 space-y-0.5 overflow-y-auto" aria-live="polite">
        {feed.pending.map((p) => (
          <li key={p.id} className="ws-source-pending flex items-center gap-2 rounded-[12px] px-2.5 py-2 text-[12.5px] text-fg-2">
            <LoaderCircle size={14} className="shrink-0 animate-spin text-[var(--accent-text)]" />
            <span className="min-w-0">
              <span className="block text-[11.5px]">{p.kind === "search" ? "Searching" : "Reading"}</span>
              <span className="block truncate text-fg">{p.label}</span>
            </span>
          </li>
        ))}
        {feed.sources.map((s) => (
          <SourceRow key={s.url} s={s} />
        ))}
        {feed.sources.length === 0 && feed.pending.length === 0 && (
          <li className="px-2.5 py-2 text-[12.5px] leading-snug text-fg-3">Pages the agent finds and reads are collected here, in citation order.</li>
        )}
      </ul>
    </aside>
  );
}

function Skeleton() {
  return (
    <div aria-hidden className="mt-6 space-y-3">
      {[92, 100, 84, 96, 60].map((w, i) => (
        <div key={i} className="h-3 animate-pulse rounded-full bg-[var(--glass-control)]" style={{ width: `${w}%`, animationDelay: `${i * 90}ms` }} />
      ))}
    </div>
  );
}

/** Turn [n] markers into links to the nth source so a claim opens its page. */
function linkCitations(md: string, sources: Source[]): string {
  if (!sources.length) return md;
  return md.replace(/\[(\d{1,2})\](?![(:])/g, (m, n: string) => {
    const src = sources[Number(n) - 1];
    return src ? `[\\[${n}\\]](${src.url})` : m;
  });
}

function ReportTurn({ turn, sourceCount, searches, sources }: { turn: Turn; sourceCount: number; searches: number; sources: Source[] }) {
  return (
    <section className="rs-turn pb-10">
      <h2 data-outline className="text-[clamp(22px,3.4cqi,30px)] leading-[1.14] font-semibold tracking-[-0.03em]">
        {turn.question}
      </h2>
      <p className="mt-2 flex items-center gap-2 text-[12.5px] text-fg-2">
        {turn.live ? <LoaderCircle size={13} className="animate-spin text-[var(--accent-text)]" /> : <FileCheck2 size={13} />}
        <span className="tnum">
          {turn.live ? "Researching" : "Report"} · {sourceCount} {sourceCount === 1 ? "source" : "sources"} · {searches} {searches === 1 ? "search" : "searches"}
        </span>
      </p>
      {turn.text ? (
        <div className="mt-5">
          <Markdown size="doc">{linkCitations(turn.text, sources)}</Markdown>
        </div>
      ) : turn.live ? (
        <Skeleton />
      ) : null}
    </section>
  );
}

export default function ResearchApp() {
  const s = useAgentSession("research");
  const { launch } = useOS();
  const busy = s.status === "connecting" || s.status === "streaming";
  const [depth, setDepth] = useState<Depth>("quick");
  const [pane, setPane] = useState<"report" | "sources">("report");
  const [active, setActive] = useState(0);
  const [copied, setCopied] = useState(false);
  const canvas = useRef<HTMLDivElement>(null);
  const stick = useRef(true);

  const turns = useMemo(
    () => turnsOf(s.messages, busy).map((t) => ({ ...t, question: t.question.replace(HINT_TAIL, "") })),
    [s.messages, busy],
  );
  const tools = useMemo(() => toolsOf(s.messages), [s.messages]);
  const feed = useMemo(() => extractSources(tools), [tools]);
  const saved = useMemo(() => {
    for (const t of [...tools].reverse()) {
      if (t.name === "create_doc" && t.status === "done") {
        const r = parseJSON(t.result) as { title?: string } | null;
        return r?.title ?? "Report";
      }
    }
    return null;
  }, [tools]);

  const outline = useMemo(() => {
    const out: Array<{ text: string; level: number }> = [];
    for (const t of turns) {
      out.push({ text: t.question, level: 0 });
      for (const h of outlineOf(t.text)) out.push({ text: h.text, level: h.level });
    }
    return out;
  }, [turns]);

  const headingEls = useCallback((): HTMLElement[] => {
    const root = canvas.current;
    return root ? Array.from(root.querySelectorAll<HTMLElement>("[data-outline], .md h1, .md h2, .md h3")) : [];
  }, []);

  const onScroll = useCallback(() => {
    const root = canvas.current;
    if (!root) return;
    const fromEnd = root.scrollHeight - root.scrollTop - root.clientHeight;
    stick.current = fromEnd < 120;
    const top = root.getBoundingClientRect().top;
    const els = headingEls();
    let cur = 0;
    els.forEach((el, i) => {
      if (el.getBoundingClientRect().top - top <= 48) cur = i;
    });
    setActive(fromEnd < 8 && els.length ? els.length - 1 : cur);
  }, [headingEls]);

  // Follow the report as it is written, unless the reader scrolled up.
  useEffect(() => {
    const root = canvas.current;
    if (root && stick.current && busy) root.scrollTop = root.scrollHeight;
    const raf = requestAnimationFrame(onScroll); // keep the outline current as the report grows
    return () => cancelAnimationFrame(raf);
  }, [turns, busy, onScroll]);

  const jump = (i: number) => {
    const el = headingEls()[i];
    const root = canvas.current;
    if (!el || !root) return;
    stick.current = false;
    root.scrollTo({ top: root.scrollTop + el.getBoundingClientRect().top - root.getBoundingClientRect().top - 16, behavior: "smooth" });
    setActive(i);
  };

  const send = (t: string) => {
    stick.current = true;
    setPane("report");
    s.send(turns.length === 0 ? `${t}\n\n(${DEPTH[depth].hint})` : t);
  };

  const copy = () => {
    void navigator.clipboard?.writeText(turns.map((t) => `# ${t.question}\n\n${t.text}`).join("\n\n"));
    setCopied(true);
    setTimeout(() => setCopied(false), 1400);
  };

  const empty = s.messages.length === 0;
  const title = turns[0]?.question ?? "";
  const status = busy ? s.activity || "Working" : saved ? `Saved to Docs: ${saved}` : turns.length ? "Report ready" : "";

  return (
    <Workspace appId="research" className="ws-research">
      <WindowToolbar appId="research">
        <span className="pointer-events-none flex min-w-0 flex-1 items-center gap-2">
          <Search size={14} className="shrink-0 text-fg-2" />
          <span className="truncate text-[13px] font-semibold">{title || "Research"}</span>
          {status && (
            <span className="hidden min-w-0 items-center gap-1.5 truncate text-[12px] text-fg-2 @min-[560px]:flex">
              <AliveDot on={busy} />
              <span className="truncate">{status}</span>
            </span>
          )}
        </span>
        {!empty && (
          <>
            {saved && (
              <ToolButton label="Open Docs" onClick={() => launch("docs")}>
                <FileCheck2 size={13} /> <span className="hidden @min-[640px]:inline">Docs</span>
              </ToolButton>
            )}
            <ToolButton label={copied ? "Copied" : "Copy report"} onClick={copy} disabled={!turns.some((t) => t.text)}>
              {copied ? <Check size={13} /> : <Copy size={13} />}
              <span className="hidden @min-[640px]:inline">{copied ? "Copied" : "Copy"}</span>
            </ToolButton>
            <ToolButton label="New research" onClick={s.reset}>
              <SquarePen size={13} /> <span className="hidden @min-[640px]:inline">New</span>
            </ToolButton>
          </>
        )}
      </WindowToolbar>

      {empty && s.ready ? (
        <Launcher onSend={send} depth={depth} setDepth={setDepth} />
      ) : (
        <div data-pane={pane} className="rs-grid h-full min-h-0">
          <Outline items={outline} active={active} onJump={jump} />

          <div className="rs-canvas relative flex min-h-0 flex-col">
            <div className="rs-tabs hidden shrink-0 gap-1.5 px-4 pt-3" role="tablist" aria-label="Research view">
              {(["report", "sources"] as const).map((p) => (
                <button key={p} role="tab" aria-selected={pane === p} data-selected={pane === p} onClick={() => setPane(p)} className="control rounded-full px-3 py-1 text-[12.5px] font-medium capitalize">
                  {p}
                  {p === "sources" && <span className="tnum ml-1 text-fg-2">{feed.sources.length}</span>}
                </button>
              ))}
            </div>
            <div ref={canvas} onScroll={onScroll} className="min-h-0 flex-1 overflow-y-auto scroll-smooth px-[clamp(16px,4cqi,44px)] pt-7">
              <article aria-label="Report" className="mx-auto max-w-[700px]">
                {turns.map((t, i) => (
                  <Fragment key={t.id}>
                    {i > 0 && <hr className="mb-8 border-[var(--edge)]" />}
                    <ReportTurn turn={t} sourceCount={feed.sources.length} searches={feed.searches} sources={feed.sources} />
                  </Fragment>
                ))}
                {s.status === "error" && (
                  <p role="alert" className="mb-8 text-[13px] text-danger">
                    {s.error} <button onClick={s.retry} className="underline">Retry</button>
                  </p>
                )}
              </article>
            </div>
            <div className="shrink-0 px-[clamp(12px,3cqi,32px)] pt-2 pb-3">
              <Composer
                variant="bar"
                className="max-w-[700px]"
                busy={busy}
                onStop={s.stop}
                placeholder="Ask a follow-up or narrow the brief"
                label="Follow-up question"
                onSubmit={send}
                leading={<Globe size={15} className="mb-2 shrink-0 text-fg-3" />}
              />
            </div>
          </div>

          <SourcesRail feed={feed} live={busy} />
        </div>
      )}
    </Workspace>
  );
}
