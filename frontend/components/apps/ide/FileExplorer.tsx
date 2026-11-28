"use client";

import clsx from "clsx";
import { ChevronRight, Eye, EyeOff, FilePlus, FolderPlus, LoaderCircle, RefreshCw, TriangleAlert } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState, type DragEvent, type KeyboardEvent, type MouseEvent } from "react";
import { FileIcon } from "./fileIcons";
import { describeError, ideApi } from "./ideApi";
import { basename, dirname, joinPath, type Emitter, type IDEEvent, type TreeEntry } from "./types";

interface DirState {
  entries: TreeEntry[];
  status: "loading" | "ready" | "error";
  error?: string;
}

type Editing = { kind: "rename"; path: string } | { kind: "new-file" | "new-folder"; parent: string } | null;

interface Row {
  entry: TreeEntry;
  depth: number;
}

interface MenuState {
  x: number;
  y: number;
  target: TreeEntry | null;
}

export interface FileExplorerProps {
  projectId: string;
  bus: Emitter<IDEEvent>;
  activePath: string | null;
  onOpen: (path: string) => void;
  onDeleted: (path: string, type: "file" | "dir") => void;
  onRenamed: (oldPath: string, newPath: string) => void;
}

function IconBtn({ label, onClick, children, disabled }: { label: string; onClick: () => void; children: React.ReactNode; disabled?: boolean }) {
  return (
    <button
      aria-label={label}
      title={label}
      disabled={disabled}
      onClick={onClick}
      className="grid size-7 place-items-center rounded-lg text-fg-2 transition-colors hover:bg-[var(--glass-control-hover)] hover:text-fg disabled:opacity-40"
    >
      {children}
    </button>
  );
}

