"use client";

import clsx from "clsx";
import { Bell, CircleAlert, CircleCheck, Info, LoaderCircle, ShieldQuestion, TriangleAlert } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { markApproval, markElicitation, markNoticesRead, useInbox } from "@/hooks/useInbox";
import { useOS } from "@/hooks/useOS";
import { ApiError, approvalsApi } from "@/lib/api";
import { elicitationAnswer, relativeTime } from "@/lib/connectors";
import { requestSettings } from "@/lib/handoff";
import type { ApprovalDecision, ApprovalDoc, ElicitationDoc, NoticeDoc } from "@/lib/types";
import { Popover } from "../ui";

const errText = (e: unknown, fallback: string) => (e instanceof ApiError ? e.message : fallback);

function pretty(v: unknown): string {
  try {
    return JSON.stringify(v, null, 2).slice(0, 3000);
  } catch {
    return String(v);
  }
}

const RESOLVED: Record<string, string> = { approved: "Approved", denied: "Denied", always: "Always allowed", expired: "Expired" };

/** An `ask` tool call waiting on the person. Used in the chat transcript and in the Inbox. */
export function ApprovalCard({ approval }: { approval: ApprovalDoc }) {
  const { inbox } = useInbox();
  const [busy, setBusy] = useState<ApprovalDecision | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [open, setOpen] = useState(false);
  // The inbox list is the live truth: a decision made elsewhere (Telegram, another window) shows here too.
  const live = inbox.approvals.find((a) => a.id === approval.id);
  const status = live && live.status !== "pending" ? live.status : approval.status;
  const pending = status === "pending";

  const decide = async (decision: ApprovalDecision) => {
    setBusy(decision);
    setError(null);
    try {
      await approvalsApi.decide(approval.id, decision);
      markApproval(approval.id, decision === "approve" ? "approved" : decision === "deny" ? "denied" : "always");
    } catch (e) {
      setError(errText(e, "Could not send your decision."));
    } finally {
      setBusy(null);
    }
  };

  return (
    <div className="my-1.5 rounded-[14px] bg-[var(--glass-control)] p-3 shadow-[inset_0_0_0_.5px_var(--edge)]">
      <div className="flex items-start gap-2.5">
        <span className="mt-0.5 grid size-7 shrink-0 place-items-center rounded-full bg-[var(--accent-soft)] text-[var(--accent-text)]">
          {pending ? <ShieldQuestion size={14} /> : status === "denied" || status === "expired" ? <CircleAlert size={14} /> : <CircleCheck size={14} />}
        </span>
        <div className="min-w-0 flex-1">
          <div className="text-[13px] leading-snug font-semibold">{approval.preview}</div>
          <div className="mt-0.5 flex flex-wrap gap-x-2 text-[12px] text-fg-2">
            <span className="font-mono">{approval.tool}</span>
            {approval.account && <span>{approval.account}</span>}
          </div>
        </div>
        {!pending && <span className="shrink-0 rounded-full bg-[var(--glass-control)] px-2 py-0.5 text-[11.5px] font-semibold text-fg-2">{RESOLVED[status] ?? status}</span>}
      </div>

      {pending && (
        <>
          <div className="mt-2.5 flex flex-wrap items-center gap-2">
            <button onClick={() => decide("approve")} disabled={busy !== null} className="btn-primary flex h-8 items-center gap-1.5 rounded-full px-3.5 text-[12.5px] font-semibold disabled:opacity-60">
              {busy === "approve" && <LoaderCircle size={13} className="animate-spin" />} Approve
            </button>
            <button onClick={() => decide("deny")} disabled={busy !== null} className="control flex h-8 items-center gap-1.5 rounded-full px-3.5 text-[12.5px] font-medium">
              {busy === "deny" && <LoaderCircle size={13} className="animate-spin" />} Deny
            </button>
            <button onClick={() => decide("always")} disabled={busy !== null} title="Approve this and stop asking for this tool" className="control flex h-8 items-center gap-1.5 rounded-full px-3.5 text-[12.5px] font-medium">
              {busy === "always" && <LoaderCircle size={13} className="animate-spin" />} Always allow
            </button>
            {approval.args !== undefined && (
              <button onClick={() => setOpen((o) => !o)} aria-expanded={open} className="ml-auto text-[12px] text-fg-2 underline-offset-2 hover:underline">
                {open ? "Hide details" : "Details"}
              </button>
            )}
          </div>
          {open && <pre className="mt-2 max-h-48 overflow-auto rounded-[10px] bg-[var(--glass-control)] p-2 font-mono text-[11.5px] whitespace-pre-wrap">{pretty(approval.args)}</pre>}
        </>
      )}
      {error && (
        <p role="alert" className="mt-2 text-[12px] text-danger">
          {error}
        </p>
      )}
    </div>
  );
}

