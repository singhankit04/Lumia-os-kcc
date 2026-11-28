"use client";

import { AnimatePresence, motion, useReducedMotion } from "motion/react";
import { ChevronDown, ChevronUp, ExternalLink, Pause, Play, X } from "lucide-react";
import { useEffect, useRef } from "react";
import { useOS } from "@/hooks/useOS";
import { GlassLayer } from "../ui";
import { embedUrl, media, useMedia, type MediaAction, type MediaItem } from "./media";

const YT = "https://www.youtube.com";
const SP = "https://open.spotify.com";
const EASE = [0.16, 1, 0.3, 1] as const;
/** Official embeds only, in a sandbox that still lets them play and open their own links. */
const SANDBOX = "allow-scripts allow-same-origin allow-presentation allow-popups allow-popups-to-escape-sandbox allow-forms";

function post(frame: HTMLIFrameElement | null, item: MediaItem, a: MediaAction) {
  const win = frame?.contentWindow;
  if (!win) return;
  if (item.provider === "youtube") {
    const func = a === "pause" ? "pauseVideo" : a === "resume" ? "playVideo" : a === "next" ? "nextVideo" : "";
    if (func) win.postMessage(JSON.stringify({ event: "command", func, args: [] }), YT);
  } else {
    const command = a === "pause" ? "pause" : a === "resume" ? "resume" : "";
    if (command) win.postMessage({ command }, SP);
  }
}

function frameHeight(item: MediaItem) {
  if (item.provider === "youtube") return undefined; // 16:9
  return item.mediaType === "track" || item.mediaType === "episode" ? 152 : 232;
}

