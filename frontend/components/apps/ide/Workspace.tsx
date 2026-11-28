"use client";

import clsx from "clsx";
import { ChevronLeft, Download, LoaderCircle, PanelBottom, PanelRight, Play, Sparkles } from "lucide-react";
import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import { Group, Panel, Separator } from "react-resizable-panels";
import AgentChat from "@/components/chat/AgentChat";
import EditorPanel from "./EditorPanel";
import FileExplorer from "./FileExplorer";
import { describeError, ideApi } from "./ideApi";
import OutputPanel from "./OutputPanel";
import PreviewPanel from "./PreviewPanel";
import QuickOpen from "./QuickOpen";
import { SandboxBanner, SandboxChip } from "./SandboxBar";
import TerminalPanel from "./TerminalPanel";
import { Emitter, type BottomTab, type IDEEvent, type IDEProject } from "./types";
import { useEditorTabs } from "./useEditorTabs";
import { useProjectEvents } from "./useProjectEvents";
import { useSandbox } from "./useSandbox";

const OUTPUT_CAP = 60_000;
const NARROW = 900;

function ToolBtn({ label, on, onClick, children }: { label: string; on?: boolean; onClick: () => void; children: React.ReactNode }) {
  return (
    <button
      aria-label={label}
      aria-pressed={on}
      title={label}
      onClick={onClick}
      className={clsx("grid size-8 place-items-center rounded-lg transition-colors hover:bg-[var(--glass-control-hover)]", on ? "bg-[var(--glass-control)] text-fg" : "text-fg-2 hover:text-fg")}
    >
      {children}
    </button>
  );
}

function Divider({ vertical }: { vertical?: boolean }) {
  return (
    <Separator
      className={clsx(
        "relative shrink-0 bg-[var(--edge)] transition-colors hover:bg-[var(--accent)] data-[separator=active]:bg-[var(--accent)]",
        vertical ? "h-px w-full before:absolute before:inset-x-0 before:-inset-y-1 before:content-['']" : "h-full w-px before:absolute before:-inset-x-1 before:inset-y-0 before:content-['']",
      )}
    />
  );
}

