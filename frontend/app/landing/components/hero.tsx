"use client"

import * as React from "react"
import Lenis from "lenis"

// Exactly 85 frames exist in public/hero: frame-001.jpg through frame-085.jpg
const TOTAL_FRAMES = 85
const FRAME_PREFIX = "/hero/frame-"
const SOURCE_WIDTH = 3840
const SOURCE_HEIGHT = 2160

// Piecewise smooth Hermite keyframes mapping normalized scroll (0..1) -> frame (1..85)
// Paces the intro briskly, gives tactile weight to assembly, and widens the dramatic CRT zoom
const SCROLL_KEYFRAMES: ReadonlyArray<readonly [number, number]> = [
  [0.0, 1.0],
  [0.12, 16.0],
  [0.44, 43.0],
  [0.56, 54.0],
  [0.88, 76.0],
  [1.0, 85.0],
]

const clamp = (v: number, min: number, max: number) => Math.min(Math.max(v, min), max)
const lerp = (a: number, b: number, t: number) => a + (b - a) * t
const smoothstep = (t: number) => {
  const c = clamp(t, 0, 1)
  return c * c * (3 - 2 * c)
}
const easeOutQuart = (t: number) => 1 - Math.pow(1 - clamp(t, 0, 1), 4)
const easeInCubic = (t: number) => Math.pow(clamp(t, 0, 1), 3)

// Precompute monotone Fritsch-Carlson tangents for smooth, kink-free frame pacing
const KEYFRAME_TANGENTS: number[] = (() => {
  const n = SCROLL_KEYFRAMES.length
  const d: number[] = []
  for (let i = 0; i < n - 1; i++) {
    const dx = SCROLL_KEYFRAMES[i + 1][0] - SCROLL_KEYFRAMES[i][0]
    const dy = SCROLL_KEYFRAMES[i + 1][1] - SCROLL_KEYFRAMES[i][1]
    d.push(dy / dx)
  }
  const m = new Array<number>(n).fill(0)
  m[0] = d[0]
  m[n - 1] = d[n - 2]
  for (let i = 1; i < n - 1; i++) {
    if (d[i - 1] * d[i] <= 0) {
      m[i] = 0
    } else {
      const w1 = 2 * (SCROLL_KEYFRAMES[i + 1][0] - SCROLL_KEYFRAMES[i][0]) + (SCROLL_KEYFRAMES[i][0] - SCROLL_KEYFRAMES[i - 1][0])
      const w2 = (SCROLL_KEYFRAMES[i + 1][0] - SCROLL_KEYFRAMES[i][0]) + 2 * (SCROLL_KEYFRAMES[i][0] - SCROLL_KEYFRAMES[i - 1][0])
      m[i] = (w1 + w2) / (w1 / d[i - 1] + w2 / d[i])
    }
  }
  return m
})()

function scrollToFloatFrame(p: number): number {
  const x = clamp(p, 0, 1)
  if (x <= 0) return 1
  if (x >= 1) return TOTAL_FRAMES

  for (let i = 0; i < SCROLL_KEYFRAMES.length - 1; i++) {
    const [x0, y0] = SCROLL_KEYFRAMES[i]
    const [x1, y1] = SCROLL_KEYFRAMES[i + 1]
    if (x <= x1) {
      const h = x1 - x0
      const t = (x - x0) / h
      const t2 = t * t
      const t3 = t2 * t
      const h00 = 2 * t3 - 3 * t2 + 1
      const h10 = t3 - 2 * t2 + t
      const h01 = -2 * t3 + 3 * t2
      const h11 = t3 - t2
      return clamp(h00 * y0 + h10 * h * KEYFRAME_TANGENTS[i] + h01 * y1 + h11 * h * KEYFRAME_TANGENTS[i + 1], 1, TOTAL_FRAMES)
    }
  }
  return TOTAL_FRAMES
}

interface KineticLineRefs {
  root: HTMLDivElement | null
  rule: HTMLDivElement | null
  lines: Array<HTMLSpanElement | null>
}