export default function MediaPlayer() {
  const m = useMedia();
  const { state: os } = useOS();
  const sysReduce = useReducedMotion();
  const reduce = !!sysReduce || os.prefs.reduceMotion;
  const frame = useRef<HTMLIFrameElement>(null);
  const { item, playing, blocked, collapsed, nonce } = m;
  const itemRef = useRef(item);
  const started = useRef(false);

  useEffect(() => {
    itemRef.current = item;
  });

  // Transport actions from the store reach the embed through postMessage.
  useEffect(() => {
    media.setController((a) => {
      if (itemRef.current) post(frame.current, itemRef.current, a);
    });
    return () => media.setController(null);
  }, []);

  // The provider tells us what it is doing; if YouTube never starts, the browser blocked autoplay.
  useEffect(() => {
    if (!item) return;
    started.current = false;
    const onMessage = (e: MessageEvent) => {
      if (e.source !== frame.current?.contentWindow) return;
      try {
        if (e.origin === YT && typeof e.data === "string") {
          const d = JSON.parse(e.data) as { event?: string; info?: unknown };
          const st = d.event === "onStateChange" ? d.info : d.event === "infoDelivery" && d.info && typeof d.info === "object" ? (d.info as { playerState?: number }).playerState : undefined;
          if (st === 1) {
            started.current = true;
            media.report({ playing: true, blocked: false });
          } else if (st === 2) media.report({ playing: false });
        } else if (e.origin === SP && e.data && typeof e.data === "object") {
          const d = e.data as { type?: string; payload?: { isPaused?: boolean } };
          if (d.type === "playback_update" && typeof d.payload?.isPaused === "boolean") {
            started.current = !d.payload.isPaused || started.current;
            media.report({ playing: !d.payload.isPaused, blocked: false });
          }
        }
      } catch {
        /* not a player message */
      }
    };
    window.addEventListener("message", onMessage);
    const t = item.provider === "youtube" ? setTimeout(() => !started.current && media.report({ playing: false, blocked: true }), 6000) : undefined;
    return () => {
      window.removeEventListener("message", onMessage);
      if (t) clearTimeout(t);
    };
  }, [item, nonce]);

  // Escape pauses, unless something else (a menu, Spotlight, a text field) already used it.
  useEffect(() => {
    if (!item) return;
    const key = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || e.defaultPrevented || !media.get().playing) return;
      const t = e.target as HTMLElement | null;
      if (t && (t.isContentEditable || /^(input|textarea|select)$/i.test(t.tagName))) return;
      if (document.querySelector('[aria-label="Spotlight"], [data-island][data-state="panel"], [data-island][data-state="confirm"]')) return;
      media.control("pause");
    };
    document.addEventListener("keydown", key);
    return () => document.removeEventListener("keydown", key);
  }, [item]);

  const label = item?.provider === "youtube" ? "YouTube" : "Spotify";
  const h = item ? frameHeight(item) : undefined;
  const toggle = () => media.toggle();

  return (
    <div className="pointer-events-none fixed right-4 bottom-[112px] z-[950]" data-media-root>
      <AnimatePresence>
        {item && (
          <motion.section
            key="media"
            aria-label="Media player"
            data-media={item.provider}
            initial={reduce ? false : { opacity: 0, y: 14, scale: 0.97 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={reduce ? { opacity: 0 } : { opacity: 0, y: 10, scale: 0.97, transition: { duration: 0.16 } }}
            transition={{ duration: reduce ? 0 : 0.28, ease: EASE }}
            style={{ transformOrigin: "bottom right", boxShadow: "var(--shadow-pop)" }}
            className="pointer-events-auto relative w-[360px] max-w-[calc(100vw-32px)] overflow-hidden rounded-[22px] text-fg"
          >
            <GlassLayer variant="glass-pop" radius="inherit" />
            <div className="relative z-10 flex flex-col">
              <div className="flex items-center gap-2 py-2 pr-2 pl-3.5">
                <div className="min-w-0 flex-1">
                  <div className="truncate text-[13px] leading-tight font-semibold">{item.title}</div>
                  <div className="truncate text-[11.5px] leading-tight text-fg-2">{[item.subtitle, label].filter(Boolean).join(" · ")}</div>
                </div>
                <button type="button" aria-label={playing ? "Pause" : "Play"} aria-pressed={playing} onClick={toggle} className="control grid size-8 shrink-0 place-items-center rounded-full">
                  {playing ? <Pause size={14} strokeWidth={2} fill="currentColor" /> : <Play size={14} strokeWidth={2} fill="currentColor" />}
                </button>
                <button type="button" aria-label={collapsed ? "Expand player" : "Collapse player"} onClick={() => media.setCollapsed(!collapsed)} className="control grid size-8 shrink-0 place-items-center rounded-full">
                  {collapsed ? <ChevronUp size={15} strokeWidth={2} /> : <ChevronDown size={15} strokeWidth={2} />}
                </button>
                <button type="button" aria-label="Close player" onClick={() => media.control("stop")} className="control grid size-8 shrink-0 place-items-center rounded-full">
                  <X size={14} strokeWidth={2} />
                </button>
              </div>

              {/* The iframe stays mounted while collapsed so the audio keeps going. */}
              <div className={collapsed ? "h-0 overflow-hidden" : "overflow-hidden"} aria-hidden={collapsed}>
                <div className={item.provider === "youtube" ? "aspect-video w-full bg-black" : "w-full bg-black"} style={h ? { height: h } : undefined}>
                  <iframe
                    key={`${item.provider}-${item.id}-${nonce}`}
                    ref={frame}
                    title={`${label}: ${item.title}`}
                    src={embedUrl(item)}
                    allow="autoplay; encrypted-media; picture-in-picture; fullscreen; clipboard-write"
                    allowFullScreen
                    sandbox={SANDBOX}
                    referrerPolicy="strict-origin-when-cross-origin"
                    loading="eager"
                    className="size-full border-0"
                    onLoad={() => {
                      if (item.provider === "youtube") frame.current?.contentWindow?.postMessage(JSON.stringify({ event: "listening", id: 1, channel: "widget" }), YT);
                    }}
                  />
                </div>
                <div className="flex items-center gap-2 px-3.5 py-2 text-[11.5px] leading-snug text-fg-2">
                  <p className="min-w-0 flex-1" role="status">
                    {blocked ? "Your browser blocked autoplay. Press play." : item.provider === "spotify" ? "Plays 30-second previews unless you are signed in to Spotify in this browser." : ""}
                  </p>
                  <a href={item.url} target="_blank" rel="noopener noreferrer" className="flex shrink-0 items-center gap-1 text-fg underline underline-offset-2">
                    Open in {label}
                    <ExternalLink size={11} strokeWidth={2} />
                  </a>
                </div>
              </div>
            </div>
          </motion.section>
        )}
      </AnimatePresence>
    </div>
  );
}
