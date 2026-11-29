// The 140 OpenMotion animation templates (entrance 40, emphasis 55, exit 14, transition 16, load 15) with their build()
// generators, plus the data API the editor and agent use: listTemplates(), getTemplate(), instantiate().
// Ported from OpenMotion motion/templates/* (MIT, (c) 2026 Yuan-Man; see NOTICE). Math.random() in the original
// confetti template became a PRNG seeded from the template id, so build() is deterministic.
import type { Easing } from "./easing";
import { easingPreset, easingSpring, hashString, seededRandom } from "./easing";
import type { Keyframe, MotionComponent, MotionSpec } from "./spec";

export type ComponentDraft = Omit<MotionComponent, "id" | "templateId">;
export type TemplateCategory = "entrance" | "exit" | "emphasis" | "transition" | "load";
export interface TemplateDef {
  id: string;
  name: string;
  category: TemplateCategory;
  description: string;
  tags: string[];
  build: () => ComponentDraft[];
}

let orderCounter = 0;
let rng: () => number = seededRandom(1);
const resetOrder = () => { orderCounter = 0; };

type DraftOpts = Partial<Pick<MotionComponent, "durationMs" | "delayMs" | "iterationCount" | "direction" | "fillMode" | "easing" | "keyframes" | "style">> &
  { selector?: string | null; sceneId?: string | null; trigger?: string };

/** Build a component draft with sensible defaults. */
function draft(name: string, opts: DraftOpts = {}): ComponentDraft {
  return {
    name,
    durationMs: opts.durationMs ?? 800,
    delayMs: opts.delayMs ?? 0,
    iterationCount: opts.iterationCount ?? 1,
    direction: opts.direction ?? "normal",
    fillMode: opts.fillMode ?? "forwards",
    easing: opts.easing ?? easingPreset("ease-out"),
    keyframes: opts.keyframes ?? [],
    style: opts.style ?? {},
    orderIndex: orderCounter++,
    parentId: null,
  };
}
const kf = (offset: number, properties: Keyframe["properties"], easing?: Easing): Keyframe =>
  easing ? { offset, properties, easing } : { offset, properties };
void easingSpring;

// ---- fade ----
const fadeTemplate: TemplateDef = (() => {
  const fadeTemplate: TemplateDef = {
    id: "tpl-fade-in",
    name: "Fade In",
    category: "entrance",
    description: "A soft opacity rise from 0 to 1 — the calm entrance.",
    tags: ["opacity", "entrance", "minimal"],
    build: () => [
      draft("Title", {
        durationMs: 800,
        easing: easingPreset("ease-out"),
        keyframes: [kf(0, { opacity: 0 }), kf(1, { opacity: 1 })],
        style: {
          _content: "Fade In",
          fontSize: 48,
          fontWeight: 700,
          color: "#f4f6fb",
        },
      }),
    ],
  };
  return fadeTemplate;
})();

// ---- slide ----
const slideTemplate: TemplateDef = (() => {
  const slideTemplate: TemplateDef = {
    id: "tpl-slide-up",
    name: "Slide Up",
    category: "entrance",
    description: "Rises into place from below with a confident ease-out.",
    tags: ["translate", "entrance"],
    build: () => [
      draft("Heading", {
        durationMs: 700,
        easing: easingPreset("ease-out-cubic"),
        keyframes: [
          kf(0, { translateY: 40, opacity: 0 }),
          kf(1, { translateY: 0, opacity: 1 }),
        ],
        style: { _content: "Slide Up", fontSize: 48, fontWeight: 700, color: "#f4f6fb" },
      }),
      draft("Subhead", {
        durationMs: 700,
        delayMs: 150,
        easing: easingPreset("ease-out-cubic"),
        keyframes: [
          kf(0, { translateY: 24, opacity: 0 }),
          kf(1, { translateY: 0, opacity: 1 }),
        ],
        style: { _content: "Rises into place", fontSize: 20, color: "#9aa4b2" },
      }),
    ],
  };
  return slideTemplate;
})();

// ---- bounce ----
const bounceTemplate: TemplateDef = (() => {
  const bounceTemplate: TemplateDef = {
    id: "tpl-bounce-in",
    name: "Bounce In",
    category: "entrance",
    description: "Drops in with a springy overshoot — playful and energetic.",
    tags: ["bounce", "spring", "entrance"],
    build: () => [
      draft("Badge", {
        durationMs: 900,
        easing: easingPreset("bounce"),
        keyframes: [
          kf(0, { translateY: -120, opacity: 0 }),
          kf(0.6, { translateY: 12, opacity: 1 }),
          kf(1, { translateY: 0 }),
        ],
        style: {
          _content: "Bounce",
          _tag: "button",
          padding: "12px 24px",
          borderRadius: 999,
          backgroundColor: "#6366f1",
          color: "#ffffff",
          fontSize: 18,
          fontWeight: 600,
        },
      }),
    ],
  };
  return bounceTemplate;
})();

// ---- scale ----
const scaleTemplate: TemplateDef = (() => {
  const scaleTemplate: TemplateDef = {
    id: "tpl-scale-in",
    name: "Scale In",
    category: "entrance",
    description: "Grows from nothing with a smooth ease — focused and clean.",
    tags: ["scale", "entrance"],
    build: () => [
      draft("Card", {
        durationMs: 600,
        easing: easingPreset("back"),
        keyframes: [kf(0, { scale: 0, opacity: 0 }), kf(1, { scale: 1, opacity: 1 })],
        style: {
          _content: "Card",
          width: 200,
          height: 120,
          borderRadius: 16,
          backgroundColor: "#1f2937",
          display: "flex",
          alignItems: "center",
          justifyContent: "center",
          fontSize: 24,
          fontWeight: 600,
          color: "#f4f6fb",
          boxShadow: "0 20px 50px rgba(0,0,0,0.4)",
        },
      }),
    ],
  };
  return scaleTemplate;
})();

// ---- rotate ----
const rotateTemplate: TemplateDef = (() => {
  const rotateTemplate: TemplateDef = {
    id: "tpl-flip-in",
    name: "Flip In",
    category: "entrance",
    description: "Rotates into view on the Y axis with a 3D turn.",
    tags: ["rotate", "3d", "entrance"],
    build: () => [
      draft("Panel", {
        durationMs: 800,
        easing: easingPreset("ease-out-cubic"),
        keyframes: [
          kf(0, { rotateY: 90, opacity: 0 }),
          kf(1, { rotateY: 0, opacity: 1 }),
        ],
        style: {
          _content: "Flip",
          width: 200,
          height: 120,
          borderRadius: 16,
          backgroundColor: "#0ea5e9",
          display: "flex",
          alignItems: "center",
          justifyContent: "center",
          fontSize: 28,
          fontWeight: 700,
          color: "#ffffff",
        },
      }),
    ],
  };
  return rotateTemplate;
})();

// ---- logoReveal ----
const logoRevealTemplate: TemplateDef = (() => {
  /** A richer composite template: staggered entrance showcase. */
  const logoRevealTemplate: TemplateDef = {
    id: "tpl-logo-reveal",
    name: "Logo Reveal",
    category: "entrance",
    description: "A staggered brand entrance — mark, wordmark, tagline cascading in.",
    tags: ["composite", "stagger", "brand"],
    build: () => {
      resetOrder();
      return [
        draft("Mark", {
          durationMs: 700,
          easing: easingPreset("back"),
          keyframes: [kf(0, { scale: 0, rotate: -90, opacity: 0 }), kf(1, { scale: 1, rotate: 0, opacity: 1 })],
          style: {
            width: 72,
            height: 72,
            borderRadius: 18,
            backgroundColor: "#6366f1",
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
            fontSize: 36,
            fontWeight: 800,
            color: "#ffffff",
            _content: "M",
          },
        }),
        draft("Wordmark", {
          durationMs: 600,
          delayMs: 200,
          easing: easingPreset("ease-out-cubic"),
          keyframes: [kf(0, { translateX: -24, opacity: 0 }), kf(1, { translateX: 0, opacity: 1 })],
          style: { _content: "Motion", fontSize: 44, fontWeight: 800, color: "#f4f6fb" },
        }),
        draft("Tagline", {
          durationMs: 600,
          delayMs: 380,
          easing: easingPreset("ease-out"),
          keyframes: [kf(0, { translateY: 12, opacity: 0 }), kf(1, { translateY: 0, opacity: 1 })],
          style: { _content: "alive on the page", fontSize: 18, color: "#9aa4b2" },
        }),
      ];
    },
  };
  return logoRevealTemplate;
})();

// ---- pulse ----
const pulseTemplate: TemplateDef = (() => {
  const pulseTemplate: TemplateDef = {
    id: "tpl-pulse",
    name: "Pulse",
    category: "emphasis",
    description: "A breathing scale loop that draws the eye without shouting.",
    tags: ["scale", "loop", "emphasis"],
    build: () => [
      draft("Dot", {
        durationMs: 1200,
        iterationCount: "infinite",
        direction: "alternate",
        easing: easingPreset("ease-in-out"),
        keyframes: [kf(0, { scale: 1, opacity: 0.8 }), kf(1, { scale: 1.25, opacity: 1 })],
        style: {
          width: 80,
          height: 80,
          borderRadius: "50%",
          backgroundColor: "#22c55e",
          boxShadow: "0 0 40px rgba(34,197,94,0.6)",
        },
      }),
    ],
  };
  return pulseTemplate;
})();

// ---- squashStretch ----
const squashStretchTemplate: TemplateDef = (() => {
  const squashStretchTemplate: TemplateDef = {
    id: "tpl-squash-stretch",
    name: "Squash & Stretch",
    category: "emphasis",
    description: "A classic animation principle: squash on impact, stretch on release.",
    tags: ["scale", "squash", "emphasis"],
    build: () => [
      draft("Ball", {
        durationMs: 1000,
        iterationCount: "infinite",
        direction: "alternate",
        easing: easingPreset("ease-in-out-cubic"),
        keyframes: [
          kf(0, { translateY: -80, scaleX: 0.8, scaleY: 1.2 }),
          kf(0.5, { translateY: 0, scaleX: 1.3, scaleY: 0.7 }),
          kf(1, { translateY: -80, scaleX: 0.8, scaleY: 1.2 }),
        ],
        style: {
          width: 70,
          height: 70,
          borderRadius: "50%",
          backgroundColor: "#f59e0b",
        },
      }),
    ],
  };
  return squashStretchTemplate;
})();

// ---- spin ----
const spinTemplate: TemplateDef = (() => {
  const spinTemplate: TemplateDef = {
    id: "tpl-spin",
    name: "Spin Loader",
    category: "load",
    description: "An infinite rotation — the classic loading indicator.",
    tags: ["rotate", "loop", "load"],
    build: () => [
      draft("Spinner", {
        durationMs: 1000,
        iterationCount: "infinite",
        direction: "normal",
        easing: easingPreset("linear"),
        keyframes: [kf(0, { rotate: 0 }), kf(1, { rotate: 360 })],
        style: {
          width: 56,
          height: 56,
          borderRadius: "50%",
          border: "6px solid rgba(255,255,255,0.15)",
          borderTopColor: "#6366f1",
        },
      }),
    ],
  };
  return spinTemplate;
})();

// ---- resize ----
const resizeTemplate: TemplateDef = (() => {
  const resizeTemplate: TemplateDef = {
    id: "tpl-resize",
    name: "Resize",
    category: "entrance",
    description: "Expands width and height from a compact size — flexible and adaptive.",
    tags: ["resize", "scale", "entrance"],
    build: () => [
      draft("Panel", {
        durationMs: 700,
        easing: easingPreset("smooth"),
        keyframes: [
          kf(0, { width: 80, height: 80, opacity: 0 }),
          kf(1, { width: 240, height: 160, opacity: 1 }),
        ],
        style: {
          _content: "Resize",
          width: 240,
          height: 160,
          borderRadius: 14,
          backgroundColor: "#0ea5e9",
          display: "flex",
          alignItems: "center",
          justifyContent: "center",
          fontSize: 22,
          fontWeight: 700,
          color: "#ffffff",
          overflow: "hidden",
        },
      }),
    ],
  };
  return resizeTemplate;
})();

// ---- spring ----
const springTemplate: TemplateDef = (() => {
  const springTemplate: TemplateDef = {
    id: "tpl-spring",
    name: "Spring",
    category: "entrance",
    description: "Physics-driven entrance with spring easing — natural overshoot and settle.",
    tags: ["spring", "physics", "entrance"],
    build: () => [
      draft("Orb", {
        durationMs: 1000,
        easing: easingSpring(140, 12, 1),
        keyframes: [
          kf(0, { scale: 0.2, opacity: 0 }),
          kf(0.5, { scale: 1.1, opacity: 1 }),
          kf(1, { scale: 1 }),
        ],
        style: {
          _content: "Spring",
          width: 120,
          height: 120,
          borderRadius: "50%",
          backgroundColor: "#22c55e",
          display: "flex",
          alignItems: "center",
          justifyContent: "center",
          fontSize: 20,
          fontWeight: 700,
          color: "#ffffff",
          boxShadow: "0 12px 40px rgba(34,197,94,0.4)",
        },
      }),
    ],
  };
  return springTemplate;
})();

// ---- flipCard ----
const flipCardTemplate: TemplateDef = (() => {
  const flipCardTemplate: TemplateDef = {
    id: "tpl-flip-card",
    name: "Flip Card",
    category: "transition",
    description: "A 3D card flip revealing the back face with rotateY.",
    tags: ["rotateY", "3d", "transition", "card"],
    build: () => [
      draft("Card Front", {
        durationMs: 600,
        easing: easingPreset("ease-in-out"),
        keyframes: [
          kf(0, { rotateY: 0 }),
          kf(1, { rotateY: 180 }),
        ],
        style: {
          _content: "Front",
          width: "200px",
          height: "120px",
          backgroundColor: "#3b82f6",
          borderRadius: 12,
          color: "#ffffff",
          fontSize: 24,
          fontWeight: 700,
          display: "flex",
          alignItems: "center",
          justifyContent: "center",
        },
      }),
    ],
  };
  return flipCardTemplate;
})();

// ---- typewriter ----
const typewriterTemplate: TemplateDef = (() => {
  const typewriterTemplate: TemplateDef = {
    id: "tpl-typewriter",
    name: "Typewriter",
    category: "entrance",
    description: "Text reveals character by character via width animation.",
    tags: ["width", "text", "entrance"],
    build: () => [
      draft("Typewriter Text", {
        durationMs: 1500,
        easing: easingPreset("linear"),
        iterationCount: 1,
        fillMode: "forwards",
        keyframes: [
          kf(0, { width: "0%" }),
          kf(1, { width: "100%" }),
        ],
        style: {
          _content: "Typewriter effect",
          fontSize: 32,
          fontWeight: 600,
          color: "#f4f6fb",
          overflow: "hidden",
          whiteSpace: "nowrap",
          fontFamily: "monospace",
        },
      }),
    ],
  };
  return typewriterTemplate;
})();

// ---- shimmer ----
const shimmerTemplate: TemplateDef = (() => {
  const shimmerTemplate: TemplateDef = {
    id: "tpl-shimmer",
    name: "Shimmer",
    category: "load",
    description: "A skeleton loading bar with a sweeping highlight.",
    tags: ["loading", "skeleton", "translateX"],
    build: () => [
      draft("Shimmer Bar", {
        durationMs: 1500,
        easing: easingPreset("linear"),
        iterationCount: "infinite",
        direction: "normal",
        keyframes: [
          kf(0, { translateX: "-100%" }),
          kf(1, { translateX: "100%" }),
        ],
        style: {
          _content: "",
          width: "300px",
          height: "16px",
          borderRadius: 8,
          backgroundColor: "#1e293b",
          backgroundImage: "linear-gradient(90deg, transparent, rgba(255,255,255,0.1), transparent)",
          backgroundSize: "200% 100%",
        },
      }),
    ],
  };
  return shimmerTemplate;
})();

// ---- morph ----
const morphTemplate: TemplateDef = (() => {
  const morphTemplate: TemplateDef = {
    id: "tpl-morph",
    name: "Morph",
    category: "transition",
    description: "A shape morph from circle to square via borderRadius and scale.",
    tags: ["borderRadius", "scale", "morph", "transition"],
    build: () => [
      draft("Morph Shape", {
        durationMs: 800,
        easing: easingPreset("ease-in-out"),
        keyframes: [
          kf(0, { borderRadius: 50, scale: 1 }),
          kf(0.5, { borderRadius: 25, scale: 1.1 }),
          kf(1, { borderRadius: 0, scale: 1.2 }),
        ],
        style: {
          _content: "",
          width: "160px",
          height: "160px",
          backgroundColor: "#8b5cf6",
          borderRadius: "50%",
        },
      }),
    ],
  };
  return morphTemplate;
})();

// ---- notification ----
const notificationTemplate: TemplateDef = (() => {
  const notificationTemplate: TemplateDef = {
    id: "tpl-notification",
    name: "Notification",
    category: "entrance",
    description: "A toast notification that slides in from the top with a fade.",
    tags: ["translateY", "opacity", "toast", "entrance"],
    build: () => [
      draft("Toast", {
        durationMs: 500,
        easing: easingPreset("ease-out"),
        keyframes: [
          kf(0, { translateY: -100, opacity: 0 }),
          kf(1, { translateY: 0, opacity: 1 }),
        ],
        style: {
          _content: "New message arrived",
          width: "280px",
          padding: "12px 16px",
          backgroundColor: "#1e293b",
          color: "#f4f6fb",
          borderRadius: "10px",
          fontSize: 14,
          fontWeight: 500,
          boxShadow: "0 8px 24px rgba(0,0,0,0.4)",
          display: "flex",
          alignItems: "center",
          gap: "8px",
        },
      }),
    ],
  };
  return notificationTemplate;
})();

// ---- progressBar ----
const progressBarTemplate: TemplateDef = (() => {
  const progressBarTemplate: TemplateDef = {
    id: "tpl-progress",
    name: "Progress Bar",
    category: "load",
    description: "A progress bar that fills from 0 to 100 percent.",
    tags: ["width", "progress", "load"],
    build: () => [
      draft("Progress Track", {
        durationMs: 0,
        easing: easingPreset("linear"),
        keyframes: [],
        style: {
          _content: "",
          width: "320px",
          height: "8px",
          backgroundColor: "#1e293b",
          borderRadius: "4px",
          overflow: "hidden",
          position: "relative",
        },
      }),
      draft("Progress Fill", {
        durationMs: 2000,
        easing: easingPreset("ease-in-out"),
        iterationCount: 1,
        fillMode: "forwards",
        keyframes: [
          kf(0, { width: "0%" }),
          kf(1, { width: "100%" }),
        ],
        style: {
          _content: "",
          height: "8px",
          backgroundColor: "#3b82f6",
          borderRadius: "4px",
          position: "absolute",
          top: 0,
          left: 0,
        },
      }),
    ],
  };
  return progressBarTemplate;
})();

// ---- ripple ----
const rippleTemplate: TemplateDef = (() => {
  const rippleTemplate: TemplateDef = {
    id: "tpl-ripple",
    name: "Ripple",
    category: "emphasis",
    description: "A circular ripple that expands outward and fades — the Material Design touch feedback pattern.",
    tags: ["ripple", "touch", "scale", "opacity", "feedback"],
    build: () => [
      draft("Ripple", {
        durationMs: 600,
        easing: easingPreset("ease-out"),
        iterationCount: "infinite",
        direction: "normal",
        keyframes: [
          kf(0, { scale: 0, opacity: 0.6 }),
          kf(1, { scale: 4, opacity: 0 }),
        ],
        style: {
          _content: "",
          width: "40px",
          height: "40px",
          borderRadius: "50%",
          backgroundColor: "#6366f1",
        },
      }),
    ],
  };
  return rippleTemplate;
})();

// ---- marquee ----
const marqueeTemplate: TemplateDef = (() => {
  const marqueeTemplate: TemplateDef = {
    id: "tpl-marquee",
    name: "Marquee",
    category: "emphasis",
    description: "Horizontally scrolling text — the classic news ticker and announcement banner pattern.",
    tags: ["marquee", "scroll", "translateX", "text", "ticker"],
    build: () => [
      draft("Marquee Text", {
        durationMs: 8000,
        easing: easingPreset("linear"),
        iterationCount: "infinite",
        direction: "normal",
        keyframes: [
          kf(0, { translateX: "100%" }),
          kf(1, { translateX: "-100%" }),
        ],
        style: {
          _content: "Breaking news — OpenMotion ships AI-native motion design",
          _tag: "span",
          width: "auto",
          height: "24px",
          fontSize: "14px",
          color: "#e2e8f0",
          whiteSpace: "nowrap",
          padding: "0 8px",
        },
      }),
    ],
  };
  return marqueeTemplate;
})();

// ---- orbit ----
const orbitTemplate: TemplateDef = (() => {
  const orbitTemplate: TemplateDef = {
    id: "tpl-orbit",
    name: "Orbit",
    category: "emphasis",
    description: "A component traveling in a circular path — perfect for loading indicators, solar system visuals, and orbital mechanics.",
    tags: ["orbit", "circle", "rotate", "translate", "loop", "loading"],
    build: () => [
      draft("Orbiting Body", {
        durationMs: 2000,
        easing: easingPreset("linear"),
        iterationCount: "infinite",
        direction: "normal",
        keyframes: [
          kf(0, { translateX: "40px", translateY: "0px", rotate: 0 }),
          kf(0.25, { translateX: "0px", translateY: "-40px", rotate: 90 }),
          kf(0.5, { translateX: "-40px", translateY: "0px", rotate: 180 }),
          kf(0.75, { translateX: "0px", translateY: "40px", rotate: 270 }),
          kf(1, { translateX: "40px", translateY: "0px", rotate: 360 }),
        ],
        style: {
          _content: "",
          width: "20px",
          height: "20px",
          borderRadius: "50%",
          backgroundColor: "#6366f1",
        },
      }),
    ],
  };
  return orbitTemplate;
})();

// ---- wave ----
const waveTemplate: TemplateDef = (() => {
  const waveTemplate: TemplateDef = {
    id: "tpl-wave",
    name: "Wave",
    category: "emphasis",
    description: "A smooth sine-wave oscillation — ideal for equalizer bars, breathing indicators, and fluid UI accents.",
    tags: ["wave", "sine", "oscillate", "translateY", "loop", "smooth"],
    build: () => [
      draft("Wave Bar", {
        durationMs: 1500,
        easing: easingPreset("ease-in-out"),
        iterationCount: "infinite",
        direction: "alternate",
        keyframes: [
          kf(0, { translateY: "0px", scaleY: 1 }),
          kf(0.25, { translateY: "-15px", scaleY: 1.2 }),
          kf(0.5, { translateY: "0px", scaleY: 1 }),
          kf(0.75, { translateY: "15px", scaleY: 0.8 }),
          kf(1, { translateY: "0px", scaleY: 1 }),
        ],
        style: {
          _content: "",
          width: "8px",
          height: "60px",
          borderRadius: "4px",
          backgroundColor: "#22d3ee",
        },
      }),
    ],
  };
  return waveTemplate;
})();

// ---- confetti ----
const confettiTemplate: TemplateDef = (() => {
  const COLORS = ["#ef4444", "#f59e0b", "#22c55e", "#3b82f6", "#a855f7", "#ec4899"];
  
  const confettiTemplate: TemplateDef = {
    id: "tpl-confetti",
    name: "Confetti",
    category: "emphasis",
    description: "A burst of colorful particles scattering outward — the universal celebration and success-state pattern.",
    tags: ["confetti", "celebration", "particles", "burst", "success", "translateX", "translateY", "rotate"],
    build: () => {
      const particles = [];
      const count = 6;
      for (let i = 0; i < count; i++) {
        const angle = (i / count) * Math.PI * 2;
        const dist = 80 + rng() * 40;
        const tx = Math.round(Math.cos(angle) * dist);
        const ty = Math.round(Math.sin(angle) * dist);
        const rot = Math.round(rng() * 720 - 360);
        particles.push(
          draft(`Confetti ${i + 1}`, {
            durationMs: 1200,
            delayMs: i * 30,
            easing: easingPreset("ease-out"),
            iterationCount: 1,
            direction: "normal",
            keyframes: [
              kf(0, { translateX: "0px", translateY: "0px", rotate: 0, opacity: 1, scale: 1 }),
              kf(1, { translateX: `${tx}px`, translateY: `${ty}px`, rotate: rot, opacity: 0, scale: 0.3 }),
            ],
            style: {
              _content: "",
              width: "10px",
              height: "10px",
              borderRadius: "2px",
              backgroundColor: COLORS[i % COLORS.length],
            },
          }),
        );
      }
      return particles;
    },
  };
  return confettiTemplate;
})();

// ---- parallax ----
const parallaxTemplate: TemplateDef = (() => {
  const parallaxTemplate: TemplateDef = {
    id: "tpl-parallax",
    name: "Parallax Layers",
    category: "emphasis",
    description: "Three layers moving at different speeds — creates depth and dimensionality on scroll or hover.",
    tags: ["parallax", "scroll", "depth", "layers", "translateY"],
    build: () => [
      draft("Parallax Background", {
        durationMs: 1200,
        delayMs: 0,
        easing: easingPreset("smooth"),
        iterationCount: 1,
        keyframes: [
          kf(0, { translateY: "0px" }),
          kf(1, { translateY: "-20px" }),
        ],
        style: {
          width: "320px",
          height: "180px",
          borderRadius: "8px",
          backgroundColor: "#161616",
        },
      }),
      draft("Parallax Midground", {
        durationMs: 1200,
        delayMs: 0,
        easing: easingPreset("smooth"),
        iterationCount: 1,
        keyframes: [
          kf(0, { translateY: "0px" }),
          kf(1, { translateY: "-40px" }),
        ],
        style: {
          width: "240px",
          height: "140px",
          borderRadius: "8px",
          backgroundColor: "#262626",
        },
      }),
      draft("Parallax Foreground", {
        durationMs: 1200,
        delayMs: 0,
        easing: easingPreset("smooth"),
        iterationCount: 1,
        keyframes: [
          kf(0, { translateY: "0px" }),
          kf(1, { translateY: "-60px" }),
        ],
        style: {
          width: "160px",
          height: "100px",
          borderRadius: "8px",
          backgroundColor: "#ffffff",
        },
      }),
    ],
  };
  return parallaxTemplate;
})();

// ---- kineticText ----
const kineticTextTemplate: TemplateDef = (() => {
  const kineticTextTemplate: TemplateDef = {
    id: "tpl-kinetic-text",
    name: "Kinetic Text",
    category: "entrance",
    description: "Text slides up word by word with a stagger — a kinetic typography entrance that feels deliberate and rhythmic.",
    tags: ["kinetic", "text", "typography", "reveal", "stagger", "translateY", "opacity"],
    build: () => [
      draft("Kinetic Word 1", {
        durationMs: 600,
        delayMs: 0,
        easing: easingPreset("snappy"),
        iterationCount: 1,
        keyframes: [
          kf(0, { translateY: "40px", opacity: 0 }),
          kf(1, { translateY: "0px", opacity: 1 }),
        ],
        style: {
          fontSize: "32px",
          fontWeight: 700,
          color: "#ffffff",
        },
      }),
      draft("Kinetic Word 2", {
        durationMs: 600,
        delayMs: 120,
        easing: easingPreset("snappy"),
        iterationCount: 1,
        keyframes: [
          kf(0, { translateY: "40px", opacity: 0 }),
          kf(1, { translateY: "0px", opacity: 1 }),
        ],
        style: {
          fontSize: "32px",
          fontWeight: 700,
          color: "#a3a3a3",
        },
      }),
      draft("Kinetic Word 3", {
        durationMs: 600,
        delayMs: 240,
        easing: easingPreset("snappy"),
        iterationCount: 1,
        keyframes: [
          kf(0, { translateY: "40px", opacity: 0 }),
          kf(1, { translateY: "0px", opacity: 1 }),
        ],
        style: {
          fontSize: "32px",
          fontWeight: 700,
          color: "#ffffff",
        },
      }),
    ],
  };
  return kineticTextTemplate;
})();

// ---- particleBurst ----
const particleBurstTemplate: TemplateDef = (() => {
  const particleBurstTemplate: TemplateDef = {
    id: "tpl-particle-burst",
    name: "Particle Burst",
    category: "emphasis",
    description: "Six particles burst outward from center with staggered timing — an attention-grabbing explosion that draws the eye.",
    tags: ["particle", "burst", "explosion", "attention", "scale", "opacity", "translateX", "translateY"],
    build: () => {
      const particles = [];
      const count = 6;
      for (let i = 0; i < count; i++) {
        const angle = (i / count) * Math.PI * 2;
        const dist = 90;
        const tx = Math.round(Math.cos(angle) * dist);
        const ty = Math.round(Math.sin(angle) * dist);
        particles.push(
          draft(`Particle ${i + 1}`, {
            durationMs: 800,
            delayMs: i * 40,
            easing: easingPreset("ease-out"),
            iterationCount: 1,
            keyframes: [
              kf(0, { translateX: "0px", translateY: "0px", scale: 1, opacity: 1 }),
              kf(0.7, { translateX: `${tx * 0.7}px`, translateY: `${ty * 0.7}px`, scale: 0.8, opacity: 0.8 }),
              kf(1, { translateX: `${tx}px`, translateY: `${ty}px`, scale: 0, opacity: 0 }),
            ],
            style: {
              width: "12px",
              height: "12px",
              borderRadius: "50%",
              backgroundColor: "#ffffff",
            },
          }),
        );
      }
      return particles;
    },
  };
  return particleBurstTemplate;
})();

// ---- liquidMorph ----
const liquidMorphTemplate: TemplateDef = (() => {
  const liquidMorphTemplate: TemplateDef = {
    id: "tpl-liquid-morph",
    name: "Liquid Morph",
    category: "emphasis",
    description: "A shape that flows between organic border-radius values — an ambient, living blob that feels alive and fluid.",
    tags: ["liquid", "morph", "blob", "organic", "border-radius", "loop", "ambient"],
    build: () => [
      draft("Liquid Blob", {
        durationMs: 4000,
        delayMs: 0,
        easing: easingPreset("smooth"),
        iterationCount: "infinite" as const,
        direction: "alternate" as const,
        keyframes: [
          kf(0, { borderRadius: "50% 50% 50% 50%" }),
          kf(0.25, { borderRadius: "40% 60% 50% 50%" }),
          kf(0.5, { borderRadius: "60% 40% 30% 70%" }),
          kf(0.75, { borderRadius: "50% 50% 60% 40%" }),
          kf(1, { borderRadius: "50% 50% 50% 50%" }),
        ],
        style: {
          width: "160px",
          height: "160px",
          backgroundColor: "#262626",
        },
      }),
    ],
  };
  return liquidMorphTemplate;
})();

// ---- elasticCollapse ----
const elasticCollapseTemplate: TemplateDef = (() => {
  const elasticCollapseTemplate: TemplateDef = {
    id: "tpl-elastic-collapse",
    name: "Elastic Collapse",
    category: "exit",
    description: "Collapses with an elastic overshoot — scales down with a springy bounce before disappearing. A playful exit motion.",
    tags: ["elastic", "collapse", "exit", "spring", "scale", "opacity"],
    build: () => [
      draft("Collapsing Card", {
        durationMs: 900,
        delayMs: 0,
        easing: easingPreset("elastic"),
        iterationCount: 1,
        keyframes: [
          kf(0, { scale: 1, opacity: 1 }),
          kf(0.3, { scale: 0.85, opacity: 0.9 }),
          kf(0.5, { scale: 1.05, opacity: 0.8 }),
          kf(1, { scale: 0, opacity: 0 }),
        ],
        style: {
          width: "180px",
          height: "120px",
          borderRadius: "12px",
          backgroundColor: "#0a0a0a",
          border: "1px solid #262626",
        },
      }),
    ],
  };
  return elasticCollapseTemplate;
})();

// ---- glitch ----
const glitchTemplate: TemplateDef = (() => {
  const glitchTemplate: TemplateDef = {
    id: "tpl-glitch",
    name: "Glitch",
    category: "emphasis",
    description: "Digital distortion with rapid position jitter, opacity flicker, and scale jumps — a cyberpunk aesthetic.",
    tags: ["glitch", "distortion", "digital", "translateX", "opacity", "scale"],
    build: () => [
      draft("Glitch Box", {
        durationMs: 600,
        easing: easingPreset("linear"),
        iterationCount: "infinite",
        direction: "normal",
        keyframes: [
          kf(0, { translateX: 0, opacity: 1, scale: 1 }),
          kf(0.1, { translateX: -4, opacity: 0.8, scale: 1.02 }),
          kf(0.15, { translateX: 3, opacity: 1, scale: 0.98 }),
          kf(0.2, { translateX: -2, opacity: 0.6 }),
          kf(0.25, { translateX: 0, opacity: 1, scale: 1 }),
          kf(0.5, { translateX: 0, opacity: 1 }),
          kf(0.55, { translateX: 5, opacity: 0.5, scale: 1.05 }),
          kf(0.6, { translateX: -3, opacity: 1, scale: 1 }),
          kf(0.65, { translateX: 2, opacity: 0.7 }),
          kf(0.7, { translateX: 0, opacity: 1, scale: 1 }),
          kf(1, { translateX: 0, opacity: 1, scale: 1 }),
        ],
        style: {
          _content: "GLITCH",
          _tag: "div",
          width: "200px",
          height: "60px",
          display: "flex",
          alignItems: "center",
          justifyContent: "center",
          borderRadius: 0,
          backgroundColor: "#0a0a0a",
          color: "#ffffff",
          fontSize: "24px",
          fontFamily: "monospace",
          fontWeight: "bold",
          letterSpacing: "2px",
          boxShadow: "2px 0 0 #ff00ff, -2px 0 0 #00ffff",
        },
      }),
    ],
  };
  return glitchTemplate;
})();

// ---- reveal3d ----
const reveal3dTemplate: TemplateDef = (() => {
  const reveal3dTemplate: TemplateDef = {
    id: "tpl-reveal-3d",
    name: "3D Reveal",
    category: "entrance",
    description: "A 3D card flip reveal — rotates from edge-on to face-on with depth and scale for a dramatic entrance.",
    tags: ["3d", "flip", "reveal", "rotateY", "scale", "perspective", "entrance"],
    build: () => [
      draft("3D Card", {
        durationMs: 1000,
        easing: easingPreset("ease-out"),
        iterationCount: 1,
        direction: "normal",
        keyframes: [
          kf(0, { rotateY: 90, scale: 0.8, opacity: 0 }),
          kf(0.3, { rotateY: 45, scale: 0.9, opacity: 0.5 }),
          kf(0.6, { rotateY: 15, scale: 0.95, opacity: 0.8 }),
          kf(1, { rotateY: 0, scale: 1, opacity: 1 }),
        ],
        style: {
          _content: "3D",
          _tag: "div",
          width: "160px",
          height: "160px",
          display: "flex",
          alignItems: "center",
          justifyContent: "center",
          borderRadius: "12px",
          backgroundColor: "#0a0a0a",
          border: "1px solid #404040",
          color: "#ffffff",
          fontSize: "32px",
          fontWeight: "bold",
          perspective: "600px",
          transformStyle: "preserve-3d",
        },
      }),
    ],
  };
  return reveal3dTemplate;
})();

// ---- gradientShift ----
const gradientShiftTemplate: TemplateDef = (() => {
  const gradientShiftTemplate: TemplateDef = {
    id: "tpl-gradient-shift",
    name: "Gradient Shift",
    category: "emphasis",
    description: "An animated gradient surface that cycles through color stops — a living, breathing background.",
    tags: ["gradient", "animated", "background", "hue", "emphasis"],
    build: () => [
      draft("Gradient Surface", {
        durationMs: 3000,
        easing: easingPreset("linear"),
        iterationCount: "infinite",
        direction: "alternate",
        keyframes: [
          kf(0, { opacity: 0.7 }),
          kf(0.5, { opacity: 1 }),
          kf(1, { opacity: 0.7 }),
        ],
        style: {
          _content: "",
          _tag: "div",
          width: "320px",
          height: "80px",
          borderRadius: "12px",
          background: "linear-gradient(90deg, #1a1a1a, #2a2a2a, #1a1a1a)",
          backgroundSize: "200% 100%",
          boxShadow: "inset 0 0 20px rgba(255,255,255,0.05)",
        },
      }),
      draft("Shimmer Overlay", {
        durationMs: 2000,
        delayMs: 200,
        easing: easingPreset("linear"),
        iterationCount: "infinite",
        direction: "normal",
        keyframes: [
          kf(0, { translateX: "-100%" }),
          kf(1, { translateX: "100%" }),
        ],
        style: {
          _content: "",
          _tag: "div",
          width: "160px",
          height: "80px",
          borderRadius: "12px",
          background: "linear-gradient(90deg, transparent, rgba(255,255,255,0.08), transparent)",
        },
      }),
    ],
  };
  return gradientShiftTemplate;
})();

// ---- elasticScale ----
const elasticScaleTemplate: TemplateDef = (() => {
  const elasticScaleTemplate: TemplateDef = {
    id: "tpl-elastic-scale",
    name: "Elastic Scale",
    category: "entrance",
    description: "A springy scale pop-in that overshoots and settles — playful and physical, like a rubber band snapping into place.",
    tags: ["elastic", "scale", "spring", "pop", "entrance", "overshoot"],
    build: () => [
      draft("Elastic Pop", {
        durationMs: 800,
        easing: easingPreset("elastic"),
        iterationCount: 1,
        direction: "normal",
        keyframes: [
          kf(0, { scale: 0, opacity: 0 }),
          kf(0.2, { scale: 1.2, opacity: 0.8 }),
          kf(0.35, { scale: 0.9, opacity: 1 }),
          kf(0.5, { scale: 1.08 }),
          kf(0.65, { scale: 0.97 }),
          kf(0.8, { scale: 1.02 }),
          kf(1, { scale: 1, opacity: 1 }),
        ],
        style: {
          _content: "POP",
          _tag: "div",
          width: "120px",
          height: "120px",
          display: "flex",
          alignItems: "center",
          justifyContent: "center",
          borderRadius: "50%",
          backgroundColor: "#0a0a0a",
          border: "2px solid #ffffff",
          color: "#ffffff",
          fontSize: "20px",
          fontWeight: "bold",
        },
      }),
    ],
  };
  return elasticScaleTemplate;
})();

// ---- textScramble ----
const textScrambleTemplate: TemplateDef = (() => {
  const textScrambleTemplate: TemplateDef = {
    id: "tpl-text-scramble",
    name: "Text Scramble",
    category: "entrance",
    description: "Text that unscrambles from random characters to the final word — a cinematic, decoder-style reveal.",
    tags: ["text", "scramble", "decode", "width", "opacity", "entrance"],
    build: () => [
      draft("Scrambling Text", {
        durationMs: 1800,
        easing: easingPreset("linear"),
        iterationCount: 1,
        direction: "normal",
        keyframes: [
          kf(0, { opacity: 0.3, letterSpacing: "8px" }),
          kf(0.2, { opacity: 0.5, letterSpacing: "6px" }),
          kf(0.4, { opacity: 0.7, letterSpacing: "4px" }),
          kf(0.6, { opacity: 0.85, letterSpacing: "2px" }),
          kf(0.8, { opacity: 1, letterSpacing: "1px" }),
          kf(1, { opacity: 1, letterSpacing: "0px" }),
        ],
        style: {
          _content: "DECODE",
          _tag: "div",
          width: "300px",
          height: "50px",
          display: "flex",
          alignItems: "center",
          justifyContent: "center",
          color: "#ffffff",
          fontSize: "28px",
          fontFamily: "monospace",
          fontWeight: "bold",
          textTransform: "uppercase",
        },
      }),
    ],
  };
  return textScrambleTemplate;
})();

// ---- aurora ----
const auroraTemplate: TemplateDef = (() => {
  const auroraTemplate: TemplateDef = {
    id: "tpl-aurora",
    name: "Aurora",
    category: "emphasis",
    description: "Northern-lights gradient flow with layered translucent bands drifting across a dark surface — an ambient, atmospheric effect.",
    tags: ["aurora", "gradient", "ambient", "flow", "atmospheric", "loop"],
    build: () => [
      draft("Aurora Base", {
        durationMs: 6000,
        easing: easingPreset("linear"),
        iterationCount: "infinite",
        direction: "normal",
        keyframes: [
          kf(0, { opacity: 0.6 }),
          kf(0.5, { opacity: 0.9 }),
          kf(1, { opacity: 0.6 }),
        ],
        style: {
          _content: "",
          _tag: "div",
          width: "360px",
          height: "200px",
          borderRadius: "16px",
          backgroundColor: "#0a0a0a",
          overflow: "hidden",
          position: "relative",
        },
      }),
      draft("Aurora Band A", {
        durationMs: 6000,
        easing: easingPreset("smooth"),
        iterationCount: "infinite",
        direction: "alternate",
        keyframes: [
          kf(0, { translateX: "-120%", translateY: 0, opacity: 0.4, rotate: -8 }),
          kf(0.5, { translateX: "20%", translateY: -10, opacity: 0.8, rotate: -4 }),
          kf(1, { translateX: "120%", translateY: 5, opacity: 0.3, rotate: -12 }),
        ],
        style: {
          _content: "",
          _tag: "div",
          width: "400px",
          height: "80px",
          borderRadius: "50%",
          background: "linear-gradient(90deg, transparent, rgba(255,255,255,0.12), rgba(200,255,200,0.08), transparent)",
          filter: "blur(12px)",
          position: "absolute",
          top: "30px",
          left: "0",
        },
      }),
      draft("Aurora Band B", {
        durationMs: 5000,
        delayMs: 800,
        easing: easingPreset("smooth"),
        iterationCount: "infinite",
        direction: "alternate",
        keyframes: [
          kf(0, { translateX: "100%", translateY: 10, opacity: 0.3 }),
          kf(0.5, { translateX: "-20%", translateY: -5, opacity: 0.7 }),
          kf(1, { translateX: "-100%", translateY: 15, opacity: 0.2 }),
        ],
        style: {
          _content: "",
          _tag: "div",
          width: "380px",
          height: "70px",
          borderRadius: "50%",
          background: "linear-gradient(90deg, transparent, rgba(180,200,255,0.1), rgba(255,255,255,0.06), transparent)",
          filter: "blur(16px)",
          position: "absolute",
          top: "80px",
          left: "0",
        },
      }),
    ],
  };
  return auroraTemplate;
})();

// ---- hologram ----
const hologramTemplate: TemplateDef = (() => {
  const hologramTemplate: TemplateDef = {
    id: "tpl-hologram",
    name: "Hologram",
    category: "emphasis",
    description: "Holographic projection with scanline sweep, chromatic edge split, and flicker — a sci-fi display materialization.",
    tags: ["hologram", "scanline", "sci-fi", "chromatic", "flicker", "futuristic"],
    build: () => [
      draft("Hologram Body", {
        durationMs: 2000,
        easing: easingPreset("smooth"),
        iterationCount: "infinite",
        direction: "normal",
        keyframes: [
          kf(0, { opacity: 0.4, scale: 0.98 }),
          kf(0.1, { opacity: 0.9, scale: 1 }),
          kf(0.12, { opacity: 0.6 }),
          kf(0.15, { opacity: 0.95 }),
          kf(0.5, { opacity: 0.85, scale: 1 }),
          kf(0.52, { opacity: 0.5 }),
          kf(0.55, { opacity: 0.9 }),
          kf(1, { opacity: 0.4, scale: 0.98 }),
        ],
        style: {
          _content: "HOLOGRAM",
          _tag: "div",
          width: "240px",
          height: "120px",
          display: "flex",
          alignItems: "center",
          justifyContent: "center",
          borderRadius: "4px",
          backgroundColor: "rgba(10,10,10,0.9)",
          color: "rgba(220,240,255,0.9)",
          fontSize: "18px",
          fontFamily: "monospace",
          fontWeight: "bold",
          letterSpacing: "3px",
          boxShadow: "0 0 20px rgba(100,200,255,0.2), inset 0 0 30px rgba(100,200,255,0.05)",
          borderTop: "1px solid rgba(150,220,255,0.3)",
          borderBottom: "1px solid rgba(150,220,255,0.2)",
        },
      }),
      draft("Scanline", {
        durationMs: 2000,
        easing: easingPreset("linear"),
        iterationCount: "infinite",
        direction: "normal",
        keyframes: [
          kf(0, { translateY: "-100%" }),
          kf(1, { translateY: "100%" }),
        ],
        style: {
          _content: "",
          _tag: "div",
          width: "240px",
          height: "20px",
          borderRadius: "0",
          background: "linear-gradient(180deg, transparent, rgba(150,220,255,0.25), transparent)",
          position: "absolute",
          top: "0",
          left: "0",
        },
      }),
    ],
  };
  return hologramTemplate;
})();

// ---- prismatic ----
const prismaticTemplate: TemplateDef = (() => {
  const prismaticTemplate: TemplateDef = {
    id: "tpl-prismatic",
    name: "Prismatic",
    category: "emphasis",
    description: "Light spectrum split through a prism — RGB channels separate and reconverge in a rhythmic optical dispersion.",
    tags: ["prismatic", "spectrum", "rgb", "split", "chromatic", "optical", "loop"],
    build: () => [
      draft("Prism Core", {
        durationMs: 3000,
        easing: easingPreset("smooth"),
        iterationCount: "infinite",
        direction: "alternate",
        keyframes: [
          kf(0, { scale: 1, opacity: 0.9 }),
          kf(0.5, { scale: 1.08, opacity: 1 }),
          kf(1, { scale: 1, opacity: 0.9 }),
        ],
        style: {
          _content: "PRISM",
          _tag: "div",
          width: "160px",
          height: "160px",
          display: "flex",
          alignItems: "center",
          justifyContent: "center",
          borderRadius: "8px",
          backgroundColor: "#0a0a0a",
          color: "#ffffff",
          fontSize: "20px",
          fontFamily: "monospace",
          fontWeight: "bold",
          letterSpacing: "4px",
          boxShadow: "0 0 40px rgba(255,255,255,0.08)",
        },
      }),
      draft("Red Channel", {
        durationMs: 3000,
        easing: easingPreset("ease-in-out"),
        iterationCount: "infinite",
        direction: "alternate",
        keyframes: [
          kf(0, { translateX: 0, opacity: 0 }),
          kf(0.5, { translateX: -12, opacity: 0.5 }),
          kf(1, { translateX: 0, opacity: 0 }),
        ],
        style: {
          _content: "",
          _tag: "div",
          width: "160px",
          height: "160px",
          borderRadius: "8px",
          backgroundColor: "rgba(255,40,40,0.15)",
          position: "absolute",
          top: "0",
          left: "0",
          mixBlendMode: "screen",
        },
      }),
      draft("Blue Channel", {
        durationMs: 3000,
        delayMs: 100,
        easing: easingPreset("ease-in-out"),
        iterationCount: "infinite",
        direction: "alternate",
        keyframes: [
          kf(0, { translateX: 0, opacity: 0 }),
          kf(0.5, { translateX: 12, opacity: 0.5 }),
          kf(1, { translateX: 0, opacity: 0 }),
        ],
        style: {
          _content: "",
          _tag: "div",
          width: "160px",
          height: "160px",
          borderRadius: "8px",
          backgroundColor: "rgba(40,120,255,0.15)",
          position: "absolute",
          top: "0",
          left: "0",
          mixBlendMode: "screen",
        },
      }),
    ],
  };
  return prismaticTemplate;
})();

// ---- liquidMetal ----
const liquidMetalTemplate: TemplateDef = (() => {
  const liquidMetalTemplate: TemplateDef = {
    id: "tpl-liquid-metal",
    name: "Liquid Metal",
    category: "emphasis",
    description: "A mercury-like surface with flowing border-radius morph, sheen sweep, and specular highlights — a dense, reflective material in motion.",
    tags: ["liquid", "metal", "mercury", "chrome", "reflective", "morph", "sheen"],
    build: () => [
      draft("Metal Surface", {
        durationMs: 4000,
        easing: easingPreset("smooth"),
        iterationCount: "infinite",
        direction: "alternate",
        keyframes: [
          kf(0, { borderRadius: "30% 70% 50% 50%", rotate: 0 }),
          kf(0.33, { borderRadius: "50% 50% 70% 30%", rotate: 5 }),
          kf(0.66, { borderRadius: "70% 30% 40% 60%", rotate: -3 }),
          kf(1, { borderRadius: "40% 60% 50% 50%", rotate: 2 }),
        ],
        style: {
          _content: "",
          _tag: "div",
          width: "180px",
          height: "180px",
          background: "linear-gradient(135deg, #2a2a2a 0%, #5a5a5a 30%, #1a1a1a 60%, #4a4a4a 100%)",
          boxShadow: "inset -10px -10px 20px rgba(0,0,0,0.6), inset 10px 10px 20px rgba(255,255,255,0.08)",
        },
      }),
      draft("Specular Sheen", {
        durationMs: 3000,
        delayMs: 500,
        easing: easingPreset("ease-in-out"),
        iterationCount: "infinite",
        direction: "normal",
        keyframes: [
          kf(0, { translateX: "-100%", opacity: 0 }),
          kf(0.4, { opacity: 0.6 }),
          kf(0.6, { opacity: 0.4 }),
          kf(1, { translateX: "100%", opacity: 0 }),
        ],
        style: {
          _content: "",
          _tag: "div",
          width: "60px",
          height: "180px",
          borderRadius: "50%",
          background: "linear-gradient(90deg, transparent, rgba(255,255,255,0.25), transparent)",
          filter: "blur(4px)",
          position: "absolute",
          top: "0",
          left: "0",
        },
      }),
    ],
  };
  return liquidMetalTemplate;
})();

// ---- neonFlicker ----
const neonFlickerTemplate: TemplateDef = (() => {
  const neonFlickerTemplate: TemplateDef = {
    id: "tpl-neon-flicker",
    name: "Neon Flicker",
    category: "emphasis",
    description: "A neon sign warming up — erratic flicker, buzz dim, and steady-state glow. Captures the turn-on sequence of a cold-cathode tube.",
    tags: ["neon", "flicker", "sign", "glow", "turn-on", "erratic", "light"],
    build: () => [
      draft("Neon Sign", {
        durationMs: 2500,
        easing: easingPreset("linear"),
        iterationCount: "infinite",
        direction: "normal",
        keyframes: [
          kf(0, { opacity: 0 }),
          kf(0.05, { opacity: 0.8 }),
          kf(0.07, { opacity: 0.1 }),
          kf(0.1, { opacity: 0.9 }),
          kf(0.12, { opacity: 0.2 }),
          kf(0.15, { opacity: 0.7 }),
          kf(0.18, { opacity: 0.3 }),
          kf(0.22, { opacity: 0.95 }),
          kf(0.25, { opacity: 0.4 }),
          kf(0.3, { opacity: 0.85 }),
          kf(0.35, { opacity: 0.6 }),
          kf(0.4, { opacity: 0.9 }),
          kf(0.5, { opacity: 0.7 }),
          kf(0.55, { opacity: 0.95 }),
          kf(0.6, { opacity: 0.8 }),
          kf(0.7, { opacity: 1 }),
          kf(0.85, { opacity: 0.92 }),
          kf(1, { opacity: 1 }),
        ],
        style: {
          _content: "NEON",
          _tag: "div",
          width: "200px",
          height: "80px",
          display: "flex",
          alignItems: "center",
          justifyContent: "center",
          borderRadius: "4px",
          backgroundColor: "#0a0a0a",
          color: "#ffffff",
          fontSize: "32px",
          fontFamily: "sans-serif",
          fontWeight: "300",
          letterSpacing: "6px",
          textShadow: "0 0 8px rgba(255,255,255,0.9), 0 0 16px rgba(255,255,255,0.6), 0 0 32px rgba(255,255,255,0.4)",
          boxShadow: "0 0 24px rgba(255,255,255,0.15), inset 0 0 12px rgba(255,255,255,0.05)",
          border: "1px solid rgba(255,255,255,0.15)",
        },
      }),
    ],
  };
  return neonFlickerTemplate;
})();

// ---- depthCard ----
const depthCardTemplate: TemplateDef = (() => {
  const depthCardTemplate: TemplateDef = {
    id: "tpl-depth-card",
    name: "Depth Card",
    category: "transition",
    description: "A parallax depth card with layered planes that separate in 3D on entrance — foreground, midground, and background shift at different rates for a volumetric reveal.",
    tags: ["depth", "parallax", "3d", "card", "volumetric", "layered", "entrance"],
    build: () => [
      draft("Card Frame", {
        durationMs: 1200,
        easing: easingPreset("smooth"),
        iterationCount: 1,
        direction: "normal",
        fillMode: "forwards",
        keyframes: [
          kf(0, { opacity: 0, scale: 0.92, rotate: 4 }),
          kf(1, { opacity: 1, scale: 1, rotate: 0 }),
        ],
        style: {
          _content: "",
          _tag: "div",
          width: "280px",
          height: "180px",
          borderRadius: "12px",
          backgroundColor: "#1a1a1a",
          boxShadow: "0 20px 40px rgba(0,0,0,0.5), 0 0 0 1px rgba(255,255,255,0.05)",
          overflow: "hidden",
          position: "relative",
          perspective: "800px",
        },
      }),
      draft("Foreground Layer", {
        durationMs: 1000,
        delayMs: 200,
        easing: easingPreset("ease-out"),
        iterationCount: 1,
        direction: "normal",
        fillMode: "forwards",
        keyframes: [
          kf(0, { translateX: 0, translateY: 0, opacity: 0, scale: 0.8 }),
          kf(1, { translateX: 0, translateY: 0, opacity: 1, scale: 1 }),
        ],
        style: {
          _content: "DEPTH",
          _tag: "div",
          width: "200px",
          height: "60px",
          display: "flex",
          alignItems: "center",
          justifyContent: "center",
          borderRadius: "8px",
          backgroundColor: "#ffffff",
          color: "#0a0a0a",
          fontSize: "20px",
          fontWeight: "bold",
          letterSpacing: "2px",
          position: "absolute",
          top: "60px",
          left: "40px",
          boxShadow: "0 8px 16px rgba(0,0,0,0.4)",
        },
      }),
      draft("Background Layer", {
        durationMs: 1400,
        delayMs: 0,
        easing: easingPreset("ease-out"),
        iterationCount: 1,
        direction: "normal",
        fillMode: "forwards",
        keyframes: [
          kf(0, { opacity: 0, scale: 1.15 }),
          kf(1, { opacity: 0.5, scale: 1 }),
        ],
        style: {
          _content: "",
          _tag: "div",
          width: "320px",
          height: "220px",
          borderRadius: "16px",
          background: "radial-gradient(circle at 50% 50%, #2a2a2a, #0a0a0a)",
          position: "absolute",
          top: "-20px",
          left: "-20px",
        },
      }),
    ],
  };
  return depthCardTemplate;
})();

// ---- glassmorphism ----
const glassmorphismTemplate: TemplateDef = (() => {
  const glassmorphismTemplate: TemplateDef = {
    id: "tpl-glassmorphism",
    name: "Glassmorphism",
    category: "emphasis",
    description: "A frosted-glass panel with backdrop blur, subtle border highlight, and a slow drift — the signature translucent UI material with depth and refraction.",
    tags: ["glass", "glassmorphism", "frosted", "blur", "translucent", "ui", "depth"],
    build: () => [
      draft("Glass Panel", {
        durationMs: 5000,
        easing: easingPreset("smooth"),
        iterationCount: "infinite",
        direction: "alternate",
        keyframes: [
          kf(0, { translateY: 0, opacity: 0.85 }),
          kf(0.5, { translateY: -6, opacity: 1 }),
          kf(1, { translateY: 0, opacity: 0.85 }),
        ],
        style: {
          _content: "GLASS",
          _tag: "div",
          width: "240px",
          height: "120px",
          display: "flex",
          alignItems: "center",
          justifyContent: "center",
          borderRadius: "16px",
          backgroundColor: "rgba(255,255,255,0.06)",
          backdropFilter: "blur(12px)",
          WebkitBackdropFilter: "blur(12px)",
          color: "rgba(255,255,255,0.9)",
          fontSize: "18px",
          fontWeight: "300",
          letterSpacing: "4px",
          border: "1px solid rgba(255,255,255,0.1)",
          boxShadow: "0 8px 32px rgba(0,0,0,0.3), inset 0 1px 0 rgba(255,255,255,0.12)",
        },
      }),
      draft("Glass Sheen", {
        durationMs: 4000,
        delayMs: 300,
        easing: easingPreset("ease-in-out"),
        iterationCount: "infinite",
        direction: "normal",
        keyframes: [
          kf(0, { translateX: "-120%", opacity: 0 }),
          kf(0.3, { opacity: 0.5 }),
          kf(0.7, { opacity: 0.3 }),
          kf(1, { translateX: "120%", opacity: 0 }),
        ],
        style: {
          _content: "",
          _tag: "div",
          width: "80px",
          height: "120px",
          borderRadius: "16px",
          background: "linear-gradient(90deg, transparent, rgba(255,255,255,0.12), transparent)",
          position: "absolute",
          top: "0",
          left: "0",
        },
      }),
    ],
  };
  return glassmorphismTemplate;
})();

// ---- kineticRibbon ----
const kineticRibbonTemplate: TemplateDef = (() => {
  const kineticRibbonTemplate: TemplateDef = {
    id: "tpl-kinetic-ribbon",
    name: "Kinetic Ribbon",
    category: "emphasis",
    description: "A flowing ribbon that draws itself across the canvas with a wave-like undulation — kinetic typography meets liquid geometry.",
    tags: ["kinetic", "ribbon", "flow", "wave", "draw", "self-drawing", "liquid"],
    build: () => [
      draft("Ribbon Body", {
        durationMs: 3000,
        easing: easingPreset("smooth"),
        iterationCount: "infinite",
        direction: "alternate",
        keyframes: [
          kf(0, { scaleX: 0, translateY: 0, rotate: 0 }),
          kf(0.3, { scaleX: 0.6, translateY: -8, rotate: -2 }),
          kf(0.6, { scaleX: 1, translateY: 4, rotate: 1 }),
          kf(1, { scaleX: 1, translateY: 0, rotate: 0 }),
        ],
        style: {
          _content: "",
          _tag: "div",
          width: "280px",
          height: "12px",
          borderRadius: "6px",
          background: "linear-gradient(90deg, #1a1a1a, #4a4a4a, #ffffff, #4a4a4a, #1a1a1a)",
          transformOrigin: "left center",
          boxShadow: "0 4px 12px rgba(0,0,0,0.4)",
        },
      }),
      draft("Ribbon Trail", {
        durationMs: 3000,
        delayMs: 200,
        easing: easingPreset("ease-in-out"),
        iterationCount: "infinite",
        direction: "alternate",
        keyframes: [
          kf(0, { translateX: "-80%", opacity: 0 }),
          kf(0.4, { opacity: 0.4 }),
          kf(0.7, { opacity: 0.2 }),
          kf(1, { translateX: "80%", opacity: 0 }),
        ],
        style: {
          _content: "",
          _tag: "div",
          width: "120px",
          height: "6px",
          borderRadius: "3px",
          background: "linear-gradient(90deg, transparent, rgba(255,255,255,0.3), transparent)",
          filter: "blur(3px)",
        },
      }),
    ],
  };
  return kineticRibbonTemplate;
})();

// ---- magneticPull ----
const magneticPullTemplate: TemplateDef = (() => {
  const magneticPullTemplate: TemplateDef = {
    id: "tpl-magnetic-pull",
    name: "Magnetic Pull",
    category: "emphasis",
    description: "An element drawn toward an invisible attractor — overshoot, settle, and micro-oscillation. A physics-based magnetic interaction with spring damping.",
    tags: ["magnetic", "pull", "attractor", "spring", "physics", "overshoot", "settle"],
    build: () => [
      draft("Magnetic Body", {
        durationMs: 1800,
        easing: easingPreset("ease-out"),
        iterationCount: "infinite",
        direction: "normal",
        keyframes: [
          kf(0, { translateX: 0, translateY: 0, scale: 1 }),
          kf(0.2, { translateX: 24, translateY: -16, scale: 1.05 }),
          kf(0.35, { translateX: 16, translateY: -10, scale: 0.98 }),
          kf(0.5, { translateX: 20, translateY: -14, scale: 1.02 }),
          kf(0.65, { translateX: 18, translateY: -12, scale: 1 }),
          kf(0.8, { translateX: 19, translateY: -13, scale: 1.01 }),
          kf(1, { translateX: 18, translateY: -12, scale: 1 }),
        ],
        style: {
          _content: "MAGNET",
          _tag: "div",
          width: "140px",
          height: "140px",
          display: "flex",
          alignItems: "center",
          justifyContent: "center",
          borderRadius: "50%",
          backgroundColor: "#1a1a1a",
          color: "#ffffff",
          fontSize: "14px",
          fontFamily: "monospace",
          fontWeight: "bold",
          letterSpacing: "2px",
          boxShadow: "0 8px 24px rgba(0,0,0,0.4), inset 0 0 20px rgba(255,255,255,0.04)",
          border: "1px solid rgba(255,255,255,0.08)",
        },
      }),
      draft("Field Ring", {
        durationMs: 1800,
        easing: easingPreset("linear"),
        iterationCount: "infinite",
        direction: "normal",
        keyframes: [
          kf(0, { scale: 0.6, opacity: 0.5 }),
          kf(1, { scale: 1.4, opacity: 0 }),
        ],
        style: {
          _content: "",
          _tag: "div",
          width: "140px",
          height: "140px",
          borderRadius: "50%",
          border: "1px solid rgba(255,255,255,0.15)",
          position: "absolute",
          top: "0",
          left: "0",
        },
      }),
    ],
  };
  return magneticPullTemplate;
})();

// ---- scrollReveal ----
const scrollRevealTemplate: TemplateDef = (() => {
  const scrollRevealTemplate: TemplateDef = {
    id: "tpl-scroll-reveal",
    name: "Scroll Reveal",
    category: "entrance",
    description: "Content rises into view with a subtle fade when the user scrolls.",
    tags: ["scroll", "reveal", "entrance", "opacity", "translateY"],
    build: () => [
      draft("Reveal Card", {
        durationMs: 700,
        easing: easingPreset("smooth"),
        trigger: "onScroll",
        keyframes: [
          kf(0, { opacity: 0, translateY: 40 }),
          kf(1, { opacity: 1, translateY: 0 }),
        ],
        style: {
          _content: "Scroll to Reveal",
          width: 320,
          height: 80,
          background: "#1a1a1a",
          borderRadius: 12,
          padding: 24,
          color: "#f4f6fb",
          fontSize: 18,
          fontWeight: 600,
          display: "flex",
          alignItems: "center",
          justifyContent: "center",
        },
      }),
    ],
  };
  return scrollRevealTemplate;
})();

// ---- gestureTap ----
const gestureTapTemplate: TemplateDef = (() => {
  const gestureTapTemplate: TemplateDef = {
    id: "tpl-gesture-tap",
    name: "Gesture Tap",
    category: "emphasis",
    description: "A tactile press-and-release feedback for touch and click interactions.",
    tags: ["tap", "gesture", "click", "feedback", "scale"],
    build: () => [
      draft("Tap Button", {
        durationMs: 300,
        easing: easingPreset("ease-out"),
        trigger: "onClick",
        keyframes: [
          kf(0, { scale: 1 }),
          kf(0.4, { scale: 0.9 }),
          kf(1, { scale: 1 }),
        ],
        style: {
          _content: "Tap Me",
          width: 140,
          height: 48,
          background: "#f4f6fb",
          borderRadius: 10,
          color: "#0a0a0a",
          fontSize: 16,
          fontWeight: 600,
          display: "flex",
          alignItems: "center",
          justifyContent: "center",
          cursor: "pointer",
        },
      }),
    ],
  };
  return gestureTapTemplate;
})();

// ---- gestureSwipe ----
const gestureSwipeTemplate: TemplateDef = (() => {
  const gestureSwipeTemplate: TemplateDef = {
    id: "tpl-gesture-swipe",
    name: "Gesture Swipe",
    category: "transition",
    description: "A card that slides horizontally and fades — simulating a swipe-to-dismiss gesture.",
    tags: ["swipe", "gesture", "drag", "translateX", "opacity"],
    build: () => [
      draft("Swipe Card", {
        durationMs: 400,
        easing: easingPreset("snappy"),
        trigger: "onClick",
        keyframes: [
          kf(0, { translateX: 0, opacity: 1 }),
          kf(1, { translateX: 120, opacity: 0 }),
        ],
        style: {
          _content: "Swipe →",
          width: 200,
          height: 60,
          background: "#222",
          borderRadius: 12,
          padding: 16,
          color: "#f4f6fb",
          fontSize: 15,
          fontWeight: 500,
          display: "flex",
          alignItems: "center",
          justifyContent: "center",
        },
      }),
    ],
  };
  return gestureSwipeTemplate;
})();

// ---- skeletonLoader ----
const skeletonLoaderTemplate: TemplateDef = (() => {
  const skeletonLoaderTemplate: TemplateDef = {
    id: "tpl-skeleton-loader",
    name: "Skeleton Loader",
    category: "load",
    description: "A shimmering placeholder block that pulses while content loads.",
    tags: ["skeleton", "loading", "shimmer", "placeholder", "loop"],
    build: () => [
      draft("Skeleton Bar", {
        durationMs: 1200,
        easing: easingPreset("ease-in-out"),
        iterationCount: "infinite",
        direction: "alternate",
        keyframes: [
          kf(0, { opacity: 0.3 }),
          kf(1, { opacity: 0.7 }),
        ],
        style: {
          width: 240,
          height: 16,
          background: "#2a2a2a",
          borderRadius: 6,
        },
      }),
      draft("Skeleton Block", {
        durationMs: 1200,
        delayMs: 200,
        easing: easingPreset("ease-in-out"),
        iterationCount: "infinite",
        direction: "alternate",
        keyframes: [
          kf(0, { opacity: 0.25 }),
          kf(1, { opacity: 0.6 }),
        ],
        style: {
          width: 240,
          height: 80,
          background: "#2a2a2a",
          borderRadius: 8,
          marginTop: 8,
        },
      }),
    ],
  };
  return skeletonLoaderTemplate;
})();

// ---- pageTransition ----
const pageTransitionTemplate: TemplateDef = (() => {
  const pageTransitionTemplate: TemplateDef = {
    id: "tpl-page-transition",
    name: "Page Transition",
    category: "transition",
    description: "A full-screen page change — content fades and slides out, new content slides in.",
    tags: ["page", "transition", "route", "fade", "slide"],
    build: () => [
      draft("Outgoing Page", {
        durationMs: 400,
        easing: easingPreset("ease-in"),
        keyframes: [
          kf(0, { opacity: 1, translateX: 0 }),
          kf(1, { opacity: 0, translateX: -60 }),
        ],
        style: {
          _content: "Page A",
          width: 320,
          height: 120,
          background: "#1a1a1a",
          borderRadius: 12,
          color: "#f4f6fb",
          fontSize: 20,
          fontWeight: 700,
          display: "flex",
          alignItems: "center",
          justifyContent: "center",
        },
      }),
      draft("Incoming Page", {
        durationMs: 500,
        delayMs: 300,
        easing: easingPreset("ease-out"),
        keyframes: [
          kf(0, { opacity: 0, translateX: 60 }),
          kf(1, { opacity: 1, translateX: 0 }),
        ],
        style: {
          _content: "Page B",
          width: 320,
          height: 120,
          background: "#f4f6fb",
          borderRadius: 12,
          color: "#0a0a0a",
          fontSize: 20,
          fontWeight: 700,
          display: "flex",
          alignItems: "center",
          justifyContent: "center",
          marginTop: 8,
        },
      }),
    ],
  };
  return pageTransitionTemplate;
})();

// ---- microInteraction ----
const microInteractionTemplate: TemplateDef = (() => {
  const microInteractionTemplate: TemplateDef = {
    id: "tpl-micro-interaction",
    name: "Micro Interaction",
    category: "emphasis",
    description: "A subtle spring-based feedback wiggle for interactive elements — toggle, icon, or badge.",
    tags: ["micro", "interaction", "feedback", "spring", "scale"],
    build: () => [
      draft("Micro Icon", {
        durationMs: 500,
        easing: easingSpring(200, 12, 1),
        trigger: "onHover",
        keyframes: [
          kf(0, { scale: 1 }),
          kf(0.3, { scale: 1.15 }),
          kf(0.6, { scale: 0.95 }),
          kf(1, { scale: 1 }),
        ],
        style: {
          _content: "✦",
          width: 48,
          height: 48,
          background: "#222",
          borderRadius: "50%",
          color: "#f4f6fb",
          fontSize: 22,
          display: "flex",
          alignItems: "center",
          justifyContent: "center",
          cursor: "pointer",
        },
      }),
    ],
  };
  return microInteractionTemplate;
})();

// ---- hoverLift ----
const hoverLiftTemplate: TemplateDef = (() => {
  const hoverLiftTemplate: TemplateDef = {
    id: "tpl-hover-lift",
    name: "Hover Lift",
    category: "emphasis",
    description: "A card that lifts upward with a growing shadow on hover — depth and tactility.",
    tags: ["hover", "lift", "card", "translateY", "shadow"],
    build: () => [
      draft("Lift Card", {
        durationMs: 250,
        easing: easingPreset("ease-out"),
        trigger: "onHover",
        keyframes: [
          kf(0, { translateY: 0 }),
          kf(1, { translateY: -8 }),
        ],
        style: {
          _content: "Hover Me",
          width: 200,
          height: 100,
          background: "#1e1e1e",
          borderRadius: 12,
          boxShadow: "0 2px 8px rgba(0,0,0,0.3)",
          color: "#f4f6fb",
          fontSize: 16,
          fontWeight: 600,
          display: "flex",
          alignItems: "center",
          justifyContent: "center",
          cursor: "pointer",
        },
      }),
    ],
  };
  return hoverLiftTemplate;
})();

// ---- stateTransition ----
const stateTransitionTemplate: TemplateDef = (() => {
  const stateTransitionTemplate: TemplateDef = {
    id: "tpl-state-transition",
    name: "State Transition",
    category: "transition",
    description: "A crossfade between two states — old content scales out, new content scales in.",
    tags: ["state", "transition", "crossfade", "scale", "opacity"],
    build: () => [
      draft("State A", {
        durationMs: 350,
        easing: easingPreset("ease-in"),
        keyframes: [
          kf(0, { opacity: 1, scale: 1 }),
          kf(1, { opacity: 0, scale: 0.92 }),
        ],
        style: {
          _content: "Idle",
          width: 160,
          height: 48,
          background: "#333",
          borderRadius: 10,
          color: "#999",
          fontSize: 15,
          fontWeight: 600,
          display: "flex",
          alignItems: "center",
          justifyContent: "center",
        },
      }),
      draft("State B", {
        durationMs: 350,
        delayMs: 250,
        easing: easingPreset("ease-out"),
        keyframes: [
          kf(0, { opacity: 0, scale: 1.08 }),
          kf(1, { opacity: 1, scale: 1 }),
        ],
        style: {
          _content: "Active",
          width: 160,
          height: 48,
          background: "#f4f6fb",
          borderRadius: 10,
          color: "#0a0a0a",
          fontSize: 15,
          fontWeight: 600,
          display: "flex",
          alignItems: "center",
          justifyContent: "center",
          marginTop: 8,
        },
      }),
    ],
  };
  return stateTransitionTemplate;
})();

// ---- dataStream ----
const dataStreamTemplate: TemplateDef = (() => {
  // Data stream: vertical lines of light cascade downward like a digital rain,
  // creating a matrix-like data flow effect. Conveys technology and data motion.
  const dataStreamTemplate: TemplateDef = {
    id: "tpl-data-stream",
    name: "Data Stream",
    category: "load",
    description: "Vertical streams of luminous particles cascade downward in a digital rain — a matrix-like data flow that conveys technology and information motion.",
    tags: ["load", "data", "stream", "digital", "matrix", "rain", "technology", "flow"],
    build: () => [
      draft("Stream Column A", {
        durationMs: 1200,
        delayMs: 0,
        easing: easingPreset("ease-in"),
        iterationCount: "infinite",
        keyframes: [
          kf(0, { opacity: 0, translateY: -200 }),
          kf(0.1, { opacity: 1 }),
          kf(0.9, { opacity: 0.8 }),
          kf(1, { opacity: 0, translateY: 400 }),
        ],
        style: {
          _content: "01001",
          _tag: "div",
          width: "20px",
          height: "120px",
          color: "#00ff9f",
          fontFamily: "monospace",
          fontSize: "14px",
          lineHeight: "1.2",
          textShadow: "0 0 10px #00ff9f",
          position: "absolute",
          left: "50px",
          top: "0",
        },
      }),
      draft("Stream Column B", {
        durationMs: 1000,
        delayMs: 300,
        easing: easingPreset("ease-in"),
        iterationCount: "infinite",
        keyframes: [
          kf(0, { opacity: 0, translateY: -200 }),
          kf(0.1, { opacity: 0.9 }),
          kf(0.9, { opacity: 0.7 }),
          kf(1, { opacity: 0, translateY: 400 }),
        ],
        style: {
          _content: "10110",
          _tag: "div",
          width: "20px",
          height: "100px",
          color: "#00ff9f",
          fontFamily: "monospace",
          fontSize: "12px",
          lineHeight: "1.2",
          textShadow: "0 0 8px #00ff9f",
          position: "absolute",
          left: "120px",
          top: "0",
        },
      }),
      draft("Stream Column C", {
        durationMs: 1400,
        delayMs: 600,
        easing: easingPreset("ease-in"),
        iterationCount: "infinite",
        keyframes: [
          kf(0, { opacity: 0, translateY: -200 }),
          kf(0.1, { opacity: 1 }),
          kf(0.9, { opacity: 0.6 }),
          kf(1, { opacity: 0, translateY: 400 }),
        ],
        style: {
          _content: "11001",
          _tag: "div",
          width: "20px",
          height: "140px",
          color: "#00ff9f",
          fontFamily: "monospace",
          fontSize: "16px",
          lineHeight: "1.2",
          textShadow: "0 0 12px #00ff9f",
          position: "absolute",
          left: "200px",
          top: "0",
        },
      }),
    ],
  };
  return dataStreamTemplate;
})();

// ---- gravityDrop ----
const gravityDropTemplate: TemplateDef = (() => {
  const gravityDropTemplate: TemplateDef = {
    id: "tpl-gravity-drop",
    name: "Gravity Drop",
    category: "entrance",
    description: "Physics-based gravity drop with realistic bounce settle — element falls from above, impacts, and settles with diminishing bounces.",
    tags: ["gravity", "drop", "fall", "physics", "bounce", "settle", "entrance"],
    build: () => [
      draft("Gravity Element", {
        durationMs: 1200,
        easing: easingPreset("ease-in"),
        keyframes: [
          kf(0, { translateY: "-300%", opacity: 0, scale: 0.8 }),
          kf(0.15, { opacity: 1, scale: 1 }),
          kf(0.4, { translateY: "0%", scale: 1 }, easingSpring(600, 20, 1)),
          kf(0.55, { translateY: "-15%", scale: 1.05 }, easingPreset("ease-out")),
          kf(0.7, { translateY: "0%", scale: 0.98 }, easingSpring(500, 15, 1)),
          kf(0.82, { translateY: "-5%", scale: 1.02 }, easingPreset("ease-out")),
          kf(0.92, { translateY: "0%", scale: 0.99 }, easingSpring(400, 12, 1)),
          kf(1, { translateY: "0%", scale: 1 }),
        ],
        style: {
          _content: "Drop",
          _tag: "div",
          width: "120px",
          height: "120px",
          borderRadius: "12px",
          backgroundColor: "#1a1a1a",
          color: "#ffffff",
          display: "flex",
          alignItems: "center",
          justifyContent: "center",
          fontSize: "14px",
          fontWeight: "600",
        },
      }),
      draft("Impact Shadow", {
        durationMs: 1200,
        easing: easingPreset("ease-out"),
        keyframes: [
          kf(0, { scale: 0.3, opacity: 0 }),
          kf(0.35, { scale: 0.5, opacity: 0.3 }),
          kf(0.4, { scale: 1.2, opacity: 0.5 }),
          kf(0.55, { scale: 0.8, opacity: 0.25 }),
          kf(0.7, { scale: 1, opacity: 0.35 }),
          kf(1, { scale: 0.9, opacity: 0.3 }),
        ],
        style: {
          _content: "",
          _tag: "div",
          width: "100px",
          height: "12px",
          borderRadius: "50%",
          backgroundColor: "rgba(0,0,0,0.4)",
          filter: "blur(6px)",
          marginTop: "110px",
          marginLeft: "10px",
        },
      }),
    ],
  };
  return gravityDropTemplate;
})();

// ---- chromaticPulse ----
const chromaticPulseTemplate: TemplateDef = (() => {
  const chromaticPulseTemplate: TemplateDef = {
    id: "tpl-chromatic-pulse",
    name: "Chromatic Pulse",
    category: "emphasis",
    description: "RGB channel split pulse synchronized like a heartbeat — red, green, and blue channels separate and converge rhythmically for a digital vital-signs effect.",
    tags: ["chromatic", "pulse", "rgb", "heartbeat", "split", "digital", "vital"],
    build: () => [
      draft("Pulse Container", {
        durationMs: 2000,
        easing: easingPreset("linear"),
        iterationCount: "infinite",
        direction: "normal",
        keyframes: [],
        style: {
          _content: "",
          _tag: "div",
          width: "200px",
          height: "200px",
          borderRadius: "16px",
          backgroundColor: "#0a0a0a",
          overflow: "hidden",
          position: "relative",
          display: "flex",
          alignItems: "center",
          justifyContent: "center",
        },
      }),
      draft("Chromatic Core", {
        durationMs: 1600,
        easing: easingPreset("ease-out"),
        iterationCount: "infinite",
        direction: "normal",
        keyframes: [
          kf(0, { scale: 0.85, opacity: 0.4 }),
          kf(0.15, { scale: 1.15, opacity: 1 }),
          kf(0.3, { scale: 0.95, opacity: 0.7 }),
          kf(0.45, { scale: 1.05, opacity: 0.9 }),
          kf(0.7, { scale: 0.9, opacity: 0.5 }),
          kf(1, { scale: 0.85, opacity: 0.4 }),
        ],
        style: {
          _content: "PULSE",
          _tag: "div",
          width: "80px",
          height: "80px",
          borderRadius: "50%",
          backgroundColor: "#ffffff",
          color: "#0a0a0a",
          display: "flex",
          alignItems: "center",
          justifyContent: "center",
          fontSize: "10px",
          fontWeight: "700",
          letterSpacing: "1px",
          position: "absolute",
        },
      }),
      draft("RGB Split Red", {
        durationMs: 1600,
        easing: easingPreset("ease-out"),
        iterationCount: "infinite",
        direction: "normal",
        keyframes: [
          kf(0, { translateX: 0, opacity: 0 }),
          kf(0.15, { translateX: -6, opacity: 0.6 }),
          kf(0.3, { translateX: -2, opacity: 0.3 }),
          kf(0.45, { translateX: -4, opacity: 0.4 }),
          kf(1, { translateX: 0, opacity: 0 }),
        ],
        style: {
          _content: "PULSE",
          _tag: "div",
          width: "80px",
          height: "80px",
          borderRadius: "50%",
          backgroundColor: "transparent",
          color: "rgba(255,40,40,0.8)",
          display: "flex",
          alignItems: "center",
          justifyContent: "center",
          fontSize: "10px",
          fontWeight: "700",
          letterSpacing: "1px",
          position: "absolute",
          mixBlendMode: "screen",
        },
      }),
      draft("RGB Split Blue", {
        durationMs: 1600,
        easing: easingPreset("ease-out"),
        iterationCount: "infinite",
        direction: "normal",
        keyframes: [
          kf(0, { translateX: 0, opacity: 0 }),
          kf(0.15, { translateX: 6, opacity: 0.6 }),
          kf(0.3, { translateX: 2, opacity: 0.3 }),
          kf(0.45, { translateX: 4, opacity: 0.4 }),
          kf(1, { translateX: 0, opacity: 0 }),
        ],
        style: {
          _content: "PULSE",
          _tag: "div",
          width: "80px",
          height: "80px",
          borderRadius: "50%",
          backgroundColor: "transparent",
          color: "rgba(40,80,255,0.8)",
          display: "flex",
          alignItems: "center",
          justifyContent: "center",
          fontSize: "10px",
          fontWeight: "700",
          letterSpacing: "1px",
          position: "absolute",
          mixBlendMode: "screen",
        },
      }),
    ],
  };
  return chromaticPulseTemplate;
})();

// ---- breathingLight ----
const breathingLightTemplate: TemplateDef = (() => {
  const breathingLightTemplate: TemplateDef = {
    id: "tpl-breathing-light",
    name: "Breathing Light",
    category: "load",
    description: "Organic breathing light with color temperature shift — warm to cool glow that expands and contracts like a living organism.",
    tags: ["breathing", "light", "organic", "ambient", "glow", "warm", "cool", "alive"],
    build: () => [
      draft("Breathing Orb", {
        durationMs: 4000,
        easing: easingPreset("smooth"),
        iterationCount: "infinite",
        direction: "alternate",
        keyframes: [
          kf(0, { scale: 0.85, opacity: 0.6 }),
          kf(0.5, { scale: 1.1, opacity: 1 }),
          kf(1, { scale: 0.85, opacity: 0.6 }),
        ],
        style: {
          _content: "",
          _tag: "div",
          width: "160px",
          height: "160px",
          borderRadius: "50%",
          background: "radial-gradient(circle, rgba(255,220,180,0.9) 0%, rgba(255,180,120,0.4) 40%, transparent 70%)",
          filter: "blur(4px)",
        },
      }),
      draft("Inner Core", {
        durationMs: 4000,
        delayMs: 200,
        easing: easingPreset("smooth"),
        iterationCount: "infinite",
        direction: "alternate",
        keyframes: [
          kf(0, { scale: 0.7, opacity: 0.5 }),
          kf(0.5, { scale: 1, opacity: 0.9 }),
          kf(1, { scale: 0.7, opacity: 0.5 }),
        ],
        style: {
          _content: "",
          _tag: "div",
          width: "80px",
          height: "80px",
          borderRadius: "50%",
          background: "radial-gradient(circle, rgba(200,230,255,0.8) 0%, rgba(150,200,255,0.3) 50%, transparent 80%)",
          position: "absolute",
          top: "40px",
          left: "40px",
        },
      }),
      draft("Outer Aura", {
        durationMs: 5000,
        delayMs: 400,
        easing: easingPreset("smooth"),
        iterationCount: "infinite",
        direction: "alternate",
        keyframes: [
          kf(0, { scale: 1, opacity: 0.15 }),
          kf(0.5, { scale: 1.3, opacity: 0.3 }),
          kf(1, { scale: 1, opacity: 0.15 }),
        ],
        style: {
          _content: "",
          _tag: "div",
          width: "220px",
          height: "220px",
          borderRadius: "50%",
          background: "radial-gradient(circle, rgba(180,200,255,0.2) 0%, transparent 60%)",
          filter: "blur(12px)",
          position: "absolute",
          top: "-30px",
          left: "-30px",
        },
      }),
    ],
  };
  return breathingLightTemplate;
})();

// ---- magneticRipple ----
const magneticRippleTemplate: TemplateDef = (() => {
  /**
   * Magnetic Ripple — a central pulse source emits an expanding field that
   * pushes metallic particles outward, then snaps them back via spring physics.
   * Concentric rings expand and fade while particles oscillate around their
   * rest positions, creating a tactile magnetic attraction/repulsion effect.
   */
  const magneticRippleTemplate: TemplateDef = {
    id: "tpl-magnetic-ripple",
    name: "Magnetic Ripple",
    category: "emphasis",
    description: "Magnetic pulse that emanates outward, pushing metallic particles away then snapping them back with spring physics — a tactile attraction/repulsion field effect.",
    tags: ["magnetic", "ripple", "pulse", "field", "particles", "spring", "attract", "repel"],
    build: () => [
      draft("Magnetic Field Base", {
        durationMs: 2400,
        easing: easingPreset("linear"),
        iterationCount: "infinite",
        direction: "normal",
        keyframes: [],
        style: {
          _content: "",
          _tag: "div",
          width: "260px",
          height: "260px",
          borderRadius: "50%",
          backgroundColor: "#080808",
          overflow: "hidden",
          position: "relative",
        },
      }),
      draft("Pulse Core", {
        durationMs: 2400,
        easing: easingPreset("ease-out"),
        iterationCount: "infinite",
        direction: "normal",
        keyframes: [
          kf(0, { scale: 0.4, opacity: 0.9 }),
          kf(0.2, { scale: 1.2, opacity: 0.4 }),
          kf(0.5, { scale: 0.7, opacity: 0.7 }),
          kf(0.75, { scale: 1, opacity: 0.3 }),
          kf(1, { scale: 0.4, opacity: 0.9 }),
        ],
        style: {
          _content: "",
          _tag: "div",
          width: "40px",
          height: "40px",
          borderRadius: "50%",
          background: "radial-gradient(circle, #ffffff 0%, rgba(200,220,255,0.6) 50%, transparent 80%)",
          boxShadow: "0 0 24px rgba(200,220,255,0.8)",
          position: "absolute",
          top: "110px",
          left: "110px",
        },
      }),
      draft("Ring Wave Inner", {
        durationMs: 2400,
        easing: easingPreset("ease-out"),
        iterationCount: "infinite",
        direction: "normal",
        keyframes: [
          kf(0, { scale: 0.2, opacity: 0 }),
          kf(0.15, { scale: 0.6, opacity: 0.8 }),
          kf(0.5, { scale: 1.4, opacity: 0.3 }),
          kf(0.85, { scale: 2, opacity: 0.05 }),
          kf(1, { scale: 2.2, opacity: 0 }),
        ],
        style: {
          _content: "",
          _tag: "div",
          width: "80px",
          height: "80px",
          borderRadius: "50%",
          border: "1.5px solid rgba(220,230,255,0.6)",
          position: "absolute",
          top: "90px",
          left: "90px",
        },
      }),
      draft("Ring Wave Outer", {
        durationMs: 2400,
        delayMs: 300,
        easing: easingPreset("ease-out"),
        iterationCount: "infinite",
        direction: "normal",
        keyframes: [
          kf(0, { scale: 0.2, opacity: 0 }),
          kf(0.15, { scale: 0.5, opacity: 0.6 }),
          kf(0.5, { scale: 1.2, opacity: 0.2 }),
          kf(0.85, { scale: 1.8, opacity: 0.03 }),
          kf(1, { scale: 2, opacity: 0 }),
        ],
        style: {
          _content: "",
          _tag: "div",
          width: "100px",
          height: "100px",
          borderRadius: "50%",
          border: "1px solid rgba(180,200,255,0.4)",
          position: "absolute",
          top: "80px",
          left: "80px",
        },
      }),
      draft("Particle North", {
        durationMs: 2400,
        easing: easingSpring(180, 14, 1),
        iterationCount: "infinite",
        direction: "normal",
        keyframes: [
          kf(0, { translateY: 0, opacity: 0.9 }),
          kf(0.2, { translateY: -36, opacity: 1 }),
          kf(0.45, { translateY: -8, opacity: 0.7 }),
          kf(0.65, { translateY: -20, opacity: 0.85 }),
          kf(0.85, { translateY: -4, opacity: 0.75 }),
          kf(1, { translateY: 0, opacity: 0.9 }),
        ],
        style: {
          _content: "",
          _tag: "div",
          width: "10px",
          height: "10px",
          borderRadius: "50%",
          backgroundColor: "#e8e8e8",
          boxShadow: "0 0 6px rgba(220,225,235,0.8)",
          position: "absolute",
          top: "118px",
          left: "125px",
        },
      }),
      draft("Particle South", {
        durationMs: 2400,
        delayMs: 60,
        easing: easingSpring(180, 14, 1),
        iterationCount: "infinite",
        direction: "normal",
        keyframes: [
          kf(0, { translateY: 0, opacity: 0.9 }),
          kf(0.2, { translateY: 36, opacity: 1 }),
          kf(0.45, { translateY: 8, opacity: 0.7 }),
          kf(0.65, { translateY: 20, opacity: 0.85 }),
          kf(0.85, { translateY: 4, opacity: 0.75 }),
          kf(1, { translateY: 0, opacity: 0.9 }),
        ],
        style: {
          _content: "",
          _tag: "div",
          width: "10px",
          height: "10px",
          borderRadius: "50%",
          backgroundColor: "#e8e8e8",
          boxShadow: "0 0 6px rgba(220,225,235,0.8)",
          position: "absolute",
          top: "132px",
          left: "125px",
        },
      }),
      draft("Particle East", {
        durationMs: 2400,
        delayMs: 120,
        easing: easingSpring(180, 14, 1),
        iterationCount: "infinite",
        direction: "normal",
        keyframes: [
          kf(0, { translateX: 0, opacity: 0.9 }),
          kf(0.2, { translateX: 36, opacity: 1 }),
          kf(0.45, { translateX: 8, opacity: 0.7 }),
          kf(0.65, { translateX: 20, opacity: 0.85 }),
          kf(0.85, { translateX: 4, opacity: 0.75 }),
          kf(1, { translateX: 0, opacity: 0.9 }),
        ],
        style: {
          _content: "",
          _tag: "div",
          width: "10px",
          height: "10px",
          borderRadius: "50%",
          backgroundColor: "#e8e8e8",
          boxShadow: "0 0 6px rgba(220,225,235,0.8)",
          position: "absolute",
          top: "125px",
          left: "132px",
        },
      }),
      draft("Particle West", {
        durationMs: 2400,
        delayMs: 180,
        easing: easingSpring(180, 14, 1),
        iterationCount: "infinite",
        direction: "normal",
        keyframes: [
          kf(0, { translateX: 0, opacity: 0.9 }),
          kf(0.2, { translateX: -36, opacity: 1 }),
          kf(0.45, { translateX: -8, opacity: 0.7 }),
          kf(0.65, { translateX: -20, opacity: 0.85 }),
          kf(0.85, { translateX: -4, opacity: 0.75 }),
          kf(1, { translateX: 0, opacity: 0.9 }),
        ],
        style: {
          _content: "",
          _tag: "div",
          width: "10px",
          height: "10px",
          borderRadius: "50%",
          backgroundColor: "#e8e8e8",
          boxShadow: "0 0 6px rgba(220,225,235,0.8)",
          position: "absolute",
          top: "125px",
          left: "118px",
        },
      }),
    ],
  };
  return magneticRippleTemplate;
})();

// ---- counter ----
const counterTemplate: TemplateDef = (() => {
  /**
   * Counter animation — simulates a number counting up using stepped opacity
   * and transform keyframes. Ideal for dashboards, statistics, and data
   * visualization entry effects.
   */
  const counterTemplate: TemplateDef = {
    id: "tpl-counter",
    name: "Counter",
    category: "entrance",
    description: "Number counting entry with stepped scale and opacity for data dashboards.",
    tags: ["counter", "number", "data", "entrance"],
    build: () => [
      draft("Counter Value", {
        durationMs: 1200,
        easing: easingPreset("ease-out"),
        iterationCount: 1,
        fillMode: "forwards",
        keyframes: [
          kf(0, { opacity: "0", scale: 0.5, translateY: 20 }),
          kf(0.3, { opacity: "0.5", scale: 0.8, translateY: 10 }),
          kf(0.6, { opacity: "0.8", scale: 1.05, translateY: 0 }),
          kf(1, { opacity: "1", scale: 1, translateY: 0 }),
        ],
        style: {
          _content: "1,234",
          fontSize: 48,
          fontWeight: 700,
          color: "#f4f6fb",
          fontFamily: "monospace",
          textAlign: "center",
        },
      }),
      draft("Counter Label", {
        durationMs: 800,
        delayMs: 400,
        easing: easingPreset("ease-out"),
        iterationCount: 1,
        fillMode: "forwards",
        keyframes: [
          kf(0, { opacity: "0", translateY: 10 }),
          kf(1, { opacity: "0.7", translateY: 0 }),
        ],
        style: {
          _content: "Total Users",
          fontSize: 14,
          fontWeight: 400,
          color: "#8b92a8",
          textAlign: "center",
          marginTop: 4,
        },
      }),
    ],
  };
  return counterTemplate;
})();

// ---- textReveal ----
const textRevealTemplate: TemplateDef = (() => {
  /**
   * Text reveal animation — cinematic mask wipe that uncovers text from left
   * to right using clip-path. Pairs a sliding mask layer with a subtle blur
   * transition for a polished editorial feel.
   */
  const textRevealTemplate: TemplateDef = {
    id: "tpl-text-reveal",
    name: "Text Reveal",
    category: "entrance",
    description: "Cinematic clip-path mask wipe for editorial text reveals.",
    tags: ["text", "reveal", "mask", "clip-path", "entrance"],
    build: () => [
      draft("Reveal Text", {
        durationMs: 1400,
        easing: easingPreset("ease-in-out"),
        iterationCount: 1,
        fillMode: "forwards",
        keyframes: [
          kf(0, { clipPath: "inset(0 100% 0 0)" }),
          kf(0.5, { clipPath: "inset(0 50% 0 0)" }),
          kf(1, { clipPath: "inset(0 0% 0 0)" }),
        ],
        style: {
          _content: "Reveal the Story",
          fontSize: 36,
          fontWeight: 800,
          color: "#f4f6fb",
          whiteSpace: "nowrap",
          overflow: "hidden",
        },
      }),
      draft("Reveal Glow", {
        durationMs: 1400,
        delayMs: 200,
        easing: easingPreset("ease-in-out"),
        iterationCount: 1,
        fillMode: "forwards",
        keyframes: [
          kf(0, { opacity: "0", blur: "8px", translateX: -20 }),
          kf(0.5, { opacity: "0.3", blur: "4px", translateX: 0 }),
          kf(1, { opacity: "0", blur: "0px", translateX: 20 }),
        ],
        style: {
          _content: "Reveal the Story",
          fontSize: 36,
          fontWeight: 800,
          color: "#4a9eff",
          whiteSpace: "nowrap",
          overflow: "hidden",
          position: "absolute" as const,
          top: 0,
          left: 0,
        },
      }),
    ],
  };
  return textRevealTemplate;
})();

// ---- blurReveal ----
const blurRevealTemplate: TemplateDef = (() => {
  /**
   * Blur reveal animation — content emerges from heavy blur and scale into
   * sharp focus. Creates a depth-of-field effect common in modern UI
   * transitions and landing page hero sections.
   */
  const blurRevealTemplate: TemplateDef = {
    id: "tpl-blur-reveal",
    name: "Blur Reveal",
    category: "entrance",
    description: "Depth-of-field blur to focus transition for hero content.",
    tags: ["blur", "focus", "depth", "scale", "entrance"],
    build: () => [
      draft("Blur Reveal Content", {
        durationMs: 1600,
        easing: easingPreset("ease-out"),
        iterationCount: 1,
        fillMode: "forwards",
        keyframes: [
          kf(0, { opacity: "0", blur: "20px", scale: 1.1 }),
          kf(0.4, { opacity: "0.4", blur: "10px", scale: 1.05 }),
          kf(0.7, { opacity: "0.8", blur: "4px", scale: 1.02 }),
          kf(1, { opacity: "1", blur: "0px", scale: 1 }),
        ],
        style: {
          _content: "In Focus",
          fontSize: 42,
          fontWeight: 700,
          color: "#f4f6fb",
          textAlign: "center",
          padding: "24px 48px",
        },
      }),
      draft("Blur Reveal Backdrop", {
        durationMs: 1600,
        easing: easingPreset("ease-out"),
        iterationCount: 1,
        fillMode: "forwards",
        keyframes: [
          kf(0, { opacity: "0", blur: "30px" }),
          kf(0.5, { opacity: "0.2", blur: "15px" }),
          kf(1, { opacity: "0.1", blur: "0px" }),
        ],
        style: {
          _content: "",
          width: "120%",
          height: "120%",
          position: "absolute" as const,
          top: "-10%",
          left: "-10%",
          background: "radial-gradient(circle, rgba(74,158,255,0.15) 0%, transparent 70%)",
          zIndex: -1,
        },
      }),
    ],
  };
  return blurRevealTemplate;
})();

// ---- kineticTypography ----
const kineticTypographyTemplate: TemplateDef = (() => {
  /**
   * Kinetic Typography — bold text that scales and shifts weight per word,
   * creating a rhythm-driven typographic entrance. Ideal for hero headlines
   * and title cards where the text itself is the primary visual.
   */
  const kineticTypographyTemplate: TemplateDef = {
    id: "tpl-kinetic-typography",
    name: "Kinetic Typography",
    category: "entrance",
    description: "Bold typographic entrance with per-word scale and weight shifts.",
    tags: ["typography", "text", "scale", "weight", "entrance"],
    build: () => [
      draft("Kinetic Word 1", {
        durationMs: 900,
        delayMs: 0,
        easing: easingPreset("ease-out"),
        keyframes: [
          kf(0, { scale: 0.3, opacity: 0 }),
          kf(0.6, { scale: 1.1, opacity: 1 }),
          kf(1, { scale: 1, opacity: 1 }),
        ],
        style: {
          _content: "MOTION",
          fontSize: 72,
          fontWeight: 900,
          color: "#f4f6fb",
          letterSpacing: -2,
          fontFamily: "system-ui, sans-serif",
        },
      }),
      draft("Kinetic Word 2", {
        durationMs: 900,
        delayMs: 120,
        easing: easingPreset("ease-out"),
        keyframes: [
          kf(0, { scale: 0.3, opacity: 0, translateY: 30 }),
          kf(0.6, { scale: 1.1, opacity: 1, translateY: 0 }),
          kf(1, { scale: 1, opacity: 1, translateY: 0 }),
        ],
        style: {
          _content: "DESIGN",
          fontSize: 72,
          fontWeight: 200,
          color: "#a0a8b8",
          letterSpacing: 4,
          fontFamily: "system-ui, sans-serif",
        },
      }),
      draft("Kinetic Underline", {
        durationMs: 600,
        delayMs: 500,
        easing: easingPreset("ease-in-out"),
        keyframes: [
          kf(0, { scaleX: 0, opacity: 0 }),
          kf(1, { scaleX: 1, opacity: 1 }),
        ],
        style: {
          width: 200,
          height: 4,
          background: "#f4f6fb",
          transformOrigin: "left center",
        },
      }),
    ],
  };
  return kineticTypographyTemplate;
})();

// ---- splitText ----
const splitTextTemplate: TemplateDef = (() => {
  /**
   * Split Text Reveal — text divided into upper and lower halves that slide
   * apart vertically, revealing the full line. Creates a cinematic title
   * sequence effect with a mask-wipe feel.
   */
  const splitTextTemplate: TemplateDef = {
    id: "tpl-split-text",
    name: "Split Text",
    category: "entrance",
    description: "Text splits into upper and lower halves sliding apart.",
    tags: ["typography", "text", "split", "mask", "entrance"],
    build: () => [
      draft("Split Upper", {
        durationMs: 1000,
        delayMs: 200,
        easing: easingPreset("ease-out"),
        keyframes: [
          kf(0, { translateY: 0, opacity: 0 }),
          kf(0.5, { translateY: -20, opacity: 1 }),
          kf(1, { translateY: -28, opacity: 1 }),
        ],
        style: {
          _content: "SPLIT",
          fontSize: 56,
          fontWeight: 800,
          color: "#f4f6fb",
          clipPath: "inset(0 0 50% 0)",
          fontFamily: "system-ui, sans-serif",
        },
      }),
      draft("Split Lower", {
        durationMs: 1000,
        delayMs: 200,
        easing: easingPreset("ease-out"),
        keyframes: [
          kf(0, { translateY: 0, opacity: 0 }),
          kf(0.5, { translateY: 20, opacity: 1 }),
          kf(1, { translateY: 28, opacity: 1 }),
        ],
        style: {
          _content: "SPLIT",
          fontSize: 56,
          fontWeight: 800,
          color: "#f4f6fb",
          clipPath: "inset(50% 0 0 0)",
          fontFamily: "system-ui, sans-serif",
        },
      }),
      draft("Split Divider", {
        durationMs: 800,
        delayMs: 600,
        easing: easingPreset("ease-in-out"),
        keyframes: [
          kf(0, { scaleX: 0, opacity: 0 }),
          kf(1, { scaleX: 1, opacity: 0.6 }),
        ],
        style: {
          width: 180,
          height: 2,
          background: "#a0a8b8",
          transformOrigin: "center",
        },
      }),
    ],
  };
  return splitTextTemplate;
})();

// ---- mouseParallax ----
const mouseParallaxTemplate: TemplateDef = (() => {
  /**
   * Mouse Parallax — layered elements that shift at different rates based on
   * pointer position, creating a depth illusion. Three layers move at 0.5x,
   * 1x, and 1.5x speed for a convincing parallax effect on hover.
   */
  const mouseParallaxTemplate: TemplateDef = {
    id: "tpl-mouse-parallax",
    name: "Mouse Parallax",
    category: "emphasis",
    description: "Depth layers shift at different rates following the cursor.",
    tags: ["parallax", "depth", "mouse", "interactive", "emphasis"],
    build: () => [
      draft("Parallax Back", {
        durationMs: 600,
        delayMs: 0,
        iterationCount: "infinite",
        direction: "alternate",
        easing: easingPreset("ease-in-out"),
        trigger: "onHover",
        keyframes: [
          kf(0, { translateX: -8, translateY: -4 }),
          kf(1, { translateX: 8, translateY: 4 }),
        ],
        style: {
          width: 240,
          height: 240,
          background: "linear-gradient(135deg, #1a1a1a, #2a2a2a)",
          borderRadius: 16,
        },
      }),
      draft("Parallax Mid", {
        durationMs: 500,
        delayMs: 0,
        iterationCount: "infinite",
        direction: "alternate",
        easing: easingPreset("ease-in-out"),
        trigger: "onHover",
        keyframes: [
          kf(0, { translateX: -16, translateY: -8 }),
          kf(1, { translateX: 16, translateY: 8 }),
        ],
        style: {
          width: 180,
          height: 180,
          background: "linear-gradient(135deg, #333, #555)",
          borderRadius: 12,
        },
      }),
      draft("Parallax Front", {
        durationMs: 400,
        delayMs: 0,
        iterationCount: "infinite",
        direction: "alternate",
        easing: easingPreset("ease-in-out"),
        trigger: "onHover",
        keyframes: [
          kf(0, { translateX: -24, translateY: -12 }),
          kf(1, { translateX: 24, translateY: 12 }),
        ],
        style: {
          width: 120,
          height: 120,
          background: "linear-gradient(135deg, #f4f6fb, #a0a8b8)",
          borderRadius: 8,
        },
      }),
    ],
  };
  return mouseParallaxTemplate;
})();

// ---- longPress ----
const longPressTemplate: TemplateDef = (() => {
  /**
   * Long Press Gesture — an element that responds to a sustained press with
   * a scale-down dip, a ripple, and a haptic-style bounce. Communicates a
   * "peek" or "context menu" interaction pattern for touch interfaces.
   */
  const longPressTemplate: TemplateDef = {
    id: "tpl-long-press",
    name: "Long Press",
    category: "emphasis",
    description: "Sustained press feedback with dip, ripple, and bounce.",
    tags: ["gesture", "press", "touch", "interactive", "emphasis"],
    build: () => [
      draft("Press Target", {
        durationMs: 800,
        delayMs: 0,
        easing: easingPreset("ease-out"),
        trigger: "onClick",
        keyframes: [
          kf(0, { scale: 1 }),
          kf(0.15, { scale: 0.92 }),
          kf(0.5, { scale: 0.92 }),
          kf(0.6, { scale: 1.05 }),
          kf(1, { scale: 1 }),
        ],
        style: {
          width: 120,
          height: 120,
          background: "#1a1a1a",
          border: "2px solid #f4f6fb",
          borderRadius: 16,
        },
      }),
      draft("Press Ripple", {
        durationMs: 600,
        delayMs: 400,
        easing: easingPreset("ease-out"),
        trigger: "onClick",
        keyframes: [
          kf(0, { scale: 0, opacity: 0.6 }),
          kf(1, { scale: 2.5, opacity: 0 }),
        ],
        style: {
          width: 120,
          height: 120,
          border: "2px solid #f4f6fb",
          borderRadius: "50%",
        },
      }),
      draft("Press Hint", {
        durationMs: 300,
        delayMs: 0,
        easing: easingPreset("ease-out"),
        trigger: "onClick",
        keyframes: [
          kf(0, { opacity: 0, translateY: 0 }),
          kf(0.5, { opacity: 1, translateY: -10 }),
          kf(1, { opacity: 0, translateY: -20 }),
        ],
        style: {
          _content: "Hold",
          fontSize: 12,
          color: "#a0a8b8",
          fontFamily: "system-ui, sans-serif",
        },
      }),
    ],
  };
  return longPressTemplate;
})();

// ---- fadeOut ----
const fadeOutTemplate: TemplateDef = (() => {
  const fadeOutTemplate: TemplateDef = {
    id: "tpl-fade-out",
    name: "Fade Out",
    category: "exit",
    description: "A gentle opacity descent from 1 to 0 — the calm departure that mirrors Fade In.",
    tags: ["opacity", "exit", "minimal", "soft"],
    build: () => [
      draft("Fading Element", {
        durationMs: 600,
        easing: easingPreset("ease-in"),
        keyframes: [kf(0, { opacity: 1 }), kf(1, { opacity: 0 })],
        style: {
          _content: "Fade Out",
          fontSize: 40,
          fontWeight: 700,
          color: "#f4f6fb",
        },
      }),
    ],
  };
  return fadeOutTemplate;
})();

// ---- slideOut ----
const slideOutTemplate: TemplateDef = (() => {
  const slideOutTemplate: TemplateDef = {
    id: "tpl-slide-out",
    name: "Slide Out",
    category: "exit",
    description: "Slides horizontally off-screen while fading — a confident dismissal that clears the viewport.",
    tags: ["slide", "exit", "translate", "horizontal", "opacity"],
    build: () => [
      draft("Sliding Card", {
        durationMs: 500,
        easing: easingPreset("ease-in-quad"),
        keyframes: [
          kf(0, { translateX: "0px", opacity: 1 }),
          kf(1, { translateX: "120px", opacity: 0 }),
        ],
        style: {
          width: "180px",
          height: "120px",
          borderRadius: "12px",
          backgroundColor: "#0a0a0a",
          border: "1px solid #262626",
        },
      }),
    ],
  };
  return slideOutTemplate;
})();

// ---- zoomOut ----
const zoomOutTemplate: TemplateDef = (() => {
  const zoomOutTemplate: TemplateDef = {
    id: "tpl-zoom-out",
    name: "Zoom Out",
    category: "exit",
    description: "Retreats into the distance with a scale-down and fade — creates depth as the element departs.",
    tags: ["scale", "zoom", "exit", "depth", "opacity"],
    build: () => [
      draft("Zooming Panel", {
        durationMs: 700,
        easing: easingPreset("ease-in-out"),
        keyframes: [
          kf(0, { scale: 1, opacity: 1 }),
          kf(0.6, { scale: 0.9, opacity: 0.7 }),
          kf(1, { scale: 0.3, opacity: 0 }),
        ],
        style: {
          width: "180px",
          height: "120px",
          borderRadius: "12px",
          backgroundColor: "#0a0a0a",
          border: "1px solid #333333",
        },
      }),
    ],
  };
  return zoomOutTemplate;
})();

// ---- collapseDown ----
const collapseDownTemplate: TemplateDef = (() => {
  const collapseDownTemplate: TemplateDef = {
    id: "tpl-collapse-down",
    name: "Collapse Down",
    category: "exit",
    description: "Shrinks vertically toward the bottom edge — an accordion-style dismissal that reclaims layout space smoothly.",
    tags: ["collapse", "exit", "vertical", "height", "accordion"],
    build: () => [
      draft("Collapsing Section", {
        durationMs: 450,
        easing: easingPreset("ease-in"),
        keyframes: [
          kf(0, { scaleY: 1, opacity: 1 }),
          kf(0.7, { scaleY: 0.1, opacity: 0.5 }),
          kf(1, { scaleY: 0, opacity: 0 }),
        ],
        style: {
          width: "200px",
          height: "100px",
          borderRadius: "8px",
          backgroundColor: "#0a0a0a",
          border: "1px solid #262626",
          transformOrigin: "bottom",
        },
      }),
    ],
  };
  return collapseDownTemplate;
})();

// ---- dissolveOut ----
const dissolveOutTemplate: TemplateDef = (() => {
  const dissolveOutTemplate: TemplateDef = {
    id: "tpl-dissolve-out",
    name: "Dissolve Out",
    category: "exit",
    description: "Dissolves with a progressive blur and opacity fade — a cinematic departure suited for scene transitions.",
    tags: ["dissolve", "blur", "exit", "cinematic", "opacity", "filter"],
    build: () => [
      draft("Dissolving Frame", {
        durationMs: 800,
        easing: easingPreset("smooth"),
        keyframes: [
          kf(0, { opacity: 1, blur: "0px" }),
          kf(0.4, { opacity: 0.8, blur: "2px" }),
          kf(0.7, { opacity: 0.4, blur: "6px" }),
          kf(1, { opacity: 0, blur: "12px" }),
        ],
        style: {
          width: "200px",
          height: "140px",
          borderRadius: "12px",
          backgroundColor: "#0a0a0a",
          border: "1px solid #333333",
        },
      }),
    ],
  };
  return dissolveOutTemplate;
})();

// ---- origamiFold ----
const origamiFoldTemplate: TemplateDef = (() => {
  /**
   * Origami Fold — a paper-folding entrance where panels unfold from a
   * collapsed state using 3D rotateX/rotateY transforms with perspective.
   * Creates the illusion of paper origami opening up.
   */
  const origamiFoldTemplate: TemplateDef = {
    id: "tpl-origami-fold",
    name: "Origami Fold",
    category: "entrance",
    description:
      "Paper-folding entrance with 3D rotateX/rotateY panels unfolding from a collapsed state — creates an origami opening effect with perspective depth.",
    tags: ["origami", "fold", "unfold", "3d", "paper", "perspective", "entrance"],
    build: () => [
      draft("Origami Stage", {
        durationMs: 1400,
        easing: easingPreset("ease-in-out"),
        keyframes: [
          kf(0, { opacity: 0 }),
          kf(0.1, { opacity: 1 }),
          kf(1, { opacity: 1 }),
        ],
        style: {
          _content: "",
          _tag: "div",
          width: "320px",
          height: "240px",
          perspective: "800px",
          transformStyle: "preserve-3d",
          position: "relative",
        },
      }),
      draft("Panel Left", {
        durationMs: 1200,
        delayMs: 200,
        easing: easingPreset("ease-out"),
        keyframes: [
          kf(0, { rotateY: -180, opacity: 0 }),
          kf(0.5, { rotateY: -90, opacity: 0.5 }),
          kf(1, { rotateY: 0, opacity: 1 }),
        ],
        style: {
          _content: "",
          _tag: "div",
          width: "160px",
          height: "240px",
          backgroundColor: "#ffffff",
          border: "1px solid #e0e0e0",
          transformOrigin: "right center",
          position: "absolute",
          left: "0",
          top: "0",
          backfaceVisibility: "hidden",
        },
      }),
      draft("Panel Right", {
        durationMs: 1200,
        delayMs: 200,
        easing: easingPreset("ease-out"),
        keyframes: [
          kf(0, { rotateY: 180, opacity: 0 }),
          kf(0.5, { rotateY: 90, opacity: 0.5 }),
          kf(1, { rotateY: 0, opacity: 1 }),
        ],
        style: {
          _content: "",
          _tag: "div",
          width: "160px",
          height: "240px",
          backgroundColor: "#f5f5f5",
          border: "1px solid #e0e0e0",
          transformOrigin: "left center",
          position: "absolute",
          right: "0",
          top: "0",
          backfaceVisibility: "hidden",
        },
      }),
      draft("Panel Top", {
        durationMs: 1000,
        delayMs: 600,
        easing: easingPreset("ease-out"),
        keyframes: [
          kf(0, { rotateX: -180, opacity: 0 }),
          kf(0.5, { rotateX: -90, opacity: 0.5 }),
          kf(1, { rotateX: 0, opacity: 1 }),
        ],
        style: {
          _content: "",
          _tag: "div",
          width: "320px",
          height: "120px",
          backgroundColor: "#fafafa",
          border: "1px solid #e8e8e8",
          transformOrigin: "center bottom",
          position: "absolute",
          left: "0",
          top: "0",
          backfaceVisibility: "hidden",
        },
      }),
    ],
  };
  return origamiFoldTemplate;
})();

// ---- liquidWave ----
const liquidWaveTemplate: TemplateDef = (() => {
  /**
   * Liquid Wave — a flowing wave motion with multiple sinusoidal layers
   * that create a liquid-like undulating surface. Uses translateY shifts
   * with staggered timing and blur for an organic fluid feel.
   */
  const liquidWaveTemplate: TemplateDef = {
    id: "tpl-liquid-wave",
    name: "Liquid Wave",
    category: "emphasis",
    description:
      "Flowing liquid wave with multiple sinusoidal layers creating an undulating fluid surface — organic, ambient motion with staggered timing and soft blur.",
    tags: ["liquid", "wave", "fluid", "ambient", "organic", "flow", "loop", "sinusoidal"],
    build: () => [
      draft("Wave Container", {
        durationMs: 4000,
        easing: easingPreset("linear"),
        iterationCount: "infinite",
        keyframes: [
          kf(0, { opacity: 0.9 }),
          kf(0.5, { opacity: 1 }),
          kf(1, { opacity: 0.9 }),
        ],
        style: {
          _content: "",
          _tag: "div",
          width: "400px",
          height: "200px",
          borderRadius: "16px",
          backgroundColor: "#0a0a0a",
          overflow: "hidden",
          position: "relative",
        },
      }),
      draft("Wave Layer 1", {
        durationMs: 4000,
        easing: easingPreset("smooth"),
        iterationCount: "infinite",
        direction: "alternate",
        keyframes: [
          kf(0, { translateY: "60%", rotate: -3 }),
          kf(0.5, { translateY: "40%", rotate: 3 }),
          kf(1, { translateY: "55%", rotate: -2 }),
        ],
        style: {
          _content: "",
          _tag: "div",
          width: "120%",
          height: "140px",
          borderRadius: "50%",
          background: "linear-gradient(90deg, rgba(100,200,255,0.3), rgba(100,255,200,0.2), rgba(100,200,255,0.3))",
          filter: "blur(8px)",
          position: "absolute",
          left: "-10%",
          bottom: "0",
        },
      }),
      draft("Wave Layer 2", {
        durationMs: 3500,
        delayMs: 400,
        easing: easingPreset("smooth"),
        iterationCount: "infinite",
        direction: "alternate",
        keyframes: [
          kf(0, { translateY: "50%", rotate: 2 }),
          kf(0.5, { translateY: "30%", rotate: -4 }),
          kf(1, { translateY: "45%", rotate: 1 }),
        ],
        style: {
          _content: "",
          _tag: "div",
          width: "130%",
          height: "120px",
          borderRadius: "50%",
          background: "linear-gradient(90deg, rgba(200,100,255,0.25), rgba(255,100,200,0.15), rgba(200,100,255,0.25))",
          filter: "blur(12px)",
          position: "absolute",
          left: "-15%",
          bottom: "0",
        },
      }),
      draft("Wave Layer 3", {
        durationMs: 3000,
        delayMs: 800,
        easing: easingPreset("smooth"),
        iterationCount: "infinite",
        direction: "alternate",
        keyframes: [
          kf(0, { translateY: "40%", scale: 1 }),
          kf(0.5, { translateY: "20%", scale: 1.05 }),
          kf(1, { translateY: "35%", scale: 0.98 }),
        ],
        style: {
          _content: "",
          _tag: "div",
          width: "140%",
          height: "100px",
          borderRadius: "50%",
          background: "linear-gradient(90deg, rgba(255,255,100,0.15), rgba(255,200,100,0.1), rgba(255,255,100,0.15))",
          filter: "blur(16px)",
          position: "absolute",
          left: "-20%",
          bottom: "0",
        },
      }),
    ],
  };
  return liquidWaveTemplate;
})();

// ---- neonPulse ----
const neonPulseTemplate: TemplateDef = (() => {
  /**
   * Neon Pulse — a rhythmic neon glow pulse with layered expanding rings
   * and a bright pulsing core. Creates a vibrant cyberpunk-style beacon
   * effect with color-shifting glow.
   */
  const neonPulseTemplate: TemplateDef = {
    id: "tpl-neon-pulse",
    name: "Neon Pulse",
    category: "emphasis",
    description:
      "Rhythmic neon glow pulse with expanding rings and a bright pulsing core — cyberpunk-style beacon with color-shifting glow and infinite loop.",
    tags: ["neon", "pulse", "glow", "cyberpunk", "beacon", "ring", "loop", "vibrant"],
    build: () => [
      draft("Neon Core", {
        durationMs: 1600,
        easing: easingPreset("ease-in-out"),
        iterationCount: "infinite",
        direction: "alternate",
        keyframes: [
          kf(0, { scale: 0.85, opacity: 0.7 }),
          kf(0.5, { scale: 1.1, opacity: 1 }),
          kf(1, { scale: 0.9, opacity: 0.8 }),
        ],
        style: {
          _content: "NEON",
          _tag: "div",
          width: "120px",
          height: "120px",
          borderRadius: "50%",
          backgroundColor: "#0a0a0a",
          border: "2px solid #00ffff",
          display: "flex",
          alignItems: "center",
          justifyContent: "center",
          fontSize: "16px",
          fontWeight: "bold",
          color: "#00ffff",
          textShadow: "0 0 10px #00ffff, 0 0 20px #00ffff",
          boxShadow: "0 0 20px #00ffff, 0 0 40px rgba(0,255,255,0.5), inset 0 0 20px rgba(0,255,255,0.2)",
          position: "relative",
        },
      }),
      draft("Ring 1", {
        durationMs: 2000,
        easing: easingPreset("ease-out"),
        iterationCount: "infinite",
        keyframes: [
          kf(0, { scale: 0.8, opacity: 0.8 }),
          kf(1, { scale: 2.5, opacity: 0 }),
        ],
        style: {
          _content: "",
          _tag: "div",
          width: "120px",
          height: "120px",
          borderRadius: "50%",
          border: "2px solid #00ffff",
          position: "absolute",
          top: "0",
          left: "0",
        },
      }),
      draft("Ring 2", {
        durationMs: 2000,
        delayMs: 600,
        easing: easingPreset("ease-out"),
        iterationCount: "infinite",
        keyframes: [
          kf(0, { scale: 0.8, opacity: 0.6 }),
          kf(1, { scale: 2.5, opacity: 0 }),
        ],
        style: {
          _content: "",
          _tag: "div",
          width: "120px",
          height: "120px",
          borderRadius: "50%",
          border: "2px solid #ff00ff",
          position: "absolute",
          top: "0",
          left: "0",
        },
      }),
      draft("Ring 3", {
        durationMs: 2000,
        delayMs: 1200,
        easing: easingPreset("ease-out"),
        iterationCount: "infinite",
        keyframes: [
          kf(0, { scale: 0.8, opacity: 0.5 }),
          kf(1, { scale: 2.5, opacity: 0 }),
        ],
        style: {
          _content: "",
          _tag: "div",
          width: "120px",
          height: "120px",
          borderRadius: "50%",
          border: "2px solid #ffff00",
          position: "absolute",
          top: "0",
          left: "0",
        },
      }),
    ],
  };
  return neonPulseTemplate;
})();

// ---- quantumField ----
const quantumFieldTemplate: TemplateDef = (() => {
  /**
   * Quantum Field — a probabilistic particle field where points appear and
   * vanish across a dark surface, evoking quantum uncertainty. Three layered
   * particle groups pulse with different sizes and timing offsets.
   */
  const quantumFieldTemplate: TemplateDef = {
    id: "tpl-quantum-field",
    name: "Quantum Field",
    category: "emphasis",
    description:
      "Probabilistic particle field with multiple layers of points appearing and vanishing across a dark surface — evokes quantum uncertainty with staggered timing and scale.",
    tags: ["quantum", "particle", "field", "probability", "physics", "abstract", "loop"],
    build: () => [
      draft("Quantum Field Stage", {
        durationMs: 4000,
        easing: easingPreset("linear"),
        iterationCount: "infinite",
        direction: "normal",
        keyframes: [
          kf(0, { opacity: 0.9 }),
          kf(0.5, { opacity: 1 }),
          kf(1, { opacity: 0.9 }),
        ],
        style: {
          _content: "",
          _tag: "div",
          width: "360px",
          height: "240px",
          backgroundColor: "#0a0a0a",
          borderRadius: "12px",
          overflow: "hidden",
          position: "relative",
        },
      }),
      draft("Particle Layer Large", {
        durationMs: 3200,
        delayMs: 0,
        easing: easingPreset("ease-in-out"),
        iterationCount: "infinite",
        direction: "alternate",
        keyframes: [
          kf(0, { opacity: 0, scale: 0.2, translateX: "-30%", translateY: "-20%" }),
          kf(0.3, { opacity: 1, scale: 1, translateX: "10%", translateY: "5%" }),
          kf(0.7, { opacity: 0.8, scale: 1.1, translateX: "30%", translateY: "20%" }),
          kf(1, { opacity: 0, scale: 0.3, translateX: "50%", translateY: "40%" }),
        ],
        style: {
          _content: "",
          _tag: "div",
          width: "16px",
          height: "16px",
          borderRadius: "50%",
          backgroundColor: "#ffffff",
          boxShadow: "0 0 12px 2px rgba(150,180,255,0.8), 0 0 24px 4px rgba(150,180,255,0.4)",
          position: "absolute",
          top: "40%",
          left: "20%",
          filter: "blur(0.5px)",
        },
      }),
      draft("Particle Layer Medium", {
        durationMs: 2600,
        delayMs: 400,
        easing: easingPreset("ease-in-out"),
        iterationCount: "infinite",
        direction: "alternate",
        keyframes: [
          kf(0, { opacity: 0, scale: 0.2, translateX: "20%", translateY: "30%" }),
          kf(0.35, { opacity: 0.9, scale: 1, translateX: "-15%", translateY: "-10%" }),
          kf(0.75, { opacity: 0.7, scale: 1.05, translateX: "-40%", translateY: "-30%" }),
          kf(1, { opacity: 0, scale: 0.4, translateX: "-60%", translateY: "-50%" }),
        ],
        style: {
          _content: "",
          _tag: "div",
          width: "10px",
          height: "10px",
          borderRadius: "50%",
          backgroundColor: "#f0f4ff",
          boxShadow: "0 0 8px 2px rgba(120,160,255,0.7), 0 0 16px 3px rgba(120,160,255,0.3)",
          position: "absolute",
          top: "30%",
          left: "60%",
        },
      }),
      draft("Particle Layer Small", {
        durationMs: 2000,
        delayMs: 800,
        easing: easingPreset("ease-in-out"),
        iterationCount: "infinite",
        direction: "alternate",
        keyframes: [
          kf(0, { opacity: 0, scale: 0.2, translateX: "10%", translateY: "-40%" }),
          kf(0.3, { opacity: 0.8, scale: 1, translateX: "20%", translateY: "-10%" }),
          kf(0.6, { opacity: 1, scale: 1.1, translateX: "40%", translateY: "20%" }),
          kf(1, { opacity: 0, scale: 0.3, translateX: "60%", translateY: "50%" }),
        ],
        style: {
          _content: "",
          _tag: "div",
          width: "6px",
          height: "6px",
          borderRadius: "50%",
          backgroundColor: "#ffffff",
          boxShadow: "0 0 6px 1px rgba(180,200,255,0.9), 0 0 12px 2px rgba(180,200,255,0.4)",
          position: "absolute",
          top: "60%",
          left: "40%",
        },
      }),
    ],
  };
  return quantumFieldTemplate;
})();

// ---- crystalShard ----
const crystalShardTemplate: TemplateDef = (() => {
  /**
   * Crystal Shard — an entrance where a crystalline form assembles from
   * multiple shards flying in from different directions using 3D rotateX/
   * rotateY transforms with perspective. Each shard converges into place.
   */
  const crystalShardTemplate: TemplateDef = {
    id: "tpl-crystal-shard",
    name: "Crystal Shard",
    category: "entrance",
    description:
      "Crystalline entrance where multiple shard pieces fly in from different directions and assemble into a unified form using 3D rotateX/rotateY transforms with perspective depth.",
    tags: ["crystal", "shard", "assemble", "3d", "geometric", "entrance", "perspective"],
    build: () => [
      draft("Crystal Stage", {
        durationMs: 1600,
        easing: easingPreset("ease-in-out"),
        keyframes: [
          kf(0, { opacity: 0 }),
          kf(0.1, { opacity: 1 }),
          kf(1, { opacity: 1 }),
        ],
        style: {
          _content: "",
          _tag: "div",
          width: "320px",
          height: "320px",
          backgroundColor: "#0a0a0a",
          borderRadius: "12px",
          perspective: "900px",
          transformStyle: "preserve-3d",
          position: "relative",
          overflow: "hidden",
        },
      }),
      draft("Shard Top", {
        durationMs: 1200,
        delayMs: 100,
        easing: easingPreset("ease-out"),
        keyframes: [
          kf(0, { rotateX: -120, rotateY: 60, translateZ: -200, opacity: 0 }),
          kf(0.5, { rotateX: -45, rotateY: 20, translateZ: -40, opacity: 0.7 }),
          kf(1, { rotateX: 0, rotateY: 0, translateZ: 0, opacity: 1 }),
        ],
        style: {
          _content: "",
          _tag: "div",
          width: "0",
          height: "0",
          borderLeft: "70px solid transparent",
          borderRight: "70px solid transparent",
          borderBottom: "120px solid rgba(255,255,255,0.85)",
          position: "absolute",
          top: "40px",
          left: "90px",
          transformOrigin: "center bottom",
          filter: "drop-shadow(0 0 6px rgba(180,200,255,0.4))",
        },
      }),
      draft("Shard Bottom Left", {
        durationMs: 1200,
        delayMs: 250,
        easing: easingPreset("ease-out"),
        keyframes: [
          kf(0, { rotateX: 100, rotateY: -80, translateZ: -200, opacity: 0 }),
          kf(0.5, { rotateX: 30, rotateY: -25, translateZ: -40, opacity: 0.7 }),
          kf(1, { rotateX: 0, rotateY: 0, translateZ: 0, opacity: 1 }),
        ],
        style: {
          _content: "",
          _tag: "div",
          width: "0",
          height: "0",
          borderRight: "70px solid transparent",
          borderTop: "120px solid rgba(235,235,235,0.75)",
          position: "absolute",
          top: "160px",
          left: "90px",
          transformOrigin: "center top",
          filter: "drop-shadow(0 0 6px rgba(180,200,255,0.3))",
        },
      }),
      draft("Shard Bottom Right", {
        durationMs: 1200,
        delayMs: 400,
        easing: easingPreset("ease-out"),
        keyframes: [
          kf(0, { rotateX: 100, rotateY: 80, translateZ: -200, opacity: 0 }),
          kf(0.5, { rotateX: 30, rotateY: 25, translateZ: -40, opacity: 0.7 }),
          kf(1, { rotateX: 0, rotateY: 0, translateZ: 0, opacity: 1 }),
        ],
        style: {
          _content: "",
          _tag: "div",
          width: "0",
          height: "0",
          borderLeft: "70px solid transparent",
          borderTop: "120px solid rgba(245,245,245,0.8)",
          position: "absolute",
          top: "160px",
          left: "160px",
          transformOrigin: "center top",
          filter: "drop-shadow(0 0 6px rgba(180,200,255,0.3))",
        },
      }),
      draft("Shard Core", {
        durationMs: 800,
        delayMs: 700,
        easing: easingPreset("ease-out"),
        keyframes: [
          kf(0, { rotateY: 180, scale: 0.1, opacity: 0 }),
          kf(0.6, { rotateY: 30, scale: 0.8, opacity: 0.6 }),
          kf(1, { rotateY: 0, scale: 1, opacity: 1 }),
        ],
        style: {
          _content: "",
          _tag: "div",
          width: "28px",
          height: "28px",
          backgroundColor: "#ffffff",
          boxShadow: "0 0 14px 4px rgba(150,180,255,0.7), 0 0 28px 8px rgba(150,180,255,0.3)",
          position: "absolute",
          top: "146px",
          left: "146px",
          transformOrigin: "center center",
        },
      }),
    ],
  };
  return crystalShardTemplate;
})();

// ---- spectrumWave ----
const spectrumWaveTemplate: TemplateDef = (() => {
  /**
   * Spectrum Wave — a flowing wave that cycles through the full color
   * spectrum. A gradient layer shifts hues continuously while a wave
   * overlay undulates across the surface in a synchronized loop.
   */
  const spectrumWaveTemplate: TemplateDef = {
    id: "tpl-spectrum-wave",
    name: "Spectrum Wave",
    category: "emphasis",
    description:
      "Flowing wave that cycles through the full color spectrum with a continuously shifting gradient layer and an undulating wave overlay — a vibrant looping effect.",
    tags: ["spectrum", "rainbow", "color", "wave", "gradient", "loop", "vibrant"],
    build: () => [
      draft("Spectrum Stage", {
        durationMs: 5000,
        easing: easingPreset("linear"),
        iterationCount: "infinite",
        direction: "normal",
        keyframes: [
          kf(0, { opacity: 1 }),
          kf(1, { opacity: 1 }),
        ],
        style: {
          _content: "",
          _tag: "div",
          width: "360px",
          height: "200px",
          backgroundColor: "#0a0a0a",
          borderRadius: "12px",
          overflow: "hidden",
          position: "relative",
        },
      }),
      draft("Spectrum Gradient Layer", {
        durationMs: 5000,
        easing: easingPreset("linear"),
        iterationCount: "infinite",
        direction: "normal",
        keyframes: [
          kf(0, { translateX: "-50%", scaleY: 1 }),
          kf(0.25, { translateX: "-37.5%", scaleY: 1.04 }),
          kf(0.5, { translateX: "-25%", scaleY: 1 }),
          kf(0.75, { translateX: "-37.5%", scaleY: 0.96 }),
          kf(1, { translateX: "-50%", scaleY: 1 }),
        ],
        style: {
          _content: "",
          _tag: "div",
          width: "200%",
          height: "100%",
          background:
            "linear-gradient(90deg, #ff0040, #ff8c00, #ffe000, #00e676, #00b0ff, #304ffe, #aa00ff, #ff0040)",
          position: "absolute",
          top: "0",
          left: "0",
          filter: "saturate(1.1)",
        },
      }),
      draft("Wave Overlay", {
        durationMs: 4000,
        delayMs: 200,
        easing: easingPreset("ease-in-out"),
        iterationCount: "infinite",
        direction: "alternate",
        keyframes: [
          kf(0, { translateY: "0%", skewX: 0, opacity: 0.5 }),
          kf(0.5, { translateY: "-8%", skewX: -6, opacity: 0.7 }),
          kf(1, { translateY: "6%", skewX: 6, opacity: 0.5 }),
        ],
        style: {
          _content: "",
          _tag: "div",
          width: "120%",
          height: "60%",
          background:
            "linear-gradient(180deg, transparent, rgba(10,10,10,0.65), rgba(10,10,10,0.9))",
          position: "absolute",
          bottom: "-10%",
          left: "-10%",
          borderRadius: "50% 50% 0 0 / 30% 30% 0 0",
        },
      }),
    ],
  };
  return spectrumWaveTemplate;
})();

// ---- magneticField ----
const magneticFieldTemplate: TemplateDef = (() => {
  /** Magnetic Field template — particles that follow curved magnetic field lines. */
  
  
  const magneticFieldTemplate: TemplateDef = {
    id: "tpl-magnetic-field",
    name: "Magnetic Field",
    category: "emphasis",
    description:
      "Particles streaming along invisible magnetic field lines — organic, physics-driven motion with pulsing intensity and curved trajectories.",
    tags: ["magnetic", "field", "particle", "stream", "curve", "physics", "force", "loop"],
    build: () => [
      draft("Field Container", {
        durationMs: 4000,
        easing: easingPreset("linear"),
        iterationCount: "infinite",
        keyframes: [
          kf(0, { opacity: 0.8 }),
          kf(0.5, { opacity: 1 }),
          kf(1, { opacity: 0.8 }),
        ],
        style: {
          _content: "",
          _tag: "div",
          width: "400px",
          height: "300px",
          backgroundColor: "#0a0a0a",
          borderRadius: "12px",
          overflow: "hidden",
          position: "relative",
        },
      }),
      draft("Stream Left", {
        durationMs: 3000,
        easing: easingPreset("ease-in-out"),
        iterationCount: "infinite",
        direction: "alternate",
        keyframes: [
          kf(0, { translateX: 0, translateY: 0, opacity: 0.3, scale: 0.8 }),
          kf(0.5, { translateX: 120, translateY: -40, opacity: 1, scale: 1.2 }),
          kf(1, { translateX: 200, translateY: 20, opacity: 0.4, scale: 0.9 }),
        ],
        style: {
          _content: "",
          _tag: "div",
          width: "6px",
          height: "6px",
          borderRadius: "50%",
          backgroundColor: "#ffffff",
          boxShadow: "0 0 12px #ffffff, 0 0 24px rgba(255,255,255,0.4)",
          position: "absolute",
          left: "20px",
          top: "150px",
        },
      }),
      draft("Stream Center", {
        durationMs: 3500,
        delayMs: 500,
        easing: easingPreset("ease-in-out"),
        iterationCount: "infinite",
        direction: "alternate",
        keyframes: [
          kf(0, { translateX: 0, translateY: 0, opacity: 0.2, scale: 0.6 }),
          kf(0.3, { translateX: 60, translateY: -80, opacity: 0.9, scale: 1.3 }),
          kf(0.6, { translateX: 150, translateY: -20, opacity: 1, scale: 1.1 }),
          kf(1, { translateX: 250, translateY: 60, opacity: 0.3, scale: 0.7 }),
        ],
        style: {
          _content: "",
          _tag: "div",
          width: "8px",
          height: "8px",
          borderRadius: "50%",
          backgroundColor: "#e0e0e0",
          boxShadow: "0 0 16px #e0e0e0, 0 0 32px rgba(224,224,224,0.3)",
          position: "absolute",
          left: "40px",
          top: "180px",
        },
      }),
      draft("Stream Right", {
        durationMs: 2800,
        delayMs: 1000,
        easing: easingPreset("ease-in-out"),
        iterationCount: "infinite",
        direction: "alternate",
        keyframes: [
          kf(0, { translateX: 0, translateY: 0, opacity: 0.4, scale: 0.9 }),
          kf(0.5, { translateX: -80, translateY: -60, opacity: 1, scale: 1.4 }),
          kf(1, { translateX: -160, translateY: 30, opacity: 0.2, scale: 0.8 }),
        ],
        style: {
          _content: "",
          _tag: "div",
          width: "5px",
          height: "5px",
          borderRadius: "50%",
          backgroundColor: "#c0c0c0",
          boxShadow: "0 0 10px #c0c0c0, 0 0 20px rgba(192,192,192,0.3)",
          position: "absolute",
          right: "40px",
          top: "120px",
        },
      }),
      draft("Core Pulse", {
        durationMs: 2000,
        easing: easingPreset("ease-in-out"),
        iterationCount: "infinite",
        direction: "alternate",
        keyframes: [
          kf(0, { scale: 0.6, opacity: 0.5 }),
          kf(0.5, { scale: 1.5, opacity: 0.9 }),
          kf(1, { scale: 0.8, opacity: 0.4 }),
        ],
        style: {
          _content: "",
          _tag: "div",
          width: "40px",
          height: "40px",
          borderRadius: "50%",
          backgroundColor: "transparent",
          border: "2px solid #ffffff",
          boxShadow: "0 0 30px rgba(255,255,255,0.5), inset 0 0 20px rgba(255,255,255,0.2)",
          position: "absolute",
          left: "180px",
          top: "130px",
        },
      }),
    ],
  };
  return magneticFieldTemplate;
})();

// ---- tidalFlow ----
const tidalFlowTemplate: TemplateDef = (() => {
  // Tidal Flow: ocean tide waves flowing in and out in a natural rhythm
  const tidalFlowTemplate: TemplateDef = {
    id: "tpl-tidal-flow",
    name: "Tidal Flow",
    category: "transition",
    description:
      "Ocean tide waves flow in and out in a natural rhythm — an incoming wave rolls forward, a tidal surge swells at the peak, and receding foam pulls back toward the sea.",
    tags: ["transition", "tide", "ocean", "wave", "flow", "natural", "rhythm", "water"],
    build: () => [
      draft("Incoming Wave", {
        durationMs: 2600,
        easing: easingPreset("ease-in-out"),
        iterationCount: "infinite",
        direction: "alternate",
        keyframes: [
          kf(0, { translateX: 90, translateY: 24, opacity: 0.35 }),
          kf(0.5, { translateX: 0, translateY: 0, opacity: 0.85 }),
          kf(1, { translateX: -50, translateY: 14, opacity: 0.5 }),
        ],
        style: {
          _content: "",
          _tag: "div",
          width: "220px",
          height: "44px",
          borderRadius: "50%",
          background: "linear-gradient(180deg, rgba(120,180,230,0.55), rgba(40,90,160,0.85))",
          filter: "blur(4px)",
          position: "absolute",
          top: "90px",
          left: "70px",
        },
      }),
      draft("Tidal Surge", {
        durationMs: 3000,
        delayMs: 350,
        easing: easingPreset("ease-in-out"),
        iterationCount: "infinite",
        direction: "alternate",
        keyframes: [
          kf(0, { translateY: 36, scaleY: 0.7, opacity: 0.3 }),
          kf(0.5, { translateY: -12, scaleY: 1.15, opacity: 0.75 }),
          kf(1, { translateY: 22, scaleY: 0.8, opacity: 0.4 }),
        ],
        style: {
          _content: "",
          _tag: "div",
          width: "260px",
          height: "70px",
          borderRadius: "50%",
          background: "linear-gradient(180deg, rgba(80,140,210,0.6), rgba(20,60,130,0.9))",
          filter: "blur(8px)",
          position: "absolute",
          top: "70px",
          left: "50px",
        },
      }),
      draft("Receding Foam", {
        durationMs: 2200,
        delayMs: 700,
        easing: easingPreset("ease-in-out"),
        iterationCount: "infinite",
        direction: "alternate",
        keyframes: [
          kf(0, { translateX: -40, opacity: 0 }),
          kf(0.35, { translateX: 0, opacity: 0.9 }),
          kf(0.7, { translateX: 30, opacity: 0.55 }),
          kf(1, { translateX: 60, opacity: 0 }),
        ],
        style: {
          _content: "",
          _tag: "div",
          width: "200px",
          height: "14px",
          borderRadius: "50%",
          background: "linear-gradient(180deg, rgba(255,255,255,0.85), rgba(220,235,250,0.35))",
          filter: "blur(3px)",
          position: "absolute",
          top: "128px",
          left: "80px",
        },
      }),
    ],
  };
  return tidalFlowTemplate;
})();

// ---- cosmicBirth ----
const cosmicBirthTemplate: TemplateDef = (() => {
  /**
   * Cosmic Birth — a multi-stage cosmological animation that mirrors the expansion
   * of a universe from a singularity. A central point condenses, ignites, and
   * radiates outward through layered shockwaves, leaving a residual field of
   * stellar particles. Original composition that pairs a singular origin frame
   * with staggered radial propagation.
   */
  const cosmicBirthTemplate: TemplateDef = {
    id: "tpl-cosmic-birth",
    name: "Cosmic Birth",
    category: "entrance",
    description:
      "Singularity condensation, ignition flash, and radial shockwave expansion with residual stellar particles — models cosmological emergence in five layered stages.",
    tags: ["cosmic", "birth", "expansion", "shockwave", "stellar", "entrance", "abstract", "origin"],
    build: () => [
      draft("Cosmic Stage", {
        durationMs: 3600,
        easing: easingPreset("linear"),
        iterationCount: 1,
        direction: "normal",
        keyframes: [
          kf(0, { opacity: 0 }),
          kf(0.1, { opacity: 1 }),
          kf(0.9, { opacity: 1 }),
          kf(1, { opacity: 0.85 }),
        ],
        style: {
          _content: "",
          _tag: "div",
          width: "420px",
          height: "300px",
          backgroundColor: "#050507",
          borderRadius: "16px",
          overflow: "hidden",
          position: "relative",
        },
      }),
      draft("Singularity Core", {
        durationMs: 1200,
        delayMs: 0,
        easing: easingPreset("ease-in"),
        iterationCount: 1,
        direction: "normal",
        keyframes: [
          kf(0, { opacity: 0, scale: 0 }),
          kf(0.4, { opacity: 1, scale: 0.6 }),
          kf(0.8, { opacity: 1, scale: 1 }),
          kf(1, { opacity: 0.95, scale: 1.2 }),
        ],
        style: {
          _content: "",
          _tag: "div",
          width: "24px",
          height: "24px",
          borderRadius: "50%",
          backgroundColor: "#ffffff",
          boxShadow:
            "0 0 16px 4px rgba(255,255,255,0.9), 0 0 32px 8px rgba(200,220,255,0.7), 0 0 64px 16px rgba(150,180,255,0.4)",
          position: "absolute",
          top: "50%",
          left: "50%",
          transform: "translate(-50%, -50%)",
        },
      }),
      draft("Ignition Flash", {
        durationMs: 600,
        delayMs: 1100,
        easing: easingPreset("ease-out"),
        iterationCount: 1,
        direction: "normal",
        keyframes: [
          kf(0, { opacity: 0, scale: 0.8 }),
          kf(0.3, { opacity: 1, scale: 1.4 }),
          kf(1, { opacity: 0, scale: 2.2 }),
        ],
        style: {
          _content: "",
          _tag: "div",
          width: "60px",
          height: "60px",
          borderRadius: "50%",
          backgroundColor: "rgba(255,255,255,0.95)",
          boxShadow:
            "0 0 40px 12px rgba(255,255,255,0.9), 0 0 80px 24px rgba(220,230,255,0.6)",
          position: "absolute",
          top: "50%",
          left: "50%",
          transform: "translate(-50%, -50%)",
          filter: "blur(2px)",
        },
      }),
      draft("Shockwave Ring One", {
        durationMs: 1800,
        delayMs: 1200,
        easing: easingPreset("ease-out"),
        iterationCount: 1,
        direction: "normal",
        keyframes: [
          kf(0, { opacity: 0.9, scale: 0.2 }),
          kf(0.5, { opacity: 0.6, scale: 1.5 }),
          kf(1, { opacity: 0, scale: 3 }),
        ],
        style: {
          _content: "",
          _tag: "div",
          width: "80px",
          height: "80px",
          borderRadius: "50%",
          border: "2px solid rgba(180,210,255,0.8)",
          boxShadow: "0 0 24px 4px rgba(150,190,255,0.5)",
          position: "absolute",
          top: "50%",
          left: "50%",
          transform: "translate(-50%, -50%)",
        },
      }),
      draft("Shockwave Ring Two", {
        durationMs: 2200,
        delayMs: 1500,
        easing: easingPreset("ease-out"),
        iterationCount: 1,
        direction: "normal",
        keyframes: [
          kf(0, { opacity: 0.7, scale: 0.3 }),
          kf(0.5, { opacity: 0.4, scale: 2 }),
          kf(1, { opacity: 0, scale: 4 }),
        ],
        style: {
          _content: "",
          _tag: "div",
          width: "100px",
          height: "100px",
          borderRadius: "50%",
          border: "1px solid rgba(140,180,255,0.6)",
          position: "absolute",
          top: "50%",
          left: "50%",
          transform: "translate(-50%, -50%)",
        },
      }),
      draft("Stellar Field Cluster", {
        durationMs: 2400,
        delayMs: 1800,
        easing: easingPreset("ease-in-out"),
        iterationCount: 1,
        direction: "normal",
        keyframes: [
          kf(0, { opacity: 0, scale: 0.4, rotate: "0deg" }),
          kf(0.4, { opacity: 1, scale: 1, rotate: "60deg" }),
          kf(1, { opacity: 0.7, scale: 1.1, rotate: "120deg" }),
        ],
        style: {
          _content: "",
          _tag: "div",
          width: "200px",
          height: "200px",
          backgroundImage:
            "radial-gradient(circle at 20% 30%, rgba(255,255,255,0.9) 1px, transparent 2px), radial-gradient(circle at 70% 60%, rgba(200,220,255,0.8) 1px, transparent 2px), radial-gradient(circle at 40% 80%, rgba(255,255,255,0.7) 1px, transparent 2px), radial-gradient(circle at 85% 25%, rgba(180,200,255,0.8) 1px, transparent 2px), radial-gradient(circle at 15% 70%, rgba(255,255,255,0.6) 1px, transparent 2px)",
          position: "absolute",
          top: "50%",
          left: "50%",
          transform: "translate(-50%, -50%)",
        },
      }),
    ],
  };
  return cosmicBirthTemplate;
})();

// ---- photonStream ----
const photonStreamTemplate: TemplateDef = (() => {
  /**
   * Photon Stream — a directional photonic flow visualization where luminous
   * packets travel along a constrained channel, modulating intensity and trail
   * length. Three interleaved streams with offset phases create a coherent
   * data-flow narrative. Original composition for connectivity and streaming
   * contexts.
   */
  const photonStreamTemplate: TemplateDef = {
    id: "tpl-photon-stream",
    name: "Photon Stream",
    category: "emphasis",
    description:
      "Directional photonic flow with three interleaved luminous streams, modulating intensity and trail length across a constrained channel — visualizes data movement and connectivity.",
    tags: ["photon", "stream", "data", "flow", "luminous", "channel", "connectivity"],
    build: () => [
      draft("Stream Channel", {
        durationMs: 4000,
        easing: easingPreset("linear"),
        iterationCount: "infinite",
        direction: "normal",
        keyframes: [
          kf(0, { opacity: 0.9 }),
          kf(0.5, { opacity: 1 }),
          kf(1, { opacity: 0.9 }),
        ],
        style: {
          _content: "",
          _tag: "div",
          width: "420px",
          height: "120px",
          backgroundColor: "#080808",
          borderRadius: "8px",
          overflow: "hidden",
          position: "relative",
          boxShadow: "inset 0 0 24px rgba(0,0,0,0.8)",
        },
      }),
      draft("Photon Stream Alpha", {
        durationMs: 1800,
        delayMs: 0,
        easing: easingPreset("ease-in-out"),
        iterationCount: "infinite",
        direction: "normal",
        keyframes: [
          kf(0, { opacity: 0, translateX: "-30%", scaleX: 0.6 }),
          kf(0.2, { opacity: 1, translateX: "10%", scaleX: 1 }),
          kf(0.7, { opacity: 0.9, translateX: "60%", scaleX: 1.4 }),
          kf(1, { opacity: 0, translateX: "110%", scaleX: 0.8 }),
        ],
        style: {
          _content: "",
          _tag: "div",
          width: "60px",
          height: "4px",
          borderRadius: "2px",
          backgroundColor: "#ffffff",
          boxShadow:
            "0 0 12px 2px rgba(255,255,255,0.9), 0 0 24px 6px rgba(180,220,255,0.6), -8px 0 16px rgba(150,200,255,0.4)",
          position: "absolute",
          top: "30%",
          left: "0",
        },
      }),
      draft("Photon Stream Beta", {
        durationMs: 2200,
        delayMs: 600,
        easing: easingPreset("ease-in-out"),
        iterationCount: "infinite",
        direction: "normal",
        keyframes: [
          kf(0, { opacity: 0, translateX: "-30%", scaleX: 0.5 }),
          kf(0.25, { opacity: 0.9, translateX: "15%", scaleX: 1.1 }),
          kf(0.75, { opacity: 0.8, translateX: "65%", scaleX: 1.5 }),
          kf(1, { opacity: 0, translateX: "110%", scaleX: 0.7 }),
        ],
        style: {
          _content: "",
          _tag: "div",
          width: "80px",
          height: "3px",
          borderRadius: "2px",
          backgroundColor: "#e8f0ff",
          boxShadow:
            "0 0 10px 2px rgba(220,235,255,0.9), 0 0 20px 5px rgba(160,200,255,0.5), -10px 0 18px rgba(130,180,255,0.4)",
          position: "absolute",
          top: "55%",
          left: "0",
        },
      }),
      draft("Photon Stream Gamma", {
        durationMs: 1600,
        delayMs: 1200,
        easing: easingPreset("ease-in-out"),
        iterationCount: "infinite",
        direction: "normal",
        keyframes: [
          kf(0, { opacity: 0, translateX: "-30%", scaleX: 0.7 }),
          kf(0.2, { opacity: 1, translateX: "20%", scaleX: 1 }),
          kf(0.7, { opacity: 0.9, translateX: "70%", scaleX: 1.3 }),
          kf(1, { opacity: 0, translateX: "110%", scaleX: 0.9 }),
        ],
        style: {
          _content: "",
          _tag: "div",
          width: "50px",
          height: "5px",
          borderRadius: "3px",
          backgroundColor: "#ffffff",
          boxShadow:
            "0 0 14px 3px rgba(255,255,255,1), 0 0 28px 7px rgba(200,220,255,0.7), -6px 0 14px rgba(170,210,255,0.5)",
          position: "absolute",
          top: "75%",
          left: "0",
        },
      }),
      draft("Channel Pulse Gate", {
        durationMs: 3000,
        delayMs: 0,
        easing: easingPreset("ease-in-out"),
        iterationCount: "infinite",
        direction: "alternate",
        keyframes: [
          kf(0, { opacity: 0.3, scaleX: 0.8 }),
          kf(0.5, { opacity: 0.6, scaleX: 1 }),
          kf(1, { opacity: 0.3, scaleX: 0.8 }),
        ],
        style: {
          _content: "",
          _tag: "div",
          width: "20px",
          height: "100px",
          backgroundColor: "rgba(150,200,255,0.15)",
          position: "absolute",
          top: "10%",
          right: "0",
          filter: "blur(4px)",
        },
      }),
    ],
  };
  return photonStreamTemplate;
})();

// ---- magneticInk ----
const magneticInkTemplate: TemplateDef = (() => {
  /**
   * Magnetic Ink — an ink calligraphy stroke that materializes under the
   * influence of an unseen magnetic field, warping and extending with organic
   * tension before settling into a final form. The stroke opacity, length, and
   * curvature shift across three phases: attraction, extension, and rest.
   * Original composition for expressive entrances and editorial transitions.
   */
  const magneticInkTemplate: TemplateDef = {
    id: "tpl-magnetic-ink",
    name: "Magnetic Ink",
    category: "transition",
    description:
      "Ink stroke materializes under magnetic tension, warping through attraction, extension, and rest phases — organic calligraphic transition with curvature shift.",
    tags: ["ink", "magnetic", "calligraphy", "stroke", "organic", "warp", "transition", "editorial"],
    build: () => [
      draft("Ink Canvas", {
        durationMs: 2800,
        easing: easingPreset("linear"),
        iterationCount: 1,
        direction: "normal",
        keyframes: [
          kf(0, { opacity: 0 }),
          kf(0.1, { opacity: 1 }),
          kf(1, { opacity: 1 }),
        ],
        style: {
          _content: "",
          _tag: "div",
          width: "420px",
          height: "180px",
          backgroundColor: "#fafafa",
          borderRadius: "12px",
          overflow: "hidden",
          position: "relative",
        },
      }),
      draft("Ink Stroke Body", {
        durationMs: 2400,
        delayMs: 200,
        easing: easingPreset("ease-in-out"),
        iterationCount: 1,
        direction: "normal",
        keyframes: [
          kf(0, { opacity: 0, scaleX: 0, scaleY: 0.4, translateX: "-40%", rotate: "-8deg" }),
          kf(0.3, { opacity: 0.8, scaleX: 0.5, scaleY: 0.8, translateX: "-15%", rotate: "-4deg" }),
          kf(0.6, { opacity: 1, scaleX: 0.85, scaleY: 1, translateX: "10%", rotate: "2deg" }),
          kf(1, { opacity: 1, scaleX: 1, scaleY: 1, translateX: "20%", rotate: "0deg" }),
        ],
        style: {
          _content: "",
          _tag: "div",
          width: "280px",
          height: "12px",
          backgroundColor: "#0a0a0a",
          borderRadius: "6px",
          position: "absolute",
          top: "50%",
          left: "50%",
          transformOrigin: "left center",
          transform: "translate(-50%, -50%)",
          boxShadow: "0 2px 8px rgba(0,0,0,0.25)",
        },
      }),
      draft("Ink Tail Whisper", {
        durationMs: 2000,
        delayMs: 600,
        easing: easingPreset("ease-out"),
        iterationCount: 1,
        direction: "normal",
        keyframes: [
          kf(0, { opacity: 0, scaleX: 0, translateX: "-20%" }),
          kf(0.4, { opacity: 0.7, scaleX: 0.8, translateX: "10%" }),
          kf(1, { opacity: 0, scaleX: 1.2, translateX: "30%" }),
        ],
        style: {
          _content: "",
          _tag: "div",
          width: "120px",
          height: "4px",
          backgroundColor: "rgba(10,10,10,0.6)",
          borderRadius: "2px",
          position: "absolute",
          top: "52%",
          left: "20%",
          transformOrigin: "left center",
          filter: "blur(1.5px)",
        },
      }),
      draft("Magnetic Anchor Point", {
        durationMs: 1800,
        delayMs: 200,
        easing: easingPreset("ease-in-out"),
        iterationCount: 1,
        direction: "normal",
        keyframes: [
          kf(0, { opacity: 0, scale: 0 }),
          kf(0.3, { opacity: 0.9, scale: 1.4 }),
          kf(0.7, { opacity: 0.5, scale: 1 }),
          kf(1, { opacity: 0, scale: 0.6 }),
        ],
        style: {
          _content: "",
          _tag: "div",
          width: "16px",
          height: "16px",
          borderRadius: "50%",
          backgroundColor: "#0a0a0a",
          position: "absolute",
          top: "50%",
          left: "10%",
          transform: "translate(-50%, -50%)",
          boxShadow: "0 0 12px 2px rgba(0,0,0,0.4)",
        },
      }),
      draft("Ink Splatter Accent", {
        durationMs: 1200,
        delayMs: 1600,
        easing: easingPreset("ease-out"),
        iterationCount: 1,
        direction: "normal",
        keyframes: [
          kf(0, { opacity: 0, scale: 0 }),
          kf(0.5, { opacity: 0.7, scale: 1 }),
          kf(1, { opacity: 0.4, scale: 1.1 }),
        ],
        style: {
          _content: "",
          _tag: "div",
          width: "8px",
          height: "8px",
          borderRadius: "50%",
          backgroundColor: "#0a0a0a",
          position: "absolute",
          top: "40%",
          right: "25%",
          transform: "translate(-50%, -50%)",
          boxShadow:
            "6px 8px 0 -2px #0a0a0a, -4px 10px 0 -3px #0a0a0a, 10px -4px 0 -4px #0a0a0a",
        },
      }),
    ],
  };
  return magneticInkTemplate;
})();

// ---- dimensionalFold ----
const dimensionalFoldTemplate: TemplateDef = (() => {
  /**
   * Dimensional Fold — a spatial transition where a surface folds along an
   * invisible crease, collapsing one state into another through a 3D origami
   * motion. Two panels rotate on opposite axes around a central hinge, with
   * shadow modulation that reinforces the perception of depth. Original
   * composition for state transitions and view changes.
   */
  const dimensionalFoldTemplate: TemplateDef = {
    id: "tpl-dimensional-fold",
    name: "Dimensional Fold",
    category: "transition",
    description:
      "Surface folds along an invisible crease through 3D origami motion — two panels rotate on opposite axes around a central hinge with shadow modulation for state transitions.",
    tags: ["dimensional", "fold", "origami", "3d", "spatial", "transition", "state-change", "hinge"],
    build: () => [
      draft("Fold Stage", {
        durationMs: 2200,
        easing: easingPreset("linear"),
        iterationCount: 1,
        direction: "normal",
        keyframes: [
          kf(0, { opacity: 0 }),
          kf(0.1, { opacity: 1 }),
          kf(1, { opacity: 1 }),
        ],
        style: {
          _content: "",
          _tag: "div",
          width: "400px",
          height: "240px",
          backgroundColor: "#0a0a0a",
          borderRadius: "12px",
          overflow: "hidden",
          position: "relative",
          perspective: "1000px",
        },
      }),
      draft("Panel Left", {
        durationMs: 1800,
        delayMs: 200,
        easing: easingPreset("ease-in-out"),
        iterationCount: 1,
        direction: "normal",
        keyframes: [
          kf(0, { opacity: 1, rotateY: "0deg", translateX: "0%" }),
          kf(0.4, { opacity: 0.9, rotateY: "45deg", translateX: "-5%" }),
          kf(0.7, { opacity: 0.7, rotateY: "75deg", translateX: "-12%" }),
          kf(1, { opacity: 0.95, rotateY: "0deg", translateX: "0%" }),
        ],
        style: {
          _content: "",
          _tag: "div",
          width: "50%",
          height: "100%",
          backgroundColor: "linear-gradient(135deg, #1a1a1a 0%, #2a2a2a 100%)",
          background: "linear-gradient(135deg, #1a1a1a 0%, #2a2a2a 100%)",
          position: "absolute",
          top: "0",
          left: "0",
          transformOrigin: "right center",
          boxShadow: "inset -8px 0 24px rgba(0,0,0,0.6)",
        },
      }),
      draft("Panel Right", {
        durationMs: 1800,
        delayMs: 200,
        easing: easingPreset("ease-in-out"),
        iterationCount: 1,
        direction: "normal",
        keyframes: [
          kf(0, { opacity: 1, rotateY: "0deg", translateX: "0%" }),
          kf(0.4, { opacity: 0.9, rotateY: "-45deg", translateX: "5%" }),
          kf(0.7, { opacity: 0.7, rotateY: "-75deg", translateX: "12%" }),
          kf(1, { opacity: 0.95, rotateY: "0deg", translateX: "0%" }),
        ],
        style: {
          _content: "",
          _tag: "div",
          width: "50%",
          height: "100%",
          background: "linear-gradient(225deg, #1a1a1a 0%, #2a2a2a 100%)",
          position: "absolute",
          top: "0",
          right: "0",
          transformOrigin: "left center",
          boxShadow: "inset 8px 0 24px rgba(0,0,0,0.6)",
        },
      }),
      draft("Central Hinge Glow", {
        durationMs: 1400,
        delayMs: 400,
        easing: easingPreset("ease-in-out"),
        iterationCount: 1,
        direction: "normal",
        keyframes: [
          kf(0, { opacity: 0, scaleY: 0.4 }),
          kf(0.4, { opacity: 1, scaleY: 1 }),
          kf(0.8, { opacity: 0.8, scaleY: 1.2 }),
          kf(1, { opacity: 0, scaleY: 0.6 }),
        ],
        style: {
          _content: "",
          _tag: "div",
          width: "4px",
          height: "80%",
          backgroundColor: "#ffffff",
          position: "absolute",
          top: "10%",
          left: "50%",
          transform: "translateX(-50%)",
          boxShadow: "0 0 16px 4px rgba(255,255,255,0.8), 0 0 32px 8px rgba(200,220,255,0.4)",
        },
      }),
      draft("Fold Shadow Plane", {
        durationMs: 1800,
        delayMs: 200,
        easing: easingPreset("ease-in-out"),
        iterationCount: 1,
        direction: "normal",
        keyframes: [
          kf(0, { opacity: 0 }),
          kf(0.5, { opacity: 0.5 }),
          kf(1, { opacity: 0 }),
        ],
        style: {
          _content: "",
          _tag: "div",
          width: "100%",
          height: "100%",
          background: "radial-gradient(ellipse at center, rgba(0,0,0,0.6) 0%, transparent 70%)",
          position: "absolute",
          top: "0",
          left: "0",
        },
      }),
    ],
  };
  return dimensionalFoldTemplate;
})();

// ---- liquidMercury ----
const liquidMercuryTemplate: TemplateDef = (() => {
  /**
   * Liquid Mercury — a fluid metallic surface that ripples and morphs through
   * surface tension phases. Multiple blob layers with staggered border-radius
   * and scale animations create the impression of a liquid metal surface
   * responding to invisible forces. Original composition exploring organic
   * shape deformation through discrete CSS keyframes.
   */
  const liquidMercuryTemplate: TemplateDef = {
    id: "tpl-liquid-mercury",
    name: "Liquid Mercury",
    category: "emphasis",
    description:
      "Metallic fluid surface with organic morphing, surface tension ripples, and specular highlight drift — explores liquid metal aesthetics through layered blob animations.",
    tags: ["liquid", "mercury", "metallic", "morph", "organic", "fluid", "emphasis", "abstract"],
    build: () => [
      draft("Mercury Pool", {
        durationMs: 4000,
        easing: easingPreset("ease-in-out"),
        iterationCount: "infinite",
        direction: "alternate",
        keyframes: [
          kf(0, { opacity: 0.95, borderRadius: "40% 60% 55% 45% / 50% 45% 55% 50%" }),
          kf(0.25, { opacity: 1, borderRadius: "55% 45% 40% 60% / 45% 55% 50% 45%" }),
          kf(0.5, { opacity: 0.9, borderRadius: "60% 40% 60% 40% / 40% 60% 40% 60%" }),
          kf(0.75, { opacity: 1, borderRadius: "45% 55% 50% 50% / 55% 50% 45% 55%" }),
          kf(1, { opacity: 0.95, borderRadius: "50% 50% 45% 55% / 50% 55% 50% 45%" }),
        ],
        style: {
          _content: "",
          _tag: "div",
          width: "280px",
          height: "280px",
          backgroundColor: "#C0C0C0",
          borderRadius: "50%",
          position: "relative",
          overflow: "hidden",
          boxShadow: "inset -20px -20px 40px rgba(0,0,0,0.4), inset 20px 20px 40px rgba(255,255,255,0.3), 0 0 60px rgba(192,192,192,0.3)",
        },
      }),
      draft("Surface Ripple 1", {
        durationMs: 3000,
        delayMs: 0,
        easing: easingPreset("ease-out"),
        iterationCount: "infinite",
        direction: "normal",
        keyframes: [
          kf(0, { opacity: 0.8, scale: 0.3, borderRadius: "50%" }),
          kf(0.5, { opacity: 0.4, scale: 0.7, borderRadius: "45% 55% 50% 50%" }),
          kf(1, { opacity: 0, scale: 1, borderRadius: "50%" }),
        ],
        style: {
          _content: "",
          _tag: "div",
          width: "200px",
          height: "200px",
          border: "2px solid rgba(255,255,255,0.5)",
          borderRadius: "50%",
          position: "absolute",
          top: "40px",
          left: "40px",
        },
      }),
      draft("Surface Ripple 2", {
        durationMs: 3000,
        delayMs: 1000,
        easing: easingPreset("ease-out"),
        iterationCount: "infinite",
        direction: "normal",
        keyframes: [
          kf(0, { opacity: 0.6, scale: 0.2, borderRadius: "50%" }),
          kf(0.5, { opacity: 0.3, scale: 0.6, borderRadius: "55% 45% 50% 50%" }),
          kf(1, { opacity: 0, scale: 0.9, borderRadius: "50%" }),
        ],
        style: {
          _content: "",
          _tag: "div",
          width: "160px",
          height: "160px",
          border: "2px solid rgba(255,255,255,0.4)",
          borderRadius: "50%",
          position: "absolute",
          top: "60px",
          left: "60px",
        },
      }),
      draft("Specular Highlight", {
        durationMs: 5000,
        delayMs: 0,
        easing: easingPreset("ease-in-out"),
        iterationCount: "infinite",
        direction: "alternate",
        keyframes: [
          kf(0, { opacity: 0.6, translateX: -30, translateY: -30, scale: 0.8 }),
          kf(0.5, { opacity: 0.9, translateX: 20, translateY: 10, scale: 1.1 }),
          kf(1, { opacity: 0.5, translateX: 30, translateY: 25, scale: 0.7 }),
        ],
        style: {
          _content: "",
          _tag: "div",
          width: "80px",
          height: "80px",
          backgroundColor: "rgba(255,255,255,0.7)",
          borderRadius: "50%",
          filter: "blur(20px)",
          position: "absolute",
          top: "50px",
          left: "50px",
        },
      }),
      draft("Mercury Droplet", {
        durationMs: 2500,
        delayMs: 500,
        easing: easingPreset("bounce"),
        iterationCount: "infinite",
        direction: "normal",
        keyframes: [
          kf(0, { opacity: 0, scale: 0, translateY: -100 }),
          kf(0.3, { opacity: 1, scale: 0.8, translateY: -20 }),
          kf(0.6, { opacity: 1, scale: 1, translateY: 0 }),
          kf(0.8, { opacity: 1, scale: 0.9, translateY: 5 }),
          kf(1, { opacity: 0, scale: 0.3, translateY: 80 }),
        ],
        style: {
          _content: "",
          _tag: "div",
          width: "24px",
          height: "24px",
          backgroundColor: "#E8E8E8",
          borderRadius: "50% 50% 50% 50% / 60% 60% 40% 40%",
          position: "absolute",
          top: "20px",
          left: "128px",
          boxShadow: "inset -4px -4px 8px rgba(0,0,0,0.3), inset 4px 4px 8px rgba(255,255,255,0.5)",
        },
      }),
    ],
  };
  return liquidMercuryTemplate;
})();

// ---- neuralPulse ----
const neuralPulseTemplate: TemplateDef = (() => {
  /**
   * Neural Pulse — a neural network activation sequence that visualizes signal
   * propagation through interconnected nodes. Nodes light up in sequence along
   * synapse paths, with energy pulses traveling between them. Original
   * composition exploring graph-based motion choreography with staggered
   * node activation and traveling pulse particles.
   */
  const neuralPulseTemplate: TemplateDef = {
    id: "tpl-neural-pulse",
    name: "Neural Pulse",
    category: "emphasis",
    description:
      "Neural network activation with sequential node firing, synapse energy pulses, and wave propagation — visualizes graph traversal as choreographed motion across interconnected nodes.",
    tags: ["neural", "network", "pulse", "synapse", "activation", "graph", "emphasis", "abstract"],
    build: () => [
      draft("Neural Field", {
        durationMs: 5000,
        easing: easingPreset("linear"),
        iterationCount: "infinite",
        direction: "normal",
        keyframes: [
          kf(0, { opacity: 0.85 }),
          kf(0.5, { opacity: 1 }),
          kf(1, { opacity: 0.85 }),
        ],
        style: {
          _content: "",
          _tag: "div",
          width: "420px",
          height: "280px",
          backgroundColor: "#08080F",
          borderRadius: "12px",
          overflow: "hidden",
          position: "relative",
        },
      }),
      draft("Node Alpha", {
        durationMs: 1200,
        easing: easingPreset("ease-out"),
        iterationCount: "infinite",
        direction: "normal",
        keyframes: [
          kf(0, { opacity: 0.3, scale: 0.8 }),
          kf(0.15, { opacity: 1, scale: 1.3, boxShadow: "0 0 24px #00E5FF, 0 0 48px #00E5FF" }),
          kf(0.4, { opacity: 0.8, scale: 1, boxShadow: "0 0 12px #00E5FF" }),
          kf(1, { opacity: 0.3, scale: 0.8, boxShadow: "none" }),
        ],
        style: {
          _content: "",
          _tag: "div",
          width: "16px",
          height: "16px",
          backgroundColor: "#00E5FF",
          borderRadius: "50%",
          position: "absolute",
          top: "60px",
          left: "60px",
        },
      }),
      draft("Node Beta", {
        durationMs: 1200,
        delayMs: 300,
        easing: easingPreset("ease-out"),
        iterationCount: "infinite",
        direction: "normal",
        keyframes: [
          kf(0, { opacity: 0.3, scale: 0.8 }),
          kf(0.15, { opacity: 1, scale: 1.3, boxShadow: "0 0 24px #00E5FF, 0 0 48px #00E5FF" }),
          kf(0.4, { opacity: 0.8, scale: 1, boxShadow: "0 0 12px #00E5FF" }),
          kf(1, { opacity: 0.3, scale: 0.8, boxShadow: "none" }),
        ],
        style: {
          _content: "",
          _tag: "div",
          width: "16px",
          height: "16px",
          backgroundColor: "#00E5FF",
          borderRadius: "50%",
          position: "absolute",
          top: "140px",
          left: "160px",
        },
      }),
      draft("Node Gamma", {
        durationMs: 1200,
        delayMs: 600,
        easing: easingPreset("ease-out"),
        iterationCount: "infinite",
        direction: "normal",
        keyframes: [
          kf(0, { opacity: 0.3, scale: 0.8 }),
          kf(0.15, { opacity: 1, scale: 1.3, boxShadow: "0 0 24px #00E5FF, 0 0 48px #00E5FF" }),
          kf(0.4, { opacity: 0.8, scale: 1, boxShadow: "0 0 12px #00E5FF" }),
          kf(1, { opacity: 0.3, scale: 0.8, boxShadow: "none" }),
        ],
        style: {
          _content: "",
          _tag: "div",
          width: "16px",
          height: "16px",
          backgroundColor: "#00E5FF",
          borderRadius: "50%",
          position: "absolute",
          top: "80px",
          left: "280px",
        },
      }),
      draft("Node Delta", {
        durationMs: 1200,
        delayMs: 900,
        easing: easingPreset("ease-out"),
        iterationCount: "infinite",
        direction: "normal",
        keyframes: [
          kf(0, { opacity: 0.3, scale: 0.8 }),
          kf(0.15, { opacity: 1, scale: 1.3, boxShadow: "0 0 24px #00E5FF, 0 0 48px #00E5FF" }),
          kf(0.4, { opacity: 0.8, scale: 1, boxShadow: "0 0 12px #00E5FF" }),
          kf(1, { opacity: 0.3, scale: 0.8, boxShadow: "none" }),
        ],
        style: {
          _content: "",
          _tag: "div",
          width: "16px",
          height: "16px",
          backgroundColor: "#00E5FF",
          borderRadius: "50%",
          position: "absolute",
          top: "180px",
          left: "340px",
        },
      }),
      draft("Pulse Alpha-Beta", {
        durationMs: 800,
        delayMs: 100,
        easing: easingPreset("ease-in-out"),
        iterationCount: "infinite",
        direction: "normal",
        keyframes: [
          kf(0, { opacity: 0, translateX: 0, translateY: 0, scale: 0.5 }),
          kf(0.2, { opacity: 1, scale: 1 }),
          kf(0.8, { opacity: 1, scale: 1 }),
          kf(1, { opacity: 0, translateX: 100, translateY: 80, scale: 0.5 }),
        ],
        style: {
          _content: "",
          _tag: "div",
          width: "8px",
          height: "8px",
          backgroundColor: "#FFFFFF",
          borderRadius: "50%",
          boxShadow: "0 0 12px #FFFFFF, 0 0 24px #00E5FF",
          position: "absolute",
          top: "64px",
          left: "64px",
        },
      }),
      draft("Pulse Beta-Gamma", {
        durationMs: 800,
        delayMs: 400,
        easing: easingPreset("ease-in-out"),
        iterationCount: "infinite",
        direction: "normal",
        keyframes: [
          kf(0, { opacity: 0, translateX: 0, translateY: 0, scale: 0.5 }),
          kf(0.2, { opacity: 1, scale: 1 }),
          kf(0.8, { opacity: 1, scale: 1 }),
          kf(1, { opacity: 0, translateX: 120, translateY: -60, scale: 0.5 }),
        ],
        style: {
          _content: "",
          _tag: "div",
          width: "8px",
          height: "8px",
          backgroundColor: "#FFFFFF",
          borderRadius: "50%",
          boxShadow: "0 0 12px #FFFFFF, 0 0 24px #00E5FF",
          position: "absolute",
          top: "144px",
          left: "164px",
        },
      }),
      draft("Pulse Gamma-Delta", {
        durationMs: 800,
        delayMs: 700,
        easing: easingPreset("ease-in-out"),
        iterationCount: "infinite",
        direction: "normal",
        keyframes: [
          kf(0, { opacity: 0, translateX: 0, translateY: 0, scale: 0.5 }),
          kf(0.2, { opacity: 1, scale: 1 }),
          kf(0.8, { opacity: 1, scale: 1 }),
          kf(1, { opacity: 0, translateX: 60, translateY: 100, scale: 0.5 }),
        ],
        style: {
          _content: "",
          _tag: "div",
          width: "8px",
          height: "8px",
          backgroundColor: "#FFFFFF",
          borderRadius: "50%",
          boxShadow: "0 0 12px #FFFFFF, 0 0 24px #00E5FF",
          position: "absolute",
          top: "84px",
          left: "284px",
        },
      }),
    ],
  };
  return neuralPulseTemplate;
})();

// ---- auroraBorealis ----
const auroraBorealisTemplate: TemplateDef = (() => {
  /**
   * Aurora Borealis — atmospheric light curtains that flow and shift like the
   * northern lights. Multiple translucent layers with gradient backgrounds
   * undulate at different speeds and phases, creating the impression of
   * charged solar particles interacting with the atmosphere. Original
   * composition exploring layered transparency and flowing color fields.
   */
  const auroraBorealisTemplate: TemplateDef = {
    id: "tpl-aurora-borealis",
    name: "Aurora Borealis",
    category: "emphasis",
    description:
      "Atmospheric light curtains with flowing gradients, layered transparency, and organic undulation — models the aurora borealis through multiple phase-shifted translucent layers.",
    tags: ["aurora", "borealis", "northern lights", "atmospheric", "flow", "gradient", "emphasis", "nature"],
    build: () => [
      draft("Night Sky", {
        durationMs: 8000,
        easing: easingPreset("linear"),
        iterationCount: "infinite",
        direction: "normal",
        keyframes: [
          kf(0, { opacity: 1 }),
          kf(0.5, { opacity: 0.95 }),
          kf(1, { opacity: 1 }),
        ],
        style: {
          _content: "",
          _tag: "div",
          width: "420px",
          height: "260px",
          backgroundColor: "#020210",
          borderRadius: "12px",
          overflow: "hidden",
          position: "relative",
        },
      }),
      draft("Aurora Curtain Green", {
        durationMs: 6000,
        easing: easingPreset("ease-in-out"),
        iterationCount: "infinite",
        direction: "alternate",
        keyframes: [
          kf(0, { opacity: 0.5, translateX: -40, skewX: -10, scale: 1 }),
          kf(0.5, { opacity: 0.8, translateX: 20, skewX: 5, scale: 1.1 }),
          kf(1, { opacity: 0.6, translateX: 40, skewX: 10, scale: 0.95 }),
        ],
        style: {
          _content: "",
          _tag: "div",
          width: "380px",
          height: "200px",
          background: "linear-gradient(180deg, transparent 0%, rgba(0,255,136,0.6) 30%, rgba(0,200,255,0.4) 60%, transparent 100%)",
          borderRadius: "50% 50% 0 0 / 100% 100% 0 0",
          position: "absolute",
          top: "20px",
          left: "20px",
          filter: "blur(8px)",
        },
      }),
      draft("Aurora Curtain Teal", {
        durationMs: 7000,
        delayMs: 500,
        easing: easingPreset("ease-in-out"),
        iterationCount: "infinite",
        direction: "alternate",
        keyframes: [
          kf(0, { opacity: 0.4, translateX: 30, skewX: 8, scale: 0.95 }),
          kf(0.5, { opacity: 0.7, translateX: -20, skewX: -5, scale: 1.05 }),
          kf(1, { opacity: 0.5, translateX: -30, skewX: -8, scale: 1 }),
        ],
        style: {
          _content: "",
          _tag: "div",
          width: "340px",
          height: "180px",
          background: "linear-gradient(180deg, transparent 0%, rgba(0,229,200,0.5) 40%, rgba(100,255,200,0.3) 70%, transparent 100%)",
          borderRadius: "50% 50% 0 0 / 100% 100% 0 0",
          position: "absolute",
          top: "30px",
          left: "40px",
          filter: "blur(12px)",
        },
      }),
      draft("Aurora Curtain Violet", {
        durationMs: 5000,
        delayMs: 1000,
        easing: easingPreset("ease-in-out"),
        iterationCount: "infinite",
        direction: "alternate",
        keyframes: [
          kf(0, { opacity: 0.3, translateX: -20, skewX: -5, scale: 1 }),
          kf(0.5, { opacity: 0.6, translateX: 30, skewX: 10, scale: 1.1 }),
          kf(1, { opacity: 0.4, translateX: 20, skewX: 5, scale: 0.9 }),
        ],
        style: {
          _content: "",
          _tag: "div",
          width: "300px",
          height: "160px",
          background: "linear-gradient(180deg, transparent 0%, rgba(150,100,255,0.4) 35%, rgba(200,150,255,0.2) 65%, transparent 100%)",
          borderRadius: "50% 50% 0 0 / 100% 100% 0 0",
          position: "absolute",
          top: "40px",
          left: "60px",
          filter: "blur(16px)",
        },
      }),
      draft("Star Field", {
        durationMs: 4000,
        easing: easingPreset("ease-in-out"),
        iterationCount: "infinite",
        direction: "alternate",
        keyframes: [
          kf(0, { opacity: 0.6 }),
          kf(0.5, { opacity: 1 }),
          kf(1, { opacity: 0.7 }),
        ],
        style: {
          _content: "",
          _tag: "div",
          width: "420px",
          height: "260px",
          background: "radial-gradient(2px 2px at 20px 30px, #fff, transparent), radial-gradient(2px 2px at 60px 70px, #fff, transparent), radial-gradient(1px 1px at 90px 40px, #fff, transparent), radial-gradient(2px 2px at 130px 80px, #fff, transparent), radial-gradient(1px 1px at 160px 30px, #fff, transparent), radial-gradient(2px 2px at 200px 90px, #fff, transparent), radial-gradient(1px 1px at 240px 50px, #fff, transparent), radial-gradient(2px 2px at 280px 70px, #fff, transparent), radial-gradient(1px 1px at 320px 20px, #fff, transparent), radial-gradient(2px 2px at 360px 60px, #fff, transparent), radial-gradient(1px 1px at 400px 90px, #fff, transparent)",
          position: "absolute",
          top: "0",
          left: "0",
        },
      }),
      draft("Horizon Glow", {
        durationMs: 8000,
        easing: easingPreset("ease-in-out"),
        iterationCount: "infinite",
        direction: "alternate",
        keyframes: [
          kf(0, { opacity: 0.4, scaleY: 0.8 }),
          kf(0.5, { opacity: 0.7, scaleY: 1.2 }),
          kf(1, { opacity: 0.5, scaleY: 0.9 }),
        ],
        style: {
          _content: "",
          _tag: "div",
          width: "420px",
          height: "60px",
          background: "linear-gradient(180deg, transparent 0%, rgba(0,255,136,0.2) 50%, rgba(0,200,255,0.3) 100%)",
          position: "absolute",
          bottom: "0",
          left: "0",
          filter: "blur(20px)",
          transformOrigin: "bottom",
        },
      }),
    ],
  };
  return auroraBorealisTemplate;
})();

// ---- quantumEntanglement ----
const quantumEntanglementTemplate: TemplateDef = (() => {
  /** Quantum Entanglement Template — twin particles with phase-shifted correlation. */
  
  
  const quantumEntanglementTemplate: TemplateDef = {
    id: "tpl-quantum-entanglement",
    name: "Quantum Entanglement",
    category: "emphasis",
    description:
      "Twin particles with phase-shifted correlation — visualizes quantum entanglement through mirrored motion, orbital dance, and energy exchange across an invisible bond.",
    tags: ["quantum", "entanglement", "twin", "correlation", "phase", "orbit", "emphasis", "abstract"],
    build: () => [
      // Quantum field background
      draft("Quantum Field", {
        durationMs: 6000,
        easing: easingPreset("linear"),
        iterationCount: "infinite",
        direction: "normal",
        keyframes: [
          kf(0, { opacity: 0.6 }),
          kf(0.5, { opacity: 0.9 }),
          kf(1, { opacity: 0.6 }),
        ],
        style: {
          _content: "",
          _tag: "div",
          width: "420px",
          height: "240px",
          backgroundColor: "#0a0a14",
          borderRadius: "12px",
          overflow: "hidden",
          position: "relative",
        },
      }),
  
      // Bond line connecting the particles
      draft("Entanglement Bond", {
        durationMs: 6000,
        easing: easingPreset("ease-in-out"),
        iterationCount: "infinite",
        direction: "alternate",
        keyframes: [
          kf(0, { opacity: 0.2, scaleX: 1 }),
          kf(0.5, { opacity: 0.8, scaleX: 1.2 }),
          kf(1, { opacity: 0.2, scaleX: 1 }),
        ],
        style: {
          _content: "",
          _tag: "div",
          width: "300px",
          height: "2px",
          backgroundColor: "linear-gradient(90deg, transparent, #00d4ff, transparent)",
          position: "absolute",
          top: "50%",
          left: "50%",
          transform: "translate(-50%, -50%)",
          boxShadow: "0 0 20px rgba(0, 212, 255, 0.6)",
        },
      }),
  
      // Particle Alpha — left twin
      draft("Particle Alpha", {
        durationMs: 3000,
        easing: easingPreset("ease-in-out"),
        iterationCount: "infinite",
        direction: "alternate",
        keyframes: [
          kf(0, { opacity: 0.7, scale: 1, translateX: -80, translateY: 0 }),
          kf(0.25, { opacity: 1, scale: 1.3, translateX: -40, translateY: -20 }),
          kf(0.5, { opacity: 0.8, scale: 0.9, translateX: 0, translateY: 0 }),
          kf(0.75, { opacity: 1, scale: 1.3, translateX: -40, translateY: 20 }),
          kf(1, { opacity: 0.7, scale: 1, translateX: -80, translateY: 0 }),
        ],
        style: {
          _content: "",
          _tag: "div",
          width: "24px",
          height: "24px",
          backgroundColor: "#00d4ff",
          borderRadius: "50%",
          position: "absolute",
          top: "50%",
          left: "50%",
          marginLeft: "-12px",
          marginTop: "-12px",
          boxShadow: "0 0 30px rgba(0, 212, 255, 0.8), 0 0 60px rgba(0, 212, 255, 0.4)",
        },
      }),
  
      // Particle Beta — right twin (phase-shifted mirror)
      draft("Particle Beta", {
        durationMs: 3000,
        easing: easingPreset("ease-in-out"),
        iterationCount: "infinite",
        direction: "alternate",
        keyframes: [
          kf(0, { opacity: 0.7, scale: 1, translateX: 80, translateY: 0 }),
          kf(0.25, { opacity: 1, scale: 1.3, translateX: 40, translateY: 20 }),
          kf(0.5, { opacity: 0.8, scale: 0.9, translateX: 0, translateY: 0 }),
          kf(0.75, { opacity: 1, scale: 1.3, translateX: 40, translateY: -20 }),
          kf(1, { opacity: 0.7, scale: 1, translateX: 80, translateY: 0 }),
        ],
        style: {
          _content: "",
          _tag: "div",
          width: "24px",
          height: "24px",
          backgroundColor: "#ff00aa",
          borderRadius: "50%",
          position: "absolute",
          top: "50%",
          left: "50%",
          marginLeft: "-12px",
          marginTop: "-12px",
          boxShadow: "0 0 30px rgba(255, 0, 170, 0.8), 0 0 60px rgba(255, 0, 170, 0.4)",
        },
      }),
  
      // Energy ripple — pulse emanating from the center
      draft("Energy Ripple", {
        durationMs: 2000,
        easing: easingPreset("ease-out"),
        iterationCount: "infinite",
        direction: "normal",
        keyframes: [
          kf(0, { opacity: 0.8, scale: 0 }),
          kf(0.5, { opacity: 0.4, scale: 1.5 }),
          kf(1, { opacity: 0, scale: 3 }),
        ],
        style: {
          _content: "",
          _tag: "div",
          width: "40px",
          height: "40px",
          border: "2px solid rgba(0, 212, 255, 0.6)",
          borderRadius: "50%",
          position: "absolute",
          top: "50%",
          left: "50%",
          marginLeft: "-20px",
          marginTop: "-20px",
        },
      }),
    ],
  };
  return quantumEntanglementTemplate;
})();

// ---- acousticWave ----
const acousticWaveTemplate: TemplateDef = (() => {
  /** Acoustic Wave Template — sound wave visualization with frequency-based motion. */
  
  
  const acousticWaveTemplate: TemplateDef = {
    id: "tpl-acoustic-wave",
    name: "Acoustic Wave",
    category: "emphasis",
    description:
      "Sound wave visualization with frequency-based motion — vertical bars oscillate at phase-shifted intervals to form a living spectrum that breathes, pulses, and ripples like an audio waveform.",
    tags: ["acoustic", "wave", "sound", "frequency", "spectrum", "audio", "bars", "emphasis"],
    build: () => {
      const components = [
        // Background container
        draft("Spectrum Container", {
          durationMs: 4000,
          easing: easingPreset("linear"),
          iterationCount: "infinite",
          direction: "normal",
          keyframes: [
            kf(0, { opacity: 0.9 }),
            kf(0.5, { opacity: 1 }),
            kf(1, { opacity: 0.9 }),
          ],
          style: {
            _content: "",
            _tag: "div",
            width: "420px",
            height: "200px",
            backgroundColor: "#080808",
            borderRadius: "12px",
            overflow: "hidden",
            position: "relative",
            display: "flex",
            alignItems: "center",
            justifyContent: "space-around",
            padding: "0 20px",
          },
        }),
      ];
  
      // Generate 12 frequency bars with phase-shifted oscillation
      const barCount = 12;
      for (let i = 0; i < barCount; i++) {
        const phaseOffset = (i / barCount) * 0.5; // Phase shift across bars
        const amplitude = 40 + Math.sin(i * 0.5) * 30; // Varying amplitude
        const isCenter = i >= 4 && i <= 7; // Center bars are taller (bass frequencies)
  
        const maxHeight = isCenter ? 80 + amplitude : 50 + amplitude;
        const minHeight = 10;
  
        components.push(
          draft(`Frequency Bar ${i + 1}`, {
            durationMs: 800,
            easing: easingPreset("ease-in-out"),
            iterationCount: "infinite",
            direction: "alternate",
            delayMs: Math.round(phaseOffset * 800),
            keyframes: [
              kf(0, { scaleY: 0.2, opacity: 0.5 }),
              kf(0.5, { scaleY: 1, opacity: 1 }),
              kf(1, { scaleY: 0.3, opacity: 0.7 }),
            ],
            style: {
              _content: "",
              _tag: "div",
              width: "16px",
              height: `${maxHeight}px`,
              backgroundColor: isCenter ? "#ffffff" : "#a0a0a0",
              borderRadius: "4px",
              transformOrigin: "center",
              minHeight: `${minHeight}px`,
              boxShadow: isCenter ? "0 0 12px rgba(255, 255, 255, 0.4)" : "none",
            },
          }),
        );
      }
  
      // Wave overlay — a sinusoidal pulse that travels across the bars
      components.push(
        draft("Wave Pulse", {
          durationMs: 3000,
          easing: easingPreset("linear"),
          iterationCount: "infinite",
          direction: "normal",
          keyframes: [
            kf(0, { opacity: 0, translateX: -200 }),
            kf(0.2, { opacity: 0.4 }),
            kf(0.5, { opacity: 0.6, translateX: 0 }),
            kf(0.8, { opacity: 0.4 }),
            kf(1, { opacity: 0, translateX: 200 }),
          ],
          style: {
            _content: "",
            _tag: "div",
            width: "80px",
            height: "100%",
            background: "linear-gradient(90deg, transparent, rgba(255,255,255,0.15), transparent)",
            position: "absolute",
            top: "0",
            left: "50%",
            marginLeft: "-40px",
            pointerEvents: "none",
          },
        }),
      );
  
      return components;
    },
  };
  return acousticWaveTemplate;
})();

// ---- crystallineGrowth ----
const crystallineGrowthTemplate: TemplateDef = (() => {
  /** Crystalline Growth Template — branching crystal formation pattern. */
  
  
  const crystallineGrowthTemplate: TemplateDef = {
    id: "tpl-crystalline-growth",
    name: "Crystalline Growth",
    category: "emphasis",
    description:
      "Branching crystal formation with geometric growth, light refraction, and lattice shimmer — visualizes the mathematics of crystal growth as choreographed animation across a temporal composition.",
    tags: ["crystal", "growth", "geometric", "branching", "lattice", "refraction", "emphasis", "abstract"],
    build: () => [
      // Dark geological background
      draft("Geological Bed", {
        durationMs: 6000,
        easing: easingPreset("linear"),
        iterationCount: "infinite",
        direction: "normal",
        keyframes: [
          kf(0, { opacity: 0.85 }),
          kf(0.5, { opacity: 1 }),
          kf(1, { opacity: 0.85 }),
        ],
        style: {
          _content: "",
          _tag: "div",
          width: "420px",
          height: "280px",
          backgroundColor: "#0d0d12",
          borderRadius: "12px",
          overflow: "hidden",
          position: "relative",
        },
      }),
  
      // Central seed crystal — the origin point
      draft("Seed Crystal", {
        durationMs: 2000,
        easing: easingPreset("ease-out"),
        iterationCount: "infinite",
        direction: "normal",
        keyframes: [
          kf(0, { opacity: 0, scale: 0, rotate: 0 }),
          kf(0.3, { opacity: 1, scale: 1, rotate: 30 }),
          kf(0.7, { opacity: 0.9, scale: 1.1, rotate: 45 }),
          kf(1, { opacity: 0.7, scale: 1, rotate: 60 }),
        ],
        style: {
          _content: "",
          _tag: "div",
          width: "40px",
          height: "40px",
          backgroundColor: "rgba(180, 220, 255, 0.9)",
          clipPath: "polygon(50% 0%, 100% 50%, 50% 100%, 0% 50%)",
          position: "absolute",
          top: "50%",
          left: "50%",
          marginLeft: "-20px",
          marginTop: "-20px",
          boxShadow: "0 0 40px rgba(180, 220, 255, 0.6)",
        },
      }),
  
      // Branch crystal 1 — upper right
      draft("Branch Alpha", {
        durationMs: 3000,
        easing: easingPreset("ease-out"),
        iterationCount: "infinite",
        direction: "normal",
        delayMs: 200,
        keyframes: [
          kf(0, { opacity: 0, scale: 0, translateX: 0, translateY: 0, rotate: 45 }),
          kf(0.4, { opacity: 1, scale: 1, translateX: 60, translateY: -60, rotate: 45 }),
          kf(0.8, { opacity: 0.8, scale: 1.2, translateX: 80, translateY: -80, rotate: 45 }),
          kf(1, { opacity: 0, scale: 1.3, translateX: 100, translateY: -100, rotate: 45 }),
        ],
        style: {
          _content: "",
          _tag: "div",
          width: "30px",
          height: "30px",
          backgroundColor: "rgba(200, 230, 255, 0.8)",
          clipPath: "polygon(50% 0%, 100% 50%, 50% 100%, 0% 50%)",
          position: "absolute",
          top: "50%",
          left: "50%",
          marginLeft: "-15px",
          marginTop: "-15px",
          boxShadow: "0 0 20px rgba(200, 230, 255, 0.5)",
        },
      }),
  
      // Branch crystal 2 — lower left
      draft("Branch Beta", {
        durationMs: 3000,
        easing: easingPreset("ease-out"),
        iterationCount: "infinite",
        direction: "normal",
        delayMs: 400,
        keyframes: [
          kf(0, { opacity: 0, scale: 0, translateX: 0, translateY: 0, rotate: -45 }),
          kf(0.4, { opacity: 1, scale: 1, translateX: -60, translateY: 60, rotate: -45 }),
          kf(0.8, { opacity: 0.8, scale: 1.2, translateX: -80, translateY: 80, rotate: -45 }),
          kf(1, { opacity: 0, scale: 1.3, translateX: -100, translateY: 100, rotate: -45 }),
        ],
        style: {
          _content: "",
          _tag: "div",
          width: "30px",
          height: "30px",
          backgroundColor: "rgba(200, 230, 255, 0.8)",
          clipPath: "polygon(50% 0%, 100% 50%, 50% 100%, 0% 50%)",
          position: "absolute",
          top: "50%",
          left: "50%",
          marginLeft: "-15px",
          marginTop: "-15px",
          boxShadow: "0 0 20px rgba(200, 230, 255, 0.5)",
        },
      }),
  
      // Branch crystal 3 — upper left
      draft("Branch Gamma", {
        durationMs: 3000,
        easing: easingPreset("ease-out"),
        iterationCount: "infinite",
        direction: "normal",
        delayMs: 600,
        keyframes: [
          kf(0, { opacity: 0, scale: 0, translateX: 0, translateY: 0, rotate: -45 }),
          kf(0.4, { opacity: 1, scale: 1, translateX: -60, translateY: -60, rotate: -45 }),
          kf(0.8, { opacity: 0.8, scale: 1.2, translateX: -80, translateY: -80, rotate: -45 }),
          kf(1, { opacity: 0, scale: 1.3, translateX: -100, translateY: -100, rotate: -45 }),
        ],
        style: {
          _content: "",
          _tag: "div",
          width: "30px",
          height: "30px",
          backgroundColor: "rgba(180, 220, 255, 0.7)",
          clipPath: "polygon(50% 0%, 100% 50%, 50% 100%, 0% 50%)",
          position: "absolute",
          top: "50%",
          left: "50%",
          marginLeft: "-15px",
          marginTop: "-15px",
          boxShadow: "0 0 20px rgba(180, 220, 255, 0.4)",
        },
      }),
  
      // Branch crystal 4 — lower right
      draft("Branch Delta", {
        durationMs: 3000,
        easing: easingPreset("ease-out"),
        iterationCount: "infinite",
        direction: "normal",
        delayMs: 800,
        keyframes: [
          kf(0, { opacity: 0, scale: 0, translateX: 0, translateY: 0, rotate: 45 }),
          kf(0.4, { opacity: 1, scale: 1, translateX: 60, translateY: 60, rotate: 45 }),
          kf(0.8, { opacity: 0.8, scale: 1.2, translateX: 80, translateY: 80, rotate: 45 }),
          kf(1, { opacity: 0, scale: 1.3, translateX: 100, translateY: 100, rotate: 45 }),
        ],
        style: {
          _content: "",
          _tag: "div",
          width: "30px",
          height: "30px",
          backgroundColor: "rgba(180, 220, 255, 0.7)",
          clipPath: "polygon(50% 0%, 100% 50%, 50% 100%, 0% 50%)",
          position: "absolute",
          top: "50%",
          left: "50%",
          marginLeft: "-15px",
          marginTop: "-15px",
          boxShadow: "0 0 20px rgba(180, 220, 255, 0.4)",
        },
      }),
  
      // Lattice shimmer — periodic light refraction across the formation
      draft("Lattice Shimmer", {
        durationMs: 4000,
        easing: easingPreset("ease-in-out"),
        iterationCount: "infinite",
        direction: "alternate",
        keyframes: [
          kf(0, { opacity: 0, scale: 0.5 }),
          kf(0.5, { opacity: 0.3, scale: 1.5 }),
          kf(1, { opacity: 0, scale: 2.5 }),
        ],
        style: {
          _content: "",
          _tag: "div",
          width: "100px",
          height: "100px",
          background: "radial-gradient(circle, rgba(255,255,255,0.4) 0%, transparent 70%)",
          borderRadius: "50%",
          position: "absolute",
          top: "50%",
          left: "50%",
          marginLeft: "-50px",
          marginTop: "-50px",
          pointerEvents: "none",
        },
      }),
    ],
  };
  return crystallineGrowthTemplate;
})();

// ---- inkBleed ----
const inkBleedTemplate: TemplateDef = (() => {
  /**
   * Ink Bleed — a dark ink drop that spreads, blurs, and resolves into the
   * target element. The entrance has three coordinated layers: a faint halo
   * that fades in first, the ink body that scales up while a heavy blur
   * clears to sharp, and a settling scale pulse that gives the reveal a
   * physical ink-meeting-paper weight. Pure opacity alone would feel cheap;
   * the blur+scale coupling is what makes it read as ink.
   */
  const inkBleedTemplate: TemplateDef = {
    id: "tpl-ink-bleed",
    name: "Ink Bleed",
    category: "emphasis",
    description: "Dark ink drop spreads, blurs, and resolves into the target — a weighted reveal with paper-meets-ink physicality.",
    tags: ["ink", "bleed", "blur", "scale", "reveal", "entrance", "weighted", "organic"],
    build: () => [
      // Halo — the faint outer bleed that arrives first.
      draft("Ink Halo", {
        durationMs: 1100,
        delayMs: 0,
        easing: easingPreset("ease-out"),
        iterationCount: 1,
        direction: "normal",
        fillMode: "forwards",
        keyframes: [
          kf(0, { opacity: 0, scale: 0.4 }),
          kf(0.35, { opacity: 0.5, scale: 1.15 }),
          kf(1, { opacity: 0, scale: 1.6 }),
        ],
        style: {
          _content: "",
          _tag: "div",
          width: "240px",
          height: "240px",
          borderRadius: "50%",
          background: "radial-gradient(circle, rgba(20,20,25,0.35) 0%, rgba(20,20,25,0) 70%)",
          filter: "blur(14px)",
          position: "absolute",
          top: "0",
          left: "0",
        },
      }),
      // Ink body — the main layer that scales up while blur clears.
      draft("Ink Body", {
        durationMs: 900,
        delayMs: 120,
        easing: easingPreset("ease-out"),
        iterationCount: 1,
        direction: "normal",
        fillMode: "forwards",
        keyframes: [
          kf(0, { opacity: 0, scale: 0.6, rotate: -4 }),
          kf(0.45, { opacity: 0.85, scale: 1.08, rotate: 0 }),
          kf(1, { opacity: 1, scale: 1, rotate: 0 }),
        ],
        style: {
          _content: "Ink",
          _tag: "div",
          width: "200px",
          height: "200px",
          borderRadius: "18px",
          backgroundColor: "#0a0a0a",
          color: "#fafafa",
          display: "flex",
          alignItems: "center",
          justifyContent: "center",
          fontFamily: "ui-serif, Georgia, serif",
          fontSize: "32px",
          letterSpacing: "0.02em",
          position: "relative",
        },
      }),
      // Settle pulse — a tiny scale oscillation that gives the ink its weight.
      draft("Ink Settle", {
        durationMs: 500,
        delayMs: 1020,
        easing: easingPreset("smooth"),
        iterationCount: 1,
        direction: "normal",
        fillMode: "forwards",
        keyframes: [
          kf(0, { scale: 1 }),
          kf(0.5, { scale: 1.02 }),
          kf(1, { scale: 1 }),
        ],
        style: {
          _content: "",
          _tag: "div",
          width: "200px",
          height: "200px",
          borderRadius: "18px",
          border: "1px solid rgba(10,10,10,0.08)",
          position: "absolute",
          top: "0",
          left: "0",
          pointerEvents: "none",
        },
      }),
    ],
  };
  return inkBleedTemplate;
})();

// ---- shatterReveal ----
const shatterRevealTemplate: TemplateDef = (() => {
  /**
   * Shatter Reveal — an exit effect where the layer breaks into four shards
   * that fly outward along divergent vectors while fading and rotating. Each
   * shard uses the same source visual (a colored panel) clipped to a quadrant
   * so the viewer reads it as one piece fracturing apart, not four
   * independent boxes. The shards accelerate outward with a snappy ease-out
   * and a small gravity-like downward drift on the lower pair gives the
   * break a physical weight.
   */
  const shatterRevealTemplate: TemplateDef = {
    id: "tpl-shatter-reveal",
    name: "Shatter Reveal",
    category: "exit",
    description: "Layer fractures into four shards that fly outward along divergent vectors with rotation and fade — a physical, destructive exit.",
    tags: ["shatter", "break", "exit", "fracture", "shard", "destructive", "outward"],
    build: () => [
      // Top-left shard — flies up-left, rotates counter-clockwise.
      draft("Shard TL", {
        durationMs: 700,
        delayMs: 0,
        easing: easingPreset("ease-out"),
        iterationCount: 1,
        direction: "normal",
        fillMode: "forwards",
        keyframes: [
          kf(0, { opacity: 1, translateX: 0, translateY: 0, rotate: 0 }),
          kf(1, { opacity: 0, translateX: -120, translateY: -90, rotate: -28 }),
        ],
        style: {
          _content: "",
          _tag: "div",
          width: "100px",
          height: "100px",
          backgroundColor: "#0a0a0a",
          position: "absolute",
          top: "0",
          left: "0",
          clipPath: "polygon(0 0, 100% 0, 100% 100%, 0 100%)",
        },
      }),
      // Top-right shard — flies up-right, rotates clockwise.
      draft("Shard TR", {
        durationMs: 700,
        delayMs: 0,
        easing: easingPreset("ease-out"),
        iterationCount: 1,
        direction: "normal",
        fillMode: "forwards",
        keyframes: [
          kf(0, { opacity: 1, translateX: 0, translateY: 0, rotate: 0 }),
          kf(1, { opacity: 0, translateX: 120, translateY: -90, rotate: 24 }),
        ],
        style: {
          _content: "",
          _tag: "div",
          width: "100px",
          height: "100px",
          backgroundColor: "#0a0a0a",
          position: "absolute",
          top: "0",
          left: "100px",
          clipPath: "polygon(0 0, 100% 0, 100% 100%, 0 100%)",
        },
      }),
      // Bottom-left shard — flies down-left with gravity drift.
      draft("Shard BL", {
        durationMs: 750,
        delayMs: 0,
        easing: easingPreset("ease-in-out"),
        iterationCount: 1,
        direction: "normal",
        fillMode: "forwards",
        keyframes: [
          kf(0, { opacity: 1, translateX: 0, translateY: 0, rotate: 0 }),
          kf(1, { opacity: 0, translateX: -110, translateY: 120, rotate: -18 }),
        ],
        style: {
          _content: "",
          _tag: "div",
          width: "100px",
          height: "100px",
          backgroundColor: "#0a0a0a",
          position: "absolute",
          top: "100px",
          left: "0",
          clipPath: "polygon(0 0, 100% 0, 100% 100%, 0 100%)",
        },
      }),
      // Bottom-right shard — flies down-right with gravity drift.
      draft("Shard BR", {
        durationMs: 750,
        delayMs: 0,
        easing: easingPreset("ease-in-out"),
        iterationCount: 1,
        direction: "normal",
        fillMode: "forwards",
        keyframes: [
          kf(0, { opacity: 1, translateX: 0, translateY: 0, rotate: 0 }),
          kf(1, { opacity: 0, translateX: 110, translateY: 120, rotate: 22 }),
        ],
        style: {
          _content: "",
          _tag: "div",
          width: "100px",
          height: "100px",
          backgroundColor: "#0a0a0a",
          position: "absolute",
          top: "100px",
          left: "100px",
          clipPath: "polygon(0 0, 100% 0, 100% 100%, 0 100%)",
        },
      }),
    ],
  };
  return shatterRevealTemplate;
})();

// ---- neonTrace ----
const neonTraceTemplate: TemplateDef = (() => {
  /**
   * Neon Trace — a neon line that draws itself on, then a soft glow pulse
   * settles around it. The draw-on is achieved by translating a thin mask
   * across the line's length so the stroke appears to be traced from
   * left to right; the glow pulse layer underneath fades in as the trace
   * completes so the line "ignites" once drawn. The third layer is the
   * finished neon line itself, which carries a steady text-shadow-style
   * bloom. Used for emphasis: underlines, accent rules, signature strokes.
   */
  const neonTraceTemplate: TemplateDef = {
    id: "tpl-neon-trace",
    name: "Neon Trace",
    category: "emphasis",
    description: "Neon line draws itself on left-to-right, then a soft glow ignites around the finished stroke — a signature emphasis reveal.",
    tags: ["neon", "trace", "draw", "line", "glow", "emphasis", "underline", "stroke"],
    build: () => [
      // Underlying glow layer — fades in as the trace completes.
      draft("Neon Glow", {
        durationMs: 900,
        delayMs: 350,
        easing: easingPreset("ease-out"),
        iterationCount: 1,
        direction: "normal",
        fillMode: "forwards",
        keyframes: [
          kf(0, { opacity: 0, scale: 0.9 }),
          kf(0.6, { opacity: 0.7, scale: 1.05 }),
          kf(1, { opacity: 0.5, scale: 1 }),
        ],
        style: {
          _content: "",
          _tag: "div",
          width: "320px",
          height: "6px",
          borderRadius: "3px",
          backgroundColor: "#7df9ff",
          filter: "blur(10px)",
          position: "absolute",
          top: "20px",
          left: "0",
        },
      }),
      // The neon line itself — clipped by a translateX mask that draws it on.
      draft("Neon Line", {
        durationMs: 600,
        delayMs: 0,
        easing: easingPreset("ease-in-out"),
        iterationCount: 1,
        direction: "normal",
        fillMode: "forwards",
        keyframes: [
          kf(0, { opacity: 1, translateX: -320 }),
          kf(1, { opacity: 1, translateX: 0 }),
        ],
        style: {
          _content: "",
          _tag: "div",
          width: "320px",
          height: "3px",
          borderRadius: "2px",
          backgroundColor: "#eafdff",
          boxShadow: "0 0 8px #7df9ff, 0 0 16px #7df9ff",
          position: "absolute",
          top: "21px",
          left: "0",
          overflow: "hidden",
        },
      }),
      // Settle pulse — a brief brightness flash once the trace completes.
      draft("Neon Ignite", {
        durationMs: 400,
        delayMs: 600,
        easing: easingPreset("ease-out"),
        iterationCount: 1,
        direction: "normal",
        fillMode: "forwards",
        keyframes: [
          kf(0, { opacity: 0, scale: 1 }),
          kf(0.4, { opacity: 0.9, scale: 1.1 }),
          kf(1, { opacity: 0, scale: 1.2 }),
        ],
        style: {
          _content: "",
          _tag: "div",
          width: "320px",
          height: "10px",
          borderRadius: "5px",
          backgroundColor: "#ffffff",
          filter: "blur(6px)",
          position: "absolute",
          top: "18px",
          left: "0",
          pointerEvents: "none",
        },
      }),
    ],
  };
  return neonTraceTemplate;
})();

// ---- kenBurns ----
const kenBurnsTemplate: TemplateDef = (() => {
  /**
   * Ken Burns — a slow cinematic pan-and-zoom. Combines a gentle scale ramp with
   * a continuous translate drift so a still surface feels alive, evoking the
   * classic documentary dolly. Useful for hero imagery and detail establishes.
   */
  const kenBurnsTemplate: TemplateDef = {
    id: "tpl-ken-burns",
    name: "Ken Burns",
    category: "emphasis",
    description: "A slow cinematic pan-and-zoom — scale ramps while the surface drifts, breathing life into still imagery.",
    tags: ["scale", "pan", "zoom", "cinematic", "drift", "translate"],
    build: () => [
      draft("Cinematic Frame", {
        durationMs: 2400,
        easing: easingPreset("smooth"),
        keyframes: [
          kf(0, { scale: 1, translateX: "0%", opacity: 0.9 }),
          kf(0.35, { scale: 1.08, translateX: "2%", opacity: 1 }),
          kf(0.7, { scale: 1.16, translateX: "-1.5%", opacity: 1 }),
          kf(1, { scale: 1.24, translateX: "0%", opacity: 1 }),
        ],
        style: {
          width: "220px",
          height: "150px",
          borderRadius: "10px",
          backgroundColor: "#1a1a1a",
          border: "1px solid #2e2e2e",
          overflow: "hidden",
        },
      }),
    ],
  };
  return kenBurnsTemplate;
})();

// ---- anticipation ----
const anticipationTemplate: TemplateDef = (() => {
  /**
   * Anticipation — the classic animation principle of a forward recoil before
   * the main jump. The surface draws back slightly, then springs into place with
   * a weighted overshoot, so the primary motion reads as grounded and deliberate
   * rather than abruptly appearing. Ideal for buttons, chips and list items.
   */
  const anticipationTemplate: TemplateDef = {
    id: "tpl-anticipation",
    name: "Anticipation",
    category: "entrance",
    description: "A deliberate recoil before a springy jump-in — the anticipation principle that makes entrances feel weighted and intentional.",
    tags: ["anticipation", "recoil", "spring", "entrance", "weighted", "micro"],
    build: () => [
      draft("Anticipated Chip", {
        durationMs: 850,
        easing: easingSpring(160, 14, 1),
        keyframes: [
          kf(0, { scale: 1, translateY: "0%", opacity: 0 }),
          kf(0.28, { scale: 0.86, translateY: "0%", opacity: 1 }),
          kf(0.5, { scale: 1.12, translateY: "-12%", opacity: 1 }),
          kf(0.72, { scale: 0.97, translateY: "0%", opacity: 1 }),
          kf(1, { scale: 1, translateY: "0%", opacity: 1 }),
        ],
        style: {
          _content: "Go",
          width: 120,
          height: 120,
          borderRadius: "50%",
          backgroundColor: "#8b5cf6",
          display: "flex",
          alignItems: "center",
          justifyContent: "center",
          fontSize: 22,
          fontWeight: 700,
          color: "#ffffff",
          boxShadow: "0 12px 34px rgba(139,92,246,0.4)",
        },
      }),
    ],
  };
  return anticipationTemplate;
})();

// ---- float ----
const floatTemplate: TemplateDef = (() => {
  // A perpetual levitating idle motion: the surface bobs gently on a vertical
  // axis while a soft ground shadow shrinks and grows in sync, giving the
  // element a weightless, breathable presence without any user interaction.
  const floatTemplate: TemplateDef = {
    id: "tpl-float",
    name: "Float",
    category: "load",
    description: "Weightless levitation — a gentle vertical bob paired with a breathing ground shadow, so an idle element feels suspended and alive.",
    tags: ["float", "levitate", "bob", "idle", "suspended", "hover", "shadow", "weightless"],
    build: () => [
      draft("Floating Body", {
        durationMs: 3200,
        easing: easingPreset("smooth"),
        iterationCount: "infinite",
        direction: "alternate",
        keyframes: [
          kf(0, { translateY: "0%" }),
          kf(0.5, { translateY: "-18%" }),
          kf(1, { translateY: "0%" }),
        ],
        style: {
          _content: "",
          _tag: "div",
          width: "120px",
          height: "120px",
          borderRadius: "50%",
          background: "radial-gradient(circle at 35% 30%, rgba(255,255,255,0.95) 0%, rgba(180,200,255,0.7) 45%, rgba(120,150,255,0.4) 100%)",
          boxShadow: "0 12px 28px rgba(90,120,255,0.35)",
        },
      }),
      draft("Ground Shadow", {
        durationMs: 3200,
        easing: easingPreset("smooth"),
        iterationCount: "infinite",
        direction: "alternate",
        keyframes: [
          kf(0, { scale: 1, opacity: 0.55 }),
          kf(0.5, { scale: 0.7, opacity: 0.3 }),
          kf(1, { scale: 1, opacity: 0.55 }),
        ],
        style: {
          _content: "",
          _tag: "div",
          width: "90px",
          height: "18px",
          borderRadius: "50%",
          background: "radial-gradient(ellipse, rgba(0,0,0,0.35) 0%, transparent 70%)",
          position: "absolute",
          bottom: "-28px",
          left: "15px",
        },
      }),
    ],
  };
  return floatTemplate;
})();

// ---- successCheckmark ----
const successCheckmarkTemplate: TemplateDef = (() => {
  /**
   * Success checkmark — a circular badge that pops in with a spring-like scale,
   * followed by a checkmark stroke that draws itself via clipPath reveal.
   * Used for confirmation states, form completion, and achievement unlocks.
   */
  const successCheckmarkTemplate: TemplateDef = {
    id: "tpl-success-checkmark",
    name: "Success Checkmark",
    category: "emphasis",
    description: "A confirmation badge with a self-drawing checkmark stroke for success states.",
    tags: ["success", "checkmark", "confirm", "badge", "emphasis"],
    build: () => [
      draft("Success Badge", {
        durationMs: 600,
        easing: easingPreset("back"),
        iterationCount: 1,
        fillMode: "forwards",
        keyframes: [
          kf(0, { scale: 0, opacity: "0" }),
          kf(0.6, { scale: 1.15, opacity: "1" }),
          kf(1, { scale: 1 }),
        ],
        style: {
          _content: "",
          width: 72,
          height: 72,
          borderRadius: "50%",
          backgroundColor: "#22c55e",
          display: "flex",
          alignItems: "center",
          justifyContent: "center",
          boxShadow: "0 12px 32px rgba(34,197,94,0.35)",
        },
      }),
      draft("Checkmark Stroke", {
        durationMs: 450,
        delayMs: 250,
        easing: easingPreset("ease-out"),
        iterationCount: 1,
        fillMode: "forwards",
        keyframes: [
          kf(0, { clipPath: "inset(0 100% 0 0)" }),
          kf(1, { clipPath: "inset(0 0 0 0)" }),
        ],
        style: {
          _content: "\u2713",
          fontSize: 40,
          fontWeight: 800,
          color: "#ffffff",
          lineHeight: 1,
          width: 72,
          height: 72,
          display: "flex",
          alignItems: "center",
          justifyContent: "center",
        },
      }),
    ],
  };
  return successCheckmarkTemplate;
})();

// ---- errorShake ----
const errorShakeTemplate: TemplateDef = (() => {
  /**
   * Error shake — a horizontal jitter that signals a validation error or
   * rejected action. Uses six alternating offsets so the element feels like
   * it is rattling, then settles. Pairs with a brief red border flash.
   */
  const errorShakeTemplate: TemplateDef = {
    id: "tpl-error-shake",
    name: "Error Shake",
    category: "emphasis",
    description: "Horizontal rattle for form validation errors and rejected actions.",
    tags: ["error", "shake", "validation", "warning", "emphasis"],
    build: () => [
      draft("Shaking Field", {
        durationMs: 500,
        easing: easingPreset("linear"),
        iterationCount: 1,
        fillMode: "forwards",
        keyframes: [
          kf(0, { translateX: 0 }),
          kf(0.15, { translateX: -10 }),
          kf(0.3, { translateX: 9 }),
          kf(0.45, { translateX: -7 }),
          kf(0.6, { translateX: 5 }),
          kf(0.75, { translateX: -3 }),
          kf(1, { translateX: 0 }),
        ],
        style: {
          _content: "Invalid input",
          fontSize: 14,
          fontWeight: 500,
          color: "#f4f6fb",
          backgroundColor: "#1a1d24",
          border: "1px solid #3a3f4b",
          borderRadius: 8,
          padding: "10px 14px",
          width: 200,
        },
      }),
      draft("Error Hint", {
        durationMs: 300,
        delayMs: 350,
        easing: easingPreset("ease-out"),
        iterationCount: 1,
        fillMode: "forwards",
        keyframes: [
          kf(0, { opacity: "0", translateY: -4 }),
          kf(1, { opacity: "0.85", translateY: 0 }),
        ],
        style: {
          _content: "Please check the field above",
          fontSize: 12,
          fontWeight: 400,
          color: "#8b92a8",
          marginTop: 6,
        },
      }),
    ],
  };
  return errorShakeTemplate;
})();

// ---- barGrow ----
const barGrowTemplate: TemplateDef = (() => {
  /**
   * Bar grow — a vertical chart bar that rises from the baseline to its full
   * height via scaleY, with transform-origin pinned to the bottom. Three bars
   * are staggered so the chart reads as a sequence. Used in dashboards and
   * analytics views for data entrance.
   */
  const barGrowTemplate: TemplateDef = {
    id: "tpl-bar-grow",
    name: "Bar Grow",
    category: "load",
    description: "Staggered vertical bar chart entrance with bottom-anchored scale growth.",
    tags: ["chart", "bar", "data", "dashboard", "load"],
    build: () => [
      draft("Bar A", {
        durationMs: 700,
        delayMs: 0,
        easing: easingPreset("ease-out"),
        iterationCount: 1,
        fillMode: "forwards",
        keyframes: [
          kf(0, { scaleY: 0, opacity: "0" }),
          kf(1, { scaleY: 1, opacity: "1" }),
        ],
        style: {
          _content: "",
          width: 36,
          height: 120,
          backgroundColor: "#6366f1",
          borderRadius: "6px 6px 0 0",
          transformOrigin: "bottom",
        },
      }),
      draft("Bar B", {
        durationMs: 700,
        delayMs: 120,
        easing: easingPreset("ease-out"),
        iterationCount: 1,
        fillMode: "forwards",
        keyframes: [
          kf(0, { scaleY: 0, opacity: "0" }),
          kf(1, { scaleY: 1, opacity: "1" }),
        ],
        style: {
          _content: "",
          width: 36,
          height: 180,
          backgroundColor: "#818cf8",
          borderRadius: "6px 6px 0 0",
          transformOrigin: "bottom",
        },
      }),
      draft("Bar C", {
        durationMs: 700,
        delayMs: 240,
        easing: easingPreset("ease-out"),
        iterationCount: 1,
        fillMode: "forwards",
        keyframes: [
          kf(0, { scaleY: 0, opacity: "0" }),
          kf(1, { scaleY: 1, opacity: "1" }),
        ],
        style: {
          _content: "",
          width: 36,
          height: 90,
          backgroundColor: "#a5b4fc",
          borderRadius: "6px 6px 0 0",
          transformOrigin: "bottom",
        },
      }),
      draft("Baseline", {
        durationMs: 400,
        delayMs: 0,
        easing: easingPreset("ease-out"),
        iterationCount: 1,
        fillMode: "forwards",
        keyframes: [
          kf(0, { opacity: "0", scaleX: 0 }),
          kf(1, { opacity: "0.6", scaleX: 1 }),
        ],
        style: {
          _content: "",
          width: 140,
          height: 1,
          backgroundColor: "#3a3f4b",
          transformOrigin: "left",
        },
      }),
    ],
  };
  return barGrowTemplate;
})();

// ---- pieSweep ----
const pieSweepTemplate: TemplateDef = (() => {
  /**
   * Pie sweep — a donut chart segment that sweeps in via rotation while a
   * mask reveals the arc. The accompanying percentage label counts up via
   * opacity and scale. Used in analytics dashboards and progress reports.
   */
  const pieSweepTemplate: TemplateDef = {
    id: "tpl-pie-sweep",
    name: "Pie Sweep",
    category: "load",
    description: "Donut chart arc sweep with a counting percentage label for analytics.",
    tags: ["pie", "donut", "chart", "data", "progress", "load"],
    build: () => [
      draft("Pie Segment", {
        durationMs: 1000,
        easing: easingPreset("ease-out"),
        iterationCount: 1,
        fillMode: "forwards",
        keyframes: [
          kf(0, { rotate: -90, opacity: "0" }),
          kf(0.2, { opacity: "1" }),
          kf(1, { rotate: 270, opacity: "1" }),
        ],
        style: {
          _content: "",
          width: 120,
          height: 120,
          borderRadius: "50%",
          backgroundColor: "#6366f1",
          maskImage: "conic-gradient(from 0deg, #6366f1 0deg 252deg, transparent 252deg 360deg)",
          WebkitMaskImage: "conic-gradient(from 0deg, #6366f1 0deg 252deg, transparent 252deg 360deg)",
        },
      }),
      draft("Pie Track", {
        durationMs: 400,
        easing: easingPreset("ease-out"),
        iterationCount: 1,
        fillMode: "forwards",
        keyframes: [
          kf(0, { opacity: "0", scale: 0.85 }),
          kf(1, { opacity: "0.25", scale: 1 }),
        ],
        style: {
          _content: "",
          width: 120,
          height: 120,
          borderRadius: "50%",
          border: "12px solid #2a2e38",
          boxSizing: "border-box",
        },
      }),
      draft("Percentage Label", {
        durationMs: 900,
        delayMs: 200,
        easing: easingPreset("ease-out"),
        iterationCount: 1,
        fillMode: "forwards",
        keyframes: [
          kf(0, { opacity: "0", scale: 0.6 }),
          kf(1, { opacity: "1", scale: 1 }),
        ],
        style: {
          _content: "70%",
          fontSize: 28,
          fontWeight: 700,
          color: "#f4f6fb",
          fontFamily: "monospace",
        },
      }),
    ],
  };
  return pieSweepTemplate;
})();

// ---- lineDraw ----
const lineDrawTemplate: TemplateDef = (() => {
  /**
   * Line draw — a chart line that draws itself left-to-right via clipPath
   * reveal, followed by an endpoint dot that pops in at the line's terminus.
   * Used for trend charts, analytics, and time-series visualizations.
   */
  const lineDrawTemplate: TemplateDef = {
    id: "tpl-line-draw",
    name: "Line Draw",
    category: "load",
    description: "Self-drawing trend line with a popping endpoint dot for time-series charts.",
    tags: ["line", "chart", "trend", "data", "analytics", "load"],
    build: () => [
      draft("Trend Line", {
        durationMs: 900,
        easing: easingPreset("ease-in-out"),
        iterationCount: 1,
        fillMode: "forwards",
        keyframes: [
          kf(0, { clipPath: "inset(0 100% 0 0)" }),
          kf(1, { clipPath: "inset(0 0 0 0)" }),
        ],
        style: {
          _content: "",
          width: 240,
          height: 80,
          backgroundColor: "transparent",
          backgroundImage: "linear-gradient(135deg, transparent 40%, #6366f1 40%, #6366f1 60%, transparent 60%)",
          backgroundSize: "100% 100%",
        },
      }),
      draft("Endpoint Dot", {
        durationMs: 350,
        delayMs: 750,
        easing: easingPreset("back"),
        iterationCount: 1,
        fillMode: "forwards",
        keyframes: [
          kf(0, { scale: 0, opacity: "0" }),
          kf(0.6, { scale: 1.4, opacity: "1" }),
          kf(1, { scale: 1 }),
        ],
        style: {
          _content: "",
          width: 12,
          height: 12,
          borderRadius: "50%",
          backgroundColor: "#818cf8",
          boxShadow: "0 0 0 4px rgba(99,102,241,0.25)",
        },
      }),
      draft("Axis Label", {
        durationMs: 400,
        delayMs: 200,
        easing: easingPreset("ease-out"),
        iterationCount: 1,
        fillMode: "forwards",
        keyframes: [
          kf(0, { opacity: "0", translateY: 6 }),
          kf(1, { opacity: "0.6", translateY: 0 }),
        ],
        style: {
          _content: "Growth trend",
          fontSize: 12,
          fontWeight: 400,
          color: "#8b92a8",
        },
      }),
    ],
  };
  return lineDrawTemplate;
})();

// ---- badgeUnlock ----
const badgeUnlockTemplate: TemplateDef = (() => {
  /**
   * Badge unlock — a celebratory achievement badge that pops in with a rotate
   * and scale, trailed by a soft glow ring that expands and fades. Used for
   * gamification milestones, streak rewards, and level-up moments.
   */
  const badgeUnlockTemplate: TemplateDef = {
    id: "tpl-badge-unlock",
    name: "Badge Unlock",
    category: "emphasis",
    description: "Achievement badge pop with an expanding glow ring for reward moments.",
    tags: ["badge", "achievement", "reward", "celebration", "gamification", "emphasis"],
    build: () => [
      draft("Achievement Badge", {
        durationMs: 700,
        easing: easingPreset("back"),
        iterationCount: 1,
        fillMode: "forwards",
        keyframes: [
          kf(0, { scale: 0, rotate: -45, opacity: "0" }),
          kf(0.5, { scale: 1.2, rotate: 8, opacity: "1" }),
          kf(0.75, { scale: 0.95, rotate: -3 }),
          kf(1, { scale: 1, rotate: 0 }),
        ],
        style: {
          _content: "\u2605",
          fontSize: 44,
          fontWeight: 800,
          color: "#ffffff",
          width: 96,
          height: 96,
          borderRadius: "50%",
          backgroundColor: "#6366f1",
          display: "flex",
          alignItems: "center",
          justifyContent: "center",
          boxShadow: "0 16px 40px rgba(99,102,241,0.45)",
          backgroundImage: "radial-gradient(circle at 30% 30%, #818cf8, #6366f1 70%)",
        },
      }),
      draft("Glow Ring", {
        durationMs: 900,
        delayMs: 300,
        easing: easingPreset("ease-out"),
        iterationCount: 1,
        fillMode: "forwards",
        keyframes: [
          kf(0, { scale: 0.6, opacity: "0.7" }),
          kf(1, { scale: 1.8, opacity: "0" }),
        ],
        style: {
          _content: "",
          width: 96,
          height: 96,
          borderRadius: "50%",
          border: "3px solid #818cf8",
        },
      }),
      draft("Reward Label", {
        durationMs: 400,
        delayMs: 500,
        easing: easingPreset("ease-out"),
        iterationCount: 1,
        fillMode: "forwards",
        keyframes: [
          kf(0, { opacity: "0", translateY: 8 }),
          kf(1, { opacity: "1", translateY: 0 }),
        ],
        style: {
          _content: "Achievement Unlocked",
          fontSize: 14,
          fontWeight: 600,
          color: "#f4f6fb",
          letterSpacing: "0.04em",
          textTransform: "uppercase",
        },
      }),
    ],
  };
  return badgeUnlockTemplate;
})();

// ---- slideUpExit ----
const slideUpExitTemplate: TemplateDef = (() => {
  const slideUpExitTemplate: TemplateDef = {
    id: "tpl-slide-up-exit",
    name: "Slide Up Exit",
    category: "exit",
    description: "Translates vertically upward off-screen while fading — the natural pair to Slide Out for upward-dismissing toasts and banners.",
    tags: ["slide", "exit", "translate", "vertical", "opacity", "upward"],
    build: () => [
      draft("Sliding Up Card", {
        durationMs: 480,
        easing: easingPreset("ease-in-quad"),
        keyframes: [
          kf(0, { translateY: "0px", opacity: 1 }),
          kf(0.6, { translateY: "-40px", opacity: 0.6 }),
          kf(1, { translateY: "-120px", opacity: 0 }),
        ],
        style: {
          width: "200px",
          height: "64px",
          borderRadius: "10px",
          backgroundColor: "#0a0a0a",
          border: "1px solid #262626",
        },
      }),
    ],
  };
  return slideUpExitTemplate;
})();

// ---- sinkExit ----
const sinkExitTemplate: TemplateDef = (() => {
  const sinkExitTemplate: TemplateDef = {
    id: "tpl-sink-exit",
    name: "Sink Exit",
    category: "exit",
    description: "Drops downward off-screen with a gravity curve — a confident dismissal for modals, sheets, and stacked cards.",
    tags: ["sink", "exit", "translate", "vertical", "gravity", "downward"],
    build: () => [
      draft("Sinking Panel", {
        durationMs: 520,
        easing: easingPreset("ease-in-cubic"),
        keyframes: [
          kf(0, { translateY: "0px", opacity: 1 }),
          kf(0.5, { translateY: "40px", opacity: 0.85 }),
          kf(1, { translateY: "140px", opacity: 0 }),
        ],
        style: {
          width: "220px",
          height: "120px",
          borderRadius: "12px",
          backgroundColor: "#0a0a0a",
          border: "1px solid #262626",
        },
      }),
    ],
  };
  return sinkExitTemplate;
})();

// ---- rotateOutExit ----
const rotateOutExitTemplate: TemplateDef = (() => {
  const rotateOutExitTemplate: TemplateDef = {
    id: "tpl-rotate-out-exit",
    name: "Rotate Out Exit",
    category: "exit",
    description: "Spins 90 degrees while shrinking and fading — a playful departure that pairs well with Rotate In entrances.",
    tags: ["rotate", "exit", "spin", "scale", "opacity", "playful"],
    build: () => [
      draft("Rotating Out Tile", {
        durationMs: 600,
        easing: easingPreset("ease-in-cubic"),
        keyframes: [
          kf(0, { rotate: "0deg", scale: 1, opacity: 1 }),
          kf(0.5, { rotate: "45deg", scale: 0.7, opacity: 0.6 }),
          kf(1, { rotate: "90deg", scale: 0, opacity: 0 }),
        ],
        style: {
          width: "140px",
          height: "140px",
          borderRadius: "12px",
          backgroundColor: "#0a0a0a",
          border: "1px solid #262626",
        },
      }),
    ],
  };
  return rotateOutExitTemplate;
})();

// ---- foldExit ----
const foldExitTemplate: TemplateDef = (() => {
  const foldExitTemplate: TemplateDef = {
    id: "tpl-fold-exit",
    name: "Fold Exit",
    category: "exit",
    description: "Folds vertically like paper closing — a tactile dismissal for cards, leaves, and accordion-style content blocks.",
    tags: ["fold", "exit", "scaleY", "vertical", "paper", "tactile"],
    build: () => [
      draft("Folding Card", {
        durationMs: 560,
        easing: easingPreset("ease-in-out"),
        keyframes: [
          kf(0, { scaleY: 1, opacity: 1, rotateX: "0deg" }),
          kf(0.4, { scaleY: 0.85, opacity: 0.9, rotateX: "20deg" }),
          kf(0.75, { scaleY: 0.4, opacity: 0.5, rotateX: "55deg" }),
          kf(1, { scaleY: 0, opacity: 0, rotateX: "90deg" }),
        ],
        style: {
          width: "200px",
          height: "130px",
          borderRadius: "10px",
          backgroundColor: "#0a0a0a",
          border: "1px solid #262626",
          transformOrigin: "top",
        },
      }),
    ],
  };
  return foldExitTemplate;
})();

// ---- contentPlaceholder ----
const contentPlaceholderTemplate: TemplateDef = (() => {
  // A grouped placeholder layout: a header line, an avatar circle, and two
  // text rows. Each block pulses on its own stagger so the composition reads
  // as a populated UI preparing to be filled with real content.
  const contentPlaceholderTemplate: TemplateDef = {
    id: "tpl-content-placeholder",
    name: "Content Placeholder",
    category: "load",
    description:
      "A stacked placeholder layout — header line, avatar, and text rows — each shimmering on a staggered beat so an empty UI feels staged and alive while real content arrives.",
    tags: ["placeholder", "skeleton", "loading", "stagger", "layout", "shimmer"],
    build: () => [
      draft("Placeholder Stage", {
        durationMs: 0,
        easing: easingPreset("linear"),
        keyframes: [],
        style: {
          _content: "",
          _tag: "div",
          width: "320px",
          padding: "16px",
          backgroundColor: "#0a0a0a",
          borderRadius: "12px",
          display: "flex",
          flexDirection: "column",
          gap: "12px",
        },
      }),
      draft("Header Line", {
        durationMs: 1200,
        easing: easingPreset("ease-in-out"),
        iterationCount: "infinite",
        direction: "alternate",
        keyframes: [
          kf(0, { opacity: 0.35 }),
          kf(1, { opacity: 0.75 }),
        ],
        style: {
          _content: "",
          _tag: "div",
          width: "60%",
          height: "14px",
          backgroundColor: "#2a2a2a",
          borderRadius: "6px",
        },
      }),
      draft("Avatar Circle", {
        durationMs: 1200,
        delayMs: 180,
        easing: easingPreset("ease-in-out"),
        iterationCount: "infinite",
        direction: "alternate",
        keyframes: [
          kf(0, { opacity: 0.3, scale: 0.94 }),
          kf(1, { opacity: 0.7, scale: 1 }),
        ],
        style: {
          _content: "",
          _tag: "div",
          width: "44px",
          height: "44px",
          borderRadius: "50%",
          backgroundColor: "#2a2a2a",
        },
      }),
      draft("Text Row A", {
        durationMs: 1200,
        delayMs: 360,
        easing: easingPreset("ease-in-out"),
        iterationCount: "infinite",
        direction: "alternate",
        keyframes: [
          kf(0, { opacity: 0.3 }),
          kf(1, { opacity: 0.65 }),
        ],
        style: {
          _content: "",
          _tag: "div",
          width: "100%",
          height: "10px",
          backgroundColor: "#2a2a2a",
          borderRadius: "5px",
        },
      }),
      draft("Text Row B", {
        durationMs: 1200,
        delayMs: 540,
        easing: easingPreset("ease-in-out"),
        iterationCount: "infinite",
        direction: "alternate",
        keyframes: [
          kf(0, { opacity: 0.25 }),
          kf(1, { opacity: 0.55 }),
        ],
        style: {
          _content: "",
          _tag: "div",
          width: "75%",
          height: "10px",
          backgroundColor: "#2a2a2a",
          borderRadius: "5px",
        },
      }),
    ],
  };
  return contentPlaceholderTemplate;
})();

// ---- dashLoader ----
const dashLoaderTemplate: TemplateDef = (() => {
  // Three dots that scale and fade in a forward-rolling dash rhythm, giving
  // a sense of continuous forward momentum while a task is in flight.
  const dashLoaderTemplate: TemplateDef = {
    id: "tpl-dash-loader",
    name: "Dash Loader",
    category: "load",
    description:
      "Three dots rolling forward in a dash rhythm — each scales and fades one beat behind the last, producing a continuous forward pulse that signals active progress.",
    tags: ["dots", "loader", "dash", "rhythm", "stagger", "loop", "loading"],
    build: () => [
      draft("Dash Stage", {
        durationMs: 0,
        easing: easingPreset("linear"),
        keyframes: [],
        style: {
          _content: "",
          _tag: "div",
          width: "120px",
          height: "24px",
          display: "flex",
          gap: "14px",
          alignItems: "center",
          justifyContent: "center",
        },
      }),
      draft("Dash Dot 1", {
        durationMs: 900,
        easing: easingPreset("ease-in-out"),
        iterationCount: "infinite",
        direction: "normal",
        keyframes: [
          kf(0, { scale: 0.6, opacity: 0.4 }),
          kf(0.5, { scale: 1.15, opacity: 1 }),
          kf(1, { scale: 0.6, opacity: 0.4 }),
        ],
        style: {
          _content: "",
          _tag: "div",
          width: "16px",
          height: "16px",
          borderRadius: "50%",
          backgroundColor: "#f4f6fb",
        },
      }),
      draft("Dash Dot 2", {
        durationMs: 900,
        delayMs: 180,
        easing: easingPreset("ease-in-out"),
        iterationCount: "infinite",
        direction: "normal",
        keyframes: [
          kf(0, { scale: 0.6, opacity: 0.4 }),
          kf(0.5, { scale: 1.15, opacity: 1 }),
          kf(1, { scale: 0.6, opacity: 0.4 }),
        ],
        style: {
          _content: "",
          _tag: "div",
          width: "16px",
          height: "16px",
          borderRadius: "50%",
          backgroundColor: "#d4d4d4",
        },
      }),
      draft("Dash Dot 3", {
        durationMs: 900,
        delayMs: 360,
        easing: easingPreset("ease-in-out"),
        iterationCount: "infinite",
        direction: "normal",
        keyframes: [
          kf(0, { scale: 0.6, opacity: 0.4 }),
          kf(0.5, { scale: 1.15, opacity: 1 }),
          kf(1, { scale: 0.6, opacity: 0.4 }),
        ],
        style: {
          _content: "",
          _tag: "div",
          width: "16px",
          height: "16px",
          borderRadius: "50%",
          backgroundColor: "#8a8a8a",
        },
      }),
    ],
  };
  return dashLoaderTemplate;
})();

// ---- orbLoader ----
const orbLoaderTemplate: TemplateDef = (() => {
  // A central orb that breathes while two satellites orbit it on tilted
  // paths. Reads as an active, energetic loader without leaning on dots or
  // bars, useful when a process needs to feel alive rather than mechanical.
  const orbLoaderTemplate: TemplateDef = {
    id: "tpl-orb-loader",
    name: "Orb Loader",
    category: "load",
    description:
      "A breathing central orb ringed by two satellites traveling tilted orbits — an energetic, non-mechanical loader that feels alive while a process runs.",
    tags: ["orb", "loader", "orbit", "breathing", "loop", "loading", "energy"],
    build: () => [
      draft("Orb Stage", {
        durationMs: 0,
        easing: easingPreset("linear"),
        keyframes: [],
        style: {
          _content: "",
          _tag: "div",
          width: "160px",
          height: "160px",
          position: "relative",
          display: "flex",
          alignItems: "center",
          justifyContent: "center",
        },
      }),
      draft("Core Orb", {
        durationMs: 1600,
        easing: easingPreset("ease-in-out"),
        iterationCount: "infinite",
        direction: "alternate",
        keyframes: [
          kf(0, { scale: 0.85, opacity: 0.7 }),
          kf(1, { scale: 1.1, opacity: 1 }),
        ],
        style: {
          _content: "",
          _tag: "div",
          width: "48px",
          height: "48px",
          borderRadius: "50%",
          background:
            "radial-gradient(circle at 35% 30%, rgba(255,255,255,0.95) 0%, rgba(200,200,200,0.55) 55%, rgba(120,120,120,0.25) 100%)",
          boxShadow: "0 0 28px rgba(244,246,251,0.35)",
          position: "absolute",
        },
      }),
      draft("Satellite Alpha", {
        durationMs: 1800,
        easing: easingPreset("linear"),
        iterationCount: "infinite",
        direction: "normal",
        keyframes: [
          kf(0, { rotate: 0, translateX: "52px" }),
          kf(1, { rotate: 360, translateX: "52px" }),
        ],
        style: {
          _content: "",
          _tag: "div",
          width: "12px",
          height: "12px",
          borderRadius: "50%",
          backgroundColor: "#f4f6fb",
          position: "absolute",
          top: "50%",
          left: "50%",
          marginLeft: "-6px",
          marginTop: "-6px",
          transformOrigin: "center center",
        },
      }),
      draft("Satellite Beta", {
        durationMs: 2400,
        delayMs: 200,
        easing: easingPreset("linear"),
        iterationCount: "infinite",
        direction: "normal",
        keyframes: [
          kf(0, { rotate: 0, translateX: "70px" }),
          kf(1, { rotate: -360, translateX: "70px" }),
        ],
        style: {
          _content: "",
          _tag: "div",
          width: "8px",
          height: "8px",
          borderRadius: "50%",
          backgroundColor: "#8a8a8a",
          position: "absolute",
          top: "50%",
          left: "50%",
          marginLeft: "-4px",
          marginTop: "-4px",
          transformOrigin: "center center",
        },
      }),
    ],
  };
  return orbLoaderTemplate;
})();

// ---- curtainRise ----
const curtainRiseTemplate: TemplateDef = (() => {
  // A theatrical scene change: two opaque panels meet in the middle, then
  // slide apart vertically — the top half rises off-screen, the bottom half
  // sinks away — unveiling the incoming content underneath.
  const curtainRiseTemplate: TemplateDef = {
    id: "tpl-curtain-rise",
    name: "Curtain Rise",
    category: "transition",
    description:
      "Theatrical scene change — two opaque panels split apart vertically (top rises, bottom sinks) to unveil incoming content, giving a stage-curtain reveal between views.",
    tags: ["curtain", "transition", "reveal", "split", "stage", "scene-change"],
    build: () => [
      draft("Curtain Stage", {
        durationMs: 0,
        easing: easingPreset("linear"),
        keyframes: [],
        style: {
          _content: "",
          _tag: "div",
          width: "320px",
          height: "200px",
          position: "relative",
          overflow: "hidden",
          borderRadius: "12px",
          backgroundColor: "#0a0a0a",
        },
      }),
      draft("Incoming Content", {
        durationMs: 600,
        delayMs: 350,
        easing: easingPreset("ease-out"),
        keyframes: [
          kf(0, { opacity: 0, scale: 0.96 }),
          kf(1, { opacity: 1, scale: 1 }),
        ],
        style: {
          _content: "Scene B",
          _tag: "div",
          width: "320px",
          height: "200px",
          backgroundColor: "#f4f6fb",
          color: "#0a0a0a",
          fontSize: "22px",
          fontWeight: 700,
          display: "flex",
          alignItems: "center",
          justifyContent: "center",
          position: "absolute",
          top: 0,
          left: 0,
        },
      }),
      draft("Curtain Top", {
        durationMs: 700,
        easing: easingPreset("ease-in-out"),
        keyframes: [
          kf(0, { translateY: "0%" }),
          kf(0.5, { translateY: "0%" }),
          kf(1, { translateY: "-100%" }),
        ],
        style: {
          _content: "",
          _tag: "div",
          width: "320px",
          height: "100px",
          background:
            "repeating-linear-gradient(90deg, #1a1a1a 0 12px, #0a0a0a 12px 24px)",
          position: "absolute",
          top: 0,
          left: 0,
          zIndex: 2,
        },
      }),
      draft("Curtain Bottom", {
        durationMs: 700,
        easing: easingPreset("ease-in-out"),
        keyframes: [
          kf(0, { translateY: "0%" }),
          kf(0.5, { translateY: "0%" }),
          kf(1, { translateY: "100%" }),
        ],
        style: {
          _content: "",
          _tag: "div",
          width: "320px",
          height: "100px",
          background:
            "repeating-linear-gradient(90deg, #1a1a1a 0 12px, #0a0a0a 12px 24px)",
          position: "absolute",
          bottom: 0,
          left: 0,
          zIndex: 2,
        },
      }),
    ],
  };
  return curtainRiseTemplate;
})();

// ---- pageFold ----
const pageFoldTemplate: TemplateDef = (() => {
  // A page-turn transition: the outgoing sheet folds diagonally from its
  // top-right corner using a 3D rotateY pivot, peeling away to expose the
  // incoming sheet beneath — like turning a page in a book.
  const pageFoldTemplate: TemplateDef = {
    id: "tpl-page-fold",
    name: "Page Fold",
    category: "transition",
    description:
      "A page-turn transition — the outgoing sheet folds from its top-right corner via a 3D rotateY pivot, peeling away to reveal the incoming sheet beneath, like turning a page in a book.",
    tags: ["page", "fold", "transition", "3d", "turn", "rotateY", "scene-change"],
    build: () => [
      draft("Fold Stage", {
        durationMs: 0,
        easing: easingPreset("linear"),
        keyframes: [],
        style: {
          _content: "",
          _tag: "div",
          width: "320px",
          height: "220px",
          perspective: "900px",
          position: "relative",
          borderRadius: "12px",
          overflow: "hidden",
        },
      }),
      draft("Incoming Page", {
        durationMs: 600,
        delayMs: 300,
        easing: easingPreset("ease-out"),
        keyframes: [
          kf(0, { opacity: 0.4 }),
          kf(1, { opacity: 1 }),
        ],
        style: {
          _content: "Page B",
          _tag: "div",
          width: "320px",
          height: "220px",
          backgroundColor: "#f4f6fb",
          color: "#0a0a0a",
          fontSize: "22px",
          fontWeight: 700,
          display: "flex",
          alignItems: "center",
          justifyContent: "center",
          position: "absolute",
          top: 0,
          left: 0,
        },
      }),
      draft("Outgoing Page", {
        durationMs: 900,
        easing: easingPreset("ease-in-out"),
        keyframes: [
          kf(0, { rotateY: 0, opacity: 1 }),
          kf(0.6, { rotateY: -90, opacity: 0.85 }),
          kf(1, { rotateY: -160, opacity: 0 }),
        ],
        style: {
          _content: "Page A",
          _tag: "div",
          width: "320px",
          height: "220px",
          backgroundColor: "#1a1a1a",
          color: "#f4f6fb",
          fontSize: "22px",
          fontWeight: 700,
          display: "flex",
          alignItems: "center",
          justifyContent: "center",
          position: "absolute",
          top: 0,
          left: 0,
          transformOrigin: "right center",
          backfaceVisibility: "hidden",
          zIndex: 2,
        },
      }),
    ],
  };
  return pageFoldTemplate;
})();

// ---- heartbeat ----
const heartbeatTemplate: TemplateDef = (() => {
  // Cardiac pulse — two rapid squeeze-and-release thumps followed by a longer
  // diastolic rest. The timing mimics a real "lub-dub" cardiac cycle, producing
  // a biomimetic heartbeat feel that reads as urgency, vitality, or life
  // depending on the surrounding context.
  const heartbeatTemplate: TemplateDef = {
    id: "tpl-heartbeat",
    name: "Heartbeat",
    category: "emphasis",
    description: "Biomimetic cardiac pulse — a double lub-dub squeeze with diastolic rest, evoking vitality, urgency, or life.",
    tags: ["heartbeat", "pulse", "cardiac", "bump", "thump", "biometric", "life", "vital", "urgency"],
    build: () => [
      draft("Heart Core", {
        durationMs: 1200,
        easing: easingPreset("snappy"),
        iterationCount: "infinite",
        direction: "normal",
        keyframes: [
          kf(0, { scale: 1 }),
          kf(0.05, { scale: 0.88 }),
          kf(0.12, { scale: 1.14 }),
          kf(0.18, { scale: 1 }),
          kf(0.22, { scale: 0.92 }),
          kf(0.28, { scale: 1.08 }),
          kf(0.34, { scale: 1 }),
          kf(1, { scale: 1 }),
        ],
        style: {
          _content: "",
          _tag: "div",
          width: "120px",
          height: "120px",
          borderRadius: "32px",
          background: "radial-gradient(circle at 30% 30%, #FF6B6B 0%, #E53E3E 55%, #9B2C2C 100%)",
          boxShadow: "0 8px 30px rgba(229,62,62,0.45), inset 0 2px 10px rgba(255,255,255,0.2)",
        },
      }),
      draft("Halo Ring", {
        durationMs: 1200,
        easing: easingPreset("ease-out"),
        iterationCount: "infinite",
        direction: "normal",
        keyframes: [
          kf(0, { opacity: 0, scale: 1 }),
          kf(0.12, { opacity: 0.6, scale: 1.22 }),
          kf(0.34, { opacity: 0, scale: 1.5 }),
          kf(1, { opacity: 0, scale: 1.5 }),
        ],
        style: {
          _content: "",
          _tag: "div",
          width: "120px",
          height: "120px",
          borderRadius: "32px",
          border: "3px solid #FC8181",
        },
      }),
    ],
  };
  return heartbeatTemplate;
})();

// ---- liquidRainbow ----
const liquidRainbowTemplate: TemplateDef = (() => {
  // Liquid rainbow — a hue-rotating gradient that scrolls diagonally across the
  // element, while the body gently breathes in size. The combination reads as
  // playful, creative, and youthful — the right companion for discovery or
  // creative surfaces.
  const liquidRainbowTemplate: TemplateDef = {
    id: "tpl-liquid-rainbow",
    name: "Liquid Rainbow",
    category: "emphasis",
    description: "Hue-rotating diagonal gradient with a breathing scale — playful, creative, and full-spectrum presence.",
    tags: ["rainbow", "hue", "gradient", "color", "breathe", "colorful", "pride", "creative", "playful"],
    build: () => [
      draft("Rainbow Body", {
        durationMs: 5600,
        easing: easingPreset("smooth"),
        iterationCount: "infinite",
        direction: "alternate",
        keyframes: [
          kf(0, { scale: 1 }),
          kf(0.5, { scale: 1.05 }),
          kf(1, { scale: 0.98 }),
        ],
        style: {
          _content: "",
          _tag: "div",
          width: "200px",
          height: "120px",
          borderRadius: "20px",
          background:
            "linear-gradient(120deg, #FF6B6B 0%, #F8B500 18%, #48BB78 36%, #38B2AC 54%, #4299E1 72%, #9F7AEA 90%, #FF6B6B 100%)",
          backgroundSize: "400% 400%",
          boxShadow: "0 18px 50px rgba(90,80,200,0.25)",
        },
      }),
      draft("Hue Drift", {
        durationMs: 8000,
        easing: easingPreset("linear"),
        iterationCount: "infinite",
        direction: "normal",
        // No transforms: we use this component to carry the gradient-position drift
        // through the style layer (animated via the runtime below). The keyframes
        // keep the component in the loop so the animation is scheduled.
        keyframes: [
          kf(0, { opacity: 1 }),
          kf(1, { opacity: 1 }),
        ],
        style: {
          _content: "",
          _tag: "div",
          width: "200px",
          height: "120px",
          borderRadius: "20px",
          pointerEvents: "none",
        },
      }),
    ],
  };
  return liquidRainbowTemplate;
})();

// ---- bookFlip ----
const bookFlipTemplate: TemplateDef = (() => {
  // Book-flip entrance — the element appears as a closed cover, hinges along its
  // left edge, rotates open through 3D space, and settles flat with a soft
  // shadow underneath. A fine touch for content portals, chapter reveals, or
  // document-heavy UIs.
  const bookFlipTemplate: TemplateDef = {
    id: "tpl-book-flip",
    name: "Book Flip",
    category: "entrance",
    description: "3D page-turn entrance that hinges along the left edge and settles flat with a soft shadow — ideal for chapter reveals and document UIs.",
    tags: ["book", "flip", "page", "3d", "cover", "chapter", "document", "read", "reveal"],
    build: () => [
      draft("Book Page", {
        durationMs: 1400,
        easing: easingPreset("ease-out-cubic"),
        iterationCount: 1,
        direction: "normal",
        keyframes: [
          kf(0, { rotateY: -170, scale: 0.9, opacity: 0.3 }),
          kf(0.55, { rotateY: -20, scale: 0.98, opacity: 1 }),
          kf(0.8, { rotateY: 3, scale: 1, opacity: 1 }),
          kf(1, { rotateY: 0, scale: 1, opacity: 1 }),
        ],
        style: {
          _content: "",
          _tag: "div",
          width: "220px",
          height: "300px",
          borderRadius: "4px 14px 14px 4px",
          background:
            "linear-gradient(90deg, rgba(0,0,0,0.35) 0%, rgba(0,0,0,0.04) 6%, #FBF8F4 10%, #FBF8F4 100%)",
          boxShadow:
            "-1px 0 0 rgba(0,0,0,0.25), 2px 0 0 rgba(255,255,255,0.4) inset, 4px 8px 24px rgba(0,0,0,0.2)",
        },
      }),
      draft("Book Spine", {
        durationMs: 1400,
        easing: easingPreset("ease-out-cubic"),
        iterationCount: 1,
        direction: "normal",
        keyframes: [
          kf(0, { opacity: 0 }),
          kf(0.55, { opacity: 1 }),
          kf(1, { opacity: 1 }),
        ],
        style: {
          _content: "",
          _tag: "div",
          width: "6px",
          height: "300px",
          borderRadius: "2px",
          background: "linear-gradient(90deg, #5C4A3A, #8C6E52)",
          boxShadow: "1px 0 3px rgba(0,0,0,0.3)",
        },
      }),
    ],
  };
  return bookFlipTemplate;
})();

// ---- beatSnap ----
const beatSnapTemplate: TemplateDef = (() => {
  // Beat snap — a 120 BPM grid where the element locks to each downbeat with a
  // crisp punch and a brief overdamped settle. The 2-second cycle spans a full
  // musical bar (4 beats) with accent on beat 1. A natural fit for rhythm UI,
  // music players, or any content that benefits from a percussive cadence.
  const beatSnapTemplate: TemplateDef = {
    id: "tpl-beat-snap",
    name: "Beat Snap",
    category: "emphasis",
    description: "120 BPM percussive grid with a snappy downbeat punch and overdamped settle — tuned for rhythmic UIs and music surfaces.",
    tags: ["beat", "rhythm", "bpm", "grid", "snap", "percussive", "music", "tempo", "groove"],
    build: () => [
      draft("Beat Body", {
        durationMs: 2000,
        easing: easingPreset("snappy"),
        iterationCount: "infinite",
        direction: "normal",
        keyframes: [
          // Beat 1 (downbeat) — strongest punch
          kf(0, { scale: 1, translateY: 0 }),
          kf(0.015, { scale: 1.14, translateY: -6 }),
          kf(0.04, { scale: 1, translateY: 0 }),
          // Beat 2
          kf(0.25, { scale: 1, translateY: 0 }),
          kf(0.265, { scale: 1.06, translateY: -2 }),
          kf(0.29, { scale: 1, translateY: 0 }),
          // Beat 3 (backbeat emphasis)
          kf(0.5, { scale: 1, translateY: 0 }),
          kf(0.515, { scale: 1.1, translateY: -4 }),
          kf(0.54, { scale: 1, translateY: 0 }),
          // Beat 4
          kf(0.75, { scale: 1, translateY: 0 }),
          kf(0.765, { scale: 1.06, translateY: -2 }),
          kf(0.79, { scale: 1, translateY: 0 }),
          // Bar end
          kf(1, { scale: 1, translateY: 0 }),
        ],
        style: {
          _content: "",
          _tag: "div",
          width: "140px",
          height: "140px",
          borderRadius: "28px",
          background:
            "linear-gradient(145deg, #1A1A1E 0%, #2D2D33 55%, #0E0E12 100%)",
          boxShadow:
            "0 16px 40px rgba(0,0,0,0.45), inset 0 1px 0 rgba(255,255,255,0.06)",
          border: "1px solid rgba(255,255,255,0.06)",
        },
      }),
      draft("Downbeat Flash", {
        durationMs: 2000,
        easing: easingPreset("ease-out"),
        iterationCount: "infinite",
        direction: "normal",
        keyframes: [
          kf(0, { opacity: 0.6, scale: 1 }),
          kf(0.05, { opacity: 0, scale: 1.18 }),
          kf(0.5, { opacity: 0.35, scale: 1 }),
          kf(0.55, { opacity: 0, scale: 1.12 }),
          kf(1, { opacity: 0, scale: 1.12 }),
        ],
        style: {
          _content: "",
          _tag: "div",
          width: "140px",
          height: "140px",
          borderRadius: "28px",
          background:
            "radial-gradient(circle, rgba(255,255,255,0.35) 0%, rgba(255,255,255,0) 70%)",
          pointerEvents: "none",
        },
      }),
    ],
  };
  return beatSnapTemplate;
})();

// ---- auroraStroll ----
const auroraStrollTemplate: TemplateDef = (() => {
  // Aurora stroll — two aurora layers drift horizontally at different rates,
  // while a silhouetted foreground card slides in from the left with a
  // staggered parallax. The result evokes calm, cinematic landscapes — great
  // for onboarding headers or any scene that should feel vast and quiet.
  const auroraStrollTemplate: TemplateDef = {
    id: "tpl-aurora-stroll",
    name: "Aurora Stroll",
    category: "entrance",
    description: "Dual aurora curtains drift horizontally while a card strolls in with parallax — calm, cinematic, vast.",
    tags: ["aurora", "stroll", "cinematic", "drift", "calm", "landscape", "header", "onboarding", "serene"],
    build: () => [
      draft("Aurora Curtain A", {
        durationMs: 12000,
        easing: easingPreset("linear"),
        iterationCount: "infinite",
        direction: "alternate",
        keyframes: [
          kf(0, { translateX: "-15%", opacity: 0.85 }),
          kf(1, { translateX: "15%", opacity: 0.9 }),
        ],
        style: {
          _content: "",
          _tag: "div",
          width: "520px",
          height: "260px",
          borderRadius: "50%",
          background:
            "radial-gradient(ellipse at 30% 50%, rgba(74,222,128,0.55) 0%, rgba(14,165,233,0.35) 45%, transparent 75%)",
          filter: "blur(30px)",
        },
      }),
      draft("Aurora Curtain B", {
        durationMs: 9000,
        easing: easingPreset("linear"),
        iterationCount: "infinite",
        direction: "alternate",
        keyframes: [
          kf(0, { translateX: "12%", opacity: 0.7 }),
          kf(1, { translateX: "-18%", opacity: 0.8 }),
        ],
        style: {
          _content: "",
          _tag: "div",
          width: "460px",
          height: "220px",
          borderRadius: "50%",
          background:
            "radial-gradient(ellipse at 60% 45%, rgba(167,139,250,0.5) 0%, rgba(236,72,153,0.25) 45%, transparent 75%)",
          filter: "blur(36px)",
        },
      }),
      draft("Strolling Card", {
        durationMs: 1800,
        easing: easingPreset("ease-out"),
        iterationCount: 1,
        direction: "normal",
        keyframes: [
          kf(0, { translateX: "-100%", opacity: 0 }),
          kf(0.7, { translateX: "6%", opacity: 1 }),
          kf(1, { translateX: "0%", opacity: 1 }),
        ],
        style: {
          _content: "",
          _tag: "div",
          width: "320px",
          height: "160px",
          borderRadius: "24px",
          background: "rgba(15,23,42,0.82)",
          backdropFilter: "blur(14px)",
          boxShadow: "0 20px 60px rgba(15,23,42,0.35)",
          border: "1px solid rgba(148,163,184,0.18)",
        },
      }),
    ],
  };
  return auroraStrollTemplate;
})();

// ---- gravitationalLens ----
const gravitationalLensTemplate: TemplateDef = (() => {
  /**
   * Gravitational Lens — a spacetime-warping entrance where the element
   * appears to emerge from a gravitational distortion field, bending light
   * around it before snapping into focus.
   */
  const gravitationalLensTemplate: TemplateDef = {
    id: "tpl-gravitational-lens",
    name: "Gravitational Lens",
    category: "entrance",
    description:
      "Spacetime-warping entrance — the element emerges from a gravitational distortion field with chromatic separation and scale warping.",
    tags: ["entrance", "warp", "cinematic", "sci-fi", "scale", "blur"],
    build: () => {
      const keyframes: Keyframe[] = [
        kf(0, {
          opacity: 0,
          scale: 0.2,
          rotateX: 45,
          rotateZ: -8,
          blur: 24,
          translateY: 60,
        }),
        kf(0.3, {
          opacity: 0.4,
          scale: 0.6,
          rotateX: 20,
          rotateZ: -3,
          blur: 12,
          translateY: 25,
        }),
        kf(0.6, {
          opacity: 0.8,
          scale: 0.92,
          rotateX: 5,
          rotateZ: 0,
          blur: 3,
          translateY: 5,
        }),
        kf(1, {
          opacity: 1,
          scale: 1,
          rotateX: 0,
          rotateZ: 0,
          blur: 0,
          translateY: 0,
        }),
      ];
  
      return [
        draft("Gravitational Lens", {
          durationMs: 1400,
          easing: easingPreset("ease-out-cubic"),
          iterationCount: 1,
          keyframes,
          trigger: "onLoad",
          style: {
            _content: "",
            _tag: "div",
            width: "280px",
            height: "180px",
            backgroundColor: "#0a0a14",
            borderRadius: "16px",
            boxShadow: "0 0 60px rgba(99, 102, 241, 0.4), inset 0 0 30px rgba(168, 85, 247, 0.15)",
            border: "1px solid rgba(99, 102, 241, 0.3)",
          },
        }),
      ];
    },
  };
  return gravitationalLensTemplate;
})();

// ---- quantumDissolve ----
const quantumDissolveTemplate: TemplateDef = (() => {
  /**
   * Quantum Dissolve — the element deconstructs into quantum particles
   * that scatter outward with a probability-wave distribution before
   * reassembling in a new configuration. A high-impact exit/transition.
   */
  const quantumDissolveTemplate: TemplateDef = {
    id: "tpl-quantum-dissolve",
    name: "Quantum Dissolve",
    category: "exit",
    description:
      "Deconstructs into quantum particles that scatter with probability-wave distribution before fading into nothing.",
    tags: ["exit", "particles", "quantum", "transition", "scatter", "dissolve"],
    build: () => {
      const keyframes: Keyframe[] = [
        kf(0, {
          opacity: 1,
          scale: 1,
          blur: 0,
          translateX: 0,
          translateY: 0,
        }),
        kf(0.2, {
          opacity: 0.9,
          scale: 1.02,
          blur: 1,
          translateX: -2,
          translateY: -1,
        }),
        kf(0.4, {
          opacity: 0.6,
          scale: 1.08,
          blur: 4,
          translateX: 6,
          translateY: -4,
        }),
        kf(0.6, {
          opacity: 0.3,
          scale: 1.15,
          blur: 10,
          translateX: -8,
          translateY: 6,
        }),
        kf(0.8, {
          opacity: 0.1,
          scale: 1.25,
          blur: 18,
          translateX: 12,
          translateY: -8,
        }),
        kf(1, {
          opacity: 0,
          scale: 1.4,
          blur: 30,
          translateX: 0,
          translateY: 0,
        }),
      ];
  
      return [
        draft("Quantum Dissolve", {
          durationMs: 900,
          easing: easingPreset("ease-in-cubic"),
          iterationCount: 1,
          keyframes,
          trigger: "onLoad",
          style: {
            _content: "",
            _tag: "div",
            width: "240px",
            height: "160px",
            backgroundColor: "#12121e",
            borderRadius: "12px",
            boxShadow: "0 0 40px rgba(34, 211, 238, 0.3)",
          },
        }),
      ];
    },
  };
  return quantumDissolveTemplate;
})();

// ---- synthesisWave ----
const synthesisWaveTemplate: TemplateDef = (() => {
  /**
   * Synthesis Wave — a layered waveform entrance where multiple sine-wave
   * bands sweep across the element in phase-offset rhythm, creating an
   * audio-synthesizer visual aesthetic. Ideal for music and data apps.
   */
  const synthesisWaveTemplate: TemplateDef = {
    id: "tpl-synthesis-wave",
    name: "Synthesis Wave",
    category: "entrance",
    description:
      "Layered waveform entrance with phase-offset sine bands sweeping across in a synthesizer visual aesthetic.",
    tags: ["entrance", "wave", "audio", "synth", "data", "rhythm"],
    build: () => {
      const keyframes: Keyframe[] = [
        kf(0, {
          opacity: 0,
          scaleY: 0,
          scaleX: 0.3,
        }),
        kf(0.15, {
          opacity: 0.4,
          scaleY: 0.3,
          scaleX: 0.5,
        }),
        kf(0.35, {
          opacity: 0.7,
          scaleY: 0.7,
          scaleX: 0.8,
        }),
        kf(0.55, {
          opacity: 0.9,
          scaleY: 1.1,
          scaleX: 1.02,
        }),
        kf(0.75, {
          opacity: 1,
          scaleY: 0.96,
          scaleX: 1,
        }),
        kf(1, {
          opacity: 1,
          scaleY: 1,
          scaleX: 1,
        }),
      ];
  
      return [
        draft("Synthesis Wave", {
          durationMs: 1200,
          easing: easingPreset("ease-in-out"),
          iterationCount: 1,
          keyframes,
          trigger: "onLoad",
          style: {
            _content: "",
            _tag: "div",
            width: "320px",
            height: "80px",
            backgroundColor: "#0d0d1a",
            borderRadius: "6px",
            boxShadow: "0 0 30px rgba(168, 85, 247, 0.3), inset 0 0 20px rgba(34, 211, 238, 0.1)",
            border: "1px solid rgba(168, 85, 247, 0.2)",
          },
        }),
      ];
    },
  };
  return synthesisWaveTemplate;
})();

// ---- tectonicShift ----
const tectonicShiftTemplate: TemplateDef = (() => {
  /**
   * Tectonic Shift — a slow, powerful transition where the element
   * fractures and shifts along fault lines before reassembling in a
   * new position. Conveys weight, gravity, and geological force.
   */
  const tectonicShiftTemplate: TemplateDef = {
    id: "tpl-tectonic-shift",
    name: "Tectonic Shift",
    category: "transition",
    description:
      "Fractures and shifts along fault lines before reassembling — conveys geological weight and force.",
    tags: ["transition", "fracture", "shift", "weight", "geological", "power"],
    build: () => {
      const keyframes: Keyframe[] = [
        kf(0, {
          opacity: 1,
          translateX: 0,
          skewX: 0,
          scaleY: 1,
        }),
        kf(0.15, {
          opacity: 0.95,
          translateX: -3,
          skewX: 1,
          scaleY: 1.01,
        }),
        kf(0.3, {
          opacity: 0.7,
          translateX: 8,
          skewX: -2,
          scaleY: 0.98,
        }),
        kf(0.45, {
          opacity: 0.5,
          translateX: -12,
          skewX: 3,
          scaleY: 1.02,
        }),
        kf(0.6, {
          opacity: 0.4,
          translateX: 16,
          skewX: -1,
          scaleY: 0.99,
        }),
        kf(0.8, {
          opacity: 0.8,
          translateX: -4,
          skewX: 0.5,
          scaleY: 1,
        }),
        kf(1, {
          opacity: 1,
          translateX: 0,
          skewX: 0,
          scaleY: 1,
        }),
      ];
  
      return [
        draft("Tectonic Shift", {
          durationMs: 1600,
          easing: easingPreset("ease-in-out"),
          iterationCount: 1,
          keyframes,
          trigger: "onLoad",
          style: {
            _content: "",
            _tag: "div",
            width: "300px",
            height: "200px",
            backgroundColor: "#1a1a1a",
            borderRadius: "4px",
            boxShadow: "0 8px 40px rgba(0, 0, 0, 0.6)",
            border: "1px solid rgba(120, 120, 120, 0.2)",
          },
        }),
      ];
    },
  };
  return tectonicShiftTemplate;
})();

// ---- bioLuminescence ----
const bioLuminescenceTemplate: TemplateDef = (() => {
  /**
   * Bio-Luminescence — an organic emergence where the element glows
   * into existence like a deep-sea creature, with pulsing bioluminescent
   * waves and a soft organic scale. Creates a mesmerizing, alive feeling.
   */
  const bioLuminescenceTemplate: TemplateDef = {
    id: "tpl-bio-luminescence",
    name: "Bio-Luminescence",
    category: "entrance",
    description:
      "Organic emergence with pulsing bioluminescent waves — glows into existence like deep-sea life.",
    tags: ["entrance", "organic", "glow", "pulse", "bio", "nature", "alive"],
    build: () => {
      const keyframes: Keyframe[] = [
        kf(0, {
          opacity: 0,
          scale: 0.4,
          blur: 20,
        }),
        kf(0.15, {
          opacity: 0.2,
          scale: 0.5,
          blur: 16,
        }),
        kf(0.3, {
          opacity: 0.4,
          scale: 0.65,
          blur: 10,
        }),
        kf(0.45, {
          opacity: 0.6,
          scale: 0.8,
          blur: 6,
        }),
        kf(0.6, {
          opacity: 0.85,
          scale: 0.92,
          blur: 2,
        }),
        kf(0.75, {
          opacity: 0.95,
          scale: 1.02,
          blur: 0.5,
        }),
        kf(0.9, {
          opacity: 1,
          scale: 0.99,
          blur: 0,
        }),
        kf(1, {
          opacity: 1,
          scale: 1,
          blur: 0,
        }),
      ];
  
      return [
        draft("Bio-Luminescence", {
          durationMs: 1800,
          easing: easingPreset("ease-out"),
          iterationCount: 1,
          keyframes,
          trigger: "onLoad",
          style: {
            _content: "",
            _tag: "div",
            width: "260px",
            height: "260px",
            backgroundColor: "#020817",
            borderRadius: "50%",
            boxShadow:
              "0 0 80px rgba(34, 197, 94, 0.4), 0 0 40px rgba(20, 184, 166, 0.3), inset 0 0 60px rgba(34, 197, 94, 0.15)",
            border: "1px solid rgba(34, 197, 94, 0.2)",
          },
        }),
      ];
    },
  };
  return bioLuminescenceTemplate;
})();

// ---- ferrofluidReveal ----
const ferrofluidRevealTemplate: TemplateDef = (() => {
  // Ferrofluid reveal: mercury-like droplets coalesce into a cohesive whole,
  // simulating ferrofluid behavior as surface tension overcomes dispersion.
  const ferrofluidRevealTemplate: TemplateDef = {
    id: "tpl-ferrofluid-reveal",
    name: "Ferrofluid Reveal",
    category: "entrance",
    description: "Dispersed droplets coalesce like ferrofluid responding to a magnetic field — a dense, industrial entrance with a weighty snap.",
    tags: ["entrance", "ferrofluid", "coalesce", "magnetic", "mercury", "droplets", "industrial"],
    build: () => [
      draft("Coalescing Body", {
        durationMs: 1350,
        easing: easingPreset("ease-in-out-cubic"),
        iterationCount: 1,
        keyframes: [
          kf(0, { opacity: 0, scale: 0.15, borderRadius: "60%", skewX: 18, skewY: -10, blur: 12 }),
          kf(0.25, { opacity: 0.35, scale: 0.4, borderRadius: "42%", skewX: 8, skewY: -4, blur: 6 }),
          kf(0.55, { opacity: 0.8, scale: 0.88, borderRadius: "18%", skewX: 2, skewY: -1, blur: 1.5 }),
          kf(0.78, { opacity: 1, scale: 1.03, borderRadius: "6px", skewX: 0, skewY: 0, blur: 0 }),
          kf(1, { opacity: 1, scale: 1, borderRadius: "8px", skewX: 0, skewY: 0, blur: 0 }),
        ],
        style: {
          _content: "",
          _tag: "div",
          width: "140px",
          height: "140px",
          borderRadius: "8px",
          background: "linear-gradient(135deg, #0F172A 0%, #1E293B 50%, #0EA5E9 100%)",
          boxShadow: "inset 0 0 28px rgba(14,165,233,0.35), 0 8px 30px rgba(15,23,42,0.6)",
        },
      }),
      draft("Surface Highlight", {
        durationMs: 1350,
        easing: easingPreset("ease-in-out-cubic"),
        iterationCount: 1,
        keyframes: [
          kf(0, { opacity: 0, scale: 0.2, translateY: 10 }),
          kf(0.55, { opacity: 0, scale: 0.6, translateY: 4 }),
          kf(0.8, { opacity: 0.8, scale: 1.02, translateY: 0 }),
          kf(1, { opacity: 1, scale: 1, translateY: 0 }),
        ],
        style: {
          _content: "",
          _tag: "div",
          width: "46px",
          height: "46px",
          borderRadius: "50%",
          background: "radial-gradient(circle at 30% 30%, rgba(255,255,255,0.95) 0%, rgba(255,255,255,0.2) 55%, transparent 80%)",
          position: "absolute",
          top: "18px",
          left: "26px",
        },
      }),
    ],
  };
  return ferrofluidRevealTemplate;
})();

// ---- bentoGridReveal ----
const bentoGridRevealTemplate: TemplateDef = (() => {
  // Bento Grid Reveal: staggered pop-in grid of miniature cards, perfect for
  // dashboard onboarding or feature presentation. Each tile lands in diagonal
  // order so the user's eye travels across the grid naturally.
  const bentoGridRevealTemplate: TemplateDef = {
    id: "tpl-bento-grid",
    name: "Bento Grid Reveal",
    category: "entrance",
    description: "Staggered diagonal pop-in across a 3x3 bento card grid — tiles land with scale bounce, onboarding dashboard content one diagonal at a time.",
    tags: ["entrance", "bento", "grid", "stagger", "dashboard", "tiles", "cards", "onboarding"],
    build: () => {
      const tiles: ReturnType<typeof draft>[] = [];
      const tileStyle = (bg: string, rows: number, cols: number) => ({
        _content: "",
        _tag: "div",
        width: `${cols === 2 ? 170 : 80}px`,
        height: `${rows === 2 ? 170 : 80}px`,
        borderRadius: "14px",
        background: bg,
        boxShadow: "0 6px 18px rgba(0,0,0,0.18)",
      });
  
      const configs = [
        { bg: "linear-gradient(135deg, #1E293B 0%, #334155 100%)", rows: 2, cols: 2, stagger: 0 },
        { bg: "linear-gradient(135deg, #0EA5E9 0%, #38BDF8 100%)", rows: 1, cols: 1, stagger: 80 },
        { bg: "linear-gradient(135deg, #10B981 0%, #34D399 100%)", rows: 1, cols: 1, stagger: 160 },
        { bg: "linear-gradient(135deg, #F59E0B 0%, #FBBF24 100%)", rows: 1, cols: 1, stagger: 240 },
        { bg: "linear-gradient(135deg, #8B5CF6 0%, #A78BFA 100%)", rows: 2, cols: 1, stagger: 320 },
        { bg: "linear-gradient(135deg, #EC4899 0%, #F472B6 100%)", rows: 1, cols: 2, stagger: 400 },
        { bg: "linear-gradient(135deg, #EF4444 0%, #F87171 100%)", rows: 1, cols: 1, stagger: 480 },
      ];
  
      for (let i = 0; i < configs.length; i += 1) {
        const c = configs[i];
        const delay = c.stagger;
        tiles.push(
          draft(`Bento Tile ${i + 1}`, {
            durationMs: 900,
            delayMs: delay,
            easing: easingPreset("ease-out-cubic"),
            iterationCount: 1,
            keyframes: [
              kf(0, { opacity: 0, scale: 0.6, translateY: 22 }),
              kf(0.7, { opacity: 1, scale: 1.04, translateY: -2 }),
              kf(1, { opacity: 1, scale: 1, translateY: 0 }),
            ],
            style: tileStyle(c.bg, c.rows, c.cols) as ComponentDraft["style"],
          }),
        );
      }
      return tiles;
    },
  };
  return bentoGridRevealTemplate;
})();

// ---- chromaticOrbitExit ----
const chromaticOrbitExitTemplate: TemplateDef = (() => {
  // Chromatic Orbit Exit: colored concentric rings orbit outwards while the
  // content dissolves through a rainbow-tinted blur — perfect for closing a
  // high-energy feature panel.
  const chromaticOrbitExitTemplate: TemplateDef = {
    id: "tpl-chromatic-orbit-exit",
    name: "Chromatic Orbit Exit",
    category: "exit",
    description: "Concentric rainbow rings spiral outward as the core fades — a flamboyant exit that trails chromatic color energy behind it.",
    tags: ["exit", "chromatic", "orbit", "rainbow", "spiral", "rings", "dissolve", "flamboyant"],
    build: () => {
      const rings: ReturnType<typeof draft>[] = [];
      const colors = ["#EF4444", "#F97316", "#EAB308", "#22C55E", "#0EA5E9", "#8B5CF6", "#EC4899"];
      for (let i = 0; i < colors.length; i += 1) {
        const size = 140 + i * 18;
        rings.push(
          draft(`Orbit Ring ${i + 1}`, {
            durationMs: 1150,
            delayMs: i * 55,
            easing: easingPreset("ease-in-cubic"),
            iterationCount: 1,
            keyframes: [
              kf(0, { opacity: 0.65, scale: 1, rotateZ: i * 12, translateX: 0, translateY: 0 }),
              kf(0.55, { opacity: 0.5, scale: 1.8, rotateZ: i * 28 + 45, translateX: Math.cos(i) * 40, translateY: Math.sin(i) * 40 }),
              kf(1, { opacity: 0, scale: 2.6, rotateZ: i * 48 + 90, translateX: Math.cos(i) * 110, translateY: Math.sin(i) * 110 }),
            ],
            style: {
              _content: "",
              _tag: "div",
              width: `${size}px`,
              height: `${size}px`,
              borderRadius: "50%",
              border: `2.5px solid ${colors[i]}`,
              position: "absolute",
              top: `${-9 - i * 9}px`,
              left: `${-9 - i * 9}px`,
            },
          }),
        );
      }
      rings.unshift(
        draft("Fading Core", {
          durationMs: 900,
          easing: easingPreset("ease-in"),
          iterationCount: 1,
          keyframes: [
            kf(0, { opacity: 1, scale: 1, blur: 0 }),
            kf(0.5, { opacity: 0.5, scale: 0.85, blur: 5 }),
            kf(1, { opacity: 0, scale: 0.5, blur: 24 }),
          ],
          style: {
            _content: "",
            _tag: "div",
            width: "140px",
            height: "140px",
            borderRadius: "20px",
            background: "linear-gradient(135deg, #1E293B 0%, #0EA5E9 55%, #8B5CF6 100%)",
          },
        }),
      );
      return rings;
    },
  };
  return chromaticOrbitExitTemplate;
})();

// ---- tesseraTransition ----
const tesseraTransitionTemplate: TemplateDef = (() => {
  // Tessera Tile Transition: an on-screen panel shatters into small square
  // tesserae that spin off-screen, then the new scene's tesserae fly back to
  // reassemble. Ideal for scene-to-scene replacement with a tactile feel.
  const tesseraTransitionTemplate: TemplateDef = {
    id: "tpl-tessera-transition",
    name: "Tessera Tile Transition",
    category: "transition",
    description: "Panel shatters into rotating tessera squares that scatter and return to assemble the replacement scene — segmented transition with tactile, craft-like tactility.",
    tags: ["transition", "tessera", "tiles", "shatter", "segmented", "craft", "assemble"],
    build: () => {
      const tiles: ReturnType<typeof draft>[] = [];
      const cols = 4;
      const rows = 3;
      const cellW = 48;
      const cellH = 52;
      for (let r = 0; r < rows; r += 1) {
        for (let c = 0; c < cols; c += 1) {
          const idx = r * cols + c;
          const diag = r + c;
          const dx = (c - (cols - 1) / 2) * 180;
          const dy = (r - (rows - 1) / 2) * 200;
          const rot = ((idx % 4) - 1.5) * 90;
          tiles.push(
            draft(`Tessera ${idx + 1}`, {
              durationMs: 1300,
              delayMs: diag * 60,
              easing: easingPreset("ease-in-out"),
              iterationCount: 1,
              keyframes: [
                kf(0, { opacity: 1, translateX: 0, translateY: 0, rotateZ: 0, scale: 1 }),
                kf(0.35, { opacity: 0.85, translateX: dx * 0.5, translateY: dy * 0.5 - 18, rotateZ: rot * 0.5, scale: 0.82 }),
                kf(0.5, { opacity: 0, translateX: dx, translateY: dy - 60, rotateZ: rot, scale: 0.55 }),
                kf(0.65, { opacity: 0.85, translateX: dx * 0.5 * -1, translateY: dy * 0.5 * -1 + 18, rotateZ: rot * 0.5 * -1, scale: 0.82 }),
                kf(1, { opacity: 1, translateX: 0, translateY: 0, rotateZ: 0, scale: 1 }),
              ],
              style: {
                _content: "",
                _tag: "div",
                width: `${cellW}px`,
                height: `${cellH}px`,
                borderRadius: idx % 7 === 0 ? "8px" : "3px",
                background: idx % 2 === 0
                  ? "linear-gradient(135deg, #1E293B 0%, #334155 100%)"
                  : "linear-gradient(135deg, #0EA5E9 0%, #38BDF8 100%)",
                boxShadow: "0 4px 10px rgba(0,0,0,0.25)",
                position: "absolute",
                top: `${r * cellH}px`,
                left: `${c * cellW}px`,
              },
            }),
          );
        }
      }
      return tiles;
    },
  };
  return tesseraTransitionTemplate;
})();

// ---- phoneticEmphasis ----
const phoneticEmphasisTemplate: TemplateDef = (() => {
  // Phonetic Emphasis: a text badge that pulses in sync with spoken-style
  // phoneme cadence — good for highlighting feature announcements or taglines
  // that the user wants the viewer to literally "hear" visually.
  const phoneticEmphasisTemplate: TemplateDef = {
    id: "tpl-phonetic-emphasis",
    name: "Phonetic Emphasis",
    category: "emphasis",
    description: "Badge text pulses on a phonetic syllable grid — short bounces on plosives, long holds on vowels — so copy reads out loud to the eyes.",
    tags: ["emphasis", "phonetic", "text", "speech", "syllable", "announcement", "badge", "tagline"],
    build: () => {
      // Keyframes tuned to approximate syllable cadence:
      // plosives (P/B/T/D) = quick snaps, vowels = longer holds.
      const body = draft("Phonetic Badge", {
        durationMs: 1800,
        easing: easingPreset("snappy"),
        iterationCount: "infinite",
        direction: "normal",
        keyframes: [
          // Rest
          kf(0, { scale: 1, translateY: 0 }),
          // Syllable 1: plosive snap
          kf(0.04, { scale: 1.08, translateY: -3 }),
          kf(0.1, { scale: 1, translateY: 0 }),
          // Syllable 2: vowel hold
          kf(0.18, { scale: 1.05, translateY: -1 }),
          kf(0.3, { scale: 1.04, translateY: -1 }),
          kf(0.36, { scale: 1, translateY: 0 }),
          // Syllable 3: another plosive
          kf(0.44, { scale: 1.09, translateY: -4 }),
          kf(0.5, { scale: 1, translateY: 0 }),
          // Breath
          kf(0.58, { scale: 0.99, translateY: 1 }),
          // Syllable 4: held vowel
          kf(0.68, { scale: 1.06, translateY: -2 }),
          kf(0.82, { scale: 1.05, translateY: -2 }),
          kf(0.9, { scale: 1, translateY: 0 }),
          // End
          kf(1, { scale: 1, translateY: 0 }),
        ],
        style: {
          _content: "SIGNAL · BOOST · LAUNCH",
          _tag: "div",
          width: "260px",
          height: "56px",
          lineHeight: "56px",
          textAlign: "center",
          fontSize: "15px",
          fontWeight: 700,
          letterSpacing: "2px",
          color: "#F8FAFC",
          borderRadius: "28px",
          background: "linear-gradient(90deg, #0EA5E9 0%, #8B5CF6 50%, #EC4899 100%)",
          boxShadow: "0 10px 30px rgba(139,92,246,0.35)",
        },
      });
  
      const dot = draft("Syllable Dot", {
        durationMs: 1800,
        easing: easingPreset("ease-out"),
        iterationCount: "infinite",
        keyframes: [
          kf(0, { opacity: 0.6, scale: 0.9 }),
          kf(0.04, { opacity: 1, scale: 1.6 }),
          kf(0.18, { opacity: 0.8, scale: 1.1 }),
          kf(0.44, { opacity: 1, scale: 1.7 }),
          kf(0.68, { opacity: 0.9, scale: 1.3 }),
          kf(1, { opacity: 0.6, scale: 0.9 }),
        ],
        style: {
          _content: "",
          _tag: "div",
          width: "10px",
          height: "10px",
          borderRadius: "50%",
          background: "#FFFFFF",
          position: "absolute",
          top: "23px",
          right: "18px",
        },
      });
  
      return [body, dot];
    },
  };
  return phoneticEmphasisTemplate;
})();

// ---- apertureLoader ----
const apertureLoaderTemplate: TemplateDef = (() => {
  // Aperture Loader: a camera-like iris opens in concentric blades while
  // content snaps into focus at the instant of full exposure. Perfect for
  // cinematic loading states that transition directly into reveal content.
  const apertureLoaderTemplate: TemplateDef = {
    id: "tpl-aperture-loader",
    name: "Aperture Loader",
    category: "load",
    description: "Iris-like aperture blades open concentrically. The instant the aperture reaches full exposure, content snaps into sharp focus with a luminous catchlight.",
    tags: ["load", "aperture", "iris", "cinematic", "camera", "blades", "reveal", "focus"],
    build: () => {
      const blades: ReturnType<typeof draft>[] = [];
      const bladeCount = 8;
      for (let i = 0; i < bladeCount; i += 1) {
        const angle = (360 / bladeCount) * i;
        const flip = i % 2 === 0 ? 1 : -1;
        blades.push(
          draft(`Iris Blade ${i + 1}`, {
            durationMs: 1400,
            easing: easingPreset("ease-in-out-cubic"),
            iterationCount: 1,
            keyframes: [
              kf(0, { rotateZ: angle, clipPath: "inset(0 0 0 0 round 0)" }),
              kf(0.6, { rotateZ: angle + 10 * flip, clipPath: "inset(28% 0 0 0 round 40% 0)" }),
              kf(1, { rotateZ: angle + 25 * flip, clipPath: "inset(50% 0 0 0 round 50% 0)" }),
            ],
            style: {
              _content: "",
              _tag: "div",
              width: "220px",
              height: "220px",
              borderRadius: "50%",
              background: `conic-gradient(from ${angle}deg, rgba(15,23,42,0.98), rgba(30,41,59,0.94), rgba(15,23,42,0.98))`,
              boxShadow: "inset 0 0 30px rgba(0,0,0,0.6)",
            },
          }),
        );
      }
      const catchlight = draft("Focus Catchlight", {
        durationMs: 1400,
        easing: easingPreset("ease-out"),
        iterationCount: 1,
        keyframes: [
          kf(0, { opacity: 0, scale: 0.2, blur: 30 }),
          kf(0.62, { opacity: 0, scale: 0.7, blur: 18 }),
          kf(0.7, { opacity: 1, scale: 1.15, blur: 0 }),
          kf(1, { opacity: 0.85, scale: 1, blur: 0 }),
        ],
        style: {
          _content: "",
          _tag: "div",
          width: "120px",
          height: "120px",
          borderRadius: "50%",
          background: "radial-gradient(circle at 40% 38%, rgba(255,255,255,1) 0%, rgba(186,230,253,0.9) 22%, rgba(14,165,233,0.6) 55%, transparent 85%)",
          position: "absolute",
          top: "50px",
          left: "50px",
        },
      });
      return [catchlight, ...blades];
    },
  };
  return apertureLoaderTemplate;
})();

// ---- neuralSpark ----
const neuralSparkTemplate: TemplateDef = (() => {
  // Neural Spark: thought-like sparks race along a path, leaving neuron trails
  // before coalescing into a steady glowing marker — visualizes thinking,
  // processing, or any "AI is reasoning" state.
  const neuralSparkTemplate: TemplateDef = {
    id: "tpl-neural-spark",
    name: "Neural Spark",
    category: "load",
    description: "Bright sparks race along a branching neuron-like path that progressively lights up the route, then collapses into a persistent glowing marker.",
    tags: ["load", "neural", "neuron", "spark", "thinking", "reasoning", "ai", "processing", "glow"],
    build: () => {
      // Branched S-shaped path approximated via 2 axon segments.
      const axon1 = draft("Axon Track 1", {
        durationMs: 1600,
        easing: easingPreset("ease-in-out"),
        iterationCount: 1,
        keyframes: [
          kf(0, { clipPath: "inset(0 100% 0 0)", opacity: 0.5 }),
          kf(0.4, { clipPath: "inset(0 0 0 0)", opacity: 1 }),
          kf(1, { clipPath: "inset(0 0 0 0)", opacity: 0.9 }),
        ],
        style: {
          _content: "",
          _tag: "div",
          width: "220px",
          height: "2px",
          borderRadius: "2px",
          background: "linear-gradient(90deg, #22D3EE 0%, #8B5CF6 60%, #EC4899 100%)",
          boxShadow: "0 0 12px rgba(139,92,246,0.7)",
          position: "absolute",
          top: "60px",
          left: "0px",
          transform: "rotate(-18deg)",
          transformOrigin: "left center",
        },
      });
      const axon2 = draft("Axon Track 2", {
        durationMs: 1600,
        delayMs: 300,
        easing: easingPreset("ease-in-out"),
        iterationCount: 1,
        keyframes: [
          kf(0, { clipPath: "inset(0 100% 0 0)", opacity: 0.5 }),
          kf(0.5, { clipPath: "inset(0 0 0 0)", opacity: 1 }),
          kf(1, { clipPath: "inset(0 0 0 0)", opacity: 0.9 }),
        ],
        style: {
          _content: "",
          _tag: "div",
          width: "150px",
          height: "2px",
          borderRadius: "2px",
          background: "linear-gradient(90deg, #8B5CF6 0%, #22D3EE 50%, #A3E635 100%)",
          boxShadow: "0 0 10px rgba(34,211,238,0.7)",
          position: "absolute",
          top: "60px",
          left: "160px",
          transform: "rotate(38deg)",
          transformOrigin: "left center",
        },
      });
  
      // Racing spark (axon1)
      const spark1 = draft("Racing Spark 1", {
        durationMs: 600,
        easing: easingPreset("ease-out"),
        iterationCount: 2,
        keyframes: [
          kf(0, { translateX: "0%", opacity: 0, scale: 0.4 }),
          kf(0.1, { opacity: 1, scale: 1.1 }),
          kf(1, { translateX: "220px", opacity: 0, scale: 0.6 }),
        ],
        style: {
          _content: "",
          _tag: "div",
          width: "20px",
          height: "20px",
          borderRadius: "50%",
          background: "radial-gradient(circle, rgba(236,72,153,1) 0%, rgba(139,92,246,0.8) 45%, transparent 80%)",
          boxShadow: "0 0 16px #EC4899",
          position: "absolute",
          top: "51px",
          left: "-10px",
        },
      });
  
      // Coalescent node
      const node = draft("Neuron Soma", {
        durationMs: 1600,
        delayMs: 1200,
        easing: easingPreset("ease-out-cubic"),
        iterationCount: 1,
        keyframes: [
          kf(0, { opacity: 0, scale: 0.1, blur: 20 }),
          kf(0.3, { opacity: 0.9, scale: 1.3, blur: 0 }),
          kf(0.7, { opacity: 1, scale: 0.95, blur: 0 }),
          kf(1, { opacity: 1, scale: 1, blur: 0 }),
        ],
        style: {
          _content: "",
          _tag: "div",
          width: "46px",
          height: "46px",
          borderRadius: "50%",
          background: "radial-gradient(circle at 40% 40%, #FFFFFF 0%, #22D3EE 40%, #8B5CF6 80%)",
          boxShadow: "0 0 30px rgba(34,211,238,0.8), 0 0 60px rgba(139,92,246,0.5)",
          position: "absolute",
          top: "28px",
          left: "250px",
        },
      });
  
      // Breathing halo on the soma
      const halo = draft("Soma Halo", {
        durationMs: 1400,
        delayMs: 1500,
        easing: easingPreset("smooth"),
        iterationCount: "infinite",
        direction: "alternate",
        keyframes: [
          kf(0, { opacity: 0.45, scale: 1 }),
          kf(1, { opacity: 0.85, scale: 1.4 }),
        ],
        style: {
          _content: "",
          _tag: "div",
          width: "80px",
          height: "80px",
          borderRadius: "50%",
          border: "1.5px solid rgba(139,92,246,0.55)",
          position: "absolute",
          top: "11px",
          left: "233px",
        },
      });
  
      return [axon1, axon2, spark1, node, halo];
    },
  };
  return neuralSparkTemplate;
})();

// ---- inkDiffuse ----
const inkDiffuseTemplate: TemplateDef = (() => {
  // Ink Diffuse: viscous ink-like blob spreads across the page perimeter
  // then pulls back to reveal content underneath — works great for modal
  // overlays or section headers where content needs a dramatic reveal window.
  const inkDiffuseTemplate: TemplateDef = {
    id: "tpl-ink-diffuse",
    name: "Ink Diffuse",
    category: "transition",
    description: "An ink-like viscous blob seeps along the perimeter of the panel, then contracts — cleanly revealing the content sitting underneath, as if the ink dried and retracted.",
    tags: ["transition", "ink", "diffuse", "blob", "viscous", "seep", "overlay", "reveal"],
    build: () => {
      // Four perimeter blobs that converge then contract.
      const blobs: ReturnType<typeof draft>[] = [];
      const positions = [
        { top: "0", left: "0", borderRadius: "0 0 100% 0", corner: "tl" },
        { top: "0", right: "0", borderRadius: "0 0 0 100%", corner: "tr" },
        { bottom: "0", right: "0", borderRadius: "100% 0 0 0", corner: "br" },
        { bottom: "0", left: "0", borderRadius: "0 100% 0 0", corner: "bl" },
      ];
      for (let i = 0; i < positions.length; i += 1) {
        const p = positions[i];
        blobs.push(
          draft(`Ink Blob ${p.corner.toUpperCase()}`, {
            durationMs: 1700,
            delayMs: i * 90,
            easing: easingPreset("ease-in-out"),
            iterationCount: 1,
            keyframes: [
              // Phase 1: ooze across the perimeter
              kf(0, { scale: 0.2, opacity: 0.9 }),
              kf(0.35, { scale: 1.05, opacity: 0.98 }),
              kf(0.55, { scale: 1.3, opacity: 1 }),
              // Phase 2: contract back to corner (reveal)
              kf(0.7, { scale: 1.2, opacity: 0.95 }),
              kf(0.9, { scale: 0.3, opacity: 0.55 }),
              kf(1, { scale: 0.05, opacity: 0 }),
            ],
            style: {
              _content: "",
              _tag: "div",
              width: "220px",
              height: "220px",
              borderRadius: p.borderRadius,
              background: `radial-gradient(circle at ${p.corner.includes("l") ? "0%" : "100%"} ${p.corner.includes("t") ? "0%" : "100%"}, #0A0A0A 0%, #1F2937 40%, #374151 75%, rgba(55,65,81,0.6) 100%)`,
              position: "absolute",
              top: p.top,
              left: p.left,
              right: p.right,
              bottom: p.bottom,
              mixBlendMode: "multiply",
            } as ComponentDraft["style"],
          }),
        );
      }
      // Central content sits "underneath" and snaps to full opacity once inks retract.
      const content = draft("Revealed Window", {
        durationMs: 1700,
        easing: easingPreset("ease-out"),
        iterationCount: 1,
        keyframes: [
          kf(0, { opacity: 0, scale: 0.9, blur: 12 }),
          kf(0.55, { opacity: 0, scale: 0.94, blur: 10 }),
          kf(0.72, { opacity: 0.8, scale: 1.01, blur: 2 }),
          kf(1, { opacity: 1, scale: 1, blur: 0 }),
        ],
        style: {
          _content: "",
          _tag: "div",
          width: "280px",
          height: "180px",
          borderRadius: "22px",
          background: "linear-gradient(135deg, #F8FAFC 0%, #E2E8F0 50%, #CBD5E1 100%)",
          boxShadow: "0 20px 50px rgba(15,23,42,0.25), inset 0 1px 0 rgba(255,255,255,0.8)",
          border: "1px solid rgba(255,255,255,0.7)",
        },
      });
      return [content, ...blobs];
    },
  };
  return inkDiffuseTemplate;
})();

// ---- plasmaStorm ----
const plasmaStormTemplate: TemplateDef = (() => {
  // Plasma storm: ionized energy gathers from the edges into a contained core,
  // discharging in a brief flare before settling. Conveys raw, contained power.
  const plasmaStormTemplate: TemplateDef = {
    id: "tpl-plasma-storm",
    name: "Plasma Storm",
    category: "entrance",
    description: "Ionized energy swirls inward from the edges into a contained core, flaring once before stabilizing — a high-voltage entrance with electromagnetic tension.",
    tags: ["entrance", "plasma", "energy", "storm", "ionized", "voltage", "electromagnetic"],
    build: () => [
      draft("Plasma Core", {
        durationMs: 1400,
        easing: easingPreset("ease-in-out-cubic"),
        iterationCount: 1,
        keyframes: [
          kf(0, { opacity: 0, scale: 0.1, rotate: -180, blur: 20 }),
          kf(0.3, { opacity: 0.5, scale: 0.45, rotate: -90, blur: 12 }),
          kf(0.6, { opacity: 0.85, scale: 0.92, rotate: -30, blur: 4 }),
          kf(0.78, { opacity: 1, scale: 1.08, rotate: 8, blur: 0 }),
          kf(1, { opacity: 1, scale: 1, rotate: 0, blur: 0 }),
        ],
        style: {
          _content: "",
          _tag: "div",
          width: "160px",
          height: "160px",
          borderRadius: "50%",
          background: "radial-gradient(circle at 50% 50%, #F0ABFC 0%, #C026D3 35%, #7E22CE 65%, #1E1B4B 100%)",
          boxShadow: "0 0 60px rgba(192,38,211,0.55), inset 0 0 40px rgba(240,171,252,0.4)",
        },
      }),
      draft("Energy Halo", {
        durationMs: 1400,
        easing: easingPreset("ease-in-out-cubic"),
        iterationCount: 1,
        keyframes: [
          kf(0, { opacity: 0.8, scale: 2.4, rotate: 360 }),
          kf(0.5, { opacity: 0.4, scale: 1.6, rotate: 180 }),
          kf(0.78, { opacity: 0.9, scale: 1.25, rotate: 60 }),
          kf(1, { opacity: 0, scale: 1.05, rotate: 0 }),
        ],
        style: {
          _content: "",
          _tag: "div",
          width: "200px",
          height: "200px",
          borderRadius: "50%",
          background: "conic-gradient(from 0deg, transparent 0deg, rgba(240,171,252,0.5) 90deg, transparent 180deg, rgba(192,38,211,0.4) 270deg, transparent 360deg)",
          position: "absolute",
          top: "-20px",
          left: "-20px",
          filter: "blur(8px)",
        },
      }),
      draft("Discharge Spark", {
        durationMs: 1400,
        easing: easingPreset("ease-out-cubic"),
        iterationCount: 1,
        keyframes: [
          kf(0, { opacity: 0, scale: 0 }),
          kf(0.7, { opacity: 0, scale: 0 }),
          kf(0.78, { opacity: 1, scale: 1.4 }),
          kf(0.85, { opacity: 0.6, scale: 0.9 }),
          kf(1, { opacity: 0, scale: 1.1 }),
        ],
        style: {
          _content: "",
          _tag: "div",
          width: "180px",
          height: "180px",
          borderRadius: "50%",
          background: "radial-gradient(circle, rgba(255,255,255,1) 0%, rgba(240,171,252,0.6) 30%, transparent 70%)",
          position: "absolute",
          top: "-10px",
          left: "-10px",
        },
      }),
    ],
  };
  return plasmaStormTemplate;
})();

// ---- holographicPrism ----
const holographicPrismTemplate: TemplateDef = (() => {
  // Holographic prism: a faceted prism assembles from light shards, refracting
  // a chromatic spectrum as it solidifies into a crystalline whole.
  const holographicPrismTemplate: TemplateDef = {
    id: "tpl-holographic-prism",
    name: "Holographic Prism",
    category: "entrance",
    description: "Light shards converge into a faceted prism that refracts a chromatic spectrum — a crystalline, holographic entrance with spectral dispersion.",
    tags: ["entrance", "holographic", "prism", "spectrum", "refraction", "crystalline", "chromatic"],
    build: () => [
      draft("Prism Body", {
        durationMs: 1300,
        easing: easingPreset("ease-in-out-cubic"),
        iterationCount: 1,
        keyframes: [
          kf(0, { opacity: 0, scale: 0.2, rotateY: 90, skewX: 30, blur: 10 }),
          kf(0.4, { opacity: 0.6, scale: 0.7, rotateY: 45, skewX: 15, blur: 4 }),
          kf(0.75, { opacity: 0.95, scale: 1.05, rotateY: -8, skewX: -2, blur: 0 }),
          kf(1, { opacity: 1, scale: 1, rotateY: 0, skewX: 0, blur: 0 }),
        ],
        style: {
          _content: "",
          _tag: "div",
          width: "150px",
          height: "150px",
          clipPath: "polygon(50% 0%, 100% 38%, 82% 100%, 18% 100%, 0% 38%)",
          background: "linear-gradient(135deg, rgba(34,211,238,0.3) 0%, rgba(167,139,250,0.4) 50%, rgba(244,114,182,0.3) 100%)",
          backdropFilter: "blur(2px)",
          border: "1px solid rgba(255,255,255,0.4)",
          boxShadow: "0 0 40px rgba(167,139,250,0.5)",
        },
      }),
      draft("Spectrum Fan", {
        durationMs: 1300,
        easing: easingPreset("ease-out-cubic"),
        iterationCount: 1,
        keyframes: [
          kf(0, { opacity: 0, scale: 0.3, rotate: -45 }),
          kf(0.5, { opacity: 0.7, scale: 0.85, rotate: -15 }),
          kf(1, { opacity: 1, scale: 1, rotate: 0 }),
        ],
        style: {
          _content: "",
          _tag: "div",
          width: "200px",
          height: "8px",
          background: "linear-gradient(90deg, #ef4444, #f59e0b, #eab308, #22c55e, #06b6d4, #3b82f6, #a855f7)",
          position: "absolute",
          top: "71px",
          left: "-25px",
          borderRadius: "4px",
          filter: "blur(2px)",
          opacity: 0.85,
        },
      }),
      draft("Inner Glow", {
        durationMs: 1300,
        easing: easingPreset("ease-in-out-cubic"),
        iterationCount: 1,
        keyframes: [
          kf(0, { opacity: 0, scale: 0 }),
          kf(0.6, { opacity: 0.4, scale: 0.7 }),
          kf(1, { opacity: 0.9, scale: 1 }),
        ],
        style: {
          _content: "",
          _tag: "div",
          width: "60px",
          height: "60px",
          borderRadius: "50%",
          background: "radial-gradient(circle, rgba(255,255,255,0.9) 0%, rgba(167,139,250,0.4) 50%, transparent 80%)",
          position: "absolute",
          top: "45px",
          left: "45px",
        },
      }),
    ],
  };
  return holographicPrismTemplate;
})();

// ---- sonicBoom ----
const sonicBoomTemplate: TemplateDef = (() => {
  // Sonic boom: a concentrated point explodes outward in a shockwave ring,
  // leaving the focal element revealed in the wake. Conveys impact and release.
  const sonicBoomTemplate: TemplateDef = {
    id: "tpl-sonic-boom",
    name: "Sonic Boom",
    category: "emphasis",
    description: "A concentrated point detonates into an expanding shockwave ring, revealing the focal element in its wake — a percussive, high-impact emphasis moment.",
    tags: ["emphasis", "sonic", "boom", "shockwave", "impact", "explosion", "percussive"],
    build: () => [
      draft("Focal Element", {
        durationMs: 1100,
        easing: easingPreset("back"),
        iterationCount: 1,
        keyframes: [
          kf(0, { opacity: 0, scale: 0.2 }),
          kf(0.3, { opacity: 0, scale: 0.2 }),
          kf(0.45, { opacity: 1, scale: 1.15 }),
          kf(0.7, { opacity: 1, scale: 0.96 }),
          kf(1, { opacity: 1, scale: 1 }),
        ],
        style: {
          _content: "BOOM",
          _tag: "div",
          width: "180px",
          height: "80px",
          display: "flex",
          alignItems: "center",
          justifyContent: "center",
          borderRadius: "10px",
          background: "linear-gradient(135deg, #F97316 0%, #EF4444 100%)",
          color: "#fff",
          fontWeight: 800,
          fontSize: "28px",
          letterSpacing: "2px",
          boxShadow: "0 12px 40px rgba(239,68,68,0.45)",
        },
      }),
      draft("Shockwave Ring", {
        durationMs: 1100,
        easing: easingPreset("ease-out-cubic"),
        iterationCount: 1,
        keyframes: [
          kf(0, { opacity: 0, scale: 0.1 }),
          kf(0.28, { opacity: 0, scale: 0.1 }),
          kf(0.35, { opacity: 1, scale: 0.4 }),
          kf(0.6, { opacity: 0.6, scale: 1.6 }),
          kf(1, { opacity: 0, scale: 3 }),
        ],
        style: {
          _content: "",
          _tag: "div",
          width: "120px",
          height: "120px",
          borderRadius: "50%",
          border: "4px solid rgba(249,115,22,0.9)",
          position: "absolute",
          top: "-20px",
          left: "30px",
          boxShadow: "0 0 30px rgba(249,115,22,0.6)",
        },
      }),
      draft("Inner Flash", {
        durationMs: 1100,
        easing: easingPreset("ease-out-cubic"),
        iterationCount: 1,
        keyframes: [
          kf(0, { opacity: 0, scale: 0 }),
          kf(0.28, { opacity: 0, scale: 0 }),
          kf(0.34, { opacity: 1, scale: 1.8 }),
          kf(0.5, { opacity: 0.5, scale: 1 }),
          kf(0.7, { opacity: 0, scale: 0.8 }),
        ],
        style: {
          _content: "",
          _tag: "div",
          width: "100px",
          height: "100px",
          borderRadius: "50%",
          background: "radial-gradient(circle, rgba(255,255,255,1) 0%, rgba(254,215,170,0.7) 40%, transparent 75%)",
          position: "absolute",
          top: "10px",
          left: "40px",
        },
      }),
    ],
  };
  return sonicBoomTemplate;
})();

// ---- quantumFlux ----
const quantumFluxTemplate: TemplateDef = (() => {
  // Quantum flux: the element phases between probability states — translucent,
  // multiplied, jittering — before collapsing into a single solid reality.
  const quantumFluxTemplate: TemplateDef = {
    id: "tpl-quantum-flux",
    name: "Quantum Flux",
    category: "transition",
    description: "The element phases between probability states — translucent, duplicated, micro-jittering — before collapsing into a single solid reality. A quantum indeterminacy transition.",
    tags: ["transition", "quantum", "flux", "probability", "collapse", "superposition", "phase"],
    build: () => [
      draft("Flux Body", {
        durationMs: 1200,
        easing: easingPreset("ease-in-out-cubic"),
        iterationCount: 1,
        keyframes: [
          kf(0, { opacity: 0.3, scale: 1, translateX: 0, blur: 6 }),
          kf(0.2, { opacity: 0.5, scale: 1.04, translateX: -4, blur: 4 }),
          kf(0.4, { opacity: 0.4, scale: 0.97, translateX: 5, blur: 5 }),
          kf(0.6, { opacity: 0.55, scale: 1.03, translateX: -3, blur: 3 }),
          kf(0.8, { opacity: 0.85, scale: 1.01, translateX: 1, blur: 1 }),
          kf(1, { opacity: 1, scale: 1, translateX: 0, blur: 0 }),
        ],
        style: {
          _content: "ψ",
          _tag: "div",
          width: "140px",
          height: "140px",
          display: "flex",
          alignItems: "center",
          justifyContent: "center",
          borderRadius: "16px",
          background: "linear-gradient(135deg, #312E81 0%, #6366F1 50%, #06B6D4 100%)",
          color: "rgba(255,255,255,0.95)",
          fontSize: "64px",
          fontWeight: 300,
          boxShadow: "0 8px 32px rgba(99,102,241,0.5)",
        },
      }),
      draft("Echo State A", {
        durationMs: 1200,
        easing: easingPreset("ease-in-out-cubic"),
        iterationCount: 1,
        keyframes: [
          kf(0, { opacity: 0.4, scale: 1, translateX: -12 }),
          kf(0.5, { opacity: 0.25, scale: 1.02, translateX: 8 }),
          kf(1, { opacity: 0, scale: 1, translateX: 0 }),
        ],
        style: {
          _content: "ψ",
          _tag: "div",
          width: "140px",
          height: "140px",
          display: "flex",
          alignItems: "center",
          justifyContent: "center",
          borderRadius: "16px",
          background: "linear-gradient(135deg, rgba(49,46,129,0.4) 0%, rgba(99,102,241,0.4) 50%, rgba(6,182,212,0.4) 100%)",
          color: "rgba(165,180,252,0.6)",
          fontSize: "64px",
          fontWeight: 300,
          position: "absolute",
          top: "0",
          left: "0",
        },
      }),
      draft("Echo State B", {
        durationMs: 1200,
        easing: easingPreset("ease-in-out-cubic"),
        iterationCount: 1,
        keyframes: [
          kf(0, { opacity: 0.35, scale: 1, translateX: 14 }),
          kf(0.5, { opacity: 0.2, scale: 0.98, translateX: -10 }),
          kf(1, { opacity: 0, scale: 1, translateX: 0 }),
        ],
        style: {
          _content: "ψ",
          _tag: "div",
          width: "140px",
          height: "140px",
          display: "flex",
          alignItems: "center",
          justifyContent: "center",
          borderRadius: "16px",
          background: "linear-gradient(135deg, rgba(49,46,129,0.4) 0%, rgba(99,102,241,0.4) 50%, rgba(6,182,212,0.4) 100%)",
          color: "rgba(103,232,249,0.6)",
          fontSize: "64px",
          fontWeight: 300,
          position: "absolute",
          top: "0",
          left: "0",
        },
      }),
    ],
  };
  return quantumFluxTemplate;
})();

// ---- eclipseReveal ----
const eclipseRevealTemplate: TemplateDef = (() => {
  // Eclipse reveal: a dark disc slides across a luminous orb, briefly occluding
  // it before sliding away to reveal the bright element. Conveys cosmic drama.
  const eclipseRevealTemplate: TemplateDef = {
    id: "tpl-eclipse-reveal",
    name: "Eclipse Reveal",
    category: "entrance",
    description: "A shadow disc transits across a luminous orb, briefly eclipsing it before sliding away to reveal the bright element beneath — a cosmic, dramatic entrance with celestial timing.",
    tags: ["entrance", "eclipse", "cosmic", "celestial", "shadow", "transit", "reveal"],
    build: () => [
      draft("Luminous Orb", {
        durationMs: 1600,
        easing: easingPreset("ease-in-out-cubic"),
        iterationCount: 1,
        keyframes: [
          kf(0, { opacity: 0, scale: 0.4 }),
          kf(0.25, { opacity: 0.9, scale: 1 }),
          kf(0.5, { opacity: 0.15, scale: 1 }),
          kf(0.75, { opacity: 0.9, scale: 1 }),
          kf(1, { opacity: 1, scale: 1 }),
        ],
        style: {
          _content: "",
          _tag: "div",
          width: "160px",
          height: "160px",
          borderRadius: "50%",
          background: "radial-gradient(circle at 35% 35%, #FEF3C7 0%, #FBBF24 40%, #F59E0B 70%, #B45309 100%)",
          boxShadow: "0 0 80px rgba(251,191,36,0.6), 0 0 30px rgba(245,158,11,0.5)",
        },
      }),
      draft("Shadow Disc", {
        durationMs: 1600,
        easing: easingPreset("ease-in-out-cubic"),
        iterationCount: 1,
        keyframes: [
          kf(0, { opacity: 0, translateX: -220 }),
          kf(0.2, { opacity: 1, translateX: -160 }),
          kf(0.5, { opacity: 1, translateX: 0 }),
          kf(0.8, { opacity: 1, translateX: 160 }),
          kf(1, { opacity: 0, translateX: 220 }),
        ],
        style: {
          _content: "",
          _tag: "div",
          width: "155px",
          height: "155px",
          borderRadius: "50%",
          background: "radial-gradient(circle at 40% 40%, #1E293B 0%, #0F172A 60%, #000 100%)",
          position: "absolute",
          top: "2px",
          left: "2px",
          boxShadow: "0 0 20px rgba(0,0,0,0.7)",
        },
      }),
      draft("Corona Flare", {
        durationMs: 1600,
        easing: easingPreset("ease-in-out-cubic"),
        iterationCount: 1,
        keyframes: [
          kf(0, { opacity: 0, scale: 0.8 }),
          kf(0.4, { opacity: 0, scale: 0.9 }),
          kf(0.5, { opacity: 1, scale: 1.1 }),
          kf(0.6, { opacity: 0.7, scale: 1.05 }),
          kf(0.8, { opacity: 0, scale: 1 }),
          kf(1, { opacity: 0, scale: 1 }),
        ],
        style: {
          _content: "",
          _tag: "div",
          width: "200px",
          height: "200px",
          borderRadius: "50%",
          background: "radial-gradient(circle, transparent 35%, rgba(251,191,36,0.4) 45%, rgba(245,158,11,0.15) 60%, transparent 75%)",
          position: "absolute",
          top: "-20px",
          left: "-20px",
        },
      }),
    ],
  };
  return eclipseRevealTemplate;
})();

// ---- auroraDrift ----
const auroraDriftTemplate: TemplateDef = (() => {
  // Aurora drift: soft luminous curtains of light flow across the screen
  // like the northern lights, creating an ethereal, calming entrance.
  const auroraDriftTemplate: TemplateDef = {
    id: "tpl-aurora-drift",
    name: "Aurora Drift",
    category: "entrance",
    description: "Soft luminous curtains of light drift across the canvas like the northern lights — an ethereal, calming entrance with organic flow.",
    tags: ["entrance", "aurora", "light", "drift", "ethereal", "organic", "calm", "flow"],
    build: () => [
      // Create 3 curtain layers with different colors, sizes, and delays
      // Layer 1: Green curtain drifting from left
      draft("Aurora Curtain Green", {
        durationMs: 2000,
        delayMs: 0,
        easing: easingPreset("smooth"),
        iterationCount: 1,
        keyframes: [
          kf(0, { opacity: 0, translateX: -300, skewX: -15, scale: 0.8 }),
          kf(0.3, { opacity: 0.6, translateX: -100, skewX: -10, scale: 0.9 }),
          kf(0.7, { opacity: 0.8, translateX: 50, skewX: -5, scale: 1 }),
          kf(1, { opacity: 0.5, translateX: 200, skewX: 0, scale: 1 }),
        ],
        style: {
          _content: "",
          _tag: "div",
          width: "400px",
          height: "300px",
          background: "linear-gradient(135deg, transparent 0%, rgba(34,197,94,0.3) 30%, rgba(74,222,128,0.5) 50%, rgba(34,197,94,0.3) 70%, transparent 100%)",
          borderRadius: "50%",
          filter: "blur(40px)",
          position: "absolute",
          left: "0",
          top: "50px",
        },
      }),
      // Layer 2: Purple curtain drifting from right with delay
      draft("Aurora Curtain Purple", {
        durationMs: 2200,
        delayMs: 400,
        easing: easingPreset("smooth"),
        iterationCount: 1,
        keyframes: [
          kf(0, { opacity: 0, translateX: 300, skewX: 15, scale: 0.8 }),
          kf(0.3, { opacity: 0.5, translateX: 100, skewX: 10, scale: 0.9 }),
          kf(0.7, { opacity: 0.7, translateX: -50, skewX: 5, scale: 1 }),
          kf(1, { opacity: 0.4, translateX: -200, skewX: 0, scale: 1 }),
        ],
        style: {
          _content: "",
          _tag: "div",
          width: "450px",
          height: "350px",
          background: "linear-gradient(225deg, transparent 0%, rgba(168,85,247,0.3) 30%, rgba(192,132,252,0.5) 50%, rgba(168,85,247,0.3) 70%, transparent 100%)",
          borderRadius: "50%",
          filter: "blur(45px)",
          position: "absolute",
          right: "0",
          top: "100px",
        },
      }),
      // Layer 3: Teal curtain center reveal
      draft("Aurora Curtain Teal", {
        durationMs: 1800,
        delayMs: 800,
        easing: easingPreset("smooth"),
        iterationCount: 1,
        keyframes: [
          kf(0, { opacity: 0, scale: 0.3, blur: 60 }),
          kf(0.5, { opacity: 0.6, scale: 0.8, blur: 30 }),
          kf(1, { opacity: 0.3, scale: 1.2, blur: 20 }),
        ],
        style: {
          _content: "",
          _tag: "div",
          width: "500px",
          height: "200px",
          background: "linear-gradient(180deg, transparent 0%, rgba(20,184,166,0.4) 40%, rgba(45,212,191,0.5) 50%, rgba(20,184,166,0.4) 60%, transparent 100%)",
          borderRadius: "50%",
          position: "absolute",
          left: "50%",
          top: "50%",
          transform: "translate(-50%, -50%)",
        },
      }),
    ],
  };
  return auroraDriftTemplate;
})();

// ---- morphingBlob ----
const morphingBlobTemplate: TemplateDef = (() => {
  // Morphing blob: an organic shape that continuously morphs between forms,
  // creating a hypnotic, living presence. Conveys adaptability and life.
  const morphingBlobTemplate: TemplateDef = {
    id: "tpl-morphing-blob",
    name: "Morphing Blob",
    category: "emphasis",
    description: "An organic shape continuously morphs between forms — a hypnotic, living presence that conveys adaptability and organic life.",
    tags: ["emphasis", "morph", "blob", "organic", "liquid", "hypnotic", "living", "shape"],
    build: () => [
      draft("Morph Core", {
        durationMs: 3000,
        delayMs: 0,
        easing: easingPreset("ease-in-out"),
        iterationCount: "infinite",
        direction: "alternate",
        keyframes: [
          kf(0, { scale: 1, rotate: 0, borderRadius: "60% 40% 30% 70% / 60% 30% 70% 40%" }),
          kf(0.25, { scale: 1.1, rotate: 90, borderRadius: "30% 60% 70% 40% / 50% 60% 30% 60%" }),
          kf(0.5, { scale: 0.95, rotate: 180, borderRadius: "50% 50% 20% 80% / 25% 80% 20% 75%" }),
          kf(0.75, { scale: 1.05, rotate: 270, borderRadius: "70% 30% 50% 50% / 30% 50% 70% 70%" }),
          kf(1, { scale: 1, rotate: 360, borderRadius: "40% 60% 70% 30% / 40% 70% 30% 60%" }),
        ],
        style: {
          _content: "",
          _tag: "div",
          width: "200px",
          height: "200px",
          background: "linear-gradient(135deg, #6366f1 0%, #8b5cf6 50%, #ec4899 100%)",
          borderRadius: "60% 40% 30% 70% / 60% 30% 70% 40%",
          boxShadow: "0 0 60px rgba(139,92,246,0.4)",
        },
      }),
      draft("Morph Glow", {
        durationMs: 3000,
        delayMs: 200,
        easing: easingPreset("ease-in-out"),
        iterationCount: "infinite",
        direction: "alternate",
        keyframes: [
          kf(0, { opacity: 0.3, scale: 1.3, rotate: 0 }),
          kf(0.5, { opacity: 0.6, scale: 1.5, rotate: 180 }),
          kf(1, { opacity: 0.2, scale: 1.2, rotate: 360 }),
        ],
        style: {
          _content: "",
          _tag: "div",
          width: "240px",
          height: "240px",
          background: "radial-gradient(circle, rgba(139,92,246,0.4) 0%, transparent 70%)",
          borderRadius: "50%",
          position: "absolute",
          top: "-20px",
          left: "-20px",
        },
      }),
    ],
  };
  return morphingBlobTemplate;
})();

// ---- neuralBloom ----
const neuralBloomTemplate: TemplateDef = (() => {
  // Neural bloom: signals propagate outward like a neural network firing
  const neuralBloomTemplate: TemplateDef = {
    id: "tpl-neural-bloom",
    name: "Neural Bloom",
    category: "entrance",
    description: "Electrical signals propagate outward from a center node like neurons firing — a pulsing, network-like entrance that conveys intelligence and connection.",
    tags: ["entrance", "neural", "bloom", "signal", "network", "pulse", "intelligence", "fire"],
    build: () => [
      // Core neuron firing pulse
      draft("Neural Core", {
        durationMs: 1200,
        delayMs: 0,
        easing: easingPreset("ease-out"),
        iterationCount: "infinite",
        keyframes: [
          kf(0, { scale: 0.3, opacity: 0.2 }),
          kf(0.2, { scale: 1.2, opacity: 1 }),
          kf(0.5, { scale: 0.8, opacity: 0.6 }),
          kf(0.8, { scale: 1.1, opacity: 0.9 }),
          kf(1, { scale: 0.3, opacity: 0.2 }),
        ],
        style: {
          _content: "",
          _tag: "div",
          width: "80px",
          height: "80px",
          background: "radial-gradient(circle, rgba(99,102,241,1) 0%, rgba(99,102,241,0.6) 40%, transparent 70%)",
          borderRadius: "50%",
          boxShadow: "0 0 30px rgba(99,102,241,0.8), 0 0 60px rgba(139,92,246,0.4)",
          position: "absolute",
          left: "50%",
          top: "50%",
          transform: "translate(-50%, -50%)",
        },
      }),
      // Signal ring propagation
      draft("Signal Ring A", {
        durationMs: 1500,
        delayMs: 100,
        easing: easingPreset("ease-out"),
        iterationCount: "infinite",
        keyframes: [
          kf(0, { scale: 0.5, opacity: 1 }),
          kf(0.6, { scale: 2, opacity: 0.3 }),
          kf(1, { scale: 3, opacity: 0 }),
        ],
        style: {
          _content: "",
          _tag: "div",
          width: "100px",
          height: "100px",
          border: "2px solid rgba(99,102,241,0.8)",
          borderRadius: "50%",
          position: "absolute",
          left: "50%",
          top: "50%",
          transform: "translate(-50%, -50%)",
        },
      }),
      // Signal ring B with delay
      draft("Signal Ring B", {
        durationMs: 1500,
        delayMs: 400,
        easing: easingPreset("ease-out"),
        iterationCount: "infinite",
        keyframes: [
          kf(0, { scale: 0.5, opacity: 1 }),
          kf(0.6, { scale: 2, opacity: 0.3 }),
          kf(1, { scale: 3, opacity: 0 }),
        ],
        style: {
          _content: "",
          _tag: "div",
          width: "100px",
          height: "100px",
          border: "2px solid rgba(139,92,246,0.8)",
          borderRadius: "50%",
          position: "absolute",
          left: "50%",
          top: "50%",
          transform: "translate(-50%, -50%)",
        },
      }),
      // Signal ring C with longer delay
      draft("Signal Ring C", {
        durationMs: 1500,
        delayMs: 700,
        easing: easingPreset("ease-out"),
        iterationCount: "infinite",
        keyframes: [
          kf(0, { scale: 0.5, opacity: 1 }),
          kf(0.6, { scale: 2, opacity: 0.3 }),
          kf(1, { scale: 3, opacity: 0 }),
        ],
        style: {
          _content: "",
          _tag: "div",
          width: "100px",
          height: "100px",
          border: "2px solid rgba(168,85,247,0.8)",
          borderRadius: "50%",
          position: "absolute",
          left: "50%",
          top: "50%",
          transform: "translate(-50%, -50%)",
        },
      }),
    ],
  };
  return neuralBloomTemplate;
})();

// ---- liquidChrome ----
const liquidChromeTemplate: TemplateDef = (() => {
  // Liquid chrome: mercury-like fluid metal with chromatic shimmer
  const liquidChromeTemplate: TemplateDef = {
    id: "tpl-liquid-chrome",
    name: "Liquid Chrome",
    category: "emphasis",
    description: "Mercury-like fluid metal with chromatic aberration shifts — a premium, reflective emphasis that conveys polish and sophistication.",
    tags: ["emphasis", "liquid", "chrome", "metallic", "chromatic", "shimmer", "reflective", "premium"],
    build: () => [
      // Main chrome blob
      draft("Chrome Blob", {
        durationMs: 2500,
        delayMs: 0,
        easing: easingPreset("ease-in-out"),
        iterationCount: "infinite",
        direction: "alternate",
        keyframes: [
          kf(0, { scale: 0.9, skewX: -3, rotate: -2 }),
          kf(0.25, { scale: 1.05, skewX: 2, rotate: 1 }),
          kf(0.5, { scale: 0.95, skewX: -2, rotate: -1 }),
          kf(0.75, { scale: 1.02, skewX: 3, rotate: 2 }),
          kf(1, { scale: 0.9, skewX: -3, rotate: -2 }),
        ],
        style: {
          _content: "",
          _tag: "div",
          width: "180px",
          height: "180px",
          background: "conic-gradient(from 0deg, #e5e7eb, #9ca3af, #4b5563, #d1d5db, #f3f4f6, #6b7280, #e5e7eb)",
          borderRadius: "45% 55% 52% 48% / 50% 48% 52% 50%",
          boxShadow: "0 0 40px rgba(255,255,255,0.4), inset 0 0 30px rgba(255,255,255,0.3), inset 0 -20px 40px rgba(0,0,0,0.2)",
          position: "absolute",
          left: "50%",
          top: "50%",
          transform: "translate(-50%, -50%)",
        },
      }),
      // Chromatic edge glow
      draft("Chrome Edge Glow", {
        durationMs: 2000,
        delayMs: 200,
        easing: easingPreset("ease-in-out"),
        iterationCount: "infinite",
        direction: "alternate",
        keyframes: [
          kf(0, { opacity: 0.5, scale: 1.1 }),
          kf(0.5, { opacity: 0.8, scale: 1.2 }),
          kf(1, { opacity: 0.5, scale: 1.1 }),
        ],
        style: {
          _content: "",
          _tag: "div",
          width: "200px",
          height: "200px",
          background: "radial-gradient(ellipse at center, transparent 30%, rgba(255,255,255,0.3) 40%, transparent 60%)",
          borderRadius: "50%",
          position: "absolute",
          left: "50%",
          top: "50%",
          transform: "translate(-50%, -50%)",
        },
      }),
      // Color shift overlay
      draft("Chrome Color Shift", {
        durationMs: 3000,
        delayMs: 0,
        easing: easingPreset("linear"),
        iterationCount: "infinite",
        keyframes: [
          kf(0, { opacity: 0.15, rotate: 0 }),
          kf(0.5, { opacity: 0.25, rotate: 180 }),
          kf(1, { opacity: 0.15, rotate: 360 }),
        ],
        style: {
          _content: "",
          _tag: "div",
          width: "190px",
          height: "190px",
          background: "conic-gradient(from 0deg, transparent, rgba(239,68,68,0.3), transparent, rgba(59,130,246,0.3), transparent, rgba(16,185,129,0.3), transparent)",
          borderRadius: "50%",
          mixBlendMode: "overlay",
          position: "absolute",
          left: "50%",
          top: "50%",
          transform: "translate(-50%, -50%)",
        },
      }),
    ],
  };
  return liquidChromeTemplate;
})();

// ---- quantumWave ----
const quantumWaveTemplate: TemplateDef = (() => {
  // Quantum wave: probability density wave function with collapse visualization
  const quantumWaveTemplate: TemplateDef = {
    id: "tpl-quantum-wave",
    name: "Quantum Wave",
    category: "entrance",
    description: "A probability density wave that collapses into form — a quantum-inspired entrance that visualizes the transition from potential to actual.",
    tags: ["entrance", "quantum", "wave", "probability", "collapse", "particle", "physics", "scientific"],
    build: () => [
      // Wave function oscillating
      draft("Quantum Wave A", {
        durationMs: 1800,
        delayMs: 0,
        easing: easingPreset("linear"),
        iterationCount: "infinite",
        keyframes: [
          kf(0, { translateX: -100, opacity: 0 }),
          kf(0.1, { opacity: 1 }),
          kf(0.5, { translateX: 100, opacity: 0.7 }),
          kf(0.9, { opacity: 1 }),
          kf(1, { translateX: -100, opacity: 0 }),
        ],
        style: {
          _content: "",
          _tag: "div",
          width: "6px",
          height: "200px",
          background: "linear-gradient(180deg, transparent 0%, rgba(59,130,246,0.8) 30%, rgba(99,102,241,1) 50%, rgba(59,130,246,0.8) 70%, transparent 100%)",
          borderRadius: "3px",
          position: "absolute",
          left: "30%",
          top: "50%",
          filter: "blur(2px)",
        },
      }),
      draft("Quantum Wave B", {
        durationMs: 1800,
        delayMs: 200,
        easing: easingPreset("linear"),
        iterationCount: "infinite",
        keyframes: [
          kf(0, { translateX: -80, opacity: 0 }),
          kf(0.1, { opacity: 0.8 }),
          kf(0.5, { translateX: 80, opacity: 0.5 }),
          kf(0.9, { opacity: 0.8 }),
          kf(1, { translateX: -80, opacity: 0 }),
        ],
        style: {
          _content: "",
          _tag: "div",
          width: "4px",
          height: "160px",
          background: "linear-gradient(180deg, transparent 0%, rgba(139,92,246,0.8) 30%, rgba(168,85,247,1) 50%, rgba(139,92,246,0.8) 70%, transparent 100%)",
          borderRadius: "2px",
          position: "absolute",
          left: "50%",
          top: "50%",
          filter: "blur(2px)",
        },
      }),
      draft("Quantum Wave C", {
        durationMs: 1800,
        delayMs: 400,
        easing: easingPreset("linear"),
        iterationCount: "infinite",
        keyframes: [
          kf(0, { translateX: -120, opacity: 0 }),
          kf(0.1, { opacity: 0.6 }),
          kf(0.5, { translateX: 120, opacity: 0.4 }),
          kf(0.9, { opacity: 0.6 }),
          kf(1, { translateX: -120, opacity: 0 }),
        ],
        style: {
          _content: "",
          _tag: "div",
          width: "8px",
          height: "180px",
          background: "linear-gradient(180deg, transparent 0%, rgba(34,211,238,0.8) 30%, rgba(6,182,212,1) 50%, rgba(34,211,238,0.8) 70%, transparent 100%)",
          borderRadius: "4px",
          position: "absolute",
          left: "70%",
          top: "50%",
          filter: "blur(2px)",
        },
      }),
      // Particle collapse
      draft("Quantum Particle", {
        durationMs: 600,
        delayMs: 1200,
        easing: easingPreset("ease-out-cubic"),
        iterationCount: 1,
        keyframes: [
          kf(0, { scale: 0.2, opacity: 0 }),
          kf(0.6, { scale: 1.3, opacity: 1 }),
          kf(1, { scale: 1, opacity: 1 }),
        ],
        style: {
          _content: "",
          _tag: "div",
          width: "60px",
          height: "60px",
          background: "radial-gradient(circle, #ffffff 0%, #818cf8 30%, #6366f1 60%, transparent 80%)",
          borderRadius: "50%",
          boxShadow: "0 0 30px rgba(99,102,241,0.9), 0 0 60px rgba(139,92,246,0.5)",
          position: "absolute",
          left: "50%",
          top: "50%",
          transform: "translate(-50%, -50%)",
        },
      }),
    ],
  };
  return quantumWaveTemplate;
})();

// ---- organicPulse ----
const organicPulseTemplate: TemplateDef = (() => {
  // Organic pulse: biologically-inspired heartbeat with breathing rhythm
  const organicPulseTemplate: TemplateDef = {
    id: "tpl-organic-pulse",
    name: "Organic Pulse",
    category: "emphasis",
    description: "A biologically-inspired pulsing rhythm with authentic heartbeat cadence — a living, breathing emphasis that feels naturally organic.",
    tags: ["emphasis", "organic", "pulse", "heartbeat", "breathing", "biological", "living", "rhythm"],
    build: () => [
      // Primary heartbeat pulse (lub-dub pattern)
      draft("Heartbeat Primary", {
        durationMs: 1000,
        delayMs: 0,
        easing: easingPreset("ease-in-out"),
        iterationCount: "infinite",
        keyframes: [
          kf(0, { scale: 1, opacity: 0.9 }),
          kf(0.1, { scale: 1.15, opacity: 1 }),
          kf(0.2, { scale: 1.05, opacity: 0.95 }),
          kf(0.35, { scale: 1.2, opacity: 1 }),
          kf(0.5, { scale: 1, opacity: 0.9 }),
          kf(1, { scale: 1, opacity: 0.9 }),
        ],
        style: {
          _content: "",
          _tag: "div",
          width: "120px",
          height: "120px",
          background: "radial-gradient(circle, rgba(16,185,129,0.9) 0%, rgba(5,150,105,0.7) 40%, rgba(6,78,59,0.5) 70%, transparent 100%)",
          borderRadius: "50%",
          boxShadow: "0 0 40px rgba(16,185,129,0.6), 0 0 80px rgba(16,185,129,0.3)",
          position: "absolute",
          left: "50%",
          top: "50%",
          transform: "translate(-50%, -50%)",
        },
      }),
      // Secondary breathing ring
      draft("Breathing Ring", {
        durationMs: 4000,
        delayMs: 0,
        easing: easingPreset("ease-in-out"),
        iterationCount: "infinite",
        direction: "alternate",
        keyframes: [
          kf(0, { scale: 1, opacity: 0.3 }),
          kf(0.5, { scale: 1.3, opacity: 0.6 }),
          kf(1, { scale: 1, opacity: 0.3 }),
        ],
        style: {
          _content: "",
          _tag: "div",
          width: "150px",
          height: "150px",
          border: "3px solid rgba(16,185,129,0.6)",
          borderRadius: "50%",
          position: "absolute",
          left: "50%",
          top: "50%",
          transform: "translate(-50%, -50%)",
        },
      }),
      // Tertiary aura
      draft("Bio Aura", {
        durationMs: 3000,
        delayMs: 500,
        easing: easingPreset("ease-in-out"),
        iterationCount: "infinite",
        direction: "alternate",
        keyframes: [
          kf(0, { scale: 0.95, opacity: 0.2 }),
          kf(0.5, { scale: 1.1, opacity: 0.4 }),
          kf(1, { scale: 0.95, opacity: 0.2 }),
        ],
        style: {
          _content: "",
          _tag: "div",
          width: "200px",
          height: "200px",
          background: "radial-gradient(circle, transparent 40%, rgba(16,185,129,0.15) 60%, transparent 80%)",
          borderRadius: "50%",
          position: "absolute",
          left: "50%",
          top: "50%",
          transform: "translate(-50%, -50%)",
        },
      }),
    ],
  };
  return organicPulseTemplate;
})();

// ---- silkWeave ----
const silkWeaveTemplate: TemplateDef = (() => {
  // Silk weave: flowing silk fabric with woven thread patterns
  const silkWeaveTemplate: TemplateDef = {
    id: "tpl-silk-weave",
    name: "Silk Weave",
    category: "transition",
    description: "Flowing silk fabric with woven thread patterns that ripple across the canvas — a luxurious, tactile transition that conveys craft and elegance.",
    tags: ["transition", "silk", "weave", "fabric", "luxury", "tactile", "ripple", "elegant"],
    build: () => [
      // Silk fabric ripple
      draft("Silk Fabric A", {
        durationMs: 2000,
        delayMs: 0,
        easing: easingPreset("ease-in-out"),
        iterationCount: "infinite",
        keyframes: [
          kf(0, { skewX: -5, translateY: 0 }),
          kf(0.25, { skewX: 3, translateY: -8 }),
          kf(0.5, { skewX: -3, translateY: 4 }),
          kf(0.75, { skewX: 5, translateY: -4 }),
          kf(1, { skewX: -5, translateY: 0 }),
        ],
        style: {
          _content: "",
          _tag: "div",
          width: "300px",
          height: "200px",
          background: "linear-gradient(135deg, rgba(236,72,153,0.3) 0%, rgba(244,114,182,0.5) 25%, rgba(251,207,232,0.6) 50%, rgba(244,114,182,0.5) 75%, rgba(236,72,153,0.3) 100%)",
          borderRadius: "20px",
          boxShadow: "0 10px 40px rgba(236,72,153,0.3), inset 0 0 30px rgba(255,255,255,0.2)",
          position: "absolute",
          left: "10%",
          top: "20%",
        },
      }),
      // Thread weave pattern overlay
      draft("Silk Weave Pattern", {
        durationMs: 3000,
        delayMs: 0,
        easing: easingPreset("linear"),
        iterationCount: "infinite",
        keyframes: [
          kf(0, { opacity: 0.3, translateX: -20 }),
          kf(0.5, { opacity: 0.5, translateX: 20 }),
          kf(1, { opacity: 0.3, translateX: -20 }),
        ],
        style: {
          _content: "",
          _tag: "div",
          width: "320px",
          height: "220px",
          backgroundImage: `repeating-linear-gradient(
            90deg,
            transparent,
            transparent 8px,
            rgba(255,255,255,0.15) 8px,
            rgba(255,255,255,0.15) 9px
          ), repeating-linear-gradient(
            0deg,
            transparent,
            transparent 8px,
            rgba(255,255,255,0.1) 8px,
            rgba(255,255,255,0.1) 9px
          )`,
          borderRadius: "20px",
          mixBlendMode: "overlay",
          position: "absolute",
          left: "10%",
          top: "20%",
        },
      }),
      // Secondary silk layer
      draft("Silk Fabric B", {
        durationMs: 2500,
        delayMs: 300,
        easing: easingPreset("ease-in-out"),
        iterationCount: "infinite",
        keyframes: [
          kf(0, { skewX: 4, translateY: 0 }),
          kf(0.3, { skewX: -3, translateY: 6 }),
          kf(0.6, { skewX: 4, translateY: -4 }),
          kf(1, { skewX: -4, translateY: 0 }),
        ],
        style: {
          _content: "",
          _tag: "div",
          width: "280px",
          height: "180px",
          background: "linear-gradient(225deg, rgba(251,113,133,0.3) 0%, rgba(253,164,175,0.5) 25%, rgba(254,205,211,0.6) 50%, rgba(253,164,175,0.5) 75%, rgba(251,113,133,0.3) 100%)",
          borderRadius: "16px",
          boxShadow: "0 10px 40px rgba(251,113,133,0.3), inset 0 0 20px rgba(255,255,255,0.15)",
          mixBlendMode: "screen",
          position: "absolute",
          right: "10%",
          bottom: "20%",
        },
      }),
    ],
  };
  return silkWeaveTemplate;
})();

// ---- crystallineShatter ----
const crystallineShatterTemplate: TemplateDef = (() => {
  // Crystalline shatter: geometric shards scatter outward in a crystalline pattern
  const crystallineShatterTemplate: TemplateDef = {
    id: "tpl-crystalline-shatter",
    name: "Crystalline Shatter",
    category: "exit",
    description: "Geometric crystal shards scatter outward in a sharp, angular pattern — a dramatic exit that conveys fragmentation and release.",
    tags: ["exit", "crystal", "shatter", "shard", "geometric", "angular", "dramatic", "fragment"],
    build: () => [
      draft("Crystal Shard TL", {
        durationMs: 800,
        delayMs: 0,
        easing: easingPreset("ease-in-cubic"),
        iterationCount: 1,
        keyframes: [
          kf(0, { opacity: 1, translateX: 0, translateY: 0, rotate: 0, scale: 1 }),
          kf(1, { opacity: 0, translateX: -120, translateY: -80, rotate: -45, scale: 0.3 }),
        ],
        style: {
          _content: "",
          _tag: "div",
          width: "40px",
          height: "40px",
          background: "linear-gradient(135deg, #67e8f9 0%, #06b6d4 50%, #0891b2 100%)",
          clipPath: "polygon(50% 0%, 100% 50%, 50% 100%, 0% 50%)",
          boxShadow: "0 0 20px rgba(6,182,212,0.6)",
          position: "absolute",
          left: "45%",
          top: "40%",
        },
      }),
      draft("Crystal Shard TR", {
        durationMs: 800,
        delayMs: 50,
        easing: easingPreset("ease-in-cubic"),
        iterationCount: 1,
        keyframes: [
          kf(0, { opacity: 1, translateX: 0, translateY: 0, rotate: 0, scale: 1 }),
          kf(1, { opacity: 0, translateX: 120, translateY: -80, rotate: 45, scale: 0.3 }),
        ],
        style: {
          _content: "",
          _tag: "div",
          width: "35px",
          height: "35px",
          background: "linear-gradient(225deg, #a5f3fc 0%, #22d3ee 50%, #06b6d4 100%)",
          clipPath: "polygon(50% 0%, 100% 38%, 82% 100%, 18% 100%, 0% 38%)",
          position: "absolute",
          left: "50%",
          top: "40%",
        },
      }),
      draft("Crystal Shard BL", {
        durationMs: 750,
        delayMs: 80,
        easing: easingPreset("ease-in-cubic"),
        iterationCount: 1,
        keyframes: [
          kf(0, { opacity: 1, translateX: 0, translateY: 0, rotate: 0, scale: 1 }),
          kf(1, { opacity: 0, translateX: -100, translateY: 100, rotate: -30, scale: 0.4 }),
        ],
        style: {
          _content: "",
          _tag: "div",
          width: "45px",
          height: "45px",
          background: "linear-gradient(45deg, #67e8f9 0%, #0e7490 100%)",
          clipPath: "polygon(20% 0%, 80% 0%, 100% 100%, 0% 100%)",
          position: "absolute",
          left: "45%",
          top: "50%",
        },
      }),
      draft("Crystal Shard BR", {
        durationMs: 800,
        delayMs: 60,
        easing: easingPreset("ease-in-cubic"),
        iterationCount: 1,
        keyframes: [
          kf(0, { opacity: 1, translateX: 0, translateY: 0, rotate: 0, scale: 1 }),
          kf(1, { opacity: 0, translateX: 100, translateY: 100, rotate: 30, scale: 0.3 }),
        ],
        style: {
          _content: "",
          _tag: "div",
          width: "38px",
          height: "38px",
          background: "linear-gradient(315deg, #cffafe 0%, #06b6d4 100%)",
          clipPath: "polygon(50% 0%, 100% 50%, 50% 100%, 0% 50%)",
          boxShadow: "0 0 15px rgba(34,211,238,0.5)",
          position: "absolute",
          left: "50%",
          top: "50%",
        },
      }),
      draft("Crystal Core Burst", {
        durationMs: 400,
        delayMs: 0,
        easing: easingPreset("ease-out-cubic"),
        iterationCount: 1,
        keyframes: [
          kf(0, { opacity: 1, scale: 1 }),
          kf(0.5, { opacity: 0.8, scale: 1.4 }),
          kf(1, { opacity: 0, scale: 2 }),
        ],
        style: {
          _content: "",
          _tag: "div",
          width: "60px",
          height: "60px",
          background: "radial-gradient(circle, #ffffff 0%, #22d3ee 30%, transparent 70%)",
          borderRadius: "50%",
          position: "absolute",
          left: "47%",
          top: "47%",
        },
      }),
    ],
  };
  return crystallineShatterTemplate;
})();

// ---- gravitationalPull ----
const gravitationalPullTemplate: TemplateDef = (() => {
  // Gravitational pull: elements spiral inward toward a gravitational center
  const gravitationalPullTemplate: TemplateDef = {
    id: "tpl-gravitational-pull",
    name: "Gravitational Pull",
    category: "entrance",
    description: "Elements spiral inward toward a gravitational center, accelerating as they approach — a physics-inspired entrance that conveys attraction and convergence.",
    tags: ["entrance", "gravity", "spiral", "pull", "attract", "converge", "physics", "orbit"],
    build: () => [
      draft("Orbit Body Alpha", {
        durationMs: 1500,
        delayMs: 0,
        easing: easingPreset("ease-in-cubic"),
        iterationCount: 1,
        keyframes: [
          kf(0, { translateX: 200, translateY: -200, rotate: 0, scale: 0.5, opacity: 0 }),
          kf(0.3, { opacity: 0.6, scale: 0.7 }),
          kf(0.7, { translateX: 50, translateY: -50, rotate: 270, scale: 0.9, opacity: 0.9 }),
          kf(1, { translateX: 0, translateY: 0, rotate: 360, scale: 1, opacity: 1 }),
        ],
        style: {
          _content: "",
          _tag: "div",
          width: "60px",
          height: "60px",
          background: "radial-gradient(circle, #fbbf24 0%, #f59e0b 50%, #d97706 100%)",
          borderRadius: "50%",
          boxShadow: "0 0 30px rgba(251,191,36,0.6)",
          position: "absolute",
          left: "45%",
          top: "45%",
        },
      }),
      draft("Orbit Body Beta", {
        durationMs: 1200,
        delayMs: 200,
        easing: easingPreset("ease-in-cubic"),
        iterationCount: 1,
        keyframes: [
          kf(0, { translateX: -180, translateY: 180, rotate: 0, scale: 0.4, opacity: 0 }),
          kf(0.3, { opacity: 0.5, scale: 0.6 }),
          kf(0.7, { translateX: -40, translateY: 40, rotate: -270, scale: 0.85, opacity: 0.8 }),
          kf(1, { translateX: 0, translateY: 0, rotate: -360, scale: 1, opacity: 1 }),
        ],
        style: {
          _content: "",
          _tag: "div",
          width: "50px",
          height: "50px",
          background: "radial-gradient(circle, #60a5fa 0%, #3b82f6 50%, #1d4ed8 100%)",
          borderRadius: "50%",
          boxShadow: "0 0 25px rgba(96,165,250,0.5)",
          position: "absolute",
          left: "47%",
          top: "47%",
        },
      }),
      draft("Gravity Center", {
        durationMs: 1000,
        delayMs: 0,
        easing: easingPreset("ease-out"),
        iterationCount: 1,
        keyframes: [
          kf(0, { scale: 0, opacity: 0 }),
          kf(0.5, { scale: 1.5, opacity: 0.5 }),
          kf(1, { scale: 1, opacity: 1 }),
        ],
        style: {
          _content: "",
          _tag: "div",
          width: "100px",
          height: "100px",
          background: "radial-gradient(circle, #ffffff 0%, rgba(255,255,255,0.3) 30%, transparent 70%)",
          borderRadius: "50%",
          position: "absolute",
          left: "43%",
          top: "43%",
        },
      }),
      draft("Gravity Well Ring", {
        durationMs: 2000,
        delayMs: 0,
        easing: easingPreset("ease-in-out"),
        iterationCount: 1,
        keyframes: [
          kf(0, { scale: 3, opacity: 0, rotate: 0 }),
          kf(0.5, { scale: 1.5, opacity: 0.4, rotate: 180 }),
          kf(1, { scale: 0.5, opacity: 0, rotate: 360 }),
        ],
        style: {
          _content: "",
          _tag: "div",
          width: "200px",
          height: "200px",
          border: "2px solid rgba(251,191,36,0.3)",
          borderRadius: "50%",
          position: "absolute",
          left: "35%",
          top: "35%",
        },
      }),
    ],
  };
  return gravitationalPullTemplate;
})();

// ---- echoRipple ----
const echoRippleTemplate: TemplateDef = (() => {
  // Echo ripple: concentric waves ripple outward in a repeating echo pattern
  const echoRippleTemplate: TemplateDef = {
    id: "tpl-echo-ripple",
    name: "Echo Ripple",
    category: "emphasis",
    description: "Concentric waves ripple outward in a repeating echo pattern — a resonant, spatial emphasis that conveys impact and reverberation.",
    tags: ["emphasis", "echo", "ripple", "wave", "concentric", "resonance", "impact", "reverberation"],
    build: () => [
      draft("Ripple Core", {
        durationMs: 600,
        delayMs: 0,
        easing: easingPreset("ease-out"),
        iterationCount: 1,
        keyframes: [
          kf(0, { scale: 0.5, opacity: 1 }),
          kf(1, { scale: 1, opacity: 0.8 }),
        ],
        style: {
          _content: "",
          _tag: "div",
          width: "80px",
          height: "80px",
          background: "radial-gradient(circle, #818cf8 0%, #6366f1 50%, transparent 80%)",
          borderRadius: "50%",
          boxShadow: "0 0 30px rgba(99,102,241,0.6)",
          position: "absolute",
          left: "50%",
          top: "50%",
          transform: "translate(-50%, -50%)",
        },
      }),
      draft("Ripple Wave 1", {
        durationMs: 1200,
        delayMs: 0,
        easing: easingPreset("ease-out"),
        iterationCount: 1,
        keyframes: [
          kf(0, { scale: 0.5, opacity: 0.8 }),
          kf(1, { scale: 3, opacity: 0 }),
        ],
        style: {
          _content: "",
          _tag: "div",
          width: "80px",
          height: "80px",
          border: "2px solid rgba(99,102,241,0.6)",
          borderRadius: "50%",
          position: "absolute",
          left: "50%",
          top: "50%",
          transform: "translate(-50%, -50%)",
        },
      }),
      draft("Ripple Wave 2", {
        durationMs: 1200,
        delayMs: 300,
        easing: easingPreset("ease-out"),
        iterationCount: 1,
        keyframes: [
          kf(0, { scale: 0.5, opacity: 0.6 }),
          kf(1, { scale: 3, opacity: 0 }),
        ],
        style: {
          _content: "",
          _tag: "div",
          width: "80px",
          height: "80px",
          border: "2px solid rgba(129,140,248,0.5)",
          borderRadius: "50%",
          position: "absolute",
          left: "50%",
          top: "50%",
          transform: "translate(-50%, -50%)",
        },
      }),
      draft("Ripple Wave 3", {
        durationMs: 1200,
        delayMs: 600,
        easing: easingPreset("ease-out"),
        iterationCount: 1,
        keyframes: [
          kf(0, { scale: 0.5, opacity: 0.4 }),
          kf(1, { scale: 3, opacity: 0 }),
        ],
        style: {
          _content: "",
          _tag: "div",
          width: "80px",
          height: "80px",
          border: "2px solid rgba(165,180,252,0.4)",
          borderRadius: "50%",
          position: "absolute",
          left: "50%",
          top: "50%",
          transform: "translate(-50%, -50%)",
        },
      }),
    ],
  };
  return echoRippleTemplate;
})();

// ---- prismRefract ----
const prismRefractTemplate: TemplateDef = (() => {
  // Prism Refract: a white light beam enters a glass prism and splits into red, green, and blue beams that spread outward
  const prismRefractTemplate: TemplateDef = {
    id: "tpl-prism-refract",
    name: "Prism Refract",
    category: "emphasis",
    description:
      "A white light beam enters a glass prism and refracts into spreading red, green, and blue beams — a luminous emphasis that conveys spectral separation and colorful dispersion.",
    tags: ["emphasis", "prism", "light", "rainbow", "refract", "spectrum", "split", "colorful"],
    build: () => [
      draft("White Light Beam", {
        durationMs: 900,
        easing: easingPreset("ease-out"),
        iterationCount: 1,
        keyframes: [
          kf(0, { opacity: 0, scaleX: 0.2 }),
          kf(0.4, { opacity: 1, scaleX: 1 }),
          kf(1, { opacity: 1, scaleX: 1 }),
        ],
        style: {
          _content: "",
          _tag: "div",
          width: "130px",
          height: "6px",
          background: "linear-gradient(90deg, rgba(255,255,255,0) 0%, #ffffff 70%, #ffffff 100%)",
          boxShadow: "0 0 14px rgba(255,255,255,0.85)",
          position: "absolute",
          top: "127px",
          left: "20px",
          transformOrigin: "left center",
        },
      }),
      draft("Prism Triangle", {
        durationMs: 1100,
        easing: easingPreset("ease-in-out"),
        iterationCount: 1,
        keyframes: [
          kf(0, { opacity: 0, rotate: -18, scale: 0.6 }),
          kf(0.5, { opacity: 1, rotate: 0, scale: 1 }),
          kf(1, { opacity: 1, rotate: 0, scale: 1 }),
        ],
        style: {
          _content: "",
          _tag: "div",
          width: "0",
          height: "0",
          borderLeft: "50px solid transparent",
          borderRight: "50px solid transparent",
          borderBottom: "90px solid rgba(190,210,255,0.32)",
          position: "absolute",
          top: "85px",
          left: "150px",
          filter: "drop-shadow(0 0 10px rgba(150,180,255,0.55))",
          transformOrigin: "center center",
        },
      }),
      draft("Spectrum Beams", {
        durationMs: 900,
        delayMs: 450,
        easing: easingPreset("ease-out"),
        iterationCount: 1,
        keyframes: [
          kf(0, { opacity: 0, scaleX: 0.1 }),
          kf(0.6, { opacity: 0.95, scaleX: 1 }),
          kf(1, { opacity: 0.95, scaleX: 1 }),
        ],
        style: {
          _content: "",
          _tag: "div",
          width: "160px",
          height: "100px",
          background:
            "conic-gradient(from -22deg at 0% 50%, #ff3b3b 0deg 8deg, rgba(255,59,59,0) 8deg 18deg, #3bff7a 18deg 26deg, rgba(59,255,122,0) 26deg 36deg, #3b8aff 36deg 44deg, rgba(59,138,255,0) 44deg)",
          clipPath: "polygon(0% 50%, 100% 0%, 100% 100%)",
          position: "absolute",
          top: "80px",
          left: "200px",
          transformOrigin: "0% 50%",
        },
      }),
      draft("Prism Core Glow", {
        durationMs: 1400,
        delayMs: 500,
        easing: easingPreset("ease-in-out"),
        iterationCount: "infinite",
        direction: "alternate",
        keyframes: [
          kf(0, { opacity: 0.4, scale: 0.8 }),
          kf(0.5, { opacity: 0.9, scale: 1.15 }),
          kf(1, { opacity: 0.5, scale: 0.9 }),
        ],
        style: {
          _content: "",
          _tag: "div",
          width: "40px",
          height: "40px",
          background:
            "radial-gradient(circle, rgba(255,255,255,0.9) 0%, rgba(180,200,255,0.4) 50%, transparent 75%)",
          borderRadius: "50%",
          position: "absolute",
          top: "110px",
          left: "180px",
          transformOrigin: "center center",
        },
      }),
    ],
  };
  return prismRefractTemplate;
})();

// ---- fractureBloom ----
const fractureBloomTemplate: TemplateDef = (() => {
  // Fracture Bloom: geometric crystal shards fracture outward then transform into organic petal-like shapes that bloom into a flower
  const fractureBloomTemplate: TemplateDef = {
    id: "tpl-fracture-bloom",
    name: "Fracture Bloom",
    category: "entrance",
    description:
      "Geometric crystal shards fracture outward, then transform into organic petal-like shapes that bloom into a unified flower — an entrance that turns sharp geometry into a living, organic form.",
    tags: ["entrance", "fracture", "bloom", "crystal", "flower", "organic", "transform", "geometric"],
    build: () => [
      draft("Petal North", {
        durationMs: 1400,
        delayMs: 150,
        easing: easingPreset("ease-out"),
        iterationCount: 1,
        keyframes: [
          kf(0, { opacity: 0, scale: 0.15, rotate: 120, borderRadius: "0% 0% 0% 0%" }),
          kf(0.5, { opacity: 0.6, scale: 0.7, rotate: 55, borderRadius: "20% 20% 0% 0%" }),
          kf(1, { opacity: 1, scale: 1, rotate: 0, borderRadius: "50% 50% 0% 0%" }),
        ],
        style: {
          _content: "",
          _tag: "div",
          width: "50px",
          height: "90px",
          background:
            "linear-gradient(180deg, rgba(255,180,220,0.9) 0%, rgba(200,150,230,0.75) 60%, rgba(150,120,210,0.6) 100%)",
          boxShadow: "0 0 14px rgba(220,170,235,0.5)",
          position: "absolute",
          top: "50px",
          left: "175px",
          transformOrigin: "50% 100%",
        },
      }),
      draft("Petal Southeast", {
        durationMs: 1400,
        delayMs: 300,
        easing: easingPreset("ease-out"),
        iterationCount: 1,
        keyframes: [
          kf(0, { opacity: 0, scale: 0.15, rotate: 240, borderRadius: "0% 0% 0% 0%" }),
          kf(0.5, { opacity: 0.6, scale: 0.7, rotate: 175, borderRadius: "20% 20% 0% 0%" }),
          kf(1, { opacity: 1, scale: 1, rotate: 120, borderRadius: "50% 50% 0% 0%" }),
        ],
        style: {
          _content: "",
          _tag: "div",
          width: "50px",
          height: "90px",
          background:
            "linear-gradient(180deg, rgba(255,190,210,0.9) 0%, rgba(210,150,225,0.75) 60%, rgba(155,120,215,0.6) 100%)",
          boxShadow: "0 0 14px rgba(220,170,235,0.5)",
          position: "absolute",
          top: "50px",
          left: "175px",
          transformOrigin: "50% 100%",
        },
      }),
      draft("Petal Southwest", {
        durationMs: 1400,
        delayMs: 450,
        easing: easingPreset("ease-out"),
        iterationCount: 1,
        keyframes: [
          kf(0, { opacity: 0, scale: 0.15, rotate: -240, borderRadius: "0% 0% 0% 0%" }),
          kf(0.5, { opacity: 0.6, scale: 0.7, rotate: -175, borderRadius: "20% 20% 0% 0%" }),
          kf(1, { opacity: 1, scale: 1, rotate: -120, borderRadius: "50% 50% 0% 0%" }),
        ],
        style: {
          _content: "",
          _tag: "div",
          width: "50px",
          height: "90px",
          background:
            "linear-gradient(180deg, rgba(255,170,225,0.9) 0%, rgba(205,145,230,0.75) 60%, rgba(150,120,215,0.6) 100%)",
          boxShadow: "0 0 14px rgba(220,170,235,0.5)",
          position: "absolute",
          top: "50px",
          left: "175px",
          transformOrigin: "50% 100%",
        },
      }),
      draft("Bloom Core", {
        durationMs: 800,
        delayMs: 700,
        easing: easingPreset("ease-out"),
        iterationCount: 1,
        keyframes: [
          kf(0, { opacity: 0, scale: 0 }),
          kf(0.6, { opacity: 0.9, scale: 1.2 }),
          kf(1, { opacity: 1, scale: 1 }),
        ],
        style: {
          _content: "",
          _tag: "div",
          width: "28px",
          height: "28px",
          background:
            "radial-gradient(circle, #fff6d8 0%, rgba(255,210,140,0.85) 50%, rgba(220,160,210,0.3) 80%, transparent 100%)",
          borderRadius: "50%",
          boxShadow: "0 0 18px 4px rgba(255,220,160,0.7)",
          position: "absolute",
          top: "126px",
          left: "186px",
          transformOrigin: "center center",
        },
      }),
    ],
  };
  return fractureBloomTemplate;
})();

const ALL: TemplateDef[] = [
  fadeTemplate,
  slideTemplate,
  bounceTemplate,
  scaleTemplate,
  rotateTemplate,
  logoRevealTemplate,
  pulseTemplate,
  squashStretchTemplate,
  spinTemplate,
  resizeTemplate,
  springTemplate,
  flipCardTemplate,
  typewriterTemplate,
  shimmerTemplate,
  morphTemplate,
  notificationTemplate,
  progressBarTemplate,
  rippleTemplate,
  marqueeTemplate,
  orbitTemplate,
  waveTemplate,
  confettiTemplate,
  parallaxTemplate,
  kineticTextTemplate,
  particleBurstTemplate,
  liquidMorphTemplate,
  elasticCollapseTemplate,
  glitchTemplate,
  reveal3dTemplate,
  gradientShiftTemplate,
  elasticScaleTemplate,
  textScrambleTemplate,
  auroraTemplate,
  hologramTemplate,
  prismaticTemplate,
  liquidMetalTemplate,
  neonFlickerTemplate,
  depthCardTemplate,
  glassmorphismTemplate,
  kineticRibbonTemplate,
  magneticPullTemplate,
  scrollRevealTemplate,
  gestureTapTemplate,
  gestureSwipeTemplate,
  skeletonLoaderTemplate,
  pageTransitionTemplate,
  microInteractionTemplate,
  hoverLiftTemplate,
  stateTransitionTemplate,
  dataStreamTemplate,
  gravityDropTemplate,
  chromaticPulseTemplate,
  breathingLightTemplate,
  magneticRippleTemplate,
  counterTemplate,
  textRevealTemplate,
  blurRevealTemplate,
  kineticTypographyTemplate,
  splitTextTemplate,
  mouseParallaxTemplate,
  longPressTemplate,
  fadeOutTemplate,
  slideOutTemplate,
  zoomOutTemplate,
  collapseDownTemplate,
  dissolveOutTemplate,
  origamiFoldTemplate,
  liquidWaveTemplate,
  neonPulseTemplate,
  quantumFieldTemplate,
  crystalShardTemplate,
  spectrumWaveTemplate,
  magneticFieldTemplate,
  tidalFlowTemplate,
  cosmicBirthTemplate,
  photonStreamTemplate,
  magneticInkTemplate,
  dimensionalFoldTemplate,
  liquidMercuryTemplate,
  neuralPulseTemplate,
  auroraBorealisTemplate,
  quantumEntanglementTemplate,
  acousticWaveTemplate,
  crystallineGrowthTemplate,
  inkBleedTemplate,
  shatterRevealTemplate,
  neonTraceTemplate,
  kenBurnsTemplate,
  anticipationTemplate,
  floatTemplate,
  successCheckmarkTemplate,
  errorShakeTemplate,
  barGrowTemplate,
  pieSweepTemplate,
  lineDrawTemplate,
  badgeUnlockTemplate,
  slideUpExitTemplate,
  sinkExitTemplate,
  rotateOutExitTemplate,
  foldExitTemplate,
  contentPlaceholderTemplate,
  dashLoaderTemplate,
  orbLoaderTemplate,
  curtainRiseTemplate,
  pageFoldTemplate,
  heartbeatTemplate,
  liquidRainbowTemplate,
  bookFlipTemplate,
  beatSnapTemplate,
  auroraStrollTemplate,
  gravitationalLensTemplate,
  quantumDissolveTemplate,
  synthesisWaveTemplate,
  tectonicShiftTemplate,
  bioLuminescenceTemplate,
  ferrofluidRevealTemplate,
  bentoGridRevealTemplate,
  chromaticOrbitExitTemplate,
  tesseraTransitionTemplate,
  phoneticEmphasisTemplate,
  apertureLoaderTemplate,
  neuralSparkTemplate,
  inkDiffuseTemplate,
  plasmaStormTemplate,
  holographicPrismTemplate,
  sonicBoomTemplate,
  quantumFluxTemplate,
  eclipseRevealTemplate,
  auroraDriftTemplate,
  morphingBlobTemplate,
  neuralBloomTemplate,
  liquidChromeTemplate,
  quantumWaveTemplate,
  organicPulseTemplate,
  silkWeaveTemplate,
  crystallineShatterTemplate,
  gravitationalPullTemplate,
  echoRippleTemplate,
  prismRefractTemplate,
  fractureBloomTemplate,
];

export const TEMPLATES: readonly TemplateDef[] = ALL;
const BY_ID = new Map(TEMPLATES.map((t) => [t.id, t]));

export function getTemplate(id: string): TemplateDef | undefined {
  return BY_ID.get(id);
}

export interface TemplateInfo {
  id: string;
  name: string;
  category: TemplateCategory;
  description: string;
  tags: string[];
  componentCount: number;
  /** End of the last component (infinite loops count one iteration). */
  durationMs: number;
}

/** Deterministic build: the order counter and PRNG are reset per template. */
function buildDrafts(t: TemplateDef): ComponentDraft[] {
  resetOrder();
  rng = seededRandom(hashString(t.id));
  return t.build();
}
const endMs = (c: ComponentDraft) => c.delayMs + c.durationMs * (c.iterationCount === "infinite" ? 1 : c.iterationCount);

let infoCache: TemplateInfo[] | null = null;
/** Catalogue for the template gallery / agent. Optionally filter by category or a search string (name, tags, description). */
export function listTemplates(filter?: { category?: TemplateCategory; search?: string }): TemplateInfo[] {
  infoCache ??= TEMPLATES.map((t) => {
    const d = buildDrafts(t);
    return {
      id: t.id, name: t.name, category: t.category, description: t.description, tags: t.tags,
      componentCount: d.length, durationMs: Math.max(...d.map(endMs)),
    };
  });
  let out = infoCache;
  if (filter?.category) out = out.filter((t) => t.category === filter.category);
  if (filter?.search) {
    const q = filter.search.toLowerCase();
    out = out.filter((t) => `${t.id} ${t.name} ${t.description} ${t.tags.join(" ")}`.toLowerCase().includes(q));
  }
  return out;
}

export function templateCategories(): { category: TemplateCategory; count: number }[] {
  const m = new Map<TemplateCategory, number>();
  for (const t of TEMPLATES) m.set(t.category, (m.get(t.category) ?? 0) + 1);
  return [...m].map(([category, count]) => ({ category, count })).sort((a, b) => a.category.localeCompare(b.category));
}

export type TemplateParams = {
  /** Text for the k-th text-bearing component (texts[k]); `text` is shorthand for texts[0]. */
  text?: string;
  texts?: string[];
  color?: string;
  /** Applied as backgroundColor of every component that has one. */
  accent?: string;
  fontSize?: number;
  /** Time scale: 2 plays twice as fast. */
  speed?: number;
  /** Rescale so the template ends at this duration. */
  durationMs?: number;
  delayMs?: number;
  loop?: boolean;
  /** Prefix for component ids (default: template id). */
  idPrefix?: string;
  /** "$name" strings in styles/keyframes are replaced by these. */
  tokens?: Record<string, string | number>;
};

export function subst(v: string | number, tokens: Record<string, string | number>): string | number {
  if (typeof v !== "string") return v;
  return v.replace(/\$([a-zA-Z_][\w-]*)/g, (m, k: string) => (k in tokens ? String(tokens[k]) : m));
}

/** Materialise a template into a MotionSpec. Pure and deterministic for the same (templateId, params). */
export function instantiate(templateId: string, params: TemplateParams = {}): MotionSpec {
  const t = getTemplate(templateId);
  if (!t) throw new Error(`unknown motion template: ${templateId}`);
  const tokens = params.tokens ?? {};
  const texts = params.texts ?? (params.text !== undefined ? [params.text] : []);
  const drafts = buildDrafts(t);
  let scale = params.speed && params.speed > 0 ? 1 / params.speed : 1;
  if (params.durationMs && params.durationMs > 0) scale *= params.durationMs / Math.max(1, Math.max(...drafts.map(endMs)));
  const prefix = params.idPrefix ?? templateId;
  let textIdx = 0;
  const components: MotionComponent[] = drafts.map((d, i) => {
    const style: MotionComponent["style"] = {};
    for (const [k, v] of Object.entries(d.style)) style[k] = subst(v, tokens);
    const hasText = typeof style._content === "string" && style._content !== "";
    if (hasText) {
      const next = texts[textIdx++];
      if (next !== undefined) style._content = next;
      if (params.color) style.color = params.color;
      if (params.fontSize) style.fontSize = params.fontSize;
    }
    if (params.accent && style.backgroundColor !== undefined) style.backgroundColor = params.accent;
    return {
      ...d,
      id: `${prefix}-${i}`,
      templateId,
      style,
      durationMs: Math.max(1, Math.round(d.durationMs * scale)),
      delayMs: Math.round((d.delayMs + (params.delayMs ?? 0)) * scale),
      iterationCount: params.loop ? "infinite" : d.iterationCount,
      keyframes: d.keyframes.map((k) => ({
        ...k,
        properties: Object.fromEntries(Object.entries(k.properties).map(([p, v]) => [p, v === undefined ? v : subst(v, tokens)])),
      })),
    };
  });
  return { components, tokens: params.tokens };
}
