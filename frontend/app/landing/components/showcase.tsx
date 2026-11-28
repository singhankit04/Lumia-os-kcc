"use client";

import * as React from "react";
import Image from "next/image";
import { useRouter } from "next/navigation";
import {
  AnimatePresence,
  motion,
  useReducedMotion,
  useScroll,
  useSpring,
  useTransform,
  type MotionValue,
} from "motion/react";
import clsx from "clsx";
import { ArrowUpRight, LayoutGrid, X } from "lucide-react";
import { useAuth } from "@/hooks/useAuth";

export interface ShowcaseCardData {
  id: string;
  label: string;
  image?: string;
  alt?: string;
  render?: () => React.ReactNode;
}

export interface StickyCard002Props {
  cards: ShowcaseCardData[];
  progress?: MotionValue<number>;
  className?: string;
  containerClassName?: string;
  cardClassName?: string;
}

interface StickyCardLayerProps {
  card: ShowcaseCardData;
  index: number;
  totalCards: number;
  progress: MotionValue<number>;
  reducedMotion: boolean;
  cardClassName?: string;
}

function StickyCardLayer({
  card,
  index,
  totalCards,
  progress,
  reducedMotion,
  cardClassName,
}: StickyCardLayerProps) {
  const span = Math.max(1, totalCards - 1);

  const y = useTransform(progress, (p: number) => {
    if (index === 0) return "0%";
    const pos = p * span;
    const offset = index - pos;
    if (offset <= 0) return "0%";
    if (offset >= 1) return "106%";
    return `${offset * 106}%`;
  });

  const scale = useTransform(progress, (p: number) => {
    if (reducedMotion) return 1;
    const pos = p * span;
    const offset = index - pos;
    if (offset >= 0) return 1;
    const t = Math.min(1, -offset);
    return 1 - t * 0.3;
  });

  const rotate = useTransform(progress, (p: number) => {
    if (reducedMotion) return 0;
    const pos = p * span;
    const offset = index - pos;
    if (offset >= 0) return 0;
    const t = Math.min(1, -offset);
    return t * 5;
  });

  const opacity = useTransform(progress, (p: number) => {
    const pos = p * span;
    const offset = index - pos;
    if (offset >= 0) return 1;
    if (offset >= -1) return 1 + offset * 0.35;
    return Math.max(0, 0.65 - (-offset - 1) * 0.65);
  });

  return (
    <motion.div
      style={{
        y,
        scale,
        rotate,
        opacity,
        zIndex: index + 1,
      }}
      className={clsx(
        "absolute inset-0 h-full w-full overflow-hidden rounded-[22px] sm:rounded-[30px] border border-white/[0.10] bg-[#000000] shadow-[0_32px_90px_rgba(0,0,0,0.95)] will-change-transform origin-center",
        cardClassName
      )}
    >
      {card.render ? (
        card.render()
      ) : card.image ? (
        <div className="relative h-full w-full bg-[#000000]">
          <Image
            src={card.image}
            alt={card.alt || card.label}
            fill
            priority={index === 0}
            sizes="(max-width: 1024px) 100vw, 72vw"
            className="object-contain"
          />
          <div className="pointer-events-none absolute inset-0 rounded-[inherit] ring-1 ring-inset ring-white/[0.08]" />
        </div>
      ) : null}
    </motion.div>
  );
}

/**
 * StickyCard002 — Scroll-driven stacked card reveal.
 * Preserves the rising-deck motion (incoming card slides y: 106% -> 0%
 * while the outgoing card scales down to 0.7 and tilts 5deg behind it).
 */
export function StickyCard002({
  cards,
  progress,
  className,
  containerClassName,
  cardClassName,
}: StickyCard002Props) {
  const localRef = React.useRef<HTMLDivElement>(null);
  const reducedMotion = Boolean(useReducedMotion());
  const { scrollYProgress } = useScroll({
    target: localRef,
    offset: ["start start", "end end"],
  });
  const activeProgress = progress ?? scrollYProgress;

  return (
    <div ref={localRef} className={clsx("relative h-full w-full", className)}>
      <div className="relative flex h-full w-full items-center justify-center">
        <div
          className={clsx(
            "relative h-full w-full overflow-hidden rounded-[22px] sm:rounded-[30px]",
            containerClassName
          )}
        >
          {cards.map((card, i) => (
            <StickyCardLayer
              key={card.id}
              card={card}
              index={i}
              totalCards={cards.length}
              progress={activeProgress}
              reducedMotion={reducedMotion}
              cardClassName={cardClassName}
            />
          ))}
        </div>
      </div>
    </div>
  );
}

