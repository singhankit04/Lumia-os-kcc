"use client";

import clsx from "clsx";
import { AnimatePresence, motion } from "motion/react";
import Image from "next/image";
import { useEffect, useRef, useState } from "react";
import { useAuth } from "@/hooks/useAuth";
import { useOS } from "@/hooks/useOS";
import { APPS } from "@/lib/apps";
import type { ThemePref, WallpaperPref } from "@/lib/types";
import { codicon, Icon } from "./icons/Icon";
import MicIndicator from "./island/MicIndicator";
import { GlassLayer, MenuList, PillSlider, Popover, Tile, type MenuEntry } from "./ui";

const ICON_AUTO = codicon("color-mode");
const ICON_LIGHT = codicon("circle-large");
const ICON_DARK = codicon("circle-large-filled");
const ICON_WALLPAPER = codicon("symbol-color");
const ICON_LAYERS = codicon("layers");
const ICON_MOTION = codicon("play");
const ICON_MOTION_OFF = codicon("debug-pause");
const ICON_CLARITY = codicon("eye");

const THEMES: { id: ThemePref; label: string }[] = [
  { id: "auto", label: "Auto" },
  { id: "light", label: "Light" },
  { id: "dark", label: "Dark" },
];
export const WALLPAPERS: { id: WallpaperPref; label: string }[] = [
  { id: "auto", label: "Auto" },
  { id: "obsidian", label: "Obsidian" },
  { id: "dune", label: "Dune" },
  { id: "ember", label: "Ember" },
];

/** Entries shared by the Lumia menu, View menu and the desktop context menu. */
export function useAppearanceEntries(): MenuEntry[] {
  const { state, setPref } = useOS();
  return [
    { kind: "label", text: "Appearance" },
    ...THEMES.map<MenuEntry>((t) => ({
      kind: "item",
      label: t.label,
      checked: state.prefs.theme === t.id,
      onSelect: () => setPref({ theme: t.id }),
    })),
  ];
}

export function useWallpaperEntries(): MenuEntry[] {
  const { state, setPref } = useOS();
  return [
    { kind: "label", text: "Wallpaper" },
    ...WALLPAPERS.map<MenuEntry>((w) => ({
      kind: "item",
      label: w.label,
      checked: state.prefs.wallpaper === w.id,
      onSelect: () => setPref({ wallpaper: w.id }),
    })),
  ];
}

function Clock() {
  // Resolved after mount: Cache Components forbids reading "now" during prerender.
  const [now, setNow] = useState<Date | null>(null);
  useEffect(() => {
    let t: ReturnType<typeof setTimeout>;
    const tick = () => {
      const d = new Date();
      setNow(d);
      t = setTimeout(tick, 60_000 - (d.getSeconds() * 1000 + d.getMilliseconds()));
    };
    tick();
    return () => clearTimeout(t);
  }, []);
  const date = now ? now.toLocaleDateString("en-US", { weekday: "short", day: "numeric", month: "short" }) : "";
  const time = now ? now.toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" }) : "";
  return (
    <span suppressHydrationWarning className="tnum px-1.5 text-right whitespace-pre text-fg">
      <span className="hidden sm:inline">{date}  </span>
      {time}
    </span>
  );
}

