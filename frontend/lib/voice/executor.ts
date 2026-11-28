"use client";

/**
 * The single place OS actions from voice (local grammar) and from the backend (`os_command` UI
 * events) are executed. Allowlist only: unknown actions or malformed args do nothing.
 */

import { island } from "@/components/island/island";
import { APPS, resolveAppId } from "@/lib/apps";
import type { AppId, Prefs, WallpaperPref } from "@/lib/types";
import type { OSState } from "@/hooks/useOS";
import { matchApp, type AppInfo, type VoiceCommand } from "./commands";

export const OS_ACTIONS = [
  "open_app",
  "close_app",
  "minimize_app",
  "zoom_app",
  "focus_app",
  "set_theme",
  "set_wallpaper",
  "show_desktop",
  "spotlight",
] as const;
export type OsAction = (typeof OS_ACTIONS)[number];

export interface OsCommand {
  action: string;
  args?: Record<string, unknown>;
}

export interface ExecResult {
  ok: boolean;
  /** Short human line for the island ("Opening IDE"). */
  say: string;
  /** Set when the action needs a yes/no first; call `run` once confirmed. */
  confirm?: { prompt: string; run: () => ExecResult };
}

/** What the executor needs from the OS shell (hooks/useOS): registered by the island. */
export interface OsBridge {
  launch: (id: AppId) => void;
  focus: (id: AppId) => void;
  close: (id: AppId) => void;
  minimize: (id: AppId) => void;
  zoom: (id: AppId) => void;
  setPref: (patch: Partial<Prefs>) => void;
  setUI: (patch: { spotlight?: boolean; menu?: string | null; controlCenter?: boolean }) => void;
  getState: () => OSState;
}

let bridge: OsBridge | null = null;
export function setOsBridge(b: OsBridge | null) {
  bridge = b;
}
export function hasOsBridge() {
  return bridge !== null;
}

export const APP_CATALOG: AppInfo[] = Object.values(APPS).map((a) => ({ id: a.id, name: a.name, short: a.short }));

/** Closing these may lose unsaved work: ask first. */
const CONFIRM_CLOSE = new Set<AppId>(["ide", "video", "docs"]);

const ok = (say: string): ExecResult => ({ ok: true, say });
const no = (say: string): ExecResult => ({ ok: false, say });

function appArg(args: Record<string, unknown>): AppId | "active" | null {
  const raw = args.app ?? args.app_name ?? args.app_id ?? args.name ?? args.id;
  if (raw === undefined || raw === null || raw === "" || raw === "active") return "active";
  if (typeof raw !== "string") return null;
  return (resolveAppId(raw) ?? (matchApp(raw, APP_CATALOG) as AppId | null)) ?? null;
}

function prefillSpotlight(query: string) {
  if (!query) return;
  let tries = 0;
  const tick = () => {
    const el = document.querySelector<HTMLInputElement | HTMLTextAreaElement>('[aria-controls="spotlight-list"]');
    if (el) {
      setNativeValue(el, query);
      return;
    }
    if (++tries < 20) requestAnimationFrame(tick);
  };
  requestAnimationFrame(tick);
}

/** Set a value on a React-controlled field so its onChange fires. */
export function setNativeValue(el: HTMLInputElement | HTMLTextAreaElement, value: string) {
  const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
  Object.getOwnPropertyDescriptor(proto, "value")?.set?.call(el, value);
  el.dispatchEvent(new Event("input", { bubbles: true }));
}

export function executeOsCommand(cmd: OsCommand): ExecResult {
  const b = bridge;
  if (!b) return no("Lumia is not ready yet");
  if (!(OS_ACTIONS as readonly string[]).includes(cmd.action)) return no("That action is not allowed");
  const args = cmd.args ?? {};
  const s = b.getState();
  const active = (() => {
    for (let i = s.focusOrder.length - 1; i >= 0; i--) if (s.windows[s.focusOrder[i]]?.status === "open") return s.focusOrder[i];
    return null;
  })();

  switch (cmd.action as OsAction) {
    case "open_app":
    case "focus_app": {
      const id = appArg(args);
      if (!id || id === "active") return no("Which app?");
      b.launch(id);
      return ok(`Opening ${APPS[id].short}`);
    }
    case "close_app": {
      const raw = appArg(args);
      const id = raw === "active" ? active : raw;
      if (!id) return no(raw === "active" ? "No window to close" : "Which app?");
      if (!s.windows[id]) return no(`${APPS[id].short} is not open`);
      const run = () => {
        b.close(id);
        return ok(`Closing ${APPS[id].short}`);
      };
      if (CONFIRM_CLOSE.has(id) && args.confirmed !== true) {
        return { ok: true, say: `Close ${APPS[id].short}?`, confirm: { prompt: `Close ${APPS[id].short}? Unsaved work may be lost.`, run } };
      }
      return run();
    }
    case "minimize_app": {
      const raw = appArg(args);
      const id = raw === "active" ? active : raw;
      if (!id || !s.windows[id]) return no("No window to minimize");
      b.minimize(id);
      return ok(`Minimizing ${APPS[id].short}`);
    }
    case "zoom_app": {
      const raw = appArg(args);
      const id = raw === "active" ? active : raw;
      const win = id ? s.windows[id] : undefined;
      if (!id || !win) return no("No window to resize");
      const want = args.maximize === undefined ? !win.maximized : args.maximize === true;
      if (want === win.maximized) return ok(want ? "Already full size" : "Already restored");
      b.zoom(id);
      return ok(want ? `Maximizing ${APPS[id].short}` : `Restoring ${APPS[id].short}`);
    }
    case "set_theme": {
      const v = String(args.theme ?? args.value ?? "");
      if (v !== "light" && v !== "dark" && v !== "auto") return no("Unknown theme");
      b.setPref({ theme: v });
      return ok(v === "auto" ? "Following the system theme" : `${v[0].toUpperCase()}${v.slice(1)} mode`);
    }
    case "set_wallpaper": {
      const v = String(args.wallpaper ?? args.name ?? args.value ?? "") as WallpaperPref;
      if (!["auto", "obsidian", "dune", "ember"].includes(v)) return no("Unknown wallpaper");
      b.setPref({ wallpaper: v });
      return ok(`${v[0].toUpperCase()}${v.slice(1)} wallpaper`);
    }
    case "show_desktop": {
      let n = 0;
      for (const w of Object.values(s.windows)) {
        if (w && w.status === "open") {
          b.minimize(w.id);
          n++;
        }
      }
      return ok(n ? "Showing the desktop" : "Desktop is already clear");
    }
    case "spotlight": {
      b.setUI({ spotlight: true, menu: null, controlCenter: false });
      const q = typeof args.query === "string" ? args.query.slice(0, 200) : "";
      prefillSpotlight(q);
      return ok(q ? `Searching for ${q}` : "Search");
    }
  }
}