/* ── Live Animated SVG Video for Automations ──────────────────────────────── */

function AutomationsSvgVideo({ compact = false }: { compact?: boolean }) {
  const uid = React.useId().replace(/:/g, "");
  const dotId = `dot-${uid}`;
  const beamId = `beam-${uid}`;
  const pathTopId = `p-top-${uid}`;
  const pathMidId = `p-mid-${uid}`;
  const pathBotId = `p-bot-${uid}`;
  const outTopId = `o-top-${uid}`;
  const outMidId = `o-mid-${uid}`;
  const outBotId = `o-bot-${uid}`;

  return (
    <div className="relative h-full w-full bg-[#000000] flex items-center justify-center overflow-hidden">
      <svg
        viewBox="0 0 1200 675"
        preserveAspectRatio="xMidYMid meet"
        className="h-full w-full select-none"
        role="img"
        aria-label="Animated workflow showing an event triggering parallel Lumia agents and shipping to production, Slack, and Notion"
      >
        <defs>
          <pattern id={dotId} width="32" height="32" patternUnits="userSpaceOnUse">
            <circle cx="1" cy="1" r="1" fill="rgba(255,255,255,0.06)" />
          </pattern>

          <radialGradient id={beamId} cx="50%" cy="50%" r="50%">
            <stop offset="0%" stopColor="rgba(255,255,255,0.06)" />
            <stop offset="100%" stopColor="rgba(0,0,0,0)" />
          </radialGradient>

          {/* Input -> Agent bezier paths */}
          <path id={pathTopId} d="M 290 338 C 375 338, 385 184, 468 184" />
          <path id={pathMidId} d="M 290 338 L 468 338" />
          <path id={pathBotId} d="M 290 338 C 375 338, 385 492, 468 492" />

          {/* Agent -> Output bezier paths */}
          <path id={outTopId} d="M 732 184 C 815 184, 825 184, 908 184" />
          <path id={outMidId} d="M 732 338 L 908 338" />
          <path id={outBotId} d="M 732 492 C 815 492, 825 492, 908 492" />
        </defs>

        {/* Matte black canvas + subtle architectural dot grid */}
        <rect width="1200" height="675" fill="#000000" />
        <rect width="1200" height="675" fill={`url(#${dotId})`} />
        <ellipse cx="600" cy="338" rx="460" ry="260" fill={`url(#${beamId})`} />

        {/* Precision guide frame */}
        <rect
          x="36"
          y="36"
          width="1128"
          height="603"
          rx="20"
          fill="none"
          stroke="rgba(255,255,255,0.06)"
          strokeWidth="1"
        />

        {/* Top subtle telemetry bar inside the SVG video */}
        <circle cx="68" cy="70" r="4" fill="#F59E0B">
          <animate attributeName="opacity" values="1;0.35;1" dur="2s" repeatCount="indefinite" />
        </circle>
        <text
          x="84"
          y="74"
          fill="rgba(255,255,255,0.55)"
          fontSize="12"
          fontFamily="ui-monospace, SFMono-Regular, Menlo, monospace"
          letterSpacing="2.4"
        >
          LUMIA CREW · AUTONOMOUS FLOW
        </text>
        <text
          x="1132"
          y="74"
          textAnchor="end"
          fill="rgba(255,255,255,0.35)"
          fontSize="12"
          fontFamily="ui-monospace, SFMono-Regular, Menlo, monospace"
          letterSpacing="2"
        >
          LIVE EXECUTION
        </text>

        {/* ── Static Connection Tracks ── */}
        <g fill="none" stroke="rgba(255,255,255,0.12)" strokeWidth="1.5">
          <use href={`#${pathTopId}`} />
          <use href={`#${pathMidId}`} />
          <use href={`#${pathBotId}`} />
          <use href={`#${outTopId}`} />
          <use href={`#${outMidId}`} />
          <use href={`#${outBotId}`} />
        </g>

        {/* Flowing dashed energy overlay */}
        <g
          fill="none"
          stroke="rgba(255,255,255,0.32)"
          strokeWidth="1.5"
          strokeDasharray="6 14"
          strokeLinecap="round"
        >
          <use href={`#${pathTopId}`}>
            <animate attributeName="stroke-dashoffset" from="40" to="0" dur="1.4s" repeatCount="indefinite" />
          </use>
          <use href={`#${pathMidId}`}>
            <animate attributeName="stroke-dashoffset" from="40" to="0" dur="1.4s" repeatCount="indefinite" />
          </use>
          <use href={`#${pathBotId}`}>
            <animate attributeName="stroke-dashoffset" from="40" to="0" dur="1.4s" repeatCount="indefinite" />
          </use>
          <use href={`#${outTopId}`}>
            <animate attributeName="stroke-dashoffset" from="40" to="0" dur="1.4s" repeatCount="indefinite" />
          </use>
          <use href={`#${outMidId}`}>
            <animate attributeName="stroke-dashoffset" from="40" to="0" dur="1.4s" repeatCount="indefinite" />
          </use>
          <use href={`#${outBotId}`}>
            <animate attributeName="stroke-dashoffset" from="40" to="0" dur="1.4s" repeatCount="indefinite" />
          </use>
        </g>

        {/* ── Stage 1: Trigger Node (Left) ── */}
        <g>
          {/* Expanding sonar ring */}
          <circle cx="290" cy="338" r="6" fill="none" stroke="#F59E0B" strokeWidth="1.5">
            <animate attributeName="r" values="6;28" dur="2.4s" repeatCount="indefinite" />
            <animate attributeName="opacity" values="0.85;0" dur="2.4s" repeatCount="indefinite" />
          </circle>

          <rect
            x="76"
            y="266"
            width="214"
            height="144"
            rx="18"
            fill="#0A0A0C"
            stroke="rgba(255,255,255,0.16)"
            strokeWidth="1.2"
          />
          <text
            x="100"
            y="300"
            fill="rgba(245,158,11,0.9)"
            fontSize="11"
            fontFamily="ui-monospace, SFMono-Regular, Menlo, monospace"
            letterSpacing="2"
          >
            01 · TRIGGER
          </text>
          <text
            x="100"
            y="334"
            fill="#FFFFFF"
            fontSize="20"
            fontWeight="600"
            fontFamily="system-ui, -apple-system, sans-serif"
          >
            GitHub PR #482
          </text>
          <text
            x="100"
            y="360"
            fill="rgba(255,255,255,0.5)"
            fontSize="13"
            fontFamily="system-ui, -apple-system, sans-serif"
          >
            Merged to main
          </text>
          <rect x="100" y="376" width="96" height="18" rx="9" fill="rgba(255,255,255,0.07)" />
          <text
            x="148"
            y="389"
            textAnchor="middle"
            fill="rgba(255,255,255,0.75)"
            fontSize="10"
            fontFamily="ui-monospace, SFMono-Regular, Menlo, monospace"
          >
            webhook.event
          </text>
          <circle cx="290" cy="338" r="5" fill="#F59E0B" />
        </g>

        {/* ── Stage 2: Parallel Specialist Agents (Center) ── */}
        {/* Node A: IDE Build & Test */}
        <g>
          <rect
            x="468"
            y="124"
            width="264"
            height="120"
            rx="18"
            fill="#0D0D10"
            stroke="rgba(255,255,255,0.18)"
            strokeWidth="1.2"
          />
          <text
            x="492"
            y="156"
            fill="rgba(255,255,255,0.45)"
            fontSize="11"
            fontFamily="ui-monospace, SFMono-Regular, Menlo, monospace"
            letterSpacing="1.8"
          >
            AGENT 01 · IDE
          </text>
          <text
            x="492"
            y="186"
            fill="#FFFFFF"
            fontSize="18"
            fontWeight="600"
            fontFamily="system-ui, -apple-system, sans-serif"
          >
            Run Regression Suite
          </text>
          {/* Animated progress track */}
          <rect x="492" y="210" width="186" height="4" rx="2" fill="rgba(255,255,255,0.1)" />
          <rect x="492" y="210" width="0" height="4" rx="2" fill="#FFFFFF">
            <animate attributeName="width" values="18;186;186;18" keyTimes="0;0.55;0.85;1" dur="4s" repeatCount="indefinite" />
          </rect>
          <circle cx="702" cy="184" r="12" fill="none" stroke="rgba(255,255,255,0.15)" strokeWidth="2" />
          <circle
            cx="702"
            cy="184"
            r="12"
            fill="none"
            stroke="#F59E0B"
            strokeWidth="2"
            strokeDasharray="75"
            strokeDashoffset="75"
            strokeLinecap="round"
            transform="rotate(-90 702 184)"
          >
            <animate attributeName="stroke-dashoffset" values="75;0;0;75" keyTimes="0;0.55;0.85;1" dur="4s" repeatCount="indefinite" />
          </circle>
          <circle cx="468" cy="184" r="4" fill="#FFFFFF" />
          <circle cx="732" cy="184" r="4" fill="#FFFFFF" />
        </g>

        {/* Node B: Research Diff Audit */}
        <g>
          <rect
            x="468"
            y="278"
            width="264"
            height="120"
            rx="18"
            fill="#0D0D10"
            stroke="rgba(255,255,255,0.18)"
            strokeWidth="1.2"
          />
          <text
            x="492"
            y="310"
            fill="rgba(255,255,255,0.45)"
            fontSize="11"
            fontFamily="ui-monospace, SFMono-Regular, Menlo, monospace"
            letterSpacing="1.8"
          >
            AGENT 02 · RESEARCH
          </text>
          <text
            x="492"
            y="340"
            fill="#FFFFFF"
            fontSize="18"
            fontWeight="600"
            fontFamily="system-ui, -apple-system, sans-serif"
          >
            Verify Dependencies
          </text>
          {/* Animated equalizer bars */}
          {[0, 1, 2, 3, 4, 5, 6, 7].map((bar) => (
            <rect
              key={bar}
              x={492 + bar * 14}
              y="360"
              width="6"
              height="16"
              rx="3"
              fill={bar === 4 ? "#F59E0B" : "rgba(255,255,255,0.65)"}
            >
              <animate
                attributeName="height"
                values="6;18;8;16;6"
                dur={`${1.1 + (bar % 3) * 0.25}s`}
                begin={`${bar * 0.08}s`}
                repeatCount="indefinite"
              />
              <animate
                attributeName="y"
                values="368;356;366;358;368"
                dur={`${1.1 + (bar % 3) * 0.25}s`}
                begin={`${bar * 0.08}s`}
                repeatCount="indefinite"
              />
            </rect>
          ))}
          <circle cx="468" cy="338" r="4" fill="#FFFFFF" />
          <circle cx="732" cy="338" r="4" fill="#FFFFFF" />
        </g>

        {/* Node C: Docs & Deck Summary */}
        <g>
          <rect
            x="468"
            y="432"
            width="264"
            height="120"
            rx="18"
            fill="#0D0D10"
            stroke="rgba(255,255,255,0.18)"
            strokeWidth="1.2"
          />
          <text
            x="492"
            y="464"
            fill="rgba(255,255,255,0.45)"
            fontSize="11"
            fontFamily="ui-monospace, SFMono-Regular, Menlo, monospace"
            letterSpacing="1.8"
          >
            AGENT 03 · DOCS
          </text>
          <text
            x="492"
            y="494"
            fill="#FFFFFF"
            fontSize="18"
            fontWeight="600"
            fontFamily="system-ui, -apple-system, sans-serif"
          >
            Compile Release Brief
          </text>
          <rect x="492" y="514" width="120" height="4" rx="2" fill="rgba(255,255,255,0.22)">
            <animate attributeName="width" values="40;180;40" dur="3.2s" repeatCount="indefinite" />
          </rect>
          <rect x="492" y="524" width="90" height="4" rx="2" fill="rgba(255,255,255,0.12)">
            <animate attributeName="width" values="140;60;140" dur="3.2s" repeatCount="indefinite" />
          </rect>
          <circle cx="468" cy="492" r="4" fill="#FFFFFF" />
          <circle cx="732" cy="492" r="4" fill="#FFFFFF" />
        </g>

        {/* ── Stage 3: Shipped Outputs (Right) ── */}
        {[
          { y: 124, label: "PRODUCTION", title: "Deploy v2.14", tag: "live · 18ms", delay: "0s" },
          { y: 278, label: "SLACK", title: "Post #engineering", tag: "delivered", delay: "0.4s" },
          { y: 432, label: "NOTION", title: "Sync Changelog", tag: "updated", delay: "0.8s" },
        ].map((out) => (
          <g key={out.label}>
            <rect
              x="908"
              y={out.y}
              width="216"
              height="120"
              rx="18"
              fill="#0A0A0C"
              stroke="rgba(255,255,255,0.16)"
              strokeWidth="1.2"
            />
            <text
              x="932"
              y={out.y + 34}
              fill="rgba(255,255,255,0.45)"
              fontSize="11"
              fontFamily="ui-monospace, SFMono-Regular, Menlo, monospace"
              letterSpacing="1.8"
            >
              {out.label}
            </text>
            <text
              x="932"
              y={out.y + 66}
              fill="#FFFFFF"
              fontSize="18"
              fontWeight="600"
              fontFamily="system-ui, -apple-system, sans-serif"
            >
              {out.title}
            </text>
            <circle cx="938" cy={out.y + 92} r="4" fill="#F59E0B">
              <animate
                attributeName="opacity"
                values="0.3;1;0.3"
                dur="2.4s"
                begin={out.delay}
                repeatCount="indefinite"
              />
            </circle>
            <text
              x="952"
              y={out.y + 96}
              fill="rgba(255,255,255,0.65)"
              fontSize="12"
              fontFamily="ui-monospace, SFMono-Regular, Menlo, monospace"
            >
              {out.tag}
            </text>
            <circle cx="908" cy={out.y + 60} r="4" fill="rgba(255,255,255,0.8)" />
          </g>
        ))}

        {/* ── Traveling Data Packets along Bezier Curves ── */}
        {!compact && (
          <g>
            {[
              { href: `#${pathTopId}`, dur: "2.2s", begin: "0s", color: "#FFFFFF" },
              { href: `#${pathMidId}`, dur: "2.2s", begin: "0.35s", color: "#F59E0B" },
              { href: `#${pathBotId}`, dur: "2.2s", begin: "0.7s", color: "#FFFFFF" },
              { href: `#${outTopId}`, dur: "1.8s", begin: "0.9s", color: "#F59E0B" },
              { href: `#${outMidId}`, dur: "1.8s", begin: "1.2s", color: "#FFFFFF" },
              { href: `#${outBotId}`, dur: "1.8s", begin: "1.5s", color: "#F59E0B" },
            ].map((pkt, i) => (
              <circle key={i} r="4.5" fill={pkt.color}>
                <animateMotion dur={pkt.dur} begin={pkt.begin} repeatCount="indefinite">
                  <mpath href={pkt.href} />
                </animateMotion>
              </circle>
            ))}
          </g>
        )}

        {/* Bottom cinema scrubber track */}
        <line
          x1="76"
          y1="604"
          x2="1124"
          y2="604"
          stroke="rgba(255,255,255,0.1)"
          strokeWidth="2"
          strokeLinecap="round"
        />
        <line
          x1="76"
          y1="604"
          x2="76"
          y2="604"
          stroke="#F59E0B"
          strokeWidth="2"
          strokeLinecap="round"
        >
          <animate attributeName="x2" values="76;1124" dur="6s" repeatCount="indefinite" />
        </line>
      </svg>
    </div>
  );
}

