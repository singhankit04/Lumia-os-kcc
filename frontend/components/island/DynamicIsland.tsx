"use client";

import clsx from "clsx";
import { AnimatePresence, motion, useReducedMotion } from "motion/react";
import { Check, Mic, MicOff, Pause, Play, Send, Volume2, VolumeX, X } from "lucide-react";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { useActivity } from "@/hooks/useAgentSession";
import { useOS } from "@/hooks/useOS";
import { useVoice } from "@/hooks/useVoice";
import { APPS } from "@/lib/apps";
import { media, useMedia } from "../media/media";
import { island, useIsland } from "./island";
import VoiceRuntime from "./VoiceRuntime";

type View = "idle" | "listening" | "thinking" | "acting" | "speaking" | "activity" | "playing" | "toast" | "confirm" | "panel";

const EASE = [0.16, 1, 0.3, 1] as const;
const textW = (s: string, extra = 56) => Math.min(Math.max(s.length * 7 + extra, 180), 340);

/** Four bars that dance while audio plays and rest at a low line when paused. */
function Equalizer({ playing }: { playing: boolean }) {
  return (
    <span aria-hidden className="island-eq flex h-4 w-4 shrink-0 items-end justify-between text-[var(--accent)]" data-playing={playing}>
      <i />
      <i />
      <i />
      <i />
    </span>
  );
}

/** Bars driven by the mic analyser (listening) or a calm synthetic swell (speaking). */
function Wave({ mode, reduce }: { mode: "listen" | "speak"; reduce: boolean }) {
  const ref = useRef<HTMLCanvasElement>(null);
  const { getAnalyser, level } = useVoice();
  const levelRef = useRef(level);
  useEffect(() => {
    levelRef.current = level;
  });
  const stepped = reduce ? Math.round(level * 10) : 0;

  useEffect(() => {
    const cv = ref.current;
    if (!cv) return;
    const ctx = cv.getContext("2d");
    if (!ctx) return;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const W = 112;
    const H = 16;
    cv.width = W * dpr;
    cv.height = H * dpr;
    ctx.scale(dpr, dpr);
    const color = getComputedStyle(cv).color;
    const bars = 16;
    const gap = 3;
    const bw = (W - gap * (bars - 1)) / bars;
    const bins = new Uint8Array(32);
    let raf = 0;

    const draw = (t: number) => {
      ctx.clearRect(0, 0, W, H);
      const an = mode === "listen" ? getAnalyser() : null;
      if (an) an.getByteFrequencyData(bins.length >= an.frequencyBinCount ? bins.subarray(0, an.frequencyBinCount) : bins);
      ctx.fillStyle = color;
      for (let i = 0; i < bars; i++) {
        let v: number;
        if (an) v = bins[Math.min(2 + i, bins.length - 1)] / 255;
        else if (mode === "speak") v = reduce ? 0.35 : 0.3 + 0.28 * Math.sin(t / 170 + i * 0.7) * Math.sin(t / 530 + i * 0.3);
        else v = Math.min(1, levelRef.current * 1.2);
        // bell shape so the middle moves most; a 2px floor keeps the idle line visible
        const bell = 0.45 + 0.55 * Math.sin((Math.PI * (i + 0.5)) / bars);
        const h = Math.max(2, Math.min(H, v * bell * H * 1.4));
        ctx.beginPath();
        ctx.roundRect(i * (bw + gap), (H - h) / 2, bw, h, bw / 2);
        ctx.fill();
      }
      if (!reduce) raf = requestAnimationFrame(draw);
    };
    raf = requestAnimationFrame(draw);
    return () => cancelAnimationFrame(raf);
    // `stepped` re-runs the effect only when motion is reduced: one static frame per level change.
  }, [mode, reduce, getAnalyser, stepped]);

  return <canvas ref={ref} aria-hidden className="h-4 w-[112px] text-[var(--accent)]" />;
}

function Dots() {
  return (
    <span aria-hidden className="island-dots flex items-center gap-1 text-[var(--accent)]">
      <i />
      <i />
      <i />
    </span>
  );
}

