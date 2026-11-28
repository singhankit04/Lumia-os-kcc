"use client";

import clsx from "clsx";
import { ArrowLeft, ArrowRight } from "lucide-react";
import { AnimatePresence, motion } from "motion/react";
import Image from "next/image";
import { useCallback, useState, type ReactNode } from "react";
import { useAuth } from "@/hooks/useAuth";
import { useOS } from "@/hooks/useOS";
import type { ThemePref, WallpaperPref } from "@/lib/types";
import KeysForm, { type KeysDoc } from "../keys/KeysForm";
import { GlassLayer } from "../ui";
import VoiceStep from "./VoiceStep";

/* First-run Setup Assistant: Welcome → Appearance → Intelligence (your own key, or Lumia's) →
   Voice → Done. It sits over the live wallpaper so theme and wallpaper changes are visible behind it. */

type StepId = "welcome" | "appearance" | "ai" | "voice" | "done";
const STEPS: StepId[] = ["welcome", "appearance", "ai", "voice", "done"];

const THEMES: { id: ThemePref; label: string }[] = [
  { id: "auto", label: "Auto" },
  { id: "light", label: "Light" },
  { id: "dark", label: "Dark" },
];
const WALLPAPERS: { id: WallpaperPref; label: string }[] = [
  { id: "obsidian", label: "Obsidian" },
  { id: "dune", label: "Dune" },
  { id: "ember", label: "Ember" },
];

function Heading({ title, body }: { title: string; body: string }) {
  return (
    <div className="mb-5">
      <h1 className="text-[26px] leading-tight font-semibold tracking-[-0.02em] max-[520px]:text-[22px]">{title}</h1>
      <p className="mt-1.5 max-w-[46ch] text-[14px] leading-relaxed text-fg-2">{body}</p>
    </div>
  );
}

function AppearanceStep() {
  const { state, setPref } = useOS();
  const { prefs } = state;
  return (
    <>
      <Heading title="Make it yours" body="Pick a look. You can change it any time in Settings." />
      <div role="radiogroup" aria-label="Theme" className="control inline-flex rounded-full p-0.5">
        {THEMES.map((t) => (
          <button
            key={t.id}
            role="radio"
            aria-checked={prefs.theme === t.id}
            data-selected={prefs.theme === t.id}
            onClick={() => setPref({ theme: t.id })}
            className={clsx("rounded-full px-5 py-1.5 text-[13.5px] font-medium", prefs.theme === t.id && "bg-[var(--glass-selected)]")}
          >
            {t.label}
          </button>
        ))}
      </div>
      <div className="mt-5 grid grid-cols-3 gap-3">
        {WALLPAPERS.map((w) => {
          const on = prefs.wallpaper === w.id || (prefs.wallpaper === "auto" && w.id === "obsidian");
          return (
            <button key={w.id} aria-pressed={on} onClick={() => setPref({ wallpaper: w.id })} className="text-left">
              <span className={clsx("relative block h-[84px] overflow-hidden rounded-[16px] transition-shadow", on ? "shadow-[0_0_0_2px_var(--ring)]" : "shadow-[inset_0_0_0_.5px_var(--edge)]")}>
                <span className="wp" data-wp={w.id} />
              </span>
              <span className="mt-1.5 block px-0.5 text-[13px] font-medium">{w.label}</span>
            </button>
          );
        })}
      </div>
    </>
  );
}

function AiStep({ onKeys }: { onKeys: (d: KeysDoc) => void }) {
  return (
    <>
      <Heading title="Choose your intelligence" body="Bring your own API key, or skip this and use Lumia's built-in model. Your key stays on the server, encrypted." />
      <KeysForm onChange={onKeys} />
    </>
  );
}

function DoneStep({ name }: { name: string }) {
  const tips: [string, string][] = [
    ["Ctrl / ⌘ K", "Search apps and files"],
    ["“OK Lumia”", "Ask anything, or control the OS by voice"],
    ["Dock", "Open an app. Bounce means it's starting."],
  ];
  return (
    <>
      <Heading title={`You're all set, ${name.split(" ")[0]}`} body="Lumia is ready. A few things worth knowing:" />
      <ul className="grid gap-2">
        {tips.map(([k, v]) => (
          <li key={k} className="flex items-center gap-3 rounded-[14px] bg-[var(--glass-control)] px-3.5 py-2.5 text-[13.5px]">
            <kbd className="control min-w-[88px] rounded-md px-2 py-0.5 text-center font-mono text-[12px]">{k}</kbd>
            <span className="text-fg-2">{v}</span>
          </li>
        ))}
      </ul>
    </>
  );
}

