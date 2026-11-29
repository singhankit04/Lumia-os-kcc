"use client";

import { useId, type ReactNode } from "react";
import { APPS } from "@/lib/apps";
import type { AppId } from "@/lib/types";
import { GLYPH_BODY } from "./glyphs";

/* Lumia's app marks. Each is a hand-composed squircle: a tinted depth gradient, an inner rim and specular
   on top, a contact shadow below, and one purposeful glyph with its own silhouette. Palette is graphite,
   warm white and Lumen amber over the app's tone. All vector, so it stays crisp at dock magnification.
   `flat` drops the shadow, specular and glyph shadow for 20-28px uses (menus, lists). */

const W = "#FFF4E2"; // warm white
const AMBER = "#F6B64A"; // Lumen amber
const INK = "#1E1A14"; // warm graphite

/** A superellipse (n = 5) in a 100 box: the continuous-corner squircle, as a path. */
const SQUIRCLE = (() => {
  const pts: string[] = [];
  const N = 96;
  for (let i = 0; i < N; i++) {
    const t = (i / N) * Math.PI * 2;
    const c = Math.cos(t);
    const s = Math.sin(t);
    const x = 50 + 50 * Math.sign(c) * Math.abs(c) ** (2 / 5);
    const y = 50 + 50 * Math.sign(s) * Math.abs(s) ** (2 / 5);
    pts.push(`${i ? "L" : "M"}${x.toFixed(2)} ${y.toFixed(2)}`);
  }
  return pts.join("") + "Z";
})();

const star = (cx: number, cy: number, r: number) =>
  `M${cx} ${cy - r}C${cx + r * 0.08} ${cy - r * 0.35} ${cx + r * 0.35} ${cy - r * 0.08} ${cx + r} ${cy}C${cx + r * 0.35} ${cy + r * 0.08} ${cx + r * 0.08} ${cy + r * 0.35} ${cx} ${cy + r}C${cx - r * 0.08} ${cy + r * 0.35} ${cx - r * 0.35} ${cy + r * 0.08} ${cx - r} ${cy}C${cx - r * 0.35} ${cy - r * 0.08} ${cx - r * 0.08} ${cy - r * 0.35} ${cx} ${cy - r}Z`;

const Codi = ({ name, x, y, size, fill }: { name: keyof typeof GLYPH_BODY; x: number; y: number; size: number; fill: string }) => (
  <g transform={`translate(${x} ${y}) scale(${size / 16})`} style={{ color: fill }} dangerouslySetInnerHTML={{ __html: GLYPH_BODY[name] }} />
);

