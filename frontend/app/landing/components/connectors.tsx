"use client";

import React, { useRef, useState, useEffect, HTMLAttributes } from "react";
import { motion, useScroll, useTransform, useSpring, MotionValue } from "framer-motion";
import { ArrowLeft } from "@phosphor-icons/react";

// ── 1. User-Specified iPhone Mockup Component ─────────────────────────────────
const PHONE_WIDTH = 433;
const PHONE_HEIGHT = 882;
const SCREEN_X = 21.25;
const SCREEN_Y = 19.25;
const SCREEN_WIDTH = 389.5;
const SCREEN_HEIGHT = 843.5;
const SCREEN_RADIUS = 55.75;

// Calculated percentages
const LEFT_PCT = (SCREEN_X / PHONE_WIDTH) * 100;
const TOP_PCT = (SCREEN_Y / PHONE_HEIGHT) * 100;
const WIDTH_PCT = (SCREEN_WIDTH / PHONE_WIDTH) * 100;
const HEIGHT_PCT = (SCREEN_HEIGHT / PHONE_HEIGHT) * 100;
const RADIUS_H = (SCREEN_RADIUS / SCREEN_WIDTH) * 100;
const RADIUS_V = (SCREEN_RADIUS / SCREEN_HEIGHT) * 100;

// Internal Screen Scaler for 100% Proportional Responsiveness on Mobile & Desktop
function ScaledScreen({ children }: { children: React.ReactNode }) {
  const containerRef = useRef<HTMLDivElement>(null);
  const [scale, setScale] = useState(1);

  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;

    const updateScale = () => {
      const w = el.clientWidth;
      if (w > 0) {
        setScale(w / SCREEN_WIDTH);
      }
    };

    updateScale();
    const ro = new ResizeObserver(updateScale);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  return (
    <div ref={containerRef} className="relative size-full overflow-hidden select-none">
      <div
        style={{
          width: SCREEN_WIDTH,
          height: SCREEN_HEIGHT,
          transform: `scale(${scale})`,
          transformOrigin: "top left",
        }}
        className="absolute top-0 left-0"
      >
        {children}
      </div>
    </div>
  );
}

export interface IphoneProps extends HTMLAttributes<HTMLDivElement> {
  src?: string;
  videoSrc?: string;
  children?: React.ReactNode;
}

export function Iphone({
  src,
  videoSrc,
  children,
  className = "",
  style,
  ...props
}: IphoneProps) {
  const hasVideo = !!videoSrc;
  const hasMedia = hasVideo || !!src || !!children;

  return (
    <div
      className={`relative inline-block w-full align-middle leading-none ${className}`}
      style={{
        aspectRatio: `${PHONE_WIDTH}/${PHONE_HEIGHT}`,
        ...style,
      }}
      {...props}
    >
      {/* Video Media Screen */}
      {hasVideo && (
        <div
          className="pointer-events-none absolute z-0 overflow-hidden"
          style={{
            left: `${LEFT_PCT}%`,
            top: `${TOP_PCT}%`,
            width: `${WIDTH_PCT}%`,
            height: `${HEIGHT_PCT}%`,
            borderRadius: `${RADIUS_H}% / ${RADIUS_V}%`,
          }}
        >
          <video
            className="block size-full object-cover"
            src={videoSrc}
            autoPlay
            loop
            muted
            playsInline
            preload="metadata"
          />
        </div>
      )}

      {/* Static Image Screen */}
      {!hasVideo && src && (
        <div
          className="pointer-events-none absolute z-0 overflow-hidden"
          style={{
            left: `${LEFT_PCT}%`,
            top: `${TOP_PCT}%`,
            width: `${WIDTH_PCT}%`,
            height: `${HEIGHT_PCT}%`,
            borderRadius: `${RADIUS_H}% / ${RADIUS_V}%`,
          }}
        >
          <img
            src={src}
            alt=""
            className="block size-full object-cover object-top"
          />
        </div>
      )}

      {/* Live Custom Component Screen (Auto-Scaled via ScaledScreen) */}
      {!hasVideo && !src && children && (
        <div
          className="absolute z-0 overflow-hidden select-none bg-white text-black"
          style={{
            left: `${LEFT_PCT}%`,
            top: `${TOP_PCT}%`,
            width: `${WIDTH_PCT}%`,
            height: `${HEIGHT_PCT}%`,
            borderRadius: `${RADIUS_H}% / ${RADIUS_V}%`,
          }}
        >
          <ScaledScreen>{children}</ScaledScreen>
        </div>
      )}

      {/* iPhone Outer Hardware Frame */}
      <svg
        viewBox={`0 0 ${PHONE_WIDTH} ${PHONE_HEIGHT}`}
        fill="none"
        xmlns="http://www.w3.org/2000/svg"
        className="absolute inset-0 size-full pointer-events-none z-10"
        style={{ transform: "translateZ(0)" }}
      >
        <g mask={hasMedia ? "url(#screenPunch)" : undefined}>
          <path
            d="M2 73C2 32.6832 34.6832 0 75 0H357C397.317 0 430 32.6832 430 73V809C430 849.317 397.317 882 357 882H75C34.6832 882 2 849.317 2 809V73Z"
            className="fill-[#2B2B2F] dark:fill-[#1C1C1E]"
          />
          <path
            d="M0 171C0 170.448 0.447715 170 1 170H3V204H1C0.447715 204 0 203.552 0 203V171Z"
            className="fill-[#3A3A3C] dark:fill-[#2C2C2E]"
          />
          <path
            d="M1 234C1 233.448 1.44772 233 2 233H3.5V300H2C1.44772 300 1 299.552 1 299V234Z"
            className="fill-[#3A3A3C] dark:fill-[#2C2C2E]"
          />
          <path
            d="M1 319C1 318.448 1.44772 318 2 318H3.5V385H2C1.44772 385 1 384.552 1 384V319Z"
            className="fill-[#3A3A3C] dark:fill-[#2C2C2E]"
          />
          <path
            d="M430 279H432C432.552 279 433 279.448 433 280V384C433 384.552 432.552 385 432 385H430V279Z"
            className="fill-[#3A3A3C] dark:fill-[#2C2C2E]"
          />
          <path
            d="M6 74C6 35.3401 37.3401 4 76 4H356C394.66 4 426 35.3401 426 74V808C426 846.66 394.66 878 356 878H76C37.3401 878 6 846.66 6 808V74Z"
            className="fill-[#1A1A1C] dark:fill-[#121214]"
          />
        </g>

        <path
          opacity="0.5"
          d="M174 5H258V5.5C258 6.60457 257.105 7.5 256 7.5H176C174.895 7.5 174 6.60457 174 5.5V5Z"
          className="fill-[#4A4A4F]"
        />

        <path
          d={`M${SCREEN_X} 75C${SCREEN_X} 44.2101 46.2101 ${SCREEN_Y} 77 ${SCREEN_Y}H355C385.79 ${SCREEN_Y} 410.75 44.2101 410.75 75V807C410.75 837.79 385.79 862.75 355 862.75H77C46.2101 862.75 ${SCREEN_X} 837.79 ${SCREEN_X} 807V75Z`}
          className="fill-[#1A1A1C] stroke-[#2C2C2E] stroke-[0.5]"
          mask={hasMedia ? "url(#screenPunch)" : undefined}
        />

        {/* Dynamic Island Notch */}
        <path
          d="M154 48.5C154 38.2827 162.283 30 172.5 30H259.5C269.717 30 278 38.2827 278 48.5C278 58.7173 269.717 67 259.5 67H172.5C162.283 67 154 58.7173 154 48.5Z"
          className="fill-[#08080A]"
        />
        <path
          d="M249 48.5C249 42.701 253.701 38 259.5 38C265.299 38 270 42.701 270 48.5C270 54.299 265.299 59 259.5 59C253.701 59 249 54.299 249 48.5Z"
          className="fill-[#111116]"
        />
        <path
          d="M254 48.5C254 45.4624 256.462 43 259.5 43C262.538 43 265 45.4624 265 48.5C265 51.5376 262.538 54 259.5 54C256.462 54 254 51.5376 254 48.5Z"
          className="fill-[#050508]"
        />

        <defs>
          <mask id="screenPunch" maskUnits="userSpaceOnUse">
            <rect
              x="0"
              y="0"
              width={PHONE_WIDTH}
              height={PHONE_HEIGHT}
              fill="white"
            />
            <rect
              x={SCREEN_X}
              y={SCREEN_Y}
              width={SCREEN_WIDTH}
              height={SCREEN_HEIGHT}
              rx={SCREEN_RADIUS}
              ry={SCREEN_RADIUS}
              fill="black"
            />
          </mask>
        </defs>
      </svg>
    </div>
  );
}

