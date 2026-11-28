"use client";

import * as React from "react";
import * as THREE from "three";

function cn(...classes: Array<string | false | null | undefined>) {
  return classes.filter(Boolean).join(" ");
}

export interface CoinItem {
  id: string;
  label: string;
  /** Face color, e.g. "#F7931A" */
  color: string;
  /** SVG markup (currentColor is rendered white) or an image URL, drawn on the coin face */
  icon?: string;
  href?: string;
  target?: string;
}

export interface CoinRackSelectorProps
  extends Omit<React.HTMLAttributes<HTMLDivElement>, "title" | "onSelect"> {
  items: CoinItem[];
  title?: React.ReactNode;
  /** Optional eyebrow label rendered above the headline */
  eyebrow?: React.ReactNode;
  /** Item raised on first render (defaults to the middle item) */
  defaultIndex?: number;
  /** Cycle through coins while idle */
  autoPlay?: boolean;
  /** Autoplay interval in ms */
  interval?: number;
  /** Font stack for the headline */
  headingFont?: string;
  /** Show the active item as a pill link under the headline */
  showLabel?: boolean;
  /** Content pinned to the bottom (e.g. a logo or hint) */
  footer?: React.ReactNode;
  /** Scroll container used to smoothly scrub coins from right to left as the user scrolls down */
  scrollContainerRef?: React.RefObject<HTMLElement | null>;
  /** Number of slots swept across the full scroll travel of scrollContainerRef */
  scrollSpan?: number;
  /** Smoothly glide coins from right to left while hovering the rack */
  hoverGlide?: boolean;
  /** Trigger onSelect immediately when clicking any coin (resting or raised) */
  selectOnAnyClick?: boolean;
  /** Pause automatic and hover motion (e.g. while an introduction panel is open) */
  paused?: boolean;
  /** Programmatically focus a specific item index when seq increments */
  navigateTo?: { index: number; seq: number } | null;
  /** Fired when the raised coin (or its pill, or any coin when selectOnAnyClick is true) is activated */
  onSelect?: (item: CoinItem, index: number) => void;
  /** Fired whenever a different coin rises */
  onActiveChange?: (item: CoinItem, index: number) => void;
}

/* ---------------------------------- scene constants ---------------------------------- */

const R = 0.95; // coin radius
const RI = 0.715; // inner radius of the chrome rim
const HALF_T = 0.19; // half thickness of the rim
const PITCH = 1.2; // distance between slots
const BLOCK_W = PITCH - 0.035;
const BLOCK_D = 1.85;
const BLOCK_H = 9;
const SINK = 0.36; // how deep a resting coin sits in its slot
const REST_Y = R - SINK;
const PHI_REST = (58 * Math.PI) / 180; // resting coins are turned sideways
const PHI_UP = (13 * Math.PI) / 180; // the raised coin faces the camera
const LIFT = 1.32;
const FORWARD = 0.8;
const CAM = new THREE.Vector3(1.6, 3.3, 18.5);
const LOOK = new THREE.Vector3(0.3, 2.05, 0);

const mod = (n: number, m: number) => ((n % m) + m) % m;
const wrapCentered = (u: number, m: number) => mod(u + m / 2, m) - m / 2;

function iconSrc(icon: string) {
  const trimmed = icon.trim();
  if (!trimmed.startsWith("<svg")) return trimmed;
  let svg = trimmed.replace(/currentColor/g, "#ffffff");
  const open = svg.slice(0, svg.indexOf(">"));
  if (!/xmlns=/.test(open)) svg = svg.replace("<svg", '<svg xmlns="http://www.w3.org/2000/svg"');
  if (!/\swidth=/.test(open)) svg = svg.replace("<svg", '<svg width="256" height="256"');
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
}

function makeFaceTexture(item: CoinItem, anisotropy: number) {
  const S = 512;
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = S;
  const ctx = canvas.getContext("2d")!;
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.anisotropy = anisotropy;

  const paint = (img?: HTMLImageElement) => {
    ctx.clearRect(0, 0, S, S);
    ctx.fillStyle = item.color;
    ctx.fillRect(0, 0, S, S);
    const g = ctx.createRadialGradient(S * 0.36, S * 0.28, S * 0.04, S * 0.5, S * 0.5, S * 0.74);
    g.addColorStop(0, "rgba(255,255,255,0.22)");
    g.addColorStop(0.55, "rgba(255,255,255,0)");
    g.addColorStop(1, "rgba(0,0,0,0.32)");
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, S, S);
    ctx.lineWidth = 5;
    ctx.strokeStyle = "rgba(0,0,0,0.16)";
    ctx.beginPath();
    ctx.arc(S / 2, S / 2, S * 0.435, 0, Math.PI * 2);
    ctx.stroke();
    ctx.lineWidth = 2;
    ctx.strokeStyle = "rgba(255,255,255,0.22)";
    ctx.beginPath();
    ctx.arc(S / 2, S / 2, S * 0.425, 0, Math.PI * 2);
    ctx.stroke();
    if (img) {
      const size = S * 0.5;
      ctx.save();
      ctx.shadowColor = "rgba(0,0,0,0.28)";
      ctx.shadowBlur = 14;
      ctx.shadowOffsetY = 6;
      ctx.drawImage(img, (S - size) / 2, (S - size) / 2, size, size);
      ctx.restore();
    }
    texture.needsUpdate = true;
  };

  paint();
  if (item.icon) {
    const img = new Image();
    img.crossOrigin = "anonymous";
    img.onload = () => paint(img);
    img.src = iconSrc(item.icon);
  }
  return texture;
}

