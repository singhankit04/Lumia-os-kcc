"use client";

import clsx from "clsx";
import { Check, LoaderCircle } from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import { api } from "@/lib/api";

/* Per-user model keys (backend api/keys.py). Shared by the Setup Assistant and Settings → Models.
   Keys are write-only: the server only ever returns a masked preview. */

export type KeyProvider = "cloudflare" | "groq" | "openai";

interface ProviderDoc {
  configured: boolean;
  preview: string;
  account_id?: string;
  model?: string;
  base_url?: string;
  chat_model?: string;
  whisper_model?: string;
}
export interface KeysDoc {
  active_provider: KeyProvider | null;
  using_default: boolean;
  providers: Record<KeyProvider, ProviderDoc>;
}
interface TestResult {
  success: boolean;
  message: string;
  latency_ms?: number;
}

const PROVIDERS: { id: KeyProvider; label: string; blurb: string; keyLabel: string }[] = [
  { id: "cloudflare", label: "Cloudflare", blurb: "Workers AI. Needs an account ID and an API token with Workers AI access.", keyLabel: "API token" },
  { id: "groq", label: "Groq", blurb: "Very fast chat models, plus Whisper for voice.", keyLabel: "API key" },
  { id: "openai", label: "OpenAI-compatible", blurb: "OpenAI, OpenRouter, Together, Ollama or any compatible endpoint.", keyLabel: "API key" },
];

function Field({ label, value, placeholder, secret, onChange }: { label: string; value: string; placeholder?: string; secret?: boolean; onChange: (v: string) => void }) {
  return (
    <label className="block">
      <span className="mb-1 block px-1 text-[12px] font-semibold text-fg-2">{label}</span>
      <input
        type={secret ? "password" : "text"}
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

export interface KeysFormProps {
  /** Called after a key is saved and made active, or the default is chosen. */
  onChange?: (doc: KeysDoc) => void;
  /** Hide the "use Lumia's default" row (Settings shows it elsewhere). */
  hideDefault?: boolean;
}

export default function KeysForm({ onChange, hideDefault }: KeysFormProps) {
  const [doc, setDoc] = useState<KeysDoc | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [provider, setProvider] = useState<KeyProvider>("groq");
  const [edits, setEdits] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState<"save" | "test" | "remove" | null>(null);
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

  const body = (): Record<string, string | boolean | undefined> => {
    const e = edits;
    if (provider === "cloudflare") return { api_key: e.api_key, account_id: e.account_id, model: e.model };
    if (provider === "groq") return { api_key: e.api_key, chat_model: e.chat_model, whisper_model: e.whisper_model };
    return { api_key: e.api_key, base_url: e.base_url, model: e.model };
  };

  const test = async () => {
    setBusy("test");
    setResult(null);
    try {
      setResult(await api.post<TestResult>("/api/me/keys/test", { provider, ...body() }));
    } catch (e) {
      setResult({ success: false, message: e instanceof Error ? e.message : "Test failed" });
    } finally {
      setBusy(null);
    }
  };

  const save = async () => {
    setBusy("save");
    setSaved(null);
    setResult(null);
    setError(null);
    try {
      await api.put(`/api/me/keys/${provider}`, { ...body(), make_active: true });
      setEdits({});
      const d = await api.get<KeysDoc>("/api/me/keys");
      setDoc(d);
      setSaved("Saved. Lumia will use this key.");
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
      onChange?.(d);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not remove");
    } finally {
      setBusy(null);
    }
  };

  const switchToDefault = async () => {
    // Removing every stored key leaves the server default active.
    setBusy("remove");
    try {
      if (doc) for (const p of PROVIDERS) if (doc.providers[p.id].configured) await api.del(`/api/me/keys/${p.id}`);
      const d = await api.get<KeysDoc>("/api/me/keys");
      setDoc(d);
      setSaved("Using Lumia's default model.");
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
  const cur = doc.providers[provider];
  const dirty = Object.values(edits).some((v) => v.trim() !== "");
  const canSave = dirty || (cur.configured && doc.active_provider !== provider);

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
            {doc.providers[p.id].configured && <span aria-label="Key saved" className="size-1.5 rounded-full bg-[var(--accent)]" />}
          </button>
        ))}
      </div>
      <p className="mt-3 mb-3 text-[12.5px] leading-relaxed text-fg-2">{meta.blurb}</p>

      <div className="grid gap-3">
        {provider === "cloudflare" && <Field label="Account ID" value={edits.account_id ?? cur.account_id ?? ""} onChange={set("account_id")} />}
        <Field label={meta.keyLabel} secret value={edits.api_key ?? ""} placeholder={cur.configured ? `${cur.preview} (saved)` : "Paste your key"} onChange={set("api_key")} />
        {provider === "groq" ? (
          <div className="grid grid-cols-2 gap-3 max-[520px]:grid-cols-1">
            <Field label="Chat model" value={edits.chat_model ?? cur.chat_model ?? ""} onChange={set("chat_model")} />
            <Field label="Whisper model" value={edits.whisper_model ?? cur.whisper_model ?? ""} onChange={set("whisper_model")} />
          </div>
        ) : (
          <>
            {provider === "openai" && <Field label="Base URL" value={edits.base_url ?? cur.base_url ?? ""} onChange={set("base_url")} />}
            <Field label="Model" value={edits.model ?? cur.model ?? ""} onChange={set("model")} />
          </>
        )}
      </div>

      <div className="mt-4 flex flex-wrap items-center gap-2">
        <button onClick={() => void test()} disabled={busy !== null || (!dirty && !cur.configured)} className="control flex h-9 items-center gap-1.5 rounded-full px-4 text-[13px] font-medium disabled:opacity-50">
          {busy === "test" && <LoaderCircle size={13} className="animate-spin" />} Test
        </button>
        <button onClick={() => void save()} disabled={busy !== null || !canSave} className="btn-primary flex h-9 items-center gap-1.5 rounded-full px-5 text-[13px] font-semibold disabled:opacity-40">
          {busy === "save" && <LoaderCircle size={13} className="animate-spin" />} Save and use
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
            {doc.using_default ? "Using Lumia's default model." : `Using your ${PROVIDERS.find((p) => p.id === doc.active_provider)?.label ?? "own"} key.`}
          </span>
          {!doc.using_default && (
            <button onClick={() => void switchToDefault()} disabled={busy !== null} className="shrink-0 font-semibold underline decoration-[var(--fg-3)] underline-offset-[3px] hover:decoration-[var(--fg)]">
              Use the default
            </button>
          )}
        </div>
      )}
      <p className="mt-3 text-[12px] text-fg-3">Keys are stored encrypted on the server and are never shown again.</p>
    </div>
  );
}