function ControlCenter({ onClose }: { onClose: () => void }) {
  const { state, setPref } = useOS();
  const { prefs } = state;
  const [view, setView] = useState<"main" | "wallpaper">("main");
  const ThemeIcon = prefs.theme === "light" ? ICON_LIGHT : prefs.theme === "dark" ? ICON_DARK : ICON_AUTO;
  const nextTheme: ThemePref = prefs.theme === "auto" ? "light" : prefs.theme === "light" ? "dark" : "auto";
  const cap = (s: string) => s[0].toUpperCase() + s.slice(1);

  return (
    <Popover label="Control Center" className="w-[320px]">
      {view === "main" ? (
        <div className="grid grid-cols-2 gap-2.5 p-3">
          <Tile
            icon={ThemeIcon}
            title="Appearance"
            subtitle={cap(prefs.theme)}
            on={prefs.theme !== "auto"}
            onClick={() => setPref({ theme: nextTheme })}
          />
          <Tile icon={ICON_WALLPAPER} title="Wallpaper" subtitle={cap(prefs.wallpaper)} onClick={() => setView("wallpaper")} />
          <Tile
            icon={ICON_LAYERS}
            title="Transparency"
            subtitle={prefs.reduceTransparency ? "Reduced" : "Full"}
            on={prefs.reduceTransparency}
            onClick={() => setPref({ reduceTransparency: !prefs.reduceTransparency })}
          />
          <Tile
            icon={prefs.reduceMotion ? ICON_MOTION_OFF : ICON_MOTION}
            title="Motion"
            subtitle={prefs.reduceMotion ? "Reduced" : "Full"}
            on={prefs.reduceMotion}
            onClick={() => setPref({ reduceMotion: !prefs.reduceMotion })}
          />
          <div className="col-span-2">
            <PillSlider
              icon={ICON_CLARITY}
              label="Glass clarity"
              value={prefs.clarity}
              min={0.6}
              max={1.4}
              step={0.05}
              onChange={(clarity) => setPref({ clarity })}
            />
          </div>
          {/* Agent activity: the "now playing" slot. Live once sessions exist. */}
          <div className="control col-span-2 flex items-center gap-3 rounded-[18px] p-2.5">
            <Image src="/brand/lumia-mark-128.png" alt="" width={128} height={100} className="mark h-7 w-auto opacity-80" />
            <div className="min-w-0">
              <div className="truncate text-[13px] leading-tight font-semibold">All quiet</div>
              <div className="truncate text-[11.5px] leading-tight text-fg-2">No agents are running</div>
            </div>
          </div>
        </div>
      ) : (
        <div className="p-3">
          <button onClick={() => setView("main")} className="mb-2 flex items-center gap-1 text-[13px] font-semibold text-fg-2 hover:text-fg">
            <Icon name="chevron-left" size={16} /> Wallpaper
          </button>
          <div className="grid grid-cols-2 gap-2.5">
            {WALLPAPERS.map((w) => (
              <button
                key={w.id}
                aria-pressed={prefs.wallpaper === w.id}
                onClick={() => {
                  setPref({ wallpaper: w.id });
                  onClose();
                }}
                className="group text-left"
              >
                <span
                  className={clsx(
                    "relative block h-16 overflow-hidden rounded-[14px] transition-shadow",
                    prefs.wallpaper === w.id ? "shadow-[0_0_0_2px_var(--ring)]" : "shadow-[inset_0_0_0_.5px_var(--edge)]",
                  )}
                >
                  <span className="wp" data-wp={w.id} />
                </span>
                <span className="mt-1 block px-0.5 text-[12px] font-medium">{w.label}</span>
              </button>
            ))}
          </div>
        </div>
      )}
    </Popover>
  );
}

