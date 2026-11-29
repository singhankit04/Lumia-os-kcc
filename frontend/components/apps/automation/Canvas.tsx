"use client";

import {
  Background,
  BaseEdge,
  Controls,
  EdgeLabelRenderer,
  getBezierPath,
  Handle,
  MarkerType,
  MiniMap,
  Position,
  ReactFlow,
  ReactFlowProvider,
  useReactFlow,
  type Connection,
  type Edge,
  type EdgeProps,
  type Node,
  type OnNodesChange,
  type NodeProps,
} from "@xyflow/react";
import "@xyflow/react/dist/style.css";
import clsx from "clsx";
import { AlertTriangle, CircleAlert, LayoutGrid, PanelLeftClose, PanelLeftOpen, Plus, Search, X } from "lucide-react";
import { memo, useCallback, useEffect, useMemo, useRef, useState, createContext, useContext } from "react";
import type { NodeType, Workflow } from "@/lib/automation/api";
import {
  autoLayout,
  connect,
  connectionToEdge,
  disconnect,
  filterNodeTypes,
  groupsOf,
  indexTypes,
  insertOnEdge,
  makeNode,
  removeNode,
  setPositions,
  statusTone,
  toFlowEdges,
  toFlowNodes,
  type FlowNodeData,
  type IssueIndex,
  type NodeOverlay,
} from "@/lib/automation/graph";
import { groupColor, NodeIcon, TONE_CLASS, inputCls } from "./parts";

/* The workflow canvas: custom step nodes with one handle per output (plus an error port), snapping, minimap,
   a searchable palette (click or drag to add), "+" on an edge to insert a step, auto layout, run overlays and
   validation badges. The workflow object is the single source of truth; positions are written on drag stop. */

interface CanvasCtx {
  onInsert: (edgeId: string) => void;
  onRemoveEdge: (edgeId: string) => void;
  readOnly: boolean;
}
const Ctx = createContext<CanvasCtx>({ onInsert: () => {}, onRemoveEdge: () => {}, readOnly: false });

type StepNodeT = Node<FlowNodeData, "step">;

const StepNode = memo(function StepNode({ data, selected }: NodeProps<StepNodeT>) {
  const { node, nt, ports, level, issueCount, overlay, account } = data;
  const color = groupColor(nt?.group ?? "");
  const tone = overlay ? statusTone(overlay.status) : null;
  const multi = ports.length > 1;
  return (
    <div
      data-testid={`node-${node.id}`}
      data-status={overlay?.status}
      className={clsx(
        "relative w-[220px] rounded-[14px] bg-[var(--glass-pop)] text-fg shadow-[0_6px_18px_-8px_rgb(0_0_0/0.6)] backdrop-blur-md transition-shadow",
        node.disabled && "opacity-50",
        selected ? "shadow-[0_0_0_1.5px_var(--accent),0_6px_18px_-8px_rgb(0_0_0/0.6)]" : "shadow-[inset_0_0_0_.5px_var(--edge),0_6px_18px_-8px_rgb(0_0_0/0.6)]",
        tone === "ok" && "!shadow-[0_0_0_1.5px_var(--ok),0_6px_18px_-8px_rgb(0_0_0/0.6)]",
        tone === "danger" && "!shadow-[0_0_0_1.5px_var(--danger),0_6px_18px_-8px_rgb(0_0_0/0.6)]",
        tone === "run" && "!shadow-[0_0_0_1.5px_oklch(0.76_0.12_235),0_6px_18px_-8px_rgb(0_0_0/0.6)]",
      )}
    >
      {!nt?.trigger && <Handle type="target" position={Position.Left} id="in" className="!size-2.5 !border-[1.5px] !border-[var(--glass-pop)] !bg-[var(--fg-2)]" />}
      <div className="flex items-center gap-2.5 px-3 py-2.5">
        <span className="grid size-8 shrink-0 place-items-center rounded-[10px] text-[oklch(0.2_0.02_250)]" style={{ background: color }}>
          <NodeIcon icon={nt?.icon} size={16} />
        </span>
        <div className="min-w-0 flex-1">
          <div className="truncate text-[13px] leading-tight font-semibold">{node.name}</div>
          <div className="truncate text-[11px] leading-tight text-fg-2">{account ?? nt?.name ?? node.type}</div>
        </div>
        {level && (
          <span
            title={`${issueCount} issue${issueCount === 1 ? "" : "s"}`}
            data-testid={`issue-${node.id}`}
            className={clsx("grid size-5 shrink-0 place-items-center rounded-full", level === "error" ? TONE_CLASS.danger : level === "incomplete" ? TONE_CLASS.warn : TONE_CLASS.muted)}
          >
            {level === "error" ? <CircleAlert size={12} /> : <AlertTriangle size={12} />}
          </span>
        )}
      </div>
      {overlay && (
        <div className="flex items-center gap-1.5 px-3 pb-2 text-[11px]">
          <span className={clsx("rounded-full px-1.5 py-px capitalize", TONE_CLASS[tone ?? "muted"])}>{overlay.status}</span>
          {overlay.count !== null && <span className="text-fg-2">{overlay.count} item{overlay.count === 1 ? "" : "s"}</span>}
          {overlay.attempts && overlay.attempts > 1 ? <span className="text-fg-3">x{overlay.attempts}</span> : null}
        </div>
      )}
      {multi ? (
        <div className="border-t border-[var(--edge)] py-1">
          {ports.map((p) => (
            <div key={p.handle} className="relative flex h-[22px] items-center justify-end pr-4 text-[11px] text-fg-2">
              <span className={p.port === "error" ? "text-[var(--danger)]" : undefined}>{p.label}</span>
              <Handle
                type="source"
                position={Position.Right}
                id={p.handle}
                className={clsx("!size-2.5 !border-[1.5px] !border-[var(--glass-pop)]", p.port === "error" ? "!bg-[var(--danger)]" : "!bg-[var(--accent)]")}
              />
            </div>
          ))}
        </div>
      ) : (
        ports[0] && <Handle type="source" position={Position.Right} id={ports[0].handle} className="!size-2.5 !border-[1.5px] !border-[var(--glass-pop)] !bg-[var(--accent)]" />
      )}
    </div>
  );
});

