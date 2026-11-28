"use client"

import * as React from "react"
import { useEffect } from "react"
import Lenis from "lenis"
import "lenis/dist/lenis.css"
import { Navbar } from "./components/navbar"
import HeroSection from "./components/hero"
import { ApplicationSection } from "./components/application"
import { ShowcaseSection } from "./components/showcase"
import { Connectors } from "./components/connectors"
import { PushpinTearFooter } from "./components/footer"

export default function LandingPage() {
  // Initialize Lenis smooth scrolling with continuous momentum damping and register on window
  useEffect(() => {
    const lenis = new Lenis({
      lerp: 0.085,
      orientation: "vertical",
      gestureOrientation: "vertical",
      smoothWheel: true,
      wheelMultiplier: 0.95,
      touchMultiplier: 1.8,
    })

    ;(window as unknown as { lenis?: Lenis }).lenis = lenis
    window.dispatchEvent(new CustomEvent("lenis-ready", { detail: lenis }))

    let rafId: number
    function raf(time: number) {
      lenis.raf(time)
      rafId = requestAnimationFrame(raf)
    }
    rafId = requestAnimationFrame(raf)

    return () => {
      cancelAnimationFrame(rafId)
      lenis.destroy()
      delete (window as unknown as { lenis?: Lenis }).lenis
    }
  }, [])

  return (
    <div className="relative min-h-screen bg-[#000000] text-white selection:bg-blue-500/30 selection:text-white font-sans">
      {/* ── TOP NAVIGATION ──────────────────────────────────────────────── */}
      <Navbar />

      {/* ── HERO & SPATIAL DESKTOP SCRUB (Features) ────────────────────── */}
      <HeroSection />

      {/* ── APPLICATIONS SHOWCASE (Coin Rack Selector) ─────────────────── */}
      <ApplicationSection />

      {/* ── CREATION SHOWCASE (What You Can Make With Lumia) ───────────── */}
      <ShowcaseSection />

      {/* ── ARCHITECTURE & ECOSYSTEM BRIDGE (Connectors) ───────────────── */}
      <div id="architecture" className="relative z-20 bg-[#000000]">
        <Connectors />
      </div>

      {/* ── FOOTER ─────────────────────────────────────────────────────── */}
      <div id="footer" className="relative z-20 bg-[#000000]">
        <PushpinTearFooter
          brand="LUMIA"
          name="Lumia OS"
          mark="LUMIA / 2026"
          credit="an operating system for the age of ai"
          height="100svh"
        />
      </div>
    </div>
  )
}
