"use client";

import { useCallback, useEffect, useState } from "react";
import { island } from "@/components/island/island";
import { describeError, ideApi } from "./ideApi";
import type { Emitter, IDEEvent, SandboxStatus } from "./types";

/** Sandbox state for one project: status from the API, kept fresh by project events and a slow poll. */
export function useSandbox(projectId: string, bus: Emitter<IDEEvent>) {
  const [status, setStatus] = useState<SandboxStatus | null>(null);
  const [warning, setWarning] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  /** Seconds until the sandbox is stopped, only while the warning is showing. */
  const [remaining, setRemaining] = useState<number | null>(null);

  const refresh = useCallback(async () => {
    try {
      const s = await ideApi.sandbox(projectId);
      setStatus(s);
      if (s.status === "stopped") setWarning(false);
    } catch {
      /* keep the last known state */
    }
  }, [projectId]);

  useEffect(() => {
    const first = window.setTimeout(() => void refresh(), 0);
    const poll = window.setInterval(() => void refresh(), 20000);
    return () => {
      window.clearTimeout(first);
      window.clearInterval(poll);
    };
  }, [refresh]);

  useEffect(
    () =>
      bus.subscribe((e) => {
        if (e.type === "sandbox_stopped") {
          setStatus((s) => ({ status: "stopped", expires_at: null, idle_sec: s?.idle_sec ?? 900 }));
          setWarning(false);
        } else if (e.type === "sandbox_expiring") {
          setWarning(true);
          island.notify({
            title: "Sandbox stops in 2 minutes",
            detail: "Your files are saved. Keep it alive to keep working.",
            actionLabel: "Keep alive",
            onAction: () => void ideApi.startSandbox(projectId).then((s) => setStatus(s)).catch(() => {}),
            ttl: 20000,
          });
          void refresh();
        } else if (e.type === "terminal_output" || e.type === "file_changed") {
          // Activity: the server extends the sandbox, so the warning no longer applies.
          setWarning(false);
        }
      }),
    [bus, refresh, projectId],
  );

  useEffect(() => {
    if (!warning || !status?.expires_at) return;
    const end = Date.parse(status.expires_at);
    const tick = () => setRemaining(Math.max(0, Math.round((end - Date.now()) / 1000)));
    tick();
    const t = window.setInterval(tick, 1000);
    return () => window.clearInterval(t);
  }, [warning, status?.expires_at]);

  /** Starts a stopped sandbox (restoring files from the database) or, if running, keeps it alive. */
  const start = useCallback(async () => {
    setBusy(true);
    setError(null);
    try {
      const s = await ideApi.startSandbox(projectId);
      setStatus(s);
      setWarning(false);
      bus.emit({ type: "fs_changed" });
    } catch (e) {
      setError(describeError(e).message);
    } finally {
      setBusy(false);
    }
  }, [projectId, bus]);

  const stop = useCallback(async () => {
    setBusy(true);
    try {
      setStatus(await ideApi.stopSandbox(projectId));
      setWarning(false);
    } catch (e) {
      setError(describeError(e).message);
    } finally {
      setBusy(false);
    }
  }, [projectId]);

  return { status, running: status?.status === "running", warning, remaining, busy, error, start, stop, refresh };
}
