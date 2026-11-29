// Effects OpenMotion only declared, implemented as pure functions of the frame plus small React pieces:
// colour grading (SVG filter), masks / track mattes (SVG mask), text animators, seeded particles, WebGL shader layer.
// Original implementation for Lumia; spec shapes follow OpenMotion's MotionComponent (MIT, (c) 2026 Yuan-Man; see NOTICE).
import React, { useEffect, useLayoutEffect, useRef } from "react";
import { clamp01, hashString, interpolateKeyframes, lerp, seededRandom } from "./easing";
import type {
  Grade, KeyframeProps, KeyValue, Mask, MaskShape, MotionComponent, ParticleEmitter, ShaderLayer, TextAnimator,
} from "./spec";

const num = (v: KeyValue | undefined, d = 0) => (typeof v === "number" ? v : typeof v === "string" && /^-?\d*\.?\d+/.test(v) ? parseFloat(v) : d);

// ======================= colour grading =======================
export const GRADE_DEFAULTS: Required<Grade> = {
  exposure: 0, brightness: 1, contrast: 1, saturation: 1, hue: 0, temperature: 0, tint: 0, gamma: 1, invert: 0, sepia: 0,
};
export const isGradeIdentity = (g: Required<Grade>) => (Object.keys(GRADE_DEFAULTS) as (keyof Grade)[]).every((k) => g[k] === GRADE_DEFAULTS[k]);

/** Static grade overridden by animated "grade.<param>" keyframe properties. */
export function resolveGrade(grade: Grade | undefined, props: KeyframeProps): Required<Grade> {
  const out = { ...GRADE_DEFAULTS, ...grade };
  for (const k of Object.keys(GRADE_DEFAULTS) as (keyof Grade)[]) {
    const v = props[`grade.${k}`];
    if (v !== undefined) out[k] = num(v, out[k]);
  }
  return out;
}

/** Pure description of the SVG filter chain (also unit-testable). */
export function gradeChain(g: Required<Grade>) {
  const gain = 2 ** g.exposure * g.brightness;
  const r = gain * (1 + 0.3 * g.temperature + 0.1 * g.tint);
  const gr = gain * (1 - 0.2 * g.tint);
  const b = gain * (1 - 0.3 * g.temperature + 0.1 * g.tint);
  const s = g.sepia;
  const sepia = [
    1 - 0.607 * s, 0.769 * s, 0.189 * s, 0, 0,
    0.349 * s, 1 - 0.314 * s, 0.168 * s, 0, 0,
    0.272 * s, 0.534 * s, 1 - 0.869 * s, 0, 0,
    0, 0, 0, 1, 0,
  ];
  return {
    saturate: g.saturation,
    hue: g.hue,
    sepia,
    gain: [r, gr, b],
    slope: g.contrast,
    intercept: 0.5 - 0.5 * g.contrast,
    exponent: 1 / Math.max(0.01, g.gamma),
    invert: g.invert,
  };
}

export const GradeFilter: React.FC<{ id: string; grade: Required<Grade> }> = ({ id, grade }) => {
  const c = gradeChain(grade);
  return (
    <svg width="0" height="0" style={{ position: "absolute" }} aria-hidden="true">
      <filter id={id} colorInterpolationFilters="sRGB">
        <feColorMatrix type="saturate" values={String(c.saturate)} />
        <feColorMatrix type="hueRotate" values={String(c.hue)} />
        <feColorMatrix type="matrix" values={c.sepia.join(" ")} />
        <feColorMatrix type="matrix" values={`${c.gain[0]} 0 0 0 0  0 ${c.gain[1]} 0 0 0  0 0 ${c.gain[2]} 0 0  0 0 0 1 0`} />
        <feComponentTransfer>
          <feFuncR type="linear" slope={c.slope} intercept={c.intercept} />
          <feFuncG type="linear" slope={c.slope} intercept={c.intercept} />
          <feFuncB type="linear" slope={c.slope} intercept={c.intercept} />
        </feComponentTransfer>
        <feComponentTransfer>
          <feFuncR type="gamma" amplitude="1" exponent={c.exponent} offset="0" />
          <feFuncG type="gamma" amplitude="1" exponent={c.exponent} offset="0" />
          <feFuncB type="gamma" amplitude="1" exponent={c.exponent} offset="0" />
        </feComponentTransfer>
        {c.invert > 0 && (
          <feComponentTransfer>
            <feFuncR type="table" tableValues={`${c.invert} ${1 - c.invert}`} />
            <feFuncG type="table" tableValues={`${c.invert} ${1 - c.invert}`} />
            <feFuncB type="table" tableValues={`${c.invert} ${1 - c.invert}`} />
          </feComponentTransfer>
        )}
      </filter>
    </svg>
  );
};