const GLYPHS: Record<AppId, () => ReactNode> = {
  // Constellation: one large star, two satellites.
  assistant: () => (
    <>
      <path d={star(44, 56, 27)} fill={INK} />
      <path d={star(74, 28, 12)} fill={INK} />
      <path d={star(76, 72, 6.5)} fill="#FFFBF2" />
    </>
  ),
  // A terminal window: three lights, a prompt, a Lumen cursor.
  ide: () => (
    <>
      <rect x="19" y="23" width="62" height="54" rx="10" fill="#fff" fillOpacity="0.09" stroke={W} strokeWidth="3.5" />
      <path d="M19 38.5H81" stroke={W} strokeOpacity="0.55" strokeWidth="2.5" />
      <circle cx="29" cy="30.8" r="2.4" fill={AMBER} />
      <circle cx="37" cy="30.8" r="2.4" fill={W} fillOpacity="0.55" />
      <circle cx="45" cy="30.8" r="2.4" fill={W} fillOpacity="0.55" />
      <path d="M30 50L40 58L30 66" fill="none" stroke={W} strokeWidth="5.5" strokeLinecap="round" strokeLinejoin="round" />
      <rect x="46" y="62" width="17" height="5.5" rx="2.75" fill={AMBER} />
    </>
  ),
  // A clapper board: striped arm, play wedge.
  video: () => (
    <>
      <rect x="21" y="44" width="58" height="34" rx="7.5" fill={W} />
      <path d="M45 52.5V69.5L60 61Z" fill="#4A2208" fillOpacity="0.9" strokeLinejoin="round" stroke="#4A2208" strokeOpacity="0.9" strokeWidth="3" />
      <g transform="rotate(-13 21 41)">
        <rect x="20" y="28" width="60" height="14.5" rx="4.5" fill={W} />
        <path d="M33 28.5H42L36 42H27Z M50 28.5H59L53 42H44Z M67 28.5H76L70 42H61Z" fill="#4A2208" fillOpacity="0.88" />
      </g>
    </>
  ),
  // A telescope aimed at a new star.
  research: () => (
    <>
      <Codi name="telescope" x={11} y={15} size={72} fill={W} />
      <path d={star(79, 25, 11)} fill={AMBER} />
    </>
  ),
  // Rising bars with a Lumen trend line.
  data: () => (
    <>
      <rect x="21" y="55" width="14" height="22" rx="4" fill={W} fillOpacity="0.55" />
      <rect x="43" y="43" width="14" height="34" rx="4" fill={W} fillOpacity="0.8" />
      <rect x="65" y="31" width="14" height="46" rx="4" fill={W} />
      <path d="M20 44L40 31L58 36L80 17" fill="none" stroke={AMBER} strokeWidth="5" strokeLinecap="round" strokeLinejoin="round" />
      <circle cx="80" cy="17" r="5.2" fill={AMBER} />
    </>
  ),
  // A globe with a cursor sailing over it.
  browser: () => (
    <>
      <circle cx="47" cy="47" r="27" fill="none" stroke={W} strokeWidth="5" />
      <ellipse cx="47" cy="47" rx="11.5" ry="27" fill="none" stroke={W} strokeOpacity="0.8" strokeWidth="3.5" />
      <path d="M20.5 47H73.5" stroke={W} strokeOpacity="0.8" strokeWidth="3.5" />
      <path d="M58 54L86 66L73 72L67 86Z" fill={AMBER} stroke="#2B2A24" strokeWidth="3.5" strokeLinejoin="round" />
    </>
  ),
  // A page with a folded corner and a pencil laid across it.
  docs: () => (
    <g transform="translate(-3 -4)">
      <path d="M27 21H55L71 37V77a6 6 0 0 1-6 6H33a6 6 0 0 1-6-6V27a6 6 0 0 1 6-6Z" fill={INK} />
      <path d="M52 17V32a3 3 0 0 0 3 3H68" fill="none" stroke="#FFF0C4" strokeOpacity="0.8" strokeWidth="3" strokeLinejoin="round" />
      <path d="M30 48H52M30 58H48M30 68H42" stroke="#FFF0C4" strokeOpacity="0.85" strokeWidth="4" strokeLinecap="round" />
      <g transform="rotate(38 68 64)">
        <rect x="62" y="38" width="12" height="38" rx="2.5" fill="#FFFBF2" stroke={INK} strokeWidth="3" />
        <path d="M62 76H74L68 88Z" fill="#FFFBF2" stroke={INK} strokeWidth="3" strokeLinejoin="round" />
        <rect x="62" y="38" width="12" height="7" rx="2.5" fill={INK} />
      </g>
    </g>
  ),
  // A pen-tool curve with handles and a colour swatch.
  designer: () => (
    <>
      <circle cx="68" cy="68" r="15" fill={AMBER} />
      <path d="M27 68C28 32 58 26 74 36" fill="none" stroke={W} strokeWidth="5" strokeLinecap="round" />
      <path d="M27 68L28 32M74 36L58 29" stroke={W} strokeOpacity="0.6" strokeWidth="2.4" strokeLinecap="round" />
      <circle cx="28" cy="32" r="3.6" fill={W} />
      <circle cx="58" cy="29" r="3.6" fill={W} />
      <rect x="21" y="62" width="12" height="12" rx="2.5" fill={W} />
      <rect x="68" y="30" width="12" height="12" rx="2.5" fill={W} />
    </>
  ),
  // A folder with a sheet sliding out.
  files: () => (
    <>
      <path d="M20 31a6 6 0 0 1 6-6h14.5a6 6 0 0 1 4.2 1.7L51 33H74a6 6 0 0 1 6 6v8H20Z" fill={W} fillOpacity="0.55" />
      <g transform="rotate(-6 48 45)">
        <rect x="30" y="30" width="38" height="30" rx="4" fill={AMBER} />
        <path d="M36 40H58M36 48H50" stroke="#5A3A08" strokeOpacity="0.75" strokeWidth="3.5" strokeLinecap="round" />
      </g>
      <path d="M20 46a6 6 0 0 1 6-6h48a6 6 0 0 1 6 6v25a7 7 0 0 1-7 7H27a7 7 0 0 1-7-7Z" fill={W} />
    </>
  ),
  // A plan graph: one lead, two hands.
  crew: () => (
    <>
      <path d="M50 38V50M50 50H28V60M50 50H72V60" fill="none" stroke={W} strokeOpacity="0.8" strokeWidth="4" strokeLinecap="round" strokeLinejoin="round" />
      <circle cx="50" cy="29" r="11" fill={AMBER} />
      <circle cx="28" cy="69" r="9.5" fill={W} />
      <circle cx="72" cy="69" r="9.5" fill={W} />
      <circle cx="50" cy="29" r="4" fill="#5A3A08" fillOpacity="0.6" />
    </>
  ),
  // A chip: recall as hardware.
  memory: () => (
    <>
      <Codi name="chip" x={14} y={14} size={72} fill={INK} />
      <circle cx="50" cy="50" r="9" fill={INK} />
      <circle cx="50" cy="50" r="3.2" fill="#FFFBF2" />
    </>
  ),
  // A wand throwing sparks.
  codegen: () => (
    <>
      <g transform="rotate(45 44 56)">
        <rect x="38" y="30" width="12" height="52" rx="6" fill={W} />
        <rect x="38" y="30" width="12" height="13" rx="6" fill={AMBER} />
      </g>
      <path d={star(70, 30, 15)} fill={AMBER} />
      <path d={star(28, 30, 7)} fill={W} />
      <path d={star(77, 68, 6)} fill={W} fillOpacity="0.8" />
    </>
  ),
  // A flow: a trigger bolt feeding two steps.
  automation: () => (
    <>
      <path d="M34 50H48C58 50 56 31 66 31M48 50C58 50 56 69 66 69" fill="none" stroke={W} strokeOpacity="0.85" strokeWidth="4.5" strokeLinecap="round" strokeLinejoin="round" />
      <circle cx="28" cy="50" r="13" fill={AMBER} />
      <path d="M31 40L24 52H29.5L27 61L35 48H29.5Z" fill="#5A3A08" fillOpacity="0.8" />
      <rect x="62" y="22" width="20" height="18" rx="5" fill={W} />
      <rect x="62" y="60" width="20" height="18" rx="5" fill={W} />
    </>
  ),
  // The gear, with a Lumen hub.
  settings: () => (
    <>
      <Codi name="gear" x={13} y={13} size={74} fill={W} />
      <circle cx="50" cy="50" r="6" fill={AMBER} />
    </>
  ),
};

