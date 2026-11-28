"use client";

import { Brain, Plus, Search, X } from "lucide-react";
import { useCallback, useEffect, useState, type FormEvent } from "react";
import { api } from "@/lib/api";
import { WindowToolbar } from "../shared/ws";
import { EmptyState, ErrorRow, formatDate, Skeleton, useDebounced, WithAgent } from "./shared";

interface Memory {
  id: string;
  text: string;
  tags: string[];
  created_at: number;
}

export default function MemoryApp() {
  const [items, setItems] = useState<Memory[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const q = useDebounced(query, 250);
  const [text, setText] = useState("");
  const [tags, setTags] = useState("");
  const [adding, setAdding] = useState(false);

  const load = useCallback(async (search: string) => {
    try {
      setItems(await api.get<Memory[]>(`/api/memories?limit=100${search ? `&q=${encodeURIComponent(search)}` : ""}`));
      setError(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not load memories");
    }
  }, []);

  useEffect(() => {
    let live = true;
    api
      .get<Memory[]>(`/api/memories?limit=100${q ? `&q=${encodeURIComponent(q)}` : ""}`)
      .then((l) => live && setItems(l))
      .catch((e: unknown) => live && setError(e instanceof Error ? e.message : "Could not load memories"));
    return () => {
      live = false;
    };
  }, [q]);

  const add = async (e: FormEvent) => {
    e.preventDefault();
    const t = text.trim();
    if (!t || adding) return;
    setAdding(true);
    try {
      await api.post("/api/memories", {
        text: t,
        tags: tags.split(",").map((s) => s.trim()).filter(Boolean).slice(0, 10),
      });
      setText("");
      setTags("");
      await load(q);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not save the memory");
    } finally {
      setAdding(false);
    }
  };

  const forget = async (id: string) => {
    try {
      await api.del(`/api/memories/${id}`);
      setItems((cur) => cur?.filter((m) => m.id !== id) ?? cur);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not forget that");
    }
  };

  return (
    <WithAgent appId="memory" defaultOpen={false}>
      <div className="flex h-full min-h-0 flex-col pr-12">
        <WindowToolbar appId="memory">
          <span className="pointer-events-none flex min-w-0 flex-1 items-center gap-2">
            <Brain size={14} className="shrink-0 text-fg-2" />
            <span className="truncate text-[13px] font-semibold">Memory</span>
            <span className="tnum text-[12px] text-fg-2">{items ? `${items.length} remembered` : ""}</span>
          </span>
        </WindowToolbar>
        <header className="px-4 pt-3">
          <p className="text-[12.5px] text-fg-2">Facts Lumia keeps about you, so every app can personalize its answers.</p>
        </header>

        <form onSubmit={add} className="mx-4 mt-3 flex flex-wrap items-center gap-2">
          <input
            value={text}
            onChange={(e) => setText(e.target.value)}
            aria-label="New memory"
            placeholder="Remember something…"
            maxLength={2000}
            className="control h-9 min-w-[200px] flex-1 rounded-full px-3.5 text-[13.5px] outline-none placeholder:text-fg-3 focus-visible:outline-2"
          />
          <input
            value={tags}
            onChange={(e) => setTags(e.target.value)}
            aria-label="Tags, comma separated"
            placeholder="tags, comma separated"
            className="control h-9 w-[170px] rounded-full px-3.5 text-[13px] outline-none placeholder:text-fg-3 focus-visible:outline-2"
          />
          <button type="submit" disabled={!text.trim() || adding} className="btn-primary flex h-9 items-center gap-1.5 rounded-full px-4 text-[13px] font-semibold disabled:opacity-40">
            <Plus size={14} /> Remember
          </button>
        </form>

        <div className="relative mx-4 mt-3">
          <Search size={14} className="pointer-events-none absolute top-1/2 left-3 -translate-y-1/2 text-fg-2" />
          <input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            aria-label="Search memories"
            placeholder="Search memories"
            className="control h-9 w-full rounded-full pr-3.5 pl-9 text-[13.5px] outline-none placeholder:text-fg-3 focus-visible:outline-2"
          />
        </div>

        {error && <ErrorRow message={error} onRetry={() => void load(q)} />}

        <div className="min-h-0 flex-1 overflow-y-auto px-4 py-3">
          {items === null && !error ? (
            <div className="space-y-2">
              {[0, 1, 2].map((i) => (
                <Skeleton key={i} className="h-16" />
              ))}
            </div>
          ) : items && items.length === 0 ? (
            <EmptyState
              icon={<Brain size={20} />}
              title={q ? "No matches" : "Nothing remembered yet"}
              body={q ? "Try a different word or a tag." : "Memory is how Lumia learns your preferences and facts. Add one above, or tell the Assistant 'remember that…' and it shows up here."}
            />
          ) : (
            <ul className="space-y-2">
              {items?.map((m) => (
                <li key={m.id} className="control group flex items-start gap-3 rounded-[14px] px-3.5 py-3">
                  <div className="min-w-0 flex-1">
                    <p className="text-[13.5px] leading-relaxed break-words">{m.text}</p>
                    <div className="mt-1.5 flex flex-wrap items-center gap-1.5 text-[11.5px] text-fg-2">
                      {m.tags.map((t) => (
                        <span key={t} className="rounded-full bg-[var(--glass-control)] px-2 py-0.5">
                          {t}
                        </span>
                      ))}
                      <span>{formatDate(m.created_at)}</span>
                    </div>
                  </div>
                  <button
                    onClick={() => void forget(m.id)}
                    aria-label="Forget this memory"
                    title="Forget"
                    className="grid size-7 shrink-0 place-items-center rounded-full text-fg-2 hover:bg-[var(--glass-control-hover)] hover:text-fg"
                  >
                    <X size={14} />
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>
      </div>
    </WithAgent>
  );
}