export default function Workspace({ project, onBack }: { project: IDEProject; onBack: () => void }) {
  const projectId = project.id;
  const [bus] = useState(() => new Emitter<IDEEvent>());
  const editor = useEditorTabs(projectId, bus);
  const root = useRef<HTMLDivElement>(null);

  const [narrow, setNarrow] = useState(false);
  const [agentOpen, setAgentOpen] = useState(true);
  const [bottomOpen, setBottomOpen] = useState(true);
  const [tab, setTab] = useState<BottomTab>("terminal");
  const [previewUrl, setPreviewUrl] = useState<string | null>(null);
  const [output, setOutput] = useState("");
  const [live, setLive] = useState(false);
  const [quick, setQuick] = useState(false);
  const [command, setCommand] = useState("");
  const [running, setRunning] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const streamedDuringRun = useRef(0);

  useProjectEvents(projectId, bus, setLive);
  const sandbox = useSandbox(projectId, bus);

  // Collapse the agent panel into a drawer on narrow windows.
  useEffect(() => {
    const el = root.current;
    if (!el) return;
    const ro = new ResizeObserver(([entry]) => {
      const isNarrow = entry.contentRect.width < NARROW;
      setNarrow((prev) => {
        if (prev !== isNarrow) setAgentOpen(!isNarrow);
        return isNarrow;
      });
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const appendOutput = useCallback((text: string) => {
    setOutput((o) => (o + text).slice(-OUTPUT_CAP));
  }, []);

  useEffect(
    () =>
      bus.subscribe((e) => {
        if (e.type === "terminal_output") {
          streamedDuringRun.current += 1;
          appendOutput(e.data);
        } else if (e.type === "preview_ready") {
          setPreviewUrl(e.url);
          setBottomOpen(true);
          setTab("preview");
        }
      }),
    [bus, appendOutput],
  );

  // Ctrl/Cmd+P opens quick-open anywhere in the IDE.
  const onKeyDown = (e: React.KeyboardEvent) => {
    if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "p") {
      e.preventDefault();
      setQuick(true);
    }
  };

  const run = async (e: FormEvent) => {
    e.preventDefault();
    const cmd = command.trim();
    if (!cmd || running) return;
    setRunning(true);
    setNotice(null);
    setBottomOpen(true);
    setTab("output");
    appendOutput(`\n$ ${cmd}\n`);
    streamedDuringRun.current = 0;
    try {
      const r = await ideApi.run(projectId, cmd);
      if (streamedDuringRun.current === 0 && r.output) appendOutput(r.output.endsWith("\n") ? r.output : `${r.output}\n`);
      appendOutput(`[exit ${r.exit_code}]${r.error ? ` ${r.error}` : ""}\n`);
      setCommand("");
    } catch (err) {
      appendOutput(`[failed] ${describeError(err).message}\n`);
    } finally {
      setRunning(false);
    }
  };

  const download = async () => {
    setNotice(null);
    try {
      await ideApi.download(projectId, project.name);
    } catch (err) {
      setNotice(describeError(err).message);
    }
  };

  const bottomTabs: { id: BottomTab; label: string }[] = [
    { id: "terminal", label: "Terminal" },
    { id: "preview", label: "Preview" },
    { id: "output", label: "Output" },
  ];

  const bottom = (
    <div className="flex h-full min-h-0 flex-col">
      <div role="tablist" aria-label="Panels" className="flex h-8 shrink-0 items-center gap-1 border-b border-[var(--edge)] px-2">
        {bottomTabs.map((t) => (
          <button
            key={t.id}
            role="tab"
            aria-selected={tab === t.id}
            onClick={() => setTab(t.id)}
            className={clsx("relative rounded-md px-2.5 py-1 text-[12px]", tab === t.id ? "bg-[var(--glass-control)] font-semibold" : "text-fg-2 hover:text-fg")}
          >
            {t.label}
            {t.id === "preview" && previewUrl && <span className="absolute top-1 right-1 size-1.5 rounded-full bg-[var(--accent)]" aria-label="Server running" />}
          </button>
        ))}
      </div>
      <div className="relative min-h-0 flex-1">
        {/* All three stay mounted so the PTY and the preview survive tab switches. */}
        <div className={clsx("absolute inset-0", tab !== "terminal" && "hidden")}>
          <TerminalPanel projectId={projectId} visible={tab === "terminal" && bottomOpen} />
        </div>
        <div className={clsx("absolute inset-0", tab !== "preview" && "hidden")}>
          <PreviewPanel projectId={projectId} url={previewUrl} onUrl={(url) => setPreviewUrl(url)} />
        </div>
        <div className={clsx("absolute inset-0", tab !== "output" && "hidden")}>
          <OutputPanel text={output} onClear={() => setOutput("")} />
        </div>
      </div>
    </div>
  );

  const center = (
    <Group orientation="vertical" className="h-full w-full">
      <Panel id="editor" minSize="25%" defaultSize="62%">
        <div className="h-full">
          <EditorPanel editor={editor} onQuickOpen={() => setQuick(true)} />
        </div>
      </Panel>
      {bottomOpen && (
        <>
          <Divider vertical />
          <Panel id="bottom" minSize="90px" defaultSize="38%">
            {bottom}
          </Panel>
        </>
      )}
    </Group>
  );

  const agent = (
    <div className="flex h-full min-h-0 flex-col">
      <div className="flex h-9 shrink-0 items-center gap-1.5 border-b border-[var(--edge)] px-3 text-[12px] font-semibold text-fg-2">
        <Sparkles size={13} className="text-[var(--accent-text)]" /> Agent
      </div>
      <div className="min-h-0 flex-1">
        <AgentChat appId="ide" projectId={projectId} variant="panel" />
      </div>
    </div>
  );

  return (
    <div ref={root} onKeyDown={onKeyDown} className="relative flex h-full min-h-0 flex-col">
      {/* Toolbar */}
      <div className="flex h-11 shrink-0 items-center gap-2 border-b border-[var(--edge)] px-2.5">
        <button onClick={onBack} className="control flex h-8 items-center gap-1 rounded-full pr-3 pl-2 text-[12.5px] font-medium" aria-label="Back to projects">
          <ChevronLeft size={14} /> Projects
        </button>
        <div className="flex min-w-0 items-center gap-2">
          <h1 className="max-w-[180px] truncate text-[13px] font-semibold">{project.name}</h1>
          <span className="flex items-center gap-1 text-[11.5px] text-fg-2" title={live ? "Connected to the project" : "Reconnecting to the project"}>
            <span className={clsx("size-1.5 rounded-full", live ? "bg-ok" : "bg-[var(--fg-3)]")} />
            {live ? "Live" : "Offline"}
          </span>
          <SandboxChip sb={sandbox} />
        </div>

        <form onSubmit={run} className="mx-auto flex h-8 min-w-0 max-w-[420px] flex-1 items-center gap-1.5">
          <div className="control flex h-8 min-w-0 flex-1 items-center gap-2 rounded-full pr-1.5 pl-3">
            <span className="font-mono text-[12px] text-fg-2">$</span>
            <input
              value={command}
              onChange={(e) => setCommand(e.target.value)}
              aria-label="Run a command"
              placeholder="npm install"
              spellCheck={false}
              className="h-full min-w-0 flex-1 bg-transparent font-mono text-[12px] outline-none focus-visible:outline-none"
            />
            <button type="submit" disabled={running || !command.trim()} aria-label="Run command" className="btn-primary grid h-6 w-[3.75rem] shrink-0 place-items-center rounded-full text-[11.5px] font-semibold disabled:opacity-50 disabled:shadow-none">
              {running ? <LoaderCircle size={13} className="animate-spin" /> : <span className="flex items-center gap-1"><Play size={10} fill="currentColor" /> Run</span>}
            </button>
          </div>
        </form>

        <div className="flex items-center gap-0.5">
          <ToolBtn label="Download project as zip" onClick={() => void download()}>
            <Download size={15} strokeWidth={1.75} />
          </ToolBtn>
          <ToolBtn label="Toggle bottom panel" on={bottomOpen} onClick={() => setBottomOpen((o) => !o)}>
            <PanelBottom size={15} strokeWidth={1.75} />
          </ToolBtn>
          <ToolBtn label="Toggle agent" on={agentOpen} onClick={() => setAgentOpen((o) => !o)}>
            <PanelRight size={15} strokeWidth={1.75} />
          </ToolBtn>
        </div>
      </div>

      <SandboxBanner sb={sandbox} />

      {notice && (
        <p role="alert" className="border-b border-[var(--edge)] px-3 py-1.5 text-[12.5px] text-danger">
          {notice}
        </p>
      )}

      {/* Body */}
      <div className="relative min-h-0 flex-1">
        <Group orientation="horizontal" className="h-full w-full">
          <Panel id="explorer" defaultSize={narrow ? 170 : 220} minSize={140} maxSize={380}>
            <div className="h-full">
              <FileExplorer
                projectId={projectId}
                bus={bus}
                activePath={editor.activePath}
                onOpen={editor.open}
                onDeleted={editor.removePath}
                onRenamed={editor.renamePath}
              />
            </div>
          </Panel>
          <Divider />
          <Panel id="center" minSize={narrow ? 260 : 320}>
            {center}
          </Panel>
          {agentOpen && !narrow && (
            <>
              <Divider />
              <Panel id="agent" defaultSize={360} minSize={280} maxSize={560}>
                {agent}
              </Panel>
            </>
          )}
        </Group>

        {/* Narrow windows: the agent slides over the editor instead of squeezing it. */}
        {agentOpen && narrow && (
          <div className="absolute inset-y-0 right-0 z-20 w-[min(360px,92%)] border-l border-[var(--edge)] bg-[var(--glass-pop)] shadow-[var(--shadow-pop)] backdrop-blur-xl">{agent}</div>
        )}

        {quick && (
          <QuickOpen
            projectId={projectId}
            onClose={() => setQuick(false)}
            onPick={(p) => {
              setQuick(false);
              editor.open(p);
            }}
          />
        )}
      </div>
    </div>
  );
}
