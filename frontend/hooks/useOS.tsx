"use client";

import { MotionConfig } from "motion/react";
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useReducer,
  useRef,
  useSyncExternalStore,
  type ReactNode,
} from "react";
import { setAppLauncher } from "@/hooks/useAgentSession";
import { APPS } from "@/lib/apps";
import type { AppId, ExitKind, Prefs, Rect, WallpaperPref, WindowState } from "@/lib/types";

const STORAGE_KEY = "lumia.os.v1";
export const MENUBAR_H = 28;
export const DOCK_BAND = 112;
const CASCADE = 28;

/* ── State ─────────────────────────────────────────────────────────────────── */

interface UIState {
  controlCenter: boolean;
  menu: string | null;
  spotlight: boolean;
}

export interface OSState {
  hydrated: boolean;
  welcomed: boolean;
  windows: Partial<Record<AppId, WindowState>>;
  /** Last entry is the frontmost window. */
  focusOrder: AppId[];
  zTop: number;
  /** How each window last left, so AnimatePresence can pick the exit. */
  exit: Partial<Record<AppId, ExitKind>>;
  prefs: Prefs;
  ui: UIState;
}

const DEFAULT_PREFS: Prefs = {
  theme: "auto",
  wallpaper: "auto",
  clarity: 1,
  reduceMotion: false,
  reduceTransparency: false,
  voiceEnabled: false,
  voiceWake: true,
  voiceReplies: true,
};

const initialState: OSState = {
  hydrated: false,
  welcomed: false,
  windows: {},
  focusOrder: [],
  zTop: 10,
  exit: {},
  prefs: DEFAULT_PREFS,
  ui: { controlCenter: false, menu: null, spotlight: false },
};

interface Saved {
  v: 1;
  prefs?: Partial<Prefs>;
  welcomed?: boolean;
  windows?: Partial<Record<AppId, Omit<WindowState, "z">>>;
  order?: AppId[];
}

const WALLPAPERS: WallpaperPref[] = ["auto", "obsidian", "dune", "ember"];

/** Saved prefs may predate a rename: keep valid values, fall back to defaults. */
function sanitizePrefs(p?: Partial<Prefs>): Prefs {
  const merged = { ...DEFAULT_PREFS, ...p };
  if (!WALLPAPERS.includes(merged.wallpaper)) merged.wallpaper = "auto";
  if (!["auto", "light", "dark"].includes(merged.theme)) merged.theme = "auto";
  return merged;
}

type Action =
  | { type: "hydrate"; saved: Saved | null; area: Rect }
  | { type: "launch"; id: AppId; rect: Rect }
  | { type: "focus"; id: AppId }
  | { type: "close"; id: AppId }
  | { type: "minimize"; id: AppId }
  | { type: "zoom"; id: AppId; area: Rect }
  | { type: "rect"; id: AppId; rect: Rect }
  | { type: "cycle" }
  | { type: "pref"; patch: Partial<Prefs> }
  | { type: "ui"; patch: Partial<UIState> }
  | { type: "welcomed" }
  | { type: "reset" };

export function activeAppOf(state: OSState): AppId | null {
  for (let i = state.focusOrder.length - 1; i >= 0; i--) {
    const id = state.focusOrder[i];
    if (state.windows[id]?.status === "open") return id;
  }
  return null;
}

function raise(state: OSState, id: AppId, patch: Partial<WindowState> = {}): OSState {
  const win = state.windows[id];
  if (!win) return state;
  const z = state.zTop + 1;
  return {
    ...state,
    zTop: z,
    windows: { ...state.windows, [id]: { ...win, ...patch, z } },
    focusOrder: [...state.focusOrder.filter((x) => x !== id), id],
  };
}

