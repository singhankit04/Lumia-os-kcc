"use client";

import clsx from "clsx";
import { Cable, Cpu, Droplets, Info, LoaderCircle, LogOut, Palette, Plug, RefreshCw, User as UserIcon, type LucideIcon } from "lucide-react";
import { useCallback, useEffect, useMemo, useState, type ReactNode } from "react";
import { useAuth } from "@/hooks/useAuth";
import { useLLMCatalog } from "@/hooks/useLLMCatalog";
import { useOS } from "@/hooks/useOS";
import { api, audioApi, usageApi } from "@/lib/api";
import { onSettingsRequest, takePendingSettings } from "@/lib/handoff";
import type { AudioSelectionDoc, CredentialSource, KeyProvider, LLMProviderId, ThemePref, UsageSummary, WallpaperPref, WhisperModelDoc } from "@/lib/types";
import Directory, { type DirectoryRequest } from "../../connectors/Directory";
import KeysForm from "../../keys/KeysForm";
import { PillSlider } from "../../ui";
import EverywhereTab from "./EverywhereTab";
import { ErrorRow, Skeleton } from "./shared";

type Tab = "account" | "appearance" | "models" | "connectors" | "everywhere" | "about";
const TABS: { id: Tab; label: string; icon: LucideIcon }[] = [
  { id: "account", label: "Account", icon: UserIcon },
  { id: "appearance", label: "Appearance", icon: Palette },
  { id: "models", label: "Models", icon: Cpu },
  { id: "connectors", label: "Connectors", icon: Plug },
  { id: "everywhere", label: "Lumia everywhere", icon: Cable },
  { id: "about", label: "About", icon: Info },
];

function Section({ title, hint, children }: { title: string; hint?: string; children: ReactNode }) {
  return (
    <section className="mb-6">
      <h3 className="text-[15px] font-semibold">{title}</h3>
      {hint && <p className="mt-0.5 mb-3 text-[12.5px] text-fg-2">{hint}</p>}
      {!hint && <div className="mb-3" />}
      {children}
    </section>
  );
}

function Row({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex min-h-11 items-center justify-between gap-4 border-b border-[var(--edge)] py-2 text-[13.5px] last:border-0">
      <span className="text-fg-2">{label}</span>
      <span className="min-w-0 truncate text-right font-medium">{children}</span>
    </div>
  );
}

/* ── Account ──────────────────────────────────────────────────────────────── */

function AccountTab() {
  const { user, logout, setOnboarded } = useAuth();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const logoutAll = async () => {
    setBusy(true);
    try {
      await api.post("/api/auth/logout-all");
      await logout();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not log out everywhere");
      setBusy(false);
    }
  };
  return (
    <>
      <Section title="Account">
        <div className="flex items-center gap-3 pb-3">
          <div className="grid size-12 place-items-center rounded-full bg-[var(--accent)] text-[18px] font-semibold text-[var(--on-accent)]" aria-hidden>
            {user?.name.charAt(0).toUpperCase()}
          </div>
          <div className="min-w-0">
            <div className="truncate text-[15px] font-semibold">{user?.name}</div>
            <div className="truncate text-[12.5px] text-fg-2">{user?.email}</div>
          </div>
        </div>
        <Row label="Name">{user?.name}</Row>
        <Row label="Email">{user?.email}</Row>
        <Row label="Role">{user?.role === "admin" ? "Administrator" : "Member"}</Row>
      </Section>
      <Section title="Setup" hint="Walk through appearance, model and voice setup again.">
        <button onClick={() => void setOnboarded(false)} className="control flex h-9 items-center rounded-full px-4 text-[13px] font-semibold">
          Run setup again
        </button>
      </Section>
      <Section title="Sign out" hint="Signing out everywhere ends every session on every device.">
        {error && <ErrorRow message={error} />}
        <div className="flex flex-wrap gap-2">
          <button onClick={() => void logout()} className="control flex h-9 items-center gap-2 rounded-full px-4 text-[13px] font-semibold">
            <LogOut size={14} /> Log out
          </button>
          <button onClick={logoutAll} disabled={busy} className="control flex h-9 items-center gap-2 rounded-full px-4 text-[13px] font-semibold text-danger">
            {busy && <LoaderCircle size={14} className="animate-spin" />} Log out of all devices
          </button>
        </div>
      </Section>
    </>
  );
}

/* ── Appearance ───────────────────────────────────────────────────────────── */

const THEMES: { id: ThemePref; label: string }[] = [
  { id: "auto", label: "Auto" },
  { id: "light", label: "Light" },
  { id: "dark", label: "Dark" },
];
const WALLPAPERS: { id: WallpaperPref; label: string }[] = [
  { id: "auto", label: "Auto" },
  { id: "obsidian", label: "Obsidian" },
  { id: "dune", label: "Dune" },
  { id: "ember", label: "Ember" },
];

function Toggle({ label, hint, on, onChange }: { label: string; hint: string; on: boolean; onChange: (v: boolean) => void }) {
  return (
    <div className="flex min-h-12 items-center justify-between gap-4 border-b border-[var(--edge)] py-2 last:border-0">
      <div>
        <div className="text-[13.5px] font-medium">{label}</div>
        <div className="text-[12px] text-fg-2">{hint}</div>
      </div>
      <button
        role="switch"
        aria-checked={on}
        aria-label={label}
        onClick={() => onChange(!on)}
        className={clsx("relative h-[22px] w-[38px] shrink-0 rounded-full transition-colors", on ? "bg-[var(--accent)]" : "bg-[var(--glass-control-hover)]")}
      >
        <span className={clsx("absolute top-[2px] size-[18px] rounded-full bg-[var(--pearl-0)] shadow transition-[left]", on ? "left-[18px]" : "left-[2px]")} />
      </button>
    </div>
  );
}

