"use client";

import clsx from "clsx";
import { Cpu, Droplets, Info, LoaderCircle, LogOut, Palette, User as UserIcon, type LucideIcon } from "lucide-react";
import { useCallback, useEffect, useState, type ReactNode } from "react";
import { useAuth } from "@/hooks/useAuth";
import { useOS } from "@/hooks/useOS";
import { api } from "@/lib/api";
import type { ThemePref, WallpaperPref } from "@/lib/types";
import KeysForm from "../../keys/KeysForm";
import { PillSlider } from "../../ui";
import { ErrorRow, Skeleton } from "./shared";

type Tab = "account" | "appearance" | "models" | "about";
const TABS: { id: Tab; label: string; icon: LucideIcon }[] = [
  { id: "account", label: "Account", icon: UserIcon },
  { id: "appearance", label: "Appearance", icon: Palette },
  { id: "models", label: "Models", icon: Cpu },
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

interface SettingsDoc {
  llm_provider: string;
  cloudflare: { account_id: string; api_token_preview: string; is_token_set: boolean; model: string };
  groq: { api_key_preview: string; is_key_set: boolean; whisper_model: string; chat_model: string };
  openai: { api_key_preview: string; is_key_set: boolean; base_url: string; model: string };
}
type Edits = Partial<Record<"llm_provider" | "cf_account_id" | "cf_api_token" | "cf_model" | "groq_api_key" | "groq_chat_model" | "groq_whisper_model" | "openai_api_key" | "openai_base_url" | "openai_model", string>>;
interface TestResult {
  success: boolean;
  message: string;
  latency_ms?: number;
}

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

function ServerDefaultSection() {
  const admin = true;
  const [doc, setDoc] = useState<SettingsDoc | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [edits, setEdits] = useState<Edits>({});
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState<string | null>(null);
  const [tests, setTests] = useState<Record<string, TestResult | "running">>({});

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
  }, [load]);

  const set = (k: keyof Edits) => (v: string) => setEdits((e) => ({ ...e, [k]: v }));
  const dirty = Object.keys(edits).length > 0;

  const save = async () => {
    setSaving(true);
    setSaved(null);
    try {
      await api.post("/api/settings", edits);
      setEdits({});
      setSaved("Saved. The runtime now uses these settings.");
      await load();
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
    } catch (e) {
      setTests((t) => ({ ...t, [id]: { success: false, message: e instanceof Error ? e.message : "Test failed" } }));
    }
  };

  const testButton = (id: string, body: Record<string, string | undefined>) => {
    const r = tests[id];
    return (
      <div className="flex items-center gap-2">
        <button onClick={() => void test(id, body)} disabled={!admin || r === "running"} className="control flex h-8 items-center gap-1.5 rounded-full px-3 text-[12.5px] font-medium">
          {r === "running" && <LoaderCircle size={13} className="animate-spin" />} Test connection
        </button>
        {r && r !== "running" && (
          <span role="status" className={clsx("text-[12.5px]", r.success ? "text-ok" : "text-danger")}>
            {r.message}
            {r.latency_ms ? ` · ${r.latency_ms} ms` : ""}
          </span>
        )}
      </div>
    );
  };

  if (error && !doc) return <ErrorRow message={error} onRetry={() => void load()} />;
  if (!doc) return <Skeleton className="h-64" />;
  const provider = edits.llm_provider ?? doc.llm_provider;

  return (
    <>
      {!admin && (
        <div role="note" className="mb-5 rounded-[14px] bg-[var(--glass-control)] px-3.5 py-2.5 text-[12.5px] leading-relaxed text-fg-2">
          Only the administrator can change model settings (the server answers 403 otherwise), so these are read-only for you. Keys are always shown masked.
        </div>
      )}
      {error && <ErrorRow message={error} />}
      <Section title="Active provider" hint="The model service every Lumia agent talks to.">
        <div role="radiogroup" aria-label="Provider" className="control inline-flex rounded-full p-0.5">
          {(["cloudflare", "groq", "openai"] as const).map((p) => (
            <button
              key={p}
              role="radio"
              aria-checked={provider === p}
              data-selected={provider === p}
              disabled={!admin}
              onClick={() => set("llm_provider")(p)}
              className={clsx("rounded-full px-4 py-1.5 text-[13px] font-medium capitalize", provider === p && "bg-[var(--glass-selected)]")}
            >
              {p === "openai" ? "OpenAI-compatible" : p}
            </button>
          ))}
        </div>
      </Section>

      <Section title="Cloudflare Workers AI">
        <div className="grid max-w-[480px] gap-3">
          <Field label="Account ID" disabled={!admin} value={edits.cf_account_id ?? doc.cloudflare.account_id} onChange={set("cf_account_id")} />
          <Field label="API token" secret disabled={!admin} value={edits.cf_api_token ?? ""} placeholder={doc.cloudflare.is_token_set ? doc.cloudflare.api_token_preview : "Not set"} onChange={set("cf_api_token")} />
          <Field label="Model" disabled={!admin} value={edits.cf_model ?? doc.cloudflare.model} onChange={set("cf_model")} />
          {testButton("cloudflare", { provider: "cloudflare", account_id: edits.cf_account_id, api_key: edits.cf_api_token, model: edits.cf_model })}
        </div>
      </Section>

      <Section title="Groq" hint="Fast chat models and Whisper transcription.">
        <div className="grid max-w-[480px] gap-3">
          <Field label="API key" secret disabled={!admin} value={edits.groq_api_key ?? ""} placeholder={doc.groq.is_key_set ? doc.groq.api_key_preview : "Not set"} onChange={set("groq_api_key")} />
          <Field label="Chat model" disabled={!admin} value={edits.groq_chat_model ?? doc.groq.chat_model} onChange={set("groq_chat_model")} />
          <Field label="Whisper model" disabled={!admin} value={edits.groq_whisper_model ?? doc.groq.whisper_model} onChange={set("groq_whisper_model")} />
          {testButton("groq_chat", { provider: "groq_chat", api_key: edits.groq_api_key, model: edits.groq_chat_model })}
        </div>
      </Section>

      <Section title="OpenAI-compatible">
        <div className="grid max-w-[480px] gap-3">
          <Field label="API key" secret disabled={!admin} value={edits.openai_api_key ?? ""} placeholder={doc.openai.is_key_set ? doc.openai.api_key_preview : "Not set"} onChange={set("openai_api_key")} />
          <Field label="Base URL" disabled={!admin} value={edits.openai_base_url ?? doc.openai.base_url} onChange={set("openai_base_url")} />
          <Field label="Model" disabled={!admin} value={edits.openai_model ?? doc.openai.model} onChange={set("openai_model")} />
          {testButton("openai", { provider: "openai", api_key: edits.openai_api_key, base_url: edits.openai_base_url, model: edits.openai_model })}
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

function ModelsTab() {
  const { user } = useAuth();
  return (
    <>
      <Section title="Your model" hint="Use your own API key for everything you do in Lumia, including voice. Without one, Lumia uses the server's default model.">
        <div className="max-w-[520px]">
          <KeysForm />
        </div>
      </Section>
      {user?.role === "admin" && (
        <div className="mt-8 border-t border-[var(--edge)] pt-6">
          <h2 className="mb-1 text-[12px] font-semibold tracking-wide text-fg-2 uppercase">Server default (administrator)</h2>
          <p className="mb-4 text-[12.5px] text-fg-2">Used for anyone who has not added their own key.</p>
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
        {tab === "about" && <AboutTab />}
      </div>
    </div>
  );
}