function reducer(state: OSState, action: Action): OSState {
  switch (action.type) {
    case "hydrate": {
      const saved = action.saved;
      if (!saved) return { ...state, hydrated: true };
      const windows: OSState["windows"] = {};
      let z = state.zTop;
      const order = (saved.order ?? []).filter((id) => saved.windows?.[id] && APPS[id]);
      for (const id of order) {
        const w = saved.windows![id]!;
        windows[id] = { ...w, id, z: ++z, rect: clampRect(w.rect, action.area) };
      }
      return {
        ...state,
        hydrated: true,
        welcomed: !!saved.welcomed,
        prefs: sanitizePrefs(saved.prefs),
        windows,
        focusOrder: order,
        zTop: z,
      };
    }
    case "launch": {
      const existing = state.windows[action.id];
      if (existing) return raise(state, action.id, { status: "open" });
      const next: OSState = {
        ...state,
        windows: {
          ...state.windows,
          [action.id]: { id: action.id, status: "open", maximized: false, rect: action.rect, z: state.zTop },
        },
      };
      return raise(next, action.id);
    }
    case "focus": {
      if (activeAppOf(state) === action.id) return state;
      return raise(state, action.id);
    }
    case "close": {
      const windows = { ...state.windows };
      delete windows[action.id];
      return {
        ...state,
        windows,
        focusOrder: state.focusOrder.filter((x) => x !== action.id),
        exit: { ...state.exit, [action.id]: "close" },
      };
    }
    case "minimize": {
      const win = state.windows[action.id];
      if (!win) return state;
      return {
        ...state,
        windows: { ...state.windows, [action.id]: { ...win, status: "minimized" } },
        exit: { ...state.exit, [action.id]: "minimize" },
      };
    }
    case "zoom": {
      const win = state.windows[action.id];
      if (!win) return state;
      const patch: Partial<WindowState> = win.maximized
        ? { maximized: false, rect: win.restoreRect ?? win.rect, restoreRect: undefined }
        : { maximized: true, restoreRect: win.rect, rect: action.area };
      return raise(state, action.id, patch);
    }
    case "rect": {
      const win = state.windows[action.id];
      if (!win) return state;
      return { ...state, windows: { ...state.windows, [action.id]: { ...win, rect: action.rect } } };
    }
    case "cycle": {
      const open = state.focusOrder.filter((id) => state.windows[id]?.status === "open");
      if (open.length < 2) return state;
      return raise(state, open[0]);
    }
    case "pref":
      return { ...state, prefs: { ...state.prefs, ...action.patch } };
    case "ui":
      return { ...state, ui: { ...state.ui, ...action.patch } };
    case "welcomed":
      return { ...state, welcomed: true };
    case "reset":
      return { ...state, windows: {}, focusOrder: [], exit: {} };
  }
}

/* ── Geometry ─────────────────────────────────────────────────────────────── */

export function workArea(): Rect {
  return { x: 0, y: MENUBAR_H, w: window.innerWidth, h: window.innerHeight - MENUBAR_H };
}

function clampRect(r: Rect, area: Rect): Rect {
  const w = Math.min(r.w, area.w - 24);
  const h = Math.min(r.h, area.h - 24);
  return {
    w,
    h,
    x: Math.min(Math.max(r.x, 12 - w + 120), area.x + area.w - 120),
    y: Math.min(Math.max(r.y, area.y), area.y + area.h - 60),
  };
}

function initialRect(id: AppId, count: number): Rect {
  const area = workArea();
  const app = APPS[id];
  const w = Math.min(app.size.w, area.w - 48);
  const h = Math.min(app.size.h, area.h - DOCK_BAND - 24);
  const x = Math.round((area.w - w) / 2) + 60 + count * CASCADE;
  const y = area.y + Math.round((area.h - DOCK_BAND - h) / 2) + count * CASCADE - 10;
  return clampRect({ x, y, w, h }, area);
}

export function maximizedRect(): Rect {
  const area = workArea();
  return { x: 12, y: area.y + 8, w: area.w - 24, h: area.h - 8 - DOCK_BAND };
}

/** Phone-width layout: windows become full-screen sheets (docs/frontend.md §15.3). */
const MOBILE_QUERY = "(max-width: 767px)";
export function useMobile(): boolean {
  return useSyncExternalStore(
    (cb) => {
      const mq = window.matchMedia(MOBILE_QUERY);
      mq.addEventListener("change", cb);
      return () => mq.removeEventListener("change", cb);
    },
    () => window.matchMedia(MOBILE_QUERY).matches,
    () => false,
  );
}

/* ── Context ──────────────────────────────────────────────────────────────── */

interface OSApi {
  state: OSState;
  activeId: AppId | null;
  launch: (id: AppId) => void;
  focus: (id: AppId) => void;
  close: (id: AppId) => void;
  minimize: (id: AppId) => void;
  zoom: (id: AppId) => void;
  setRect: (id: AppId, rect: Rect) => void;
  cycle: () => void;
  setPref: (patch: Partial<Prefs>) => void;
  setUI: (patch: Partial<UIState>) => void;
  resetLayout: () => void;
  /** Marks first-run done (the desktop then opens the Assistant once). */
  markWelcomed: () => void;
}

const OSContext = createContext<OSApi | null>(null);

export function useOS(): OSApi {
  const ctx = useContext(OSContext);
  if (!ctx) throw new Error("useOS must be used inside <OSProvider>");
  return ctx;
}