function AppearanceTab() {
  const { state, setPref } = useOS();
  const { prefs } = state;
  return (
    <>
      <Section title="Theme">
        <div role="radiogroup" aria-label="Theme" className="control inline-flex rounded-full p-0.5">
          {THEMES.map((t) => (
            <button
              key={t.id}
              role="radio"
              aria-checked={prefs.theme === t.id}
              data-selected={prefs.theme === t.id}
              onClick={() => setPref({ theme: t.id })}
              className={clsx("rounded-full px-4 py-1.5 text-[13px] font-medium", prefs.theme === t.id && "bg-[var(--glass-selected)]")}
            >
              {t.label}
            </button>
          ))}
        </div>
      </Section>
      <Section title="Wallpaper">
        <div className="grid grid-cols-4 gap-3 max-[700px]:grid-cols-2">
          {WALLPAPERS.map((w) => (
            <button key={w.id} aria-pressed={prefs.wallpaper === w.id} onClick={() => setPref({ wallpaper: w.id })} className="text-left">
              <span
                className={clsx(
                  "relative block h-[70px] overflow-hidden rounded-[14px] transition-shadow",
                  prefs.wallpaper === w.id ? "shadow-[0_0_0_2px_var(--ring)]" : "shadow-[inset_0_0_0_.5px_var(--edge)]",
                )}
              >
                <span className="wp" data-wp={w.id} />
              </span>
              <span className="mt-1 block px-0.5 text-[12.5px] font-medium">{w.label}</span>
            </button>
          ))}
        </div>
      </Section>
      <Section title="Glass" hint="Clearer glass shows more of the wallpaper; frostier glass reads easier.">
        <div className="max-w-[360px]">
          <PillSlider icon={Droplets} label="Glass clarity" value={prefs.clarity} min={0.6} max={1.4} step={0.05} onChange={(clarity) => setPref({ clarity })} />
        </div>
      </Section>
      <Section title="Accessibility">
        <Toggle label="Reduce transparency" hint="Solid surfaces instead of glass." on={prefs.reduceTransparency} onChange={(v) => setPref({ reduceTransparency: v })} />
        <Toggle label="Reduce motion" hint="Fades instead of movement." on={prefs.reduceMotion} onChange={(v) => setPref({ reduceMotion: v })} />
      </Section>
    </>
  );
}

/* ── Models ───────────────────────────────────────────────────────────────── */

interface ProviderSettingsBlock {
  api_key_preview?: string;
  api_token_preview?: string;
  pool_previews?: string[];
  key_count?: number;
  is_key_set?: boolean;
  is_token_set?: boolean;
  account_id?: string;
  model?: string;
  chat_model?: string;
  whisper_model?: string;
}

interface SettingsDoc {
  llm_provider: string;
  cloudflare: ProviderSettingsBlock;
  groq: ProviderSettingsBlock;
  google: ProviderSettingsBlock;
  nvidia: ProviderSettingsBlock;
}

type Edits = Partial<
  Record<
    | "llm_provider"
    | "cf_account_id"
    | "cf_api_token"
    | "cf_model"
    | "groq_api_key"
    | "groq_chat_model"
    | "groq_whisper_model"
    | "google_api_key"
    | "google_model"
    | "nvidia_api_key"
    | "nvidia_model",
    string
  >
>;
interface TestResult {
  success: boolean;
  message: string;
  latency_ms?: number;
  discovered_models?: number;
}

const PROVIDER_NAMES: Record<KeyProvider, string> = {
  groq: "Groq",
  google: "Google Gemini",
  cloudflare: "Cloudflare",
  nvidia: "NVIDIA NIM",
};

function Field({ label, value, placeholder, secret, disabled, onChange }: { label: string; value: string; placeholder?: string; secret?: boolean; disabled: boolean; onChange: (v: string) => void }) {
  return (
    <label className="block">
      <span className="mb-1 block px-1 text-[12px] font-semibold text-fg-2">{label}</span>
      <input
        type={secret ? "password" : "text"}
        value={value}
        placeholder={placeholder}
        disabled={disabled}
        autoComplete="off"
        onChange={(e) => onChange(e.target.value)}
        className="control h-10 w-full rounded-[12px] px-3 text-[13.5px] outline-none placeholder:text-fg-3 focus-visible:outline-2 disabled:opacity-70"
      />
    </label>
  );
}

function ModelSelect({
  label,
  provider,
  value,
  disabled,
  onChange,
}: {
  label: string;
  provider: KeyProvider;
  value: string;
  disabled: boolean;
  onChange: (v: string) => void;
}) {
  const { models } = useLLMCatalog();
  const options = useMemo(() => models.filter((m) => m.provider === provider), [models, provider]);
  return (
    <label className="block">
      <span className="mb-1 block px-1 text-[12px] font-semibold text-fg-2">{label}</span>
      <select
        value={value}
        disabled={disabled}
        onChange={(e) => onChange(e.target.value)}
        className="control h-10 w-full rounded-[12px] px-3 text-[13.5px] outline-none disabled:opacity-70"
      >
        <option value="">Auto (dynamic catalog best match)</option>
        {options.map((m) => (
          <option key={m.endpoint_id} value={m.model_id}>
            {m.display_name.replace(/^[^—]+—\s*/, "")} ({m.model_id})
          </option>
        ))}
        {value && !options.some((m) => m.model_id === value) && <option value={value}>{value}</option>}
      </select>
    </label>
  );
}

