"use client";

import clsx from "clsx";
import { Check, LoaderCircle, RefreshCw } from "lucide-react";
import { useCallback, useEffect, useMemo, useState } from "react";
import { refreshLLMCatalog, useLLMCatalog } from "@/hooks/useLLMCatalog";
import { api, audioApi } from "@/lib/api";
import type { KeyProvider, LLMSelectionDoc, WhisperModelDoc } from "@/lib/types";

/* Per-user model keys (backend api/keys.py). Shared by the Setup Assistant and Settings -> Models.
   Supports Groq, Google Gemini, Cloudflare Workers AI, and NVIDIA NIM with single or multi-key rotation. */

export type { KeyProvider };

interface ProviderDoc {
  configured: boolean;
  preview: string;
  previews?: string[];
  key_count?: number;
  account_id?: string;
  model?: string;
  chat_model?: string;
  whisper_model?: string;
}
export interface KeysDoc {
  active_provider: KeyProvider | null;
  using_default: boolean;
  selection?: LLMSelectionDoc;
  providers: Record<KeyProvider, ProviderDoc>;
}
interface TestResult {
  success: boolean;
  message: string;
  latency_ms?: number;
  discovered_models?: number;
}

const PROVIDERS: { id: KeyProvider; label: string; blurb: string; keyLabel: string }[] = [
  { id: "groq", label: "Groq", blurb: "Ultra-fast LPU chat models, plus Whisper for voice.", keyLabel: "API key(s)" },
  { id: "google", label: "Google", blurb: "Google Gemini models via AI Studio API key.", keyLabel: "API key(s)" },
  { id: "cloudflare", label: "Cloudflare", blurb: "Workers AI. Needs an Account ID and API token(s).", keyLabel: "API token(s)" },
  { id: "nvidia", label: "NVIDIA NIM", blurb: "Hosted open-weights and reasoning models on NIM.", keyLabel: "API key(s)" },
];

function Field({ label, value, placeholder, onChange }: { label: string; value: string; placeholder?: string; onChange: (v: string) => void }) {
  return (
    <label className="block">
      <span className="mb-1 block px-1 text-[12px] font-semibold text-fg-2">{label}</span>
      <input
        type="text"
        value={value}
        placeholder={placeholder}
        autoComplete="off"
        spellCheck={false}
        onChange={(e) => onChange(e.target.value)}
        className="control h-10 w-full rounded-[12px] px-3 text-[13.5px] outline-none placeholder:text-fg-3 focus-visible:outline-2"
      />
    </label>
  );
}

function MultiKeyField({
  label,
  value,
  placeholder,
  keyCount,
  previews,
  onChange,
}: {
  label: string;
  value: string;
  placeholder: string;
  keyCount: number;
  previews: string[];
  onChange: (v: string) => void;
}) {
  return (
    <label className="block">
      <div className="mb-1 flex items-center justify-between px-1">
        <span className="text-[12px] font-semibold text-fg-2">{label}</span>
        {keyCount > 0 && (
          <span className="text-[11px] text-fg-3">
            {keyCount} key{keyCount === 1 ? "" : "s"} saved {keyCount > 1 ? "(rotation active)" : ""}
          </span>
        )}
      </div>
      <textarea
        rows={2}
        value={value}
        placeholder={placeholder}
        autoComplete="off"
        spellCheck={false}
        onChange={(e) => onChange(e.target.value)}
        className="control w-full resize-y rounded-[12px] px-3 py-2 font-mono text-[12.5px] outline-none placeholder:font-sans placeholder:text-[13px] placeholder:text-fg-3 focus-visible:outline-2"
      />
      {previews.length > 0 && (
        <div className="mt-1 flex flex-wrap gap-1 px-1">
          {previews.map((p, idx) => (
            <span key={idx} className="rounded-full bg-[var(--glass-control)] px-2 py-0.5 font-mono text-[11px] text-fg-2">
              {p}
            </span>
          ))}
        </div>
      )}
    </label>
  );
}

export interface KeysFormProps {
  onChange?: (doc: KeysDoc) => void;
  hideDefault?: boolean;
}

