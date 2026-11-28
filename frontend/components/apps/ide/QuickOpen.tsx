"use client";

import clsx from "clsx";
import { LoaderCircle, Search } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { FileIcon } from "./fileIcons";
import { ideApi } from "./ideApi";
import { basename, dirname } from "./types";

/** Walks the project breadth-first (bounded) to list files for quick-open. */
export async function listAllFiles(projectId: string): Promise<string[]> {
  const files: string[] = [];
  const queue: string[] = [""];
  let calls = 0;
  while (queue.length && calls < 60 && files.length < 800) {
    const batch = queue.splice(0, 6);
    calls += batch.length;
    const results = await Promise.all(batch.map((d) => ideApi.tree(projectId, d, false).catch(() => null)));
    for (const r of results) {
      for (const e of r?.entries ?? []) {
        if (e.type === "dir") queue.push(e.path);
        else files.push(e.path);
      }
    }
  }
  return files.sort((a, b) => a.localeCompare(b));
}

/** Substring or subsequence match; lower is better. */
function score(query: string, path: string): number | null {
  const q = query.toLowerCase();
  const p = path.toLowerCase();
  const name = basename(p);
  if (!q) return 0;
  if (name.includes(q)) return 1 + name.indexOf(q) / 100;
  let qi = 0;
  let last = -1;
  let gap = 0;
  for (let i = 0; i < p.length && qi < q.length; i++) {
    if (p[i] === q[qi]) {
      if (last >= 0) gap += i - last - 1;
      last = i;
      qi++;
    }
  }
  return qi === q.length ? 2 + gap / 100 : null;
}

export default function QuickOpen({ projectId, onPick, onClose }: { projectId: string; onPick: (path: string) => void; onClose: () => void }) {
  const [files, setFiles] = useState<string[] | null>(null);
  const [query, setQuery] = useState("");
  const [index, setIndex] = useState(0);
  const listRef = useRef<HTMLUListElement>(null);

  useEffect(() => {
    let live = true;
    listAllFiles(projectId)
      .then((f) => live && setFiles(f))
      .catch(() => live && setFiles([]));
    return () => {
      live = false;
    };
  }, [projectId]);

  const results = useMemo(() => {
    if (!files) return [];
    return files
      .map((p) => ({ p, s: score(query, p) }))
      .filter((x): x is { p: string; s: number } => x.s !== null)
      .sort((a, b) => a.s - b.s)
      .slice(0, 50)
      .map((x) => x.p);
  }, [files, query]);

  useEffect(() => {
    listRef.current?.children[index]?.scrollIntoView({ block: "nearest" });
  }, [index]);

  return (
    <div className="absolute inset-0 z-40 flex items-start justify-center bg-black/25 px-4 pt-12" onPointerDown={onClose}>
      <div
        role="dialog"
        aria-label="Quick open"
        onPointerDown={(e) => e.stopPropagation()}
        className="w-full max-w-[520px] overflow-hidden rounded-[18px] bg-[var(--glass-pop)] shadow-[var(--shadow-pop),inset_0_0_0_.5px_var(--edge)] backdrop-blur-xl"
      >
        <div className="flex h-11 items-center gap-2.5 border-b border-[var(--edge)] px-3.5">
          <Search size={15} className="text-fg-2" />
          <input
            autoFocus
            value={query}
            placeholder="Go to file…"
            aria-label="Search files"
            onChange={(e) => {
              setQuery(e.target.value);
              setIndex(0);
            }}
            onKeyDown={(e) => {
              if (e.key === "Escape") onClose();
              else if (e.key === "ArrowDown") {
                e.preventDefault();
                setIndex((i) => Math.min(results.length - 1, i + 1));
              } else if (e.key === "ArrowUp") {
                e.preventDefault();
                setIndex((i) => Math.max(0, i - 1));
              } else if (e.key === "Enter" && results[index]) {
                e.preventDefault();
                onPick(results[index]);
              }
            }}
            className="h-full min-w-0 flex-1 bg-transparent text-[14px] outline-none focus-visible:outline-none"
          />
        </div>
        <ul ref={listRef} role="listbox" className="max-h-[300px] overflow-y-auto p-1.5">
          {files === null && (
            <li className="flex items-center gap-2 px-3 py-3 text-[12.5px] text-fg-2" role="status">
              <LoaderCircle size={14} className="animate-spin" /> Indexing files…
            </li>
          )}
          {files !== null && results.length === 0 && <li className="px-3 py-3 text-[12.5px] text-fg-2">No matching files.</li>}
          {results.map((p, i) => (
            <li
              key={p}
              role="option"
              aria-selected={i === index}
              onMouseEnter={() => setIndex(i)}
              onClick={() => onPick(p)}
              className={clsx("flex h-8 cursor-default items-center gap-2 rounded-lg px-2.5 text-[13px]", i === index && "bg-[var(--glass-selected)]")}
            >
              <FileIcon path={p} type="file" size={16} />
              <span className="truncate font-medium">{basename(p)}</span>
              <span className="truncate text-[12px] text-fg-2">{dirname(p)}</span>
            </li>
          ))}
        </ul>
      </div>
    </div>
  );
}
