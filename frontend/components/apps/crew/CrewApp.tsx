"use client";

import clsx from "clsx";
import { CircleAlert, ExternalLink, MessagesSquare, Play, SquarePen } from "lucide-react";
import { LayoutGroup, MotionConfig, motion } from "motion/react";
import { useMemo, useState } from "react";
import AgentChat from "@/components/chat/AgentChat";
import { Composer } from "@/components/chat/Composer";
import { Markdown } from "@/components/chat/Markdown";
import ModelPicker from "@/components/chat/ModelPicker";
import { AppIcon } from "@/components/ui";
import { useAgentSession } from "@/hooks/useAgentSession";
import { useOS } from "@/hooks/useOS";
import { APPS, resolveAppId } from "@/lib/apps";
import { requestOpenProject } from "@/lib/handoff";
import { planOf, textOf, type PlanStep, type PlanView } from "../shared/derive";
import { AliveDot, ToolButton, Workspace, WindowToolbar } from "../shared/ws";

const COLUMNS: Array<{ id: "queued" | "running" | "finished"; title: string; hint: string }> = [
  { id: "queued", title: "Queued", hint: "Waiting for its turn" },
  { id: "running", title: "Running", hint: "An agent is on it" },
  { id: "finished", title: "Finished", hint: "Done, ready to open" },
];
const colOf = (s: PlanStep) => (s.status === "queued" ? "queued" : s.status === "running" ? "running" : "finished");

function AppChip({ appId }: { appId: string }) {
  const id = resolveAppId(appId);
  return (
    <span className="ws-chip inline-flex h-6 items-center gap-1.5 rounded-full pr-2.5 pl-1 text-[11.5px] font-medium">
      {id ? (
        <span className="block size-[18px] shrink-0">
          <AppIcon id={id} />
        </span>
      ) : (
        <span className="size-[18px] shrink-0 rounded-full bg-[var(--glass-control)]" />
      )}
      {id ? APPS[id].short : appId || "app"}
    </span>
  );
}

function StepCard({ step, onOpen }: { step: PlanStep; onOpen: (s: PlanStep) => void }) {
  const target = resolveAppId(step.appId);
  const running = step.status === "running";
  return (
    <motion.li
      layout
      layoutId={`step-${step.index}`}
      transition={{ type: "spring", stiffness: 420, damping: 38 }}
      className={clsx("cw-card relative overflow-hidden rounded-[16px] p-3", running && "is-running", step.status === "queued" && "is-queued")}
    >
      <div className="flex items-center gap-2">
        <span className="tnum grid size-5 shrink-0 place-items-center rounded-full bg-[var(--glass-control)] text-[11px] font-semibold text-fg-2">{step.index + 1}</span>
        <AppChip appId={step.appId} />
        <span className="flex-1" />
        {running && <AliveDot on label="Running" />}
        {step.status === "error" && (
          <span className="flex items-center gap-1 text-[11.5px] text-danger">
            <CircleAlert size={12} /> Failed
          </span>
        )}
      </div>
      <p className={clsx("mt-2 text-[13.5px] leading-snug", running ? "font-medium" : "")}>{step.task}</p>
      {step.status !== "queued" && step.status !== "running" && step.result && (
        <p className="mt-2 line-clamp-3 text-[12.5px] leading-snug text-fg-2">{step.result}</p>
      )}
      {step.status === "done" && target && (
        <button onClick={() => onOpen(step)} className="control mt-2.5 inline-flex h-7 items-center gap-1.5 rounded-full px-3 text-[12px] font-medium">
          <ExternalLink size={12} /> Open {APPS[target].short}
        </button>
      )}
      {running && <span aria-hidden className="cw-shimmer absolute inset-x-0 bottom-0 h-[2px]" />}
    </motion.li>
  );
}