// ── 2. Connector Items (Curated Developer Platforms without Linear) ───────────
export interface ConnectorItem {
  id: string;
  name: string;
  category: string;
  description: string;
  bgHex: string;
  textHex: string;
  accent: string;
  icon: (props: { className?: string }) => React.JSX.Element;
  staticLogo: () => React.JSX.Element;
}

const CONNECTORS: ConnectorItem[] = [
  {
    id: "telegram",
    name: "Telegram",
    category: "Chat Surface",
    description: "Link Telegram to dispatch instant builds, automate alerts, and sync AI agents across your channels.",
    bgHex: "#229ED9", // Cyan Blue (like Tame Impala in reference)
    textHex: "#FFFFFF",
    accent: "#229ED9",
    icon: ({ className = "w-5 h-5" }) => (
      <svg className={className} viewBox="0 0 24 24" fill="currentColor">
        <path d="M12 2C6.48 2 2 6.48 2 12s4.48 10 10 10 10-4.48 10-10S17.52 2 12 2zm4.64 6.8c-.15 1.58-.8 5.42-1.13 7.19-.14.75-.42 1-.68 1.03-.58.05-1.02-.38-1.58-.75-.88-.58-1.38-.94-2.23-1.5-.99-.65-.35-1.01.22-1.59.15-.15 2.71-2.48 2.76-2.69a.2.2 0 00-.05-.18c-.06-.05-.14-.03-.21-.02-.09.02-1.49.95-4.22 2.79-.4.27-.76.41-1.08.4-.36-.01-1.04-.2-1.55-.37-.63-.2-1.12-.31-1.08-.66.02-.18.27-.36.75-.55 2.92-1.27 4.86-2.11 5.83-2.51 2.78-1.16 3.35-1.36 3.73-1.36.08 0 .27.02.39.12.1.08.13.19.14.27-.01.06.01.24 0 .38z" />
      </svg>
    ),
    staticLogo: () => (
      <div className="size-full bg-[#1A8CC7] flex items-center justify-center p-2.5">
        {/* Official Telegram Paper Airplane Logo */}
        <svg className="w-10 h-10 text-white drop-shadow-sm" viewBox="0 0 24 24" fill="currentColor">
          <path d="M12 2C6.48 2 2 6.48 2 12s4.48 10 10 10 10-4.48 10-10S17.52 2 12 2zm4.64 6.8c-.15 1.58-.8 5.42-1.13 7.19-.14.75-.42 1-.68 1.03-.58.05-1.02-.38-1.58-.75-.88-.58-1.38-.94-2.23-1.5-.99-.65-.35-1.01.22-1.59.15-.15 2.71-2.48 2.76-2.69a.2.2 0 00-.05-.18c-.06-.05-.14-.03-.21-.02-.09.02-1.49.95-4.22 2.79-.4.27-.76.41-1.08.4-.36-.01-1.04-.2-1.55-.37-.63-.2-1.12-.31-1.08-.66.02-.18.27-.36.75-.55 2.92-1.27 4.86-2.11 5.83-2.51 2.78-1.16 3.35-1.36 3.73-1.36.08 0 .27.02.39.12.1.08.13.19.14.27-.01.06.01.24 0 .38z" />
        </svg>
      </div>
    ),
  },
  {
    id: "slack",
    name: "Slack",
    category: "Team Channel",
    description: "Embed autonomous multi-agent collaborators straight into your company engineering channels.",
    bgHex: "#4A154B", // Deep Aubergine Plum (like Sampha in reference)
    textHex: "#F5C26B", // Warm gold text
    accent: "#ECB22E",
    icon: ({ className = "w-5 h-5" }) => (
      <svg className={className} viewBox="0 0 24 24" fill="currentColor">
        <path d="M5.042 15.165a2.528 2.528 0 0 1-2.52 2.523A2.528 2.528 0 0 1 0 15.165a2.527 2.527 0 0 1 2.522-2.52h2.52v2.52zm1.271 0a2.527 2.527 0 0 1 2.521-2.52 2.527 2.527 0 0 1 2.521 2.52v6.313A2.528 2.528 0 0 1 8.834 24a2.528 2.528 0 0 1-2.521-2.522v-6.313zM8.834 5.042a2.528 2.528 0 0 1-2.521-2.52A2.528 2.528 0 0 1 8.834 0a2.528 2.528 0 0 1 2.521 2.522v2.52H8.834zm0 1.271a2.528 2.528 0 0 1 2.521 2.521 2.528 2.528 0 0 1-2.521 2.521H2.522A2.528 2.528 0 0 1 0 8.834a2.528 2.528 0 0 1 2.522-2.521h6.312zm10.124 2.521a2.528 2.528 0 0 1 2.522-2.521A2.528 2.528 0 0 1 24 8.834a2.528 2.528 0 0 1-2.52 2.521h-2.522V8.834zm-1.268 0a2.528 2.528 0 0 1-2.523 2.521 2.527 2.527 0 0 1-2.52-2.521V2.522A2.527 2.527 0 0 1 15.167 0a2.528 2.528 0 0 1 2.523 2.522v6.312zm-2.523 10.124a2.528 2.528 0 0 1 2.523 2.52 2.528 2.528 0 0 1-2.523 2.522 2.528 2.528 0 0 1-2.52-2.522v-2.52h2.52zm0-1.268a2.528 2.528 0 0 1-2.52-2.523 2.528 2.528 0 0 1 2.52-2.52h6.313A2.528 2.528 0 0 1 24 15.167a2.528 2.528 0 0 1-2.52 2.523h-6.313z" />
      </svg>
    ),
    staticLogo: () => (
      <div className="size-full bg-[#350D36] flex items-center justify-center p-3">
        {/* Official Slack 4-Color Static Logo */}
        <svg className="w-10 h-10" viewBox="0 0 24 24">
          <path d="M5.042 15.165a2.528 2.528 0 0 1-2.52 2.523A2.528 2.528 0 0 1 0 15.165a2.527 2.527 0 0 1 2.522-2.52h2.52v2.52zm1.271 0a2.527 2.527 0 0 1 2.521-2.52 2.527 2.527 0 0 1 2.521 2.52v6.313A2.528 2.528 0 0 1 8.834 24a2.528 2.528 0 0 1-2.521-2.522v-6.313zM8.834 5.042a2.528 2.528 0 0 1-2.521-2.52A2.528 2.528 0 0 1 8.834 0a2.528 2.528 0 0 1 2.521 2.522v2.52H8.834zm0 1.271a2.528 2.528 0 0 1 2.521 2.521 2.528 2.528 0 0 1-2.521 2.521H2.522A2.528 2.528 0 0 1 0 8.834a2.528 2.528 0 0 1 2.522-2.521h6.312zm10.124 2.521a2.528 2.528 0 0 1 2.522-2.521A2.528 2.528 0 0 1 24 8.834a2.528 2.528 0 0 1-2.52 2.521h-2.522V8.834zm-1.268 0a2.528 2.528 0 0 1-2.523 2.521 2.527 2.527 0 0 1-2.52-2.521V2.522A2.527 2.527 0 0 1 15.167 0a2.528 2.528 0 0 1 2.523 2.522v6.312zm-2.523 10.124a2.528 2.528 0 0 1 2.523 2.52 2.528 2.528 0 0 1-2.523 2.522 2.528 2.528 0 0 1-2.52-2.522v-2.52h2.52zm0-1.268a2.528 2.528 0 0 1-2.52-2.523 2.528 2.528 0 0 1 2.52-2.52h6.313A2.528 2.528 0 0 1 24 15.167a2.528 2.528 0 0 1-2.52 2.523h-6.313z" fill="#E01E5A" />
          <path d="M8.834 5.042a2.528 2.528 0 0 1-2.521-2.52A2.528 2.528 0 0 1 8.834 0a2.528 2.528 0 0 1 2.521 2.522v2.52H8.834zm0 1.271a2.528 2.528 0 0 1 2.521 2.521 2.528 2.528 0 0 1-2.521 2.521H2.522A2.528 2.528 0 0 1 0 8.834a2.528 2.528 0 0 1 2.522-2.521h6.312z" fill="#36C5F0" />
          <path d="M18.956 8.834a2.528 2.528 0 0 1 2.522-2.521A2.528 2.528 0 0 1 24 8.834a2.528 2.528 0 0 1-2.52 2.521h-2.522V8.834zm-1.268 0a2.528 2.528 0 0 1-2.523 2.521 2.527 2.527 0 0 1-2.52-2.521V2.522A2.527 2.527 0 0 1 15.167 0a2.528 2.528 0 0 1 2.523 2.522v6.312z" fill="#2EB67D" />
          <path d="M15.167 18.958a2.528 2.528 0 0 1 2.523 2.52 2.528 2.528 0 0 1-2.523 2.522 2.528 2.528 0 0 1-2.52-2.522v-2.52h2.52zm0-1.268a2.528 2.528 0 0 1-2.52-2.523 2.528 2.528 0 0 1 2.52-2.52h6.313A2.528 2.528 0 0 1 24 15.167a2.528 2.528 0 0 1-2.52 2.523h-6.313z" fill="#ECB22E" />
        </svg>
      </div>
    ),
  },
  {
    id: "gmail",
    name: "Gmail",
    category: "Intelligence",
    description: "Transform inbound system emails, customer alerts, and bug reports into structured work tickets.",
    bgHex: "#D93829", // Google Crimson Red
    textHex: "#FFFFFF",
    accent: "#EA4335",
    icon: ({ className = "w-5 h-5" }) => (
      <svg className={className} viewBox="0 0 24 24" fill="currentColor">
        <path d="M24 5.457v13.909c0 .904-.732 1.636-1.636 1.636h-3.819V11.73L12 16.64l-6.545-4.91v9.273H1.636A1.636 1.636 0 0 1 0 19.366V5.457c0-2.023 2.309-3.178 3.927-1.964L5.455 4.64 12 9.548l6.545-4.91 1.528-1.145C21.69 2.28 24 3.434 24 5.457z" />
      </svg>
    ),
    staticLogo: () => (
      <div className="size-full bg-white flex items-center justify-center p-3">
        {/* Official Google 4-Color Gmail Static Logo */}
        <svg className="w-10 h-10" viewBox="0 0 24 24">
          <path d="M1.5 5.25v13.5c0 .966.784 1.75 1.75 1.75h3.25V10.25l5.5 4.125 5.5-4.125v10.25h3.25c.966 0 1.75-.784 1.75-1.75V5.25c0-1.85-2.083-2.92-3.6-1.78L12 8.7 4.6 3.47c-1.517-1.14-3.6-.07-3.6 1.78z" fill="#4285F4" opacity="0.1" />
          <path d="M22.5 5.25v13.5c0 .966-.784 1.75-1.75 1.75h-3.25V10.25L12 14.375l-5.5-4.125v10.25H3.25c-.966 0-1.75-.784-1.75-1.75V5.25c0-1.85 2.083-2.92 3.6-1.78L12 8.7l6.9-5.23c1.517-1.14 3.6-.07 3.6 1.78z" fill="#EA4335" />
          <path d="M1.5 5.25v13.5c0 .966.784 1.75 1.75 1.75h3.25V10.25L1.5 6.75v-1.5z" fill="#4285F4" />
          <path d="M22.5 5.25v13.5c0 .966-.784 1.75-1.75 1.75h-3.25V10.25l5-3.5v-1.5z" fill="#34A853" />
          <path d="M17.5 3.47L12 7.6 6.5 3.47c1.517-1.14 3.6-.07 3.6 1.78" fill="#FBBC05" />
        </svg>
      </div>
    ),
  },
  {
    id: "github",
    name: "GitHub",
    category: "Code Engine",
    description: "Self-healing code pipelines, automated branch reviews, regression tests, and pull requests.",
    bgHex: "#18181B", // Matte Obsidian Graphite
    textHex: "#38D976", // Electric Neon Green
    accent: "#2EA44F",
    icon: ({ className = "w-5 h-5" }) => (
      <svg className={className} viewBox="0 0 24 24" fill="currentColor">
        <path fillRule="evenodd" clipRule="evenodd" d="M12 2C6.477 2 2 6.484 2 12.017c0 4.425 2.865 8.18 6.839 9.504.5.092.682-.217.682-.483 0-.237-.008-.868-.013-1.703-2.782.605-3.369-1.343-3.369-1.343-.454-1.158-1.11-1.466-1.11-1.466-.908-.62.069-.608.069-.608 1.003.07 1.53 1.032 1.53 1.032.892 1.53 2.341 1.088 2.91.832.092-.647.35-1.088.636-1.338-2.22-.253-4.555-1.113-4.555-4.951 0-1.093.39-1.988 1.029-2.688-.103-.253-.446-1.272.098-2.65 0 0 .84-.27 2.75 1.026A9.564 9.564 0 0112 6.844c.85.004 1.705.115 2.504.337 1.909-1.296 2.747-1.027 2.747-1.027.546 1.379.202 2.398.1 2.651.64.7 1.028 1.595 1.028 2.688 0 3.848-2.339 4.695-4.566 4.943.359.309.678.92.678 1.855 0 1.338-.012 2.419-.012 2.747 0 .268.18.58.688.482A10.019 10.019 0 0022 12.017C22 6.484 17.522 2 12 2z" />
      </svg>
    ),
    staticLogo: () => (
      <div className="size-full bg-[#0D1117] flex items-center justify-center p-3">
        {/* Official GitHub Octocat Static Logo */}
        <svg className="w-10 h-10 text-white" viewBox="0 0 24 24" fill="currentColor">
          <path fillRule="evenodd" clipRule="evenodd" d="M12 2C6.477 2 2 6.484 2 12.017c0 4.425 2.865 8.18 6.839 9.504.5.092.682-.217.682-.483 0-.237-.008-.868-.013-1.703-2.782.605-3.369-1.343-3.369-1.343-.454-1.158-1.11-1.466-1.11-1.466-.908-.62.069-.608.069-.608 1.003.07 1.53 1.032 1.53 1.032.892 1.53 2.341 1.088 2.91.832.092-.647.35-1.088.636-1.338-2.22-.253-4.555-1.113-4.555-4.951 0-1.093.39-1.988 1.029-2.688-.103-.253-.446-1.272.098-2.65 0 0 .84-.27 2.75 1.026A9.564 9.564 0 0112 6.844c.85.004 1.705.115 2.504.337 1.909-1.296 2.747-1.027 2.747-1.027.546 1.379.202 2.398.1 2.651.64.7 1.028 1.595 1.028 2.688 0 3.848-2.339 4.695-4.566 4.943.359.309.678.92.678 1.855 0 1.338-.012 2.419-.012 2.747 0 .268.18.58.688.482A10.019 10.019 0 0022 12.017C22 6.484 17.522 2 12 2z" />
        </svg>
      </div>
    ),
  },
  {
    id: "notion",
    name: "Notion",
    category: "Knowledge Base",
    description: "Organize architecture decision records, specifications, and system docs in real time.",
    bgHex: "#C5BEAE", // Warm Putty Beige (Identical to Jake Isaac in reference)
    textHex: "#2C2621", // Dark Espresso Charcoal
    accent: "#2C2621",
    icon: ({ className = "w-5 h-5" }) => (
      <svg className={className} viewBox="0 0 24 24" fill="currentColor">
        <path d="M4.459 4.208c.746.606 1.026.56 2.428.466l13.215-.793c.28 0 .047-.28-.046-.326L17.86 1.968c-.42-.326-.98-.7-2.053-.607L3.106 2.342c-.466.046-.56.28-.373.466l1.726 1.4zm-.746 3.033v13.58c0 .746.42 1.026 1.213.98l14.47-.84c.793-.046.98-.56.98-1.166V6.168c0-.606-.233-.933-.793-.886l-15.03.886c-.653.047-.84.42-.84.873zm13.723.7c.093.42 0 .84-.42.886l-.7.14v9.613c-.42.233-.84.373-1.213.373-.56 0-.84-.187-1.353-.84l-4.713-7.373v6.767l1.353.327c.047.42-.28.793-.7.793l-3.266.187c-.093-.374 0-.794.373-.84l.84-.234V8.735L6.885 8.6c-.046-.42.187-.794.607-.84l3.593-.233 5.087 7.793v-6.44l-1.167-.187c-.046-.42.234-.84.7-.84l2.706-.14z" />
      </svg>
    ),
    staticLogo: () => (
      <div className="size-full bg-white flex items-center justify-center p-3">
        {/* Official Notion 3D 'N' Block Static Logo */}
        <svg className="w-10 h-10 text-[#2C2621]" viewBox="0 0 24 24" fill="currentColor">
          <path d="M4.459 4.208c.746.606 1.026.56 2.428.466l13.215-.793c.28 0 .047-.28-.046-.326L17.86 1.968c-.42-.326-.98-.7-2.053-.607L3.106 2.342c-.466.046-.56.28-.373.466l1.726 1.4zm-.746 3.033v13.58c0 .746.42 1.026 1.213.98l14.47-.84c.793-.046.98-.56.98-1.166V6.168c0-.606-.233-.933-.793-.886l-15.03.886c-.653.047-.84.42-.84.873zm13.723.7c.093.42 0 .84-.42.886l-.7.14v9.613c-.42.233-.84.373-1.213.373-.56 0-.84-.187-1.353-.84l-4.713-7.373v6.767l1.353.327c.047.42-.28.793-.7.793l-3.266.187c-.093-.374 0-.794.373-.84l.84-.234V8.735L6.885 8.6c-.046-.42.187-.794.607-.84l3.593-.233 5.087 7.793v-6.44l-1.167-.187c-.046-.42.234-.84.7-.84l2.706-.14z" />
        </svg>
      </div>
    ),
  },
];