function InsertEdge({ id, sourceX, sourceY, targetX, targetY, sourcePosition, targetPosition, label, style, markerEnd, selected, data }: EdgeProps) {
  const { onInsert, onRemoveEdge, readOnly } = useContext(Ctx);
  const [path, lx, ly] = getBezierPath({ sourceX, sourceY, targetX, targetY, sourcePosition, targetPosition });
  const isError = (data as { port?: unknown } | undefined)?.port === "error";
  return (
    <>
      <BaseEdge id={id} path={path} markerEnd={markerEnd} style={{ strokeWidth: selected ? 2.5 : 1.75, ...(isError ? { strokeDasharray: "5 4" } : null), ...style }} />
      <EdgeLabelRenderer>
        <div className="nodrag nopan absolute flex items-center gap-1" style={{ transform: `translate(-50%, -50%) translate(${lx}px, ${ly}px)`, pointerEvents: "all" }}>
          {label ? <span className="rounded-full bg-[var(--glass-pop)] px-1.5 py-px text-[10.5px] text-fg-2 shadow-[inset_0_0_0_.5px_var(--edge)]">{label}</span> : null}
          {!readOnly && (
            <>
              <button
                aria-label="Insert a step here"
                title="Insert a step here"
                data-testid={`insert-${id}`}
                onClick={() => onInsert(id)}
                className="grid size-[18px] place-items-center rounded-full bg-[var(--glass-pop)] text-fg-2 opacity-70 shadow-[inset_0_0_0_.5px_var(--edge)] hover:text-fg hover:opacity-100"
              >
                <Plus size={11} />
              </button>
              {selected && (
                <button
                  aria-label="Delete connection"
                  title="Delete connection"
                  data-testid={`delete-${id}`}
                  onClick={() => onRemoveEdge(id)}
                  className="grid size-[18px] place-items-center rounded-full bg-[var(--glass-pop)] text-[var(--danger)] shadow-[inset_0_0_0_.5px_var(--edge)]"
                >
                  <X size={11} />
                </button>
              )}
            </>
          )}
        </div>
      </EdgeLabelRenderer>
    </>
  );
}

