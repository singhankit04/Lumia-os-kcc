"use client";

import { AnimatePresence, motion } from "motion/react";
import clsx from "clsx";
import { Maximize2, Minimize2, Minus, X } from "lucide-react";
import { useMemo, useRef, useState, type PointerEvent as ReactPointerEvent } from "react";
import { DOCK_BAND, MENUBAR_H, useMobile, useOS } from "@/hooks/useOS";
import { APPS } from "@/lib/apps";
import type { AppId, ExitKind, Rect, WindowState } from "@/lib/types";
import { AppView } from "./apps";
import { GlassLayer } from "./ui";

const EASE = [0.16, 1, 0.3, 1] as const;
type Edge = "n" | "s" | "e" | "w" | "ne" | "nw" | "se" | "sw";

const HANDLES: { edge: Edge; className: string; cursor: string }[] = [
  { edge: "n", className: "inset-x-3 -top-[3px] h-[9px]", cursor: "ns-resize" },
  { edge: "s", className: "inset-x-3 -bottom-[3px] h-[9px]", cursor: "ns-resize" },
  { edge: "w", className: "inset-y-3 -left-[3px] w-[9px]", cursor: "ew-resize" },
  { edge: "e", className: "inset-y-3 -right-[3px] w-[9px]", cursor: "ew-resize" },
  { edge: "nw", className: "-top-[3px] -left-[3px] size-4", cursor: "nwse-resize" },
  { edge: "ne", className: "-top-[3px] -right-[3px] size-4", cursor: "nesw-resize" },
  { edge: "sw", className: "-bottom-[3px] -left-[3px] size-4", cursor: "nesw-resize" },
  { edge: "se", className: "-right-[3px] -bottom-[3px] size-4", cursor: "nwse-resize" },
];

/** Minimize shrinks toward the dock icon; close is a quick fade. `custom` is the
 *  exit kind, passed by AnimatePresence because the window is already unmounted. */
function variantsFor(id: AppId) {
  return {
    enter: { opacity: 0, scale: 0.94 },
    shown: { opacity: 1, scale: 1, transition: { duration: 0.24, ease: EASE } },
    leave: (exits?: Partial<Record<AppId, ExitKind>>) =>
      exits?.[id] === "minimize"
        ? { opacity: 0, scale: 0.12, transition: { duration: 0.26, ease: EASE } }
        : { opacity: 0, scale: 0.97, transition: { duration: 0.16, ease: EASE } },
  };
}

/** Where the window grows from and shrinks to: its dock icon. */
function originFromDock(id: AppId, rect: Rect): string {
  const icon = document.querySelector(`[data-dock-id="${id}"]`)?.getBoundingClientRect();
  if (!icon) return "50% 100%";
  return `${icon.x + icon.width / 2 - rect.x}px ${icon.y + icon.height / 2 - rect.y}px`;
}

function TrafficLights({ active, id }: { active: boolean; id: AppId }) {
  const { close, minimize, zoom, state } = useOS();
  const maximized = !!state.windows[id]?.maximized;
  const lights = [
    { label: "Close", color: "var(--tl-close)", Icon: X, run: () => close(id) },
    { label: "Minimize", color: "var(--tl-min)", Icon: Minus, run: () => minimize(id) },
    { label: maximized ? "Exit full size" : "Full size", color: "var(--tl-max)", Icon: maximized ? Minimize2 : Maximize2, run: () => zoom(id) },
  ];
  return (
    <div data-nodrag className="group/lights flex items-center gap-2 pl-4">
      {lights.map(({ label, color, Icon, run }) => (
        <button
          key={label}
          aria-label={label}
          onClick={run}
          className="grid size-3 place-items-center rounded-full text-black/60 transition-colors"
          style={{ background: active ? color : "var(--tl-off)", boxShadow: "inset 0 0 0 .5px rgb(0 0 0 / .22)" }}
        >
          <Icon size={8} strokeWidth={3} className="opacity-0 transition-opacity group-hover/lights:opacity-100" />
        </button>
      ))}
    </div>
  );
}