// ── 3. Individual Wheel Arc Card Component (Exact Circular Track Physics) ─────
function CircularWheelCard({
  connector,
  index,
  smoothProgress,
  totalCount,
  onSelect,
}: {
  connector: ConnectorItem;
  index: number;
  smoothProgress: MotionValue<number>;
  totalCount: number;
  onSelect: () => void;
}) {
  const StaticLogo = connector.staticLogo;

  // 1. Continuous Y displacement: Increased center-to-center distance to 170px
  // Leaving a generous ~72px vertical gap between cards for clean, airy breathing room
  const y = useTransform(smoothProgress, (p: number) => {
    const currentPos = p * (totalCount - 1);
    const offset = index - currentPos;
    return offset * 170;
  });

  // 2. Circular Arc X Trajectory:
  // Offset 0 (Active Center): x = 16px (furthest right, locking directly next to ruler needle)
  // Curves leftwards into the drum radius (offset 1 -> -22px, offset 2 -> -82px)
  const x = useTransform(smoothProgress, (p: number) => {
    const currentPos = p * (totalCount - 1);
    const offset = index - currentPos;
    const absOffset = Math.abs(offset);
    return 16 - Math.pow(absOffset, 1.36) * 38;
  });

  // 3. Circular Rotation Angle (Meticulously matched to reference screenshots):
  // Offset 0 (Active Center): 0° (Strictly horizontal)
  // Offset > 0 (Below): Slopes DOWNWARDS to the right (+16.5°, +33°) with left side raised
  // Offset < 0 (Above): Slopes UPWARDS to the right (-13.5°, -26°) with left side lowered
  const rotate = useTransform(smoothProgress, (p: number) => {
    const currentPos = p * (totalCount - 1);
    const offset = index - currentPos;
    if (offset >= 0) {
      return offset * 16.5;
    }
    return offset * 13.5;
  });

  // 4. Subtle scale compression along drum curvature
  const scale = useTransform(smoothProgress, (p: number) => {
    const currentPos = p * (totalCount - 1);
    const absOffset = Math.abs(index - currentPos);
    return Math.max(0.86, 1 - absOffset * 0.07);
  });

  // 5. Opacity falloff at thresholds
  const opacity = useTransform(smoothProgress, (p: number) => {
    const currentPos = p * (totalCount - 1);
    const offset = index - currentPos;
    if (offset < -1.15) return Math.max(0, 1 - (Math.abs(offset) - 1.15) * 2.2);
    if (offset > 2.05) return Math.max(0, 1 - (offset - 2.05) * 2.2);
    if (offset < 0) return Math.max(0.35, 1 + offset * 0.65);
    return 1;
  });

  // 6. Camera Lens Depth Blur (Bokeh depth-of-field as card ascends off the wheel)
  const filter = useTransform(smoothProgress, (p: number) => {
    const currentPos = p * (totalCount - 1);
    const offset = index - currentPos;
    if (offset < 0) {
      const b = Math.min(8, Math.abs(offset) * 5.5);
      return `blur(${b}px)`;
    }
    return "blur(0px)";
  });

  // 7. Dynamic Z-Index stack ordering
  const zIndex = useTransform(smoothProgress, (p: number) => {
    const currentPos = p * (totalCount - 1);
    const offset = index - currentPos;
    if (Math.abs(offset) < 0.5) return 30;
    if (offset > 0) return Math.round(25 - offset * 6);
    return Math.round(20 + offset * 5);
  });

  return (
    <motion.div
      onClick={onSelect}
      style={{
        y,
        x,
        rotate,
        scale,
        opacity,
        filter,
        zIndex,
        backgroundColor: connector.bgHex,
      }}
      whileHover={{ scale: 1.02 }}
      whileTap={{ scale: 0.98 }}
      className="absolute w-[316px] h-[98px] rounded-[24px] p-3 shadow-[0_20px_38px_-8px_rgba(0,0,0,0.32),0_6px_14px_-4px_rgba(0,0,0,0.16)] cursor-pointer will-change-transform flex items-center justify-between overflow-hidden select-none border-t border-white/20"
    >
      {/* Left Typography: Bold poster brand name in one continuous line */}
      <div className="flex items-center pl-3 select-none overflow-hidden pr-2">
        <span
          style={{ color: connector.textHex }}
          className="text-[25px] font-black tracking-[-0.035em] leading-none drop-shadow-sm font-sans uppercase whitespace-nowrap"
        >
          {connector.name}
        </span>
      </div>

      {/* Right Tile: Static Official Brand Logo */}
      <div className="w-[78px] h-[78px] rounded-[18px] overflow-hidden shrink-0 mr-0.5 shadow-md border border-white/25 flex items-center justify-center relative select-none">
        <StaticLogo />
        {/* Specular gloss highlight */}
        <div className="absolute inset-x-0 top-0 h-1/2 bg-gradient-to-b from-white/20 to-transparent pointer-events-none" />
      </div>
    </motion.div>
  );
}