function UserModelSelectionSection() {
  const { models, providers, selection, refreshing, refresh, select } = useLLMCatalog();
  const [saving, setSaving] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);

  const selectedProvider = selection.provider;
  const cred = selection.credential_source;

  const isModelAllowedByCred = useCallback(
    (m: (typeof models)[number], src: CredentialSource) =>
      src === "lumia" ? m.lumia_has_key : src === "user" ? m.user_has_key : m.available,
    [],
  );

  const isProviderAllowedByCred = useCallback(
    (p: (typeof providers)[number], src: CredentialSource) =>
      src === "lumia" ? p.lumia_available : src === "user" ? p.user_configured : p.available,
    [],
  );

  const filteredModels = useMemo(
    () =>
      models.filter(
        (m) => isModelAllowedByCred(m, cred) && (selectedProvider === "auto" || m.provider === selectedProvider),
      ),
    [models, cred, selectedProvider, isModelAllowedByCred],
  );

  const activeModelDoc = useMemo(
    () =>
      selection.model !== "auto"
        ? models.find(
            (m) => m.model_id === selection.model && (selection.provider === "auto" || m.provider === selection.provider),
          )
        : null,
    [models, selection],
  );

  const applySelection = async (provider: LLMProviderId, model: string, credentialSource: CredentialSource) => {
    setSaving(true);
    setNotice(null);
    try {
      await select(provider, model, credentialSource);
      setNotice("Active model updated.");
    } catch (e) {
      setNotice(e instanceof Error ? e.message : "Could not update selection");
    } finally {
      setSaving(false);
    }
  };

  const switchCredentialSource = (src: CredentialSource) => {
    let nextProv = selection.provider;
    let nextModel = selection.model;
    if (nextProv !== "auto") {
      const pDoc = providers.find((p) => p.provider === nextProv);
      if (pDoc && !isProviderAllowedByCred(pDoc, src)) {
        nextProv = "auto";
        nextModel = "auto";
      }
    }
    if (nextModel !== "auto") {
      const stillValid = models.some(
        (m) =>
          m.model_id === nextModel &&
          (nextProv === "auto" || m.provider === nextProv) &&
          isModelAllowedByCred(m, src),
      );
      if (!stillValid) nextModel = "auto";
    }
    void applySelection(nextProv, nextModel, src);
  };

  return (
    <Section
      title="Select Lumia model"
      hint="Choose any dynamically discovered model from Lumia's rotated pools or your own API key(s)."
    >
      <div className="grid max-w-[580px] gap-3">
        <div className="flex flex-wrap gap-1.5">
          {providers.map((p) => {
            const count = models.filter((m) => m.provider === p.provider && m.available).length;
            const statusText = p.user_configured && p.lumia_available
              ? `Your key (${p.user_key_count}) + Lumia (${p.server_pool.hot_keys}/${p.server_pool.total_keys})`
              : p.user_configured
                ? `Your key (${p.user_key_count})`
                : p.lumia_available
                  ? `Lumia (${p.server_pool.hot_keys}/${p.server_pool.total_keys} hot)`
                  : "Add key below";
            return (
              <div
                key={p.provider}
                className={clsx(
                  "rounded-[12px] bg-[var(--glass-control)] px-2.5 py-1.5 text-[11.5px]",
                  !p.available && "opacity-65",
                )}
              >
                <div className="font-semibold">
                  {PROVIDER_NAMES[p.provider]} {count > 0 ? `· ${count}` : ""}
                </div>
                <div className="text-[11px] text-fg-2">{statusText}</div>
              </div>
            );
          })}
        </div>

        <div className="flex flex-wrap items-center justify-between gap-2">
          <div role="radiogroup" aria-label="Credential source" className="control inline-flex rounded-full p-0.5">
            {(
              [
                ["auto", "Auto"],
                ["lumia", "Lumia pool"],
                ["user", "My key(s)"],
              ] as [CredentialSource, string][]
            ).map(([src, lbl]) => (
              <button
                key={src}
                role="radio"
                aria-checked={cred === src}
                onClick={() => switchCredentialSource(src)}
                disabled={saving}
                className={clsx(
                  "rounded-full px-3 py-1 text-[12px] font-medium",
                  cred === src && "bg-[var(--glass-selected)]",
                )}
              >
                {lbl}
              </button>
            ))}
          </div>
          <button
            type="button"
            onClick={() => void refresh(true)}
            disabled={refreshing}
            className="control flex h-8 items-center gap-1.5 rounded-full px-3 text-[12px] font-medium"
          >
            <RefreshCw size={12} className={clsx(refreshing && "animate-spin")} /> Refresh catalog
          </button>
        </div>

        <div className="grid grid-cols-2 gap-3 max-[520px]:grid-cols-1">
          <label className="block">
            <span className="mb-1 block px-1 text-[12px] font-semibold text-fg-2">Provider</span>
            <select
              value={selection.provider}
              disabled={saving}
              onChange={(e) => {
                const nextProv = e.target.value as LLMProviderId;
                void applySelection(nextProv, "auto", cred);
              }}
              className="control h-10 w-full rounded-[12px] px-3 text-[13.5px] outline-none"
            >
              <option value="auto">Auto (Smart Routing)</option>
              {providers.map((p) => {
                const allowed = isProviderAllowedByCred(p, cred);
                const tag = p.user_configured && p.lumia_available
                  ? " (Your key + Lumia)"
                  : p.user_configured
                    ? " (Your key)"
                    : p.lumia_available
                      ? " (Lumia pool)"
                      : " (No key)";
                return (
                  <option key={p.provider} value={p.provider} disabled={!allowed}>
                    {PROVIDER_NAMES[p.provider]}
                    {tag}
                  </option>
                );
              })}
            </select>
          </label>

          <label className="block">
            <span className="mb-1 block px-1 text-[12px] font-semibold text-fg-2">Model</span>
            <select
              value={selection.model}
              disabled={saving}
              onChange={(e) => {
                const val = e.target.value;
                const matched = filteredModels.find((m) => m.model_id === val) ?? models.find((m) => m.model_id === val);
                const nextProv = matched ? matched.provider : selection.provider;
                void applySelection(nextProv, val, cred);
              }}
              className="control h-10 w-full rounded-[12px] px-3 text-[13.5px] outline-none"
            >
              <option value="auto">
                Auto ({filteredModels.length > 0 ? `${filteredModels.length} ready` : "Best discovered match"})
              </option>
              {filteredModels.map((m) => (
                <option key={m.endpoint_id} value={m.model_id}>
                  {PROVIDER_NAMES[m.provider]} · {m.display_name.replace(/^[^—]+—\s*/, "")}
                </option>
              ))}
              {selection.model !== "auto" && !filteredModels.some((m) => m.model_id === selection.model) && (
                <option value={selection.model}>{selection.model}</option>
              )}
            </select>
          </label>
        </div>

        {activeModelDoc && (
          <div className="flex flex-wrap items-center gap-1.5 text-[11.5px] text-fg-2">
            <span className="rounded-full bg-[var(--glass-control)] px-2.5 py-0.5 font-medium text-fg">
              {activeModelDoc.user_has_key && cred !== "lumia" ? "Using your key" : "Using Lumia pool"}
            </span>
            {activeModelDoc.capabilities?.supports_tools && (
              <span className="rounded-full bg-[var(--glass-control)] px-2 py-0.5">Tool calling</span>
            )}
            {activeModelDoc.capabilities?.supports_vision && (
              <span className="rounded-full bg-[var(--glass-control)] px-2 py-0.5">Vision</span>
            )}
            {activeModelDoc.capabilities?.supports_reasoning && (
              <span className="rounded-full bg-[var(--glass-control)] px-2 py-0.5">Reasoning</span>
            )}
            {activeModelDoc.capabilities?.context_window && (
              <span className="rounded-full bg-[var(--glass-control)] px-2 py-0.5">
                {Math.round(activeModelDoc.capabilities.context_window / 1000)}k ctx
              </span>
            )}
          </div>
        )}

        {notice && <p className="text-[12px] text-ok">{notice}</p>}
      </div>
    </Section>
  );
}

