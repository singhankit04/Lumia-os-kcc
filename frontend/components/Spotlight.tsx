"use client";

import { AnimatePresence, motion } from "motion/react";
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { sendAgentMessage } from "@/hooks/useAgentSession";
import { useAuth } from "@/hooks/useAuth";
import { useOS } from "@/hooks/useOS";
import { api, connectorsApi } from "@/lib/api";
import { APPS, APP_ORDER } from "@/lib/apps";
import { searchApi } from "@/lib/lumiaApi";
import { TYPE_ICON, TYPE_LABEL, TYPE_ORDER, dedupe, groupResults, shouldSearch, targetFor, type SearchResult } from "@/lib/search";
import { requestAutomation, requestOpenProject, requestSettings } from "@/lib/handoff";
import type { AppId, ConnectorDoc, ThemePref, WallpaperPref } from "@/lib/types";
import { Icon } from "./icons/Icon";
import { AppIcon, GlassLayer } from "./ui";

interface Item {
  id: string;
  section: string;
  label: string;
  sub?: string;
  icon: ReactNode;
  run: () => void;
}

interface NamedRow {
  id: string;
  name?: string;
  title?: string;
}

/** Subsequence match: every query character appears in order. Lower score is better; null is no match. */
function fuzzy(query: string, text: string): number | null {
  const q = query.toLowerCase();
  const t = text.toLowerCase();
  if (!q) return 0;
  const direct = t.indexOf(q);
  if (direct >= 0) return direct;
  let ti = 0;
  let gaps = 0;
  for (const ch of q) {
    const at = t.indexOf(ch, ti);
    if (at < 0) return null;
    gaps += at - ti;
    ti = at + 1;
  }
  return 100 + gaps;
}

const THEME_CYCLE: ThemePref[] = ["auto", "light", "dark"];
const WALLPAPER_CYCLE: WallpaperPref[] = ["auto", "obsidian", "dune", "ember"];
// Server (unified search) sections slot in right after Documents; Documents is shared with the local entries.
const SERVER_SECTIONS: string[] = TYPE_ORDER.map((t) => TYPE_LABEL[t]).filter((l) => l !== "Documents");
const SECTIONS: string[] = ["Applications", "Projects", "Documents", ...SERVER_SECTIONS, "Connectors", "Actions", "Ask"];

function GlyphTile({ name }: { name: string }) {
  return (
    <span className="grid size-9 shrink-0 place-items-center rounded-[10px] bg-[var(--glass-control)] text-fg-2">
      <Icon name={name} size={18} />
    </span>
  );
}