function Board({ plan, onOpen }: { plan: PlanView; onOpen: (s: PlanStep) => void }) {
  const done = plan.steps.filter((s) => s.status === "done" || s.status === "error").length;
  const pct = plan.steps.length ? (done / plan.steps.length) * 100 : 0;
  return (
    <MotionConfig reducedMotion="user">
      <div className="cw-board px-4 pt-3 pb-4">
        <div className="mb-3 flex items-end gap-3">
          <div className="min-w-0 flex-1">
            <h2 className="text-[clamp(18px,3.2cqi,24px)] leading-tight font-semibold tracking-[-0.02em]">{plan.goal || "Plan"}</h2>
          </div>
          <span className="tnum shrink-0 text-[12.5px] text-fg-2">
            {done} of {plan.steps.length} steps
          </span>
        </div>
        <div className="mb-4 h-1 overflow-hidden rounded-full bg-[var(--glass-control)]" role="progressbar" aria-valuemin={0} aria-valuemax={plan.steps.length} aria-valuenow={done} aria-label="Plan progress">
          <div className="h-full rounded-full bg-[var(--accent)] transition-[width] duration-500 ease-[var(--ease)]" style={{ width: `${pct}%` }} />
        </div>
        <LayoutGroup>
          <div className="cw-cols grid gap-3">
            {COLUMNS.map((c) => {
              const items = plan.steps.filter((s) => colOf(s) === c.id);
              return (
                <section key={c.id} aria-label={c.title} className="cw-col rounded-[18px] p-2.5">
                  <header className="mb-2 flex items-baseline gap-2 px-1">
                    <h3 className="text-[12px] font-semibold text-fg-2">{c.title}</h3>
                    <span className="tnum text-[12px] text-fg-3">{items.length}</span>
                  </header>
                  <ul className="space-y-2">
                    {items.map((s) => (
                      <StepCard key={s.index} step={s} onOpen={onOpen} />
                    ))}
                    {items.length === 0 && <li className="px-1 py-2 text-[12px] text-fg-3">{c.hint}</li>}
                  </ul>
                </section>
              );
            })}
          </div>
        </LayoutGroup>
      </div>
    </MotionConfig>
  );
}