/**
 * Drives staggered masked kinetic typography reveals on GPU-composited transforms:
 * each line slices upward out of an overflow mask with subtle skew & scale snap,
 * floats lightly during the hold window, and sweeps upward on exit.
 */
function applyKineticGroup(
  refs: KineticLineRefs,
  p: number,
  enterStart: number,
  enterEnd: number,
  exitStart: number,
  exitEnd: number
) {
  const { root, rule, lines } = refs
  if (!root) return

  if (p <= enterStart || p >= exitEnd) {
    if (root.style.visibility !== "hidden") {
      root.style.opacity = "0"
      root.style.visibility = "hidden"
    }
    return
  }

  root.style.visibility = "visible"
  root.style.opacity = "1"

  const enterDur = enterEnd - enterStart
  const exitDur = exitEnd - exitStart
  const holdProg = clamp((p - enterEnd) / Math.max(0.001, exitStart - enterEnd), 0, 1)

  // Subtle architectural rule expansion
  if (rule) {
    let ruleScale = 1
    if (p < enterEnd) {
      ruleScale = easeOutQuart((p - enterStart) / enterDur)
    } else if (p > exitStart) {
      ruleScale = 1 - easeInCubic((p - exitStart) / exitDur)
    }
    rule.style.transform = `scaleX(${ruleScale.toFixed(4)})`
    rule.style.opacity = ruleScale.toFixed(3)
  }

  // Staggered masked line reveals
  const count = lines.length
  const staggerSpan = count > 1 ? 0.34 : 0
  for (let i = 0; i < count; i++) {
    const el = lines[i]
    if (!el) continue

    const delay = count > 1 ? (i / (count - 1)) * staggerSpan : 0
    const lineEnterT = clamp(((p - enterStart) / enterDur - delay) / (1 - staggerSpan), 0, 1)
    const lineExitT = clamp(((p - exitStart) / exitDur - delay * 0.65) / (1 - staggerSpan * 0.65), 0, 1)

    let yPct = 0
    let skewDeg = 0
    let scale = 1
    let opacity = 1

    if (p < enterEnd) {
      const e = easeOutQuart(lineEnterT)
      yPct = (1 - e) * 126
      skewDeg = (1 - e) * 3.8
      scale = lerp(1.06, 1, e)
      opacity = clamp(lineEnterT * 2.4, 0, 1)
    } else if (p > exitStart) {
      const e = easeInCubic(lineExitT)
      yPct = -e * 120
      skewDeg = -e * 2.4
      scale = lerp(1, 0.97, e)
      opacity = 1 - e
    } else {
      // Gentle living drift during active hold
      yPct = lerp(1.5, -2.5, holdProg)
    }

    el.style.opacity = opacity.toFixed(3)
    el.style.transform = `translate3d(0, ${yPct.toFixed(2)}%, 0) skewY(${skewDeg.toFixed(2)}deg) scale(${scale.toFixed(4)})`
  }
}

/**
 * Computes responsive bitmap decode resolution capped well below 4K so all 85 frames
 * stay locked in GPU/RAM without Chromium decode-cache eviction or main-thread stalls.
 */
function getTargetDecodeSize(): { width: number; height: number } {
  if (typeof window === "undefined") return { width: 1440, height: 810 }
  const vw = window.innerWidth || 1440
  const dpr = Math.min(window.devicePixelRatio || 1, 1.35)
  const targetW = vw <= 768 ? 960 : clamp(Math.round(vw * dpr), 1280, 1600)
  const targetH = Math.round((targetW * SOURCE_HEIGHT) / SOURCE_WIDTH)
  return { width: targetW, height: targetH }
}

/**
 * Decodes a JPEG blob directly into a pre-resized ImageBitmap off the main thread.
 * Falls back to scratch-canvas downscaling on browsers that ignore resize options.
 */