function Row({ children, className }: { children: ReactNode; className?: string }) {
  return <div className={clsx("flex items-center gap-2 px-4 text-[12px] leading-none font-medium whitespace-nowrap", className)}>{children}</div>;
}

function Panel() {
  const v = useVoice();
  const [text, setText] = useState("");
  const input = useRef<HTMLInputElement>(null);
  const listening = v.state === "listening";
  const m = useMedia();
  const status = !v.supported
    ? "Voice is not supported in this browser"
    : v.error ?? (listening ? "Listening" : v.state === "thinking" ? "Thinking" : v.state === "speaking" ? "Speaking" : v.state === "acting" ? v.label : v.enabled ? (v.wakeActive ? "Say “OK Lumia”" : "Mic on") : "Mic is off");

  useEffect(() => {
    input.current?.focus();
  }, []);

  const submit = () => {
    const t = text.trim();
    if (!t) return;
    setText("");
    v.submitText(t);
  };

  const toggle = (on: boolean, onClick: () => void, label: string, On: typeof Mic, Off: typeof Mic) => {
    const Icon = on ? On : Off;
    return (
      <button
        type="button"
        aria-pressed={on}
        onClick={onClick}
        className={clsx("control flex h-8 flex-1 items-center justify-center gap-1.5 rounded-full px-2 text-[12px] font-medium", on && "!bg-[var(--accent-soft)] text-[var(--accent-text)]")}
      >
        <Icon size={14} strokeWidth={1.9} />
        {label}
      </button>
    );
  };

  return (
    <div className="relative z-10 flex flex-col gap-2.5 p-3.5 text-[13px]">
      <div className="flex items-center gap-2">
        <span className={clsx("size-2 rounded-full", listening ? "bg-[var(--accent)]" : v.micLive ? "bg-[var(--ok)]" : "bg-[var(--fg-3)]")} aria-hidden />
        <span className="min-w-0 flex-1 truncate font-semibold" role="status">
          {status}
        </span>
        <button type="button" aria-label="Close" onClick={island.close} className="control grid size-6 place-items-center rounded-full">
          <X size={13} strokeWidth={2} />
        </button>
      </div>

      {m.item && (
        <div className="control flex items-center gap-2.5 rounded-[14px] py-2 pr-2 pl-3">
          <Equalizer playing={m.playing} />
          <div className="min-w-0 flex-1">
            <div className="truncate text-[12.5px] leading-tight font-semibold">{m.item.title}</div>
            <div className="truncate text-[11.5px] leading-tight text-fg-2">{m.item.subtitle || (m.item.provider === "youtube" ? "YouTube" : "Spotify")}</div>
          </div>
          <button type="button" aria-label={m.playing ? "Pause" : "Play"} onClick={() => media.toggle()} className="control grid size-7 place-items-center rounded-full">
            {m.playing ? <Pause size={13} strokeWidth={2} fill="currentColor" /> : <Play size={13} strokeWidth={2} fill="currentColor" />}
          </button>
          <button type="button" aria-label="Stop and close player" onClick={() => media.control("stop")} className="control grid size-7 place-items-center rounded-full">
            <X size={13} strokeWidth={2} />
          </button>
        </div>
      )}

      <div className="control min-h-[56px] rounded-[14px] px-3 py-2 text-[12.5px] leading-snug" aria-live="polite">
        {listening && v.transcript ? (
          <p>{v.transcript}</p>
        ) : v.lastHeard || v.lastReply ? (
          <>
            {v.lastHeard && (
              <p>
                <span className="text-fg-3">You </span>
                {v.lastHeard}
              </p>
            )}
            {v.lastReply && (
              <p className="mt-1 line-clamp-4 text-fg-2">
                <span className="text-fg-3">Lumia </span>
                {v.lastReply}
              </p>
            )}
          </>
        ) : (
          <p className="text-fg-3">Say &ldquo;OK Lumia&rdquo; then a command, or type below. Try &ldquo;open the IDE&rdquo;.</p>
        )}
      </div>

      <form
        className="control flex items-center gap-1 rounded-full py-1 pr-1 pl-3 focus-within:outline-2 focus-within:outline-offset-2 focus-within:outline-[var(--ring)]"
        onSubmit={(e) => {
          e.preventDefault();
          submit();
        }}
      >
        <input
          ref={input}
          value={text}
          onChange={(e) => setText(e.target.value)}
          aria-label="Ask or command Lumia"
          placeholder="Ask or tell Lumia"
          className="h-7 min-w-0 flex-1 bg-transparent text-[13px] outline-none placeholder:text-fg-3 focus-visible:outline-none"
        />
        <button type="button" aria-label={listening ? "Stop listening" : "Talk"} onClick={v.pushToTalk} className={clsx("grid size-7 place-items-center rounded-full", listening ? "bg-[var(--accent)] text-[var(--on-accent)]" : "bg-[var(--glass-control)]")}>
          <Mic size={14} strokeWidth={1.9} />
        </button>
        <button type="submit" aria-label="Send" disabled={!text.trim()} className="grid size-7 place-items-center rounded-full bg-[var(--glass-control)] disabled:opacity-40">
          <Send size={13} strokeWidth={1.9} />
        </button>
      </form>

      <div className="flex gap-1.5">
        {toggle(v.enabled, () => void (v.enabled ? v.disable() : v.enable()), v.enabled ? "Mic on" : "Mic off", Mic, MicOff)}
        {toggle(v.replies, () => v.setReplies(!v.replies), "Replies", Volume2, VolumeX)}
      </div>
      <p className="px-1 text-[11.5px] leading-snug text-fg-3">
        {v.wakeSupported
          ? v.enabled
            ? v.wakeActive
              ? `Wake word on. Or press ${v.shortcut}.`
              : `Wake word paused. Press ${v.shortcut} to talk.`
            : `Turn the mic on for the wake word, or press ${v.shortcut} to talk once.`
          : `The wake word needs Chrome or Edge. Press ${v.shortcut} to talk instead.`}
      </p>
    </div>
  );
}

