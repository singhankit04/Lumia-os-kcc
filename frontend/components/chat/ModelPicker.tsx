"use client";

import clsx from "clsx";
import { Check, ChevronDown, Cpu, KeyRound, RefreshCw, Search, Settings2, Sparkles } from "lucide-react";
import { AnimatePresence, motion } from "motion/react";
import { useEffect, useMemo, useRef, useState } from "react";
import { GlassLayer } from "@/components/ui";
import { useLLMCatalog } from "@/hooks/useLLMCatalog";
import { useOS } from "@/hooks/useOS";
import { sessionsApi } from "@/lib/api";
import type { CredentialSource, KeyProvider, LLMModelDoc, LLMProviderId } from "@/lib/types";

const PROVIDER_LABELS: Record<KeyProvider, string> = {
  groq: "Groq",
  google: "Google",
  cloudflare: "Cloudflare",
  nvidia: "NVIDIA",
};

const PROVIDER_ORDER: KeyProvider[] = ["groq", "google", "cloudflare", "nvidia"];

export interface ModelPickerProps {
  sessionId?: string | null;
  compact?: boolean;
}

export default function ModelPicker({ sessionId, compact }: ModelPickerProps) {
  const { models, providers, selection, refreshing, refresh, select } = useLLMCatalog();
  const { launch } = useOS();
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [tab, setTab] = useState<"all" | KeyProvider>("all");
  const rootRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: PointerEvent) => {
      if (!rootRef.current?.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpen(false);
    };
    document.addEventListener("pointerdown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("pointerdown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);

  const activeModel = useMemo(() => {
    if (selection.model === "auto" || !selection.model) return null;
    return models.find(
      (m) => m.model_id === selection.model && (selection.provider === "auto" || m.provider === selection.provider),
    );
  }, [models, selection]);

  const activeProviderDoc = useMemo(
    () => (selection.provider !== "auto" ? providers.find((p) => p.provider === selection.provider) : null),
    [providers, selection.provider],
  );

  const label = useMemo(() => {
    if (selection.provider === "auto" && selection.model === "auto") return "Auto · Lumia";
    if (activeModel) return `${PROVIDER_LABELS[activeModel.provider]} · ${activeModel.display_name.replace(/^[^—]+—\s*/, "")}`;
    if (selection.model !== "auto") {
      const pPrefix = selection.provider !== "auto" ? `${PROVIDER_LABELS[selection.provider]} · ` : "";
      return `${pPrefix}${selection.model}`;
    }
    return `${PROVIDER_LABELS[selection.provider as KeyProvider] ?? selection.provider} · Auto`;
  }, [activeModel, selection]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return models.filter((m) => {
      if (tab !== "all" && m.provider !== tab) return false;
      if (!q) return true;
      return (
        m.model_id.toLowerCase().includes(q) ||
        m.display_name.toLowerCase().includes(q) ||
        m.provider.includes(q)
      );
    });
  }, [models, tab, query]);

  const pick = async (provider: LLMProviderId, model: string, credentialSource: CredentialSource = "auto") => {
    setOpen(false);
    try {
      await select(provider, model, credentialSource);
      if (sessionId) {
        await sessionsApi.setModel(sessionId, provider, model);
      }
    } catch {
      /* handled via catalog state */
    }
  };

  const usingUserKey =
    selection.credential_source === "user" ||
    (selection.credential_source === "auto" && Boolean(activeModel?.user_has_key || activeProviderDoc?.user_configured));

  return (
    <div ref={rootRef} className="relative inline-flex items-center">
      <button
        type="button"
        aria-haspopup="dialog"
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
        className={clsx(
          "control inline-flex items-center gap-1.5 rounded-full px-2.5 text-[12px] font-medium text-fg-2 transition-colors hover:text-fg",
          compact ? "h-6 max-w-[180px]" : "h-7 max-w-[260px]",
        )}
        title={`Active model: ${label}`}
      >
        {selection.provider === "auto" && selection.model === "auto" ? (
          <Sparkles size={12} className="shrink-0 text-[var(--accent-text)]" />
        ) : (
          <Cpu size={12} className="shrink-0 text-[var(--accent-text)]" />
        )}
        <span className="truncate">{label}</span>
        {usingUserKey && <KeyRound size={11} className="shrink-0 text-fg-3" aria-label="Using your key" />}
        <ChevronDown size={12} className={clsx("shrink-0 transition-transform", open && "rotate-180")} />
      </button>

      <AnimatePresence>
        {open && (
          <motion.div
            initial={{ opacity: 0, y: 6, scale: 0.98 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, y: 4, scale: 0.98 }}
            transition={{ duration: 0.16, ease: [0.16, 1, 0.3, 1] }}
            role="dialog"
            aria-label="Select LLM model"
            className="absolute bottom-full left-0 z-40 mb-2 w-[340px] max-w-[90vw] rounded-[20px] shadow-[var(--shadow-pop)]"
          >
            <GlassLayer variant="glass-pop" radius={20} />
            <div className="relative z-10 p-2.5 text-[12.5px]">
              <div className="mb-2 flex items-center gap-1.5">
                <div className="control flex h-8 flex-1 items-center gap-1.5 rounded-[12px] px-2.5">
                  <Search size={13} className="shrink-0 text-fg-3" />
                  <input
                    type="text"
                    value={query}
                    onChange={(e) => setQuery(e.target.value)}
                    placeholder="Search discovered models…"
                    className="min-w-0 flex-1 bg-transparent text-[12.5px] outline-none placeholder:text-fg-3"
                  />
                </div>
                <button
                  type="button"
                  onClick={() => void refresh(true)}
                  disabled={refreshing}
                  title="Refresh dynamic model discovery"
                  aria-label="Refresh models"
                  className="control grid size-8 shrink-0 place-items-center rounded-[12px] text-fg-2 hover:text-fg"
                >
                  <RefreshCw size={13} className={clsx(refreshing && "animate-spin")} />
                </button>
              </div>

              <div className="mb-2 flex flex-wrap gap-1">
                <button
                  type="button"
                  onClick={() => setTab("all")}
                  className={clsx("rounded-full px-2.5 py-1 text-[11.5px] font-medium", tab === "all" ? "bg-[var(--glass-selected)] text-fg" : "text-fg-2 hover:bg-[var(--glass-control)]")}
                >
                  All
                </button>
                {PROVIDER_ORDER.map((p) => (
                  <button
                    key={p}
                    type="button"
                    onClick={() => setTab(p)}
                    className={clsx("rounded-full px-2.5 py-1 text-[11.5px] font-medium", tab === p ? "bg-[var(--glass-selected)] text-fg" : "text-fg-2 hover:bg-[var(--glass-control)]")}
                  >
                    {PROVIDER_LABELS[p]}
                  </button>
                ))}
              </div>

              <div className="max-h-[260px] space-y-1 overflow-y-auto pr-0.5">
                <button
                  type="button"
                  onClick={() => void pick("auto", "auto", "auto")}
                  className={clsx(
                    "flex w-full items-center gap-2 rounded-[12px] px-2.5 py-2 text-left transition-colors",
                    selection.provider === "auto" && selection.model === "auto"
                      ? "bg-[var(--glass-selected)]"
                      : "hover:bg-[var(--glass-control)]",
                  )}
                >
                  <Sparkles size={14} className="shrink-0 text-[var(--accent-text)]" />
                  <div className="min-w-0 flex-1">
                    <div className="font-semibold">Auto (Smart Routing)</div>
                    <div className="text-[11px] text-fg-2">Best healthy model across available pools</div>
                  </div>
                  {selection.provider === "auto" && selection.model === "auto" && <Check size={14} className="shrink-0" />}
                </button>

                {tab !== "all" && (
                  <button
                    type="button"
                    onClick={() => void pick(tab, "auto", "auto")}
                    className={clsx(
                      "flex w-full items-center gap-2 rounded-[12px] px-2.5 py-1.5 text-left transition-colors",
                      selection.provider === tab && selection.model === "auto"
                        ? "bg-[var(--glass-selected)]"
                        : "hover:bg-[var(--glass-control)]",
                    )}
                  >
                    <Cpu size={13} className="shrink-0 text-fg-2" />
                    <span className="flex-1 truncate font-medium">Auto on {PROVIDER_LABELS[tab]}</span>
                    {selection.provider === tab && selection.model === "auto" && <Check size={13} />}
                  </button>
                )}

                {filtered.length === 0 ? (
                  <div className="rounded-[12px] bg-[var(--glass-control)] px-3 py-3 text-center text-[12px] text-fg-2">
                    <p>No models discovered{tab !== "all" ? ` for ${PROVIDER_LABELS[tab]}` : ""} yet.</p>
                    <button
                      type="button"
                      onClick={() => {
                        setOpen(false);
                        launch("settings");
                      }}
                      className="mt-1.5 font-semibold underline underline-offset-2 hover:text-fg"
                    >
                      Add API key or refresh in Settings
                    </button>
                  </div>
                ) : (
                  filtered.map((m: LLMModelDoc) => {
                    const selected =
                      selection.model === m.model_id &&
                      (selection.provider === m.provider || selection.provider === "auto");
                    const cleanName = m.display_name.replace(/^[^—]+—\s*/, "");
                    return (
                      <button
                        key={m.endpoint_id}
                        type="button"
                        disabled={!m.available}
                        onClick={() =>
                          void pick(
                            m.provider,
                            m.model_id,
                            m.user_has_key ? "user" : m.lumia_has_key ? "lumia" : "auto",
                          )
                        }
                        className={clsx(
                          "flex w-full items-center gap-2 rounded-[12px] px-2.5 py-1.5 text-left transition-colors disabled:opacity-50",
                          selected ? "bg-[var(--glass-selected)]" : "hover:bg-[var(--glass-control)]",
                        )}
                      >
                        <div className="min-w-0 flex-1">
                          <div className="flex items-center gap-1.5">
                            <span className="truncate font-medium">{cleanName}</span>
                            {m.capabilities?.supports_tools && (
                              <span className="rounded bg-[var(--glass-control)] px-1 py-0.5 text-[10px] text-fg-2">Tools</span>
                            )}
                            {m.capabilities?.supports_vision && (
                              <span className="rounded bg-[var(--glass-control)] px-1 py-0.5 text-[10px] text-fg-2">Vision</span>
                            )}
                            {m.capabilities?.supports_reasoning && (
                              <span className="rounded bg-[var(--glass-control)] px-1 py-0.5 text-[10px] text-fg-2">Reason</span>
                            )}
                          </div>
                          <div className="flex items-center gap-1.5 text-[11px] text-fg-3">
                            <span>{PROVIDER_LABELS[m.provider]}</span>
                            <span>·</span>
                            <span className="truncate">{m.model_id}</span>
                          </div>
                        </div>
                        <span
                          className={clsx(
                            "shrink-0 rounded-full px-1.5 py-0.5 text-[10.5px] font-medium",
                            m.user_has_key
                              ? "bg-[var(--glass-selected)] text-fg"
                              : m.lumia_has_key
                                ? "bg-[var(--glass-control)] text-fg-2"
                                : "text-fg-3",
                          )}
                        >
                          {m.user_has_key ? "Your key" : m.lumia_has_key ? "Lumia" : "Key needed"}
                        </span>
                        {selected && <Check size={13} className="shrink-0" />}
                      </button>
                    );
                  })
                )}
              </div>

              <div className="mt-2 flex items-center justify-between border-t border-[var(--edge)] pt-2">
                <span className="text-[11px] text-fg-3">{models.filter((m) => m.available).length} ready models</span>
                <button
                  type="button"
                  onClick={() => {
                    setOpen(false);
                    launch("settings");
                  }}
                  className="inline-flex items-center gap-1 text-[11.5px] font-medium text-fg-2 hover:text-fg"
                >
                  <Settings2 size={12} /> Manage API keys
                </button>
              </div>
            </div>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}
