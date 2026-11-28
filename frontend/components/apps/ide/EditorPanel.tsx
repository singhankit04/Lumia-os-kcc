"use client";

import { DiffEditor, Editor, type BeforeMount } from "@monaco-editor/react";
import clsx from "clsx";
import { Check, FileCode2, GitCompare, LoaderCircle, TriangleAlert, X } from "lucide-react";
import { useState, useSyncExternalStore } from "react";
import { FileIcon } from "./fileIcons";
import { basename, languageOf } from "./types";
import { isDirty, type EditorTabsApi } from "./useEditorTabs";

/* Monaco themes from the Lumia tokens: transparent graphite, Lumen caret and selection. Syntax colors avoid
   blue and purple: amber keywords, moss strings, peach numbers, teal types. */
const DARK_THEME = "lumia-dark";
const LIGHT_THEME = "lumia-light";

const defineThemes: BeforeMount = (monaco) => {
  monaco.editor.defineTheme(DARK_THEME, {
    base: "vs-dark",
    inherit: true,
    rules: [
      { token: "comment", foreground: "7d7b75", fontStyle: "italic" },
      { token: "keyword", foreground: "f0a64a" },
      { token: "keyword.control", foreground: "f0a64a" },
      { token: "string", foreground: "8fcf9d" },
      { token: "number", foreground: "ee9a72" },
      { token: "type", foreground: "5cc4bb" },
      { token: "type.identifier", foreground: "5cc4bb" },
      { token: "tag", foreground: "f0a64a" },
      { token: "attribute.name", foreground: "e0c98a" },
      { token: "attribute.value", foreground: "8fcf9d" },
      { token: "delimiter", foreground: "a8a6a0" },
      { token: "identifier", foreground: "ebe8df" },
      { token: "variable", foreground: "ebe8df" },
      { token: "function", foreground: "f4dc9b" },
    ],
    colors: {
      "editor.background": "#00000000",
      "editor.foreground": "#ebe8df",
      "editorLineNumber.foreground": "#6c6a65",
      "editorLineNumber.activeForeground": "#cfcbc0",
      "editor.lineHighlightBackground": "#ffffff0d",
      "editor.lineHighlightBorder": "#00000000",
      "editor.selectionBackground": "#f7b83d3d",
      "editor.inactiveSelectionBackground": "#f7b83d22",
      "editorCursor.foreground": "#f7b83d",
      "editorIndentGuide.background1": "#ffffff14",
      "editorIndentGuide.activeBackground1": "#ffffff2e",
      "editorWidget.background": "#1d1d20",
      "editorSuggestWidget.background": "#1d1d20",
      "editorSuggestWidget.selectedBackground": "#ffffff1c",
      "scrollbarSlider.background": "#ffffff1f",
      "scrollbarSlider.hoverBackground": "#ffffff33",
      "diffEditor.insertedTextBackground": "#7ec6993a",
      "diffEditor.removedTextBackground": "#ee6a5a38",
    },
  });
  monaco.editor.defineTheme(LIGHT_THEME, {
    base: "vs",
    inherit: true,
    rules: [
      { token: "comment", foreground: "8a8780", fontStyle: "italic" },
      { token: "keyword", foreground: "b4590a" },
      { token: "keyword.control", foreground: "b4590a" },
      { token: "string", foreground: "2f7d4f" },
      { token: "number", foreground: "b4482a" },
      { token: "type", foreground: "0f766e" },
      { token: "type.identifier", foreground: "0f766e" },
      { token: "tag", foreground: "b4590a" },
      { token: "attribute.name", foreground: "8a5a10" },
      { token: "attribute.value", foreground: "2f7d4f" },
      { token: "delimiter", foreground: "5c5a55" },
      { token: "identifier", foreground: "1f1e1b" },
      { token: "variable", foreground: "1f1e1b" },
      { token: "function", foreground: "7a4a08" },
    ],
    colors: {
      "editor.background": "#00000000",
      "editor.foreground": "#1f1e1b",
      "editorLineNumber.foreground": "#a09d95",
      "editorLineNumber.activeForeground": "#4a4944",
      "editor.lineHighlightBackground": "#0000000a",
      "editor.lineHighlightBorder": "#00000000",
      "editor.selectionBackground": "#ee9e1040",
      "editor.inactiveSelectionBackground": "#ee9e1022",
      "editorCursor.foreground": "#b86e00",
      "editorIndentGuide.background1": "#0000001a",
      "editorIndentGuide.activeBackground1": "#00000038",
      "editorWidget.background": "#fbfaf8",
      "editorSuggestWidget.background": "#fbfaf8",
      "scrollbarSlider.background": "#00000024",
      "scrollbarSlider.hoverBackground": "#00000038",
      "diffEditor.insertedTextBackground": "#2f7d4f30",
      "diffEditor.removedTextBackground": "#c9222b26",
    },
  });
};