async function decodeScaledBitmap(
  blob: Blob,
  targetW: number,
  targetH: number,
  scratchCanvas: HTMLCanvasElement | null
): Promise<ImageBitmap> {
  let bmp: ImageBitmap
  try {
    bmp = await createImageBitmap(blob, {
      resizeWidth: targetW,
      resizeHeight: targetH,
      resizeQuality: "high",
    })
  } catch {
    bmp = await createImageBitmap(blob)
  }

  // Fallback downscale for browsers that ignore createImageBitmap resize options
  if (bmp.width > targetW * 1.1 && scratchCanvas) {
    scratchCanvas.width = targetW
    scratchCanvas.height = targetH
    const sctx = scratchCanvas.getContext("2d", { alpha: false })
    if (sctx) {
      sctx.imageSmoothingEnabled = true
      sctx.imageSmoothingQuality = "high"
      sctx.drawImage(bmp, 0, 0, targetW, targetH)
      bmp.close()
      return await createImageBitmap(scratchCanvas)
    }
  }
  return bmp
}

/**
 * Computes tall, commanding assembly framing that clears the fixed top navbar
 * cleanly on all aspect ratios, expands as parts converge, and smoothly pushes
 * full-bleed into the CRT zoom.
 */
function getCanvasPlacement(cW: number, cH: number, floatFrame: number) {
  const coverScale = Math.max(cW / SOURCE_WIDTH, cH / SOURCE_HEIGHT)
  const fitHeightScale = cH / SOURCE_HEIGHT
  const subjectWidthScale = cW / (SOURCE_WIDTH * 0.52)
  const assemblyBaseScale = Math.min(fitHeightScale, subjectWidthScale)

  // Grow smoothly from generous exploded fit (0.90) to bold assembled stature (0.97)
  const breath = smoothstep((floatFrame - 1) / 49)
  const assemblyFactor = cW < cH ? lerp(0.92, 0.99, breath) : lerp(0.9, 0.97, breath)
  const assemblyScale = assemblyBaseScale * assemblyFactor

  // Smooth push-in transition from framed assembly into edge-to-edge CRT zoom (frames 50 -> 63.5)
  const zoomT = smoothstep((floatFrame - 50) / 13.5)
  const scale = lerp(assemblyScale, coverScale, zoomT)

  const drawW = SOURCE_WIDTH * scale
  const drawH = SOURCE_HEIGHT * scale

  // Slightly lowered below top navbar during exploded start, rising smoothly to true center
  const startCenterY = cW < cH ? cH * 0.525 : cH * 0.548
  const endAssemblyCenterY = cW < cH ? cH * 0.515 : cH * 0.532
  const assemblyCenterY = lerp(startCenterY, endAssemblyCenterY, breath)
  const centerY = lerp(assemblyCenterY, cH * 0.5, zoomT)

  return {
    offX: Math.round((cW - drawW) * 0.5),
    offY: Math.round(centerY - drawH * 0.5),
    drawW: Math.round(drawW),
    drawH: Math.round(drawH),
    zoomT,
  }
}