// ======================= masks / track mattes =======================
export interface ResolvedMask { id: string; mode: "add" | "subtract"; shape: MaskShape; feather: number; opacity: number }

/** Evaluate animated mask shapes at the owning component's progress. */
export function resolveMasks(masks: Mask[], progress: number, c: MotionComponent): ResolvedMask[] {
  return masks.map((m) => {
    const a = m.animate?.length ? interpolateKeyframes(m.animate, progress, c.easing) : {};
    const shape = { ...m.shape } as Record<string, unknown>;
    for (const k of ["x", "y", "width", "height", "radius", "cx", "cy", "rx", "ry"]) {
      if (a[k] !== undefined) shape[k] = num(a[k]);
    }
    return {
      id: m.id, mode: m.mode ?? "add", shape: shape as MaskShape,
      feather: a.feather !== undefined ? num(a.feather) : m.feather ?? 0,
      opacity: a.opacity !== undefined ? num(a.opacity, 1) : m.opacity ?? 1,
    };
  });
}

const ShapeEl: React.FC<{ shape: MaskShape; fill: string; opacity: number; filter?: string }> = ({ shape, fill, opacity, filter }) => {
  const common = { fill, opacity, filter };
  switch (shape.type) {
    case "rect": return <rect x={shape.x} y={shape.y} width={shape.width} height={shape.height} rx={shape.radius ?? 0} {...common} />;
    case "ellipse": return <ellipse cx={shape.cx} cy={shape.cy} rx={shape.rx} ry={shape.ry} {...common} />;
    case "polygon": return <polygon points={shape.points.map((p) => p.join(",")).join(" ")} {...common} />;
    case "path": return <path d={shape.d} {...common} />;
  }
};

/** Geometry of a track-matte source (a box or ellipse, optionally transformed). Chromium does not paint HTML
 *  (foreignObject) inside an SVG <mask>, so mattes are vector shapes derived from the source component. */
export interface MatteSource { width: number; height: number; radius: number; ellipse: boolean; fill: string; opacity: number; transform: string }

