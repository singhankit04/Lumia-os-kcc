// CSS / standalone HTML / React (+Framer Motion) exporters. Ported from OpenMotion motion/generator/{css,html,react}.ts
// (MIT, (c) 2026 Yuan-Man; see NOTICE). These emit free-running CSS-animation code for the web; the Remotion
// renderer (MotionItem.tsx) is the frame-accurate path. Fixes: generateReactFile no longer concatenates duplicate imports.
import { easingToCss } from "./easing";
import type { MotionComponent, MotionSpec } from "./spec";
import { buildTransformString, formatValue, isTransformProperty } from "./spec";

const UNITLESS = new Set(["fontWeight", "opacity", "zIndex", "flexGrow", "flexShrink", "order", "lineHeight"]);
const MEDIA = new Set(["img", "video", "audio"]);

export const camelToKebab = (s: string) => s.replace(/[A-Z]/g, (m) => `-${m.toLowerCase()}`);
const percent = (o: number) => `${(o * 100).toFixed(2).replace(/\.?0+$/, "")}%`;
const escapeHtml = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

/** Split `_`-prefixed meta keys (content, tag, media) from real CSS. */
export function splitStyle(style: Record<string, string | number>) {
  const css: Record<string, string | number> = {};
  const meta = { content: "", tag: "div", src: null as string | null, poster: null as string | null, loop: false, muted: false, autoplay: true, controls: false };
  for (const [k, v] of Object.entries(style)) {
    if (k === "_content") meta.content = String(v);
    else if (k === "_tag") meta.tag = String(v);
    else if (k === "_src") meta.src = String(v);
    else if (k === "_poster") meta.poster = String(v);
    else if (k === "_loop") meta.loop = !!v;
    else if (k === "_muted") meta.muted = !!v;
    else if (k === "_autoplay") meta.autoplay = !!v;
    else if (k === "_controls") meta.controls = !!v;
    else if (!k.startsWith("_")) css[k] = v;
  }
  return { css, ...meta };
}

function styleToCss(style: Record<string, string | number>): string {
  return Object.entries(style)
    .filter(([k]) => !k.startsWith("_"))
    .map(([k, v]) => `${camelToKebab(k)}: ${typeof v === "number" && !UNITLESS.has(k) ? `${v}px` : v};`)
    .join(" ");
}

export function keyframeDeclarations(properties: Record<string, string | number | undefined>): string {
  const props = Object.fromEntries(Object.entries(properties).filter(([, v]) => v !== undefined)) as Record<string, string | number>;
  const decls: string[] = [];
  const transform = buildTransformString(props);
  if (transform) decls.push(`transform: ${transform};`);
  let filter: string | null = null;
  for (const [p, v] of Object.entries(props)) {
    if (p === "blur") { filter = `blur(${formatValue("blur", v)})`; continue; }
    if (isTransformProperty(p) || p.startsWith("grade.")) continue;
    decls.push(`${camelToKebab(p)}: ${formatValue(p, v)};`);
  }
  if (filter) decls.push(`filter: ${filter};`);
  return decls.join(" ");
}

export interface GeneratedCss { animationName: string; keyframesBlock: string; ruleBlock: string }

/** @keyframes + element rule for one component. */
export function generateComponentCss(c: MotionComponent): GeneratedCss {
  const animationName = `om-anim-${c.id.replace(/[^a-zA-Z0-9_-]/g, "")}`;
  const selector = `.om-c-${c.id.replace(/[^a-zA-Z0-9_-]/g, "")}`;
  const frames = [...c.keyframes].sort((a, b) => a.offset - b.offset);
  const lines = frames.map((f) => {
    let d = keyframeDeclarations(f.properties);
    if (f.easing && f.easing.type !== "preset") d += ` animation-timing-function: ${easingToCss(f.easing)};`;
    return `  ${percent(f.offset)} { ${d} }`;
  });
  const keyframesBlock = frames.length ? `@keyframes ${animationName} {\n${lines.join("\n")}\n}` : "";
  const rule = [
    styleToCss(c.style),
    `animation-name: ${frames.length ? animationName : "none"};`,
    `animation-duration: ${c.durationMs}ms;`,
    `animation-timing-function: ${easingToCss(c.easing)};`,
    `animation-delay: ${c.delayMs}ms;`,
    `animation-iteration-count: ${c.iterationCount};`,
    `animation-direction: ${c.direction};`,
    `animation-fill-mode: ${c.fillMode};`,
  ].filter(Boolean);
  return { animationName, keyframesBlock, ruleBlock: `${selector} { ${rule.join(" ")} }` };
}

