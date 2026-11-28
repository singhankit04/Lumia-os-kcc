"use client";

import clsx from "clsx";
import { ArrowRight, Check, Copy, LoaderCircle, MessagesSquare, SquarePen, TriangleAlert } from "lucide-react";
import { useMemo, useState } from "react";
import AgentChat from "@/components/chat/AgentChat";
import { Markdown } from "@/components/chat/Markdown";
import ModelPicker from "@/components/chat/ModelPicker";
import { useAgentSession } from "@/hooks/useAgentSession";
import { useOS } from "@/hooks/useOS";
import { APPS } from "@/lib/apps";
import { requestOpenProject } from "@/lib/handoff";
import { CreateArt } from "../shared/art";
import { buildOf, textOf, toolsOf } from "../shared/derive";
import { AliveDot, Chip, ToolButton, Workspace, WindowToolbar } from "../shared/ws";

interface Template {
  id: string;
  name: string;
  blurb: string;
  files: string;
}
const TEMPLATES: Template[] = [
  { id: "react-vite", name: "React + Vite", blurb: "Interactive apps with components and state.", files: "package.json · src/" },
  { id: "static-html", name: "Static site", blurb: "Plain HTML, CSS and a little script.", files: "index.html · style.css" },
  { id: "next", name: "Next.js", blurb: "Pages, routing and server code.", files: "package.json · app/" },
  { id: "node-express", name: "Node API", blurb: "An Express server with routes.", files: "server.js" },
  { id: "python-fastapi", name: "Python API", blurb: "An async FastAPI service.", files: "main.py" },
  { id: "blank", name: "Blank", blurb: "Start from nothing; the agent decides.", files: "README.md" },
];

type StepState = "todo" | "active" | "done" | "failed";

function Stepper({ steps }: { steps: Array<{ label: string; state: StepState }> }) {
  return (
    <ol className="cr-stepper flex items-start" aria-label="Build progress">
      {steps.map((st, i) => (
        <li key={st.label} className="cr-step flex min-w-0 flex-1 flex-col items-center gap-1.5 text-center" aria-current={st.state === "active" ? "step" : undefined}>
          <div className="flex w-full items-center">
            <span className={clsx("cr-rail h-px flex-1", i === 0 && "opacity-0", steps[i - 1] && steps[i - 1].state === "done" && "is-done")} />
            <span className={clsx("cr-node grid size-8 shrink-0 place-items-center rounded-full text-[12px] font-semibold", `is-${st.state}`)}>
              {st.state === "done" ? <Check size={15} strokeWidth={2.4} /> : st.state === "active" ? <LoaderCircle size={15} className="animate-spin" /> : st.state === "failed" ? <TriangleAlert size={14} /> : i + 1}
            </span>
            <span className={clsx("cr-rail h-px flex-1", i === steps.length - 1 && "opacity-0", st.state === "done" && "is-done")} />
          </div>
          <span className={clsx("text-[12.5px]", st.state === "todo" ? "text-fg-3" : st.state === "active" ? "font-semibold" : "text-fg-2")}>{st.label}</span>
        </li>
      ))}
    </ol>
  );
}