export default function CrewApp() {
  const s = useAgentSession("crew");
  const { launch } = useOS();
  const busy = s.status === "connecting" || s.status === "streaming";
  const [log, setLog] = useState(false);
  const app = APPS.crew;

  const plan = useMemo(() => planOf(s.messages), [s.messages]);
  const last = [...s.messages].reverse().find((m) => m.role === "assistant");
  const debrief = !busy && plan && last ? textOf(last).trim() : "";
  const empty = s.messages.length === 0;

  const open = (st: PlanStep) => {
    const id = resolveAppId(st.appId);
    if (!id) return;
    if (st.projectId && (id === "ide" || id === "video")) requestOpenProject(id, st.projectId);
    launch(id);
  };

  return (
    <Workspace appId="crew" className="ws-crew">
      <WindowToolbar appId="crew">
        <span className="pointer-events-none flex min-w-0 flex-1 items-center gap-2">
          <span className="truncate text-[13px] font-semibold">{plan?.goal || "Crew"}</span>
          {busy && (
            <span className="hidden items-center gap-1.5 text-[12px] text-fg-2 @min-[560px]:flex">
              <AliveDot on /> {s.activity || "Working"}
            </span>
          )}
        </span>
        <ModelPicker sessionId={s.sessionId} compact />
        {!empty && (
          <>
            <ToolButton label={log ? "Hide transcript" : "Show transcript"} pressed={log} onClick={() => setLog((l) => !l)}>
              <MessagesSquare size={13} /> <span className="hidden @min-[620px]:inline">Transcript</span>
            </ToolButton>
            <ToolButton label="New goal" onClick={s.reset}>
              <SquarePen size={13} />
            </ToolButton>
          </>
        )}
      </WindowToolbar>

      <div className="flex h-full min-h-0">
        <div className="flex min-h-0 min-w-0 flex-1 flex-col">
          {/* Goal bar sits on top: this app starts from an outcome, not a message. */}
          <div className="cw-goal shrink-0 px-4 pt-3 pb-2">
            <Composer
              variant="bar"
              className="max-w-none"
              busy={busy}
              onStop={s.stop}
              onSubmit={(t) => s.send(t)}
              label="Goal"
              placeholder={app.placeholder}
              sendLabel="Dispatch"
              leading={<Play size={15} className="mb-2 shrink-0 text-fg-3" />}
            />
          </div>
          <div className="min-h-0 flex-1 overflow-y-auto">
            {plan ? (
              <>
                <Board plan={plan} onOpen={open} />
                {plan.outputs.length > 0 && (
                  <div className="flex flex-wrap items-center gap-2 px-4 pb-3">
                    <span className="text-[12px] font-semibold text-fg-2">Outputs</span>
                    {plan.outputs.map((o) => (
                      <button
                        key={o.projectId}
                        onClick={() => {
                          requestOpenProject(o.appId as "ide" | "video", o.projectId);
                          launch(o.appId as "ide" | "video");
                        }}
                        className="control inline-flex h-7 items-center gap-1.5 rounded-full px-3 text-[12px] font-medium"
                      >
                        <ExternalLink size={12} /> {o.name || o.projectId.slice(0, 6)} in {APPS[o.appId as "ide" | "video"].short}
                      </button>
                    ))}
                  </div>
                )}
                {debrief && (
                  <section aria-label="Debrief" className="px-4 pb-6">
                    <h3 className="mb-1 text-[12px] font-semibold text-fg-2">Debrief</h3>
                    <div className="max-w-[720px]">
                      <Markdown>{debrief}</Markdown>
                    </div>
                  </section>
                )}
              </>
            ) : empty && s.ready ? (
              <div className="cw-board px-4 pt-4 pb-6">
                <h2 className="text-[26px] leading-tight font-semibold tracking-[-0.02em]">{app.emptyTitle}</h2>
                <p className="mt-1.5 mb-4 max-w-[520px] text-[14px] leading-relaxed text-fg-2">
                  State an outcome. Crew writes a plan, hands each step to the right app, and moves the cards across the board as they finish.
                </p>
                <div className="cw-cols grid gap-3" aria-hidden>
                  {COLUMNS.map((c, ci) => (
                    <section key={c.id} className="cw-col rounded-[18px] p-2.5">
                      <header className="mb-2 flex items-baseline gap-2 px-1">
                        <h3 className="text-[12px] font-semibold text-fg-2">{c.title}</h3>
                      </header>
                      {ci === 0 ? (
                        <div className="cw-ghost space-y-2 rounded-[16px] p-3">
                          <div className="h-2.5 w-2/5 rounded-full bg-[var(--glass-control)]" />
                          <div className="h-2.5 w-full rounded-full bg-[var(--glass-control)]" />
                          <div className="h-2.5 w-3/4 rounded-full bg-[var(--glass-control)]" />
                        </div>
                      ) : (
                        <p className="px-1 py-2 text-[12px] text-fg-3">{c.hint}</p>
                      )}
                    </section>
                  ))}
                </div>
                <ul className="mt-5 max-w-[520px] space-y-1 text-left">
                  {app.suggestions.map((t) => (
                    <li key={t}>
                      <button onClick={() => s.send(t)} className="control w-full rounded-[14px] px-3.5 py-2 text-left text-[13px]">
                        {t}
                      </button>
                    </li>
                  ))}
                </ul>
              </div>
            ) : (
              <div className="grid h-full place-items-center px-6 text-center text-[13px] text-fg-2" role="status">
                {busy ? (
                  <span className="flex items-center gap-2">
                    <AliveDot on /> Drafting the plan…
                  </span>
                ) : s.status === "error" ? (
                  <span className="text-danger">
                    {s.error} <button onClick={s.retry} className="underline">Retry</button>
                  </span>
                ) : (
                  "No plan yet. Crew answered without one; open the transcript to read it."
                )}
              </div>
            )}
          </div>
        </div>
        {log && (
          <aside aria-label="Transcript" className="cw-log w-[340px] shrink-0 max-[900px]:w-[260px]">
            <AgentChat appId="crew" variant="panel" composer="hidden" />
          </aside>
        )}
      </div>
    </Workspace>
  );
}
