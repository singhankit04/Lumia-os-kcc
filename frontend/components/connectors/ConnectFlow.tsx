"use client";

import clsx from "clsx";
import { ChevronDown, ExternalLink, LoaderCircle, X } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { API_URL, ApiError, connectorsApi } from "@/lib/api";
import { parseHeaders, parseOAuthMessage, telegramCode, telegramLinked, validMcpUrl } from "@/lib/connectors";
import { encodeQR } from "@/lib/qr";
import type { ConnectionDoc, ConnectorDoc, McpAddResponse } from "@/lib/types";
import { Popover } from "../ui";
import { ConnectorGlyph } from "./ConnectorCard";

export type FlowTarget =
  | { kind: "connector"; connector: ConnectorDoc; reconnect?: ConnectionDoc }
  | { kind: "mcp"; url?: string };

const errText = (e: unknown, fallback: string) => (e instanceof ApiError ? e.message : fallback);

function friendlyOAuthError(code: string | undefined): string {
  if (!code) return "The connection was not completed.";
  if (code === "access_denied") return "Access was declined. Nothing was connected.";
  return `The provider returned: ${code.replace(/_/g, " ")}.`;
}

/* ── OAuth popup, with a full redirect when popups are blocked ────────────── */

type Phase = "idle" | "starting" | "waiting" | "redirecting" | "error";

function useOAuthPopup() {
  const [phase, setPhase] = useState<Phase>("idle");
  const [message, setMessage] = useState<string | null>(null);
  const stop = useRef<(() => void) | null>(null);

  useEffect(() => () => stop.current?.(), []);

  /**
   * Must run inside the click handler: the blank popup is opened synchronously (so it is not blocked),
   * then pointed at the authorize URL once the backend has produced it.
   */
  const begin = useCallback(
    async (getUrl: () => Promise<string>, done: { verify: () => Promise<boolean>; onSuccess: (connectionId?: string) => void }) => {
      stop.current?.();
      const popup = window.open("about:blank", "lumia_oauth", "popup,width=520,height=720");
      setPhase("starting");
      setMessage(null);
      let url: string;
      try {
        url = await getUrl();
      } catch (e) {
        popup?.close();
        setPhase("error");
        setMessage(errText(e, "Could not start the connection."));
        return;
      }
      if (!popup || popup.closed) {
        // Popups blocked: continue in this tab. The callback sends the person back to the app.
        setPhase("redirecting");
        window.location.assign(url);
        return;
      }
      popup.location.href = url;
      setPhase("waiting");

      const origins = new Set([window.location.origin]);
      try {
        origins.add(new URL(API_URL).origin);
      } catch {
        /* relative API_URL */
      }
      let finished = false;
      const finish = (fn: () => void) => {
        if (finished) return;
        finished = true;
        cleanup();
        fn();
      };
      const onMessage = (e: MessageEvent) => {
        if (!origins.has(e.origin)) return;
        const r = parseOAuthMessage(e.data);
        if (!r) return;
        finish(() => {
          if (r.ok) done.onSuccess(r.connectionId);
          else {
            setPhase("error");
            setMessage(friendlyOAuthError(r.error));
          }
        });
      };
      let grace: number | undefined;
      const poll = window.setInterval(() => {
        if (!popup.closed) return;
        window.clearInterval(poll);
        // The closing popup may still be delivering its message; check the server if it never arrives.
        grace = window.setTimeout(() => {
          if (finished) return;
          done.verify().then(
            (ok) =>
              finish(() => {
                if (ok) done.onSuccess();
                else {
                  setPhase("error");
                  setMessage("The window was closed before the connection finished.");
                }
              }),
            () =>
              finish(() => {
                setPhase("error");
                setMessage("The window was closed before the connection finished.");
              }),
          );
        }, 900);
      }, 500);
      function cleanup() {
        window.removeEventListener("message", onMessage);
        window.clearInterval(poll);
        if (grace) window.clearTimeout(grace);
        stop.current = null;
      }
      window.addEventListener("message", onMessage);
      stop.current = () => {
        finished = true;
        cleanup();
      };
    },
    [],
  );

  const reset = useCallback(() => {
    stop.current?.();
    setPhase("idle");
    setMessage(null);
  }, []);

  return { phase, message, begin, reset };
}