export default function HeroSection() {
  const containerRef = React.useRef<HTMLDivElement>(null)
  const canvasRef = React.useRef<HTMLCanvasElement>(null)
  const ctxRef = React.useRef<CanvasRenderingContext2D | null>(null)

  const framesRef = React.useRef<Array<ImageBitmap | null>>(new Array(TOTAL_FRAMES + 1).fill(null))
  const [isReady, setIsReady] = React.useState(false)

  // Mutable animation & cached geometry refs (zero React re-renders & zero layout thrashing on scroll)
  const targetProgressRef = React.useRef(0)
  const currentProgressRef = React.useRef(0)
  const lastRenderedFloatRef = React.useRef(-1)
  const lastDrawnIdxRef = React.useRef(-1)
  const needsDrawRef = React.useRef(true)
  const rafIdRef = React.useRef<number | null>(null)
  const lastTimeRef = React.useRef(0)
  const reducedMotionRef = React.useRef(false)

  const metricsRef = React.useRef({
    sectionTop: 0,
    scrollable: 1,
    canvasW: 0,
    canvasH: 0,
  })

  // Direct DOM refs for staggered kinetic typography & HUD cues
  const p1Refs = React.useRef<KineticLineRefs>({ root: null, rule: null, lines: [null, null, null] })
  const p2Refs = React.useRef<KineticLineRefs>({ root: null, rule: null, lines: [null, null] })
  const p3Refs = React.useRef<KineticLineRefs>({ root: null, rule: null, lines: [null, null] })
  const p3ScrimRef = React.useRef<HTMLDivElement>(null)
  const scrollCueRef = React.useRef<HTMLDivElement>(null)
  const bottomBridgeRef = React.useRef<HTMLDivElement>(null)

  const findNearestFrame = React.useCallback((index: number): { bmp: ImageBitmap; frameNum: number } | null => {
    const exact = framesRef.current[index]
    if (exact) return { bmp: exact, frameNum: index }
    for (let d = 1; d < TOTAL_FRAMES; d++) {
      if (index - d >= 1 && framesRef.current[index - d]) {
        return { bmp: framesRef.current[index - d]!, frameNum: index - d }
      }
      if (index + d <= TOTAL_FRAMES && framesRef.current[index + d]) {
        return { bmp: framesRef.current[index + d]!, frameNum: index + d }
      }
    }
    return null
  }, [])

  const renderAtProgress = React.useCallback(
    (p: number) => {
      const floatFrame = scrollToFloatFrame(p)

      // Update staggered kinetic typography directly on GPU layers
      applyKineticGroup(p1Refs.current, p, 0.025, 0.11, 0.26, 0.34)
      applyKineticGroup(p2Refs.current, p, 0.34, 0.425, 0.575, 0.655)
      applyKineticGroup(p3Refs.current, p, 0.655, 0.74, 0.89, 0.96)

      if (p3ScrimRef.current) {
        let scrimOp = 0
        if (p > 0.655 && p < 0.96) {
          if (p < 0.74) scrimOp = smoothstep((p - 0.655) / 0.085)
          else if (p > 0.89) scrimOp = 1 - smoothstep((p - 0.89) / 0.07)
          else scrimOp = 1
        }
        p3ScrimRef.current.style.opacity = scrimOp.toFixed(3)
      }

      if (scrollCueRef.current) {
        const cueOpacity = clamp(1 - p * 12, 0, 1)
        scrollCueRef.current.style.opacity = cueOpacity.toFixed(3)
        scrollCueRef.current.style.visibility = cueOpacity > 0.01 ? "visible" : "hidden"
        scrollCueRef.current.style.transform = `translate3d(-50%, ${(p * 28).toFixed(1)}px, 0)`
      }

      if (bottomBridgeRef.current) {
        const bridgeOpacity = smoothstep((p - 0.82) / 0.18)
        bottomBridgeRef.current.style.opacity = bridgeOpacity.toFixed(3)
      }

      const canvas = canvasRef.current
      if (!canvas) return
      let ctx = ctxRef.current
      if (!ctx) {
        ctx = canvas.getContext("2d", { alpha: false })
        ctxRef.current = ctx
      }
      if (!ctx) return

      const cW = metricsRef.current.canvasW || canvas.width
      const cH = metricsRef.current.canvasH || canvas.height
      if (!cW || !cH) return

      if (!needsDrawRef.current && Math.abs(floatFrame - lastRenderedFloatRef.current) < 0.002) {
        return
      }

      const idx0 = clamp(Math.floor(floatFrame), 1, TOTAL_FRAMES)
      const idx1 = clamp(idx0 + 1, 1, TOTAL_FRAMES)
      const frac = floatFrame - idx0

      const nearest = findNearestFrame(idx0)
      if (!nearest) return

      const bmp0 = nearest.bmp
      const bmp1 = nearest.frameNum === idx0 && idx1 !== idx0 ? framesRef.current[idx1] : null

      ctx.imageSmoothingEnabled = true
      ctx.imageSmoothingQuality = "medium"

      const { offX, offY, drawW, drawH, zoomT } = getCanvasPlacement(cW, cH, floatFrame)

      // Clear letterbox space to pure obsidian black whenever the scaled frame doesn't cover the full canvas
      if (zoomT < 1 || offX > 0 || offY > 0) {
        ctx.fillStyle = "#000000"
        ctx.fillRect(0, 0, cW, cH)
      }

      ctx.globalAlpha = 1
      ctx.drawImage(bmp0, offX, offY, drawW, drawH)

      // Sub-frame optical cross-dissolve eliminates discrete frame popping while keeping rest frames razor sharp
      if (bmp1) {
        const isRapidZoom = idx0 >= 57 && idx0 <= 75
        const blend = isRapidZoom
          ? smoothstep((frac - 0.42) / 0.16)
          : smoothstep((frac - 0.25) / 0.5)
        if (blend > 0.01 && blend < 0.99) {
          ctx.globalAlpha = blend
          ctx.drawImage(bmp1, offX, offY, drawW, drawH)
          ctx.globalAlpha = 1
        } else if (blend >= 0.99) {
          ctx.drawImage(bmp1, offX, offY, drawW, drawH)
        }
      }

      lastDrawnIdxRef.current = nearest.frameNum
      lastRenderedFloatRef.current = floatFrame
      needsDrawRef.current = false
    },
    [findNearestFrame]
  )

  const startLoop = React.useCallback(() => {
    if (rafIdRef.current !== null) return
    lastTimeRef.current = performance.now()

    const tick = (now: number) => {
      const dt = Math.min((now - lastTimeRef.current) / 1000, 0.05)
      lastTimeRef.current = now

      const target = targetProgressRef.current
      const current = currentProgressRef.current
      const diff = target - current

      if (reducedMotionRef.current || Math.abs(diff) < 0.00006) {
        currentProgressRef.current = target
        renderAtProgress(target)
        rafIdRef.current = null
        return
      }

      // Snappy frame-rate-independent damping eliminates wheel jitter & scrollbar jumps without sluggish lag
      const factor = 1 - Math.exp(-22 * dt)
      const next = current + diff * factor
      currentProgressRef.current = next
      renderAtProgress(next)

      rafIdRef.current = requestAnimationFrame(tick)
    }

    rafIdRef.current = requestAnimationFrame(tick)
  }, [renderAtProgress])

  // Priority-ordered progressive preloader using off-thread ImageBitmap resizing
  React.useEffect(() => {
    let cancelled = false
    const frames = framesRef.current
    const { width: targetW, height: targetH } = getTargetDecodeSize()
    const scratchCanvas = document.createElement("canvas")

    const loadFrame = async (index: number) => {
      if (cancelled || frames[index]) return
      const padded = String(index).padStart(3, "0")
      try {
        const res = await fetch(`${FRAME_PREFIX}${padded}.jpg`, { cache: "force-cache" })
        if (!res.ok || cancelled) return
        const blob = await res.blob()
        if (cancelled) return
        const bmp = await decodeScaledBitmap(blob, targetW, targetH, scratchCanvas)
        if (cancelled) {
          bmp.close()
          return
        }
        frames[index] = bmp
        const currentFloat = scrollToFloatFrame(currentProgressRef.current)
        const distToTarget = Math.abs(currentFloat - index)
        const distToDrawn = Math.abs(currentFloat - lastDrawnIdxRef.current)
        if (distToTarget < 2 || distToTarget < distToDrawn) {
          needsDrawRef.current = true
          startLoop()
        }
      } catch {
        // Skip failed frame gracefully; findNearestFrame falls back to adjacent frame
      }
    }

    const loadAll = async () => {
      // 1. Decode frame 1 (and current scroll target if page loaded scrolled) for instant first paint
      const initialIdx = clamp(Math.round(scrollToFloatFrame(currentProgressRef.current)), 1, TOTAL_FRAMES)
      await loadFrame(initialIdx)
      if (initialIdx !== 1) {
        await loadFrame(1)
      }
      if (cancelled) return
      setIsReady(true)
      needsDrawRef.current = true
      renderAtProgress(currentProgressRef.current)

      // 2. Priority queue: coarse stride across whole timeline first, then remaining backfill
      const priorityQueue: number[] = []
      const seen = new Set<number>([1, initialIdx])
      for (let i = 5; i <= TOTAL_FRAMES; i += 4) {
        if (!seen.has(i)) {
          priorityQueue.push(i)
          seen.add(i)
        }
      }
      for (let i = 2; i <= TOTAL_FRAMES; i++) {
        if (!seen.has(i)) priorityQueue.push(i)
      }

      const CONCURRENCY = 6
      let cursor = 0
      const worker = async () => {
        while (!cancelled && cursor < priorityQueue.length) {
          const idx = priorityQueue[cursor++]
          await loadFrame(idx)
        }
      }

      await Promise.all(Array.from({ length: CONCURRENCY }, () => worker()))
    }

    loadAll()

    return () => {
      cancelled = true
      for (let i = 1; i <= TOTAL_FRAMES; i++) {
        frames[i]?.close()
        frames[i] = null
      }
    }
  }, [renderAtProgress, startLoop])

  // Measure layout & calibrate canvas buffer on mount and resize (zero per-scroll layout queries)
  React.useEffect(() => {
    const mq = window.matchMedia("(prefers-reduced-motion: reduce)")
    const syncMotionPref = () => {
      reducedMotionRef.current = mq.matches
    }
    syncMotionPref()
    mq.addEventListener("change", syncMotionPref)

    const measureAndResize = () => {
      const container = containerRef.current
      const canvas = canvasRef.current
      if (!container || !canvas) return

      const rect = container.getBoundingClientRect()
      const vh = window.innerHeight || 1
      metricsRef.current.sectionTop = rect.top + window.scrollY
      metricsRef.current.scrollable = Math.max(1, rect.height - vh)

      const dpr = Math.min(window.devicePixelRatio || 1, 1.5)
      const cWidth = canvas.clientWidth || window.innerWidth
      const cHeight = canvas.clientHeight || vh
      const targetW = Math.round(cWidth * dpr)
      const targetH = Math.round(cHeight * dpr)

      if (canvas.width !== targetW || canvas.height !== targetH) {
        canvas.width = targetW
        canvas.height = targetH
      }
      metricsRef.current.canvasW = targetW
      metricsRef.current.canvasH = targetH

      const scrollY = window.scrollY
      targetProgressRef.current = clamp(
        (scrollY - metricsRef.current.sectionTop) / metricsRef.current.scrollable,
        0,
        1
      )
      needsDrawRef.current = true
      startLoop()
    }

    measureAndResize()

    const ro = new ResizeObserver(measureAndResize)
    if (containerRef.current) ro.observe(containerRef.current)
    window.addEventListener("resize", measureAndResize)

    return () => {
      mq.removeEventListener("change", syncMotionPref)
      ro.disconnect()
      window.removeEventListener("resize", measureAndResize)
    }
  }, [startLoop])

  // Unified scroll listener bound to Lenis & native scroll (updates target ref only)
  React.useEffect(() => {
    const updateTargetFromScroll = (scrollY: number) => {
      const { sectionTop, scrollable } = metricsRef.current
      const nextTarget = clamp((scrollY - sectionTop) / scrollable, 0, 1)
      if (Math.abs(nextTarget - targetProgressRef.current) > 0.00005) {
        targetProgressRef.current = nextTarget
        startLoop()
      }
    }

    const onLenisScroll = (lenis: Lenis) => {
      updateTargetFromScroll(lenis.scroll)
    }

    const onNativeScroll = () => {
      updateTargetFromScroll(window.scrollY)
    }

    let lenisInstance = (window as unknown as { lenis?: Lenis }).lenis
    if (lenisInstance) {
      lenisInstance.on("scroll", onLenisScroll)
      updateTargetFromScroll(lenisInstance.scroll)
    }

    const onLenisReady = (e: Event) => {
      const customEvent = e as CustomEvent<Lenis>
      if (customEvent.detail) {
        lenisInstance = customEvent.detail
        lenisInstance.on("scroll", onLenisScroll)
        updateTargetFromScroll(lenisInstance.scroll)
      }
    }

    window.addEventListener("lenis-ready", onLenisReady)
    window.addEventListener("scroll", onNativeScroll, { passive: true })

    // Initial sync
    const initialP = clamp(
      (window.scrollY - metricsRef.current.sectionTop) / metricsRef.current.scrollable,
      0,
      1
    )
    targetProgressRef.current = initialP
    currentProgressRef.current = initialP
    renderAtProgress(initialP)

    return () => {
      if (rafIdRef.current !== null) {
        cancelAnimationFrame(rafIdRef.current)
        rafIdRef.current = null
      }
      if (lenisInstance) {
        lenisInstance.off("scroll", onLenisScroll)
      }
      window.removeEventListener("lenis-ready", onLenisReady)
      window.removeEventListener("scroll", onNativeScroll)
    }
  }, [renderAtProgress, startLoop])

  return (
    <section
      ref={containerRef}
      id="features"
      className="relative w-full bg-[#000000] select-none"
      style={{
        height: "420vh",
      }}
    >
      <div className="sticky top-0 h-screen w-full overflow-hidden flex items-center justify-center bg-[#000000]">
        {/* ================= 85-FRAME FULL-BLEED CANVAS VIDEO SCRUB ================= */}
        <canvas
          ref={canvasRef}
          className="absolute inset-0 w-full h-full block z-10"
          style={{
            opacity: isReady ? 1 : 0,
            transition: "opacity 0.35s ease-out",
          }}
        />

        {/* Subtle Top & Dynamic Bottom Bridge Vignettes */}
        <div className="absolute top-0 inset-x-0 h-24 bg-gradient-to-b from-black/55 via-black/20 to-transparent pointer-events-none z-15" />
        <div
          ref={p3ScrimRef}
          className="absolute bottom-0 inset-x-0 h-56 bg-gradient-to-t from-black/90 via-black/55 to-transparent pointer-events-none z-20"
          style={{ opacity: 0 }}
        />
        <div
          ref={bottomBridgeRef}
          className="absolute bottom-0 inset-x-0 h-44 bg-gradient-to-t from-[#0D0D0D] via-[#0D0D0D]/60 to-transparent pointer-events-none z-15"
          style={{ opacity: 0 }}
        />

        {/* ================= STAGGERED MASKED KINETIC TYPOGRAPHY ================= */}
        <div className="absolute inset-0 z-25 pointer-events-none overflow-hidden">
          {/* Act 1: THE BEST WAY — Bold unified left-flank lockup */}
          <div
            ref={(el) => {
              p1Refs.current.root = el
            }}
            className="absolute inset-0 flex items-end lg:items-center justify-start px-6 sm:px-10 lg:px-[5.5vw] pb-[9vh] lg:pb-0"
            style={{ opacity: 0, visibility: "hidden" }}
          >
            <div className="flex flex-col items-start">
              <div className="overflow-hidden py-1 -my-1">
                <span
                  ref={(el) => {
                    p1Refs.current.lines[0] = el
                  }}
                  className="block font-sans text-[12px] sm:text-sm lg:text-base font-bold uppercase tracking-[0.38em] text-white/65 will-change-transform origin-left"
                >
                  THE
                </span>
              </div>

              <div
                ref={(el) => {
                  p1Refs.current.rule = el
                }}
                className="w-10 sm:w-14 h-[2px] bg-white/40 my-2.5 sm:my-3 origin-left will-change-transform"
              />

              <div className="overflow-hidden py-2 -my-2">
                <span
                  ref={(el) => {
                    p1Refs.current.lines[1] = el
                  }}
                  className="block font-sans text-white font-black uppercase tracking-[-0.055em] text-[14vw] sm:text-[9.5vw] lg:text-[5.8vw] leading-[0.88] will-change-transform origin-bottom-left"
                  style={{ textShadow: "0 18px 50px rgba(0,0,0,0.9)" }}
                >
                  BEST
                </span>
              </div>

              <div className="overflow-hidden py-2 -my-2 mt-1">
                <span
                  ref={(el) => {
                    p1Refs.current.lines[2] = el
                  }}
                  className="block font-sans text-white/90 font-black uppercase tracking-[-0.055em] text-[14vw] sm:text-[9.5vw] lg:text-[5.8vw] leading-[0.88] will-change-transform origin-bottom-left"
                  style={{ textShadow: "0 18px 50px rgba(0,0,0,0.9)" }}
                >
                  WAY
                </span>
              </div>
            </div>
          </div>

          {/* Act 2: TO PREDICT — Symmetric right-flank response as hardware snaps together */}
          <div
            ref={(el) => {
              p2Refs.current.root = el
            }}
            className="absolute inset-0 flex items-end lg:items-center justify-end px-6 sm:px-10 lg:px-[5.5vw] pb-[9vh] lg:pb-0"
            style={{ opacity: 0, visibility: "hidden" }}
          >
            <div className="flex flex-col items-end text-right">
              <div className="overflow-hidden py-1 -my-1">
                <span
                  ref={(el) => {
                    p2Refs.current.lines[0] = el
                  }}
                  className="block font-sans text-[12px] sm:text-sm lg:text-base font-bold uppercase tracking-[0.38em] text-white/65 will-change-transform origin-right"
                >
                  TO
                </span>
              </div>

              <div
                ref={(el) => {
                  p2Refs.current.rule = el
                }}
                className="w-10 sm:w-14 h-[2px] bg-white/40 my-2.5 sm:my-3 origin-right will-change-transform"
              />

              <div className="overflow-hidden py-2 -my-2">
                <span
                  ref={(el) => {
                    p2Refs.current.lines[1] = el
                  }}
                  className="block font-sans text-white font-black uppercase tracking-[-0.055em] text-[13vw] sm:text-[8.5vw] lg:text-[4.8vw] leading-[0.9] will-change-transform origin-bottom-right"
                  style={{ textShadow: "0 18px 50px rgba(0,0,0,0.9)" }}
                >
                  PREDICT
                </span>
              </div>
            </div>
          </div>

          {/* Act 3: IS TO CREATE IT — Full-stage lower climax beneath the glowing Lumia boot screen */}
          <div
            ref={(el) => {
              p3Refs.current.root = el
            }}
            className="absolute inset-0 flex items-end justify-center px-6 pb-[4.5vh] sm:pb-[5.5vh]"
            style={{ opacity: 0, visibility: "hidden" }}
          >
            <div className="flex flex-col items-center text-center">
              <div className="overflow-hidden py-1 -my-1">
                <span
                  ref={(el) => {
                    p3Refs.current.lines[0] = el
                  }}
                  className="block font-sans text-[12px] sm:text-sm lg:text-base font-bold uppercase tracking-[0.42em] text-white/75 will-change-transform origin-bottom"
                  style={{ textShadow: "0 6px 24px rgba(0,0,0,0.95)" }}
                >
                  IS TO
                </span>
              </div>

              <div
                ref={(el) => {
                  p3Refs.current.rule = el
                }}
                className="w-12 sm:w-16 h-[2px] bg-white/45 my-2.5 origin-center will-change-transform"
              />

              <div className="overflow-hidden py-2 -my-2">
                <span
                  ref={(el) => {
                    p3Refs.current.lines[1] = el
                  }}
                  className="block font-sans text-white font-black uppercase tracking-[-0.055em] text-[12.5vw] sm:text-[7.8vw] lg:text-[6.8vw] leading-[0.9] whitespace-nowrap will-change-transform origin-bottom"
                  style={{ textShadow: "0 20px 60px rgba(0,0,0,0.95)" }}
                >
                  CREATE <span className="text-white/85">IT</span>
                </span>
              </div>
            </div>
          </div>
        </div>

        {/* Minimal Scroll Cue at start */}
        <div
          ref={scrollCueRef}
          className="absolute bottom-6 sm:bottom-8 left-1/2 z-20 pointer-events-none flex flex-col items-center gap-2 will-change-transform"
          style={{
            opacity: 1,
            transform: "translate3d(-50%, 0px, 0)",
          }}
        >
          <span className="text-[11px] font-mono tracking-widest text-white/50 uppercase">
            Scroll to scrub
          </span>
          <div className="w-[1px] h-6 bg-gradient-to-b from-blue-400 to-transparent animate-pulse" />
        </div>
      </div>
    </section>
  )
}
