"use client";

import clsx from "clsx";
import { Check, Plus } from "lucide-react";
import { primaryConnection, statusInfo, type StatusInfo } from "@/lib/connectors";
import type { ConnectorDoc } from "@/lib/types";

/** The connector's mark: its icon URL when the catalog gives one, else a tinted initial. */
export function ConnectorGlyph({ connector, size = 40 }: { connector: Pick<ConnectorDoc, "id" | "name" | "icon">; size?: number }) {
  const isUrl = !!connector.icon && /^(https?:\/\/|\/)/.test(connector.icon);
  let hue = 0;
  for (const ch of connector.id) hue = (hue * 31 + ch.charCodeAt(0)) % 360;
  return (
    <span
      aria-hidden
      className="grid shrink-0 place-items-center overflow-hidden rounded-[11px] font-semibold text-[var(--pearl-0)]"
      style={{ width: size, height: size, fontSize: size * 0.42, background: isUrl ? "var(--glass-control)" : `oklch(0.58 0.11 ${hue})` }}
    >
      {isUrl ? (
        // eslint-disable-next-line @next/next/no-img-element
        <img src={connector.icon} alt="" className="size-[70%] object-contain" />
      ) : (
        connector.name.charAt(0).toUpperCase()
      )}
    </span>
  );
}

const TONE: Record<StatusInfo["tone"], string> = {
  ok: "text-ok bg-[color-mix(in_oklch,var(--ok)_16%,transparent)]",
  warn: "text-[var(--accent-text)] bg-[var(--accent-soft)]",
  danger: "text-danger bg-[color-mix(in_oklch,var(--danger)_14%,transparent)]",
  muted: "text-fg-2 bg-[var(--glass-control)]",
};

/** Active / Needs reconnect / Error. Status is text first; the tint only supports it. */
export function StatusChip({ status }: { status: string }) {
  const info = statusInfo(status);
  return (
    <span className={clsx("inline-flex h-[22px] items-center gap-1 rounded-full px-2 text-[11.5px] font-semibold", TONE[info.tone])}>
      {info.tone === "ok" && <span aria-hidden className="size-1.5 rounded-full bg-current" />}
      {info.label}
    </span>
  );
}

export function ConnectorCard({ connector, onOpen, onConnect }: { connector: ConnectorDoc; onOpen: () => void; onConnect: () => void }) {
  const primary = primaryConnection(connector);
  const count = connector.connections?.length ?? 0;
  const connected = count > 0;
  return (
    <div className="flex flex-col gap-3 rounded-[16px] bg-[var(--glass-control)] p-3.5 shadow-[inset_0_0_0_.5px_var(--edge)]">
      <div className="flex items-start gap-3">
        <ConnectorGlyph connector={connector} />
        <div className="min-w-0 flex-1">
          <div className="truncate text-[14px] leading-tight font-semibold">{connector.name}</div>
          <p className="mt-0.5 line-clamp-2 text-[12.5px] leading-snug text-fg-2">{connector.description}</p>
        </div>
      </div>
      <div className="mt-auto flex items-center justify-between gap-2">
        {connected && primary ? (
          <>
            <span className="flex min-w-0 items-center gap-2">
              <StatusChip status={primary.status} />
              <span className="truncate text-[12px] text-fg-2">{count > 1 ? `${count} accounts` : primary.label}</span>
            </span>
            <button onClick={onOpen} className="control flex h-8 shrink-0 items-center gap-1.5 rounded-full px-3 text-[12.5px] font-medium">
              <Check size={13} /> Manage
            </button>
          </>
        ) : (
          <>
            <span className="text-[12px] text-fg-2">Not connected</span>
            <button onClick={onConnect} className="btn-primary flex h-8 shrink-0 items-center gap-1.5 rounded-full px-3.5 text-[12.5px] font-semibold">
              <Plus size={13} /> Connect
            </button>
          </>
        )}
      </div>
    </div>
  );
}