export default function KeysForm({ onChange, hideDefault }: KeysFormProps) {
  const { models, selection, discover } = useLLMCatalog();
  const [doc, setDoc] = useState<KeysDoc | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [provider, setProvider] = useState<KeyProvider>("groq");
  const [edits, setEdits] = useState<Record<string, string>>({});
  const [appendKeys, setAppendKeys] = useState(true);
  const [whisperModels, setWhisperModels] = useState<WhisperModelDoc[]>([]);
  const [busy, setBusy] = useState<"save" | "save_use" | "test" | "remove" | "discover" | null>(null);
  const [result, setResult] = useState<TestResult | null>(null);
  const [saved, setSaved] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const d = await api.get<KeysDoc>("/api/me/keys");
      setDoc(d);
      setProvider((p) => d.active_provider ?? p);
      setError(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not load your keys");
    }
  }, []);

  useEffect(() => {
    const t = window.setTimeout(() => void load(), 0);
    return () => window.clearTimeout(t);
  }, [load]);

  useEffect(() => {
    let live = true;
    audioApi
      .whisperModels()
      .then((res) => {
        if (live) {
          const all = res.stt_models ?? res.models ?? [];
          setWhisperModels(all.filter((m) => !m.provider || m.provider === "groq"));
        }
      })
      .catch(() => {
        /* ignore when unauthenticated or Groq not yet configured */
      });
    return () => {
      live = false;
    };
  }, [doc]);

  const providerModels = useMemo(
    () => models.filter((m) => m.provider === provider),
    [models, provider],
  );

  const pick = (p: KeyProvider) => {
    setProvider(p);
    setEdits({});
    setResult(null);
    setSaved(null);
  };

  const set = (k: string) => (v: string) => {
    setEdits((e) => ({ ...e, [k]: v }));
    setResult(null);
    setSaved(null);
  };

  const parseKeyList = (raw?: string): string[] | undefined => {
    if (!raw || !raw.trim()) return undefined;
    const list = raw
      .split(/[\n,;]+/)
      .map((s) => s.trim())
      .filter(Boolean);
    return list.length ? list : undefined;
  };

  const body = (): Record<string, unknown> => {
    const e = edits;
    const keys = parseKeyList(e.api_key);
    const keyPayload = keys ? { api_key: keys[0], api_keys: keys } : {};
    if (provider === "cloudflare") return { ...keyPayload, account_id: e.account_id, model: e.model };
    if (provider === "groq") return { ...keyPayload, chat_model: e.chat_model, whisper_model: e.whisper_model };
    return { ...keyPayload, model: e.model };
  };

  const runDiscover = async () => {
    setBusy("discover");
    setError(null);
    setResult(null);
    try {
      const keys = parseKeyList(edits.api_key);
      const count = await discover(provider, keys?.[0], edits.account_id);
      setResult({ success: true, message: `Discovered ${count} live model${count === 1 ? "" : "s"} from ${provider}.` });
    } catch (e) {
      setResult({ success: false, message: e instanceof Error ? e.message : "Discovery failed" });
    } finally {
      setBusy(null);
    }
  };

  const test = async () => {
    setBusy("test");
    setResult(null);
    try {
      const keys = parseKeyList(edits.api_key);
      const modelVal = provider === "groq" ? edits.chat_model : edits.model;
      const r = await api.post<TestResult>("/api/me/keys/test", {
        provider,
        api_key: keys?.[0],
        account_id: edits.account_id,
        model: modelVal,
      });
      setResult(r);
      if (r.success) void refreshLLMCatalog(false);
    } catch (e) {
      setResult({ success: false, message: e instanceof Error ? e.message : "Test failed" });
    } finally {
      setBusy(null);
    }
  };

  const save = async (makeActive: boolean) => {
    setBusy(makeActive ? "save_use" : "save");
    setSaved(null);
    setResult(null);
    setError(null);
    try {
      const payload = body();
      const hasIncomingKeys = Boolean(payload.api_keys || payload.api_key);
      await api.put(`/api/me/keys/${provider}`, {
        ...payload,
        make_active: makeActive,
        append: Boolean(cur.configured && hasIncomingKeys && appendKeys),
      });
      setEdits({});
      const d = await api.get<KeysDoc>("/api/me/keys");
      setDoc(d);
      await refreshLLMCatalog(false);
      setSaved(
        makeActive
          ? "Saved and activated for chat with key rotation."
          : "Saved to your key pool without changing your active chat model.",
      );
      onChange?.(d);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not save");
    } finally {
      setBusy(null);
    }
  };

  const remove = async () => {
    setBusy("remove");
    try {
      await api.del(`/api/me/keys/${provider}`);
      setEdits({});
      setSaved(null);
      const d = await api.get<KeysDoc>("/api/me/keys");
      setDoc(d);
      await refreshLLMCatalog(false);
      onChange?.(d);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not remove");
    } finally {
      setBusy(null);
    }
  };

  const switchToLumiaPool = async () => {
    setBusy("remove");
    try {
      await api.put("/api/llm/selection", { provider: "auto", model: "auto", credential_source: "lumia" });
      const d = await api.get<KeysDoc>("/api/me/keys");
      setDoc(d);
      await refreshLLMCatalog(false);
      setSaved("Switched to Lumia's model pool.");
      onChange?.(d);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not switch");
    } finally {
      setBusy(null);
    }
  };

  if (!doc) {
    return error ? (
      <p role="alert" className="rounded-[12px] bg-[var(--glass-control)] px-3 py-2 text-[13px] text-danger">
        {error}
      </p>
    ) : (
      <div className="control h-40 animate-pulse rounded-[16px]" aria-label="Loading keys" />
    );
  }

  const meta = PROVIDERS.find((p) => p.id === provider)!;
  const cur = doc.providers[provider] ?? { configured: false, preview: "", previews: [], key_count: 0 };
  const dirty = Object.values(edits).some((v) => v.trim() !== "");
  const canSaveOnly = dirty;
  const canSaveAndUse = dirty || (cur.configured && (selection.provider !== provider || selection.credential_source !== "user"));
  const modelKey = provider === "groq" ? "chat_model" : "model";
  const currentModel = edits[modelKey] ?? (provider === "groq" ? cur.chat_model : cur.model) ?? "";
  const currentWhisper = edits.whisper_model ?? cur.whisper_model ?? "";
  const usingLumiaSelection =
    selection.credential_source === "lumia" ||
    (selection.credential_source === "auto" && selection.provider === "auto");

  return (
    <div>
      <div role="radiogroup" aria-label="Provider" className="control inline-flex max-w-full flex-wrap rounded-full p-0.5">
        {PROVIDERS.map((p) => (
          <button
            key={p.id}
            role="radio"
            aria-checked={provider === p.id}
            data-selected={provider === p.id}
            onClick={() => pick(p.id)}
            className={clsx("flex items-center gap-1.5 rounded-full px-3.5 py-1.5 text-[13px] font-medium", provider === p.id && "bg-[var(--glass-selected)]")}
          >
            {p.label}
            {doc.providers[p.id]?.configured && <span aria-label="Key saved" className="size-1.5 rounded-full bg-[var(--accent)]" />}
          </button>
        ))}
      </div>
      <p className="mt-3 mb-3 text-[12.5px] leading-relaxed text-fg-2">{meta.blurb}</p>

      <div className="grid gap-3">
        {provider === "cloudflare" && (
          <Field label="Account ID" value={edits.account_id ?? cur.account_id ?? ""} placeholder="Cloudflare Account ID" onChange={set("account_id")} />
        )}
        {cur.configured && (
          <div className="flex items-center justify-between gap-2 px-1">
            <span className="text-[11.5px] text-fg-2">When pasting new keys:</span>
            <div role="radiogroup" aria-label="Key update mode" className="control inline-flex rounded-full p-0.5 text-[11px]">
              <button
                type="button"
                role="radio"
                aria-checked={appendKeys}
                onClick={() => setAppendKeys(true)}
                className={clsx("rounded-full px-2.5 py-0.5 font-medium", appendKeys && "bg-[var(--glass-selected)]")}
              >
                Add to pool
              </button>
              <button
                type="button"
                role="radio"
                aria-checked={!appendKeys}
                onClick={() => setAppendKeys(false)}
                className={clsx("rounded-full px-2.5 py-0.5 font-medium", !appendKeys && "bg-[var(--glass-selected)]")}
              >
                Replace saved
              </button>
            </div>
          </div>
        )}
        <MultiKeyField
          label={meta.keyLabel}
          value={edits.api_key ?? ""}
          keyCount={cur.key_count ?? 0}
          previews={cur.previews ?? (cur.preview ? [cur.preview] : [])}
          placeholder={
            cur.configured
              ? appendKeys
                ? "Paste additional keys to add to rotation (comma or newline separated)"
                : "Paste replacement keys (comma or newline separated)"
              : "Paste one key, or multiple keys (comma/newline separated) for rotation"
          }
          onChange={set("api_key")}
        />

        <div>
          <div className="mb-1 flex items-center justify-between px-1">
            <span className="text-[12px] font-semibold text-fg-2">
              {provider === "groq" ? "Chat model" : "Model"}
            </span>
            <button
              type="button"
              onClick={() => void runDiscover()}
              disabled={busy !== null}
              className="inline-flex items-center gap-1 text-[11.5px] font-medium text-fg-2 hover:text-fg disabled:opacity-50"
            >
              <RefreshCw size={11} className={clsx(busy === "discover" && "animate-spin")} />
              Discover models
            </button>
          </div>
          <select
            value={currentModel}
            onChange={(e) => set(modelKey)(e.target.value)}
            className="control h-10 w-full rounded-[12px] px-3 text-[13.5px] outline-none"
          >
            <option value="">Auto (select dynamically from discovered models)</option>
            {providerModels.map((m) => (
              <option key={m.endpoint_id} value={m.model_id}>
                {m.display_name.replace(/^[^—]+—\s*/, "")} ({m.model_id})
              </option>
            ))}
            {currentModel && !providerModels.some((m) => m.model_id === currentModel) && (
              <option value={currentModel}>{currentModel}</option>
            )}
          </select>
        </div>

        {provider === "groq" && (
          <label className="block">
            <span className="mb-1 block px-1 text-[12px] font-semibold text-fg-2">Whisper model (voice commands &amp; captions)</span>
            <select
              value={currentWhisper}
              onChange={(e) => set("whisper_model")(e.target.value)}
              className="control h-10 w-full rounded-[12px] px-3 text-[13.5px] outline-none"
            >
              <option value="">Server default</option>
              {whisperModels.map((wm) => (
                <option key={wm.id} value={wm.id}>
                  {wm.id}
                </option>
              ))}
              {currentWhisper && !whisperModels.some((wm) => wm.id === currentWhisper) && (
                <option value={currentWhisper}>{currentWhisper}</option>
              )}
            </select>
          </label>
        )}
      </div>

      <div className="mt-4 flex flex-wrap items-center gap-2">
        <button onClick={() => void test()} disabled={busy !== null || (!dirty && !cur.configured)} className="control flex h-9 items-center gap-1.5 rounded-full px-4 text-[13px] font-medium disabled:opacity-50">
          {busy === "test" && <LoaderCircle size={13} className="animate-spin" />} Test &amp; Discover
        </button>
        <button onClick={() => void save(false)} disabled={busy !== null || !canSaveOnly} className="control flex h-9 items-center gap-1.5 rounded-full px-4 text-[13px] font-semibold disabled:opacity-40">
          {busy === "save" && <LoaderCircle size={13} className="animate-spin" />} Save key(s)
        </button>
        <button onClick={() => void save(true)} disabled={busy !== null || !canSaveAndUse} className="btn-primary flex h-9 items-center gap-1.5 rounded-full px-5 text-[13px] font-semibold disabled:opacity-40">
          {busy === "save_use" && <LoaderCircle size={13} className="animate-spin" />} Save &amp; use for chat
        </button>
        {cur.configured && (
          <button onClick={() => void remove()} disabled={busy !== null} className="h-9 rounded-full px-3 text-[13px] font-medium text-danger hover:bg-[var(--glass-control)] disabled:opacity-50">
            Remove key
          </button>
        )}
      </div>

      <div aria-live="polite" className="mt-3 min-h-5 text-[12.5px]">
        {result && (
          <span role="status" className={result.success ? "text-ok" : "text-danger"}>
            {result.message}
            {result.latency_ms ? ` · ${result.latency_ms} ms` : ""}
            {result.discovered_models ? ` · ${result.discovered_models} models discovered` : ""}
          </span>
        )}
        {!result && saved && (
          <span role="status" className="inline-flex items-center gap-1 text-ok">
            <Check size={13} /> {saved}
          </span>
        )}
        {error && <span role="alert" className="text-danger">{error}</span>}
      </div>

      {!hideDefault && (
        <div className="mt-3 flex items-center justify-between gap-3 rounded-[14px] bg-[var(--glass-control)] px-3.5 py-2.5 text-[12.5px]">
          <span className="text-fg-2">
            {usingLumiaSelection
              ? "Active chat routing uses Lumia's model pool."
              : selection.credential_source === "user" && selection.provider !== "auto"
                ? `Active chat uses your ${PROVIDERS.find((p) => p.id === selection.provider)?.label ?? selection.provider} key(s).`
                : `Active chat routing: ${selection.provider === "auto" ? "Auto" : (PROVIDERS.find((p) => p.id === selection.provider)?.label ?? selection.provider)} · ${selection.model}.`}
          </span>
          {selection.credential_source !== "lumia" && (
            <button onClick={() => void switchToLumiaPool()} disabled={busy !== null} className="shrink-0 font-semibold underline decoration-[var(--fg-3)] underline-offset-[3px] hover:decoration-[var(--fg)]">
              Use Lumia&apos;s pool
            </button>
          )}
        </div>
      )}
      <p className="mt-3 text-[12px] text-fg-3">Keys are stored encrypted on the server and are never shown again.</p>
    </div>
  );
}