// ── 4. Main Connectors Section ────────────────────────────────────────────────
export function Connectors() {
  const containerRef = useRef<HTMLDivElement>(null);
  const [activeIndex, setActiveIndex] = useState(0);

  // Pin section with high-craft scroll mapping
  const { scrollYProgress } = useScroll({
    target: containerRef,
    offset: ["start start", "end end"],
  });

  // Inertial spring for buttery fluid movement
  const smoothProgress = useSpring(scrollYProgress, {
    stiffness: 90,
    damping: 28,
    restDelta: 0.001,
  });

  // Gentle scroll parallax coupling left column to scroll progress on desktop
  const leftParallax = useTransform(scrollYProgress, [0, 1], [15, -15]);

  // Calculate active connector based on smooth scroll position
  useEffect(() => {
    const unsubscribe = smoothProgress.on("change", (v: number) => {
      const idx = Math.min(
        CONNECTORS.length - 1,
        Math.max(0, Math.round(v * (CONNECTORS.length - 1)))
      );
      setActiveIndex(idx);
    });
    return () => unsubscribe();
  }, [smoothProgress]);

  const active = CONNECTORS[activeIndex] || CONNECTORS[0];

  return (
    <section
      ref={containerRef}
      id="connectors"
      className="relative w-full h-[250vh] sm:h-[300vh] bg-[#0D0D0D] text-white selection:bg-white/20 select-none overflow-clip"
    >
      {/* ── Sticky Pinned Viewport Stage (Responsive 100dvh Container) ────────── */}
      <div className="sticky top-0 min-h-[100dvh] h-screen w-full flex items-center justify-center px-4 sm:px-6 lg:px-12 overflow-hidden">
        {/* Subtle Ambient Radial Glow with Gentle Breathing Animation */}
        <motion.div
          animate={{
            scale: [1, 1.15, 1],
            opacity: [0.18, 0.32, 0.18],
          }}
          transition={{
            duration: 6,
            repeat: Infinity,
            ease: "easeInOut",
          }}
          className="absolute w-[340px] sm:w-[480px] lg:w-[560px] h-[340px] sm:h-[480px] lg:h-[560px] rounded-full blur-[120px] sm:blur-[150px] pointer-events-none transition-colors duration-1000"
          style={{
            backgroundColor: active.accent,
            top: "50%",
            right: "12%",
            transform: "translateY(-50%)",
          }}
        />

        {/* 48px Precision Architectural Grid matching other landing sections */}
        <div className="absolute inset-0 bg-[linear-gradient(to_right,#ffffff08_1px,transparent_1px),linear-gradient(to_bottom,#ffffff08_1px,transparent_1px)] bg-[size:48px_48px] [mask-image:radial-gradient(ellipse_80%_60%_at_50%_50%,#000_65%,transparent_100%)] pointer-events-none" />

        <div className="max-w-7xl mx-auto w-full h-full flex flex-col justify-between lg:grid lg:grid-cols-12 lg:gap-14 lg:items-center z-10 pt-20 sm:pt-24 lg:pt-0 pb-0">
          {/* ── Left Column: Magazine Editorial Typography & Creative Hierarchy ── */}
          <motion.div
            style={{ y: leftParallax }}
            initial={{ opacity: 0, y: 25 }}
            whileInView={{ opacity: 1, y: 0 }}
            viewport={{ once: false, amount: 0.2 }}
            transition={{ duration: 0.8, ease: [0.16, 1, 0.3, 1] }}
            className="lg:col-span-7 flex flex-col justify-center text-center lg:text-left items-center lg:items-start shrink-0 z-20 px-2 sm:px-0"
          >
            {/* Magazine Eyebrow / Kicker (Pure Minimalist Typography - No Pill/Border) */}
            <motion.div
              initial={{ opacity: 0, y: -6 }}
              whileInView={{ opacity: 1, y: 0 }}
              viewport={{ once: false, amount: 0.2 }}
              transition={{ duration: 0.6, delay: 0.1 }}
              className="flex items-center justify-center lg:justify-start gap-2.5 mb-2 sm:mb-3 lg:mb-4"
            >
              <span className="font-mono text-[10px] sm:text-[11px] lg:text-[12px] text-emerald-400 font-semibold tracking-[0.25em] uppercase">
                CONNECTORS
              </span>
              <span className="text-white/20 text-[10px] font-mono select-none">/</span>
              <span className="font-mono text-[9.5px] sm:text-[10.5px] lg:text-[11.5px] text-white/45 tracking-[0.2em] uppercase font-medium">
                ECOSYSTEM BRIDGE
              </span>
            </motion.div>

            {/* Display Headline */}
            <motion.h2
              initial={{ opacity: 0, y: 15 }}
              whileInView={{ opacity: 1, y: 0 }}
              viewport={{ once: false, amount: 0.2 }}
              transition={{ duration: 0.7, delay: 0.16 }}
              className="text-[25px] sm:text-4xl md:text-5xl lg:text-[64px] xl:text-[74px] font-black tracking-[-0.035em] leading-[1.12] lg:leading-[0.93] text-white font-sans max-w-[20ch] sm:max-w-none mb-2 sm:mb-3 lg:mb-5"
            >
              Code anywhere.
              <span className="block text-white/35 font-light tracking-[-0.025em] mt-1 sm:mt-1.5 lg:mt-2">
                Inside your everyday apps.
              </span>
            </motion.h2>

            {/* Sub-heading */}
            <motion.h3
              initial={{ opacity: 0, y: 12 }}
              whileInView={{ opacity: 1, y: 0 }}
              viewport={{ once: false, amount: 0.2 }}
              transition={{ duration: 0.7, delay: 0.22 }}
              className="text-[12.5px] sm:text-base lg:text-[21px] font-normal text-white/70 tracking-tight leading-relaxed max-w-[32ch] sm:max-w-[42ch] lg:max-w-[48ch] mb-3.5 sm:mb-4.5 lg:mb-6"
            >
              Your autonomous engineering harness embedded directly into the channels where your team already builds.
            </motion.h3>

            {/* Paragraph (Desktop only - prevents mobile clutter) */}
            <motion.p
              initial={{ opacity: 0, y: 15 }}
              whileInView={{ opacity: 1, y: 0 }}
              viewport={{ once: false, amount: 0.2 }}
              transition={{ duration: 0.7, delay: 0.28 }}
              className="text-sm lg:text-[16px] text-white/55 font-light leading-relaxed max-w-[44ch] font-sans hidden lg:block lg:mb-6"
            >
              Connect Telegram, Slack, GitHub, or Notion directly to Lumia OS. Dispatch autonomous developer agents, review pull requests, and stream live builds without switching windows.
            </motion.p>

            {/* Interactive Channel Index Pills (Sleek single-line horizontal scroll on mobile, flex-wrap on desktop) */}
            <motion.div
              initial={{ opacity: 0, y: 10 }}
              whileInView={{ opacity: 1, y: 0 }}
              viewport={{ once: false, amount: 0.2 }}
              transition={{ duration: 0.7, delay: 0.34 }}
              className="w-full max-w-full overflow-x-auto no-scrollbar py-1 [mask-image:linear-gradient(to_right,transparent,black_4%,black_96%,transparent)] lg:[mask-image:none] lg:overflow-visible"
            >
              <div className="flex items-center justify-start sm:justify-center lg:justify-start gap-1.5 sm:gap-2 min-w-max lg:min-w-0 lg:flex-wrap px-4 lg:px-0">
                {CONNECTORS.map((c, i) => {
                  const Icon = c.icon;
                  const isSelected = i === activeIndex;
                  return (
                    <button
                      key={c.id}
                      onClick={() => setActiveIndex(i)}
                      className={`group flex items-center gap-1.5 sm:gap-2 px-3 sm:px-3.5 py-1.5 rounded-full text-[10.5px] sm:text-xs font-mono transition-all duration-300 cursor-pointer shrink-0 ${
                        isSelected
                          ? "bg-white text-black font-semibold shadow-[0_4px_16px_rgba(255,255,255,0.25)] scale-105"
                          : "bg-white/[0.04] hover:bg-white/[0.08] text-white/50 hover:text-white border border-white/10"
                      }`}
                    >
                      <span className="text-[8.5px] sm:text-[10px] opacity-40">0{i + 1}</span>
                      <Icon className="w-3 sm:w-3.5 h-3 sm:h-3.5 shrink-0" />
                      <span className="font-sans font-medium">{c.name}</span>
                    </button>
                  );
                })}
              </div>
            </motion.div>
          </motion.div>

          {/* ── Right Column: iPhone Showcase with Proportional Scale ──────── */}
          <div className="w-full lg:col-span-5 flex items-end justify-center relative select-none flex-1 lg:flex-initial overflow-hidden lg:overflow-visible pt-4 sm:pt-6 lg:pt-0">
            {/* Ambient Floor Shadow under iPhone Base */}
            <div className="absolute -bottom-6 sm:-bottom-8 left-1/2 -translate-x-1/2 w-[75%] sm:w-[82%] h-8 sm:h-12 bg-black/90 rounded-[100%] blur-xl sm:blur-2xl pointer-events-none" />

            {/* Multi-layered Deep Blurry Shadow for Floating Premium Presence */}
            <motion.div
              initial={{ opacity: 0, y: 50, scale: 0.94 }}
              whileInView={{ opacity: 1, y: 0, scale: 1 }}
              viewport={{ once: false, amount: 0.2 }}
              transition={{ duration: 0.9, ease: [0.16, 1, 0.3, 1], delay: 0.15 }}
              className="relative w-[285px] sm:w-[325px] md:w-[350px] lg:w-[370px] xl:w-[395px] translate-y-[28%] sm:translate-y-[22%] lg:translate-y-0 drop-shadow-[0_20px_35px_rgba(0,0,0,0.85)] drop-shadow-[0_40px_70px_rgba(0,0,0,0.7)]"
            >
              {/* Subtle ambient weightless floating micro-motion */}
              <motion.div
                animate={{ y: [0, -6, 0] }}
                transition={{ duration: 5, repeat: Infinity, ease: "easeInOut" }}
              >
                <Iphone>
                  {/* ── Screen Interior: Clean iOS Light Background ──────────── */}
                  <div className="relative w-full h-full bg-[#FFFFFF] text-black flex flex-col justify-between overflow-hidden font-sans select-none">
                    {/* 1. Status Bar: Time & Telemetry (Horizontally flanking the Dynamic Island) */}
                    <div className="pt-3.5 px-7 flex items-center justify-between text-[11px] font-semibold tracking-tight text-black z-30 shrink-0">
                      <span className="font-semibold select-none">9:41</span>
                      <div className="flex items-center gap-1.5 opacity-90 select-none">
                        <svg className="w-3.5 h-3" viewBox="0 0 17 11" fill="currentColor">
                          <path d="M1 9h2v2H1zm4-3h2v5H5zm4-3h2v8H9zm4-3h2v11h-2z" />
                        </svg>
                        <svg className="w-3.5 h-3" viewBox="0 0 16 12" fill="currentColor">
                          <path d="M8 12a1.5 1.5 0 1 1 0-3 1.5 1.5 0 0 1 0 3zm3.5-3.5a5 5 0 0 0-7 0 .7.7 0 1 1-1-1 6.5 6.5 0 0 1 9 0 .7.7 0 1 1-1 1zm2.5-2.5a8.5 8.5 0 0 0-12 0 .7.7 0 1 1-1-1 10 10 0 0 1 14 0 .7.7 0 1 1-1 1z" />
                        </svg>
                        <div className="w-5 h-2.5 rounded-[3px] border border-black p-[1px] flex items-center">
                          <div className="h-full w-full bg-black rounded-[1px]" />
                        </div>
                      </div>
                    </div>

                    {/* 2. Top Navigation Bar (Positioned safely BELOW the Dynamic Island with 12px breathing room) */}
                    <div className="px-6 pt-5 flex items-center justify-between z-30 shrink-0">
                      <button
                        className="w-7 h-7 flex items-center justify-center rounded-full hover:bg-black/5 active:scale-90 transition-transform cursor-pointer"
                        aria-label="Back"
                      >
                        <ArrowLeft className="w-4 h-4 text-black" strokeWidth={2} />
                      </button>

                      <span className="text-[12px] font-normal text-black/55 tracking-tight font-sans">
                        Connection · 0{activeIndex + 1} of 0{CONNECTORS.length}
                      </span>

                      <button className="px-3 py-1 rounded-full bg-[#F2F2F7] hover:bg-[#E5E5EA] active:scale-95 text-[11px] font-semibold text-black/75 transition-all cursor-pointer">
                        Skip
                      </button>
                    </div>

                    {/* 3. Section Title Header (Never overlaps, stable height to prevent layout shifts) */}
                    <div className="px-6 pt-3 pb-1 z-30 shrink-0 min-h-[96px]">
                      <h3 className="text-[25px] sm:text-[27px] font-bold tracking-tight text-black leading-none">
                        Connect Your
                      </h3>
                      <div className="flex items-center gap-2 mt-1">
                        <div
                          className="w-6 h-6 rounded-full flex items-center justify-center text-white shrink-0 transition-colors duration-300 shadow-sm"
                          style={{ backgroundColor: active.accent }}
                        >
                          {active.icon({ className: "w-3.5 h-3.5 text-white" })}
                        </div>
                        <span className="text-[25px] sm:text-[27px] font-bold tracking-tight text-black">
                          {active.name}
                        </span>
                      </div>

                      <p className="text-[11.5px] sm:text-[12px] text-black/60 font-normal mt-1.5 leading-snug line-clamp-2 max-w-[310px]">
                        {active.description}
                      </p>
                    </div>

                    {/* 4. Central Circular Wheel Stage (Scrolls along the rounded arc) */}
                    <div className="relative flex-1 w-full overflow-hidden my-0">
                      {/* Top Soft Vignette Blend */}
                      <div className="pointer-events-none absolute top-0 left-0 right-0 h-16 bg-gradient-to-b from-white via-white/80 to-transparent z-30" />

                      {/* Right Precision Tuning Dial / Tick Marks Ruler */}
                      <div className="absolute right-2 sm:right-2.5 top-1/2 -translate-y-1/2 flex flex-col items-end gap-1.5 pointer-events-none select-none z-20 opacity-40">
                        <div className="w-1.5 h-[1px] bg-black/40" />
                        <div className="w-1.5 h-[1px] bg-black/40" />
                        <div className="w-1.5 h-[1px] bg-black/40" />
                        <div className="w-2.5 h-[1.5px] bg-black/60" />
                        <div className="w-1.5 h-[1px] bg-black/40" />
                        <div className="w-1.5 h-[1px] bg-black/40" />
                        {/* Active Center Needle Indicator aligning with 0° card */}
                        <div className="w-4 h-[2px] bg-black rounded-full shadow-sm my-0.5" />
                        <div className="w-1.5 h-[1px] bg-black/40" />
                        <div className="w-1.5 h-[1px] bg-black/40" />
                        <div className="w-2.5 h-[1.5px] bg-black/60" />
                        <div className="w-1.5 h-[1px] bg-black/40" />
                        <div className="w-1.5 h-[1px] bg-black/40" />
                        <div className="w-1.5 h-[1px] bg-black/40" />
                      </div>

                      {/* Circular Arc Wheel Stage */}
                      <div className="relative w-full h-full flex items-center justify-center">
                        {CONNECTORS.map((connector, index) => (
                          <CircularWheelCard
                            key={connector.id}
                            connector={connector}
                            index={index}
                            smoothProgress={smoothProgress}
                            totalCount={CONNECTORS.length}
                            onSelect={() => setActiveIndex(index)}
                          />
                        ))}
                      </div>

                      {/* Bottom Soft Vignette Blend */}
                      <div className="pointer-events-none absolute bottom-0 left-0 right-0 h-24 bg-gradient-to-t from-white via-white/95 to-transparent z-30" />
                    </div>

                    {/* 5. Bottom Solid Black Pill CTA Button & Home Indicator */}
                    <div className="px-6 pb-3 pt-1 bg-white z-30 flex flex-col items-center shrink-0">
                      <button
                        className="w-full py-3.5 px-4 rounded-full bg-black text-white text-xs sm:text-sm font-semibold flex items-center justify-center gap-2.5 shadow-[0_12px_28px_-4px_rgba(0,0,0,0.35)] hover:bg-neutral-900 active:scale-[0.98] transition-all cursor-pointer select-none"
                      >
                        <div
                          className="w-4 h-4 rounded-full flex items-center justify-center text-white"
                          style={{ color: active.accent }}
                        >
                          {active.icon({ className: "w-3.5 h-3.5" })}
                        </div>
                        <span>Connect {active.name}</span>
                      </button>

                      {/* Home Indicator Bar */}
                      <div className="w-32 h-1 bg-black/60 rounded-full mt-3" />
                    </div>
                  </div>
                </Iphone>
              </motion.div>
            </motion.div>

            {/* Soft subtle gradient bleed at the very bottom on mobile */}
            <div className="pointer-events-none absolute bottom-0 inset-x-0 h-14 bg-gradient-to-t from-[#0D0D0D] via-[#0D0D0D]/60 to-transparent lg:hidden z-20" />
          </div>
        </div>
      </div>
    </section>
  );
}

export default Connectors;
