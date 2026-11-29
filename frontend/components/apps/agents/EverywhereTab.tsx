"use client";

import { Check, Copy, KeyRound, Plus, Trash2 } from "lucide-react";
import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { mcpApi } from "@/lib/lumiaApi";
import { buildSnippets, expiryLabel, patHeaderSnippet, relTime, scopeLabel, type CreatedPat, type McpClientDoc, type PatDoc } from "@/lib/lumiaMcp";
import { ErrorRow, Skeleton } from "./shared";

function Section({ title, hint, children }: { title: string; hint?: string; children: ReactNode }) {
  return (
    <section className="mb-7">
      <h3 className="text-[15px] font-semibold">{title}</h3>
      {hint && <p className="mt-0.5 mb-3 text-[12.5px] text-fg-2">{hint}</p>}
      {!hint && <div className="mb-3" />}
      {children}
    </section>
  );
}

const btn = "inline-flex h-8 items-center gap-1.5 rounded-full bg-[var(--glass-control)] px-3 text-[12.5px] font-medium hover:bg-[var(--glass-selected)] disabled:opacity-50";

function CopyButton({ text, label = "Copy" }: { text: string; label?: string }) {
  const [done, setDone] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => () => void (timer.current && clearTimeout(timer.current)), []);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(text);
    } catch {
      const ta = document.createElement("textarea");
      ta.value = text;
      document.body.appendChild(ta);
      ta.select();
      document.execCommand("copy");
      ta.remove();
    }
    setDone(true);
    timer.current = setTimeout(() => setDone(false), 1600);
  };
  return (
    <button type="button" onClick={() => void copy()} className={btn} aria-label={done ? "Copied" : label}>
      {done ? <Check size={13} /> : <Copy size={13} />} {done ? "Copied" : label}
    </button>
  );
}

function Code({ text }: { text: string }) {
  return <pre className="max-h-48 overflow-auto rounded-[12px] bg-[var(--glass-control)] p-3 font-mono text-[12px] leading-relaxed whitespace-pre-wrap break-all select-all">{text}</pre>;
}

function Confirm({ label, onConfirm, busy }: { label: string; onConfirm: () => void; busy?: boolean }) {
  const [ask, setAsk] = useState(false);
  if (!ask)
    return (
      <button type="button" className={btn} onClick={() => setAsk(true)} aria-label={label}>
        <Trash2 size={13} /> Revoke
      </button>
    );
  return (
    <span className="inline-flex items-center gap-1.5">
      <button type="button" className={`${btn} !bg-[var(--danger,#c0392b)] text-white`} disabled={busy} onClick={onConfirm}>
        Confirm revoke
      </button>
      <button type="button" className={btn} onClick={() => setAsk(false)}>
        Cancel
      </button>
    </span>
  );
}

/* Endpoint and snippets */

function EndpointSection({ endpoint }: { endpoint: string | null }) {
  if (!endpoint) return <Skeleton className="h-24" />;
  const snippets = buildSnippets(endpoint);
  return (
    <>
      <Section title="Lumia everywhere" hint="Use your Lumia memory, documents, files and sessions from Claude Desktop, Claude Code, Cursor and any MCP client. The first connection opens a Lumia sign-in to approve access.">
        <div className="flex items-center gap-2">
          <code className="min-w-0 flex-1 truncate rounded-[12px] bg-[var(--glass-control)] px-3 py-2 font-mono text-[12.5px]" aria-label="MCP endpoint URL">
            {endpoint}
          </code>
          <CopyButton text={endpoint} label="Copy URL" />
        </div>
      </Section>
      <Section title="Set up a client">
        <div className="space-y-4">
          {snippets.map((s) => (
            <div key={s.id}>
              <div className="mb-1 flex items-center justify-between gap-2">
                <span className="text-[13.5px] font-medium">{s.title}</span>
                <CopyButton text={s.text} />
              </div>
              <Code text={s.text} />
              <p className="mt-1 text-[12px] text-fg-2">{s.hint}</p>
            </div>
          ))}
        </div>
      </Section>
    </>
  );
}

/* Authorized clients */

