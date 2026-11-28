"use client"

import { useState, useEffect, useCallback, useRef } from "react"
import Image from "next/image"
import Link from "next/link"
import { useRouter } from "next/navigation"
import { LiquidGlassButton } from "@/components/ui/buttons"
import { useAuth } from "@/hooks/useAuth"

function Menu({ className }: { className?: string }) {
  return (
    <svg className={className} fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
      <path strokeLinecap="round" strokeLinejoin="round" d="M4 6h16M4 12h16M4 18h16" />
    </svg>
  )
}

function X({ className }: { className?: string }) {
  return (
    <svg className={className} fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
      <path strokeLinecap="round" strokeLinejoin="round" d="M6 18L18 6M6 6l12 12" />
    </svg>
  )
}

export function Navbar() {
  const router = useRouter()
  const { phase } = useAuth()
  const isAuthed = phase === "authed"
  const [isScrolled, setIsScrolled] = useState(false)
  const [isMobileMenuOpen, setIsMobileMenuOpen] = useState(false)
  const tickingRef = useRef(false)

  const scrollTo = (target: string, options?: { duration?: number }) => {
    const lenis = (window as unknown as { lenis?: { scrollTo: (target: string, options?: { duration?: number }) => void } }).lenis
    if (lenis && lenis.scrollTo) {
      lenis.scrollTo(target, options)
    } else {
      const element = document.querySelector(target)
      if (element) {
        element.scrollIntoView({ behavior: "smooth" })
      }
    }
  }

  const handleSmoothScroll = (e: React.MouseEvent<HTMLAnchorElement>, target: string) => {
    e.preventDefault()
    scrollTo(target, { duration: 1.2 })
    closeMobileMenu()
  }

  const handleScroll = useCallback(() => {
    if (!tickingRef.current) {
      requestAnimationFrame(() => {
        const currentScrollY = window.scrollY
        const scrollThreshold = 30
        const shouldBeScrolled = currentScrollY > scrollThreshold
        setIsScrolled((prev) => (prev !== shouldBeScrolled ? shouldBeScrolled : prev))
        tickingRef.current = false
      })
      tickingRef.current = true
    }
  }, [])

  useEffect(() => {
    window.addEventListener("scroll", handleScroll, { passive: true })
    return () => window.removeEventListener("scroll", handleScroll)
  }, [handleScroll])

  useEffect(() => {
    if (isScrolled && isMobileMenuOpen) {
      setIsMobileMenuOpen(false)
    }
  }, [isScrolled, isMobileMenuOpen])

  useEffect(() => {
    const handleEscape = (e: KeyboardEvent) => {
      if (e.key === "Escape" && isMobileMenuOpen) {
        setIsMobileMenuOpen(false)
      }
    }

    if (isMobileMenuOpen) {
      document.addEventListener("keydown", handleEscape)
      document.body.style.overflow = "hidden"
    } else {
      document.body.style.overflow = "unset"
    }

    return () => {
      document.removeEventListener("keydown", handleEscape)
      document.body.style.overflow = "unset"
    }
  }, [isMobileMenuOpen])

  const closeMobileMenu = useCallback(() => {
    setIsMobileMenuOpen(false)
  }, [])

  const toggleMobileMenu = useCallback(() => {
    setIsMobileMenuOpen((prev) => !prev)
  }, [])

  return (
    <>
      {/* Top Navbar */}
      <nav
        className={`fixed top-0 left-0 right-0 z-[9999] will-change-transform transition-opacity duration-500 ease-in-out ${
          isScrolled ? "opacity-0 pointer-events-none" : "opacity-100"
        }`}
      >
        <div className="px-4 sm:px-6 lg:px-8 py-4 lg:py-6">
          <div className="max-w-7xl mx-auto">
            {/* Desktop Layout - 3 column grid */}
            <div className="hidden lg:grid grid-cols-3 items-center">
              {/* Logo Section - Left: Rounded logo without container, ONLY LUMIA */}
              <Link href="/" className="flex items-center gap-3.5 cursor-pointer group w-fit">
                <Image
                  src="/lumia-logo.png"
                  alt="Lumia Logo"
                  width={44}
                  height={44}
                  className="rounded-2xl object-contain drop-shadow-[0_2px_12px_rgba(26,127,240,0.5)] group-hover:scale-105 transition-transform duration-300 ease-out"
                  priority
                />
                <span className="text-2xl font-bold tracking-tight text-white group-hover:text-blue-200 transition-colors">
                  LUMIA
                </span>
              </Link>

              {/* Desktop Navigation - Center: Clean 3-section navigation */}
              <div className="flex items-center justify-center">
                <div className="flex items-center gap-9">
                  <a
                    href="#features"
                    onClick={(e) => handleSmoothScroll(e, "#features")}
                    className="text-[16px] text-white/80 hover:text-white font-medium transition-colors duration-200 relative group cursor-pointer"
                  >
                    Features
                    <span className="absolute -bottom-1 left-0 w-0 h-0.5 bg-gradient-to-r from-blue-400 to-indigo-400 group-hover:w-full transition-all duration-300 ease-out" />
                  </a>
                  <a
                    href="#architecture"
                    onClick={(e) => handleSmoothScroll(e, "#architecture")}
                    className="text-[16px] text-white/80 hover:text-white font-medium transition-colors duration-200 relative group cursor-pointer"
                  >
                    Ecosystem
                    <span className="absolute -bottom-1 left-0 w-0 h-0.5 bg-gradient-to-r from-blue-400 to-indigo-400 group-hover:w-full transition-all duration-300 ease-out" />
                  </a>
                  <a
                    href="#footer"
                    onClick={(e) => handleSmoothScroll(e, "#footer")}
                    className="text-[16px] text-white/80 hover:text-white font-medium transition-colors duration-200 relative group cursor-pointer"
                  >
                    About
                    <span className="absolute -bottom-1 left-0 w-0 h-0.5 bg-gradient-to-r from-blue-400 to-indigo-400 group-hover:w-full transition-all duration-300 ease-out" />
                  </a>
                </div>
              </div>

              {/* Desktop Actions - Right: Sign up and Sign in */}
              <div className="flex items-center justify-end gap-3.5">
                {isAuthed ? (
                  <LiquidGlassButton
                    onClick={() => router.push("/")}
                    variant="primary"
                    size="md"
                  >
                    <span>Open Lumia OS</span>
                    <svg
                      className="w-3.5 h-3.5 text-blue-100 group-hover:translate-x-0.5 transition-transform"
                      fill="none"
                      viewBox="0 0 24 24"
                      stroke="currentColor"
                    >
                      <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2.2} d="M14 5l7 7m0 0l-7 7m7-7H3" />
                    </svg>
                  </LiquidGlassButton>
                ) : (
                  <>
                    <LiquidGlassButton
                      onClick={() => router.push("/auth?mode=signup")}
                      variant="glass"
                      size="md"
                    >
                      Sign up
                    </LiquidGlassButton>

                    <LiquidGlassButton
                      onClick={() => router.push("/auth?mode=signin")}
                      variant="primary"
                      size="md"
                    >
                      <span>Sign in</span>
                      <svg
                        className="w-3.5 h-3.5 text-blue-100 group-hover:translate-x-0.5 transition-transform"
                        fill="none"
                        viewBox="0 0 24 24"
                        stroke="currentColor"
                      >
                        <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2.2} d="M14 5l7 7m0 0l-7 7m7-7H3" />
                      </svg>
                    </LiquidGlassButton>
                  </>
                )}
              </div>
            </div>

            {/* Mobile/Tablet Layout */}
            <div className="lg:hidden flex items-center justify-between">
              {/* Left Column - Logo without container */}
              <Link href="/" className="flex items-center gap-3 cursor-pointer group">
                <Image
                  src="/lumia-logo.png"
                  alt="Lumia Logo"
                  width={38}
                  height={38}
                  className="rounded-xl object-contain drop-shadow-[0_2px_8px_rgba(26,127,240,0.5)]"
                  priority
                />
                <span className="text-xl font-bold tracking-tight text-white">
                  LUMIA
                </span>
              </Link>

              {/* Right Column - Actions */}
              <div className="flex items-center gap-2.5">
                <LiquidGlassButton
                  onClick={() => router.push(isAuthed ? "/" : "/auth?mode=signin")}
                  variant="primary"
                  size="sm"
                  className="hidden sm:inline-flex"
                >
                  {isAuthed ? "Open OS" : "Sign in"}
                </LiquidGlassButton>

                {/* Hamburger Button */}
                <button
                  onClick={toggleMobileMenu}
                  className="w-10 h-10 rounded-xl bg-white/[0.06] backdrop-blur-md border border-white/15 hover:bg-white/10 transition-all duration-200 flex items-center justify-center cursor-pointer"
                  aria-label={isMobileMenuOpen ? "Close menu" : "Open menu"}
                  aria-expanded={isMobileMenuOpen}
                >
                  <div className="relative w-5 h-5">
                    <div
                      className={`absolute inset-0 transition-all duration-300 ease-in-out ${
                        isMobileMenuOpen ? "rotate-45 opacity-0" : "rotate-0 opacity-100"
                      }`}
                    >
                      <Menu className="w-5 h-5 text-white" />
                    </div>
                    <div
                      className={`absolute inset-0 transition-all duration-300 ease-in-out ${
                        isMobileMenuOpen ? "rotate-0 opacity-100" : "-rotate-45 opacity-0"
                      }`}
                    >
                      <X className="w-5 h-5 text-white" />
                    </div>
                  </div>
                </button>
              </div>
            </div>
          </div>
        </div>

        {/* Mobile Dropdown Menu */}
        <div
          className={`lg:hidden transition-all duration-300 ease-in-out ${
            isMobileMenuOpen
              ? "opacity-100 max-h-96 translate-y-0"
              : "opacity-0 max-h-0 -translate-y-4 pointer-events-none"
          } overflow-hidden`}
        >
          <div className="bg-[#07090e]/95 backdrop-blur-2xl border-t border-b border-white/10 mx-4 rounded-2xl shadow-2xl p-5 space-y-2">
            <a
              href="#features"
              onClick={(e) => handleSmoothScroll(e, "#features")}
              className="block text-white/80 hover:text-white hover:bg-white/5 font-medium text-base transition-all duration-200 py-2.5 px-4 rounded-xl cursor-pointer"
            >
              Features
            </a>
            <a
              href="#architecture"
              onClick={(e) => handleSmoothScroll(e, "#architecture")}
              className="block text-white/80 hover:text-white hover:bg-white/5 font-medium text-base transition-all duration-200 py-2.5 px-4 rounded-xl cursor-pointer"
            >
              Ecosystem
            </a>
            <a
              href="#footer"
              onClick={(e) => handleSmoothScroll(e, "#footer")}
              className="block text-white/80 hover:text-white hover:bg-white/5 font-medium text-base transition-all duration-200 py-2.5 px-4 rounded-xl cursor-pointer"
            >
              About
            </a>

            <div className="pt-3 border-t border-white/10 grid grid-cols-2 gap-3">
              {isAuthed ? (
                <LiquidGlassButton
                  onClick={() => {
                    router.push("/")
                    closeMobileMenu()
                  }}
                  variant="primary"
                  size="md"
                  className="w-full col-span-2"
                >
                  Open Lumia OS
                </LiquidGlassButton>
              ) : (
                <>
                  <LiquidGlassButton
                    onClick={() => {
                      router.push("/auth?mode=signup")
                      closeMobileMenu()
                    }}
                    variant="glass"
                    size="md"
                    className="w-full"
                  >
                    Sign up
                  </LiquidGlassButton>

                  <LiquidGlassButton
                    onClick={() => {
                      router.push("/auth?mode=signin")
                      closeMobileMenu()
                    }}
                    variant="primary"
                    size="md"
                    className="w-full"
                  >
                    Sign in
                  </LiquidGlassButton>
                </>
              )}
            </div>
          </div>
        </div>
      </nav>

      {/* Compact Navbar - Floating pill when scrolled */}
      <nav
        className={`fixed top-4 left-1/2 -translate-x-1/2 z-[9999] will-change-transform transition-all duration-500 ease-in-out ${
          isScrolled ? "opacity-100 translate-y-0 scale-100" : "opacity-0 -translate-y-2 scale-95 pointer-events-none"
        }`}
      >
        <div className="bg-[#07090e]/85 backdrop-blur-xl border border-white/15 rounded-full px-5 py-2.5 shadow-2xl shadow-black/70 hover:border-white/30 transition-all duration-200 mx-4">
          <div className="flex items-center gap-4 sm:gap-6">
            <a
              href="#features"
              onClick={(e) => handleSmoothScroll(e, "#features")}
              className="text-sm sm:text-[15px] text-white/80 hover:text-white font-medium transition-colors cursor-pointer"
            >
              Features
            </a>
            <span className="text-white/20 text-xs hidden sm:inline">•</span>
            <a
              href="#architecture"
              onClick={(e) => handleSmoothScroll(e, "#architecture")}
              className="text-sm sm:text-[15px] text-white/80 hover:text-white font-medium transition-colors cursor-pointer"
            >
              Ecosystem
            </a>

            {/* Center Logo Icon without container */}
            <Link href="/" className="mx-1 sm:mx-2 group">
              <Image
                src="/lumia-logo.png"
                alt="Lumia"
                width={28}
                height={28}
                className="rounded-lg object-contain drop-shadow-[0_1px_6px_rgba(26,127,240,0.5)] group-hover:scale-110 transition-transform duration-200"
              />
            </Link>

            <a
              href="#footer"
              onClick={(e) => handleSmoothScroll(e, "#footer")}
              className="text-sm sm:text-[15px] text-white/80 hover:text-white font-medium transition-colors cursor-pointer"
            >
              About
            </a>
            <span className="text-white/20 text-xs hidden sm:inline">•</span>
            <button
              onClick={() => router.push(isAuthed ? "/" : "/auth?mode=signup")}
              className="text-sm sm:text-[15px] text-blue-400 hover:text-blue-300 font-medium transition-colors cursor-pointer"
            >
              {isAuthed ? "Open OS" : "Sign up"}
            </button>
          </div>
        </div>
      </nav>
    </>
  )
}