/** An MCP server asked a question: rendered from its schema, answered through the elicitation endpoint. */
export function ElicitationCard({ elicitation }: { elicitation: ElicitationDoc }) {
  const { inbox } = useInbox();
  const live = inbox.elicitations.find((e) => e.id === elicitation.id);
  const status = live && live.status !== "pending" ? live.status : elicitation.status;
  const [values, setValues] = useState<Record<string, string | boolean>>({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const send = async (decline: boolean) => {
    const answer = decline ? null : elicitationAnswer(elicitation.fields, values);
    if (!decline && !answer) {
      setError("Fill in the required fields with valid values.");
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await approvalsApi.answer(elicitation.id, answer);
      markElicitation(elicitation.id, decline ? "declined" : "answered");
    } catch (e) {
      setError(errText(e, "Could not send your answer."));
    } finally {
      setBusy(false);
    }
  };

  if (status !== "pending")
    return (
      <div className="my-1.5 flex items-center gap-2 rounded-[14px] bg-[var(--glass-control)] px-3 py-2 text-[12.5px] text-fg-2 shadow-[inset_0_0_0_.5px_var(--edge)]">
        <CircleCheck size={14} /> {status === "answered" ? "You answered" : status === "declined" ? "You declined" : "Expired"}: {elicitation.message}
      </div>
    );

  const input = "control h-9 w-full rounded-[10px] px-2.5 text-[13px] outline-none placeholder:text-fg-3 focus-visible:outline-2";
  return (
    <form
      className="my-1.5 rounded-[14px] bg-[var(--glass-control)] p-3 shadow-[inset_0_0_0_.5px_var(--edge)]"
      onSubmit={(e) => {
        e.preventDefault();
        void send(false);
      }}
    >
      <div className="text-[13px] font-semibold">{elicitation.message || "A connector needs more information"}</div>
      {elicitation.connector && <div className="text-[12px] text-fg-2">{elicitation.connector}</div>}
      <div className="mt-2.5 space-y-2.5">
        {elicitation.fields.map((f) => (
          <label key={f.key} className="block">
            <span className="mb-1 block text-[12px] font-semibold text-fg-2">
              {f.title}
              {f.required && <span aria-hidden> *</span>}
            </span>
            {f.type === "boolean" ? (
              <input type="checkbox" checked={Boolean(values[f.key] ?? f.default ?? false)} onChange={(e) => setValues((v) => ({ ...v, [f.key]: e.target.checked }))} className="size-4 accent-[var(--accent)]" />
            ) : f.type === "enum" ? (
              <select value={String(values[f.key] ?? f.default ?? "")} onChange={(e) => setValues((v) => ({ ...v, [f.key]: e.target.value }))} className={input}>
                <option value="">Choose…</option>
                {f.options?.map((o) => (
                  <option key={o} value={o}>
                    {o}
                  </option>
                ))}
              </select>
            ) : (
              <input
                type={f.type === "number" ? "number" : "text"}
                value={String(values[f.key] ?? f.default ?? "")}
                required={f.required}
                autoComplete="off"
                onChange={(e) => setValues((v) => ({ ...v, [f.key]: e.target.value }))}
                className={input}
              />
            )}
            {f.description && <span className="mt-0.5 block text-[11.5px] text-fg-3">{f.description}</span>}
          </label>
        ))}
      </div>
      {error && (
        <p role="alert" className="mt-2 text-[12px] text-danger">
          {error}
        </p>
      )}
      <div className="mt-3 flex gap-2">
        <button type="submit" disabled={busy} className="btn-primary flex h-8 items-center gap-1.5 rounded-full px-3.5 text-[12.5px] font-semibold disabled:opacity-60">
          {busy && <LoaderCircle size={13} className="animate-spin" />} Send
        </button>
        <button type="button" onClick={() => void send(true)} disabled={busy} className="control h-8 rounded-full px-3.5 text-[12.5px] font-medium">
          Decline
        </button>
      </div>
    </form>
  );
}

/** Chat card for `connector_auth_required`: a tool needs a connection the person has not made or must renew. */
export function ConnectorAuthCard({ connector, name, reason }: { connector: string; name: string; reason: string }) {
  const { launch } = useOS();
  return (
    <div className="my-1.5 flex items-center gap-2.5 rounded-[14px] bg-[var(--glass-control)] p-3 shadow-[inset_0_0_0_.5px_var(--edge)]">
      <span className="grid size-7 shrink-0 place-items-center rounded-full bg-[var(--accent-soft)] text-[var(--accent-text)]">
        <TriangleAlert size={14} />
      </span>
      <div className="min-w-0 flex-1">
        <div className="text-[13px] font-semibold">Connect {name} to continue</div>
        {reason && <div className="truncate text-[12px] text-fg-2">{reason}</div>}
      </div>
      <button
        onClick={() => {
          requestSettings({ tab: "connectors", connect: connector });
          launch("settings");
        }}
        className="btn-primary h-8 shrink-0 rounded-full px-3.5 text-[12.5px] font-semibold"
      >
        Connect
      </button>
    </div>
  );
}

function NoticeRow({ notice, unread, onOpen }: { notice: NoticeDoc; unread: boolean; onOpen: () => void }) {
  const Icon = notice.level === "error" ? CircleAlert : notice.level === "warning" ? TriangleAlert : Info;
  return (
    <div className="flex items-start gap-2.5 rounded-[12px] px-2.5 py-2">
      <Icon size={15} className={clsx("mt-0.5 shrink-0", notice.level === "error" ? "text-danger" : notice.level === "warning" ? "text-[var(--accent-text)]" : "text-fg-2")} />
      <div className="min-w-0 flex-1">
        <div className={clsx("text-[13px] leading-snug", unread ? "font-semibold" : "text-fg-2")}>{notice.title}</div>
        {notice.body && <div className="text-[12px] text-fg-2">{notice.body}</div>}
        <div className="mt-0.5 flex items-center gap-2 text-[11.5px] text-fg-3">
          {notice.created_at && <span>{relativeTime(notice.created_at)}</span>}
          {(notice.connector || notice.connection) && (
            <button onClick={onOpen} className="font-medium text-fg-2 underline-offset-2 hover:underline">
              Open connectors
            </button>
          )}
        </div>
      </div>
    </div>
  );
}

/** The Inbox list: approvals and questions first, then notices. */
export default function Inbox({ onNavigate }: { onNavigate?: () => void }) {
  const { inbox, loaded, error, readNotices, refresh } = useInbox();
  const { launch } = useOS();
  const pendingApprovals = inbox.approvals.filter((a) => a.status === "pending");
  const pendingAsks = inbox.elicitations.filter((e) => e.status === "pending");
  const unreadNotices = inbox.notices.filter((n) => !n.read && !readNotices.has(n.id));
  const earlier = inbox.approvals.filter((a) => a.status !== "pending").slice(0, 5);
  const empty = pendingApprovals.length + pendingAsks.length + inbox.notices.length === 0;

  const openConnectors = (connection?: string) => {
    requestSettings({ tab: "connectors", ...(connection ? { connection } : {}) });
    launch("settings");
    onNavigate?.();
  };

  return (
    <div className="max-h-[min(70vh,560px)] overflow-y-auto p-3">
      <div className="mb-2 flex items-center justify-between px-1">
        <h2 className="text-[14px] font-semibold">Inbox</h2>
        {unreadNotices.length > 0 && (
          <button onClick={() => markNoticesRead(unreadNotices.map((n) => n.id))} className="text-[12px] font-medium text-fg-2 hover:underline">
            Mark notices read
          </button>
        )}
      </div>

      {error && (
        <div role="alert" className="mb-2 flex items-center justify-between gap-2 rounded-[12px] bg-[var(--glass-control)] px-3 py-2 text-[12.5px]">
          <span className="text-danger">{error}</span>
          <button onClick={() => void refresh()} className="control h-7 rounded-full px-2.5 text-[12px] font-medium">
            Retry
          </button>
        </div>
      )}
      {!loaded && (
        <p role="status" className="flex items-center gap-2 px-1 py-4 text-[13px] text-fg-2">
          <LoaderCircle size={14} className="animate-spin" /> Loading…
        </p>
      )}
      {loaded && empty && !error && (
        <div className="px-1 py-6 text-center">
          <p className="text-[13.5px] font-medium">You are all caught up</p>
          <p className="mt-1 text-[12.5px] text-fg-2">Approval requests and connector notices show up here.</p>
        </div>
      )}

      {pendingApprovals.map((a) => (
        <ApprovalCard key={a.id} approval={a} />
      ))}
      {pendingAsks.map((e) => (
        <ElicitationCard key={e.id} elicitation={e} />
      ))}

      {inbox.notices.length > 0 && (
        <section className="mt-2" aria-label="Notices">
          <h3 className="px-1 pt-1 pb-0.5 text-[12px] font-semibold text-fg-2">Notices</h3>
          {inbox.notices.map((n) => (
            <NoticeRow key={n.id} notice={n} unread={!n.read && !readNotices.has(n.id)} onOpen={() => openConnectors(n.connection)} />
          ))}
        </section>
      )}

      {earlier.length > 0 && (
        <section className="mt-2" aria-label="Earlier">
          <h3 className="px-1 pt-1 pb-0.5 text-[12px] font-semibold text-fg-2">Earlier</h3>
          {earlier.map((a) => (
            <ApprovalCard key={a.id} approval={a} />
          ))}
        </section>
      )}

      <button onClick={() => openConnectors()} className="control mt-3 h-8 w-full rounded-full text-[12.5px] font-medium">
        Manage connectors
      </button>
    </div>
  );
}

/** The dock's Inbox button: a bell with the unread count, opening the Inbox above the dock. */
export function InboxDock() {
  const { unread } = useInbox();
  const [open, setOpen] = useState(false);
  const wrap = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: PointerEvent) => {
      if (!wrap.current?.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && setOpen(false);
    window.addEventListener("pointerdown", onDown);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("pointerdown", onDown);
      window.removeEventListener("keydown", onKey);
    };
  }, [open]);

  return (
    <div ref={wrap} className="pointer-events-auto absolute bottom-1 left-full ml-3">
      {open && (
        <div className="absolute right-0 bottom-[calc(100%+10px)] w-[380px] max-w-[calc(100vw-24px)]">
          <Popover label="Inbox">
            <Inbox onNavigate={() => setOpen(false)} />
          </Popover>
        </div>
      )}
      <button
        onClick={() => setOpen((o) => !o)}
        aria-label={unread ? `Inbox, ${unread} waiting` : "Inbox"}
        aria-expanded={open}
        title="Inbox"
        className="relative grid size-11 place-items-center rounded-full text-white/90 backdrop-blur-md"
        style={{ background: "rgba(45, 45, 45, 0.75)", border: "1px solid rgba(255, 255, 255, 0.15)", boxShadow: "0 4px 16px rgba(0,0,0,.35), inset 0 1px 0 rgba(255,255,255,.15)" }}
      >
        <Bell size={18} strokeWidth={1.75} />
        {unread > 0 && (
          <span className="tnum absolute -top-1 -right-1 grid h-[18px] min-w-[18px] place-items-center rounded-full bg-[var(--accent)] px-1 text-[11px] leading-none font-bold text-[var(--on-accent)]">
            {unread > 9 ? "9+" : unread}
          </span>
        )}
      </button>
    </div>
  );
}