function WaitingNote({ phase, message, onRetry }: { phase: Phase; message: string | null; onRetry: () => void }) {
  if (phase === "error")
    return (
      <div role="alert" className="mt-3 flex items-center justify-between gap-3 rounded-[12px] bg-[var(--glass-control)] px-3 py-2 text-[12.5px]">
        <span className="text-danger">{message}</span>
        <button onClick={onRetry} className="control h-7 shrink-0 rounded-full px-3 text-[12px] font-medium">
          Try again
        </button>
      </div>
    );
  if (phase === "starting" || phase === "waiting" || phase === "redirecting")
    return (
      <p role="status" className="mt-3 flex items-center gap-2 text-[12.5px] text-fg-2">
        <LoaderCircle size={14} className="animate-spin text-[var(--accent-text)]" />
        {phase === "starting" ? "Starting…" : phase === "redirecting" ? "Opening the provider in this tab…" : "Finish in the window that opened. This updates on its own."}
      </p>
    );
  return null;
}

/* ── QR code (own encoder, no dependency) ─────────────────────────────────── */

function QR({ text }: { text: string }) {
  const m = useMemo(() => {
    try {
      return encodeQR(text);
    } catch {
      return null;
    }
  }, [text]);
  if (!m) return null;
  const q = 4;
  const n = m.length + q * 2;
  let d = "";
  m.forEach((row, y) =>
    row.forEach((dark, x) => {
      if (dark) d += `M${x + q} ${y + q}h1v1h-1z`;
    }),
  );
  return (
    <svg viewBox={`0 0 ${n} ${n}`} role="img" aria-label="QR code to open Telegram" shapeRendering="crispEdges" className="size-[176px] rounded-[12px]">
      <rect width={n} height={n} fill="#fff" />
      <path d={d} fill="#000" />
    </svg>
  );
}

/* ── Telegram ─────────────────────────────────────────────────────────────── */

function TelegramLink({ onDone }: { onDone: (id?: string) => void }) {
  const [link, setLink] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [expired, setExpired] = useState(false);
  const known = useRef<Set<string>>(new Set());

  // Poll until the bot reports the chat as linked.
  useEffect(() => {
    if (!link) return;
    let live = true;
    const started = Date.now();
    const tick = async () => {
      try {
        const found = telegramLinked(await connectorsApi.connections(), known.current);
        if (live && found) {
          onDone(found.id);
          return;
        }
      } catch {
        /* transient: keep polling */
      }
      if (!live) return;
      if (Date.now() - started > 15 * 60_000) setExpired(true);
      else timer = window.setTimeout(tick, 2500);
    };
    let timer = window.setTimeout(tick, 2500);
    return () => {
      live = false;
      window.clearTimeout(timer);
    };
  }, [link, onDone]);

  const start = async () => {
    setBusy(true);
    setError(null);
    setExpired(false);
    try {
      known.current = new Set((await connectorsApi.connections()).map((c) => c.id));
      const res = await connectorsApi.start("telegram");
      if (!res.telegram_link) throw new Error("The server did not return a Telegram link.");
      setLink(res.telegram_link);
    } catch (e) {
      setError(errText(e, e instanceof Error ? e.message : "Could not start linking."));
    } finally {
      setBusy(false);
    }
  };

  if (!link)
    return (
      <>
        <p className="text-[13px] text-fg-2">Chat with Lumia from Telegram: voice notes, files, approvals and notices. Linking takes one tap.</p>
        {error && (
          <p role="alert" className="mt-3 text-[12.5px] text-danger">
            {error}
          </p>
        )}
        <button onClick={start} disabled={busy} className="btn-primary mt-4 flex h-10 w-full items-center justify-center gap-2 rounded-full text-[13.5px] font-semibold disabled:opacity-60">
          {busy && <LoaderCircle size={15} className="animate-spin" />} Link Telegram
        </button>
      </>
    );

  const code = telegramCode(link);
  return (
    <div className="flex flex-col items-center text-center">
      <QR text={link} />
      <p className="mt-3 text-[13px] text-fg-2">Scan with your phone, or open the link on this device, then press Start in the chat.</p>
      <a href={link} target="_blank" rel="noreferrer" className="btn-primary mt-3 flex h-9 items-center gap-1.5 rounded-full px-4 text-[13px] font-semibold">
        Open in Telegram <ExternalLink size={13} />
      </a>
      {code && <p className="mt-2 font-mono text-[11.5px] text-fg-2 select-all">/start {code}</p>}
      {expired ? (
        <p className="mt-3 text-[12.5px] text-danger">
          This code expired.{" "}
          <button onClick={start} className="underline">
            Get a new one
          </button>
        </p>
      ) : (
        <p role="status" className="mt-3 flex items-center gap-2 text-[12.5px] text-fg-2">
          <LoaderCircle size={14} className="animate-spin text-[var(--accent-text)]" /> Waiting for you to press Start…
        </p>
      )}
    </div>
  );
}

