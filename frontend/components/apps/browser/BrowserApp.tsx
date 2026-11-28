"use client";

import clsx from "clsx";
import { ArrowLeft, ArrowRight, Bot, Globe, LoaderCircle, Plus, Power, RotateCw, X } from "lucide-react";
import { useEffect, useRef, useState, type FormEvent } from "react";
import AgentChat from "@/components/chat/AgentChat";
import { useAgentSession } from "@/hooks/useAgentSession";
import { browserSend, retryBrowser, startBrowser, useRemoteBrowser } from "@/hooks/useRemoteBrowser";
import RemoteScreen from "./RemoteScreen";
import StartPage from "./StartPage";

/* Lumia Browser: a real Chromium running in your sandbox, streamed to a canvas. The agent drives the
   same browser, so its actions simply show up as new frames. */

const SEARCH = "https://duckduckgo.com/?q=";

/** An address, a bare domain, or text to search for in the remote browser. Null for non-http(s) schemes. */
export function parseAddress(raw: string): string | null {
  const text = raw.trim();
  if (!text) return null;
  const hasScheme = /^[a-z][a-z0-9+.-]*:\/\//i.test(text);
  const bare = /^[\w-]+(\.[\w-]+)+(:\d+)?([/?#]|$)/.test(text) || /^localhost(:\d+)?([/?#]|$)/.test(text);
  if (!hasScheme && !bare) {
    if (/^[a-z][a-z0-9+.-]*:/i.test(text) && !/\s/.test(text) && !/^[\w-]+:\d+/.test(text)) return null;
    return SEARCH + encodeURIComponent(text);
  }
  try {
    const u = new URL(hasScheme ? text : `https://${text}`);
    return u.protocol === "http:" || u.protocol === "https:" ? u.toString() : null;
  } catch {
    return SEARCH + encodeURIComponent(text);
  }
}

const host = (url: string) => {
  try {
    return new URL(url).hostname.replace(/^www\./, "");
  } catch {
    return url;
  }
};
const isBlank = (url: string) => !url || url === "about:blank" || url.startsWith("chrome://newtab") || url.startsWith("chrome-search://");

export default function BrowserApp() {
  const rb = useRemoteBrowser();
  const agent = useAgentSession("browser");
  const [agentOpen, setAgentOpen] = useState(false);
  const [draft, setDraft] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const addr = useRef<HTMLInputElement>(null);

  const active = rb.tabs.find((t) => t.active) ?? rb.tabs[0];
  const nav = active ? rb.navs[active.id] : undefined;
  const url = nav?.url ?? active?.url ?? "";
  const loading = !!nav?.loading;
  const live = rb.phase === "ready";
  const showStart = live && isBlank(url) && !loading;
  const working = agent.status === "streaming";

  const go = (raw: string) => {
    const target = parseAddress(raw);
    if (!target) return setNote("Only http and https addresses can be opened.");
    setNote(null);
    setDraft(null);
    browserSend({ t: "goto", url: target });
  };

  // Voice ("go back", "reload") arrives as a window event from lib/voice.
  useEffect(() => {
    const onNav = (e: Event) => {
      const a = (e as CustomEvent<{ action?: string }>).detail?.action;
      if (a === "back" || a === "forward" || a === "reload") browserSend({ t: a });
    };
    window.addEventListener("lumia:voice-nav", onNav);
    return () => window.removeEventListener("lumia:voice-nav", onNav);
  }, []);

  const submit = (e: FormEvent) => {
    e.preventDefault();
    go(draft ?? url);
    addr.current?.blur();
  };

  const iconBtn = "grid size-8 place-items-center rounded-full text-fg-2 hover:bg-[var(--glass-control-hover)] hover:text-fg disabled:opacity-35 disabled:hover:bg-transparent";

  return (
    <div className="flex h-full min-h-0">
      <div className="flex min-w-0 flex-1 flex-col">
        <div role="tablist" aria-label="Browser tabs" className="flex h-9 shrink-0 items-end gap-1 overflow-x-auto px-2 pt-1.5">
          {rb.tabs.map((t) => {
            const on = t.id === active?.id;
            const n = rb.navs[t.id];
            const label = n?.title || t.title || (t.url && !isBlank(t.url) ? host(t.url) : "New tab");
            return (
              <div
                key={t.id}
                role="tab"
                aria-selected={on}
                tabIndex={0}
                title={label}
                onClick={() => browserSend({ t: "tab", op: "switch", id: t.id })}
                onKeyDown={(e) => (e.key === "Enter" || e.key === " ") && (e.preventDefault(), browserSend({ t: "tab", op: "switch", id: t.id }))}
                className={clsx("group flex h-[27px] max-w-[190px] min-w-[96px] cursor-default items-center gap-1.5 rounded-t-[10px] px-2.5 text-[12.5px]", on ? "bg-[var(--glass-selected)]" : "text-fg-2 hover:bg-[var(--glass-control)]")}
              >
                {n?.loading ? <LoaderCircle size={12} className="shrink-0 animate-spin text-[var(--accent-text)]" /> : <Globe size={12} className="shrink-0" />}
                <span className="min-w-0 flex-1 truncate">{label}</span>
                <button
                  aria-label={`Close tab ${label}`}
                  onClick={(e) => (e.stopPropagation(), browserSend({ t: "tab", op: "close", id: t.id }))}
                  className="grid size-4 shrink-0 place-items-center rounded-full opacity-0 group-hover:opacity-100 hover:bg-[var(--glass-control-hover)] focus-visible:opacity-100"
                >
                  <X size={11} />
                </button>
              </div>
            );
          })}
          <button aria-label="New tab" title="New tab" disabled={!live} onClick={() => browserSend({ t: "tab", op: "new" })} className="mb-0.5 grid size-6 shrink-0 place-items-center rounded-full text-fg-2 hover:bg-[var(--glass-control)] disabled:opacity-35">
            <Plus size={14} />
          </button>
        </div>

        <form onSubmit={submit} className="relative flex h-11 shrink-0 items-center gap-1 border-b border-[var(--edge)] px-2">
          <button type="button" aria-label="Back" title="Back" disabled={!live || !nav?.canBack} onClick={() => browserSend({ t: "back" })} className={iconBtn}>
            <ArrowLeft size={16} />
          </button>
          <button type="button" aria-label="Forward" title="Forward" disabled={!live || !nav?.canForward} onClick={() => browserSend({ t: "forward" })} className={iconBtn}>
            <ArrowRight size={16} />
          </button>
          {loading ? (
            <button type="button" aria-label="Stop loading" title="Stop loading" onClick={() => browserSend({ t: "stop" })} className={iconBtn}>
              <X size={15} />
            </button>
          ) : (
            <button type="button" aria-label="Reload" title="Reload" disabled={!live || isBlank(url)} onClick={() => browserSend({ t: "reload" })} className={iconBtn}>
              <RotateCw size={15} />
            </button>
          )}
          <input
            ref={addr}
            value={draft ?? (isBlank(url) ? "" : url)}
            onChange={(e) => setDraft(e.target.value)}
            onFocus={(e) => e.currentTarget.select()}
            onBlur={() => setDraft(null)}
            disabled={!live}
            aria-label="Address or search"
            placeholder="Search or enter a web address"
            spellCheck={false}
            autoComplete="off"
            className="control mx-1 h-8 min-w-0 flex-1 rounded-full px-4 text-[13px] outline-none placeholder:text-fg-3 focus-visible:outline-2 disabled:opacity-60"
          />
          {working && (
            <span role="status" className="hidden shrink-0 items-center gap-1.5 rounded-full bg-[var(--accent-soft)] px-2.5 py-1 text-[12px] font-medium text-[var(--accent-text)] min-[620px]:inline-flex">
              <span className="size-1.5 animate-pulse rounded-full bg-[var(--accent)]" />
              Lumia is browsing
            </span>
          )}
          <button type="button" aria-label="Browser agent" aria-pressed={agentOpen} title="Browser agent" onClick={() => setAgentOpen((o) => !o)} className={clsx(iconBtn, agentOpen && "bg-[var(--glass-selected)] text-fg")}>
            <Bot size={16} />
          </button>
          {loading && (
            <span aria-hidden className="pointer-events-none absolute inset-x-0 bottom-0 h-[2px] overflow-hidden">
              <span className="absolute inset-y-0 w-1/3 bg-[var(--accent)] [animation:lumia-browser-load_1.1s_ease-in-out_infinite]" />
            </span>
          )}
        </form>
        <style>{`@keyframes lumia-browser-load{0%{left:-35%}100%{left:100%}}`}</style>

        {note && (
          <p role="status" className="shrink-0 border-b border-[var(--edge)] px-4 py-1.5 text-[12.5px] text-fg-2">
            {note}
          </p>
        )}

        <div className="relative min-h-0 flex-1">
          {(live || rb.hasFrame) && rb.phase !== "stopped" && <RemoteScreen frameW={rb.frameW} frameH={rb.frameH} interactive={live} />}
          {showStart && (
            <div className="absolute inset-0 bg-[var(--ink-900)] [[data-theme=light]_&]:bg-[var(--pearl-0)]">
              <StartPage
                onOpen={go}
                onAsk={(q) => {
                  setAgentOpen(true);
                  agent.send(q);
                }}
              />
            </div>
          )}
          {rb.phase === "reconnecting" && rb.hasFrame && (
            <p role="status" className="absolute inset-x-0 top-3 mx-auto flex w-fit items-center gap-2 rounded-full bg-[var(--glass-control)] px-3.5 py-1.5 text-[12.5px] text-fg-2 backdrop-blur-md">
              <LoaderCircle size={13} className="animate-spin" /> Reconnecting...
            </p>
          )}
          {!live && !(rb.phase === "reconnecting" && rb.hasFrame) && <StatePanel phase={rb.phase} message={rb.message} />}
        </div>
      </div>

      {agentOpen && (
        <aside aria-label="Browser agent" className="w-[320px] shrink-0 border-l border-[var(--edge)] max-[760px]:absolute max-[760px]:inset-y-0 max-[760px]:right-0 max-[760px]:z-10 max-[760px]:w-[min(320px,92%)] max-[760px]:bg-[var(--glass-content)]">
          <AgentChat appId="browser" variant="panel" />
        </aside>
      )}
    </div>
  );
}

function StatePanel({ phase, message }: { phase: string; message: string }) {
  const primary = "rounded-full bg-[var(--accent)] px-5 py-2 text-[13.5px] font-semibold text-on-accent hover:brightness-105 active:scale-[0.97]";
  if (phase === "stopped") {
    return (
      <div className="absolute inset-0 grid place-items-center px-6 text-center">
        <div className="flex max-w-[340px] flex-col items-center">
          <span className="grid size-11 place-items-center rounded-full bg-[var(--glass-control)] text-fg-2">
            <Power size={20} />
          </span>
          <h2 className="mt-4 text-[18px] font-semibold tracking-[-0.01em]">Your browser is asleep</h2>
          <p className="mt-1.5 text-[13.5px] text-fg-2">{message || "It stops after 15 idle minutes to save resources. Starting takes a few seconds."}</p>
          <button onClick={() => void startBrowser()} className={clsx(primary, "mt-5")}>
            Start browser
          </button>
        </div>
      </div>
    );
  }
  if (phase === "error") {
    return (
      <div className="absolute inset-0 grid place-items-center px-6 text-center">
        <div className="flex max-w-[340px] flex-col items-center">
          <h2 className="text-[18px] font-semibold tracking-[-0.01em]">The browser could not connect</h2>
          <p role="alert" className="mt-1.5 text-[13.5px] text-fg-2">{message || "Something went wrong reaching your browser."}</p>
          <button onClick={retryBrowser} className={clsx(primary, "mt-5")}>
            Try again
          </button>
        </div>
      </div>
    );
  }
  const text = phase === "reconnecting" ? message || "Reconnecting to your browser..." : phase === "checking" ? "Connecting..." : message || "Starting your browser...";
  return (
    <div role="status" aria-live="polite" className="absolute inset-0 flex flex-col p-4">
      <div className="h-full animate-pulse rounded-[14px] bg-[var(--glass-control)]" />
      <p className="absolute inset-0 grid place-items-center text-[14px] text-fg-2">
        <span className="flex items-center gap-2">
          <LoaderCircle size={15} className="animate-spin text-[var(--accent-text)]" /> {text}
        </span>
      </p>
    </div>
  );
}
