"use client";

import clsx from "clsx";
import { Plug, Plus, Search } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { useConnectors } from "@/hooks/useConnectors";
import { CATEGORIES, filterConnectors } from "@/lib/connectors";
import type { SettingsRequest } from "@/lib/handoff";
import type { ConnectorCategory, ConnectorDoc } from "@/lib/types";
import { ErrorRow, Skeleton } from "../apps/agents/shared";
import ConnectFlow, { type FlowTarget } from "./ConnectFlow";
import ConnectionDetail from "./ConnectionDetail";
import { ConnectorCard } from "./ConnectorCard";

/** A deep link into the directory; `nonce` makes a repeat of the same request count as new. */
export type DirectoryRequest = SettingsRequest & { nonce: number };

type View = { kind: "grid" } | { kind: "detail"; connectionId: string; connectorId: string };

export default function Directory({ request }: { request?: DirectoryRequest | null }) {
  const { items, loading, error, reload } = useConnectors();
  const [query, setQuery] = useState("");
  const [category, setCategory] = useState<ConnectorCategory | "all">("all");
  const [view, setView] = useState<View>({ kind: "grid" });
  const [flow, setFlow] = useState<FlowTarget | null>(null);
  const [detailKey, setDetailKey] = useState(0);
  const handled = useRef(0);

  // Deep links from Spotlight and the Inbox, applied once the catalog is in.
  useEffect(() => {
    if (!request || request.nonce === handled.current) return;
    if (request.connection) {
      handled.current = request.nonce;
      const owner = items.find((c) => c.connections?.some((x) => x.id === request.connection));
      const t = setTimeout(() => setView({ kind: "detail", connectionId: request.connection!, connectorId: owner?.id ?? "" }), 0);
      return () => clearTimeout(t);
    }
    if (request.connect && !loading) {
      handled.current = request.nonce;
      const target = items.find((c) => c.id === request.connect);
      const t = setTimeout(() => {
        if (target) setFlow({ kind: "connector", connector: target });
      }, 0);
      return () => clearTimeout(t);
    }
  }, [request, items, loading]);

  const shown = useMemo(() => filterConnectors(items, query, category), [items, query, category]);
  const showCustomTile = (category === "all" || category === "custom") && (!query.trim() || "custom mcp connector".includes(query.trim().toLowerCase()));
  const connectedCount = items.filter((c) => c.connections?.length).length;

  if (view.kind === "detail") {
    const connector = items.find((c) => c.id === view.connectorId) as ConnectorDoc | undefined;
    return (
      <>
        <ConnectionDetail
          key={detailKey}
          connectionId={view.connectionId}
          connector={connector}
          onBack={() => setView({ kind: "grid" })}
          onChanged={() => void reload()}
          onReconnect={(conn) => {
            const c = connector ?? { id: conn.connector, name: conn.server_name || conn.label, description: "", category: "custom" as const, auth: "oauth" as const };
            setFlow({ kind: "connector", connector: c, reconnect: conn });
          }}
        />
        {flow && (
          <ConnectFlow
            target={flow}
            onClose={() => setFlow(null)}
            onDone={() => {
              setFlow(null);
              void reload();
              setDetailKey((k) => k + 1); // remount the detail so it reloads
            }}
          />
        )}
      </>
    );
  }

  return (
    <div>
      <div className="mb-4 flex flex-wrap items-center gap-3">
        <div className="min-w-0 flex-1">
          <h2 className="text-[17px] font-semibold tracking-[-0.01em]">Connectors</h2>
          <p className="text-[12.5px] text-fg-2">
            {connectedCount ? `${connectedCount} connected. ` : ""}Let Lumia read and act in your other apps. It asks before it changes anything.
          </p>
        </div>
        <label className="control flex h-9 w-56 max-w-full items-center gap-2 rounded-full px-3">
          <Search size={14} className="text-fg-2" />
          <input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search connectors"
            aria-label="Search connectors"
            className="w-full bg-transparent text-[13px] outline-none placeholder:text-fg-3"
          />
        </label>
      </div>

      <div role="tablist" aria-label="Category" className="mb-4 flex flex-wrap gap-1.5">
        {CATEGORIES.map((c) => (
          <button
            key={c.id}
            role="tab"
            aria-selected={category === c.id}
            onClick={() => setCategory(c.id)}
            className={clsx("control h-8 rounded-full px-3 text-[12.5px] font-medium")}
            data-selected={category === c.id}
          >
            {c.label}
          </button>
        ))}
      </div>

      {error && <ErrorRow message={error} onRetry={() => void reload()} />}

      {loading ? (
        <div className="grid grid-cols-[repeat(auto-fill,minmax(250px,1fr))] gap-3" aria-busy>
          {Array.from({ length: 6 }, (_, i) => (
            <Skeleton key={i} className="h-[112px] rounded-[16px]" />
          ))}
        </div>
      ) : (
        <>
          {!error && items.length === 0 && (
            <div className="mb-4 flex flex-col items-center rounded-[16px] bg-[var(--glass-control)] px-6 py-8 text-center">
              <Plug size={22} className="text-fg-2" />
              <p className="mt-2 text-[14px] font-semibold">No connectors available yet</p>
              <p className="mt-1 max-w-[340px] text-[12.5px] text-fg-2">The connector catalog is empty or this server does not offer connectors yet. You can still add a remote MCP server.</p>
            </div>
          )}
          {items.length > 0 && shown.length === 0 && !showCustomTile && <p className="py-6 text-[13px] text-fg-2">No connector matches that search.</p>}
          <div className="grid grid-cols-[repeat(auto-fill,minmax(250px,1fr))] gap-3">
            {shown.map((c) => (
              <ConnectorCard
                key={c.id}
                connector={c}
                onConnect={() => setFlow({ kind: "connector", connector: c })}
                onOpen={() => {
                  const first = c.connections?.[0];
                  if (first) setView({ kind: "detail", connectionId: first.id, connectorId: c.id });
                }}
              />
            ))}
            {showCustomTile && (
              <button
                onClick={() => setFlow({ kind: "mcp" })}
                className="flex min-h-[112px] flex-col items-start justify-between gap-3 rounded-[16px] p-3.5 text-left shadow-[inset_0_0_0_.5px_var(--edge)] hover:bg-[var(--glass-control)]"
                style={{ borderStyle: "dashed" }}
              >
                <span className="grid size-10 place-items-center rounded-[11px] bg-[var(--glass-control)] text-fg-2">
                  <Plus size={18} />
                </span>
                <span>
                  <span className="block text-[14px] font-semibold">Add a custom connector</span>
                  <span className="block text-[12.5px] text-fg-2">Paste a remote MCP server URL</span>
                </span>
              </button>
            )}
          </div>
        </>
      )}

      {flow && (
        <ConnectFlow
          target={flow}
          onClose={() => setFlow(null)}
          onDone={(connectionId) => {
            const connectorId = flow.kind === "connector" ? flow.connector.id : "";
            setFlow(null);
            void reload();
            if (connectionId) setView({ kind: "detail", connectionId, connectorId });
          }}
        />
      )}
    </div>
  );
}