export default function DynamicIsland() {
  const v = useVoice();
  const isl = useIsland();
  const activity = useActivity();
  const { state: os } = useOS();
  const sysReduce = useReducedMotion();
  const reduce = !!sysReduce || os.prefs.reduceMotion;
  const ref = useRef<HTMLDivElement>(null);
  const med = useMedia();
  // Phones are narrower than the menu bar's items: the resting notch shrinks (set after mount).
  const [narrow, setNarrow] = useState(false);
  useEffect(() => {
    const q = window.matchMedia("(max-width: 639px)");
    const on = () => setNarrow(q.matches);
    on();
    q.addEventListener("change", on);
    return () => q.removeEventListener("change", on);
  }, []);

  const toast = isl.toasts[isl.toasts.length - 1];
  const busyApp = activity[0];
  const view: View = isl.confirm
    ? "confirm"
    : isl.open
      ? "panel"
      : v.state === "listening"
        ? "listening"
        : v.state === "thinking"
          ? "thinking"
          : v.state === "acting"
            ? "acting"
            : v.state === "speaking"
              ? "speaking"
              : toast
                ? "toast"
                : busyApp
                  ? "activity"
                  : med.item
                    ? "playing"
                    : "idle";

  // Close the panel on outside press / Escape.
  useEffect(() => {
    if (!isl.open) return;
    const down = (e: PointerEvent) => {
      if (!ref.current?.contains(e.target as Node) && !(e.target as HTMLElement).closest("[data-island-trigger]")) island.close();
    };
    const key = (e: KeyboardEvent) => e.key === "Escape" && island.close();
    document.addEventListener("pointerdown", down);
    document.addEventListener("keydown", key);
    return () => {
      document.removeEventListener("pointerdown", down);
      document.removeEventListener("keydown", key);
    };
  }, [isl.open]);

  // Confirmations also answer to the keyboard.
  useEffect(() => {
    if (!isl.confirm) return;
    const key = (e: KeyboardEvent) => {
      if (e.key === "Escape") island.resolveConfirm(false);
    };
    document.addEventListener("keydown", key);
    return () => document.removeEventListener("keydown", key);
  }, [isl.confirm]);

  const actLabel = v.label || "Working";
  const activityLabel = busyApp ? `${APPS[busyApp.appId].short} · ${busyApp.activity || "Working"}` : "";
  const toastTall = !!(toast?.detail || toast?.actionLabel);

  // Everything hangs from the top edge: width and height grow, the top stays flat and flush.
  const dims: Record<View, { w: number; h: number | "auto"; r: number }> = {
    idle: { w: narrow ? 104 : 190, h: 30, r: 14 },
    listening: { w: v.transcript ? 340 : 264, h: 52, r: 22 },
    thinking: { w: 190, h: 48, r: 20 },
    acting: { w: textW(actLabel), h: 48, r: 20 },
    speaking: { w: 264, h: 52, r: 22 },
    activity: { w: textW(activityLabel, 72), h: 48, r: 20 },
    playing: { w: 320, h: 52, r: 22 },
    toast: { w: toast ? Math.min(Math.max(Math.max(toast.title.length * 7, (toast.detail?.length ?? 0) * 6) + (toast.actionLabel ? 150 : 72), 220), 420) : 220, h: toastTall ? 68 : 48, r: toastTall ? 24 : 20 },
    confirm: { w: 348, h: 108, r: 26 },
    panel: { w: 380, h: "auto", r: 28 },
  };
  const d = dims[view];
  const compact = view !== "panel" && view !== "confirm";
  const spring = reduce ? { duration: 0 } : { type: "spring" as const, stiffness: 420, damping: 36, mass: 0.8 };

  const onCompactClick = () => {
    if (view === "listening") v.pushToTalk();
    else if (view === "speaking" || view === "thinking") v.stop();
    else if (view === "toast" && toast && !toast.actionLabel) island.dismiss(toast.id);
    else if (view === "playing") media.toggle();
    else island.open();
  };

  return (
    <>
      <VoiceRuntime />
      <div className="island-shell pointer-events-none fixed inset-x-0 top-0 z-[1050] flex justify-center" data-island-root>
        {/* The notch is hardware: pure black, flat top flush with the screen edge; the wrapper's
            pseudo-elements draw the ears (inverse corners) where it meets the menu bar. */}
        <div className="island-notch relative" data-state={view}>
        <motion.div
          ref={ref}
          data-island
          data-state={view}
          data-wake={v.wakeActive && view === "idle" ? "true" : "false"}
          initial={false}
          animate={{ width: d.w, height: d.h, borderBottomLeftRadius: d.r, borderBottomRightRadius: d.r }}
          transition={spring}
          style={{ maxWidth: "calc(100vw - 24px)" }}
          className="island pointer-events-auto relative overflow-hidden"
        >

          {compact && (
            <>
              <button
                type="button"
                data-island-trigger
                aria-label={
                  view === "listening" ? "Lumia is listening. Press to finish" : view === "idle" ? "Open Lumia voice panel" : `Lumia: ${view}. Open voice panel`
                }
                // keep focus in whatever text field the user is dictating into
                onPointerDown={(e) => e.preventDefault()}
                onClick={onCompactClick}
                className="absolute inset-0 z-20 cursor-default"
              />
              <AnimatePresence mode="popLayout" initial={false}>
                <motion.div
                  key={view === "toast" ? `toast-${toast?.id}` : view}
                  initial={reduce ? false : { opacity: 0, filter: "blur(4px)" }}
                  animate={{ opacity: 1, filter: "blur(0px)" }}
                  exit={{ opacity: 0, filter: "blur(4px)", transition: { duration: 0.12 } }}
                  transition={{ duration: 0.2, ease: EASE }}
                  className="absolute inset-0 flex items-center justify-center text-fg"
                  role="status"
                  aria-live="polite"
                >
                  {view === "listening" && (
                    <Row>
                      <Wave mode="listen" reduce={reduce} />
                      {v.transcript && <span className="max-w-[110px] truncate text-fg-2">{v.transcript}</span>}
                    </Row>
                  )}
                  {view === "thinking" && (
                    <Row>
                      <Dots />
                      <span className="sr-only">{v.label || "Thinking"}</span>
                    </Row>
                  )}
                  {view === "acting" && (
                    <Row className={v.failed ? "text-[var(--danger)]" : undefined}>
                      <span aria-hidden className={clsx("size-1.5 shrink-0 rounded-full", v.failed ? "bg-[var(--danger)]" : "bg-[var(--accent)]")} />
                      <span className="truncate">{actLabel}</span>
                    </Row>
                  )}
                  {view === "speaking" && (
                    <Row>
                      <Wave mode="speak" reduce={reduce} />
                    </Row>
                  )}
                  {view === "activity" && (
                    <Row>
                      <Dots />
                      <span className="truncate">{activityLabel}</span>
                    </Row>
                  )}
                  {view === "playing" && med.item && (
                    <div className="flex w-full items-center gap-2.5 pr-2.5 pl-4">
                      <Equalizer playing={med.playing} />
                      <div className="min-w-0 flex-1 text-left">
                        <div className="truncate text-[12px] leading-tight font-semibold">{med.item.title}</div>
                        {med.item.subtitle && <div className="truncate text-[11px] leading-tight text-fg-2">{med.item.subtitle}</div>}
                      </div>
                      <button
                        type="button"
                        aria-label={med.playing ? "Pause" : "Play"}
                        onClick={(e) => {
                          e.stopPropagation();
                          media.toggle();
                        }}
                        className="control relative z-30 grid size-8 shrink-0 place-items-center rounded-full"
                      >
                        {med.playing ? <Pause size={13} strokeWidth={2} fill="currentColor" /> : <Play size={13} strokeWidth={2} fill="currentColor" />}
                      </button>
                    </div>
                  )}
                  {view === "toast" && toast && (
                    <div className="flex w-full items-center gap-2 px-4">
                      <div className="min-w-0 flex-1 text-left">
                        <div className="truncate text-[12px] leading-tight font-semibold">{toast.title}</div>
                        {toast.detail && <div className="truncate text-[11px] leading-tight text-fg-2">{toast.detail}</div>}
                      </div>
                      {toast.actionLabel && (
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            toast.onAction?.();
                            island.dismiss(toast.id);
                          }}
                          className="relative z-30 shrink-0 rounded-full bg-[var(--accent)] px-2.5 py-1 text-[11.5px] font-semibold text-[var(--on-accent)]"
                        >
                          {toast.actionLabel}
                        </button>
                      )}
                      {toastTall && (
                        <button
                          type="button"
                          aria-label="Dismiss"
                          onClick={(e) => {
                            e.stopPropagation();
                            island.dismiss(toast.id);
                          }}
                          className="relative z-30 grid size-5 shrink-0 place-items-center rounded-full text-fg-2 hover:text-fg"
                        >
                          <X size={12} strokeWidth={2} />
                        </button>
                      )}
                    </div>
                  )}
                </motion.div>
              </AnimatePresence>
            </>
          )}

          {view === "confirm" && isl.confirm && (
            <div className="absolute inset-0 z-10 flex flex-col justify-center gap-2.5 px-5 text-fg" role="alertdialog" aria-label="Confirm" aria-live="assertive">
              <p className="text-[13px] leading-snug font-medium">{isl.confirm.prompt}</p>
              <div className="flex items-center justify-end gap-2">
                <span className="mr-auto text-[11px] text-fg-3">or say yes / no</span>
                <button type="button" onClick={() => island.resolveConfirm(false)} className="control h-7 rounded-full px-3 text-[12px] font-medium">
                  {isl.confirm.noLabel}
                </button>
                <button
                  type="button"
                  onClick={() => island.resolveConfirm(true)}
                  className="flex h-7 items-center gap-1 rounded-full bg-[var(--accent)] px-3 text-[12px] font-semibold text-[var(--on-accent)]"
                >
                  <Check size={13} strokeWidth={2.2} />
                  {isl.confirm.yesLabel}
                </button>
              </div>
            </div>
          )}

          {view === "panel" && <Panel />}
        </motion.div>
        </div>
      </div>
    </>
  );
}