/** `light` | `dark`, following <html data-theme>. */
export function useThemeName(): "light" | "dark" {
  return useSyncExternalStore(
    (cb) => {
      const mo = new MutationObserver(cb);
      mo.observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme"] });
      return () => mo.disconnect();
    },
    () => (document.documentElement.dataset.theme === "light" ? "light" : "dark"),
    () => "dark",
  );
}

export const monacoThemeFor = (t: "light" | "dark") => (t === "light" ? LIGHT_THEME : DARK_THEME);

const FONT = 'var(--font-geist-mono), "Geist Mono", ui-monospace, "SF Mono", Menlo, monospace';

function Spinner({ label }: { label: string }) {
  return (
    <div className="grid h-full place-items-center text-[12.5px] text-fg-2" role="status">
      <span className="flex items-center gap-2">
        <LoaderCircle size={15} className="animate-spin" /> {label}
      </span>
    </div>
  );
}

export interface EditorPanelProps {
  editor: EditorTabsApi;
  onQuickOpen: () => void;
}

export default function EditorPanel({ editor, onQuickOpen }: EditorPanelProps) {
  const { tabs, activePath } = editor;
  const theme = useThemeName();
  const [showDiff, setShowDiff] = useState(false);
  const [closing, setClosing] = useState<string | null>(null);
  const active = tabs.find((t) => t.path === activePath) ?? null;

  const requestClose = (path: string) => {
    const t = tabs.find((x) => x.path === path);
    if (t && isDirty(t)) setClosing(path);
    else editor.close(path);
  };

  return (
    <div
      className="flex h-full min-h-0 flex-col"
      onKeyDown={(e) => {
        if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "s") {
          e.preventDefault();
          if (activePath) void editor.save(activePath);
        }
      }}
    >
      <div role="tablist" aria-label="Open files" className="flex h-9 shrink-0 items-stretch overflow-x-auto border-b border-[var(--edge)]">
        {tabs.map((t) => {
          const on = t.path === activePath;
          const dirty = isDirty(t);
          return (
            <div
              key={t.path}
              role="tab"
              aria-selected={on}
              tabIndex={0}
              title={t.path}
              onClick={() => editor.activate(t.path)}
              onAuxClick={(e) => e.button === 1 && requestClose(t.path)}
              onKeyDown={(e) => {
                if (e.key === "Enter" || e.key === " ") {
                  e.preventDefault();
                  editor.activate(t.path);
                }
              }}
              className={clsx(
                "group flex shrink-0 cursor-default items-center gap-1.5 border-r border-[var(--edge)] pr-1.5 pl-3 text-[12.5px] outline-offset-[-2px]",
                on ? "bg-[var(--glass-control)] font-medium" : "text-fg-2 hover:bg-[var(--glass-control)]",
              )}
            >
              <FileIcon path={t.path} type="file" size={15} />
              <span className="max-w-[160px] truncate">{basename(t.path)}</span>
              <button
                aria-label={dirty ? `Close ${basename(t.path)} (unsaved changes)` : `Close ${basename(t.path)}`}
                onClick={(e) => {
                  e.stopPropagation();
                  requestClose(t.path);
                }}
                className="grid size-5 place-items-center rounded-md hover:bg-[var(--glass-selected)]"
              >
                {dirty ? (
                  <>
                    <span className="size-2 rounded-full bg-[var(--accent)] group-hover:hidden" />
                    <X size={12} className="hidden group-hover:block" />
                  </>
                ) : (
                  <X size={12} className={clsx(on ? "opacity-70" : "opacity-0 group-hover:opacity-70")} />
                )}
              </button>
            </div>
          );
        })}
        <button onClick={onQuickOpen} className="ml-auto shrink-0 px-3 text-[12px] text-fg-2 hover:text-fg" title="Quick open (Ctrl+P)">
          Quick open
        </button>
      </div>

      {closing && (
        <div role="alertdialog" className="flex items-center gap-2.5 border-b border-[var(--edge)] bg-[var(--glass-control)] px-3 py-2 text-[12.5px]">
          <span className="flex-1 truncate">
            Save changes to <span className="font-semibold">{basename(closing)}</span> before closing?
          </span>
          <button
            autoFocus
            className="btn-primary rounded-full px-3 py-1 text-[12px] font-semibold"
            onClick={() => {
              const p = closing;
              setClosing(null);
              void editor.save(p).then(() => editor.close(p));
            }}
          >
            Save
          </button>
          <button
            className="control rounded-full px-3 py-1 text-[12px]"
            onClick={() => {
              editor.close(closing);
              setClosing(null);
            }}
          >
            Don&apos;t save
          </button>
          <button className="control rounded-full px-3 py-1 text-[12px]" onClick={() => setClosing(null)}>
            Cancel
          </button>
        </div>
      )}

      {active?.conflict !== undefined && (
        <div role="alert" className="flex items-center gap-2.5 border-b border-[var(--edge)] bg-[var(--accent-soft)] px-3 py-2 text-[12.5px]">
          <GitCompare size={14} className="shrink-0" />
          <span className="flex-1 truncate">The agent changed {basename(active.path)} while you were editing it.</span>
          <button onClick={() => setShowDiff((s) => !s)} className="control rounded-full px-3 py-1 text-[12px]">
            {showDiff ? "Hide diff" : "Show diff"}
          </button>
          <button onClick={() => editor.acceptConflict(active.path)} className="btn-primary flex items-center gap-1 rounded-full px-3 py-1 text-[12px] font-semibold">
            <Check size={12} /> Accept
          </button>
          <button onClick={() => editor.keepMine(active.path)} className="control rounded-full px-3 py-1 text-[12px]">
            Reject
          </button>
        </div>
      )}
      {active?.saveError && (
        <div role="alert" className="flex items-center gap-2 border-b border-[var(--edge)] px-3 py-1.5 text-[12.5px] text-danger">
          <TriangleAlert size={13} /> Could not save: {active.saveError}
        </div>
      )}

      <div className="relative min-h-0 flex-1">
        {!active ? (
          <div className="grid h-full place-items-center px-6 text-center">
            <div>
              <FileCode2 size={30} strokeWidth={1.4} className="mx-auto text-fg-3" />
              <p className="mt-3 text-[14px] font-medium">No file open</p>
              <p className="mt-1 text-[12.5px] text-fg-2">
                Pick a file in the explorer, or press <kbd className="rounded bg-[var(--glass-control)] px-1.5 py-0.5 font-mono text-[11px]">Ctrl P</kbd> to search.
              </p>
            </div>
          </div>
        ) : active.status === "loading" ? (
          <Spinner label="Opening file…" />
        ) : active.status === "error" ? (
          <div className="grid h-full place-items-center px-6 text-center text-[13px]" role="alert">
            <div>
              <TriangleAlert size={24} className="mx-auto text-fg-3" />
              <p className="mt-2 max-w-[40ch] text-fg-2">{active.error}</p>
            </div>
          </div>
        ) : active.conflict !== undefined && showDiff ? (
          <DiffEditor
            original={active.draft}
            modified={active.conflict}
            language={languageOf(active.path)}
            theme={monacoThemeFor(theme)}
            beforeMount={defineThemes}
            loading={<Spinner label="Loading diff…" />}
            options={{ readOnly: true, renderSideBySide: false, minimap: { enabled: false }, fontSize: 13, fontFamily: FONT, automaticLayout: true, scrollBeyondLastLine: false }}
          />
        ) : (
          <Editor
            key={active.path}
            path={active.path}
            value={active.draft}
            language={languageOf(active.path)}
            theme={monacoThemeFor(theme)}
            beforeMount={defineThemes}
            loading={<Spinner label="Loading editor…" />}
            onChange={(v) => editor.setDraft(active.path, v ?? "")}
            options={{
              minimap: { enabled: false },
              fontSize: 13,
              fontFamily: FONT,
              fontLigatures: false,
              lineHeight: 20,
              scrollBeyondLastLine: false,
              automaticLayout: true,
              padding: { top: 10, bottom: 10 },
              renderLineHighlight: "line",
              bracketPairColorization: { enabled: false },
              smoothScrolling: false,
              cursorBlinking: "solid",
              tabSize: 2,
              overviewRulerLanes: 0,
              scrollbar: { verticalScrollbarSize: 10, horizontalScrollbarSize: 10 },
            }}
          />
        )}
        {active?.saving && (
          <span className="pointer-events-none absolute top-2 right-4 flex items-center gap-1.5 text-[11.5px] text-fg-2">
            <LoaderCircle size={12} className="animate-spin" /> Saving
          </span>
        )}
      </div>
    </div>
  );
}
