"use client";

import { FitAddon } from "@xterm/addon-fit";
import { Terminal, type ITheme } from "@xterm/xterm";
import "@xterm/xterm/css/xterm.css";
import clsx from "clsx";
import { Plus, RefreshCw, X } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { wsUrl } from "@/lib/api";
import { useThemeName } from "./EditorPanel";

const DARK: ITheme = {
  background: "#00000000",
  foreground: "#ebe8df",
  cursor: "#f7b83d",
  cursorAccent: "#111111",
  selectionBackground: "#f7b83d44",
  black: "#2a2a2c",
  red: "#ee6a5a",
  green: "#8fcf9d",
  yellow: "#f0c05a",
  blue: "#5fb3c4",
  magenta: "#d98aa0",
  cyan: "#5cc4bb",
  white: "#d8d5cb",
  brightBlack: "#6c6a65",
  brightRed: "#ff8678",
  brightGreen: "#a9e0b4",
  brightYellow: "#f7d27a",
  brightBlue: "#7cc6d6",
  brightMagenta: "#e8a4b8",
  brightCyan: "#7ad6cd",
  brightWhite: "#fbf9f2",
};

const LIGHT: ITheme = {
  background: "#00000000",
  foreground: "#1f1e1b",
  cursor: "#b86e00",
  cursorAccent: "#ffffff",
  selectionBackground: "#ee9e1044",
  black: "#1f1e1b",
  red: "#c9222b",
  green: "#2f7d4f",
  yellow: "#8a5a10",
  blue: "#1f7a8c",
  magenta: "#a8476a",
  cyan: "#0f766e",
  white: "#7c7a73",
  brightBlack: "#5c5a55",
  brightRed: "#df3a42",
  brightGreen: "#3f9660",
  brightYellow: "#a06a1c",
  brightBlue: "#2a8fa3",
  brightMagenta: "#bd5c80",
  brightCyan: "#1b8d83",
  brightWhite: "#3a3935",
};

type Status = "connecting" | "open" | "closed";

function TerminalView({ projectId, visible, theme }: { projectId: string; visible: boolean; theme: "light" | "dark" }) {
  const host = useRef<HTMLDivElement>(null);
  const termRef = useRef<Terminal | null>(null);
  const fitRef = useRef<FitAddon | null>(null);
  const [status, setStatus] = useState<Status>("connecting");
  const [message, setMessage] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  const themeRef = useRef(theme);
  useEffect(() => {
    themeRef.current = theme;
  }, [theme]);

  useEffect(() => {
    const el = host.current;
    if (!el) return;
    const term = new Terminal({
      fontFamily: 'var(--font-geist-mono), "Geist Mono", ui-monospace, Menlo, monospace',
      fontSize: 12.5,
      lineHeight: 1.25,
      cursorBlink: false,
      allowTransparency: true,
      scrollback: 5000,
      theme: themeRef.current === "light" ? LIGHT : DARK,
    });
    const fit = new FitAddon();
    term.loadAddon(fit);
    term.open(el);
    termRef.current = term;
    fitRef.current = fit;

    const ws = new WebSocket(wsUrl(`/api/ide/projects/${projectId}/terminal`));
    ws.onopen = () => {
      setStatus("open");
      setMessage(null);
      try {
        fit.fit();
      } catch {
        /* hidden */
      }
      ws.send(JSON.stringify({ type: "resize", rows: term.rows, cols: term.cols }));
    };
    ws.onmessage = (ev) => {
      try {
        const m = JSON.parse(String(ev.data)) as { type: string; data?: string; message?: string };
        if (m.type === "output" && m.data) term.write(m.data);
        else if (m.type === "error") {
          setMessage(m.message ?? "Terminal error");
        }
      } catch {
        /* ignore */
      }
    };
    ws.onclose = () => setStatus("closed");
    ws.onerror = () => setMessage((m) => m ?? "Could not connect to the terminal.");

    const input = term.onData((data) => {
      if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ type: "input", data }));
    });
    const resize = term.onResize(({ rows, cols }) => {
      if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ type: "resize", rows, cols }));
    });
    const ro = new ResizeObserver(() => {
      if (el.offsetParent === null) return; // hidden tab
      try {
        fit.fit();
      } catch {
        /* ignore */
      }
    });
    ro.observe(el);

    return () => {
      ro.disconnect();
      input.dispose();
      resize.dispose();
      ws.close();
      term.dispose();
      termRef.current = null;
      fitRef.current = null;
    };
  }, [projectId, attempt]);

  useEffect(() => {
    if (termRef.current) termRef.current.options.theme = theme === "light" ? LIGHT : DARK;
  }, [theme, attempt]);

  useEffect(() => {
    if (!visible) return;
    const raf = requestAnimationFrame(() => {
      try {
        fitRef.current?.fit();
        termRef.current?.focus();
      } catch {
        /* ignore */
      }
    });
    return () => cancelAnimationFrame(raf);
  }, [visible, attempt]);

  return (
    <div className={clsx("relative h-full", !visible && "hidden")}>
      <div ref={host} className="h-full px-3 pt-1.5" role="group" aria-label="Terminal" />
      {status !== "open" && (
        <div className="absolute inset-x-0 bottom-0 flex items-center gap-3 border-t border-[var(--edge)] bg-[var(--glass-content)] px-3 py-2 text-[12.5px]" role="status">
          <span className={clsx("flex-1 truncate", message ? "text-danger" : "text-fg-2")}>
            {status === "connecting" ? "Connecting to the sandbox…" : (message ?? "Terminal disconnected.")}
          </span>
          {status === "closed" && (
            <button
              onClick={() => {
                setStatus("connecting");
                setMessage(null);
                setAttempt((n) => n + 1);
              }}
              className="control flex items-center gap-1.5 rounded-full px-3 py-1 text-[12px] font-medium"
            >
              <RefreshCw size={12} /> Reconnect
            </button>
          )}
        </div>
      )}
    </div>
  );
}