function WhisperVoiceSection() {
  const { state, setPref } = useOS();
  const { providers } = useLLMCatalog();
  const [sttModels, setSttModels] = useState<WhisperModelDoc[]>([]);
  const [ttsModels, setTtsModels] = useState<WhisperModelDoc[]>([]);
  const [audioSel, setAudioSel] = useState<AudioSelectionDoc>({
    stt_provider: "auto",
    stt_model: "auto",
    tts_provider: "auto",
    tts_model: "auto",
  });
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);

  const loadAudio = useCallback(async () => {
    setLoading(true);
    try {
      const res = await audioApi.whisperModels();
      setSttModels(res.stt_models ?? res.models ?? []);
      setTtsModels(res.tts_models ?? []);
      if (res.selection) setAudioSel(res.selection);
    } catch {
      /* ignore if unauthenticated */
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    let live = true;
    audioApi
      .whisperModels()
      .then((res) => {
        if (!live) return;
        setSttModels(res.stt_models ?? res.models ?? []);
        setTtsModels(res.tts_models ?? []);
        if (res.selection) setAudioSel(res.selection);
      })
      .catch(() => {
        /* ignore if unauthenticated */
      })
      .finally(() => {
        if (live) setLoading(false);
      });
    return () => {
      live = false;
    };
  }, [providers]);

  const filteredStt = useMemo(
    () =>
      sttModels.filter(
        (m) => audioSel.stt_provider === "auto" || m.provider === audioSel.stt_provider,
      ),
    [sttModels, audioSel.stt_provider],
  );

  const filteredTts = useMemo(
    () =>
      ttsModels.filter(
        (m) => audioSel.tts_provider === "auto" || m.provider === audioSel.tts_provider,
      ),
    [ttsModels, audioSel.tts_provider],
  );

  const updateAudioSel = async (patch: Partial<AudioSelectionDoc>) => {
    const next = { ...audioSel, ...patch };
    setAudioSel(next);
    setSaving(true);
    setNotice(null);
    try {
      const saved = await audioApi.setSelection(patch);
      setAudioSel(saved);
      setNotice("Audio & voice model settings updated.");
    } catch (e) {
      setNotice(e instanceof Error ? e.message : "Could not update audio selection");
    } finally {
      setSaving(false);
    }
  };

  const formatAudioLabel = (m: WhisperModelDoc) => {
    const pName = m.provider ? PROVIDER_NAMES[m.provider] : "Groq";
    const clean = (m.display_name ?? m.id).replace(/^[^—]+—\s*/, "");
    const tag = m.user_has_key ? " · Your key" : m.lumia_has_key ? " · Lumia" : " · Key needed";
    return `${pName} · ${clean}${tag}`;
  };

  return (
    <Section
      title="Voice commands, Whisper & TTS"
      hint="Choose any dynamically discovered Speech-to-Text (Whisper/ASR/Gemini/NIM) or Text-to-Speech model across Groq, Google Gemini, Cloudflare, and NVIDIA NIM."
    >
      <div className="grid max-w-[580px] gap-3">
        <div className="flex items-center justify-between gap-2">
          <span className="text-[12px] text-fg-2">
            {sttModels.filter((m) => m.available).length} STT · {ttsModels.filter((m) => m.available).length} TTS models ready
          </span>
          <button
            type="button"
            onClick={() => void loadAudio()}
            disabled={loading}
            className="control flex h-8 items-center gap-1.5 rounded-full px-3 text-[12px] font-medium"
          >
            <RefreshCw size={12} className={clsx(loading && "animate-spin")} /> Refresh audio models
          </button>
        </div>

        <div className="grid grid-cols-2 gap-3 max-[520px]:grid-cols-1">
          <label className="block">
            <span className="mb-1 block px-1 text-[12px] font-semibold text-fg-2">Speech-to-Text provider</span>
            <select
              value={audioSel.stt_provider}
              disabled={saving}
              onChange={(e) =>
                void updateAudioSel({ stt_provider: e.target.value as LLMProviderId, stt_model: "auto" })
              }
              className="control h-10 w-full rounded-[12px] px-3 text-[13.5px] outline-none"
            >
              <option value="auto">Auto (Groq / Cloudflare / Google / NVIDIA)</option>
              {(["groq", "google", "cloudflare", "nvidia"] as KeyProvider[]).map((pid) => {
                const count = sttModels.filter((m) => m.provider === pid).length;
                const pDoc = providers.find((p) => p.provider === pid);
                const tag = pDoc?.user_configured ? " (Your key)" : pDoc?.lumia_available ? " (Lumia)" : " (No key)";
                return (
                  <option key={pid} value={pid}>
                    {PROVIDER_NAMES[pid]} {count > 0 ? `· ${count}` : ""}
                    {tag}
                  </option>
                );
              })}
            </select>
          </label>

          <label className="block">
            <span className="mb-1 block px-1 text-[12px] font-semibold text-fg-2">STT / Whisper model</span>
            <select
              value={audioSel.stt_model}
              disabled={saving}
              onChange={(e) => {
                const val = e.target.value;
                const match = filteredStt.find((m) => m.id === val) ?? sttModels.find((m) => m.id === val);
                void updateAudioSel({
                  stt_provider: match?.provider ?? audioSel.stt_provider,
                  stt_model: val,
                });
              }}
              className="control h-10 w-full rounded-[12px] px-3 text-[13.5px] outline-none"
            >
              <option value="auto">
                Auto ({filteredStt.filter((m) => m.available).length} ready)
              </option>
              {filteredStt.map((m) => (
                <option key={`${m.provider ?? "groq"}::${m.id}`} value={m.id} disabled={m.available === false}>
                  {formatAudioLabel(m)}
                </option>
              ))}
              {audioSel.stt_model !== "auto" && !filteredStt.some((m) => m.id === audioSel.stt_model) && (
                <option value={audioSel.stt_model}>{audioSel.stt_model}</option>
              )}
            </select>
          </label>
        </div>

        <div className="grid grid-cols-2 gap-3 max-[520px]:grid-cols-1">
          <label className="block">
            <span className="mb-1 block px-1 text-[12px] font-semibold text-fg-2">Text-to-Speech provider</span>
            <select
              value={audioSel.tts_provider}
              disabled={saving}
              onChange={(e) =>
                void updateAudioSel({
                  tts_provider: e.target.value as AudioSelectionDoc["tts_provider"],
                  tts_model: "auto",
                })
              }
              className="control h-10 w-full rounded-[12px] px-3 text-[13.5px] outline-none"
            >
              <option value="auto">Auto (Server TTS chain)</option>
              {(["groq", "google", "cloudflare", "nvidia"] as KeyProvider[]).map((pid) => {
                const count = ttsModels.filter((m) => m.provider === pid).length;
                const pDoc = providers.find((p) => p.provider === pid);
                const tag = pDoc?.user_configured ? " (Your key)" : pDoc?.lumia_available ? " (Lumia)" : " (No key)";
                return (
                  <option key={pid} value={pid}>
                    {PROVIDER_NAMES[pid]} {count > 0 ? `· ${count}` : ""}
                    {tag}
                  </option>
                );
              })}
            </select>
          </label>

          <label className="block">
            <span className="mb-1 block px-1 text-[12px] font-semibold text-fg-2">TTS voice model</span>
            <select
              value={audioSel.tts_model}
              disabled={saving}
              onChange={(e) => {
                const val = e.target.value;
                const match = filteredTts.find((m) => m.id === val) ?? ttsModels.find((m) => m.id === val);
                void updateAudioSel({
                  tts_provider: match?.provider ?? audioSel.tts_provider,
                  tts_model: val,
                });
              }}
              className="control h-10 w-full rounded-[12px] px-3 text-[13.5px] outline-none"
            >
              <option value="auto">
                Auto ({filteredTts.filter((m) => m.available).length} ready)
              </option>
              {filteredTts.map((m) => (
                <option key={`${m.provider ?? "groq"}::tts::${m.id}`} value={m.id} disabled={m.available === false}>
                  {formatAudioLabel(m)}
                </option>
              ))}
              {audioSel.tts_model !== "auto" && !filteredTts.some((m) => m.id === audioSel.tts_model) && (
                <option value={audioSel.tts_model}>{audioSel.tts_model}</option>
              )}
            </select>
          </label>
        </div>

        <Toggle
          label="Use Lumia STT (Whisper / Gemini / Cloudflare / NIM) for push-to-talk"
          hint={`Press ${state.prefs.voiceShortcut || "Alt+Space"} or the Island mic to transcribe via your selected STT provider instead of browser speech.`}
          on={!!state.prefs.voiceUseWhisper}
          onChange={(v) => setPref({ voiceUseWhisper: v })}
        />
        <Toggle
          label="Always-listening wake word"
          hint="Listen for “OK Lumia” in supported browsers (Chrome / Edge)."
          on={state.prefs.voiceEnabled && state.prefs.voiceWake}
          onChange={(v) => setPref({ voiceEnabled: v, voiceWake: v })}
        />
        {notice && <p className="text-[12px] text-ok">{notice}</p>}
      </div>
    </Section>
  );
}