/* ── OAuth connector (and reconnect) ──────────────────────────────────────── */

function OAuthConnect({ connector, reconnect, onDone }: { connector: ConnectorDoc; reconnect?: ConnectionDoc; onDone: (id?: string) => void }) {
  const oauth = useOAuthPopup();
  const run = () =>
    oauth.begin(
      async () => {
        const back = { redirect_after: window.location.href };
        const res = reconnect?.step_up_scopes?.length
          ? await connectorsApi.stepUp(reconnect.id, back)
          : await connectorsApi.start(reconnect?.connector ?? connector.id, { ...back, ...(reconnect ? { connection_id: reconnect.id } : {}) });
        if (!res.authorize_url) throw new Error("The server did not return an authorization link.");
        return res.authorize_url;
      },
      {
        verify: async () => {
          const list = await connectorsApi.connections();
          return list.some((c) => c.connector === (reconnect?.connector ?? connector.id) && c.status === "active" && (!reconnect || c.id === reconnect.id));
        },
        onSuccess: onDone,
      },
    );
  const busy = oauth.phase === "starting" || oauth.phase === "waiting" || oauth.phase === "redirecting";
  return (
    <>
      <p className="text-[13px] text-fg-2">
        {reconnect?.step_up_scopes?.length
          ? `${connector.name} asked for more access (${reconnect.step_up_scopes.join(", ")}). Sign in to grant it.`
          : reconnect
            ? `${connector.name} needs you to sign in again.`
            : `Sign in to ${connector.name} and choose what Lumia may access.`} Lumia asks before it changes anything.
      </p>
      <button onClick={run} disabled={busy} className="btn-primary mt-4 flex h-10 w-full items-center justify-center gap-2 rounded-full text-[13.5px] font-semibold disabled:opacity-60">
        {busy && <LoaderCircle size={15} className="animate-spin" />} {reconnect ? "Reconnect" : `Continue to ${connector.name}`}
      </button>
      <WaitingNote phase={oauth.phase} message={oauth.message} onRetry={oauth.reset} />
    </>
  );
}

/* ── Custom MCP server ────────────────────────────────────────────────────── */