function Palette_({ onClose }: { onClose: () => void }) {
  const { state, launch, setPref, resetLayout } = useOS();
  const { logout } = useAuth();
  const [query, setQuery] = useState("");
  const [sel, setSel] = useState(0);
  const [projects, setProjects] = useState<{ app: "ide" | "video"; row: NamedRow }[]>([]);
  const [docs, setDocs] = useState<NamedRow[]>([]);
  const [connectors, setConnectors] = useState<ConnectorDoc[]>([]);
  const [remote, setRemote] = useState<SearchResult[]>([]);
  const input = useRef<HTMLInputElement>(null);
  const list = useRef<HTMLDivElement>(null);

  // Return focus to whatever had it before the palette opened.
  useEffect(() => {
    const prev = document.activeElement as HTMLElement | null;
    input.current?.focus();
    return () => prev?.focus?.();
  }, []);

  // Projects and documents are fetched when the palette opens.
  useEffect(() => {
    let live = true;
    Promise.allSettled([api.get<NamedRow[]>("/api/ide/projects"), api.get<NamedRow[]>("/api/video/projects"), api.get<NamedRow[]>("/api/documents")]).then(
      ([ide, video, d]) => {
        if (!live) return;
        const rows: { app: "ide" | "video"; row: NamedRow }[] = [];
        if (ide.status === "fulfilled") ide.value.forEach((row) => rows.push({ app: "ide", row }));
        if (video.status === "fulfilled") video.value.forEach((row) => rows.push({ app: "video", row }));
        setProjects(rows);
        if (d.status === "fulfilled") setDocs(d.value);
      },
    );
    return () => {
      live = false;
    };
  }, []);

  // Connector catalog for "connect notion". Offline or older backends just give no entries.
  useEffect(() => {
    let live = true;
    connectorsApi.catalog().then(
      (c) => live && setConnectors(c),
      () => {},
    );
    return () => {
      live = false;
    };
  }, []);

  // Unified search (memory, docs, files, sessions, automations): debounced, stale requests aborted.
  useEffect(() => {
    const q = query.trim();
    if (!shouldSearch(q)) return; // results are hidden below 2 characters (see items)
    const ctl = new AbortController();
    const t = setTimeout(() => {
      searchApi.search(q, { limit: 8, signal: ctl.signal }).then(
        (r) => !ctl.signal.aborted && setRemote(r.results),
        () => {}, // aborted, offline or an older backend: local results still work
      );
    }, 200);
    return () => {
      clearTimeout(t);
      ctl.abort();
    };
  }, [query]);

  const openResult = (r: SearchResult) => {
    const t = targetFor(r);
    if (t.kind === "doc") {
      requestOpenProject("docs", t.id);
      launch("docs");
    } else if (t.kind === "automation") {
      requestAutomation({ workflow: t.id });
      launch("automation");
    } else if (t.kind === "app") {
      launch(t.app as AppId);
    } else {
      window.open(t.url, "_blank", "noopener,noreferrer");
    }
  };

  const ask = (q: string) => {
    launch("assistant");
    sendAgentMessage("assistant", q);
  };

  const items = useMemo<Item[]>(() => {
    const q = query.trim();
    const scored: { item: Item; score: number }[] = [];
    const push = (item: Item, ...texts: string[]) => {
      const scores = texts.map((t) => fuzzy(q, t)).filter((s): s is number => s !== null);
      if (scores.length) scored.push({ item, score: Math.min(...scores) });
    };

    for (const id of APP_ORDER) {
      const a = APPS[id];
      push(
        { id: `app:${id}`, section: "Applications", label: a.name, sub: a.description, icon: <span className="block size-9"><AppIcon id={id} /></span>, run: () => launch(id) },
        a.name,
        a.short,
        a.description,
      );
    }
    if (q) {
      for (const p of projects) {
        const name = p.row.name ?? "Untitled";
        push(
          {
            id: `proj:${p.app}:${p.row.id}`,
            section: "Projects",
            label: name,
            sub: p.app === "ide" ? "IDE project" : "Video project",
            icon: <GlyphTile name={APPS[p.app].codicon} />,
            run: () => {
              requestOpenProject(p.app, p.row.id);
              launch(p.app);
            },
          },
          name,
        );
      }
      for (const d of docs) {
        const title = d.title ?? "Untitled";
        push({ id: `doc:${d.id}`, section: "Documents", label: title, sub: "Document", icon: <GlyphTile name="file-text" />, run: () => { requestOpenProject("docs", d.id); launch("docs"); } }, title);
      }
    }
    const openConnectors = (req: { connect?: string; connection?: string } = {}) => {
      requestSettings({ tab: "connectors", ...req });
      launch("settings");
    };
    push(
      {
        id: "connectors",
        section: "Connectors",
        label: "Connectors",
        sub: "Connect apps and MCP servers to Lumia",
        icon: <GlyphTile name="plug" />,
        run: () => openConnectors(),
      },
      "Connectors",
      "Connect an app",
      "integrations",
      "MCP",
    );
    if (q) {
      for (const c of connectors) {
        const first = c.connections?.[0];
        push(
          {
            id: `conn:${c.id}`,
            section: "Connectors",
            label: first ? `Manage ${c.name}` : `Connect ${c.name}`,
            sub: c.description,
            icon: <GlyphTile name="plug" />,
            run: () => openConnectors(first ? { connection: first.id } : { connect: c.id }),
          },
          first ? `Manage ${c.name}` : `Connect ${c.name}`,
          c.name,
        );
      }
    }
    const theme = state.prefs.theme;
    const wall = state.prefs.wallpaper;
    const actions: { id: string; label: string; icon: string; run: () => void }[] = [
      { id: "theme", label: "Toggle appearance", icon: "color-mode", run: () => setPref({ theme: THEME_CYCLE[(THEME_CYCLE.indexOf(theme) + 1) % THEME_CYCLE.length] }) },
      { id: "wallpaper", label: "Change wallpaper", icon: "symbol-color", run: () => setPref({ wallpaper: WALLPAPER_CYCLE[(WALLPAPER_CYCLE.indexOf(wall) + 1) % WALLPAPER_CYCLE.length] }) },
      { id: "reset", label: "Reset layout", icon: "discard", run: resetLayout },
      { id: "logout", label: "Log out", icon: "sign-out", run: () => void logout() },
    ];
    for (const a of actions) {
      push({ id: `act:${a.id}`, section: "Actions", label: a.label, icon: <GlyphTile name={a.icon} />, run: a.run }, a.label);
    }

    if (q && shouldSearch(q)) {
      const seen = new Set(scored.map((s) => s.item.id));
      const fresh = dedupe(remote, seen);
      let rank = 0;
      for (const g of groupResults(fresh, 4)) {
        for (const r of g.items) {
          scored.push({
            item: {
              id: `srv:${r.type}:${r.id}`,
              section: TYPE_LABEL[r.type],
              label: r.title,
              sub: r.snippet || undefined,
              icon: <GlyphTile name={TYPE_ICON[r.type]} />,
              run: () => openResult(r),
            },
            score: 1000 + rank++, // after any local match in the same section
          });
        }
      }
    }

    scored.sort((a, b) => SECTIONS.indexOf(a.item.section) - SECTIONS.indexOf(b.item.section) || a.score - b.score);
    const out = scored.map((s) => s.item).slice(0, 40);
    if (q) {
      out.push({ id: "ask", section: "Ask", label: `Ask Lumia "${q}"`, sub: "Send this to the Assistant", icon: <GlyphTile name="sparkle" />, run: () => ask(q) });
    }
    return out;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [query, projects, docs, connectors, remote, state.prefs.theme, state.prefs.wallpaper, launch, setPref, resetLayout, logout]);

  const active = Math.min(sel, items.length - 1);
  useEffect(() => {
    list.current?.querySelector<HTMLElement>(`[data-index="${active}"]`)?.scrollIntoView({ block: "nearest" });
  }, [active]);

  const choose = (item: Item | undefined) => {
    if (!item) return;
    onClose();
    item.run();
  };

  const onKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === "ArrowDown") {
      e.preventDefault();
      setSel((active + 1) % items.length);
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      setSel((active - 1 + items.length) % items.length);
    } else if (e.key === "Enter") {
      e.preventDefault();
      const q = query.trim();
      if ((e.metaKey || e.ctrlKey) && q) {
        onClose();
        ask(q);
      } else choose(items[active]);
    } else if (e.key === "Escape") {
      e.preventDefault();
      onClose();
    } else if (e.key === "Tab") {
      e.preventDefault(); // the input is the only stop: keeps focus inside the dialog
    }
  };

  let lastSection: string | null = null;

  return (
    <motion.div
      className="fixed inset-0 z-[1600] flex items-start justify-center px-4 pt-[16vh]"
      initial={{ opacity: 0 }}
      animate={{ opacity: 1 }}
      exit={{ opacity: 0, transition: { duration: 0.12 } }}
      transition={{ duration: 0.15 }}
      onPointerDown={(e) => e.target === e.currentTarget && onClose()}
      style={{ background: "rgb(0 0 0 / 0.16)" }}
    >
      <motion.div
        role="dialog"
        aria-modal="true"
        aria-label="Spotlight"
        initial={{ opacity: 0, scale: 0.98, y: -8 }}
        animate={{ opacity: 1, scale: 1, y: 0 }}
        exit={{ opacity: 0, scale: 0.98, transition: { duration: 0.12 } }}
        transition={{ duration: 0.2, ease: [0.16, 1, 0.3, 1] }}
        className="relative w-[620px] max-w-full rounded-[22px]"
      >
        <GlassLayer variant="glass-pop" radius={22} />
        <div className="relative z-10">
          <div className="flex items-center gap-3 px-4 py-3.5">
            <Icon name="search" size={19} className="text-fg-2" />
            <input
              ref={input}
              value={query}
              role="combobox"
              aria-expanded="true"
              aria-controls="spotlight-list"
              aria-activedescendant={items[active] ? `spot-${items[active].id}` : undefined}
              aria-autocomplete="list"
              aria-label="Search apps, or ask Lumia anything"
              placeholder="Search apps, or ask Lumia anything"
              onChange={(e) => {
                setQuery(e.target.value);
                setSel(0);
              }}
              onKeyDown={onKeyDown}
              className="w-full bg-transparent text-[17px] outline-none placeholder:text-fg-3 focus-visible:outline-none"
            />
            <kbd className="control rounded-md px-1.5 py-0.5 font-mono text-[11px] text-fg-2">esc</kbd>
          </div>
          <div ref={list} id="spotlight-list" role="listbox" aria-label="Results" className="max-h-[380px] overflow-y-auto border-t border-[var(--edge)] p-2">
            {items.map((item, i) => {
              const header = item.section !== lastSection && item.section !== "Ask" ? item.section : null;
              lastSection = item.section;
              return (
                <div key={item.id}>
                  {header && <div className="px-2.5 pt-2 pb-1 text-[12px] font-semibold text-fg-2">{header}</div>}
                  {item.section === "Ask" && <div className="mx-2 my-1.5 h-px bg-[var(--edge)]" />}
                  <div
                    id={`spot-${item.id}`}
                    data-index={i}
                    role="option"
                    aria-selected={i === active}
                    onPointerMove={() => i !== active && setSel(i)}
                    onClick={() => choose(item)}
                    className={`flex cursor-default items-center gap-3 rounded-[12px] px-2.5 py-2 ${i === active ? "bg-[var(--glass-selected)]" : ""}`}
                  >
                    {item.icon}
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-[14px] font-medium">{item.label}</span>
                      {item.sub && <span className="block truncate text-[12px] text-fg-2">{item.sub}</span>}
                    </span>
                    {i === active && <kbd className="font-mono text-[11px] text-fg-2">↵</kbd>}
                  </div>
                </div>
              );
            })}
          </div>
          <div className="flex items-center justify-between border-t border-[var(--edge)] px-4 py-2 text-[11.5px] text-fg-2">
            <span>↑↓ navigate · ↵ open</span>
            <span className="flex items-center gap-1">
              <Icon name="folder-opened" size={11} /> ⌘↵ ask Lumia
            </span>
          </div>
        </div>
      </motion.div>
    </motion.div>
  );
}

export default function Spotlight({ open, onClose }: { open: boolean; onClose: () => void }) {
  return <AnimatePresence>{open && <Palette_ onClose={onClose} />}</AnimatePresence>;
}