function ServerDefaultSection() {
  const admin = true;
  const { providers, refresh } = useLLMCatalog();
  const [doc, setDoc] = useState<SettingsDoc | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [edits, setEdits] = useState<Edits>({});
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState<string | null>(null);
  const [tests, setTests] = useState<Record<string, TestResult | "running">>({});
  const [whisperModels, setWhisperModels] = useState<WhisperModelDoc[]>([]);

  const load = useCallback(async () => {
    try {
      setDoc(await api.get<SettingsDoc>("/api/settings"));
      setError(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not load settings");
    }
  }, []);
  useEffect(() => {
    void load();
    audioApi.whisperModels().then((r) => setWhisperModels(r.models)).catch(() => {});
  }, [load]);

  const set = (k: keyof Edits) => (v: string) => setEdits((e) => ({ ...e, [k]: v }));
  const dirty = Object.keys(edits).length > 0;

  const save = async () => {
    setSaving(true);
    setSaved(null);
    try {
      await api.post("/api/settings", edits);
      setEdits({});
      setSaved("Saved. Server pools & model catalog reloaded.");
      await load();
      await refresh(true);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not save");
    } finally {
      setSaving(false);
    }
  };

  const test = async (id: string, body: Record<string, string | undefined>) => {
    setTests((t) => ({ ...t, [id]: "running" }));
    try {
      const r = await api.post<TestResult>("/api/settings/test", body);
      setTests((t) => ({ ...t, [id]: r }));
      if (r.success) void refresh(false);
    } catch (e) {
      setTests((t) => ({ ...t, [id]: { success: false, message: e instanceof Error ? e.message : "Test failed" } }));
    }
  };

  const testButton = (id: string, body: Record<string, string | undefined>) => {
    const r = tests[id];
    return (
      <div className="flex flex-wrap items-center gap-2">
        <button onClick={() => void test(id, body)} disabled={!admin || r === "running"} className="control flex h-8 items-center gap-1.5 rounded-full px-3 text-[12.5px] font-medium">
          {r === "running" && <LoaderCircle size={13} className="animate-spin" />} Test connection
        </button>
        {r && r !== "running" && (
          <span role="status" className={clsx("text-[12.5px]", r.success ? "text-ok" : "text-danger")}>
            {r.message}
            {r.latency_ms ? ` · ${r.latency_ms} ms` : ""}
            {r.discovered_models ? ` · ${r.discovered_models} models` : ""}
          </span>
        )}
      </div>
    );
  };

  const poolBadge = (pid: KeyProvider) => {
    const info = providers.find((p) => p.provider === pid)?.server_pool;
    if (!info) return undefined;
    return `Pool: ${info.hot_keys} hot / ${info.cooling_keys} cooling / ${info.dead_keys} dead (${info.total_keys} total)`;
  };

  if (error && !doc) return <ErrorRow message={error} onRetry={() => void load()} />;
  if (!doc) return <Skeleton className="h-64" />;
  const provider = edits.llm_provider ?? doc.llm_provider;

  return (
    <>
      {error && <ErrorRow message={error} />}
      <Section title="Active server routing" hint="Default routing mode when users select Lumia's server pool.">
        <div role="radiogroup" aria-label="Provider" className="control inline-flex flex-wrap rounded-full p-0.5">
          {(["auto", "groq", "google", "cloudflare", "nvidia"] as const).map((p) => (
            <button
              key={p}
              role="radio"
              aria-checked={provider === p}
              data-selected={provider === p}
              disabled={!admin}
              onClick={() => set("llm_provider")(p)}
              className={clsx("rounded-full px-3.5 py-1.5 text-[13px] font-medium", provider === p && "bg-[var(--glass-selected)]")}
            >
              {p === "auto" ? "Auto" : PROVIDER_NAMES[p]}
            </button>
          ))}
        </div>
      </Section>

      <Section title="Groq" hint={poolBadge("groq") ?? "Fast LPU chat models and Whisper transcription. Comma-separate multiple keys for rotation."}>
        <div className="grid max-w-[480px] gap-3">
          <Field label="API key(s)" secret disabled={!admin} value={edits.groq_api_key ?? ""} placeholder={doc.groq?.is_key_set ? `${doc.groq.api_key_preview} (${doc.groq.key_count ?? 1} keys)` : "Not set"} onChange={set("groq_api_key")} />
          <ModelSelect label="Default chat model" provider="groq" disabled={!admin} value={edits.groq_chat_model ?? doc.groq?.chat_model ?? ""} onChange={set("groq_chat_model")} />
          <label className="block">
            <span className="mb-1 block px-1 text-[12px] font-semibold text-fg-2">Whisper model</span>
            <select
              value={edits.groq_whisper_model ?? doc.groq?.whisper_model ?? ""}
              disabled={!admin}
              onChange={(e) => set("groq_whisper_model")(e.target.value)}
              className="control h-10 w-full rounded-[12px] px-3 text-[13.5px] outline-none disabled:opacity-70"
            >
              {whisperModels.map((wm) => (
                <option key={wm.id} value={wm.id}>{wm.id}</option>
              ))}
              {(edits.groq_whisper_model ?? doc.groq?.whisper_model) &&
                !whisperModels.some((wm) => wm.id === (edits.groq_whisper_model ?? doc.groq?.whisper_model)) && (
                  <option value={edits.groq_whisper_model ?? doc.groq?.whisper_model ?? ""}>
                    {edits.groq_whisper_model ?? doc.groq?.whisper_model}
                  </option>
                )}
            </select>
          </label>
          <div className="flex flex-wrap gap-2">
            {testButton("groq_chat", { provider: "groq_chat", api_key: edits.groq_api_key, model: edits.groq_chat_model })}
            {testButton("groq_whisper", { provider: "groq_whisper", api_key: edits.groq_api_key, model: edits.groq_whisper_model })}
          </div>
        </div>
      </Section>

      <Section title="Google Gemini" hint={poolBadge("google") ?? "Comma-separate multiple Gemini keys for automatic rotation."}>
        <div className="grid max-w-[480px] gap-3">
          <Field label="API key(s)" secret disabled={!admin} value={edits.google_api_key ?? ""} placeholder={doc.google?.is_key_set ? `${doc.google.api_key_preview} (${doc.google.key_count ?? 1} keys)` : "Not set"} onChange={set("google_api_key")} />
          <ModelSelect label="Default model" provider="google" disabled={!admin} value={edits.google_model ?? doc.google?.model ?? ""} onChange={set("google_model")} />
          {testButton("google", { provider: "google", api_key: edits.google_api_key, model: edits.google_model })}
        </div>
      </Section>

      <Section title="Cloudflare Workers AI" hint={poolBadge("cloudflare") ?? "Comma-separate multiple tokens for automatic rotation."}>
        <div className="grid max-w-[480px] gap-3">
          <Field label="Account ID" disabled={!admin} value={edits.cf_account_id ?? doc.cloudflare?.account_id ?? ""} onChange={set("cf_account_id")} />
          <Field label="API token(s)" secret disabled={!admin} value={edits.cf_api_token ?? ""} placeholder={doc.cloudflare?.is_token_set ? `${doc.cloudflare.api_token_preview} (${doc.cloudflare.key_count ?? 1} keys)` : "Not set"} onChange={set("cf_api_token")} />
          <ModelSelect label="Default model" provider="cloudflare" disabled={!admin} value={edits.cf_model ?? doc.cloudflare?.model ?? ""} onChange={set("cf_model")} />
          {testButton("cloudflare", { provider: "cloudflare", account_id: edits.cf_account_id, api_key: edits.cf_api_token, model: edits.cf_model })}
        </div>
      </Section>

      <Section title="NVIDIA NIM" hint={poolBadge("nvidia") ?? "Comma-separate multiple NVIDIA NIM keys for automatic rotation."}>
        <div className="grid max-w-[480px] gap-3">
          <Field label="API key(s)" secret disabled={!admin} value={edits.nvidia_api_key ?? ""} placeholder={doc.nvidia?.is_key_set ? `${doc.nvidia.api_key_preview} (${doc.nvidia.key_count ?? 1} keys)` : "Not set"} onChange={set("nvidia_api_key")} />
          <ModelSelect label="Default model" provider="nvidia" disabled={!admin} value={edits.nvidia_model ?? doc.nvidia?.model ?? ""} onChange={set("nvidia_model")} />
          {testButton("nvidia", { provider: "nvidia", api_key: edits.nvidia_api_key, model: edits.nvidia_model })}
        </div>
      </Section>

      {admin && (
        <div className="sticky bottom-0 flex items-center gap-3 bg-[var(--glass-content)] py-3">
          <button onClick={() => void save()} disabled={!dirty || saving} className="btn-primary flex h-9 items-center gap-2 rounded-full px-5 text-[13px] font-semibold disabled:opacity-40">
            {saving && <LoaderCircle size={14} className="animate-spin" />} Save changes
          </button>
          {dirty && (
            <button onClick={() => setEdits({})} className="control h-9 rounded-full px-4 text-[13px] font-medium">
              Discard
            </button>
          )}
          {saved && <span role="status" className="text-[12.5px] text-ok">{saved}</span>}
        </div>
      )}
    </>
  );
}

const nf = new Intl.NumberFormat("en-US");

/** Token usage from `GET /api/usage`: today against the daily budget (when one is set), and the last days. */
function UsageSection() {
  const [usage, setUsage] = useState<UsageSummary | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    let live = true;
    usageApi
      .get(14)
      .then((u) => live && setUsage(u))
      .catch(() => live && setError("Could not load usage."));
    return () => {
      live = false;
    };
  }, []);
  const today = usage?.today;
  const pct = usage && usage.daily_budget > 0 && today ? Math.min(100, Math.round((today.total_tokens / usage.daily_budget) * 100)) : null;
  return (
    <Section title="Usage" hint="AI tokens used by your agents. The daily count resets at 00:00 UTC.">
      {error && <p role="alert" className="text-[12.5px] text-danger">{error}</p>}
      {!usage && !error && <Skeleton className="h-16 rounded-[14px]" />}
      {usage && today && (
        <>
          <Row label="Today">{nf.format(today.total_tokens)} tokens · {nf.format(today.requests)} requests</Row>
          <Row label="Input / output">{nf.format(today.input_tokens)} / {nf.format(today.output_tokens)}</Row>
          <Row label="Daily budget">{usage.daily_budget > 0 ? `${nf.format(usage.daily_budget)} (${nf.format(usage.remaining ?? 0)} left)` : "Unlimited"}</Row>
          {pct !== null && (
            <div role="progressbar" aria-label="Daily budget used" aria-valuenow={pct} aria-valuemin={0} aria-valuemax={100} className="mt-2 h-1.5 overflow-hidden rounded-full bg-[var(--glass-control)]">
              <div className="h-full rounded-full bg-[var(--accent)]" style={{ width: `${pct}%` }} />
            </div>
          )}
          {usage.days.length > 0 && (
            <details className="mt-3 text-[12.5px]">
              <summary className="cursor-pointer text-fg-2">Recent days</summary>
              <ul className="mt-1.5 space-y-1">
                {usage.days.map((d) => (
                  <li key={d.day} className="flex justify-between gap-4">
                    <span className="text-fg-2">{d.day}</span>
                    <span className="tnum">{nf.format(d.total_tokens)} tokens</span>
                  </li>
                ))}
              </ul>
            </details>
          )}
        </>
      )}
    </Section>
  );
}