function McpForm({ initialUrl, onDone }: { initialUrl?: string; onDone: (id?: string) => void }) {
  const [url, setUrl] = useState(initialUrl ?? "");
  const [advanced, setAdvanced] = useState(false);
  const [clientId, setClientId] = useState("");
  const [clientSecret, setClientSecret] = useState("");
  const [headers, setHeaders] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [found, setFound] = useState<McpAddResponse | null>(null);
  const oauth = useOAuthPopup();

  const discover = async () => {
    if (!validMcpUrl(url)) {
      setError("Enter an https:// MCP server URL.");
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const h = parseHeaders(headers);
      setFound(
        await connectorsApi.addMcp({
          url: url.trim(),
          ...(Object.keys(h).length ? { headers: h } : {}),
          ...(clientId.trim() ? { client_id: clientId.trim() } : {}),
          ...(clientSecret ? { client_secret: clientSecret } : {}),
          redirect_after: window.location.href,
        }),
      );
    } catch (e) {
      setError(errText(e, "Could not reach that server."));
    } finally {
      setBusy(false);
    }
  };

  if (found) {
    const tools = found.tools ?? [];
    const authorize = () =>
      oauth.begin(
        async () => {
          if (!found.authorize_url) throw new Error("The server did not return an authorization link.");
          return found.authorize_url;
        },
        {
          // OAuth servers get no connection until sign-in completes: look the server up by its URL.
          verify: async () =>
            (await connectorsApi.connections()).some(
              (c) => c.connector === "mcp" && c.status === "active" && (c.id === found.connection_id || (!!found.server_url && c.mcp_url === found.server_url)),
            ),
          onSuccess: (id) => onDone(id ?? found.connection_id),
        },
      );
    const waiting = oauth.phase === "starting" || oauth.phase === "waiting" || oauth.phase === "redirecting";
    return (
      <>
        <div className="rounded-[12px] bg-[var(--glass-control)] px-3 py-2.5">
          <div className="text-[13.5px] font-semibold">{found.server_name || new URL(url.trim()).hostname}</div>
          <div className="mt-0.5 text-[12px] text-fg-2">
            {tools.length ? `${tools.length} tool${tools.length === 1 ? "" : "s"}` : found.needs_oauth ? "Tools appear after you sign in" : "No tools reported"}
            {found.needs_oauth ? " · Needs sign-in" : ""}
          </div>
        </div>
        {tools.length > 0 && (
          <ul className="mt-2 max-h-40 space-y-1 overflow-y-auto pr-1 text-[12.5px]">
            {tools.map((t) => (
              <li key={t.name} className="min-w-0">
                <span className="font-mono text-[12px] font-medium">{t.name}</span>
                {t.description && <span className="ml-2 text-fg-2">{t.description.slice(0, 90)}</span>}
              </li>
            ))}
          </ul>
        )}
        <p className="mt-3 text-[12px] text-fg-2">Server-provided descriptions are shown to the model as untrusted text. Tools that change things ask first.</p>
        {found.needs_oauth ? (
          <>
            <button onClick={authorize} disabled={waiting} className="btn-primary mt-3 flex h-10 w-full items-center justify-center gap-2 rounded-full text-[13.5px] font-semibold disabled:opacity-60">
              {waiting && <LoaderCircle size={15} className="animate-spin" />} Sign in to authorize
            </button>
            <WaitingNote phase={oauth.phase} message={oauth.message} onRetry={oauth.reset} />
          </>
        ) : (
          <button onClick={() => onDone(found.connection_id)} className="btn-primary mt-3 h-10 w-full rounded-full text-[13.5px] font-semibold">
            Done
          </button>
        )}
      </>
    );
  }

  return (
    <>
      <label className="block">
        <span className="mb-1 block px-1 text-[12px] font-semibold text-fg-2">Remote MCP server URL</span>
        <input
          type="url"
          value={url}
          autoFocus
          placeholder="https://mcp.example.com/mcp"
          autoComplete="off"
          spellCheck={false}
          onChange={(e) => setUrl(e.target.value)}
          onKeyDown={(e) => e.key === "Enter" && !busy && void discover()}
          className="control h-10 w-full rounded-[12px] px-3 text-[13.5px] outline-none placeholder:text-fg-3 focus-visible:outline-2"
        />
      </label>
      <button onClick={() => setAdvanced((a) => !a)} aria-expanded={advanced} className="mt-3 flex items-center gap-1 text-[12.5px] font-medium text-fg-2">
        <ChevronDown size={13} className={clsx("transition-transform", !advanced && "-rotate-90")} /> Advanced
      </button>
      {advanced && (
        <div className="mt-2 space-y-2.5">
          <p className="text-[12px] text-fg-2">Only needed when the server has no automatic sign-in. Secrets are stored encrypted and never shown again.</p>
          <input value={clientId} onChange={(e) => setClientId(e.target.value)} placeholder="OAuth client ID" autoComplete="off" spellCheck={false} aria-label="OAuth client ID" className="control h-10 w-full rounded-[12px] px-3 text-[13px] outline-none placeholder:text-fg-3 focus-visible:outline-2" />
          <input type="password" value={clientSecret} onChange={(e) => setClientSecret(e.target.value)} placeholder="OAuth client secret" autoComplete="new-password" aria-label="OAuth client secret" className="control h-10 w-full rounded-[12px] px-3 text-[13px] outline-none placeholder:text-fg-3 focus-visible:outline-2" />
          <textarea value={headers} onChange={(e) => setHeaders(e.target.value)} placeholder={"Headers, one per line\nAuthorization: Bearer …"} aria-label="Static headers" rows={3} spellCheck={false} autoComplete="off" className="control w-full resize-none rounded-[12px] px-3 py-2 font-mono text-[12px] outline-none placeholder:text-fg-3 focus-visible:outline-2" />
        </div>
      )}
      {error && (
        <p role="alert" className="mt-3 text-[12.5px] text-danger">
          {error}
        </p>
      )}
      <button onClick={discover} disabled={busy || !url.trim()} className="btn-primary mt-4 flex h-10 w-full items-center justify-center gap-2 rounded-full text-[13.5px] font-semibold disabled:opacity-60">
        {busy && <LoaderCircle size={15} className="animate-spin" />} Discover
      </button>
    </>
  );
}

