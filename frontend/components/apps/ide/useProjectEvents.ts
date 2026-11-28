"use client";

import { useEffect, useRef } from "react";
import { subscribeSessionEvents } from "@/hooks/useAgentSession";
import { wsUrl } from "@/lib/api";
import type { StreamEvent } from "@/lib/types";
import type { Emitter, IDEEvent } from "./types";

function normalize(raw: unknown): IDEEvent | null {
  if (!raw || typeof raw !== "object") return null;
  const e = raw as Record<string, unknown>;
  const str = (k: string) => (typeof e[k] === "string" ? (e[k] as string) : "");
  switch (e.type) {
    case "file_changed":
      return str("path") ? { type: "file_changed", path: str("path") } : null;
    case "file_deleted":
      return str("path") ? { type: "file_deleted", path: str("path") } : null;
    case "file_renamed":
      return str("path") ? { type: "file_renamed", path: str("path"), old_path: str("old_path") } : null;
    case "fs_changed":
      return { type: "fs_changed" };
    case "preview_ready":
      return str("url") ? { type: "preview_ready", url: str("url"), port: Number(e.port) || 0 } : null;
    case "sandbox_stopped":
      return { type: "sandbox_stopped", reason: str("reason") };
    case "sandbox_expiring":
      return { type: "sandbox_expiring", seconds: Number(e.seconds) || 120 };
    case "terminal_output":
      return typeof e.data === "string" ? { type: "terminal_output", data: e.data } : null;
    default:
      return null;
  }
}

/** Pipes the project WebSocket (with backoff reconnect) and the agent session's UI events onto one bus. */
export function useProjectEvents(projectId: string, bus: Emitter<IDEEvent>, onConnection?: (live: boolean) => void) {
  const connRef = useRef(onConnection);
  useEffect(() => {
    connRef.current = onConnection;
  }, [onConnection]);

  useEffect(() => {
    let ws: WebSocket | null = null;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let attempt = 0;
    let stopped = false;

    const connect = () => {
      if (stopped) return;
      ws = new WebSocket(wsUrl(`/api/ide/projects/${projectId}/events`));
      ws.onopen = () => {
        attempt = 0;
        connRef.current?.(true);
      };
      ws.onmessage = (m) => {
        try {
          const ev = normalize(JSON.parse(String(m.data)));
          if (ev) bus.emit(ev);
        } catch {
          /* ignore malformed */
        }
      };
      ws.onclose = (ev) => {
        connRef.current?.(false);
        // 4401/4403/4404: not authenticated, forbidden or unknown project: do not hammer the server.
        if (stopped || (ev.code >= 4400 && ev.code < 4500)) return;
        attempt += 1;
        timer = setTimeout(connect, Math.min(15000, 800 * 2 ** Math.min(attempt, 5)));
      };
    };
    connect();

    const off = subscribeSessionEvents("ide", projectId, (e: StreamEvent) => {
      const ev = normalize(e);
      if (ev) bus.emit(ev);
    });

    return () => {
      stopped = true;
      clearTimeout(timer);
      ws?.close();
      off();
    };
  }, [projectId, bus]);
}
