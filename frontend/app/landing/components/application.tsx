"use client";

import * as React from "react";
import { useRouter } from "next/navigation";
import { AnimatePresence, motion } from "motion/react";
import {
  ArrowRight,
  ChartColumnIncreasing,
  ChevronLeft,
  ChevronRight,
  Clapperboard,
  Cpu,
  Network,
  PenTool,
  Sparkles,
  Terminal,
  X,
} from "lucide-react";
import { CoinRackSelector, type CoinItem } from "@/components/ui/coin-rack-selector";
import { AppMark } from "@/components/icons/AppIcon";
import { useAuth } from "@/hooks/useAuth";
import type { AppId } from "@/lib/types";

const svgIcon = (paths: string) =>
  `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">${paths}</svg>`;

interface LumiaAppShowcaseItem extends CoinItem {
  appId: AppId;
  category: string;
  tagline: string;
  summary: string;
  capabilities: string[];
  Icon: React.ComponentType<{ className?: string }>;
}

const LUMIA_APPS: LumiaAppShowcaseItem[] = [
  {
    id: "assistant",
    appId: "assistant",
    label: "Lumia Assistant",
    color: "#F59E0B",
    category: "Core Intelligence",
    tagline: "Your OS-wide conversational orchestrator.",
    summary:
      "Ask anything in plain language. Lumia Assistant remembers your context, searches live knowledge, and seamlessly hands specialized tasks across every app in your workspace.",
    capabilities: [
      "Persistent personal context",
      "Cross-app task delegation",
      "Real-time voice & chat control",
    ],
    Icon: Sparkles,
    icon: svgIcon(
      '<path d="M11.017 2.814a1 1 0 0 1 1.966 0l1.051 5.558a2 2 0 0 0 1.594 1.594l5.558 1.051a1 1 0 0 1 0 1.966l-5.558 1.051a2 2 0 0 0-1.594 1.594l-1.051 5.558a1 1 0 0 1-1.966 0l-1.051-5.558a2 2 0 0 0-1.594-1.594l-5.558-1.051a1 1 0 0 1 0-1.966l5.558-1.051a2 2 0 0 0 1.594-1.594z"/><path d="M20 2v4"/><path d="M22 4h-4"/><circle cx="4" cy="20" r="2"/>'
    ),
  },
  {
    id: "ide",
    appId: "ide",
    label: "IDE",
    color: "#334155",
    category: "Engineering Sandbox",
    tagline: "Full-stack agentic development inside an isolated runtime.",
    summary:
      "Describe an application, fix, or refactor and the IDE agent writes files, runs terminal builds, resolves errors, and streams a live preview in an isolated sandbox.",
    capabilities: [
      "Isolated terminal & code editor",
      "Autonomous multi-file edits",
      "Live hot-reload app preview",
    ],
    Icon: Terminal,
    icon: svgIcon('<path d="M12 19h8"/><path d="m4 17 6-6-6-6"/>'),
  },
  {
    id: "studio",
    appId: "video",
    label: "Lumia Studio",
    color: "#EA580C",
    category: "Programmable Media",
    tagline: "Video editing powered by code and agentic direction.",
    summary:
      "Edit directly on a deterministic timeline or instruct the Studio agent to cut scenes, animate title cards, sync captions, and render crisp promos automatically.",
    capabilities: [
      "Code-native Remotion timelines",
      "Agent-directed cuts & captions",
      "Instant HD promo exports",
    ],
    Icon: Clapperboard,
    icon: svgIcon(
      '<path d="m12.296 3.464 3.02 3.956"/><path d="M20.2 6 3 11l-.9-2.4c-.3-1.1.3-2.2 1.3-2.5l13.5-4c1.1-.3 2.2.3 2.5 1.3z"/><path d="M3 11h18v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/><path d="m6.18 5.276 3.1 3.899"/>'
    ),
  },
  {
    id: "data",
    appId: "data",
    label: "Lumia Data",
    color: "#0D9488",
    category: "Analytics Engine",
    tagline: "Turn raw datasets into charts and insights in seconds.",
    summary:
      "Upload CSVs or spreadsheets and ask questions conversationally. Lumia Data executes sandboxed Python notebooks to compute trends, regressions, and interactive visualizations.",
    capabilities: [
      "Sandboxed Python execution",
      "Automated chart generation",
      "Notebook cell inspection",
    ],
    Icon: ChartColumnIncreasing,
    icon: svgIcon(
      '<path d="M13 17V9"/><path d="M18 17V5"/><path d="M3 3v16a2 2 0 0 0 2 2h16"/><path d="M8 17v-3"/>'
    ),
  },
  {
    id: "design",
    appId: "designer",
    label: "Lumia Design",
    color: "#E11D48",
    category: "Visual Creation",
    tagline: "Spatial canvas for logos, concepts, and brand assets.",
    summary:
      "Generate cohesive visual directions, app icons, posters, and campaign assets from prompts, then compare iterations side by side on an uncluttered creative light table.",
    capabilities: [
      "Prompt-to-visual generation",
      "Multi-variation batch grid",
      "High-resolution asset review",
    ],
    Icon: PenTool,
    icon: svgIcon(
      '<path d="m18 13-.654-4.736a4 4 0 00-2.756-3.266l-9.163-2.9a2 2 0 00-2.017.493l-.82.819a2 2 0 00-.492 2.017l2.9 9.163a4 4 0 003.266 2.756L13 18"/><path d="M18.648 12.352a1.205 1.205 0 011.704 0l1.296 1.296a1.205 1.205 0 010 1.704l-6.296 6.296a1.205 1.205 0 01-1.704 0l-1.296-1.296a1.205 1.205 0 010-1.704z"/><path d="m3 3 6.586 6.586"/><circle cx="11" cy="11" r="2"/>'
    ),
  },
  {
    id: "crew",
    appId: "crew",
    label: "Lumia Crew",
    color: "#65A30D",
    category: "Multi-Agent Planner",
    tagline: "Decompose ambitious goals across specialist agents.",
    summary:
      "Hand Lumia Crew an end-to-end outcome and it maps out a live execution board—breaking the work into parallel steps and routing each sub-task to the best-suited app.",
    capabilities: [
      "Structured goal decomposition",
      "Parallel cross-app orchestration",
      "Live execution & log tracking",
    ],
    Icon: Network,
    icon: svgIcon(
      '<rect x="16" y="16" width="6" height="6" rx="1"/><rect x="2" y="16" width="6" height="6" rx="1"/><rect x="9" y="2" width="6" height="6" rx="1"/><path d="M5 16v-3a1 1 0 0 1 1-1h12a1 1 0 0 1 1 1v3"/><path d="M12 12V8"/>'
    ),
  },
  {
    id: "memory",
    appId: "memory",
    label: "Lumia Memory",
    color: "#C26D1F",
    category: "Sovereign Recall",
    tagline: "Transparent long-term memory you control completely.",
    summary:
      "Browse everything Lumia remembers about your preferences, projects, and workflows. Add persistent rules, inspect stored context, or forget anything in one click.",
    capabilities: [
      "Inspectable memory vault",
      "Instant add, edit, or forget",
      "Shared context across all apps",
    ],
    Icon: Cpu,
    icon: svgIcon(
      '<path d="M12 20v2"/><path d="M12 2v2"/><path d="M17 20v2"/><path d="M17 2v2"/><path d="M2 12h2"/><path d="M2 17h2"/><path d="M2 7h2"/><path d="M20 12h2"/><path d="M20 17h2"/><path d="M20 7h2"/><path d="M7 20v2"/><path d="M7 2v2"/><rect x="4" y="4" width="16" height="16" rx="2"/><rect x="8" y="8" width="8" height="8" rx="1"/>'
    ),
  },
];