function Window({ win, active }: { win: WindowState; active: boolean }) {
  const app = APPS[win.id];
  const { focus, zoom, setRect } = useOS();
  const ref = useRef<HTMLDivElement>(null);
  const mobile = useMobile();
  const [origin] = useState(() => originFromDock(win.id, win.rect));
  const variants = useMemo(() => variantsFor(win.id), [win.id]);

  const interact = (e: ReactPointerEvent, edge: Edge | "move") => {
    if (e.button !== 0) return;
    focus(win.id);
    if (win.maximized || mobile) return;
    const el = ref.current;
    if (!el) return;
    const start = win.rect;
    const sx = e.clientX;
    const sy = e.clientY;
    let next: Rect = start;
    el.dataset.interacting = "true";

    const move = (ev: PointerEvent) => {
      const dx = ev.clientX - sx;
      const dy = ev.clientY - sy;
      let { x, y, w, h } = start;
      if (edge === "move") {
        x = Math.min(Math.max(start.x + dx, 80 - w), window.innerWidth - 80);
        y = Math.min(Math.max(start.y + dy, MENUBAR_H), window.innerHeight - 60);
      } else {
        if (edge.includes("e")) w = Math.max(app.min.w, start.w + dx);
        if (edge.includes("s")) h = Math.max(app.min.h, start.h + dy);
        if (edge.includes("w")) {
          w = Math.max(app.min.w, start.w - dx);
          x = start.x + (start.w - w);
        }
        if (edge.includes("n")) {
          h = Math.max(app.min.h, start.h - dy);
          y = Math.max(MENUBAR_H, start.y + (start.h - h));
          h = start.y + start.h - y;
        }
      }
      next = { x, y, w, h };
      el.style.left = `${x}px`;
      el.style.top = `${y}px`;
      el.style.width = `${w}px`;
      el.style.height = `${h}px`;
    };
    const up = () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      delete el.dataset.interacting;
      setRect(win.id, next);
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
  };

  return (
    <motion.div
      ref={ref}
      role="dialog"
      aria-label={app.name}
      data-kind={app.kind}
      data-app={win.id}
      onPointerDownCapture={() => focus(win.id)}
      variants={variants}
      initial="enter"
      animate="shown"
      exit="leave"
      className={clsx(
        "fixed flex flex-col rounded-[26px] [&[data-interacting=true]]:!transition-none",
        "transition-[left,top,width,height] duration-[240ms] ease-[var(--ease)]",
      )}
      style={
        mobile
          ? { left: 8, right: 8, top: MENUBAR_H + 8, height: `calc(100dvh - ${MENUBAR_H + 8 + DOCK_BAND}px)`, zIndex: win.z, transformOrigin: origin }
          : { left: win.rect.x, top: win.rect.y, width: win.rect.w, height: win.rect.h, zIndex: win.z, transformOrigin: origin }
      }
    >
      <GlassLayer variant="glass-window" radius={26} inactive={!active} />

      {/* Transparent toolbar band: drag handle, no separate title strip */}
      <div
        onPointerDown={(e) => {
          if ((e.target as HTMLElement).closest("[data-nodrag]")) return;
          interact(e, "move");
        }}
        onDoubleClick={(e) => {
          if (!(e.target as HTMLElement).closest("[data-nodrag]")) zoom(win.id);
        }}
        className="win-band relative z-10 flex h-11 shrink-0 items-center select-none"
      >
        <TrafficLights active={active} id={win.id} />
        <h2
          className={clsx(
            "pointer-events-none absolute inset-x-24 truncate text-center text-[13px] font-semibold transition-colors",
            active ? "text-fg" : "text-fg-2",
          )}
        >
          {app.name}
        </h2>
        {/* Apps portal their own toolbar here (see WindowToolbar); it replaces the centered title. */}
        <div data-win-toolbar={win.id} className="@container pointer-events-none absolute inset-y-0 right-3 left-[92px] flex items-center" />
      </div>

      {/* Content tier: concentric with the window (26 - 8 inset = 18) */}
      <div className="relative z-10 min-h-0 flex-1 p-2 pt-0">
        <div className="content-tier h-full overflow-hidden rounded-[18px]">
          <AppView appId={win.id} />
        </div>
      </div>

      {!win.maximized && !mobile &&
        HANDLES.map((h) => (
          <div
            key={h.edge}
            aria-hidden
            onPointerDown={(e) => interact(e, h.edge)}
            className={clsx("absolute z-20", h.className)}
            style={{ cursor: h.cursor, touchAction: "none" }}
          />
        ))}
    </motion.div>
  );
}

export function WindowLayer() {
  const { state, activeId } = useOS();
  const open = Object.values(state.windows).filter((w): w is WindowState => !!w && w.status === "open");
  return (
    <AnimatePresence custom={state.exit}>
      {open.map((w) => (
        <Window key={w.id} win={w} active={w.id === activeId} />
      ))}
    </AnimatePresence>
  );
}
