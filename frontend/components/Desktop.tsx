"use client";

import { AnimatePresence, motion } from "motion/react";
import Image from "next/image";
import { useCallback, useEffect, useState } from "react";
import { useOS } from "@/hooks/useOS";
import Dock from "./Dock";
import DynamicIsland from "./island/DynamicIsland";
import MediaPlayer from "./media/MediaPlayer";
import MenuBar, { useAppearanceEntries, useWallpaperEntries } from "./MenuBar";
import { MenuList, Popover, type MenuEntry } from "./ui";
import { WindowLayer } from "./Window";
import Spotlight from "./Spotlight";
import Wallpaper from "./Wallpaper";

/** Short boot: the logo on black and a thin progress line. Once per session,
 *  skippable, skipped entirely when the pre-paint script already marked it. */
function Boot() {
  const [gone, setGone] = useState(false);
  const finish = useCallback(() => {
    try {
      sessionStorage.setItem("lumia.booted", "1");
    } catch {
      /* ignore */
    }
    document.documentElement.dataset.boot = "skip";
    setGone(true);
  }, []);

  useEffect(() => {
    if (document.documentElement.dataset.boot === "skip") {
      // Already played this session: unmount without flashing.
      const raf = requestAnimationFrame(() => setGone(true));
      return () => cancelAnimationFrame(raf);
    }
    const reduce = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    const t = setTimeout(finish, reduce ? 0 : 1100);
    window.addEventListener("keydown", finish);
    window.addEventListener("pointerdown", finish);
    return () => {
      clearTimeout(t);
      window.removeEventListener("keydown", finish);
      window.removeEventListener("pointerdown", finish);
    };
  }, [finish]);

  return (
    <AnimatePresence>
      {!gone && (
        <motion.div
          className="boot fixed inset-0 z-[2000] grid place-items-center bg-[var(--ink-1000)]"
          exit={{ opacity: 0, transition: { duration: 0.24, ease: [0.16, 1, 0.3, 1] } }}
        >
          <div className="flex flex-col items-center gap-9">
            <Image
              src="/brand/lumia-logo-source.png"
              alt="Lumia"
              width={1826}
              height={1826}
              priority
              className="w-[min(34vmin,320px)] h-auto"
            />
            <div className="h-0.5 w-36 overflow-hidden rounded-full bg-[rgb(255_255_255/0.12)]">
              <div className="boot-bar h-full bg-[var(--lumen-400)]" />
            </div>
          </div>
        </motion.div>
      )}
    </AnimatePresence>
  );
}

export default function Desktop() {
  const { setUI, state, launch, markWelcomed } = useOS();
  const [ctx, setCtx] = useState<{ x: number; y: number } | null>(null);
  const appearance = useAppearanceEntries();
  const wallpaper = useWallpaperEntries();

  useEffect(() => {
    if (!ctx) return;
    const off = () => setCtx(null);
    window.addEventListener("pointerdown", off);
    window.addEventListener("keydown", off);
    return () => {
      window.removeEventListener("pointerdown", off);
      window.removeEventListener("keydown", off);
    };
  }, [ctx]);

  // First visit ever (after login): open the Assistant once.
  const { hydrated, welcomed } = state;
  useEffect(() => {
    if (!hydrated || welcomed) return;
    markWelcomed();
    launch("assistant");
  }, [hydrated, welcomed, markWelcomed, launch]);

  const entries: MenuEntry[] = [...appearance, { kind: "sep" }, ...wallpaper];

  return (
    <main
      className="fixed inset-0 overflow-hidden"
      onContextMenu={(e) => {
        if (!(e.target as HTMLElement).closest("[data-desktop]")) return;
        e.preventDefault();
        setUI({ menu: null, controlCenter: false });
        setCtx({ x: Math.min(e.clientX, window.innerWidth - 230), y: Math.min(e.clientY, window.innerHeight - 330) });
      }}
    >
      <Wallpaper />
      <MenuBar />
      <DynamicIsland />
      <WindowLayer />
      <Dock />
      <MediaPlayer />

      <AnimatePresence>
        {ctx && (
          <motion.div
            initial={{ opacity: 0, scale: 0.97 }}
            animate={{ opacity: 1, scale: 1 }}
            exit={{ opacity: 0, transition: { duration: 0.1 } }}
            transition={{ duration: 0.2, ease: [0.16, 1, 0.3, 1] }}
            style={{ position: "fixed", left: ctx.x, top: ctx.y, transformOrigin: "top left", zIndex: 1100 }}
            onPointerDown={(e) => e.stopPropagation()}
          >
            <Popover label="Desktop">
              <MenuList entries={entries} onDone={() => setCtx(null)} />
            </Popover>
          </motion.div>
        )}
      </AnimatePresence>

      <Spotlight open={state.ui.spotlight} onClose={() => setUI({ spotlight: false })} />
      <Boot />
    </main>
  );
}