/* ── Shell ────────────────────────────────────────────────────────────────── */

export default function ConnectFlow({ target, onClose, onDone }: { target: FlowTarget; onClose: () => void; onDone: (connectionId?: string) => void }) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  let title: string;
  let glyph: ReactNode;
  let body: ReactNode;
  if (target.kind === "mcp") {
    title = "Add a custom connector";
    glyph = <ConnectorGlyph connector={{ id: "mcp", name: "M" }} size={36} />;
    body = <McpForm initialUrl={target.url} onDone={onDone} />;
  } else {
    const { connector, reconnect } = target;
    title = `${reconnect ? "Reconnect" : "Connect"} ${connector.name}`;
    glyph = <ConnectorGlyph connector={connector} size={36} />;
    body =
      connector.auth === "telegram" ? (
        <TelegramLink onDone={onDone} />
      ) : connector.auth === "mcp" && !reconnect ? (
        <McpForm initialUrl={connector.mcp_url} onDone={onDone} />
      ) : (
        <OAuthConnect connector={connector} reconnect={reconnect} onDone={onDone} />
      );
  }

  return (
    <div className="fixed inset-0 z-[1500] grid place-items-center px-4" style={{ background: "rgb(0 0 0 / 0.28)" }} onPointerDown={(e) => e.target === e.currentTarget && onClose()}>
      <Popover label={title} className="w-[440px] max-w-full">
        <div className="max-h-[80vh] overflow-y-auto p-5">
          <div className="mb-4 flex items-center gap-3">
            {glyph}
            <h2 className="min-w-0 flex-1 truncate text-[16px] font-semibold tracking-[-0.01em]">{title}</h2>
            <button onClick={onClose} aria-label="Close" className="control grid size-8 place-items-center rounded-full">
              <X size={15} />
            </button>
          </div>
          {body}
        </div>
      </Popover>
    </div>
  );
}