/** Full stylesheet, including a prefers-reduced-motion override. */
export function generateSpecCss(components: MotionComponent[]): string {
  const sorted = [...components].sort((a, b) => a.orderIndex - b.orderIndex);
  const main = sorted.map((c) => { const g = generateComponentCss(c); return [g.keyframesBlock, g.ruleBlock].filter(Boolean).join("\n"); }).join("\n\n");
  if (!sorted.length) return main;
  const sel = sorted.map((c) => `.om-c-${c.id.replace(/[^a-zA-Z0-9_-]/g, "")}`).join(",\n  ");
  return `${main}\n\n@media (prefers-reduced-motion: reduce) {\n  ${sel} {\n    animation: none !important;\n    transition: none !important;\n  }\n}`;
}

/** Standalone runnable HTML document (free-running CSS animations). */
export function generateStandaloneHtml(spec: MotionSpec, title = "Lumia motion"): string {
  const sorted = [...spec.components].sort((a, b) => a.orderIndex - b.orderIndex);
  const css = generateSpecCss(sorted.map((c) => ({ ...c, style: splitStyle(c.style as Record<string, string | number>).css })));
  const body = sorted.map((c) => {
    const m = splitStyle(c.style as Record<string, string | number>);
    const cls = `om-c-${c.id.replace(/[^a-zA-Z0-9_-]/g, "")}`;
    if (MEDIA.has(m.tag)) {
      const a = [m.src && `src="${escapeHtml(m.src)}"`, m.poster && `poster="${escapeHtml(m.poster)}"`, m.loop && "loop", m.muted && "muted", m.autoplay && "autoplay", m.controls && "controls", "playsinline"].filter(Boolean);
      return `    <${m.tag} class="${cls}" ${a.join(" ")} data-om-name="${escapeHtml(c.name)}"></${m.tag}>`;
    }
    return `    <${m.tag} class="${cls}" data-om-name="${escapeHtml(c.name)}">${escapeHtml(m.content || c.name)}</${m.tag}>`;
  }).join("\n");
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>${escapeHtml(title)}</title>
<style>
  :root { color-scheme: light dark; }
  * { box-sizing: border-box; }
  body { margin: 0; min-height: 100vh; display: flex; align-items: center; justify-content: center; gap: 24px; flex-wrap: wrap;
    font-family: ui-sans-serif, system-ui, -apple-system, "Segoe UI", Roboto, sans-serif; background: #0b0e14; color: #f4f6fb; padding: 48px; }
  [data-om-name] { will-change: transform, opacity; }

${css}
</style>
</head>
<body>
${body}
</body>
</html>`;
}

// ---- React ----
export interface ReactCodeOptions { format?: "react" | "framer"; componentName?: string; typescript?: boolean }

const jsxObject = (o: Record<string, string | number>) =>
  `{ ${Object.entries(o).map(([k, v]) => `${k.replace(/-([a-z])/g, (_, c) => c.toUpperCase())}: ${typeof v === "number" ? v : JSON.stringify(v)}`).join(", ")} }`;
const animName = (n: string) => `anim_${n.replace(/[^a-zA-Z0-9]/g, "_")}`;
const compName = (c: MotionComponent, i = 0) => c.name.replace(/[^a-zA-Z0-9]/g, "") || `Element${i}`;

function reactBody(c: MotionComponent, name: string, opts: ReactCodeOptions): { imports: string; body: string } {
  const ts = opts.typescript ?? true;
  const m = splitStyle(c.style as Record<string, string | number>);
  const mediaProps = m.tag === "img" && m.src ? ` src=${JSON.stringify(m.src)} alt=${JSON.stringify(c.name)}`
    : m.tag === "video" && m.src ? ` src=${JSON.stringify(m.src)} autoPlay loop muted playsInline` : "";
  const inner = MEDIA.has(m.tag) ? null : m.content;

  if (opts.format === "framer") {
    const map: Record<string, string> = { x: "translateX", y: "translateY", scale: "scale", scaleX: "scaleX", scaleY: "scaleY", rotate: "rotate", opacity: "opacity" };
    const pick = (props: Record<string, string | number | undefined>) => {
      const o: Record<string, string | number> = {};
      for (const [k, v] of Object.entries(props)) {
        if (v === undefined) continue;
        const key = Object.keys(map).find((x) => map[x] === k);
        if (key) o[key] = v; else if (k === "blur") o.filter = `blur(${v}px)`;
      }
      return o;
    };
    const first = c.keyframes[0], last = c.keyframes[c.keyframes.length - 1];
    let tr = `{ duration: ${(c.durationMs / 1000).toFixed(2)}, delay: ${(c.delayMs / 1000).toFixed(2)}`;
    if (c.easing.type === "spring") tr = `{ type: "spring", stiffness: ${c.easing.stiffness}, damping: ${c.easing.damping}, delay: ${(c.delayMs / 1000).toFixed(2)}`;
    else if (c.easing.type === "preset") {
      const pm: Record<string, string> = { ease: "easeInOut", "ease-in": "easeIn", "ease-out": "easeOut", "ease-in-out": "easeInOut", linear: "linear", bounce: "backOut" };
      tr += `, ease: "${pm[c.easing.name] ?? "easeOut"}"`;
    } else tr += `, ease: [${c.easing.p1.join(", ")}, ${c.easing.p2.join(", ")}]`;
    if (c.iterationCount === "infinite") tr += ", repeat: Infinity";
    else if (c.iterationCount > 1) tr += `, repeat: ${c.iterationCount - 1}`;
    tr += " }";
    const t = `motion.${m.tag}`;
    return {
      imports: `import { motion } from "framer-motion";`,
      body: `export const ${name}${ts ? ": React.FC<{ className?: string }>" : ""} = ({ className }${ts ? ": { className?: string }" : ""}) => (
  <${t}${mediaProps}
    className={className}
    style=${jsxObject(m.css).replace(/^\{ (.*) \}$/, "{{ $1 }}")}
    initial={${jsxObject(first ? pick(first.properties) : {})}}
    animate={${jsxObject(last ? pick(last.properties) : {})}}
    transition={${tr}}
  >${inner ? `\n    ${inner}\n  ` : ""}</${t}>
);`,
    };
  }

  const frames = c.keyframes.map((k) => `  ${percent(k.offset)} { ${keyframeDeclarations(k.properties)} }`).join("\n");
  const animation = `${animName(c.name)} ${c.durationMs}ms ${easingToCss(c.easing)} ${c.delayMs}ms ${c.iterationCount} ${c.direction} ${c.fillMode}`;
  const el = MEDIA.has(m.tag) ? `<${m.tag}${mediaProps} className={className} style={{ ...base, ...style }} />`
    : `<${m.tag} className={className} style={{ ...base, ...style }}>${inner ?? ""}</${m.tag}>`;
  return {
    imports: "",
    body: `const base${ts ? ": React.CSSProperties" : ""} = ${jsxObject({ ...m.css, animation })};
${frames ? `\nconst css_${name} = \`\n@keyframes ${animName(c.name)} {\n${frames}\n}\n\`;\nif (typeof document !== "undefined" && !document.getElementById("om-${name}")) {\n  const el = document.createElement("style");\n  el.id = "om-${name}";\n  el.textContent = css_${name};\n  document.head.appendChild(el);\n}\n` : ""}
export const ${name}${ts ? ": React.FC<{ className?: string; style?: React.CSSProperties }>" : ""} = ({ className, style }${ts ? ": { className?: string; style?: React.CSSProperties }" : ""}) => (
  ${el}
);`,
  };
}

/** One React component per MotionComponent in a single file with a single import header. */
export function generateReactFile(components: MotionComponent[], opts: ReactCodeOptions = {}): string {
  const parts = components.map((c, i) => {
    const name = components.length === 1 && opts.componentName ? opts.componentName : compName(c, i);
    return { name, ...reactBody(c, name, opts) };
  });
  const imports = [`import React from "react";`, ...new Set(parts.map((p) => p.imports).filter(Boolean))].join("\n");
  const defaultExport = parts.length === 1 ? `\n\nexport default ${parts[0].name};` : "";
  return `${imports}\n\n${parts.map((p) => p.body).join("\n\n")}${defaultExport}\n`;
}

export const generateReactComponent = (c: MotionComponent, opts: ReactCodeOptions = {}) => generateReactFile([c], opts);