export default function CreateApp() {
  const s = useAgentSession("codegen");
  const { launch } = useOS();
  const busy = s.status === "connecting" || s.status === "streaming";
  const [prompt, setPrompt] = useState("");
  const [tpl, setTpl] = useState("react-vite");
  const [log, setLog] = useState(false);
  const [copied, setCopied] = useState(false);
  const app = APPS.codegen;

  const tools = useMemo(() => toolsOf(s.messages), [s.messages]);
  const build = useMemo(() => buildOf(tools), [tools]);
  const last = [...s.messages].reverse().find((m) => m.role === "assistant");
  const answer = last ? textOf(last).trim() : "";
  const started = s.messages.length > 0;

  const ready = !busy && !!build.project;
  const snippet = !busy && started && !build.project && !build.failed && s.status !== "error" && answer.length > 0;

  const steps: Array<{ label: string; state: StepState }> = [
    { label: "Brief", state: tools.length > 0 || answer ? "done" : "active" },
    { label: "Scaffold", state: build.scaffolded ? "done" : build.failed && !build.scaffolded ? "failed" : tools.length > 0 || answer ? "active" : "todo" },
    { label: "Build", state: build.built ? "done" : build.failed && build.scaffolded ? "failed" : build.building ? "active" : build.scaffolded ? (busy ? "active" : "todo") : "todo" },
    { label: "Ready", state: ready ? "done" : "todo" },
  ];

  const begin = () => {
    const t = prompt.trim();
    if (!t || busy) return;
    const tp = TEMPLATES.find((x) => x.id === tpl)!;
    s.send(`Create a runnable project: ${t}\n\nUse the "${tp.id}" template with create_ide_project, then delegate the build to the ide app with the project_id.`);
  };

  const openInIde = () => {
    if (!build.project) return;
    requestOpenProject("ide", build.project.id);
    launch("ide");
  };

  const start = () => {
    setPrompt("");
    s.reset();
  };

  return (
    <Workspace appId="codegen" className="ws-create">
      <WindowToolbar appId="codegen">
        <span className="pointer-events-none flex min-w-0 flex-1 items-center gap-2">
          <span className="truncate text-[13px] font-semibold">{build.project?.name || "Create"}</span>
          {started && (
            <span className="hidden items-center gap-1.5 text-[12px] text-fg-2 @min-[560px]:flex">
              <AliveDot on={busy} />
              {busy ? s.activity || "Building" : ready ? "Ready to open" : snippet ? "Answered" : ""}
            </span>
          )}
        </span>
        <ModelPicker sessionId={s.sessionId} compact />
        {started && (
          <>
            <ToolButton label={log ? "Hide build log" : "Show build log"} pressed={log} onClick={() => setLog((l) => !l)}>
              <MessagesSquare size={13} /> <span className="hidden @min-[620px]:inline">Build log</span>
            </ToolButton>
            <ToolButton label="Start another" onClick={start}>
              <SquarePen size={13} />
            </ToolButton>
          </>
        )}
      </WindowToolbar>

      <div className="flex h-full min-h-0">
        <div className="min-h-0 min-w-0 flex-1 overflow-y-auto">
          {!started ? (
            <div className="cr-launch mx-auto grid min-h-full max-w-[860px] items-center gap-x-10 gap-y-6 px-[clamp(16px,4cqi,40px)] py-8">
              <div className="min-w-0">
                <CreateArt />
                <h2 className="mt-2 text-[clamp(26px,5cqi,38px)] leading-[1.08] font-semibold tracking-[-0.03em]">{app.emptyTitle}</h2>
                <p className="mt-2 max-w-[420px] text-[14px] leading-relaxed text-fg-2">Describe the app. Lumia scaffolds a project, builds it in the IDE sandbox, and hands it to you.</p>
                <label className="sr-only" htmlFor="cr-prompt">
                  Describe the app
                </label>
                <textarea
                  id="cr-prompt"
                  value={prompt}
                  onChange={(e) => setPrompt(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) {
                      e.preventDefault();
                      begin();
                    }
                  }}
                  rows={5}
                  placeholder={app.placeholder}
                  className="cr-brief control mt-5 w-full resize-none rounded-[18px] px-4 py-3 text-[15px] leading-[1.5] outline-none placeholder:text-fg-3"
                />
                <div className="mt-2.5 flex flex-wrap gap-1.5">
                  {app.suggestions.map((t) => (
                    <button key={t} onClick={() => setPrompt(t)} className="control rounded-full px-3 py-1 text-[12.5px]">
                      {t}
                    </button>
                  ))}
                </div>
              </div>

              <div className="min-w-0">
                <fieldset>
                  <legend className="mb-2 text-[12px] font-semibold text-fg-2">Template</legend>
                  <div role="radiogroup" className="space-y-1">
                    {TEMPLATES.map((t) => (
                      <button
                        key={t.id}
                        role="radio"
                        aria-checked={tpl === t.id}
                        onClick={() => setTpl(t.id)}
                        className={clsx("cr-tpl flex w-full items-center gap-3 rounded-[14px] px-3 py-2 text-left", tpl === t.id && "is-on")}
                      >
                        <span className={clsx("cr-radio grid size-4 shrink-0 place-items-center rounded-full", tpl === t.id && "is-on")} aria-hidden />
                        <span className="min-w-0 flex-1">
                          <span className="block text-[13.5px] font-medium">{t.name}</span>
                          <span className="block truncate text-[12px] text-fg-2">{t.blurb}</span>
                        </span>
                        <span className="hidden shrink-0 font-mono text-[10.5px] text-fg-3 @min-[1000px]:block">{t.files}</span>
                      </button>
                    ))}
                  </div>
                </fieldset>
                <button onClick={begin} disabled={!prompt.trim()} className="btn-primary mt-5 inline-flex h-11 items-center gap-2 rounded-full px-6 text-[14px] font-semibold disabled:opacity-40 disabled:shadow-none">
                  Build it <ArrowRight size={16} strokeWidth={2.25} />
                </button>
                <p className="mt-2 text-[11.5px] text-fg-3">Ctrl+Enter also builds.</p>
              </div>
            </div>
          ) : (
            <div className="mx-auto flex min-h-full max-w-[640px] flex-col justify-center px-6 py-8">
              {!snippet && (
                <div className="mb-8">
                  <Stepper steps={steps} />
                </div>
              )}

              {ready ? (
                <div className="cr-hero text-center">
                  <Chip className="mb-3">{build.project!.template || tpl}</Chip>
                  <h2 className="text-[clamp(26px,5cqi,40px)] leading-[1.08] font-semibold tracking-[-0.03em]">{build.project!.name || "Your project"} is ready.</h2>
                  <p className="mx-auto mt-2 max-w-[420px] text-[14px] leading-relaxed text-fg-2">The project lives in the IDE with its files, terminal and live preview.</p>
                  <div className="mt-6 flex flex-wrap items-center justify-center gap-3">
                    <button onClick={openInIde} className="btn-primary inline-flex h-12 items-center gap-2 rounded-full px-7 text-[15px] font-semibold">
                      Open in IDE <ArrowRight size={17} strokeWidth={2.25} />
                    </button>
                    <button onClick={start} className="control h-12 rounded-full px-5 text-[14px] font-medium">
                      Start another
                    </button>
                  </div>
                  {answer && (
                    <details className="mt-8 text-left">
                      <summary className="cursor-default text-center text-[12.5px] text-fg-2">What was built</summary>
                      <div className="mt-2">
                        <Markdown>{answer}</Markdown>
                      </div>
                    </details>
                  )}
                </div>
              ) : snippet ? (
                <div>
                  <div className="mb-2 flex items-center gap-2">
                    <h2 className="text-[15px] font-semibold">Here is the code</h2>
                    <span className="flex-1" />
                    <button
                      onClick={() => {
                        void navigator.clipboard?.writeText(answer);
                        setCopied(true);
                        setTimeout(() => setCopied(false), 1400);
                      }}
                      className="control flex h-7 items-center gap-1.5 rounded-full px-3 text-[12.5px] font-medium"
                    >
                      {copied ? <Check size={13} /> : <Copy size={13} />} {copied ? "Copied" : "Copy"}
                    </button>
                  </div>
                  <Markdown>{answer}</Markdown>
                  <p className="mt-4 text-[12.5px] text-fg-2">Want a runnable project instead? Start another and pick a template.</p>
                </div>
              ) : (
                <div className="text-center" role="status" aria-live="polite">
                  {s.status === "error" || build.failed ? (
                    <div className="text-[13.5px]">
                      <p className="text-danger">{build.failed || s.error}</p>
                      <button onClick={s.retry} className="control mt-3 h-8 rounded-full px-4 text-[13px] font-medium">
                        Retry
                      </button>
                    </div>
                  ) : (
                    <>
                      <p className="text-[18px] font-medium tracking-[-0.01em]">{build.building ? "Building in the IDE sandbox" : build.scaffolded ? "Project created" : "Reading your brief"}</p>
                      <p className="mt-1 text-[13px] text-fg-2">{s.activity || "Working"}…</p>
                      {build.project && (
                        <button onClick={openInIde} className="control mt-4 h-8 rounded-full px-4 text-[12.5px] font-medium">
                          Watch it in the IDE
                        </button>
                      )}
                    </>
                  )}
                </div>
              )}
            </div>
          )}
        </div>
        {log && (
          <aside aria-label="Build log" className="cr-log w-[340px] shrink-0 max-[900px]:w-[260px]">
            <AgentChat appId="codegen" variant="panel" composer="hidden" />
          </aside>
        )}
      </div>
    </Workspace>
  );
}