export default function FileExplorer({ projectId, bus, activePath, onOpen, onDeleted, onRenamed }: FileExplorerProps) {
  const [dirs, setDirs] = useState<Record<string, DirState>>({});
  const [expanded, setExpanded] = useState<Set<string>>(() => new Set([""]));
  const [selected, setSelected] = useState<string | null>(null);
  const [editing, setEditing] = useState<Editing>(null);
  const [showIgnored, setShowIgnored] = useState(false);
  const [highlight, setHighlight] = useState<Set<string>>(() => new Set());
  const [menu, setMenu] = useState<MenuState | null>(null);
  const [confirm, setConfirm] = useState<TreeEntry | null>(null);
  const [dropTarget, setDropTarget] = useState<string | null>(null);
  const [opError, setOpError] = useState<string | null>(null);
  const containerRef = useRef<HTMLDivElement>(null);
  const loaded = useRef<Set<string>>(new Set());
  const timers = useRef<Map<string, ReturnType<typeof setTimeout>>>(new Map());
  const showIgnoredRef = useRef(showIgnored);
  const expandedRef = useRef(expanded);
  useEffect(() => {
    showIgnoredRef.current = showIgnored;
    expandedRef.current = expanded;
  }, [showIgnored, expanded]);

  const loadDir = useCallback(
    async (path: string, quiet = false) => {
      if (!quiet) setDirs((d) => ({ ...d, [path]: { entries: d[path]?.entries ?? [], status: "loading" } }));
      try {
        const res = await ideApi.tree(projectId, path, showIgnoredRef.current);
        loaded.current.add(path);
        setDirs((d) => ({ ...d, [path]: { entries: res.entries, status: "ready" } }));
      } catch (e) {
        setDirs((d) => ({ ...d, [path]: { entries: d[path]?.entries ?? [], status: "error", error: describeError(e).message } }));
      }
    },
    [projectId],
  );

  /** Reload every directory that is currently open. */
  const refreshAll = useCallback(() => {
    for (const p of expandedRef.current) void loadDir(p, true);
  }, [loadDir]);

  // Initial load (and reload when the ignored filter flips).
  useEffect(() => {
    loaded.current = new Set();
    void loadDir("");
    for (const p of expandedRef.current) if (p) void loadDir(p, true);
  }, [loadDir, showIgnored]);

  const flash = useCallback((path: string) => {
    setHighlight((h) => new Set(h).add(path));
    clearTimeout(timers.current.get(`h:${path}`));
    timers.current.set(
      `h:${path}`,
      setTimeout(() => {
        setHighlight((h) => {
          const n = new Set(h);
          n.delete(path);
          return n;
        });
      }, 1600),
    );
  }, []);

  // Live changes from the sandbox WebSocket and the agent's session events.
  useEffect(() => {
    const debounced = (key: string, fn: () => void) => {
      clearTimeout(timers.current.get(key));
      timers.current.set(key, setTimeout(fn, 250));
    };
    return bus.subscribe((e) => {
      if (e.type === "fs_changed") debounced("all", refreshAll);
      else if (e.type === "file_changed") {
        debounced(`d:${dirname(e.path)}`, () => void loadDir(dirname(e.path), true));
        // A new file may live in a folder that is not open yet: make the path visible.
        flash(e.path);
      } else if (e.type === "file_deleted") debounced(`d:${dirname(e.path)}`, () => void loadDir(dirname(e.path), true));
      else if (e.type === "file_renamed") {
        debounced("all", refreshAll);
        flash(e.path);
      }
    });
  }, [bus, flash, loadDir, refreshAll]);

  useEffect(() => {
    const t = timers.current;
    return () => t.forEach((x) => clearTimeout(x));
  }, []);

  const toggle = useCallback(
    (path: string, open?: boolean) => {
      setExpanded((prev) => {
        const next = new Set(prev);
        const want = open ?? !next.has(path);
        if (want) {
          next.add(path);
          if (!loaded.current.has(path)) void loadDir(path);
        } else next.delete(path);
        return next;
      });
    },
    [loadDir],
  );

  const rows = useMemo<Row[]>(() => {
    const out: Row[] = [];
    const walk = (dir: string, depth: number) => {
      for (const entry of dirs[dir]?.entries ?? []) {
        out.push({ entry, depth });
        if (entry.type === "dir" && expanded.has(entry.path)) walk(entry.path, depth + 1);
      }
    };
    walk("", 0);
    return out;
  }, [dirs, expanded]);

  const focusRow = (path: string) => {
    setSelected(path);
    requestAnimationFrame(() => containerRef.current?.querySelector<HTMLElement>(`[data-path="${CSS.escape(path)}"]`)?.focus());
  };

  const fail = (e: unknown) => setOpError(describeError(e).message);

  const commitEdit = async (value: string) => {
    const name = value.trim();
    const cur = editing;
    setEditing(null);
    if (!cur || !name) return;
    if (name.includes("/")) return setOpError("Names cannot contain a slash.");
    setOpError(null);
    try {
      if (cur.kind === "rename") {
        const to = joinPath(dirname(cur.path), name);
        if (to === cur.path) return;
        await ideApi.fs(projectId, "rename", cur.path, to);
        onRenamed(cur.path, to);
        await loadDir(dirname(cur.path), true);
      } else if (cur.kind === "new-file") {
        const path = joinPath(cur.parent, name);
        await ideApi.write(projectId, path, "");
        await loadDir(cur.parent, true);
        setSelected(path);
        onOpen(path);
      } else {
        const path = joinPath(cur.parent, name);
        await ideApi.fs(projectId, "mkdir", path);
        await loadDir(cur.parent, true);
        toggle(path, true);
        setSelected(path);
      }
    } catch (e) {
      fail(e);
    }
  };

  const startNew = (kind: "new-file" | "new-folder", target: TreeEntry | null) => {
    const parent = target ? (target.type === "dir" ? target.path : dirname(target.path)) : "";
    if (parent) toggle(parent, true);
    setMenu(null);
    setEditing({ kind, parent });
  };

  const doDelete = async (entry: TreeEntry) => {
    setConfirm(null);
    setOpError(null);
    try {
      await ideApi.fs(projectId, "delete", entry.path);
      onDeleted(entry.path, entry.type);
      await loadDir(dirname(entry.path), true);
    } catch (e) {
      fail(e);
    }
  };

  const move = async (from: string, intoDir: string) => {
    setDropTarget(null);
    const to = joinPath(intoDir, basename(from));
    if (to === from || intoDir === from || intoDir.startsWith(`${from}/`) || dirname(from) === intoDir) return;
    setOpError(null);
    try {
      await ideApi.fs(projectId, "rename", from, to);
      onRenamed(from, to);
      await Promise.all([loadDir(dirname(from), true), loadDir(intoDir, true)]);
      toggle(intoDir, true);
    } catch (e) {
      fail(e);
    }
  };

  const onKey = (e: KeyboardEvent<HTMLDivElement>) => {
    if (editing) return;
    const idx = rows.findIndex((r) => r.entry.path === selected);
    const row = rows[idx];
    const go = (i: number) => rows[i] && focusRow(rows[i].entry.path);
    switch (e.key) {
      case "ArrowDown":
        e.preventDefault();
        go(Math.min(rows.length - 1, idx + 1));
        break;
      case "ArrowUp":
        e.preventDefault();
        go(Math.max(0, idx - 1));
        break;
      case "ArrowRight":
        if (row?.entry.type === "dir") {
          e.preventDefault();
          if (!expanded.has(row.entry.path)) toggle(row.entry.path, true);
          else go(idx + 1);
        }
        break;
      case "ArrowLeft":
        if (row) {
          e.preventDefault();
          if (row.entry.type === "dir" && expanded.has(row.entry.path)) toggle(row.entry.path, false);
          else if (dirname(row.entry.path)) focusRow(dirname(row.entry.path));
        }
        break;
      case "Enter":
        if (row) {
          e.preventDefault();
          if (row.entry.type === "dir") toggle(row.entry.path);
          else onOpen(row.entry.path);
        }
        break;
      case "F2":
        if (row) {
          e.preventDefault();
          setEditing({ kind: "rename", path: row.entry.path });
        }
        break;
      case "Delete":
      case "Backspace":
        if (row && e.key === "Delete") {
          e.preventDefault();
          setConfirm(row.entry);
        }
        break;
    }
  };

  const openMenu = (e: MouseEvent, target: TreeEntry | null) => {
    e.preventDefault();
    e.stopPropagation();
    const box = containerRef.current?.getBoundingClientRect();
    if (!box) return;
    if (target) setSelected(target.path);
    setMenu({ x: Math.min(e.clientX - box.left, Math.max(0, box.width - 176)), y: Math.min(e.clientY - box.top, Math.max(0, box.height - 190)), target });
  };

  useEffect(() => {
    if (!menu) return;
    const close = () => setMenu(null);
    window.addEventListener("pointerdown", close);
    window.addEventListener("keydown", close);
    return () => {
      window.removeEventListener("pointerdown", close);
      window.removeEventListener("keydown", close);
    };
  }, [menu]);

  const root = dirs[""];

  const nameInput = (initial: string, depth: number, kind: "file" | "dir") => (
    <div className="flex h-[26px] items-center gap-1.5" style={{ paddingLeft: depth * 12 + 8 }}>
      <span className="w-4" />
      <FileIcon path={initial || (kind === "dir" ? "folder" : "file.txt")} type={kind} size={16} />
      <input
        autoFocus
        defaultValue={initial}
        aria-label={initial ? "Rename" : "Name"}
        onFocus={(e) => e.currentTarget.setSelectionRange(0, initial.includes(".") ? initial.lastIndexOf(".") : initial.length)}
        onKeyDown={(e) => {
          e.stopPropagation();
          if (e.key === "Enter") void commitEdit(e.currentTarget.value);
          if (e.key === "Escape") setEditing(null);
        }}
        onBlur={() => setEditing(null)}
        className="mr-2 h-[22px] min-w-0 flex-1 rounded-md bg-[var(--glass-selected)] px-1.5 text-[12.5px] outline-2 outline-offset-0 outline-[var(--ring)]"
      />
    </div>
  );

  const newRow = (parent: string, depth: number) =>
    editing && editing.kind !== "rename" && editing.parent === parent ? (
      <div key="__new">{nameInput("", depth, editing.kind === "new-folder" ? "dir" : "file")}</div>
    ) : null;

  return (
    <div ref={containerRef} className="relative flex h-full min-h-0 flex-col">
      <div className="flex h-9 shrink-0 items-center justify-between pr-1.5 pl-3">
        <span className="text-[12px] font-semibold text-fg-2">Explorer</span>
        <div className="flex items-center">
          <IconBtn label="New file" onClick={() => startNew("new-file", rows.find((r) => r.entry.path === selected)?.entry ?? null)}>
            <FilePlus size={14} strokeWidth={1.75} />
          </IconBtn>
          <IconBtn label="New folder" onClick={() => startNew("new-folder", rows.find((r) => r.entry.path === selected)?.entry ?? null)}>
            <FolderPlus size={14} strokeWidth={1.75} />
          </IconBtn>
          <IconBtn label="Refresh" onClick={refreshAll}>
            <RefreshCw size={13} strokeWidth={1.75} />
          </IconBtn>
          <IconBtn label={showIgnored ? "Hide ignored files" : "Show ignored files"} onClick={() => setShowIgnored((s) => !s)}>
            {showIgnored ? <Eye size={14} strokeWidth={1.75} /> : <EyeOff size={14} strokeWidth={1.75} />}
          </IconBtn>
        </div>
      </div>

      {opError && (
        <div role="alert" className="mx-2 mb-1 flex items-start gap-1.5 rounded-lg bg-[var(--glass-control)] px-2 py-1.5 text-[12px] text-danger">
          <TriangleAlert size={13} className="mt-0.5 shrink-0" />
          <span className="min-w-0 flex-1">{opError}</span>
          <button onClick={() => setOpError(null)} className="text-fg-2 hover:text-fg" aria-label="Dismiss">
            ×
          </button>
        </div>
      )}

      <div
        role="tree"
        aria-label="Project files"
        className="min-h-0 flex-1 overflow-y-auto pb-2 outline-none"
        onKeyDown={onKey}
        onContextMenu={(e) => openMenu(e, null)}
        onDragOver={(e) => {
          if (e.dataTransfer.types.includes("text/lumia-path")) {
            e.preventDefault();
            setDropTarget("");
          }
        }}
        onDragLeave={() => setDropTarget(null)}
        onDrop={(e) => {
          const from = e.dataTransfer.getData("text/lumia-path");
          if (from) {
            e.preventDefault();
            void move(from, "");
          }
        }}
      >
        {!root || (root.status === "loading" && root.entries.length === 0) ? (
          <div className="space-y-1.5 px-3 pt-2" role="status" aria-label="Loading files">
            {[70, 52, 84, 60, 46].map((w, i) => (
              <div key={i} className="h-[18px] animate-pulse rounded-md bg-[var(--glass-control)]" style={{ width: `${w}%` }} />
            ))}
            <p className="pt-2 text-[12px] text-fg-2">Starting the sandbox…</p>
          </div>
        ) : root.status === "error" && root.entries.length === 0 ? (
          <div className="px-3 pt-3 text-[12.5px]" role="alert">
            <p className="text-danger">{root.error}</p>
            <button onClick={() => void loadDir("")} className="control mt-2.5 flex items-center gap-1.5 rounded-full px-3 py-1 text-[12px] font-medium">
              <RefreshCw size={12} /> Retry
            </button>
          </div>
        ) : (
          <>
            {newRow("", 0)}
            {rows.length === 0 && !editing && <p className="px-3 pt-2 text-[12.5px] text-fg-2">This project is empty. Create a file, or ask the agent.</p>}
            {rows.map(({ entry, depth }) => {
              const isDir = entry.type === "dir";
              const isOpen = isDir && expanded.has(entry.path);
              const isSel = selected === entry.path;
              const renaming = editing?.kind === "rename" && editing.path === entry.path;
              return (
                <div key={entry.path}>
                  {renaming ? (
                    nameInput(entry.name, depth, entry.type)
                  ) : (
                    <div
                      role="treeitem"
                      aria-level={depth + 1}
                      aria-expanded={isDir ? isOpen : undefined}
                      aria-selected={isSel}
                      data-path={entry.path}
                      tabIndex={isSel || (!selected && rows[0]?.entry.path === entry.path) ? 0 : -1}
                      draggable
                      onDragStart={(e: DragEvent) => {
                        e.dataTransfer.setData("text/lumia-path", entry.path);
                        e.dataTransfer.effectAllowed = "move";
                      }}
                      onDragOver={(e) => {
                        if (isDir && e.dataTransfer.types.includes("text/lumia-path")) {
                          e.preventDefault();
                          e.stopPropagation();
                          setDropTarget(entry.path);
                        }
                      }}
                      onDrop={(e) => {
                        const from = e.dataTransfer.getData("text/lumia-path");
                        if (isDir && from) {
                          e.preventDefault();
                          e.stopPropagation();
                          void move(from, entry.path);
                        }
                      }}
                      onClick={() => {
                        setSelected(entry.path);
                        if (isDir) toggle(entry.path);
                        else onOpen(entry.path);
                      }}
                      onContextMenu={(e) => openMenu(e, entry)}
                      className={clsx(
                        "mx-1.5 flex h-[26px] cursor-default items-center gap-1.5 rounded-lg pr-2 text-[12.5px] transition-[background-color] duration-[1400ms] outline-offset-[-2px]",
                        isSel ? "bg-[var(--glass-selected)] !duration-100" : "hover:bg-[var(--glass-control)] !duration-100",
                        dropTarget === entry.path && "bg-[var(--accent-soft)]",
                        activePath === entry.path && !isSel && "bg-[var(--glass-control)]",
                      )}
                      style={{ paddingLeft: depth * 12 + 4, backgroundColor: highlight.has(entry.path) ? "var(--accent-sel)" : undefined }}
                    >
                      <span className="grid w-4 place-items-center text-fg-2">
                        {isDir && <ChevronRight size={13} strokeWidth={2} className={clsx("transition-transform duration-150", isOpen && "rotate-90")} />}
                      </span>
                      <FileIcon path={entry.path} type={entry.type} open={isOpen} />
                      <span className={clsx("min-w-0 flex-1 truncate", activePath === entry.path && "font-semibold")}>{entry.name}</span>
                      {isDir && isOpen && dirs[entry.path]?.status === "loading" && <LoaderCircle size={12} className="animate-spin text-fg-2" />}
                    </div>
                  )}
                  {isOpen && dirs[entry.path]?.status === "error" && (
                    <p className="py-1 text-[12px] text-danger" style={{ paddingLeft: (depth + 1) * 12 + 28 }}>
                      {dirs[entry.path].error}
                    </p>
                  )}
                  {isOpen && newRow(entry.path, depth + 1)}
                </div>
              );
            })}
          </>
        )}
      </div>

      {confirm && (
        <div role="alertdialog" aria-label="Confirm delete" className="m-2 rounded-[14px] bg-[var(--glass-control)] p-2.5 text-[12.5px] shadow-[inset_0_0_0_.5px_var(--edge)]">
          <p>
            Delete <span className="font-semibold">{confirm.name}</span>
            {confirm.type === "dir" ? " and everything in it" : ""}?
          </p>
          <div className="mt-2 flex gap-2">
            <button autoFocus onClick={() => void doDelete(confirm)} className="rounded-full bg-danger px-3 py-1 text-[12px] font-semibold text-white">
              Delete
            </button>
            <button onClick={() => setConfirm(null)} className="control rounded-full px-3 py-1 text-[12px]">
              Cancel
            </button>
          </div>
        </div>
      )}

      {menu && (
        <div
          role="menu"
          onPointerDown={(e) => e.stopPropagation()}
          className="absolute z-30 w-44 rounded-[14px] bg-[var(--glass-pop)] p-1 text-[12.5px] shadow-[var(--shadow-pop),inset_0_0_0_.5px_var(--edge)] backdrop-blur-xl"
          style={{ left: menu.x, top: menu.y }}
        >
          {[
            { label: "New file", run: () => startNew("new-file", menu.target) },
            { label: "New folder", run: () => startNew("new-folder", menu.target) },
            ...(menu.target
              ? [
                  { label: "Rename", hint: "F2", run: () => (setMenu(null), setEditing({ kind: "rename", path: menu.target!.path })) },
                  { label: "Delete", hint: "Del", danger: true, run: () => (setMenu(null), setConfirm(menu.target)) },
                ]
              : []),
            { label: "Refresh", run: () => (setMenu(null), refreshAll()) },
          ].map((item) => (
            <button
              key={item.label}
              role="menuitem"
              onClick={item.run}
              className={clsx("flex h-7 w-full items-center justify-between rounded-lg px-2.5 text-left hover:bg-[var(--glass-selected)]", "danger" in item && item.danger && "text-danger")}
            >
              {item.label}
              {"hint" in item && <span className="text-fg-2">{item.hint}</span>}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