export default function SetupAssistant() {
  const { user, setOnboarded } = useAuth();
  const [i, setI] = useState(0);
  const [dir, setDir] = useState(1);
  const [keysSet, setKeysSet] = useState(false);
  const step = STEPS[i];
  const last = i === STEPS.length - 1;

  const go = useCallback((n: number) => {
    setDir(n > i ? 1 : -1);
    setI(Math.min(Math.max(n, 0), STEPS.length - 1));
  }, [i]);

  const body: Record<StepId, ReactNode> = {
    welcome: (
      <div className="flex flex-col items-center py-4 text-center">
        <Image src="/brand/lumia-mark-128.png" alt="" width={128} height={100} priority className="mark h-16 w-auto" />
        <h1 className="mt-6 text-[30px] leading-tight font-semibold tracking-[-0.025em] max-[520px]:text-[24px]">Welcome to Lumia</h1>
        <p className="mt-2 max-w-[40ch] text-[14.5px] leading-relaxed text-fg-2">
          An operating system for builders. Let&apos;s set it up. It takes about a minute.
        </p>
      </div>
    ),
    appearance: <AppearanceStep />,
    ai: <AiStep onKeys={(d) => setKeysSet(!d.using_default)} />,
    voice: <VoiceStep />,
    done: <DoneStep name={user?.name ?? ""} />,
  };

  const primary = last ? "Open Lumia" : step === "welcome" ? "Get started" : step === "ai" && !keysSet ? "Skip for now" : "Continue";

  return (
    <div className="fixed inset-0 z-[1500] grid place-items-center overflow-y-auto px-4 py-6">
      <motion.div
        initial={{ opacity: 0, y: 12, scale: 0.985 }}
        animate={{ opacity: 1, y: 0, scale: 1 }}
        transition={{ duration: 0.32, ease: [0.16, 1, 0.3, 1] }}
        className="relative w-full max-w-[580px] rounded-[30px]"
        role="dialog"
        aria-label="Set up Lumia"
      >
        <GlassLayer variant="glass-pop" radius={30} />
        <div className="relative z-10 flex min-h-[460px] flex-col px-8 pt-7 pb-6 max-[520px]:px-5">
          <div className="mb-5 flex items-center justify-between">
            <ol className="flex items-center gap-1.5" aria-label={`Step ${i + 1} of ${STEPS.length}`}>
              {STEPS.map((s, n) => (
                <li key={s} aria-current={n === i ? "step" : undefined} className={clsx("h-1.5 rounded-full transition-all", n === i ? "w-6 bg-[var(--accent)]" : n < i ? "w-1.5 bg-[var(--fg-2)]" : "w-1.5 bg-[var(--fg-3)] opacity-50")} />
              ))}
            </ol>
            {!last && (
              <button onClick={() => void setOnboarded(true)} className="text-[12.5px] font-medium text-fg-2 hover:text-fg">
                Skip setup
              </button>
            )}
          </div>

          <div className="relative flex-1">
            <AnimatePresence mode="wait" initial={false} custom={dir}>
              <motion.div
                key={step}
                custom={dir}
                initial={{ opacity: 0, x: 18 * dir }}
                animate={{ opacity: 1, x: 0 }}
                exit={{ opacity: 0, x: -18 * dir }}
                transition={{ duration: 0.2, ease: [0.16, 1, 0.3, 1] }}
              >
                {body[step]}
              </motion.div>
            </AnimatePresence>
          </div>

          <div className="mt-6 flex items-center justify-between">
            <button onClick={() => go(i - 1)} disabled={i === 0} aria-label="Back" className={clsx("control flex h-10 items-center gap-1.5 rounded-full px-4 text-[13.5px] font-medium", i === 0 && "invisible")}>
              <ArrowLeft size={15} /> Back
            </button>
            <button
              autoFocus
              onClick={() => (last ? void setOnboarded(true) : go(i + 1))}
              className="btn-primary flex h-10 items-center gap-2 rounded-full px-6 text-[14px] font-semibold"
            >
              {primary} {!last && <ArrowRight size={15} />}
            </button>
          </div>
        </div>
      </motion.div>
    </div>
  );
}