export function ApplicationSection() {
  const router = useRouter();
  const { phase } = useAuth();
  const isAuthed = phase === "authed";

  const sectionRef = React.useRef<HTMLElement>(null);
  const [activeIndex, setActiveIndex] = React.useState(0);
  const [selectedIndex, setSelectedIndex] = React.useState<number | null>(null);
  const [navTarget, setNavTarget] = React.useState<{ index: number; seq: number } | null>(null);

  const selectedApp = selectedIndex !== null ? LUMIA_APPS[selectedIndex] : null;

  const handleSelect = React.useCallback((_item: CoinItem, index: number) => {
    setSelectedIndex((prev) => (prev === index ? null : index));
  }, []);

  const stepIntro = React.useCallback((dir: -1 | 1) => {
    setSelectedIndex((prev) => {
      const base = prev ?? activeIndex;
      const next = (base + dir + LUMIA_APPS.length) % LUMIA_APPS.length;
      setNavTarget((cur) => ({ index: next, seq: (cur?.seq ?? 0) + 1 }));
      return next;
    });
  }, [activeIndex]);

  React.useEffect(() => {
    if (selectedIndex === null) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setSelectedIndex(null);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [selectedIndex]);

  return (
    <section
      ref={sectionRef}
      id="applications"
      className="relative w-full h-[210vh] bg-[#050505] text-white select-none"
    >
      <div className="sticky top-0 h-screen min-h-[640px] w-full overflow-hidden flex flex-col bg-[#050505]">
        {/* Seamless top & bottom obsidian bridges connecting Hero -> Applications -> Connectors */}
        <div className="pointer-events-none absolute top-0 inset-x-0 h-24 bg-gradient-to-b from-[#0D0D0D] to-transparent z-20" />
        <div className="pointer-events-none absolute bottom-0 inset-x-0 h-24 bg-gradient-to-t from-[#0D0D0D] to-transparent z-20" />

        <CoinRackSelector
          className="h-full min-h-[640px] flex-1"
          eyebrow={
            <>
              <span className="text-amber-400">APPLICATIONS</span>
              <span className="text-white/25">/</span>
              <span className="text-white/45">LUMIA SUITE</span>
            </>
          }
          title="Seven native apps. One intelligence."
          items={LUMIA_APPS}
          defaultIndex={0}
          headingFont="var(--font-geist-sans), system-ui, sans-serif"
          scrollContainerRef={sectionRef}
          scrollSpan={LUMIA_APPS.length - 1}
          hoverGlide
          selectOnAnyClick
          paused={selectedIndex !== null}
          navigateTo={navTarget}
          onActiveChange={(_item, idx) => setActiveIndex(idx)}
          onSelect={handleSelect}
          footer={
            selectedIndex === null ? (
              <div className="flex flex-col items-center gap-2.5 text-center px-4">
                <div className="flex items-center gap-1.5">
                  {LUMIA_APPS.map((app, i) => {
                    const isActive = i === activeIndex;
                    return (
                      <button
                        key={app.id}
                        type="button"
                        aria-label={`Inspect ${app.label}`}
                        onClick={() => {
                          setNavTarget((cur) => ({ index: i, seq: (cur?.seq ?? 0) + 1 }));
                          setSelectedIndex(i);
                        }}
                        className="group p-1 cursor-pointer"
                      >
                        <span
                          className={`block h-1.5 rounded-full transition-all duration-300 ${
                            isActive ? "w-6 bg-white" : "w-1.5 bg-white/25 group-hover:bg-white/60"
                          }`}
                        />
                      </button>
                    );
                  })}
                </div>
                <p className="font-mono text-[10px] sm:text-[11px] uppercase tracking-[0.22em] text-white/45">
                  Scroll, hover, or click any app coin for introduction
                </p>
              </div>
            ) : null
          }
        />

        {/* App Introduction Panel when clicked */}
        <AnimatePresence>
          {selectedApp && (
            <motion.div
              key={selectedApp.id}
              initial={{ opacity: 0, y: 24, scale: 0.98 }}
              animate={{ opacity: 1, y: 0, scale: 1 }}
              exit={{ opacity: 0, y: 18, scale: 0.98 }}
              transition={{ duration: 0.28, ease: [0.16, 1, 0.3, 1] }}
              className="pointer-events-none absolute inset-x-0 bottom-5 sm:bottom-8 z-30 flex justify-center px-4 sm:px-6"
            >
              <div
                role="dialog"
                aria-label={`${selectedApp.label} introduction`}
                className="pointer-events-auto relative w-full max-w-2xl overflow-hidden rounded-3xl border border-white/15 bg-[#0A0B0E]/88 p-5 sm:p-6 shadow-[0_28px_80px_rgba(0,0,0,0.85)] backdrop-blur-2xl"
              >
                {/* Top colored hairline accent */}
                <div
                  className="absolute inset-x-0 top-0 h-[2px] opacity-85"
                  style={{
                    background: `linear-gradient(90deg, transparent, ${selectedApp.color}, transparent)`,
                  }}
                />

                <div className="flex items-start justify-between gap-4">
                  <div className="flex items-center gap-3.5 min-w-0">
                    <div className="h-12 w-12 shrink-0 rounded-2xl shadow-lg">
                      <AppMark id={selectedApp.appId} />
                    </div>
                    <div className="min-w-0">
                      <div className="flex items-center gap-2 font-mono text-[10px] uppercase tracking-[0.2em] text-white/50">
                        <span>
                          0{(selectedIndex ?? 0) + 1} / 0{LUMIA_APPS.length}
                        </span>
                        <span className="text-white/25">•</span>
                        <span style={{ color: selectedApp.color }}>{selectedApp.category}</span>
                      </div>
                      <h3 className="mt-0.5 truncate font-sans text-xl sm:text-2xl font-bold tracking-tight text-white">
                        {selectedApp.label}
                      </h3>
                    </div>
                  </div>

                  <div className="flex items-center gap-1.5 shrink-0">
                    <button
                      type="button"
                      onClick={() => stepIntro(-1)}
                      aria-label="Previous application"
                      className="flex h-8 w-8 items-center justify-center rounded-full border border-white/10 bg-white/[0.05] text-white/70 transition-colors hover:bg-white/10 hover:text-white cursor-pointer"
                    >
                      <ChevronLeft className="h-4 w-4" />
                    </button>
                    <button
                      type="button"
                      onClick={() => stepIntro(1)}
                      aria-label="Next application"
                      className="flex h-8 w-8 items-center justify-center rounded-full border border-white/10 bg-white/[0.05] text-white/70 transition-colors hover:bg-white/10 hover:text-white cursor-pointer"
                    >
                      <ChevronRight className="h-4 w-4" />
                    </button>
                    <button
                      type="button"
                      onClick={() => setSelectedIndex(null)}
                      aria-label="Close introduction"
                      className="ml-1 flex h-8 w-8 items-center justify-center rounded-full border border-white/10 bg-white/[0.05] text-white/70 transition-colors hover:bg-white/15 hover:text-white cursor-pointer"
                    >
                      <X className="h-4 w-4" />
                    </button>
                  </div>
                </div>

                <p className="mt-3 text-sm sm:text-[15px] font-medium text-white/90">
                  {selectedApp.tagline}
                </p>
                <p className="mt-1.5 text-xs sm:text-sm leading-relaxed text-white/60">
                  {selectedApp.summary}
                </p>

                <div className="mt-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3 pt-3 border-t border-white/10">
                  <div className="flex flex-wrap gap-1.5">
                    {selectedApp.capabilities.map((cap) => (
                      <span
                        key={cap}
                        className="inline-flex items-center gap-1.5 rounded-full border border-white/10 bg-white/[0.04] px-2.5 py-1 text-[11px] font-medium text-white/75"
                      >
                        <selectedApp.Icon className="h-3 w-3 opacity-75" />
                        {cap}
                      </span>
                    ))}
                  </div>

                  <button
                    type="button"
                    onClick={() => router.push(isAuthed ? "/" : "/auth?mode=signin")}
                    className="inline-flex shrink-0 items-center justify-center gap-2 rounded-full bg-white px-4 py-2 text-xs font-semibold text-black transition-all hover:bg-white/90 active:scale-[0.98] cursor-pointer"
                  >
                    <span>{isAuthed ? `Open ${selectedApp.label}` : "Launch Lumia OS"}</span>
                    <ArrowRight className="h-3.5 w-3.5" />
                  </button>
                </div>
              </div>
            </motion.div>
          )}
        </AnimatePresence>
      </div>
    </section>
  );
}

export default ApplicationSection;
