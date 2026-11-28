"use client";

import clsx from "clsx";
import { useCallback, useEffect, useRef, useState, type ClipboardEvent as ReactClipboard } from "react";
import { browserResize, browserSend, onFrame, type FrameData } from "@/hooks/useRemoteBrowser";

/* The remote page, painted on a canvas. Frames are decoded to ImageBitmaps by the store and drawn
   straight to the 2D context (no React state, no object URLs, so nothing to leak or flicker).
   Pointer coordinates map from the displayed canvas back to the frame's page-pixel space. */

const BUTTONS = ["left", "middle", "right"] as const;

export default function RemoteScreen({ frameW, frameH, interactive }: { frameW: number; frameH: number; interactive: boolean }) {
  const box = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const kbd = useRef<HTMLTextAreaElement>(null);
  const frame = useRef<FrameData | null>(null);
  const [focused, setFocused] = useState(false);
  const [fit, setFit] = useState({ w: 0, h: 0 });
  const composing = useRef(false);

  const paint = useCallback((f: FrameData | null) => {
    const c = canvas.current;
    if (!c || !f) return;
    if (c.width !== f.w || c.height !== f.h) {
      c.width = f.w;
      c.height = f.h;
    }
    c.getContext("2d", { alpha: false })?.drawImage(f.bitmap, 0, 0, f.w, f.h);
  }, []);

  useEffect(
    () =>
      onFrame((f) => {
        frame.current = f;
        paint(f);
      }),
    [paint],
  );

  // Fit the frame inside the content box (contain), and tell the server the box size (debounced).
  useEffect(() => {
    const el = box.current;
    if (!el) return;
    let t: ReturnType<typeof setTimeout> | undefined;
    const ro = new ResizeObserver(() => {
      const r = el.getBoundingClientRect();
      setFit({ w: r.width, h: r.height });
      clearTimeout(t);
      t = setTimeout(() => {
        const w = Math.round(r.width);
        const h = Math.round(r.height);
        if (w >= 200 && h >= 120) browserResize(w, h);
      }, 180);
    });
    ro.observe(el);
    return () => {
      ro.disconnect();
      clearTimeout(t);
    };
  }, []);

  // Size the canvas box to the frame's aspect, scaled to fit.
  const aspect = frameW && frameH ? frameW / frameH : 0;
  let cw = fit.w;
  let ch = fit.h;
  if (aspect && fit.w && fit.h) {
    if (fit.w / fit.h > aspect) cw = fit.h * aspect;
    else ch = fit.w / aspect;
  }

  const toPage = (e: { clientX: number; clientY: number }) => {
    const r = canvas.current!.getBoundingClientRect();
    const fw = frame.current?.w ?? frameW;
    const fh = frame.current?.h ?? frameH;
    return { x: Math.round(((e.clientX - r.left) / r.width) * fw), y: Math.round(((e.clientY - r.top) / r.height) * fh) };
  };

  // Mouse move: at most one message per ~25ms, trailing edge kept so the pointer never lags behind.
  const moveTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const lastMove = useRef(0);
  const queued = useRef<{ x: number; y: number } | null>(null);
  const flushMove = () => {
    moveTimer.current = undefined;
    const q = queued.current;
    queued.current = null;
    if (q) {
      lastMove.current = performance.now();
      browserSend({ t: "mouse", type: "move", ...q });
    }
  };
  useEffect(() => () => clearTimeout(moveTimer.current), []);

  const onMove = (e: React.PointerEvent) => {
    if (!interactive) return;
    queued.current = toPage(e);
    if (moveTimer.current === undefined) moveTimer.current = setTimeout(flushMove, Math.max(0, 25 - (performance.now() - lastMove.current)));
  };
  const onDown = (e: React.PointerEvent) => {
    if (!interactive) return;
    e.preventDefault();
    kbd.current?.focus({ preventScroll: true });
    (e.currentTarget as HTMLElement).setPointerCapture?.(e.pointerId);
    clearTimeout(moveTimer.current);
    flushMove();
    browserSend({ t: "mouse", type: "down", ...toPage(e), button: BUTTONS[e.button] ?? "left" });
  };
  const onUp = (e: React.PointerEvent) => {
    if (!interactive) return;
    clearTimeout(moveTimer.current);
    flushMove();
    browserSend({ t: "mouse", type: "up", ...toPage(e), button: BUTTONS[e.button] ?? "left" });
  };

  // Wheel needs a non-passive listener so the page, not the Lumia window, scrolls.
  useEffect(() => {
    const el = canvas.current;
    if (!el || !interactive) return;
    let dx = 0;
    let dy = 0;
    let at = { x: 0, y: 0 };
    let raf = 0;
    const flush = () => {
      raf = 0;
      browserSend({ t: "mouse", type: "wheel", x: at.x, y: at.y, dx, dy });
      dx = dy = 0;
    };
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      const k = e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? 400 : 1;
      dx += e.deltaX * k;
      dy += e.deltaY * k;
      const r = el.getBoundingClientRect();
      const fw = frame.current?.w ?? frameW;
      const fh = frame.current?.h ?? frameH;
      at = { x: Math.round(((e.clientX - r.left) / r.width) * fw), y: Math.round(((e.clientY - r.top) / r.height) * fh) };
      if (!raf) raf = requestAnimationFrame(flush);
    };
    el.addEventListener("wheel", onWheel, { passive: false });
    return () => {
      el.removeEventListener("wheel", onWheel);
      cancelAnimationFrame(raf);
    };
  }, [interactive, frameW, frameH]);

  const onKey = (e: React.KeyboardEvent, type: "down" | "up") => {
    if (!interactive) return;
    if (e.key === "Escape" && type === "down") {
      kbd.current?.blur(); // release the page so Lumia shortcuts and Tab work again
      return;
    }
    if (composing.current || e.nativeEvent.isComposing || e.key === "Process") return;
    // Lumia's own layer (Alt+W, Alt+`, Ctrl/Cmd+K) is never forwarded or swallowed.
    if ((e.altKey && !e.ctrlKey) || ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "k")) return;
    const mod = e.ctrlKey || e.metaKey;
    if (mod && e.key.toLowerCase() === "v") {
      // Paste goes through the clipboard, not as a key chord.
      e.preventDefault();
      if (type === "down") void navigator.clipboard?.readText().then((text) => text && browserSend({ t: "text", text }), () => {});
      return;
    }
    e.preventDefault();
    const printable = e.key.length === 1 && !mod;
    browserSend({ t: "key", type, key: e.key, code: e.code, text: printable && type === "down" ? e.key : e.key === "Enter" && type === "down" ? "\r" : undefined });
  };

  const onPaste = (e: ReactClipboard) => {
    // Browser-initiated paste (context menu, mobile) lands here.
    const text = e.clipboardData.getData("text");
    e.preventDefault();
    if (text) browserSend({ t: "text", text });
  };

  return (
    <div ref={box} className="relative grid size-full place-items-center overflow-hidden bg-[var(--glass-content)]">
      <canvas
        ref={canvas}
        role="application"
        aria-label="Remote web page. Click to type into it; press Escape to leave the page and return to Lumia shortcuts."
        style={{ width: cw || undefined, height: ch || undefined, cursor: interactive ? "default" : "not-allowed", touchAction: "none" }}
        className={clsx("block bg-white", !aspect && "hidden")}
        onPointerMove={onMove}
        onPointerDown={onDown}
        onPointerUp={onUp}
        onContextMenu={(e) => e.preventDefault()}
      />
      {/* Hidden text target: real focus lives here so keys, paste and IME composition work. */}
      <textarea
        ref={kbd}
        aria-label="Keyboard input for the remote page"
        autoCapitalize="off"
        autoComplete="off"
        spellCheck={false}
        onKeyDown={(e) => onKey(e, "down")}
        onKeyUp={(e) => onKey(e, "up")}
        onPaste={onPaste}
        onCompositionStart={() => (composing.current = true)}
        onCompositionEnd={(e) => {
          composing.current = false;
          if (e.data) browserSend({ t: "text", text: e.data });
          e.currentTarget.value = "";
        }}
        onFocus={() => setFocused(true)}
        onBlur={() => setFocused(false)}
        className="pointer-events-none absolute top-0 left-0 size-px resize-none opacity-0"
      />
      {focused && <div aria-hidden className="pointer-events-none absolute inset-0 ring-2 ring-[var(--accent)] ring-inset" />}
    </div>
  );
}