/** Map a grammar match to an OS command (null for the non-OS kinds). */
export function toOsCommand(cmd: VoiceCommand): OsCommand | null {
  if (cmd.kind !== "os") return null;
  const target = "target" in cmd ? (cmd.target.kind === "app" ? { app: cmd.target.id } : {}) : {};
  switch (cmd.action) {
    case "open_app":
    case "focus_app":
    case "close_app":
    case "minimize_app":
      return { action: cmd.action, args: target };
    case "zoom_app":
      return { action: cmd.action, args: { ...target, maximize: cmd.maximize } };
    case "set_theme":
      return { action: cmd.action, args: { theme: cmd.theme } };
    case "set_wallpaper":
      return { action: cmd.action, args: { wallpaper: cmd.wallpaper } };
    case "show_desktop":
      return { action: cmd.action };
    case "spotlight":
      return { action: cmd.action, args: { query: cmd.query } };
  }
}

/**
 * Entry point for `os_command` UI events streamed by any agent session
 * (`{type:"os_command", action, args}`). Risky actions show a confirmation in the island.
 */
export function handleOsCommandEvent(ev: { action?: unknown; args?: unknown }): ExecResult | null {
  if (typeof ev.action !== "string") return null;
  const args = ev.args && typeof ev.args === "object" && !Array.isArray(ev.args) ? (ev.args as Record<string, unknown>) : {};
  const res = executeOsCommand({ action: ev.action, args });
  if (res.confirm) {
    const { prompt, run } = res.confirm;
    island.confirm({ prompt, onYes: () => void run() });
  }
  return res;
}

/* ── Dictation into the focused chat composer ─────────────────────────────── */

function visible(el: Element | null): el is HTMLTextAreaElement | HTMLInputElement {
  return !!el && (el as HTMLElement).offsetParent !== null;
}

/** The composer speech should go into: the focused text field, else the front window's chat box. */
export function composerTarget(): HTMLTextAreaElement | HTMLInputElement | null {
  const a = document.activeElement;
  if (a && !a.closest("[data-island]") && (a instanceof HTMLTextAreaElement || (a instanceof HTMLInputElement && ["text", "search", ""].includes(a.type)))) {
    return a;
  }
  if (bridge) {
    const s = bridge.getState();
    for (let i = s.focusOrder.length - 1; i >= 0; i--) {
      const id = s.focusOrder[i];
      if (s.windows[id]?.status !== "open") continue;
      const el = document.querySelector(`[role=dialog][aria-label="${APPS[id].name}"] textarea[aria-label="Message"]`);
      if (visible(el)) return el;
      break;
    }
  }
  return null;
}

/** True when a text field already has focus (so unmatched speech should be typed, not asked). */
export function composerFocused(): boolean {
  const a = document.activeElement;
  return !!a && !a.closest("[data-island]") && (a instanceof HTMLTextAreaElement || (a instanceof HTMLInputElement && ["text", "search", ""].includes(a.type)));
}

export function dictate(text: string): ExecResult {
  const el = composerTarget();
  if (!el) return no("Click a text box first");
  const cur = el.value;
  setNativeValue(el, cur && !/\s$/.test(cur) ? `${cur} ${text}` : cur + text);
  el.focus();
  return ok("Typed");
}

export function sendComposer(): ExecResult {
  const el = composerTarget();
  if (!el) return no("Nothing to send");
  el.focus();
  el.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", code: "Enter", bubbles: true, cancelable: true }));
  return ok("Sent");
}