function ModelsTab() {
  const { user } = useAuth();
  return (
    <>
      <UsageSection />
      <UserModelSelectionSection />
      <WhisperVoiceSection />
      <Section title="Your API keys (optional)" hint="Add one or more API keys per provider for automatic rotation. Without your own key, Lumia uses its rotated server pool.">
        <div className="max-w-[540px]">
          <KeysForm />
        </div>
      </Section>
      {user?.role === "admin" && (
        <div className="mt-8 border-t border-[var(--edge)] pt-6">
          <h2 className="mb-1 text-[12px] font-semibold tracking-wide text-fg-2 uppercase">Server default pools (administrator)</h2>
          <p className="mb-4 text-[12.5px] text-fg-2">Shared rotated pools used whenever users pick Lumia-hosted models.</p>
          <ServerDefaultSection />
        </div>
      )}
    </>
  );
}

/* ── About ────────────────────────────────────────────────────────────────── */

interface Health {
  status: string;
  version?: string;
  database?: boolean;
}

function AboutTab() {
  const [health, setHealth] = useState<Health | "offline" | null>(null);
  useEffect(() => {
    let live = true;
    api
      .get<Health>("/api/health")
      .then((h) => live && setHealth(h))
      .catch(() => live && setHealth("offline"));
    return () => {
      live = false;
    };
  }, []);
  const keys: [string, string][] = [
    ["⌘K / Ctrl+K", "Spotlight"],
    ["⌥W", "Close window"],
    ["⌥M", "Minimize window"],
    ["⌥F", "Full size"],
    ["⌥`", "Cycle windows"],
    ["Esc", "Close menus"],
  ];
  return (
    <>
      <Section title="Lumia OS">
        <Row label="Server">{health === null ? "Checking…" : health === "offline" ? "Unreachable" : health.status === "ok" ? "Online" : "Degraded"}</Row>
        <Row label="Backend version">{health && health !== "offline" ? (health.version ?? "Unknown") : "Unknown"}</Row>
        <Row label="Database">{health && health !== "offline" ? (health.database ? "Connected" : "Unavailable") : "Unknown"}</Row>
      </Section>
      <Section title="Keyboard shortcuts" hint="Window shortcuts use the Option key because browsers reserve most Command combinations.">
        {keys.map(([k, v]) => (
          <Row key={k} label={v}>
            <kbd className="control rounded-md px-2 py-0.5 font-mono text-[12px]">{k}</kbd>
          </Row>
        ))}
      </Section>
    </>
  );
}