const nodeTypes = { step: StepNode };
const edgeTypes = { insert: InsertEdge };

/* ── palette ──────────────────────────────────────────────────────────────── */

function Palette({ types, mode, onPick, onClose }: { types: NodeType[]; mode: "add" | "insert"; onPick: (t: NodeType) => void; onClose: () => void }) {
  const [q, setQ] = useState("");
  const [group, setGroup] = useState("all");
  const groups = useMemo(() => groupsOf(types), [types]);
  const shown = useMemo(() => filterNodeTypes(types, q, group), [types, q, group]);
  const byGroup = useMemo(() => {
    const m = new Map<string, NodeType[]>();
    for (const t of shown) m.set(t.group, [...(m.get(t.group) ?? []), t]);
    return groups.filter((g) => m.has(g)).map((g) => [g, m.get(g)!] as const);
  }, [shown, groups]);
  return (
    <div className="flex w-[250px] shrink-0 flex-col bg-[var(--glass-sidebar)] shadow-[inset_-.5px_0_0_var(--edge)]" data-testid="palette">
      <div className="flex items-center gap-1 px-2.5 pt-2.5">
        <div className="relative min-w-0 flex-1">
          <Search size={13} className="pointer-events-none absolute top-[9px] left-2.5 text-fg-3" />
          <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search nodes" aria-label="Search nodes" className={clsx(inputCls, "pl-7")} autoFocus={mode === "insert"} />
        </div>
        <button onClick={onClose} aria-label="Hide palette" className="grid size-7 shrink-0 place-items-center rounded-full text-fg-2 hover:bg-[var(--glass-control)]">
          <PanelLeftClose size={15} />
        </button>
      </div>
      {mode === "insert" && <p className="px-3 pt-2 text-[11.5px] text-[var(--accent-text)]">Pick a node to insert on the connection.</p>}
      <div className="flex flex-wrap gap-1 px-2.5 py-2">
        {["all", ...groups].map((g) => (
          <button
            key={g}
            onClick={() => setGroup(g)}
            aria-pressed={group === g}
            className={clsx("h-6 rounded-full px-2 text-[11px] font-medium", group === g ? "bg-[var(--accent-soft)] text-[var(--accent-text)]" : "bg-[var(--glass-control)] text-fg-2 hover:text-fg")}
          >
            {g === "all" ? "All" : g}
          </button>
        ))}
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto px-1.5 pb-3">
        {byGroup.length === 0 && <p className="px-2 py-3 text-[12px] text-fg-3">No node matches.</p>}
        {byGroup.map(([g, list]) => (
          <div key={g} className="mb-1.5">
            <div className="px-2 py-1 text-[10.5px] font-semibold tracking-wide text-fg-3 uppercase">{g}</div>
            {list.map((t) => (
              <button
                key={t.type}
                draggable
                data-testid={`palette-${t.type}`}
                onDragStart={(e) => {
                  e.dataTransfer.setData("application/lumia-node", t.type);
                  e.dataTransfer.effectAllowed = "copy";
                }}
                onClick={() => onPick(t)}
                title={t.description}
                className="flex w-full items-center gap-2 rounded-[10px] px-2 py-1.5 text-left hover:bg-[var(--glass-control)]"
              >
                <span className="grid size-6 shrink-0 place-items-center rounded-[7px] text-[oklch(0.2_0.02_250)]" style={{ background: groupColor(t.group) }}>
                  <NodeIcon icon={t.icon} size={13} />
                </span>
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-[12.5px] leading-tight font-medium">{t.name}</span>
                  <span className="block truncate text-[10.5px] leading-tight text-fg-3">{t.description}</span>
                </span>
              </button>
            ))}
          </div>
        ))}
      </div>
    </div>
  );
}

/* ── canvas ───────────────────────────────────────────────────────────────── */

export interface CanvasProps {
  wf: Workflow;
  types: NodeType[];
  issues: IssueIndex;
  overlay: Record<string, NodeOverlay>;
  selected: string | null;
  readOnly?: boolean;
  onSelect: (id: string | null) => void;
  onChange: (wf: Workflow) => void;
  onNotice: (msg: string) => void;
}