function ClientsSection({ clients, reload }: { clients: McpClientDoc[] | null; reload: () => Promise<void> }) {
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const revoke = async (c: McpClientDoc) => {
    setBusy(c.id);
    try {
      await mcpApi.revokeClient(c.id);
      setError(null);
      await reload();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not revoke");
    } finally {
      setBusy(null);
    }
  };
  return (
    <Section title="Authorized apps" hint="Apps you approved through the sign-in screen. Revoking takes effect on their next request.">
      {error && <ErrorRow message={error} />}
      {!clients ? (
        <Skeleton className="h-12" />
      ) : clients.length === 0 ? (
        <p className="text-[13px] text-fg-2">No apps authorized yet.</p>
      ) : (
        <ul className="divide-y divide-[var(--edge)]">
          {clients.map((c) => (
            <li key={c.id} className="flex items-center justify-between gap-3 py-2.5">
              <div className="min-w-0">
                <div className="truncate text-[13.5px] font-medium">{c.name || c.client_id}</div>
                <div className="truncate text-[12px] text-fg-2">
                  {c.scopes.map((s) => (s === "read" ? "read" : s === "write" ? "write" : scopeLabel(s))).join(", ")} · last used {relTime(c.last_used_at)}
                </div>
              </div>
              <Confirm label={`Revoke ${c.name}`} busy={busy === c.id} onConfirm={() => void revoke(c)} />
            </li>
          ))}
        </ul>
      )}
    </Section>
  );
}

/* Personal access tokens */

function TokensSection({ endpoint, tokens, reload }: { endpoint: string | null; tokens: PatDoc[] | null; reload: () => Promise<void> }) {
  const [name, setName] = useState("");
  const [write, setWrite] = useState(false);
  const [days, setDays] = useState<number>(90);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [created, setCreated] = useState<CreatedPat | null>(null);

  const create = async () => {
    if (busy || !name.trim()) return;
    setBusy(true);
    try {
      const t = await mcpApi.createToken({ name: name.trim(), scopes: write ? ["read", "write"] : ["read"], ...(days > 0 ? { expires_in_days: days } : {}) });
      setCreated(t);
      setName("");
      setError(null);
      await reload();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not create the token");
    } finally {
      setBusy(false);
    }
  };
  const revoke = async (id: string) => {
    try {
      await mcpApi.revokeToken(id);
      setError(null);
      await reload();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not revoke");
    }
  };

  return (
    <Section title="Personal access tokens" hint="For clients that cannot sign in with a browser. Send as a Bearer token to the endpoint above. A token with write access can change your data without asking each time.">
      {error && <ErrorRow message={error} />}
      <form
        className="mb-3 flex flex-wrap items-center gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          void create();
        }}
      >
        <input
          value={name}
          onChange={(e) => setName(e.target.value)}
          maxLength={60}
          placeholder="Token name, e.g. laptop script"
          aria-label="Token name"
          className="h-8 min-w-[180px] flex-1 rounded-full bg-[var(--glass-control)] px-3 text-[13px] outline-none placeholder:text-fg-3"
        />
        <label className="flex items-center gap-1.5 text-[12.5px]">
          <input type="checkbox" checked={write} onChange={(e) => setWrite(e.target.checked)} className="accent-[var(--accent)]" /> Allow write
        </label>
        <select value={days} onChange={(e) => setDays(Number(e.target.value))} aria-label="Expires" className="h-8 rounded-full bg-[var(--glass-control)] px-2 text-[12.5px] outline-none">
          <option value={30}>30 days</option>
          <option value={90}>90 days</option>
          <option value={365}>1 year</option>
          <option value={0}>No expiry</option>
        </select>
        <button type="submit" disabled={busy || !name.trim()} className={btn}>
          <Plus size={13} /> Create
        </button>
      </form>
      {!tokens ? (
        <Skeleton className="h-12" />
      ) : tokens.length === 0 ? (
        <p className="text-[13px] text-fg-2">No tokens yet.</p>
      ) : (
        <ul className="divide-y divide-[var(--edge)]">
          {tokens.map((t) => (
            <li key={t.id} className="flex items-center justify-between gap-3 py-2.5">
              <div className="min-w-0">
                <div className="flex items-center gap-1.5 truncate text-[13.5px] font-medium">
                  <KeyRound size={13} className="shrink-0 text-fg-2" /> {t.name}
                </div>
                <div className="truncate text-[12px] text-fg-2">
                  <span className="font-mono">{t.prefix}…</span> · {t.scopes.join(", ")} · {expiryLabel(t.expires_at)} · last used {relTime(t.last_used_at)}
                </div>
              </div>
              <Confirm label={`Revoke ${t.name}`} onConfirm={() => void revoke(t.id)} />
            </li>
          ))}
        </ul>
      )}
      {created && <ShownOnce pat={created} endpoint={endpoint} onClose={() => setCreated(null)} />}
    </Section>
  );
}