export default function SettingsApp() {
  const [tab, setTab] = useState<Tab>("account");
  const [request, setRequest] = useState<DirectoryRequest | null>(null);

  // Deep links (Spotlight "connect notion", Inbox notices) open the Connectors tab.
  useEffect(() => {
    let nonce = 0;
    const apply = (r: { tab: "connectors"; connect?: string; connection?: string }) => {
      setTab(r.tab);
      setRequest({ ...r, nonce: ++nonce });
    };
    const t = setTimeout(() => {
      const pending = takePendingSettings();
      if (pending) apply(pending);
    }, 0);
    const off = onSettingsRequest(apply);
    return () => {
      clearTimeout(t);
      off();
    };
  }, []);

  return (
    <div className="flex h-full min-h-0 max-[640px]:flex-col">
      <nav aria-label="Settings" className="flex w-[180px] shrink-0 flex-col gap-0.5 border-r border-[var(--edge)] p-2.5 max-[640px]:w-full max-[640px]:flex-row max-[640px]:overflow-x-auto max-[640px]:border-r-0 max-[640px]:border-b">
        {TABS.map(({ id, label, icon: Icon }) => (
          <button
            key={id}
            onClick={() => setTab(id)}
            aria-current={tab === id ? "page" : undefined}
            data-selected={tab === id}
            className={clsx("flex h-9 items-center gap-2.5 rounded-[10px] px-2.5 text-[13.5px] font-medium", tab === id ? "bg-[var(--glass-selected)]" : "hover:bg-[var(--glass-control)]")}
          >
            <Icon size={15} strokeWidth={1.75} className="text-fg-2" /> {label}
          </button>
        ))}
      </nav>
      <div className="min-h-0 flex-1 overflow-y-auto px-6 py-5">
        {tab === "account" && <AccountTab />}
        {tab === "appearance" && <AppearanceTab />}
        {tab === "models" && <ModelsTab />}
        {tab === "connectors" && <Directory request={request} />}
        {tab === "everywhere" && <EverywhereTab />}
        {tab === "about" && <AboutTab />}
      </div>
    </div>
  );
}