export default function TerminalPanel({ projectId, visible }: { projectId: string; visible: boolean }) {
  const theme = useThemeName();
  const [terms, setTerms] = useState<number[]>([1]);
  const [active, setActive] = useState(1);
  const counter = useRef(1);

  const add = useCallback(() => {
    const id = ++counter.current;
    setTerms((t) => [...t, id]);
    setActive(id);
  }, []);

  const remove = (id: number) => {
    setTerms((t) => {
      const next = t.filter((x) => x !== id);
      if (!next.length) return t; // keep one
      setActive((a) => (a === id ? next[next.length - 1] : a));
      return next;
    });
  };

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="flex h-7 shrink-0 items-center gap-1 px-2" role="tablist" aria-label="Terminals">
        {terms.map((id, i) => (
          <div
            key={id}
            role="tab"
            aria-selected={active === id}
            tabIndex={0}
            onClick={() => setActive(id)}
            onKeyDown={(e) => (e.key === "Enter" || e.key === " ") && setActive(id)}
            className={clsx("flex cursor-default items-center gap-1 rounded-md px-2 py-0.5 text-[11.5px]", active === id ? "bg-[var(--glass-control)] font-medium" : "text-fg-2 hover:bg-[var(--glass-control)]")}
          >
            bash {i + 1}
            {terms.length > 1 && (
              <button
                aria-label={`Close terminal ${i + 1}`}
                onClick={(e) => {
                  e.stopPropagation();
                  remove(id);
                }}
                className="grid size-4 place-items-center rounded hover:bg-[var(--glass-selected)]"
              >
                <X size={10} />
              </button>
            )}
          </div>
        ))}
        <button aria-label="New terminal" title="New terminal" onClick={add} className="grid size-5 place-items-center rounded-md text-fg-2 hover:bg-[var(--glass-control)] hover:text-fg">
          <Plus size={12} />
        </button>
      </div>
      <div className="relative min-h-0 flex-1">
        {terms.map((id) => (
          <div key={id} className={clsx("absolute inset-0", active !== id && "hidden")}>
            <TerminalView projectId={projectId} visible={visible && active === id} theme={theme} />
          </div>
        ))}
      </div>
    </div>
  );
}