export default function MenuBar() {
  const { state, activeId, setUI, close, minimize, zoom, cycle, launch, focus, resetLayout } = useOS();
  const { menu, controlCenter } = state.ui;
  const ref = useRef<HTMLElement>(null);
  const appearance = useAppearanceEntries();
  const { user, logout } = useAuth();
  const closeAll = () => setUI({ menu: null, controlCenter: false });

  useEffect(() => {
    if (!menu && !controlCenter) return;
    const onDown = (e: PointerEvent) => {
      if (!ref.current?.contains(e.target as Node)) setUI({ menu: null, controlCenter: false });
    };
    document.addEventListener("pointerdown", onDown);
    return () => document.removeEventListener("pointerdown", onDown);
  }, [menu, controlCenter, setUI]);

  const openWindows = Object.values(state.windows).filter((w) => !!w);
  const menus: Record<string, MenuEntry[]> = {
    Lumia: [
      { kind: "label", text: user ? user.name : "Lumia OS" },
      { kind: "item", label: "Settings…", onSelect: () => launch("settings") },
      { kind: "sep" },
      ...appearance,
      { kind: "sep" },
      { kind: "item", label: "Reset Layout", onSelect: resetLayout },
      { kind: "sep" },
      { kind: "item", label: "Log Out", onSelect: () => void logout() },
    ],
    File: [
      { kind: "item", label: "Close Window", hint: "⌥W", disabled: !activeId, onSelect: () => activeId && close(activeId) },
    ],
    View: [
      ...appearance,
      { kind: "sep" },
      { kind: "item", label: "Full Size", hint: "⌥F", disabled: !activeId, onSelect: () => activeId && zoom(activeId) },
    ],
    Window: [
      { kind: "item", label: "Minimize", hint: "⌥M", disabled: !activeId, onSelect: () => activeId && minimize(activeId) },
      { kind: "item", label: "Cycle Windows", hint: "⌥`", disabled: openWindows.length < 2, onSelect: cycle },
      ...(openWindows.length
        ? ([{ kind: "sep" }] as MenuEntry[]).concat(
            openWindows.map<MenuEntry>((w) => ({
              kind: "item",
              label: APPS[w!.id].name,
              checked: w!.id === activeId,
              onSelect: () => (w!.status === "open" ? focus(w!.id) : launch(w!.id)),
            })),
          )
        : []),
    ],
  };

  const trigger = (name: string, content: React.ReactNode, strong?: boolean) => (
    <div className="relative">
      <button
        aria-haspopup="menu"
        aria-expanded={menu === name}
        onClick={() => setUI({ menu: menu === name ? null : name, controlCenter: false })}
        onPointerEnter={() => menu && menu !== name && setUI({ menu: name })}
        className={clsx(
          "flex h-[22px] items-center rounded-md px-2",
          strong ? "font-semibold" : "font-medium",
          menu === name && "bg-[var(--glass-selected)]",
        )}
      >
        {content}
      </button>
      <AnimatePresence>
        {menu === name && (
          <motion.div
            initial={{ opacity: 0, scale: 0.97 }}
            animate={{ opacity: 1, scale: 1 }}
            exit={{ opacity: 0, scale: 0.98, transition: { duration: 0.1 } }}
            transition={{ duration: 0.2, ease: [0.16, 1, 0.3, 1] }}
            style={{ transformOrigin: "top left" }}
            className="absolute top-[30px] left-0 z-20"
          >
            <Popover label={name}>
              <MenuList entries={menus[name]} onDone={closeAll} />
            </Popover>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );

  return (
    <header
      ref={ref}
      role="menubar"
      className="fixed inset-x-0 top-0 z-[1000] h-7 text-[13px] select-none"
    >
      <GlassLayer variant="glass-bar" />
      <div className="relative z-10 flex h-full items-center justify-between px-2">
        <div className="flex items-center gap-0.5">
          {trigger(
            "Lumia",
            <Image src="/brand/lumia-mark-128.png" alt="Lumia" width={128} height={100} priority className="mark h-[14px] w-auto" />,
          )}
          <span className="hidden max-w-[22vw] truncate px-2 font-semibold sm:inline">{activeId ? APPS[activeId].name : "Lumia OS"}</span>
          {/* the notch owns the top-center: text menus only where they clear it */}
          <div className="hidden items-center gap-0.5 lg:flex">
            {trigger("File", "File")}
            {trigger("View", "View")}
            {trigger("Window", "Window")}
          </div>
        </div>

        <div className="relative flex items-center gap-1">
          <MicIndicator />
          <button
            aria-label="Spotlight search"
            title="Search (Ctrl K)"
            onClick={() => setUI({ spotlight: true, menu: null, controlCenter: false })}
            className="grid h-[22px] w-7 place-items-center rounded-md"
          >
            <Icon name="search" size={15} />
          </button>
          <button
            aria-label="Control Center"
            aria-expanded={controlCenter}
            onClick={() => setUI({ controlCenter: !controlCenter, menu: null })}
            className={clsx("grid h-[22px] w-7 place-items-center rounded-md", controlCenter && "bg-[var(--glass-selected)]")}
          >
            <Icon name="settings" size={15} />
          </button>
          <Clock />
          <AnimatePresence>
            {controlCenter && (
              <motion.div
                initial={{ opacity: 0, scale: 0.97 }}
                animate={{ opacity: 1, scale: 1 }}
                exit={{ opacity: 0, scale: 0.98, transition: { duration: 0.1 } }}
                transition={{ duration: 0.2, ease: [0.16, 1, 0.3, 1] }}
                style={{ transformOrigin: "top right" }}
                className="absolute top-[30px] right-0 z-20"
              >
                <ControlCenter onClose={closeAll} />
              </motion.div>
            )}
          </AnimatePresence>
        </div>
      </div>
    </header>
  );
}