const invertHex = (c: string) => {
  const m = c.match(/^#([0-9a-f]{6})$/i);
  return m ? "#" + [0, 2, 4].map((i) => (255 - parseInt(m[1].slice(i, i + 2), 16)).toString(16).padStart(2, "0")).join("") : "#000";
};

/** Wraps `children` (an HTML layer the size of the artboard) in an SVG mask: shape masks or a track matte. */
export const MaskedLayer: React.FC<{
  id: string; width: number; height: number; masks?: ResolvedMask[];
  matte?: { mode: "alpha" | "alpha-inverted" | "luma" | "luma-inverted"; source: MatteSource };
  children: React.ReactNode;
}> = ({ id, width, height, masks, matte, children }) => {
  const maskId = `${id}-m`;
  const box = { width, height };
  let content: React.ReactNode;
  let alpha = false;
  if (matte) {
    const s = matte.source;
    const shapeProps = {
      opacity: s.opacity,
      style: { transformBox: "fill-box", transformOrigin: "center", transform: s.transform === "none" ? undefined : s.transform } as React.CSSProperties,
    };
    const el = (fill: string) =>
      s.ellipse ? <ellipse cx={width / 2} cy={height / 2} rx={s.width / 2} ry={s.height / 2} fill={fill} {...shapeProps} />
        : <rect x={(width - s.width) / 2} y={(height - s.height) / 2} width={s.width} height={s.height} rx={s.radius} fill={fill} {...shapeProps} />;
    switch (matte.mode) {
      case "alpha": alpha = true; content = el("#fff"); break;
      case "alpha-inverted": content = (<><rect {...box} fill="#fff" />{el("#000")}</>); break;
      case "luma": content = (<><rect {...box} fill="#000" />{el(s.fill)}</>); break;
      case "luma-inverted": content = (<><rect {...box} fill="#fff" />{el(invertHex(s.fill))}</>); break;
    }
  } else {
    const list = masks ?? [];
    content = (
      <>
        <rect {...box} fill={list[0]?.mode === "subtract" ? "#fff" : "#000"} />
        {list.map((m, i) => (
          <React.Fragment key={m.id}>
            {m.feather > 0 && <filter id={`${maskId}-f${i}`} x="-50%" y="-50%" width="200%" height="200%"><feGaussianBlur stdDeviation={m.feather} /></filter>}
            <ShapeEl shape={m.shape} fill={m.mode === "subtract" ? "#000" : "#fff"} opacity={m.opacity} filter={m.feather > 0 ? `url(#${maskId}-f${i})` : undefined} />
          </React.Fragment>
        ))}
      </>
    );
  }
  return (
    <svg {...box} style={{ position: "absolute", left: 0, top: 0, overflow: "visible" }}>
      <defs>
        <mask id={maskId} maskUnits="userSpaceOnUse" x={0} y={0} {...box} style={alpha ? { maskType: "alpha" } : undefined}>{content}</mask>
      </defs>
      <foreignObject x={0} y={0} {...box} mask={`url(#${maskId})`}>
        <div style={{ ...box, position: "relative" }}>{children}</div>
      </foreignObject>
    </svg>
  );
};

// ======================= text animators =======================
export function textUnits(text: string, unit: "char" | "word" | "line"): { text: string; animate: boolean }[] {
  if (unit === "line") return text.split("\n").map((t, i, a) => ({ text: i < a.length - 1 ? `${t}\n` : t, animate: t.trim() !== "" }));
  if (unit === "word") return text.split(/(\s+)/).filter((t) => t !== "").map((t) => ({ text: t, animate: t.trim() !== "" }));
  return Array.from(text).map((t) => ({ text: t, animate: t.trim() !== "" }));
}

/** Order rank of each of `n` units (0 = animates first). */
export function staggerRanks(n: number, order: NonNullable<TextAnimator["order"]> = "forward", seed = 1): number[] {
  const idx = Array.from({ length: n }, (_, i) => i);
  if (order === "reverse") return idx.map((i) => n - 1 - i);
  if (order === "center") {
    const dist = idx.map((i) => Math.abs(i - (n - 1) / 2));
    return dist.map((d) => dist.filter((o) => o < d).length);
  }
  if (order === "random") {
    const rnd = seededRandom(seed);
    const perm = [...idx];
    for (let i = n - 1; i > 0; i--) { const j = Math.floor(rnd() * (i + 1)); [perm[i], perm[j]] = [perm[j], perm[i]]; }
    return perm;
  }
  return idx;
}

/** Per-unit keyframe state for a text animator at the component's cycle progress. Pure. */
export function textAnimatorStates(anim: TextAnimator, c: MotionComponent, n: number, progress: number): KeyframeProps[] {
  const stagger = anim.staggerMs ?? 40;
  const unitDur = Math.max(1, anim.durationMs ?? c.durationMs - Math.max(0, n - 1) * stagger);
  const ranks = staggerRanks(n, anim.order, anim.seed ?? hashString(c.id));
  const t = progress * c.durationMs;
  return ranks.map((r) => interpolateKeyframes(anim.keyframes, clamp01((t - r * stagger) / unitDur), anim.easing ?? c.easing));
}

// ======================= particles (closed form, seeded) =======================
export interface Particle { x: number; y: number; size: number; opacity: number; color: string; rotation: number }

/** Particle i at time `ms`: a pure function of (config, i, ms). No state is carried between frames. */
export function particlesAt(cfg: ParticleEmitter, ms: number): Particle[] {
  const out: Particle[] = [];
  const spawn = cfg.spawnMs ?? cfg.lifeMs;
  const colors = cfg.colors?.length ? cfg.colors : ["#ffffff"];
  const [s0, s1] = cfg.speed ?? [60, 160];
  const [z0, z1] = cfg.size ?? [4, 10];
  const spread = ((cfg.spread ?? 360) * Math.PI) / 180;
  const base = (((cfg.angle ?? -90) * Math.PI) / 180) - spread / 2;
  const g = cfg.gravity ?? 0;
  const seed = cfg.seed ?? 1;
  for (let i = 0; i < cfg.count; i++) {
    const rnd = seededRandom(seed * 7919 + i * 104729);
    const birth = (i / Math.max(1, cfg.count)) * spawn;
    let age = ms - birth;
    if (cfg.loop && age >= 0) age %= cfg.lifeMs;
    if (age < 0 || age >= cfg.lifeMs) continue;
    const ang = base + spread * rnd();
    const speed = lerp(s0, s1, rnd());
    const size0 = lerp(z0, z1, rnd());
    const color = colors[Math.floor(rnd() * colors.length) % colors.length];
    const rot0 = rnd() * 360;
    const t = age / 1000;
    const life = age / cfg.lifeMs;
    out.push({
      x: (cfg.originX ?? 0) + Math.cos(ang) * speed * t,
      y: (cfg.originY ?? 0) + Math.sin(ang) * speed * t + 0.5 * g * t * t,
      size: size0 * lerp(1, cfg.sizeEnd ?? 1, life),
      opacity: cfg.fadeOut === false ? 1 : 1 - life,
      color,
      rotation: rot0 + life * 180,
    });
  }
  return out;
}

export const ParticleLayer: React.FC<{ cfg: ParticleEmitter; ms: number }> = ({ cfg, ms }) => (
  <svg width="1" height="1" style={{ position: "absolute", left: "50%", top: "50%", overflow: "visible", pointerEvents: "none" }}>
    {particlesAt(cfg, ms).map((p, i) =>
      cfg.shape === "square" ? (
        <rect key={i} x={p.x - p.size / 2} y={p.y - p.size / 2} width={p.size} height={p.size} fill={p.color} opacity={+p.opacity.toFixed(4)}
          transform={`rotate(${+p.rotation.toFixed(2)} ${+p.x.toFixed(3)} ${+p.y.toFixed(3)})`} />
      ) : (
        <circle key={i} cx={+p.x.toFixed(3)} cy={+p.y.toFixed(3)} r={+(p.size / 2).toFixed(3)} fill={p.color} opacity={+p.opacity.toFixed(4)} />
      ),
    )}
  </svg>
);

// ======================= WebGL shader layer (safe fallback) =======================
const HEAD = "precision mediump float;\nuniform float u_time; uniform vec2 u_res; uniform vec3 u_c1; uniform vec3 u_c2; uniform float u_speed; uniform float u_scale;\n";
export const SHADERS: Record<NonNullable<ShaderLayer["id"]>, string> = {
  plasma: HEAD + "void main(){vec2 p=gl_FragCoord.xy/u_res*u_scale*4.0;float t=u_time*u_speed;float v=sin(p.x+t)+sin(p.y*1.3-t*0.7)+sin((p.x+p.y)*0.7+t*1.3)+sin(length(p-vec2(2.0))*2.0-t);gl_FragColor=vec4(mix(u_c1,u_c2,v*0.25+0.5),1.0);}",
  gradient: HEAD + "void main(){vec2 uv=gl_FragCoord.xy/u_res;float t=u_time*u_speed;float a=0.5+0.5*sin(t+uv.x*3.0*u_scale+uv.y*2.0);gl_FragColor=vec4(mix(u_c1,u_c2,a),1.0);}",
  noise: HEAD + "float h(vec2 p){return fract(sin(dot(p,vec2(127.1,311.7)))*43758.5453);}float n(vec2 p){vec2 i=floor(p),f=fract(p);f=f*f*(3.0-2.0*f);return mix(mix(h(i),h(i+vec2(1,0)),f.x),mix(h(i+vec2(0,1)),h(i+vec2(1,1)),f.x),f.y);}void main(){vec2 p=gl_FragCoord.xy/u_res*6.0*u_scale;float t=u_time*u_speed;float v=n(p+t)*0.6+n(p*2.0-t)*0.4;gl_FragColor=vec4(mix(u_c1,u_c2,v),1.0);}",
  rings: HEAD + "void main(){vec2 p=(gl_FragCoord.xy-0.5*u_res)/u_res.y;float d=length(p)*8.0*u_scale-u_time*u_speed*2.0;gl_FragColor=vec4(mix(u_c1,u_c2,0.5+0.5*sin(d*3.14159)),1.0);}",
  aurora: HEAD + "void main(){vec2 uv=gl_FragCoord.xy/u_res;float t=u_time*u_speed;float w=sin(uv.x*4.0*u_scale+t)*0.15+sin(uv.x*9.0-t*1.3)*0.05;float band=smoothstep(0.35,0.0,abs(uv.y-0.55-w));gl_FragColor=vec4(mix(u_c1*0.15,u_c2,band),1.0);}",
};

function hexVec(c: string | undefined, fallback: [number, number, number]): [number, number, number] {
  const m = c?.trim().match(/^#([0-9a-f]{3}|[0-9a-f]{6})$/i);
  if (!m) return fallback;
  let h = m[1];
  if (h.length === 3) h = h.split("").map((x) => x + x).join("");
  return [0, 2, 4].map((i) => parseInt(h.slice(i, i + 2), 16) / 255) as [number, number, number];
}

const useIsoLayoutEffect = typeof window !== "undefined" ? useLayoutEffect : useEffect;
const warned = new Set<string>();
export function warnOnce(key: string, msg: string): void {
  if (warned.has(key)) return;
  warned.add(key);
  console.warn(`[lumia-motion] ${msg}`);
}

/** True when a WebGL context can be created in this environment (false in SSR / headless without GL). */
export function webglAvailable(): boolean {
  if (typeof document === "undefined") return false;
  try {
    const gl = document.createElement("canvas").getContext("webgl", { preserveDrawingBuffer: true });
    return !!gl;
  } catch { return false; }
}

type GlState = { gl: WebGLRenderingContext; prog: WebGLProgram; src: string };

function compile(gl: WebGLRenderingContext, fragment: string): WebGLProgram | null {
  const mk = (type: number, src: string) => {
    const s = gl.createShader(type)!;
    gl.shaderSource(s, src);
    gl.compileShader(s);
    return gl.getShaderParameter(s, gl.COMPILE_STATUS) ? s : null;
  };
  const vs = mk(gl.VERTEX_SHADER, "attribute vec2 a_pos; void main(){gl_Position=vec4(a_pos,0.0,1.0);}");
  const fs = mk(gl.FRAGMENT_SHADER, fragment);
  if (!vs || !fs) return null;
  const prog = gl.createProgram()!;
  gl.attachShader(prog, vs);
  gl.attachShader(prog, fs);
  gl.linkProgram(prog);
  return gl.getProgramParameter(prog, gl.LINK_STATUS) ? prog : null;
}

/** Draws the shader synchronously in a layout effect with u_time = timeSec, so Player and render agree. Skips + warns without WebGL. */
export const ShaderCanvas: React.FC<{ layer: ShaderLayer; timeSec: number; width: number; height: number }> = ({ layer, timeSec, width, height }) => {
  const ref = useRef<HTMLCanvasElement>(null);
  const state = useRef<GlState | null | false>(null);
  const fragment = layer.fragment ?? SHADERS[layer.id ?? "plasma"] ?? SHADERS.plasma;
  useIsoLayoutEffect(() => {
    const canvas = ref.current;
    if (!canvas || state.current === false) return;
    try {
      if (!state.current || state.current.src !== fragment) {
        const gl = canvas.getContext("webgl", { preserveDrawingBuffer: true, premultipliedAlpha: false });
        const prog = gl ? compile(gl, fragment) : null;
        if (!gl || !prog) {
          warnOnce("webgl", gl ? "shader failed to compile; shader layer skipped" : "WebGL unavailable; shader layer skipped");
          state.current = false;
          canvas.style.display = "none";
          return;
        }
        const buf = gl.createBuffer();
        gl.bindBuffer(gl.ARRAY_BUFFER, buf);
        gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
        state.current = { gl, prog, src: fragment };
      }
      const { gl, prog } = state.current;
      gl.useProgram(prog);
      const loc = gl.getAttribLocation(prog, "a_pos");
      gl.enableVertexAttribArray(loc);
      gl.vertexAttribPointer(loc, 2, gl.FLOAT, false, 0, 0);
      gl.viewport(0, 0, canvas.width, canvas.height);
      const set1 = (n: string, v: number) => { const l = gl.getUniformLocation(prog, n); if (l) gl.uniform1f(l, v); };
      set1("u_time", timeSec);
      set1("u_speed", layer.uniforms?.speed ?? 1);
      set1("u_scale", layer.uniforms?.scale ?? 1);
      const res = gl.getUniformLocation(prog, "u_res"); if (res) gl.uniform2f(res, canvas.width, canvas.height);
      const c1 = gl.getUniformLocation(prog, "u_c1"); if (c1) gl.uniform3fv(c1, hexVec(layer.colors?.[0], [0.1, 0.1, 0.4]));
      const c2 = gl.getUniformLocation(prog, "u_c2"); if (c2) gl.uniform3fv(c2, hexVec(layer.colors?.[1], [0.9, 0.4, 0.8]));
      for (const [k, v] of Object.entries(layer.uniforms ?? {})) if (k !== "speed" && k !== "scale") set1(k.startsWith("u_") ? k : `u_${k}`, v);
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    } catch (e) {
      warnOnce("webgl-err", `shader layer skipped: ${String(e)}`);
      state.current = false;
    }
  }, [timeSec, fragment, layer.uniforms, layer.colors]);
  return (
    <canvas ref={ref} width={Math.max(1, Math.round(width))} height={Math.max(1, Math.round(height))} data-om-shader={layer.id ?? "custom"}
      style={{ position: "absolute", inset: 0, width: "100%", height: "100%", mixBlendMode: layer.blend as React.CSSProperties["mixBlendMode"] }} />
  );
};
