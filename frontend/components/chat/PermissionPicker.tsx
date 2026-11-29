"use client";

import clsx from "clsx";
import { Shield, ShieldAlert, ShieldCheck } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { sessionsApi } from "@/lib/api";
import type { SessionPermission } from "@/lib/types";

const MODES: { id: SessionPermission; label: string; hint: string }[] = [
  { id: "read-only", label: "Read-only", hint: "The agent can look but not change anything." },
  { id: "workspace-write", label: "Workspace", hint: "The agent can edit your workspace. Risky tools still ask." },
  { id: "full", label: "Full access", hint: "The agent runs everything without extra confirmation, except destructive actions you have not allowed." },
];

const isMode = (v: unknown): v is SessionPermission => MODES.some((m) => m.id === v);

/** Per-session permission mode (`PATCH /api/sessions/{id}/permissions`). Chosen before the first message, it is applied once the session exists. */
export default function PermissionPicker({ sessionId, compact }: { sessionId?: string | null; compact?: boolean }) {
  const [mode, setMode] = useState<SessionPermission>("workspace-write");
  const [error, setError] = useState<string | null>(null);
  const chosen = useRef(false); // true once the person picked a mode that the server may not know yet

  // Load what the server has for an existing session; push a pre-chosen mode to a new one.
  useEffect(() => {
    if (!sessionId) return;
    let live = true;
    (async () => {
      try {
        if (chosen.current) {
          await sessionsApi.setPermissions(sessionId, mode);
        } else {
          const meta = (await sessionsApi.get(sessionId)).meta;
          if (live && isMode(meta?.permissions)) setMode(meta.permissions);
        }
      } catch {
        /* the picker still works; the next change retries */
      }
    })();
    return () => {
      live = false;
    };
    // `mode` is deliberately not a dependency: only a session change triggers a sync.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sessionId]);

  const pick = async (next: SessionPermission) => {
    const prev = mode;
    setMode(next);
    chosen.current = true;
    setError(null);
    if (!sessionId) return;
    try {
      await sessionsApi.setPermissions(sessionId, next);
    } catch {
      setMode(prev);
      setError("Could not change permissions.");
    }
  };

  const Icon = mode === "full" ? ShieldAlert : mode === "read-only" ? ShieldCheck : Shield;
  const current = MODES.find((m) => m.id === mode)!;
  return (
    <label
      className={clsx("control relative inline-flex items-center gap-1.5 rounded-full px-2.5 text-[12px] font-medium text-fg-2", compact ? "h-6" : "h-7")}
      title={error ?? current.hint}
    >
      <Icon size={12} className={clsx("shrink-0", mode === "full" ? "text-danger" : "text-[var(--accent-text)]")} />
      <span className="sr-only">Permissions</span>
      <select
        value={mode}
        onChange={(e) => void pick(e.target.value as SessionPermission)}
        aria-label="Agent permissions"
        className="cursor-pointer appearance-none bg-transparent pr-1 text-[12px] font-medium outline-none"
      >
        {MODES.map((m) => (
          <option key={m.id} value={m.id}>
            {m.label}
          </option>
        ))}
      </select>
    </label>
  );
}