export function OSProvider({ children }: { children: ReactNode }) {
  const [state, dispatch] = useReducer(reducer, initialState);
  const stateRef = useRef(state);
  useEffect(() => {
    stateRef.current = state;
  }, [state]);

  const launch = useCallback((id: AppId) => {
    const count = Object.keys(stateRef.current.windows).length;
    dispatch({ type: "launch", id, rect: initialRect(id, count) });
  }, []);
  const focus = useCallback((id: AppId) => dispatch({ type: "focus", id }), []);
  const close = useCallback((id: AppId) => dispatch({ type: "close", id }), []);
  const minimize = useCallback((id: AppId) => dispatch({ type: "minimize", id }), []);
  const zoom = useCallback((id: AppId) => dispatch({ type: "zoom", id, area: maximizedRect() }), []);
  const setRect = useCallback((id: AppId, rect: Rect) => dispatch({ type: "rect", id, rect }), []);
  const cycle = useCallback(() => dispatch({ type: "cycle" }), []);
  const setPref = useCallback((patch: Partial<Prefs>) => dispatch({ type: "pref", patch }), []);
  const setUI = useCallback((patch: Partial<UIState>) => dispatch({ type: "ui", patch }), []);
  const resetLayout = useCallback(() => dispatch({ type: "reset" }), []);
  const markWelcomed = useCallback(() => dispatch({ type: "welcomed" }), []);

  // Hydrate saved prefs and layout after mount (Cache Components: no client-only
  // values during prerender). First visit ever opens the Assistant.
  useEffect(() => {
    let saved: Saved | null = null;
    try {
      saved = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? "null");
    } catch {
      saved = null;
    }
    dispatch({ type: "hydrate", saved, area: workArea() });
  }, []);

  // `open_app` tool calls from any agent launch real windows.
  useEffect(() => {
    setAppLauncher(launch);
    return () => setAppLauncher(null);
  }, [launch]);

  // Persist (debounced).
  useEffect(() => {
    if (!state.hydrated) return;
    const t = setTimeout(() => {
      try {
        const windows: Saved["windows"] = {};
        for (const [id, w] of Object.entries(state.windows)) {
          if (!w) continue;
          windows[id as AppId] = {
            id: w.id,
            status: w.status,
            maximized: w.maximized,
            rect: w.rect,
            restoreRect: w.restoreRect,
          };
        }
        const saved: Saved = { v: 1, prefs: state.prefs, welcomed: state.welcomed, windows, order: state.focusOrder };
        localStorage.setItem(STORAGE_KEY, JSON.stringify(saved));
      } catch {
        /* storage blocked: the layout simply does not persist */
      }
    }, 300);
    return () => clearTimeout(t);
  }, [state.hydrated, state.prefs, state.windows, state.welcomed, state.focusOrder]);

  // Theme + accessibility attributes on <html>.
  const { theme, clarity, reduceMotion, reduceTransparency } = state.prefs;
  useEffect(() => {
    const root = document.documentElement;
    const mq = window.matchMedia("(prefers-color-scheme: light)");
    const apply = () => {
      root.dataset.theme = theme === "auto" ? (mq.matches ? "light" : "dark") : theme;
    };
    apply();
    if (theme !== "auto") return;
    mq.addEventListener("change", apply);
    return () => mq.removeEventListener("change", apply);
  }, [theme]);
  useEffect(() => {
    const root = document.documentElement;
    root.style.setProperty("--blur", String(clarity));
    root.dataset.reduceMotion = String(reduceMotion);
    root.dataset.reduceTransparency = String(reduceTransparency);
  }, [clarity, reduceMotion, reduceTransparency]);

  // Dismiss popovers on Escape / outside press. Window shortcuts use the Option
  // layer because browsers reserve most Cmd/Ctrl combinations.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const s = stateRef.current;
      if ((e.metaKey || e.ctrlKey) && !e.altKey && e.key.toLowerCase() === "k") {
        e.preventDefault();
        dispatch({ type: "ui", patch: { spotlight: !s.ui.spotlight, menu: null, controlCenter: false } });
        return;
      }
      if (e.key === "Escape") {
        if (s.ui.menu || s.ui.controlCenter) dispatch({ type: "ui", patch: { menu: null, controlCenter: false } });
        return;
      }
      if (!e.altKey || e.metaKey || e.ctrlKey) return;
      const active = activeAppOf(s);
      if (e.code === "Backquote") {
        e.preventDefault();
        dispatch({ type: "cycle" });
      } else if (active && e.code === "KeyW") {
        e.preventDefault();
        dispatch({ type: "close", id: active });
      } else if (active && e.code === "KeyM") {
        e.preventDefault();
        dispatch({ type: "minimize", id: active });
      } else if (active && e.code === "KeyF") {
        e.preventDefault();
        dispatch({ type: "zoom", id: active, area: maximizedRect() });
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  const api = useMemo<OSApi>(
    () => ({
      state,
      activeId: activeAppOf(state),
      launch,
      focus,
      close,
      minimize,
      zoom,
      setRect,
      cycle,
      setPref,
      setUI,
      resetLayout,
      markWelcomed,
    }),
    [state, launch, focus, close, minimize, zoom, setRect, cycle, setPref, setUI, resetLayout, markWelcomed],
  );

  return (
    <OSContext.Provider value={api}>
      <MotionConfig reducedMotion={reduceMotion ? "always" : "user"}>{children}</MotionConfig>
    </OSContext.Provider>
  );
}