function Inner({ wf, types, issues, overlay, selected, readOnly = false, onSelect, onChange, onNotice }: CanvasProps) {
  const byType = useMemo(() => indexTypes(types), [types]);
  const rf = useReactFlow();
  const wrap = useRef<HTMLDivElement>(null);
  const [nodes, setNodes] = useState<StepNodeT[]>([]);
  const [palette, setPalette] = useState(true);
  const [insertEdge, setInsertEdge] = useState<string | null>(null);
  const wfRef = useRef(wf);
  useEffect(() => {
    wfRef.current = wf;
  }, [wf]);

  const flowNodes = useMemo(() => toFlowNodes(wf, byType, issues, overlay, selected) as StepNodeT[], [wf, byType, issues, overlay, selected]);
  // keep xyflow's measured size and any drag in progress; take everything else from the workflow
  // (state adjusted during render, keyed on the derived list, instead of in an effect)
  const [synced, setSynced] = useState<StepNodeT[] | null>(null);
  if (synced !== flowNodes) {
    setSynced(flowNodes);
    const old = new Map(nodes.map((n) => [n.id, n]));
    setNodes(
      flowNodes.map((f) => {
        const p = old.get(f.id);
        return p ? { ...p, position: p.dragging ? p.position : f.position, data: f.data, selected: f.selected } : f;
      }),
    );
  }

  const edges = useMemo(
    () =>
      toFlowEdges(wf, byType).map((e): Edge => {
        const st = overlay[e.source]?.status;
        const stroke = e.data.port === "error" ? "var(--danger)" : st === "success" ? "var(--ok)" : "var(--fg-3)";
        return { ...e, type: "insert", style: { stroke }, markerEnd: { type: MarkerType.ArrowClosed, color: stroke, width: 16, height: 16 } };
      }),
    [wf, byType, overlay],
  );

  const onNodesChange = useCallback<OnNodesChange<StepNodeT>>((changes) => setNodes((ns) => changes.applyTo(ns)), []);

  const place = useCallback(
    (t: NodeType, at?: { x: number; y: number }): void => {
      const cur = wfRef.current;
      let pos = at;
      if (!pos) {
        const b = wrap.current?.getBoundingClientRect();
        const c = b ? rf.screenToFlowPosition({ x: b.left + b.width / 2, y: b.top + b.height / 2 }) : { x: 0, y: 0 };
        pos = { x: c.x - 110 + (cur.nodes.length % 5) * 24, y: c.y - 38 + (cur.nodes.length % 5) * 24 };
      }
      const node = makeNode(cur, t, pos);
      onChange({ ...cur, nodes: [...cur.nodes, node] });
      onSelect(node.id);
    },
    [rf, onChange, onSelect],
  );

  const pick = (t: NodeType) => {
    if (readOnly) return;
    if (insertEdge) {
      const cur = wfRef.current;
      const e = toFlowEdges(cur, byType).find((x) => x.id === insertEdge);
      const a = e && cur.nodes.find((n) => n.id === e.source);
      const b = e && cur.nodes.find((n) => n.id === e.target);
      const node = makeNode(cur, t, a && b && a.position && b.position ? { x: (a.position.x + b.position.x) / 2, y: (a.position.y + b.position.y) / 2 + 60 } : undefined);
      if (t.trigger) onNotice("A trigger starts the workflow, so it cannot go in the middle.");
      else {
        onChange(insertOnEdge(cur, insertEdge, node));
        onSelect(node.id);
      }
      setInsertEdge(null);
      return;
    }
    place(t);
  };

  const onConnect = (c: Connection) => {
    const e = connectionToEdge(c);
    if (!e) return;
    const r = connect(wfRef.current, byType, e.from, e.to, e.port);
    if (r.ok) onChange(r.wf);
    else onNotice(r.reason);
  };

  const layout = () => {
    const cur = wfRef.current;
    onChange(setPositions(cur, autoLayout(cur.nodes, cur.edges)));
    requestAnimationFrame(() => void rf.fitView({ padding: 0.2, duration: 250 }));
  };

  const ctx = useMemo<CanvasCtx>(
    () => ({
      readOnly,
      onInsert: (id) => {
        setInsertEdge(id);
        setPalette(true);
      },
      onRemoveEdge: (id) => onChange(disconnect(wfRef.current, id)),
    }),
    [readOnly, onChange],
  );

  const fitted = useRef(false);
  useEffect(() => {
    if (nodes.length && !fitted.current && nodes.every((n) => n.measured)) {
      fitted.current = true;
      void rf.fitView({ padding: 0.2 });
    }
  }, [nodes, rf]);

  return (
    <Ctx.Provider value={ctx}>
      <div className="flex h-full min-h-0">
        {palette && !readOnly ? (
          <Palette types={types} mode={insertEdge ? "insert" : "add"} onPick={pick} onClose={() => (setPalette(false), setInsertEdge(null))} />
        ) : null}
        <div
          ref={wrap}
          className="relative min-w-0 flex-1"
          onDragOver={(e) => {
            if (e.dataTransfer.types.includes("application/lumia-node")) {
              e.preventDefault();
              e.dataTransfer.dropEffect = "copy";
            }
          }}
          onDrop={(e) => {
            const type = e.dataTransfer.getData("application/lumia-node");
            const t = byType[type];
            if (!t || readOnly) return;
            e.preventDefault();
            const p = rf.screenToFlowPosition({ x: e.clientX, y: e.clientY });
            place(t, { x: p.x - 110, y: p.y - 30 });
          }}
        >
          <ReactFlow
            nodes={nodes}
            edges={edges}
            nodeTypes={nodeTypes}
            edgeTypes={edgeTypes}
            onNodesChange={onNodesChange}
            onNodeClick={(_, n) => onSelect(n.id)}
            onPaneClick={() => {
              onSelect(null);
              setInsertEdge(null);
            }}
            onNodeDragStop={(_, __, dragged) => {
              const pos: Record<string, { x: number; y: number }> = {};
              for (const n of dragged) pos[n.id] = n.position;
              onChange(setPositions(wfRef.current, pos));
            }}
            onConnect={onConnect}
            onNodesDelete={(del) => {
              let cur = wfRef.current;
              for (const n of del) cur = removeNode(cur, n.id);
              onChange(cur);
              onSelect(null);
            }}
            onEdgesDelete={(del) => {
              let cur = wfRef.current;
              for (const e of del) cur = disconnect(cur, e.id);
              if (cur !== wfRef.current) onChange(cur);
            }}
            nodesDraggable={!readOnly}
            nodesConnectable={!readOnly}
            elementsSelectable
            deleteKeyCode={readOnly ? null : ["Backspace", "Delete"]}
            snapToGrid
            snapGrid={[16, 16]}
            minZoom={0.2}
            maxZoom={1.8}
            fitView
            fitViewOptions={{ padding: 0.2 }}
            proOptions={{ hideAttribution: true }}
            style={{ "--xy-background-color": "transparent" } as React.CSSProperties}
          >
            <Background gap={16} size={1} />
            <Controls position="bottom-left" showInteractive={false} />
            <MiniMap pannable zoomable position="bottom-right" nodeColor={(n) => groupColor(((n.data as FlowNodeData).nt?.group) ?? "")} maskColor="rgb(0 0 0 / 0.35)" style={{ background: "var(--glass-pop)" }} />
          </ReactFlow>
          <div className="pointer-events-none absolute top-2.5 left-2.5 z-10 flex gap-1.5">
            {!palette && !readOnly && (
              <button onClick={() => setPalette(true)} className="control pointer-events-auto inline-flex h-8 items-center gap-1.5 rounded-full px-3 text-[12.5px] font-medium" aria-label="Show node palette">
                <PanelLeftOpen size={14} /> Nodes
              </button>
            )}
            {!readOnly && (
              <button onClick={layout} className="control pointer-events-auto inline-flex h-8 items-center gap-1.5 rounded-full px-3 text-[12.5px] font-medium" data-testid="auto-layout">
                <LayoutGrid size={14} /> Auto-layout
              </button>
            )}
          </div>
        </div>
      </div>
    </Ctx.Provider>
  );
}

export default function Canvas(props: CanvasProps) {
  return (
    <ReactFlowProvider>
      <Inner {...props} />
    </ReactFlowProvider>
  );
}
