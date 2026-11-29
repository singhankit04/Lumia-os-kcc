"use client";

import clsx from "clsx";
import { Download, Eye, FilePlus2, FileText, Pencil, Sparkles, Trash2 } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { Markdown } from "@/components/chat/Markdown";
import { sendAgentMessage, subscribeSessionEvents } from "@/hooks/useAgentSession";
import { api } from "@/lib/api";
import { onOpenProject, takePendingProject } from "@/lib/handoff";
import { WindowToolbar } from "../shared/ws";
import { EmptyState, ErrorRow, formatDate, Skeleton, WithAgent } from "./shared";

interface DocSummary {
  id: string;
  title: string;
  content: string;
  updated_at: number;
}
interface Doc extends DocSummary {
  created_at: number;
}

type SaveState = "saved" | "saving" | "error";

export default function DocsApp() {
  const [docs, setDocs] = useState<DocSummary[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [activeId, setActiveId] = useState<string | null>(null);
  const [title, setTitle] = useState("");
  const [content, setContent] = useState("");
  const [dirty, setDirty] = useState(false);
  const [save, setSave] = useState<SaveState>("saved");
  const [mode, setMode] = useState<"edit" | "preview">("edit");
  const [confirmDelete, setConfirmDelete] = useState(false);
  const openSeq = useRef(0);
  const dirtyRef = useRef(false);
  const activeRef = useRef<string | null>(null);

  useEffect(() => {
    dirtyRef.current = dirty;
    activeRef.current = activeId;
  }, [dirty, activeId]);

  const loadList = useCallback(async () => {
    try {
      setDocs(await api.get<DocSummary[]>("/api/documents"));
      setError(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not load documents");
    }
  }, []);

  const openDoc = useCallback(async (id: string) => {
    const seq = ++openSeq.current;
    try {
      const d = await api.get<Doc>(`/api/documents/${id}`);
      if (seq !== openSeq.current) return;
      setActiveId(id);
      setTitle(d.title);
      setContent(d.content);
      setDirty(false);
      setSave("saved");
      setConfirmDelete(false);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not open the document");
    }
  }, []);

  useEffect(() => {
    let live = true;
    api
      .get<DocSummary[]>("/api/documents")
      .then((l) => live && setDocs(l))
      .catch((e: unknown) => live && setError(e instanceof Error ? e.message : "Could not load documents"));
    return () => {
      live = false;
    };
  }, []);

  // Spotlight / unified search deep link: open one document (pending until this app mounted).
  useEffect(() => {
    const t = setTimeout(() => {
      const pending = takePendingProject("docs");
      if (pending) void openDoc(pending);
    }, 0);
    const off = onOpenProject("docs", (id) => void openDoc(id));
    return () => {
      clearTimeout(t);
      off();
    };
  }, [openDoc]);

  // The docs agent edits documents: refresh the list, and reload the open one if the person has no unsaved edits.
  useEffect(
    () =>
      subscribeSessionEvents("docs", null, (e) => {
        if (e.type !== "doc_changed") return;
        void loadList();
        const changed = (e as { doc_id?: string }).doc_id;
        if (changed && changed === activeRef.current && !dirtyRef.current) void openDoc(changed);
      }),
    [loadList, openDoc],
  );

  // Debounced autosave.
  useEffect(() => {
    if (!dirty || !activeId) return;
    const id = activeId;
    const t = setTimeout(async () => {
      setSave("saving");
      try {
        await api.patch(`/api/documents/${id}`, { title, content });
        if (activeRef.current === id) {
          setDirty(false);
          setSave("saved");
        }
        void loadList();
      } catch {
        setSave("error");
      }
    }, 800);
    return () => clearTimeout(t);
  }, [dirty, activeId, title, content, loadList]);

  const create = async () => {
    try {
      const d = await api.post<Doc>("/api/documents", { title: "Untitled", content: "" });
      await loadList();
      await openDoc(d.id);
      setMode("edit");
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not create a document");
    }
  };

  const remove = async () => {
    if (!activeId) return;
    try {
      await api.del(`/api/documents/${activeId}`);
      setActiveId(null);
      setConfirmDelete(false);
      await loadList();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not delete the document");
    }
  };

  const exportMd = () => {
    const blob = new Blob([`# ${title}\n\n${content}`], { type: "text/markdown" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `${title.replace(/[^\w.-]+/g, "_") || "document"}.md`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const words = content.trim() ? content.trim().split(/\s+/).length : 0;

  return (
    <WithAgent appId="docs">
      <WindowToolbar appId="docs">
        <span className="pointer-events-none flex min-w-0 flex-1 items-center gap-2">
          <FileText size={14} className="shrink-0 text-fg-2" />
          <span className="truncate text-[13px] font-semibold">{activeId ? title || "Untitled" : "Docs"}</span>
          {activeId && (
            <span className="tnum text-[12px] text-fg-2">
              {save === "saving" ? "Saving…" : save === "error" ? "Not saved" : "Saved"} · {words} words
            </span>
          )}
        </span>
      </WindowToolbar>
      <div className="flex h-full min-h-0">
        {/* Document list */}
        <nav aria-label="Documents" className="flex w-[210px] shrink-0 flex-col border-r border-[var(--edge)]">
          <div className="flex items-center justify-between px-3 pt-3 pb-2">
            <span className="text-[12px] font-semibold text-fg-2">Documents</span>
            <button onClick={create} aria-label="New document" title="New document" className="control grid size-7 place-items-center rounded-full">
              <FilePlus2 size={14} strokeWidth={1.75} />
            </button>
          </div>
          <div className="min-h-0 flex-1 overflow-y-auto px-2 pb-2">
            {docs === null && !error ? (
              <div className="space-y-2 p-1">
                {[0, 1, 2, 3].map((i) => (
                  <Skeleton key={i} className="h-12" />
                ))}
              </div>
            ) : docs && docs.length === 0 ? (
              <p className="px-2 py-3 text-[12.5px] leading-relaxed text-fg-2">No documents yet. Create one, or ask the agent to draft something.</p>
            ) : (
              <ul className="space-y-0.5">
                {docs?.map((d) => (
                  <li key={d.id}>
                    <button
                      onClick={() => void openDoc(d.id)}
                      data-selected={d.id === activeId}
                      className={clsx("w-full rounded-[10px] px-2.5 py-2 text-left", d.id === activeId ? "bg-[var(--glass-selected)]" : "hover:bg-[var(--glass-control)]")}
                    >
                      <span className="block truncate text-[13px] font-medium">{d.id === activeId ? title || "Untitled" : d.title}</span>
                      <span className="block truncate text-[11.5px] text-fg-2">{formatDate(d.updated_at)}</span>
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </nav>

        {/* Editor */}
        <section className="flex min-w-0 flex-1 flex-col pr-12">
          {error && <ErrorRow message={error} onRetry={() => void loadList()} />}
          {!activeId ? (
            <EmptyState
              icon={<FileText size={20} />}
              title="Write with an agent"
              body="Pick a document, or start a new one. The agent can draft, outline and rewrite, and its edits show up here."
              action={
                <button onClick={create} className="btn-primary h-9 rounded-full px-5 text-[13px] font-semibold">
                  New document
                </button>
              }
            />
          ) : (
            <>
              <header className="flex items-center gap-2 px-4 pt-3 pb-2">
                <input
                  value={title}
                  aria-label="Document title"
                  onChange={(e) => {
                    setTitle(e.target.value);
                    setDirty(true);
                  }}
                  className="min-w-0 flex-1 bg-transparent text-[18px] font-semibold tracking-[-0.01em] outline-none focus-visible:outline-none"
                />
                <div role="group" aria-label="View" className="control flex rounded-full p-0.5">
                  {(["edit", "preview"] as const).map((m) => (
                    <button
                      key={m}
                      onClick={() => setMode(m)}
                      aria-pressed={mode === m}
                      data-selected={mode === m}
                      className={clsx("flex items-center gap-1 rounded-full px-2.5 py-1 text-[12px] font-medium", mode === m && "bg-[var(--glass-selected)]")}
                    >
                      {m === "edit" ? <Pencil size={12} /> : <Eye size={12} />}
                      {m === "edit" ? "Edit" : "Preview"}
                    </button>
                  ))}
                </div>
              </header>
              <div className="min-h-0 flex-1 overflow-y-auto px-4 pb-2">
                {mode === "edit" ? (
                  <textarea
                    value={content}
                    aria-label="Document content"
                    placeholder="Start writing in Markdown…"
                    onChange={(e) => {
                      setContent(e.target.value);
                      setDirty(true);
                    }}
                    className="h-full min-h-[240px] w-full max-w-[72ch] resize-none bg-transparent font-mono text-[13.5px] leading-[1.7] outline-none placeholder:text-fg-3 focus-visible:outline-none"
                  />
                ) : content.trim() ? (
                  <div className="max-w-[72ch]">
                    <Markdown>{content}</Markdown>
                  </div>
                ) : (
                  <p className="text-[13.5px] text-fg-2">Nothing to preview yet.</p>
                )}
              </div>
              <footer className="flex items-center gap-2 border-t border-[var(--edge)] px-4 py-2 text-[12px] text-fg-2">
                <span className="tnum">{words} words</span>
                <span aria-live="polite" className={clsx(save === "error" && "text-danger")}>
                  · {save === "saving" ? "Saving…" : save === "error" ? "Not saved. Retrying on your next edit" : "Saved"}
                </span>
                <span className="flex-1" />
                <button
                  onClick={() => sendAgentMessage("docs", `I'm working on the document "${title || "Untitled"}" (id: ${activeId}). Read it and suggest improvements.`)}
                  className="control flex items-center gap-1.5 rounded-full px-2.5 py-1 text-[12px] font-medium text-fg"
                >
                  <Sparkles size={12} /> Ask about this document
                </button>
                <button onClick={exportMd} className="control flex items-center gap-1.5 rounded-full px-2.5 py-1 text-[12px] font-medium text-fg">
                  <Download size={12} /> Export .md
                </button>
                {confirmDelete ? (
                  <button onClick={remove} className="control rounded-full px-2.5 py-1 text-[12px] font-medium text-danger">
                    Confirm delete
                  </button>
                ) : (
                  <button onClick={() => setConfirmDelete(true)} aria-label="Delete document" className="control grid size-7 place-items-center rounded-full text-fg">
                    <Trash2 size={13} />
                  </button>
                )}
              </footer>
            </>
          )}
        </section>
      </div>
    </WithAgent>
  );
}
