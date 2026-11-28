"use client"

import * as React from "react"

export interface LiquidGlassButtonProps
  extends React.ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: "primary" | "glass" | "secondary"
  size?: "sm" | "md" | "lg"
  children: React.ReactNode
}

/**
 * LiquidGlassButton — A world-class VisionOS/iOS 18 inspired liquid glass button.
 * Features:
 * - Dynamic cursor-following specular refraction highlight
 * - Real multi-layered glassmorphism with backdrop blur
 * - Diamond-cut micro-bevel rim lighting
 * - Smooth liquid shimmer beam on hover
 * - Haptic click depression physics
 */
export const LiquidGlassButton = React.forwardRef<
  HTMLButtonElement,
  LiquidGlassButtonProps
>(
  (
    {
      children,
      variant = "primary",
      size = "md",
      className = "",
      onClick,
      ...props
    },
    ref
  ) => {
    const [mousePos, setMousePos] = React.useState<{ x: number; y: number } | null>(
      null
    )
    const [isHovered, setIsHovered] = React.useState(false)
    const buttonRef = React.useRef<HTMLButtonElement | null>(null)

    // Handle mouse move for interactive liquid specular refraction
    const handleMouseMove = (e: React.MouseEvent<HTMLButtonElement>) => {
      if (!buttonRef.current) return
      const rect = buttonRef.current.getBoundingClientRect()
      setMousePos({
        x: e.clientX - rect.left,
        y: e.clientY - rect.top,
      })
    }

    const handleMouseEnter = () => setIsHovered(true)
    const handleMouseLeave = () => {
      setIsHovered(false)
      setMousePos(null)
    }

    // Size mappings
    const sizeClasses = {
      sm: "h-9 px-4 text-xs gap-1.5",
      md: "h-11 px-5 text-sm gap-2",
      lg: "h-13 px-7 text-base gap-2.5",
    }[size]

    // Variant color themes
    const variantStyles = {
      primary: {
        base: "bg-gradient-to-b from-[#1a7ff0]/85 via-[#1368cf]/90 to-[#0a4bb5]/95 text-white",
        glow: "shadow-[0_0_24px_rgba(26,127,240,0.35),0_2px_8px_rgba(0,0,0,0.5)] hover:shadow-[0_0_36px_rgba(26,127,240,0.6),0_4px_16px_rgba(0,0,0,0.6)]",
        border: "border-white/25 hover:border-white/40",
        sheen: "rgba(255, 255, 255, 0.35)",
        highlight: "from-white/50 via-white/15 to-transparent",
      },
      glass: {
        base: "bg-gradient-to-b from-white/[0.12] via-white/[0.06] to-white/[0.02] text-white",
        glow: "shadow-[0_8px_32px_rgba(0,0,0,0.4),inset_0_1px_1px_rgba(255,255,255,0.2)] hover:shadow-[0_12px_40px_rgba(255,255,255,0.08),inset_0_1px_2px_rgba(255,255,255,0.3)]",
        border: "border-white/15 hover:border-white/30",
        sheen: "rgba(255, 255, 255, 0.25)",
        highlight: "from-white/40 via-white/10 to-transparent",
      },
      secondary: {
        base: "bg-white/[0.04] hover:bg-white/[0.08] text-white/90 hover:text-white",
        glow: "shadow-sm shadow-black/40",
        border: "border-white/10 hover:border-white/20",
        sheen: "rgba(255, 255, 255, 0.15)",
        highlight: "from-white/25 via-white/5 to-transparent",
      },
    }[variant]

    return (
      <button
        ref={(node) => {
          buttonRef.current = node
          if (typeof ref === "function") ref(node)
          else if (ref) ref.current = node
        }}
        onMouseMove={handleMouseMove}
        onMouseEnter={handleMouseEnter}
        onMouseLeave={handleMouseLeave}
        onClick={onClick}
        className={`group relative inline-flex items-center justify-center font-medium rounded-full cursor-pointer select-none overflow-hidden transition-all duration-300 ease-out active:scale-[0.97] hover:scale-[1.02] backdrop-blur-xl border ${variantStyles.border} ${variantStyles.base} ${variantStyles.glow} ${sizeClasses} ${className}`}
        {...props}
      >
        {/* Beveled Top Rim Light (Simulates glass refraction edge) */}
        <span
          className={`absolute inset-x-0 top-0 h-[1px] bg-gradient-to-r ${variantStyles.highlight} opacity-90 pointer-events-none`}
        />

        {/* Ambient Bottom Edge Shadow for 3D Convexity */}
        <span className="absolute inset-x-0 bottom-0 h-[1px] bg-black/40 pointer-events-none" />

        {/* Interactive Dynamic Mouse-Following Specular Spotlight */}
        {isHovered && mousePos && (
          <span
            className="absolute rounded-full pointer-events-none transition-opacity duration-200"
            style={{
              left: `${mousePos.x}px`,
              top: `${mousePos.y}px`,
              width: "120px",
              height: "120px",
              transform: "translate(-50%, -50%)",
              background: `radial-gradient(circle, ${variantStyles.sheen} 0%, rgba(255,255,255,0.08) 40%, transparent 70%)`,
              mixBlendMode: "overlay",
            }}
          />
        )}

        {/* Diagonal Liquid Shimmer Sweep Animation on Hover */}
        <span className="absolute inset-0 pointer-events-none overflow-hidden rounded-full">
          <span className="absolute -inset-full top-0 block w-1/2 h-full bg-gradient-to-r from-transparent via-white/25 to-transparent -skew-x-12 opacity-0 group-hover:opacity-100 group-hover:animate-[liquid-shimmer_1.1s_ease-out_infinite]" />
        </span>

        {/* Content Container */}
        <span className="relative z-10 flex items-center justify-center gap-2 drop-shadow-[0_1px_2px_rgba(0,0,0,0.6)]">
          {children}
        </span>

        <style jsx>{`
          @keyframes liquid-shimmer {
            0% {
              transform: translateX(-150%) skewX(-20deg);
            }
            100% {
              transform: translateX(350%) skewX(-20deg);
            }
          }
        `}</style>
      </button>
    )
  }
)

LiquidGlassButton.displayName = "LiquidGlassButton"