function ShownOnce({ pat, endpoint, onClose }: { pat: CreatedPat; endpoint: string | null; onClose: () => void }) {
  const ok = useRef<HTMLButtonElement>(null);
  const [saved, setSaved] = useState(false);
  useEffect(() => {
    ok.current?.focus();
    const key = (e: KeyboardEvent) => e.key === "Escape" && saved && onClose();
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  }, [saved, onClose]);
  return (
    <div className="fixed inset-0 z-[1700] grid place-items-center bg-black/40 px-4" role="presentation">
      <div role="dialog" aria-modal="true" aria-labelledby="pat-title" className="w-full max-w-[460px] rounded-[20px] bg-[var(--glass-pop,#1b1e26)] p-5 shadow-2xl backdrop-blur-xl">
        <h4 id="pat-title" className="text-[16px] font-semibold">Copy your token now</h4>
        <p className="mt-1 text-[12.5px] text-fg-2">This is the only time it is shown. Lumia keeps only a hash, so a lost token has to be revoked and replaced.</p>
        <div className="mt-3 flex items-center gap-2">
          <code className="min-w-0 flex-1 rounded-[12px] bg-[var(--glass-control)] px-3 py-2 font-mono text-[12px] break-all select-all" data-testid="pat-secret">{pat.token}</code>
          <CopyButton text={pat.token} />
        </div>
        {endpoint && (
          <details className="mt-3 text-[12.5px]">
            <summary className="cursor-pointer text-fg-2">Client config using this token</summary>
            <div className="mt-2">
              <Code text={patHeaderSnippet(endpoint).replace("<your token>", pat.token)} />
            </div>
          </details>
        )}
        <label className="mt-4 flex items-center gap-2 text-[12.5px]">
          <input type="checkbox" checked={saved} onChange={(e) => setSaved(e.target.checked)} className="accent-[var(--accent)]" /> I have stored this token somewhere safe
        </label>
        <div className="mt-4 flex justify-end">
          <button ref={ok} type="button" disabled={!saved} onClick={onClose} className="h-9 rounded-full bg-[var(--accent)] px-5 text-[13.5px] font-semibold text-[var(--on-accent)] disabled:opacity-50">
            Done
          </button>
        </div>
      </div>
    </div>
  );
}

export default function EverywhereTab() {
  const [clients, setClients] = useState<McpClientDoc[] | null>(null);
  const [tokens, setTokens] = useState<PatDoc[] | null>(null);
  const [endpoint, setEndpoint] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const reload = useCallback(async () => {
    const [c, t] = await Promise.allSettled([mcpApi.clients(), mcpApi.tokens()]);
    if (c.status === "fulfilled") {
      setClients(c.value.clients);
      setEndpoint((e) => c.value.endpoint || e);
    }
    if (t.status === "fulfilled") {
      setTokens(t.value.tokens);
      setEndpoint((e) => e || t.value.endpoint);
    }
    const failed = [c, t].find((r) => r.status === "rejected") as PromiseRejectedResult | undefined;
    setError(failed ? (failed.reason instanceof Error ? failed.reason.message : "Could not load") : null);
  }, []);

  useEffect(() => {
    const t = setTimeout(() => void reload(), 0);
    return () => clearTimeout(t);
  }, [reload]);

  return (
    <div className="max-w-[640px]">
      {error && <ErrorRow message={error} />}
      <EndpointSection endpoint={endpoint} />
      <ClientsSection clients={clients} reload={reload} />
      <TokensSection endpoint={endpoint} tokens={tokens} reload={reload} />
    </div>
  );
}