/** Chrome rim: a rounded-rectangle profile revolved around the coin axis. */
function makeRimGeometry() {
  const rc = (R + RI) / 2;
  const a = (R - RI) / 2;
  const n = 2.1;
  const pts: THREE.Vector2[] = [];
  const N = 56;
  for (let i = 0; i <= N; i++) {
    const th = -(i / N) * Math.PI * 2;
    const c = Math.cos(th);
    const s = Math.sin(th);
    pts.push(
      new THREE.Vector2(
        rc + a * Math.sign(c) * Math.pow(Math.abs(c), 2 / n),
        HALF_T * Math.sign(s) * Math.pow(Math.abs(s), 2 / n)
      )
    );
  }
  const g = new THREE.LatheGeometry(pts, 144);
  g.rotateX(Math.PI / 2);
  return g;
}

/** Slot block with softly bevelled edges; top face sits at y = 0. */
function makeBlockGeometry() {
  const bevel = 0.035;
  const w = BLOCK_W - bevel * 2;
  const d = BLOCK_D - bevel * 2;
  const r = 0.03;
  const x = -w / 2;
  const y = -d / 2;
  const s = new THREE.Shape();
  s.moveTo(x + r, y);
  s.lineTo(x + w - r, y);
  s.quadraticCurveTo(x + w, y, x + w, y + r);
  s.lineTo(x + w, y + d - r);
  s.quadraticCurveTo(x + w, y + d, x + w - r, y + d);
  s.lineTo(x + r, y + d);
  s.quadraticCurveTo(x, y + d, x, y + d - r);
  s.lineTo(x, y + r);
  s.quadraticCurveTo(x, y, x + r, y);
  const g = new THREE.ExtrudeGeometry(s, {
    depth: BLOCK_H,
    bevelEnabled: true,
    bevelSize: bevel,
    bevelThickness: bevel,
    bevelSegments: 5,
    curveSegments: 6,
  });
  g.rotateX(Math.PI / 2);
  g.translate(0, -bevel, 0);
  return g;
}

/** Additive textures for the neon light that pours out of the slots. */
function makeGlowTexture(kind: "halo" | "shaft") {
  const W = kind === "halo" ? 256 : 128;
  const H = 256;
  const canvas = document.createElement("canvas");
  canvas.width = W;
  canvas.height = H;
  const ctx = canvas.getContext("2d")!;
  ctx.fillStyle = "#000";
  ctx.fillRect(0, 0, W, H);
  if (kind === "halo") {
    const g = ctx.createRadialGradient(W / 2, H / 2, 0, W / 2, H / 2, W / 2);
    g.addColorStop(0, "rgba(255,255,255,1)");
    g.addColorStop(0.22, "rgba(255,255,255,0.55)");
    g.addColorStop(0.55, "rgba(255,255,255,0.13)");
    g.addColorStop(1, "rgba(255,255,255,0)");
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, W, H);
  } else {
    const column = (alpha: number) => {
      const v = ctx.createLinearGradient(0, H, 0, 0);
      v.addColorStop(0, `rgba(255,255,255,${alpha})`);
      v.addColorStop(0.16, `rgba(255,255,255,${alpha * 0.5})`);
      v.addColorStop(0.5, `rgba(255,255,255,${alpha * 0.13})`);
      v.addColorStop(1, "rgba(255,255,255,0)");
      return v;
    };
    ctx.fillStyle = column(0.85);
    ctx.fillRect(0, 0, W, H);
    ctx.globalCompositeOperation = "lighter";
    for (let i = 0; i < 16; i++) {
      const r = Math.abs(Math.sin(i * 12.9898) * 43758.5453) % 1;
      const r2 = Math.abs(Math.sin(i * 78.233) * 12543.123) % 1;
      ctx.fillStyle = column(0.1 + r2 * 0.25);
      ctx.fillRect(Math.floor(r * W), 0, 1 + Math.floor(r2 * 4), H);
    }
    ctx.globalCompositeOperation = "multiply";
    const h = ctx.createLinearGradient(0, 0, W, 0);
    h.addColorStop(0, "#000");
    h.addColorStop(0.3, "#fff");
    h.addColorStop(0.7, "#fff");
    h.addColorStop(1, "#000");
    ctx.fillStyle = h;
    ctx.fillRect(0, 0, W, H);
  }
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  return texture;
}

/** Procedural studio lighting (no external HDR files). */
function makeEnvironment(renderer: THREE.WebGLRenderer) {
  const pmrem = new THREE.PMREMGenerator(renderer);
  const env = new THREE.Scene();
  env.background = new THREE.Color(0x17181b);
  const disposables: Array<{ dispose: () => void }> = [];
  const panel = (
    w: number,
    h: number,
    intensity: number,
    pos: [number, number, number],
    color = 0xffffff
  ) => {
    const geo = new THREE.PlaneGeometry(w, h);
    const mat = new THREE.MeshBasicMaterial({
      color: new THREE.Color(color).multiplyScalar(intensity),
      side: THREE.DoubleSide,
    });
    const m = new THREE.Mesh(geo, mat);
    m.position.set(pos[0], pos[1], pos[2]);
    m.lookAt(0, 0, 0);
    env.add(m);
    disposables.push(geo, mat);
  };
  panel(24, 14, 6.5, [0, 14, 2]); // overhead softbox
  panel(3, 16, 11, [-14, 3, 6], 0xfff3e6); // warm strip, camera left
  panel(3, 16, 8, [14, 4, 5], 0xe6f0ff); // cool strip, camera right
  panel(9, 7, 1.3, [-9, 6, 16]); // front fill, left of camera
  panel(8, 6, 4.2, [8, 9, 16]); // front key, right of camera
  panel(1.1, 12, 8, [-1.5, 5, 17]); // thin strip for a crisp streak on the rims
  panel(26, 8, 2.4, [0, 7, -15]); // back rim light
  panel(40, 40, 0.45, [0, -10, 0]); // floor bounce
  const rt = pmrem.fromScene(env, 0.035);
  disposables.forEach((d) => d.dispose());
  pmrem.dispose();
  return rt;
}