/* ── Showcase Categories Data ─────────────────────────────────────────────── */

const SHOWCASE_ITEMS: ShowcaseCardData[] = [
  {
    id: "websites",
    label: "Websites",
    image: "/showcase/websites.jpg",
    alt: "Minimalist industrial product website built with Lumia across desktop and mobile",
  },
  {
    id: "applications",
    label: "Applications",
    image: "/showcase/applications.jpg",
    alt: "Dark-mode telemetry and revenue web application built with Lumia",
  },
  {
    id: "pitch-decks",
    label: "Pitch Decks",
    image: "/showcase/pitch-deck.jpg",
    alt: "Editorial investor pitch deck slides designed with Lumia",
  },
  {
    id: "research",
    label: "Research",
    image: "/showcase/research.jpg",
    alt: "Structured deep research report with verified citations in Lumia",
  },
  {
    id: "automations",
    label: "Automations",
    render: () => <AutomationsSvgVideo />,
  },
];

/* ── Main Integrated Showcase Section ─────────────────────────────────────── */

export function ShowcaseSection() {
  const router = useRouter();
  const { phase } = useAuth();
  const isAuthed = phase === "authed";

  const sectionRef = React.useRef<HTMLElement>(null);
  const [activeIndex, setActiveIndex] = React.useState(0);
  const [galleryOpen, setGalleryOpen] = React.useState(false);

  const { scrollYProgress } = useScroll({
    target: sectionRef,
    offset: ["start start", "end end"],
  });

  const smoothProgress = useSpring(scrollYProgress, {
    stiffness: 140,
    damping: 28,
    restDelta: 0.0005,
  });

  React.useEffect(() => {
    const unsubscribe = smoothProgress.on("change", (v: number) => {
      const idx = Math.min(
        SHOWCASE_ITEMS.length - 1,
        Math.max(0, Math.round(v * (SHOWCASE_ITEMS.length - 1)))
      );
      setActiveIndex(idx);
    });
    return () => unsubscribe();
  }, [smoothProgress]);

  const scrollToCategory = React.useCallback((index: number) => {
    const el = sectionRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    const sectionTop = rect.top + window.scrollY;
    const scrollable = Math.max(1, el.offsetHeight - window.innerHeight);
    const targetY =
      sectionTop + (index / Math.max(1, SHOWCASE_ITEMS.length - 1)) * scrollable;

    const lenis = (
      window as unknown as {
        lenis?: { scrollTo: (t: number, opts?: { duration?: number }) => void };
      }
    ).lenis;

    if (lenis?.scrollTo) {
      lenis.scrollTo(targetY, { duration: 1.05 });
    } else {
      window.scrollTo({ top: targetY, behavior: "smooth" });
    }
  }, []);

  React.useEffect(() => {
    const lenis = (
      window as unknown as {
        lenis?: { stop?: () => void; start?: () => void };
      }
    ).lenis;

    if (!galleryOpen) {
      lenis?.start?.();
      return;
    }

    lenis?.stop?.();
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") setGalleryOpen(false);
    };
    window.addEventListener("keydown", onKeyDown);
    return () => {
      window.removeEventListener("keydown", onKeyDown);
      lenis?.start?.();
    };
  }, [galleryOpen]);

  const active = SHOWCASE_ITEMS[activeIndex] || SHOWCASE_ITEMS[0];
  const launchHref = isAuthed ? "/" : "/auth?mode=signup";

  return (
    <section
      ref={sectionRef}
      id="showcase"
      className="relative w-full h-[420vh] bg-[#000000] text-white select-none overflow-clip"
    >
      {/* Sticky Pinned Full-Width Viewport Stage */}
      <div className="sticky top-0 h-screen min-h-[640px] w-full overflow-hidden flex flex-col justify-center bg-[#000000] px-5 sm:px-8 lg:px-12 xl:px-16">
        {/* Seamless obsidian transition edges */}
        <div className="pointer-events-none absolute top-0 inset-x-0 h-20 bg-gradient-to-b from-[#0D0D0D] to-transparent z-20" />
        <div className="pointer-events-none absolute bottom-0 inset-x-0 h-20 bg-gradient-to-t from-[#0D0D0D] to-transparent z-20" />

        <div className="relative z-10 w-full flex flex-col items-center pt-12 sm:pt-14 lg:pt-6">
          {/* Minimal Editorial Header — No filler copy */}
          <div className="text-center mb-5 sm:mb-7 lg:mb-8">
            <div className="flex items-center justify-center gap-2.5 mb-2.5">
              <span className="font-mono text-[10px] sm:text-[11px] font-semibold tracking-[0.26em] uppercase text-white/75">
                CREATION
              </span>
              <span className="text-white/25 text-[10px] font-mono">/</span>
              <span className="font-mono text-[10px] sm:text-[11px] tracking-[0.22em] uppercase text-white/40 font-medium">
                MADE WITH LUMIA
              </span>
            </div>

            <h2 className="text-3xl sm:text-5xl lg:text-[54px] xl:text-[62px] font-black tracking-[-0.04em] leading-[0.98] text-white font-sans">
              Everything you ship.{" "}
              <span className="block sm:inline text-white/35 font-light tracking-[-0.03em]">
                Built in one OS.
              </span>
            </h2>
          </div>

          {/* Mobile / Tablet Category Strip */}
          <div className="lg:hidden w-full mb-4 overflow-x-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
            <div className="flex items-center justify-start sm:justify-center gap-1.5 min-w-max px-1 py-1">
              {SHOWCASE_ITEMS.map((item, idx) => {
                const isActive = idx === activeIndex;
                return (
                  <button
                    key={item.id}
                    type="button"
                    aria-pressed={isActive}
                    onClick={() => scrollToCategory(idx)}
                    className={clsx(
                      "rounded-full px-3.5 py-1.5 text-xs font-medium transition-all cursor-pointer shrink-0",
                      isActive
                        ? "bg-white text-black font-semibold"
                        : "bg-white/[0.06] text-white/55 hover:text-white border border-white/10"
                    )}
                  >
                    {item.label}
                  </button>
                );
              })}
            </div>
          </div>

          {/* Full-Width 3-Column Stage */}
          <div className="w-full grid grid-cols-1 lg:grid-cols-[175px_minmax(0,1fr)_175px] xl:grid-cols-[210px_minmax(0,1fr)_210px] items-center gap-5 lg:gap-8 xl:gap-12">
            {/* Left Rail: Clean Category List */}
            <div className="hidden lg:flex flex-col items-start justify-center">
              <nav aria-label="What you can build with Lumia" className="flex flex-col items-start gap-1">
                {SHOWCASE_ITEMS.map((item, idx) => {
                  const isActive = idx === activeIndex;
                  return (
                    <button
                      key={item.id}
                      type="button"
                      aria-current={isActive ? "step" : undefined}
                      onClick={() => scrollToCategory(idx)}
                      className={clsx(
                        "relative px-4 py-2 rounded-full text-left text-[15px] xl:text-[17px] tracking-tight transition-colors duration-200 cursor-pointer",
                        isActive
                          ? "text-white font-semibold"
                          : "text-white/35 hover:text-white/75 font-medium"
                      )}
                    >
                      {isActive && (
                        <motion.span
                          layoutId="showcase-active-pill"
                          transition={{ type: "spring", stiffness: 360, damping: 32 }}
                          className="absolute inset-0 rounded-full bg-white/[0.09] border border-white/15"
                        />
                      )}
                      <span className="relative z-10 flex items-center gap-2.5">
                        <span
                          className={clsx(
                            "h-1.5 w-1.5 rounded-full bg-amber-400 transition-all duration-300",
                            isActive ? "scale-100 opacity-100" : "scale-0 opacity-0 w-0"
                          )}
                        />
                        {item.label}
                      </span>
                    </button>
                  );
                })}
              </nav>

              <div className="mt-6 pl-4 font-mono text-[10px] tracking-[0.22em] text-white/30">
                0{activeIndex + 1} / 0{SHOWCASE_ITEMS.length}
              </div>
            </div>

            {/* Center Full-Width Visual Stage: StickyCard002 */}
            <div className="w-full h-[46vh] min-h-[290px] sm:h-[58vh] lg:h-[66vh] max-h-[680px]">
              <StickyCard002 cards={SHOWCASE_ITEMS} progress={smoothProgress} />
            </div>

            {/* Right Rail: View All & Launch */}
            <div className="flex flex-row lg:flex-col items-center lg:items-end justify-center gap-3">
              <button
                type="button"
                onClick={() => setGalleryOpen(true)}
                className="group inline-flex items-center gap-2 rounded-full bg-white px-6 py-3 text-sm font-semibold text-black transition-all hover:bg-white/90 hover:scale-[1.03] active:scale-[0.98] cursor-pointer"
              >
                <LayoutGrid className="h-4 w-4 text-black/80 transition-transform group-hover:rotate-12" />
                <span>View All</span>
              </button>

              <button
                type="button"
                onClick={() => router.push(launchHref)}
                className="inline-flex items-center gap-1.5 rounded-full border border-white/15 bg-white/[0.04] px-4 py-2 text-xs font-medium text-white/75 transition-all hover:bg-white/[0.10] hover:text-white cursor-pointer"
              >
                <span>{isAuthed ? "Open Lumia" : `Try ${active.label}`}</span>
                <ArrowUpRight className="h-3.5 w-3.5 text-white/55" />
              </button>
            </div>
          </div>
        </div>
      </div>

      {/* View All Gallery Modal */}
      <AnimatePresence>
        {galleryOpen && (
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={{ duration: 0.2 }}
            onClick={() => setGalleryOpen(false)}
            className="fixed inset-0 z-[10000] flex items-center justify-center bg-black/85 backdrop-blur-2xl p-4 sm:p-8"
          >
            <motion.div
              role="dialog"
              aria-modal="true"
              aria-label="Lumia showcase outputs"
              initial={{ opacity: 0, y: 18, scale: 0.97 }}
              animate={{ opacity: 1, y: 0, scale: 1 }}
              exit={{ opacity: 0, y: 12, scale: 0.98 }}
              transition={{ duration: 0.24, ease: [0.16, 1, 0.3, 1] }}
              onClick={(e) => e.stopPropagation()}
              className="relative w-full max-w-6xl max-h-[88vh] overflow-y-auto rounded-3xl border border-white/15 bg-[#070708] p-5 sm:p-7 shadow-[0_32px_90px_rgba(0,0,0,0.95)]"
            >
              <div className="flex items-center justify-between gap-4 pb-5 border-b border-white/10">
                <div>
                  <div className="font-mono text-[10px] uppercase tracking-[0.24em] text-white/45">
                    LUMIA STUDIO
                  </div>
                  <h3 className="mt-1 text-xl sm:text-2xl font-bold tracking-tight text-white">
                    Built in Lumia
                  </h3>
                </div>
                <button
                  type="button"
                  onClick={() => setGalleryOpen(false)}
                  aria-label="Close gallery"
                  className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full border border-white/15 bg-white/[0.06] text-white/75 transition-colors hover:bg-white/15 hover:text-white cursor-pointer"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>

              <div className="mt-5 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
                {SHOWCASE_ITEMS.map((item, idx) => (
                  <div
                    key={item.id}
                    className="group overflow-hidden rounded-2xl border border-white/12 bg-[#000000] transition-colors hover:border-white/30"
                  >
                    <div className="relative aspect-video w-full bg-[#000000] overflow-hidden">
                      {item.image ? (
                        <Image
                          src={item.image}
                          alt={item.alt || item.label}
                          fill
                          sizes="(max-width: 768px) 100vw, 33vw"
                          className="object-cover transition-transform duration-500 group-hover:scale-[1.03]"
                        />
                      ) : (
                        <AutomationsSvgVideo compact />
                      )}
                    </div>

                    <div className="flex items-center justify-between px-4 py-3 border-t border-white/10">
                      <div className="flex items-center gap-2.5">
                        <span className="font-mono text-[10px] text-white/35">
                          0{idx + 1}
                        </span>
                        <span className="text-sm font-semibold text-white">
                          {item.label}
                        </span>
                      </div>

                      <div className="flex items-center gap-3">
                        <button
                          type="button"
                          onClick={() => {
                            setGalleryOpen(false);
                            scrollToCategory(idx);
                          }}
                          className="text-[11px] font-mono uppercase tracking-wider text-white/50 hover:text-white cursor-pointer"
                        >
                          Focus
                        </button>
                        <button
                          type="button"
                          onClick={() => router.push(launchHref)}
                          className="inline-flex items-center gap-1 text-xs font-semibold text-white hover:text-amber-300 transition-colors cursor-pointer"
                        >
                          <span>Open</span>
                          <ArrowUpRight className="h-3.5 w-3.5" />
                        </button>
                      </div>
                    </div>
                  </div>
                ))}
              </div>
            </motion.div>
          </motion.div>
        )}
      </AnimatePresence>
    </section>
  );
}

export default ShowcaseSection;