/** Apps whose base is light (graphite glyph). Everything else is a deep, tinted base with warm-white ink. */
const LIGHT_BASE = new Set<AppId>(["assistant", "docs", "memory"]);

export function AppMark({ id, flat = false }: { id: AppId; flat?: boolean }) {
  const uid = useId().replace(/:/g, "");
  const app = APPS[id];
  const dark = LIGHT_BASE.has(id); // amber-family apps get a light base with graphite ink; the rest sit deep
  const tone = app.tone;
  const top = dark ? `color-mix(in oklch, ${tone} 72%, white)` : `color-mix(in oklch, ${tone} 82%, black)`;
  const bottom = dark ? tone : `color-mix(in oklch, ${tone} 42%, black)`;
  const sh = `${uid}s`;
  const gloss = `${uid}g`;
  const rim = `${uid}r`;
  const g = `${uid}b`;
  const drop = `${uid}d`;
  const blur = `${uid}u`;

  return (
    <svg viewBox="0 0 100 100" width="100%" height="100%" overflow="visible" aria-hidden focusable="false" style={{ display: "block" }}>
      <defs>
        <linearGradient id={g} x1="0.25" y1="0" x2="0.75" y2="1">
          <stop offset="0" style={{ stopColor: top }} />
          <stop offset="1" style={{ stopColor: bottom }} />
        </linearGradient>
        <linearGradient id={gloss} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" stopColor="#fff" stopOpacity={dark ? 0.5 : 0.28} />
          <stop offset="1" stopColor="#fff" stopOpacity="0" />
        </linearGradient>
        <linearGradient id={rim} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" stopColor="#fff" stopOpacity="0.7" />
          <stop offset="0.45" stopColor="#fff" stopOpacity="0.06" />
          <stop offset="1" stopColor="#000" stopOpacity="0.3" />
        </linearGradient>
        <linearGradient id={sh} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0.55" stopColor="#000" stopOpacity="0" />
          <stop offset="1" stopColor="#000" stopOpacity="0.28" />
        </linearGradient>
        <clipPath id={`${uid}c`}>
          <path d={SQUIRCLE} />
        </clipPath>
        {!flat && (
          <>
            <filter id={drop} x="-20%" y="-20%" width="140%" height="150%" colorInterpolationFilters="sRGB">
              <feDropShadow dx="0" dy="1.6" stdDeviation="1.3" floodColor="#000" floodOpacity={dark ? 0.18 : 0.36} />
            </filter>
            <filter id={blur} x="-30%" y="-30%" width="160%" height="170%">
              <feGaussianBlur stdDeviation="3.2" />
            </filter>
          </>
        )}
      </defs>

      {!flat && <path d={SQUIRCLE} transform="translate(3 7.5) scale(.94)" fill="#000" fillOpacity="0.45" filter={`url(#${blur})`} />}
      <path d={SQUIRCLE} fill={`url(#${g})`} />
      <g clipPath={`url(#${uid}c)`}>
        <rect width="100" height="100" fill={`url(#${sh})`} />
        {!flat && <ellipse cx="50" cy="-6" rx="62" ry="40" fill={`url(#${gloss})`} />}
      </g>
      <g filter={flat ? undefined : `url(#${drop})`}>{GLYPHS[id]()}</g>
      <path d={SQUIRCLE} fill="none" stroke={`url(#${rim})`} strokeWidth="1.2" transform="translate(50 50) scale(.988) translate(-50 -50)" />
      <path d={SQUIRCLE} fill="none" stroke="#000" strokeOpacity="0.38" strokeWidth="0.7" />
    </svg>
  );
}
