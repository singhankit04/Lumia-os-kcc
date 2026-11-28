"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { describeError, ideApi } from "./ideApi";
import type { Emitter, IDEEvent } from "./types";

export interface Tab {
  path: string;
  status: "loading" | "ready" | "error";
  error?: string;
  /** Last content known to be on disk. */
  saved: string;
  /** What the editor shows. */
  draft: string;
  saving?: boolean;
  saveError?: string;
  /** The agent changed this file while the tab had unsaved edits. */
  conflict?: string;
}

export const isDirty = (t: Tab) => t.status === "ready" && t.draft !== t.saved;

export interface EditorTabsApi {
  tabs: Tab[];
  activePath: string | null;
  open: (path: string) => void;
  activate: (path: string) => void;
  close: (path: string) => void;
  setDraft: (path: string, value: string) => void;
  save: (path: string) => Promise<void>;
  removePath: (path: string, type: "file" | "dir") => void;
  renamePath: (from: string, to: string) => void;
  acceptConflict: (path: string) => void;
  keepMine: (path: string) => void;
}

const under = (p: string, dir: string) => p === dir || p.startsWith(`${dir}/`);

/** Open files, dirty state, save, and reaction to the agent editing files under the user. */
export function useEditorTabs(projectId: string, bus: Emitter<IDEEvent>): EditorTabsApi {
  const [tabs, setTabs] = useState<Tab[]>([]);
  const [activePath, setActive] = useState<string | null>(null);
  const tabsRef = useRef<Tab[]>(tabs);
  useEffect(() => {
    tabsRef.current = tabs;
  }, [tabs]);

  const patch = useCallback((path: string, fn: (t: Tab) => Tab) => {
    setTabs((ts) => ts.map((t) => (t.path === path ? fn(t) : t)));
  }, []);

  const load = useCallback(
    async (path: string) => {
      try {
        const res = await ideApi.read(projectId, path);
        if (res.content.includes("\u0000")) {
          patch(path, (t) => ({ ...t, status: "error", error: "This looks like a binary file, so it can't be shown in the editor." }));
          return;
        }
        patch(path, (t) => ({ ...t, status: "ready", error: undefined, saved: res.content, draft: res.content }));
      } catch (e) {
        patch(path, (t) => ({ ...t, status: "error", error: describeError(e).message }));
      }
    },
    [projectId, patch],
  );

  const open = useCallback(
    (path: string) => {
      setActive(path);
      if (tabsRef.current.some((t) => t.path === path)) return;
      setTabs((ts) => [...ts, { path, status: "loading", saved: "", draft: "" }]);
      void load(path);
    },
    [load],
  );

  const close = useCallback((path: string) => {
    setTabs((ts) => {
      const i = ts.findIndex((t) => t.path === path);
      const next = ts.filter((t) => t.path !== path);
      setActive((cur) => (cur === path ? (next[Math.min(i, next.length - 1)]?.path ?? null) : cur));
      return next;
    });
  }, []);

  const setDraft = useCallback((path: string, value: string) => patch(path, (t) => (t.draft === value ? t : { ...t, draft: value })), [patch]);

  const save = useCallback(
    async (path: string) => {
      const tab = tabsRef.current.find((t) => t.path === path);
      if (!tab || tab.status !== "ready" || tab.draft === tab.saved) return;
      const content = tab.draft;
      patch(path, (t) => ({ ...t, saving: true, saveError: undefined }));
      try {
        await ideApi.write(projectId, path, content);
        patch(path, (t) => ({ ...t, saving: false, saved: content }));
      } catch (e) {
        patch(path, (t) => ({ ...t, saving: false, saveError: describeError(e).message }));
      }
    },
    [projectId, patch],
  );

  const removePath = useCallback((path: string, type: "file" | "dir") => {
    setTabs((ts) => {
      const next = ts.filter((t) => (type === "dir" ? !under(t.path, path) : t.path !== path));
      setActive((cur) => (cur && next.some((t) => t.path === cur) ? cur : (next[next.length - 1]?.path ?? null)));
      return next;
    });
  }, []);

  const renamePath = useCallback((from: string, to: string) => {
    const re = (p: string) => (under(p, from) ? to + p.slice(from.length) : p);
    setTabs((ts) => ts.map((t) => ({ ...t, path: re(t.path) })));
    setActive((cur) => (cur ? re(cur) : cur));
  }, []);

  const acceptConflict = useCallback(
    (path: string) => patch(path, (t) => (t.conflict === undefined ? t : { ...t, saved: t.conflict, draft: t.conflict, conflict: undefined })),
    [patch],
  );
  const keepMine = useCallback(
    (path: string) => patch(path, (t) => (t.conflict === undefined ? t : { ...t, saved: t.conflict, conflict: undefined })),
    [patch],
  );

  // The agent (or the terminal) changed files on disk.
  useEffect(() => {
    return bus.subscribe((e) => {
      if (e.type === "file_changed") {
        const tab = tabsRef.current.find((t) => t.path === e.path);
        if (!tab || tab.status !== "ready") return;
        void ideApi
          .read(projectId, e.path)
          .then(({ content }) => {
            patch(e.path, (t) => {
              if (t.status !== "ready" || content === t.saved) return t;
              if (content === t.draft) return { ...t, saved: content, conflict: undefined };
              if (t.draft === t.saved) return { ...t, saved: content, draft: content, conflict: undefined };
              return { ...t, conflict: content };
            });
          })
          .catch(() => undefined);
      } else if (e.type === "file_deleted") removePath(e.path, "dir");
      else if (e.type === "file_renamed") renamePath(e.old_path, e.path);
    });
  }, [bus, projectId, patch, removePath, renamePath]);

  return { tabs, activePath, open, activate: setActive, close, setDraft, save, removePath, renamePath, acceptConflict, keepMine };
}