function CoinActionLink({
  item,
  index,
  className,
  setLinkRef,
  onActivate,
  onFocusItem,
  children,
}: {
  item: CoinItem;
  index: number;
  className?: string;
  setLinkRef?: (el: HTMLElement | null) => void;
  onActivate: (index: number) => void;
  onFocusItem: (index: number) => void;
  children: React.ReactNode;
}) {
  if (item.href) {
    return (
      <a
        ref={setLinkRef}
        href={item.href}
        target={item.target}
        rel={item.target === "_blank" ? "noreferrer" : undefined}
        className={className}
        onClick={() => onActivate(index)}
        onFocus={() => onFocusItem(index)}
      >
        {children}
      </a>
    );
  }
  return (
    <button
      ref={setLinkRef}
      type="button"
      className={className}
      onClick={() => onActivate(index)}
      onFocus={() => onFocusItem(index)}
    >
      {children}
    </button>
  );
}

/* -------------------------------------- component ------------------------------------- */

export function CoinRackSelector({
  items,
  title,
  eyebrow,
  defaultIndex,
  autoPlay = true,
  interval = 2800,
  headingFont = '"Samsung Sharp Sans", "SamsungSharpSans", "Outfit", "Lexend", ui-sans-serif, system-ui, sans-serif',
  showLabel = true,
  footer,
  scrollContainerRef,
  scrollSpan,
  hoverGlide = false,
  selectOnAnyClick = false,
  paused = false,
  navigateTo = null,
  onSelect,
  onActiveChange,
  className,
  ...props
}: CoinRackSelectorProps) {
  const count = items.length;
  const initial = Math.min(
    Math.max(defaultIndex ?? Math.floor(count / 2), 0),
    Math.max(count - 1, 0)
  );
  const [active, setActive] = React.useState(initial);
  const [failed, setFailed] = React.useState(false);

  const mountRef = React.useRef<HTMLDivElement>(null);
  const linkRefs = React.useRef<Array<HTMLElement | null>>([]);
  const live = React.useRef({
    items,
    autoPlay,
    interval,
    hoverGlide,
    selectOnAnyClick,
    paused,
    onSelect,
    onActiveChange,
    focusWithin: false,
    selectItem: (() => {}) as (index: number) => void,
    step: (() => {}) as (dir: number) => void,
  });

  React.useEffect(() => {
    live.current.items = items;
    live.current.autoPlay = autoPlay;
    live.current.interval = interval;
    live.current.hoverGlide = hoverGlide;
    live.current.selectOnAnyClick = selectOnAnyClick;
    live.current.paused = paused;
    live.current.onSelect = onSelect;
    live.current.onActiveChange = onActiveChange;
  }, [items, autoPlay, interval, hoverGlide, selectOnAnyClick, paused, onSelect, onActiveChange]);

  React.useEffect(() => {
    if (navigateTo && count > 0) {
      live.current.selectItem(navigateTo.index);
    }
  }, [navigateTo, count]);

  const signature = items.map((i) => `${i.id}:${i.color}:${i.icon ?? ""}`).join("|");

  React.useEffect(() => {
    const mount = mountRef.current;
    const liveState = live.current;
    const list = liveState.items;
    const n = list.length;
    if (!mount || n === 0) return;

    let renderer: THREE.WebGLRenderer;
    try {
      renderer = new THREE.WebGLRenderer({
        antialias: true,
        alpha: true,
        powerPreference: "high-performance",
      });
    } catch {
      queueMicrotask(() => setFailed(true));
      return;
    }
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    renderer.toneMapping = THREE.NeutralToneMapping ?? THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = 1;
    renderer.shadowMap.enabled = true;
    renderer.shadowMap.type = THREE.PCFShadowMap;
    const canvas = renderer.domElement;
    canvas.style.cssText = "display:block;width:100%;height:100%;outline:none";
    mount.appendChild(canvas);

    const reduced = window.matchMedia("(prefers-reduced-motion: reduce)");

    const scene = new THREE.Scene();
    const envRT = makeEnvironment(renderer);
    scene.environment = envRT.texture;

    const camera = new THREE.PerspectiveCamera(24, 1, 0.1, 100);
    camera.position.copy(CAM);
    camera.lookAt(LOOK);

    const key = new THREE.DirectionalLight(0xffffff, 2.4);
    key.position.set(-3.5, 9, -4.5);
    key.castShadow = true;
    key.shadow.mapSize.set(2048, 2048);
    key.shadow.camera.left = -13;
    key.shadow.camera.right = 13;
    key.shadow.camera.top = 7;
    key.shadow.camera.bottom = -5;
    key.shadow.camera.near = 1;
    key.shadow.camera.far = 30;
    key.shadow.bias = -0.0005;
    key.shadow.normalBias = 0.03;
    key.shadow.radius = 5;
    scene.add(key);
    scene.add(key.target);

    /* shared geometry + materials */
    const rimGeo = makeRimGeometry();
    const faceGeo = new THREE.CircleGeometry(RI + 0.03, 96);
    const hitGeo = new THREE.CylinderGeometry(R, R, HALF_T * 2, 20);
    hitGeo.rotateX(Math.PI / 2);
    const blockGeo = makeBlockGeometry();
    const chord = 2 * Math.sqrt(R * R - (R - SINK) * (R - SINK));
    const slotGeo = new THREE.PlaneGeometry(Math.min(chord, 1.3), HALF_T * 2 + 0.03);
    slotGeo.rotateX(-Math.PI / 2);

    const chrome = new THREE.MeshStandardMaterial({
      color: 0xf2f3f5,
      metalness: 1,
      roughness: 0.07,
      envMapIntensity: 1.15,
    });
    const blockMat = new THREE.MeshStandardMaterial({
      color: 0x8f9399,
      metalness: 0.62,
      roughness: 0.42,
      envMapIntensity: 0.8,
    });
    const slotMat = new THREE.MeshBasicMaterial({
      color: 0xffffff,
      toneMapped: false,
      polygonOffset: true,
      polygonOffsetFactor: -2,
      polygonOffsetUnits: -2,
    });
    const hitMat = new THREE.MeshBasicMaterial({ colorWrite: false, depthWrite: false });

    /* neon light from the slots: glowing core + halo on the block + light shaft + bloom */
    const haloTex = makeGlowTexture("halo");
    const shaftTex = makeGlowTexture("shaft");
    const slotLen = Math.min(chord, 1.3);
    const haloGeo = new THREE.PlaneGeometry(1, 1);
    haloGeo.rotateX(-Math.PI / 2);
    const shaftGeo = new THREE.PlaneGeometry(1, 1);
    shaftGeo.translate(0, 0.5, 0);
    const additive = {
      blending: THREE.AdditiveBlending,
      transparent: true,
      depthWrite: false,
      toneMapped: false,
      opacity: 0,
    } as const;
    const haloMats: THREE.MeshBasicMaterial[] = [];
    const shaftMats: THREE.MeshBasicMaterial[] = [];
    const bloomMats: THREE.SpriteMaterial[] = [];
    const shafts: THREE.Mesh[][] = [];
    const blooms: THREE.Sprite[] = [];
    const underA = new THREE.PointLight(0xffffff, 0, 8, 2);
    const underB = new THREE.PointLight(0xffffff, 0, 8, 2);
    scene.add(underA, underB);

    const anisotropy = renderer.capabilities.getMaxAnisotropy();
    const textures = list.map((item) => makeFaceTexture(item, anisotropy));
    const faceMats = list.map(
      (_item, i) =>
        new THREE.MeshPhysicalMaterial({
          map: textures[i],
          roughness: 0.34,
          metalness: 0.25,
          clearcoat: 1,
          clearcoatRoughness: 0.14,
          envMapIntensity: 0.9,
          emissive: 0xffffff,
          emissiveMap: textures[i],
          emissiveIntensity: 0.16,
        })
    );
    const backMats = list.map(
      (item) => new THREE.MeshStandardMaterial({ color: item.color, roughness: 0.4, metalness: 0.3 })
    );

    /* slots (repeated so the rack loops forever) */
    const M = n * Math.ceil(30 / n);
    const groups: THREE.Group[] = [];
    const pivots: THREE.Group[] = [];
    const hits: THREE.Mesh[] = [];
    for (let j = 0; j < M; j++) {
      const g = new THREE.Group();
      const block = new THREE.Mesh(blockGeo, blockMat);
      block.receiveShadow = true;
      g.add(block);

      const slot = new THREE.Mesh(slotGeo, slotMat);
      slot.position.y = 0.002;
      slot.rotation.y = PHI_REST;
      g.add(slot);

      const haloMat = new THREE.MeshBasicMaterial({
        map: haloTex,
        ...additive,
        polygonOffset: true,
        polygonOffsetFactor: -1,
        polygonOffsetUnits: -1,
      });
      const halo = new THREE.Mesh(haloGeo, haloMat);
      halo.position.y = 0.003;
      halo.rotation.y = PHI_REST;
      halo.scale.set(slotLen + 1.1, 1, HALF_T * 2 + 1);
      const shaftMat = new THREE.MeshBasicMaterial({
        map: shaftTex,
        ...additive,
        side: THREE.DoubleSide,
      });
      const shaftA = new THREE.Mesh(shaftGeo, shaftMat);
      shaftA.rotation.y = PHI_REST;
      shaftA.scale.set(slotLen * 1.15, 1, 1);
      const shaftB = new THREE.Mesh(shaftGeo, shaftMat);
      shaftB.scale.set(1.05, 1, 1);
      const bloomMat = new THREE.SpriteMaterial({ map: haloTex, ...additive, depthTest: false });
      const bloom = new THREE.Sprite(bloomMat);
      bloom.position.set(0, 0.12, 0.2);
      bloom.scale.set(3.4, 1.7, 1);
      bloom.renderOrder = 10;
      bloom.visible = false;
      g.add(halo, shaftA, shaftB, bloom);
      haloMats.push(haloMat);
      shaftMats.push(shaftMat);
      bloomMats.push(bloomMat);
      shafts.push([shaftA, shaftB]);
      blooms.push(bloom);

      const pivot = new THREE.Group();
      pivot.position.y = REST_Y;
      pivot.rotation.y = PHI_REST;
      const rim = new THREE.Mesh(rimGeo, chrome);
      rim.castShadow = true;
      rim.receiveShadow = true;
      const front = new THREE.Mesh(faceGeo, faceMats[j % n]);
      front.position.z = HALF_T * 0.7;
      front.receiveShadow = true;
      const back = new THREE.Mesh(faceGeo, backMats[j % n]);
      back.position.z = -HALF_T * 0.7;
      back.rotation.y = Math.PI;
      back.castShadow = true;
      const hit = new THREE.Mesh(hitGeo, hitMat);
      hit.userData.slot = j;
      pivot.add(rim, front, back, hit);
      g.add(pivot);

      scene.add(g);
      groups.push(g);
      pivots.push(pivot);
      hits.push(hit);
    }

    /* state */
    const start = Math.min(Math.max(initial, 0), n - 1);
    let target = start;
    let pos = start;
    let posV = 0;
    const lift = new Float32Array(M);
    const liftV = new Float32Array(M);
    if (reduced.matches) lift[mod(target, M)] = 1;
    let prevSlot = -1;
    let introStart = -1;
    let hover = -1;
    let lastActive = start;
    let idleMs = 0;
    let hovering = false;
    let dragging = false;
    let pxPerSlot = 100;
    let zoom = 1;
    const ptr = new THREE.Vector2();
    const ptrS = new THREE.Vector2();
    const raycaster = new THREE.Raycaster();
    const ndc = new THREE.Vector2();

    // Continuous glide accumulators for right-to-left scroll & hover scrub
    let scrollGoal = pos;
    let scrollIdleMs = 999;
    let hoverGoal = pos;
    let lastScrollProg = -1;
    const span = scrollSpan ?? Math.max(1, n - 1);

    const setTarget = (t: number) => {
      const rounded = Math.round(t);
      if (mod(rounded, M) !== mod(target, M)) prevSlot = mod(target, M);
      target = rounded;
      idleMs = 0;
    };

    const activateSlot = (slotIdx: number) => {
      const appIdx = mod(slotIdx, n);
      const item = live.current.items[appIdx];
      if (!item) return;
      if (item.href) {
        linkRefs.current[appIdx]?.click();
      } else {
        live.current.onSelect?.(item, appIdx);
      }
    };

    live.current.selectItem = (index: number) => {
      const nextT = target + wrapCentered(index - mod(target, n), n);
      setTarget(nextT);
      scrollGoal = nextT;
      hoverGoal = nextT;
    };
    live.current.step = (dir: number) => {
      const nextT = target + dir;
      setTarget(nextT);
      scrollGoal = nextT;
      hoverGoal = nextT;
    };

    // Measure scroll container bounds cleanly without per-frame layout reads
    const scrollBox = { top: 0, range: 1 };
    const measureScrollBox = () => {
      const sc = scrollContainerRef?.current;
      if (!sc) return;
      const r = sc.getBoundingClientRect();
      scrollBox.top = r.top + window.scrollY;
      scrollBox.range = Math.max(1, r.height - window.innerHeight);
    };

    const readScrollProgress = (scrollY: number) => {
      const raw = (scrollY - scrollBox.top) / scrollBox.range;
      return Math.min(Math.max(raw, 0), 1);
    };

    const onExternalScroll = (scrollY: number) => {
      if (!scrollContainerRef?.current) return;
      const p = readScrollProgress(scrollY);
      if (lastScrollProg < 0) {
        lastScrollProg = p;
        return;
      }
      const dp = p - lastScrollProg;
      if (Math.abs(dp) > 0.0001) {
        lastScrollProg = p;
        const deltaSlots = dp * span;
        // Scrolling down (dp > 0) increases pos, driving coins cleanly from right to left
        scrollGoal += deltaSlots;
        hoverGoal = scrollGoal;
        scrollIdleMs = 0;
        idleMs = 0;
      }
    };

    let lenisInstance = (window as unknown as { lenis?: { scroll: number; on: (e: string, cb: (l: { scroll: number }) => void) => void; off: (e: string, cb: (l: { scroll: number }) => void) => void } }).lenis;
    const onLenisScroll = (l: { scroll: number }) => onExternalScroll(l.scroll);
    const onNativeScroll = () => onExternalScroll(window.scrollY);
    const onLenisReady = (e: Event) => {
      const customEvent = e as CustomEvent<typeof lenisInstance>;
      if (customEvent.detail) {
        lenisInstance = customEvent.detail;
        lenisInstance?.on("scroll", onLenisScroll);
      }
    };

    if (scrollContainerRef?.current) {
      measureScrollBox();
      lastScrollProg = readScrollProgress(window.scrollY);
      if (lenisInstance) lenisInstance.on("scroll", onLenisScroll);
      window.addEventListener("lenis-ready", onLenisReady);
      window.addEventListener("scroll", onNativeScroll, { passive: true });
    }

    const resize = () => {
      const w = mount.clientWidth || 1;
      const h = mount.clientHeight || 1;
      renderer.setSize(w, h, false);
      camera.aspect = w / h;
      camera.updateProjectionMatrix();
      const fit = (5.3 * PITCH) / (2 * Math.tan((camera.fov * Math.PI) / 360) * camera.aspect);
      zoom = Math.max(1, fit / CAM.z);
      camera.position.set(CAM.x * zoom, CAM.y * zoom, CAM.z * zoom);
      camera.lookAt(LOOK.x * zoom, LOOK.y * zoom, 0);
      camera.updateMatrixWorld();
      const a = new THREE.Vector3(0, REST_Y, 0).project(camera);
      const b = new THREE.Vector3(PITCH, REST_Y, 0).project(camera);
      pxPerSlot = Math.max(Math.abs(b.x - a.x) * 0.5 * w, 20);
      measureScrollBox();
    };
    const ro = new ResizeObserver(resize);
    ro.observe(mount);
    if (scrollContainerRef?.current) ro.observe(scrollContainerRef.current);
    resize();

    const pick = (e: PointerEvent) => {
      const rect = canvas.getBoundingClientRect();
      ndc.set(
        ((e.clientX - rect.left) / rect.width) * 2 - 1,
        -((e.clientY - rect.top) / rect.height) * 2 + 1
      );
      raycaster.setFromCamera(ndc, camera);
      const hit = raycaster.intersectObjects(hits, false)[0];
      return hit ? (hit.object.userData.slot as number) : -1;
    };

    /* pointer: hover, drag to scroll, click to raise / open */
    let down: { x: number; pos: number; moved: boolean; id: number } | null = null;
    const onDown = (e: PointerEvent) => {
      if (e.button !== 0) return;
      down = { x: e.clientX, pos, moved: false, id: e.pointerId };
    };
    const onMove = (e: PointerEvent) => {
      const rect = canvas.getBoundingClientRect();
      const nx = ((e.clientX - rect.left) / rect.width) * 2 - 1;
      const ny = -((e.clientY - rect.top) / rect.height) * 2 + 1;
      const dxNdc = nx - ptr.x;
      ptr.set(nx, ny);

      if (down && e.pointerId === down.id) {
        const dx = e.clientX - down.x;
        if (!down.moved && Math.abs(dx) > 6) {
          down.moved = true;
          dragging = true;
          canvas.setPointerCapture(e.pointerId);
          canvas.style.cursor = "grabbing";
        }
        if (down.moved) {
          pos = down.pos - dx / pxPerSlot;
          posV = 0;
          scrollGoal = pos;
          hoverGoal = pos;
          setTarget(Math.round(pos));
        }
        return;
      }

      if (e.pointerType === "mouse") {
        hover = pick(e);
        canvas.style.cursor = hover >= 0 ? "pointer" : "grab";
        // Pointer sweep gently advances the rack from right to left while hovering
        if (live.current.hoverGlide && !live.current.paused && !reduced.matches) {
          hoverGoal += Math.abs(dxNdc) * 0.45;
        }
      }
    };
    const onUp = (e: PointerEvent) => {
      if (!down || e.pointerId !== down.id) return;
      const wasDrag = down.moved;
      down = null;
      dragging = false;
      canvas.style.cursor = "grab";
      if (wasDrag) {
        const nextT = Math.round(pos);
        setTarget(nextT);
        scrollGoal = nextT;
        hoverGoal = nextT;
        return;
      }
      const slot = pick(e);
      if (slot < 0) return;
      const current = mod(target, M);
      if (slot === current) {
        activateSlot(slot);
      } else {
        const nextT = target + wrapCentered(slot - current, M);
        setTarget(nextT);
        scrollGoal = nextT;
        hoverGoal = nextT;
        if (live.current.selectOnAnyClick) {
          activateSlot(slot);
        }
      }
    };
    const onCancel = () => {
      down = null;
      dragging = false;
    };
    const onEnter = (e: PointerEvent) => {
      if (e.pointerType === "mouse") {
        hovering = true;
        hoverGoal = pos;
      }
    };
    const onLeave = () => {
      const wasHoverGliding =
        hovering && live.current.hoverGlide && !live.current.paused && !dragging && scrollIdleMs >= 160;
      hovering = false;
      hover = -1;
      ptr.set(0, 0);
      if (wasHoverGliding) {
        const snapT = Math.round(pos);
        setTarget(snapT);
        scrollGoal = snapT;
        hoverGoal = snapT;
      }
    };
    canvas.style.cursor = "grab";
    canvas.addEventListener("pointerdown", onDown);
    canvas.addEventListener("pointermove", onMove);
    canvas.addEventListener("pointerup", onUp);
    canvas.addEventListener("pointercancel", onCancel);
    canvas.addEventListener("pointerenter", onEnter);
    canvas.addEventListener("pointerleave", onLeave);

    /* loop */
    let raf = 0;
    let last = performance.now();
    const tick = (now: number) => {
      raf = requestAnimationFrame(tick);
      const dt = Math.min((now - last) / 1000, 1 / 30);
      last = now;
      const t = now / 1000;
      const still = reduced.matches;
      const cfg = live.current;

      scrollIdleMs += dt * 1000;
      const isScrollDriving = scrollIdleMs < 160;
      const isHoverGliding =
        cfg.hoverGlide && hovering && !dragging && !cfg.paused && !isScrollDriving && !still;

      if (isScrollDriving) {
        if (still) {
          pos = scrollGoal;
        } else {
          pos += (scrollGoal - pos) * (1 - Math.exp(-dt * 18));
        }
        posV = 0;
        const nextT = Math.round(pos);
        if (mod(nextT, M) !== mod(target, M)) {
          prevSlot = mod(target, M);
          target = nextT;
        }
      } else if (isHoverGliding) {
        // Calm right-to-left glide on hover; slows further when directly pointing at a coin for easy clicking
        const glideSpeed = hover >= 0 ? 0.2 : 0.52;
        hoverGoal += glideSpeed * dt;
        pos += (hoverGoal - pos) * (1 - Math.exp(-dt * 12));
        posV = 0;
        scrollGoal = pos;
        const nextT = Math.round(pos);
        if (mod(nextT, M) !== mod(target, M)) {
          prevSlot = mod(target, M);
          target = nextT;
        }
      } else {
        if (cfg.autoPlay && !still && !hovering && !dragging && !cfg.focusWithin && !cfg.paused) {
          idleMs += dt * 1000;
          if (idleMs > cfg.interval) {
            setTarget(target + 1);
            scrollGoal = target;
            hoverGoal = target;
          }
        } else {
          idleMs = 0;
        }

        if (still) {
          pos = target;
          posV = 0;
        } else if (!dragging) {
          posV += (62 * (target - pos) - 15.5 * posV) * dt;
          pos += posV * dt;
        }
      }

      const ai = mod(target, n);
      if (ai !== lastActive) {
        lastActive = ai;
        setActive(ai);
        cfg.onActiveChange?.(cfg.items[ai], ai);
      }

      const k = 1 - Math.exp(-dt * 5);
      ptrS.x += (ptr.x - ptrS.x) * k;
      ptrS.y += (ptr.y - ptrS.y) * k;

      if (introStart < 0) introStart = now;
      const intro = still ? 1 : Math.min((now - introStart) / 900, 1);
      const risen = still || now - introStart > 420;
      const current = mod(target, M);
      for (let j = 0; j < M; j++) {
        const isHovered = j === hover && !dragging;
        const goal = j === current ? (risen ? 1 : 0) : isHovered ? 0.34 : 0;
        if (still) {
          lift[j] = goal;
        } else {
          liftV[j] += (95 * (goal - lift[j]) - 13 * liftV[j]) * dt;
          lift[j] += liftV[j] * dt;
        }
        const x = lift[j];
        const idle = still ? 0 : x;
        groups[j].position.x = wrapCentered(j - pos, M) * PITCH;
        const p = pivots[j];
        p.position.y = REST_Y + LIFT * x + Math.sin(t * 1.4) * 0.035 * idle;
        p.position.z = FORWARD * x;
        const faceTurn = Math.min(1, x * (isHovered && j !== current ? 1.35 : 1));
        p.rotation.y =
          PHI_REST + (PHI_UP - PHI_REST) * faceTurn + (Math.sin(t * 0.9) * 0.06 + ptrS.x * 0.22) * idle;
        p.rotation.x = (-ptrS.y * 0.12 + Math.sin(t * 1.1 + 1) * 0.02) * idle;
        p.scale.setScalar(1 + 0.09 * x);

        const a = Math.min(Math.max(x, 0), 1);
        const flicker = still ? 1 : 0.93 + 0.07 * Math.sin(t * 3.1 + j * 1.7);
        haloMats[j].opacity = (0.2 + 0.32 * a) * intro;
        shaftMats[j].opacity = (0.1 + 0.62 * a) * intro * flicker;
        const shaftH = 0.6 + 2.2 * a;
        shafts[j][0].scale.y = shaftH;
        shafts[j][1].scale.y = shaftH * 0.85;
        bloomMats[j].opacity = 0.24 * a * intro;
        blooms[j].visible = bloomMats[j].opacity > 0.01;
      }

      underA.position.set(groups[current].position.x + 0.1, 0.2, 1.35);
      underA.intensity = 5 * Math.min(Math.max(lift[current], 0), 1) * intro;
      if (prevSlot >= 0) {
        underB.position.set(groups[prevSlot].position.x + 0.1, 0.2, 1.35);
        underB.intensity = 5 * Math.min(Math.max(lift[prevSlot], 0), 1) * intro;
      }
      if (!still) scene.environmentRotation.y = Math.sin(t * 0.28) * 0.3;

      camera.position.set(CAM.x * zoom + ptrS.x * 0.5, CAM.y * zoom + ptrS.y * 0.2, CAM.z * zoom);
      camera.lookAt(LOOK.x * zoom, LOOK.y * zoom, 0);
      renderer.render(scene, camera);
    };
    const io = new IntersectionObserver(([entry]) => {
      if (entry.isIntersecting && !raf) {
        last = performance.now();
        raf = requestAnimationFrame(tick);
      } else if (!entry.isIntersecting && raf) {
        cancelAnimationFrame(raf);
        raf = 0;
      }
    });
    io.observe(mount);

    return () => {
      if (raf) cancelAnimationFrame(raf);
      io.disconnect();
      ro.disconnect();
      if (lenisInstance) lenisInstance.off("scroll", onLenisScroll);
      window.removeEventListener("lenis-ready", onLenisReady);
      window.removeEventListener("scroll", onNativeScroll);
      canvas.removeEventListener("pointerdown", onDown);
      canvas.removeEventListener("pointermove", onMove);
      canvas.removeEventListener("pointerup", onUp);
      canvas.removeEventListener("pointercancel", onCancel);
      canvas.removeEventListener("pointerenter", onEnter);
      canvas.removeEventListener("pointerleave", onLeave);
      liveState.selectItem = () => {};
      liveState.step = () => {};
      [rimGeo, faceGeo, hitGeo, blockGeo, slotGeo, haloGeo, shaftGeo].forEach((g) => g.dispose());
      [...haloMats, ...shaftMats, ...bloomMats].forEach((m) => m.dispose());
      haloTex.dispose();
      shaftTex.dispose();
      [chrome, blockMat, slotMat, hitMat, ...faceMats, ...backMats].forEach((m) => m.dispose());
      textures.forEach((tx) => tx.dispose());
      envRT.dispose();
      renderer.dispose();
      canvas.remove();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [signature]);

  const current = items[Math.min(active, Math.max(count - 1, 0))];
  const activate = (index: number) => onSelect?.(items[index], index);

  return (
    <div
      className={cn(
        "relative isolate flex min-h-[640px] w-full flex-col overflow-hidden bg-[#050505] text-white",
        className
      )}
      onKeyDown={(e) => {
        if (e.key === "ArrowRight") {
          e.preventDefault();
          live.current.step(1);
        } else if (e.key === "ArrowLeft") {
          e.preventDefault();
          live.current.step(-1);
        }
      }}
      onFocus={() => (live.current.focusWithin = true)}
      onBlur={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node)) live.current.focusWithin = false;
      }}
      {...props}
    >
      {/* ambient light behind the headline */}
      <div
        aria-hidden
        className="pointer-events-none absolute inset-0"
        style={{
          background:
            "radial-gradient(70% 45% at 50% 0%, rgba(255,255,255,.075), transparent 70%), radial-gradient(50% 30% at 50% 62%, rgba(255,255,255,.05), transparent 75%)",
        }}
      />

      {/* 3D stage */}
      {!failed && (
        <div
          ref={mountRef}
          aria-hidden
          className="absolute inset-0 select-none"
          style={{
            touchAction: "pan-y",
            maskImage:
              "linear-gradient(90deg, transparent, black 14%, black 86%, transparent), linear-gradient(180deg, black 78%, transparent 100%)",
            WebkitMaskImage:
              "linear-gradient(90deg, transparent, black 14%, black 86%, transparent), linear-gradient(180deg, black 78%, transparent 100%)",
            maskComposite: "intersect",
            WebkitMaskComposite: "source-in",
          }}
        />
      )}

      {/* vignette + fine grain */}
      <div
        aria-hidden
        className="pointer-events-none absolute inset-0"
        style={{
          background:
            "radial-gradient(120% 85% at 50% 48%, transparent 55%, rgba(0,0,0,.6) 100%)",
        }}
      />
      <div
        aria-hidden
        className="pointer-events-none absolute inset-0 opacity-[0.07] mix-blend-overlay"
        style={{
          backgroundImage:
            "url(\"data:image/svg+xml;utf8,<svg xmlns='http://www.w3.org/2000/svg' width='160' height='160'><filter id='n'><feTurbulence type='fractalNoise' baseFrequency='.9' numOctaves='2' stitchTiles='stitch'/></filter><rect width='100%' height='100%' filter='url(%23n)'/></svg>\")",
        }}
      />

      {/* headline */}
      <div className="pointer-events-none relative z-10 flex flex-col items-center px-6 pt-14 text-center sm:pt-16">
        {eyebrow && (
          <div className="mb-3 flex items-center gap-2 font-mono text-[10px] sm:text-[11px] font-semibold uppercase tracking-[0.25em] text-white/50">
            {eyebrow}
          </div>
        )}
        {title && (
          <h2
            className="max-w-xl text-balance text-[2.5rem] font-medium leading-[1.04] tracking-[-0.02em] sm:text-6xl"
            style={{ fontFamily: headingFont }}
          >
            {title}
          </h2>
        )}
        {showLabel && current && (
          <CoinActionLink
            item={current}
            index={active}
            className="group pointer-events-auto mt-6 inline-flex items-center gap-2 rounded-full border border-white/10 bg-white/[0.06] py-1.5 pl-3 pr-2.5 text-sm text-white/85 backdrop-blur-md transition-colors hover:bg-white/[0.12] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/60 cursor-pointer"
            onActivate={activate}
            onFocusItem={(idx) => live.current.selectItem(idx)}
          >
            <span
              className="h-2 w-2 rounded-full transition-colors duration-500"
              style={{ background: current.color, boxShadow: `0 0 10px ${current.color}` }}
            />
            <span style={{ fontFamily: headingFont }}>{current.label}</span>
            <svg
              aria-hidden
              viewBox="0 0 16 16"
              className="h-3.5 w-3.5 text-white/50 transition-transform group-hover:translate-x-0.5 group-hover:text-white"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.75"
              strokeLinecap="round"
              strokeLinejoin="round"
            >
              <path d="M3 8h10M9 4l4 4-4 4" />
            </svg>
          </CoinActionLink>
        )}
      </div>

      {/* keyboard / screen-reader navigation (also the fallback without WebGL) */}
      <nav
        aria-label="Options"
        className={
          failed ? "relative z-10 mt-10 flex flex-wrap justify-center gap-2 px-6" : "sr-only"
        }
      >
        {items.map((item, i) => (
          <CoinActionLink
            key={item.id}
            item={item}
            index={i}
            setLinkRef={(el) => void (linkRefs.current[i] = el)}
            className={
              failed
                ? "rounded-full border border-white/15 px-4 py-2 text-sm text-white/90 hover:bg-white/10"
                : undefined
            }
            onActivate={activate}
            onFocusItem={(idx) => live.current.selectItem(idx)}
          >
            {item.label}
          </CoinActionLink>
        ))}
      </nav>

      {footer && (
        <div className="pointer-events-none absolute inset-x-0 bottom-7 z-10 flex justify-center [&>*]:pointer-events-auto">
          {footer}
        </div>
      )}
    </div>
  );
}

export default CoinRackSelector;
