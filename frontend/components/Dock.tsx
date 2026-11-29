"use client";

import React, { useCallback, useEffect, useRef, useState } from "react";
import { useActivity } from "@/hooks/useAgentSession";
import { useOS } from "@/hooks/useOS";
import { APPS, DOCK_ORDER } from "@/lib/apps";
import type { AppId } from "@/lib/types";
import { InboxDock } from "./inbox/Inbox";
import { AppIcon } from "./ui";

/* Port of docs/ui/dock.tsx: the same frosted bar, cosine magnification, hop on click and open dots.
   Icons are Lumia's glass squircles (AppIcon) instead of image files, and an app whose agent is
   working shows a Lumen dot. */

interface DockApp {
  id: AppId;
  name: string;
}

interface LumiaDockProps {
  apps: DockApp[];
  onAppClick: (appId: AppId) => void;
  openApps?: AppId[];
  minimizedApps?: AppId[];
  busyApps?: AppId[];
  className?: string;
}

const Dock: React.FC<LumiaDockProps> = ({
  apps,
  onAppClick,
  openApps = [],
  minimizedApps = [],
  busyApps = [],
  className = "",
}) => {
  const [mouseX, setMouseX] = useState<number | null>(null);
  const [currentScales, setCurrentScales] = useState<number[]>(() => apps.map(() => 1));
  const [currentPositions, setCurrentPositions] = useState<number[]>(() => {
    let currentX = 0;
    const baseSpacing = Math.max(4, 64 * 0.08);
    return apps.map(() => {
      const centerX = currentX + 32;
      currentX += 64 + baseSpacing;
      return centerX;
    });
  });
  const dockRef = useRef<HTMLDivElement>(null);
  const iconRefs = useRef<(HTMLDivElement | null)[]>([]);
  const animationFrameRef = useRef<number | undefined>(undefined);
  const lastMouseMoveTime = useRef<number>(0);

  // Responsive size calculations based on viewport
  const getResponsiveConfig = useCallback(() => {
    if (typeof window === "undefined") {
      return { baseIconSize: 64, maxScale: 1.6, effectWidth: 240 };
    }
    const smallerDimension = Math.min(window.innerWidth, window.innerHeight);
    const crowd = window.innerWidth < 1100 ? Math.floor(window.innerWidth / (apps.length * 1.25)) : 80;
    if (smallerDimension < 480) {
      return { baseIconSize: Math.min(Math.max(34, smallerDimension * 0.08), crowd), maxScale: 1.3, effectWidth: smallerDimension * 0.4 };
    } else if (smallerDimension < 768) {
      return { baseIconSize: Math.min(Math.max(44, smallerDimension * 0.07), crowd), maxScale: 1.5, effectWidth: smallerDimension * 0.35 };
    } else if (smallerDimension < 1024) {
      return { baseIconSize: Math.min(Math.max(56, smallerDimension * 0.06), crowd), maxScale: 1.6, effectWidth: smallerDimension * 0.3 };
    }
    return { baseIconSize: Math.min(Math.max(64, Math.min(80, smallerDimension * 0.05)), crowd), maxScale: 1.8, effectWidth: 300 };
  }, [apps.length]);

  // Deterministic server-safe defaults to prevent hydration mismatch
  const [config, setConfig] = useState({ baseIconSize: 64, maxScale: 1.6, effectWidth: 240 });
  const { baseIconSize, maxScale, effectWidth } = config;
  const minScale = 1.0;
  const baseSpacing = Math.max(4, baseIconSize * 0.08);

  useEffect(() => {
    const apply = () => setConfig(getResponsiveConfig());
    const raf = requestAnimationFrame(apply);
    window.addEventListener("resize", apply);
    return () => {
      cancelAnimationFrame(raf);
      window.removeEventListener("resize", apply);
    };
  }, [getResponsiveConfig]);

  // Cosine-based magnification, as on macOS
  const calculateTargetMagnification = useCallback(
    (mousePosition: number | null) => {
      if (mousePosition === null) return apps.map(() => minScale);
      return apps.map((_, index) => {
        const normalIconCenter = index * (baseIconSize + baseSpacing) + baseIconSize / 2;
        const minX = mousePosition - effectWidth / 2;
        const maxX = mousePosition + effectWidth / 2;
        if (normalIconCenter < minX || normalIconCenter > maxX) return minScale;
        const theta = ((normalIconCenter - minX) / effectWidth) * 2 * Math.PI;
        const cappedTheta = Math.min(Math.max(theta, 0), 2 * Math.PI);
        const scaleFactor = (1 - Math.cos(cappedTheta)) / 2;
        return minScale + scaleFactor * (maxScale - minScale);
      });
    },
    [apps, baseIconSize, baseSpacing, effectWidth, maxScale],
  );

  const calculatePositions = useCallback(
    (scales: number[]) => {
      let currentX = 0;
      return scales.map((scale) => {
        const scaledWidth = baseIconSize * scale;
        const centerX = currentX + scaledWidth / 2;
        currentX += scaledWidth + baseSpacing;
        return centerX;
      });
    },
    [baseIconSize, baseSpacing],
  );

  const animateRef = useRef<() => void>(() => {});

  const animateToTarget = useCallback(() => {
    const targetScales = calculateTargetMagnification(mouseX);
    const targetPositions = calculatePositions(targetScales);
    const lerpFactor = mouseX !== null ? 0.2 : 0.12;

    setCurrentScales((prev) =>
      prev.length !== targetScales.length
        ? targetScales
        : prev.map((cur, i) => cur + (targetScales[i] - cur) * lerpFactor),
    );
    setCurrentPositions((prev) =>
      prev.length !== targetPositions.length
        ? targetPositions
        : prev.map((cur, i) => cur + (targetPositions[i] - cur) * lerpFactor),
    );

    const scalesNeedUpdate = currentScales.some((scale, i) => Math.abs(scale - targetScales[i]) > 0.002);
    const positionsNeedUpdate = currentPositions.some((pos, i) => Math.abs(pos - targetPositions[i]) > 0.1);
    if (scalesNeedUpdate || positionsNeedUpdate || mouseX !== null) {
      animationFrameRef.current = requestAnimationFrame(() => animateRef.current());
    }
  }, [mouseX, calculateTargetMagnification, calculatePositions, currentScales, currentPositions]);

  useEffect(() => {
    animateRef.current = animateToTarget;
  }, [animateToTarget]);

  useEffect(() => {
    if (animationFrameRef.current) cancelAnimationFrame(animationFrameRef.current);
    animationFrameRef.current = requestAnimationFrame(() => animateRef.current());
    return () => {
      if (animationFrameRef.current) cancelAnimationFrame(animationFrameRef.current);
    };
  }, [animateToTarget]);

  // Throttled mouse movement handler
  const handleMouseMove = useCallback(
    (e: React.MouseEvent) => {
      const now = performance.now();
      if (now - lastMouseMoveTime.current < 16) return;
      lastMouseMoveTime.current = now;
      if (dockRef.current) {
        const rect = dockRef.current.getBoundingClientRect();
        const padding = Math.max(8, baseIconSize * 0.12);
        setMouseX(e.clientX - rect.left - padding);
      }
    },
    [baseIconSize],
  );

  const handleMouseLeave = useCallback(() => setMouseX(null), []);

  const createBounceAnimation = (element: HTMLElement) => {
    const bounceHeight = Math.max(-8, -baseIconSize * 0.15);
    element.style.transition = "transform 0.2s ease-out";
    element.style.transform = `translateY(${bounceHeight}px)`;
    setTimeout(() => {
      element.style.transform = "translateY(0px)";
    }, 200);
  };

  const handleAppClick = (appId: AppId, index: number) => {
    const el = iconRefs.current[index];
    if (el) createBounceAnimation(el);
    onAppClick(appId);
  };

  const contentWidth =
    currentPositions.length > 0
      ? Math.max(...currentPositions.map((pos, index) => pos + (baseIconSize * (currentScales[index] ?? 1)) / 2))
      : apps.length * (baseIconSize + baseSpacing) - baseSpacing;

  const padding = Math.max(8, baseIconSize * 0.12);

  return (
    <div
      ref={dockRef}
      role="toolbar"
      aria-label="Applications"
      className={`backdrop-blur-md ${className}`}
      style={{
        width: `${contentWidth + padding * 2}px`,
        background: "rgba(45, 45, 45, 0.75)",
        borderRadius: `${Math.max(12, baseIconSize * 0.4)}px`,
        border: "1px solid rgba(255, 255, 255, 0.15)",
        boxShadow: `
          0 ${Math.max(4, baseIconSize * 0.1)}px ${Math.max(16, baseIconSize * 0.4)}px rgba(0, 0, 0, 0.4),
          0 ${Math.max(2, baseIconSize * 0.05)}px ${Math.max(8, baseIconSize * 0.2)}px rgba(0, 0, 0, 0.3),
          inset 0 1px 0 rgba(255, 255, 255, 0.15),
          inset 0 -1px 0 rgba(0, 0, 0, 0.2)
        `,
        padding: `${padding}px`,
      }}
      onMouseMove={handleMouseMove}
      onMouseLeave={handleMouseLeave}
    >
      <div className="relative" style={{ height: `${baseIconSize}px`, width: "100%" }}>
        {apps.map((app, index) => {
          const scale = currentScales[index] ?? 1;
          const position = currentPositions[index] || 0;
          const scaledSize = baseIconSize * scale;
          const isOpen = openApps.includes(app.id);
          const isMin = minimizedApps.includes(app.id);
          const isBusy = busyApps.includes(app.id);

          return (
            <div
              key={app.id}
              ref={(el) => {
                iconRefs.current[index] = el;
              }}
              data-dock-id={app.id}
              role="button"
              tabIndex={0}
              aria-label={isOpen ? app.name : `Open ${app.name}`}
              className="absolute flex cursor-pointer flex-col items-center justify-end"
              title={app.name}
              onClick={() => handleAppClick(app.id, index)}
              onKeyDown={(e) => {
                if (e.key === "Enter" || e.key === " ") {
                  e.preventDefault();
                  handleAppClick(app.id, index);
                }
              }}
              style={{
                left: `${position - scaledSize / 2}px`,
                bottom: "0px",
                width: `${scaledSize}px`,
                height: `${scaledSize}px`,
                transformOrigin: "bottom center",
                zIndex: Math.round(scale * 10),
                filter: `drop-shadow(0 ${scale > 1.2 ? Math.max(2, baseIconSize * 0.05) : Math.max(1, baseIconSize * 0.03)}px ${scale > 1.2 ? Math.max(4, baseIconSize * 0.1) : Math.max(2, baseIconSize * 0.06)}px rgba(0,0,0,${0.2 + (scale - 1) * 0.15}))`,
              }}
            >
              <AppIcon id={app.id} />

              {/* App indicator dot: white when open, hollow when minimized, Lumen while its agent works */}
              {(isOpen || isMin || isBusy) && (
                <div
                  className="absolute"
                  style={{
                    bottom: `${Math.max(-2, -baseIconSize * 0.05) - 5}px`,
                    left: "50%",
                    transform: "translateX(-50%)",
                    width: `${Math.max(3, baseIconSize * 0.06)}px`,
                    height: `${Math.max(3, baseIconSize * 0.06)}px`,
                    borderRadius: "50%",
                    backgroundColor: isBusy ? "var(--lumen-400)" : isMin ? "transparent" : "rgba(255, 255, 255, 0.8)",
                    border: isMin && !isBusy ? "1px solid rgba(255,255,255,0.7)" : "none",
                    boxShadow: isBusy ? "0 0 6px oklch(0.82 0.15 80 / 0.7)" : "0 0 4px rgba(0, 0, 0, 0.3)",
                  }}
                />
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
};

/** The OS dock: wires the apps, window state and agent activity into the ported dock. */
export default function OSDock() {
  const { state, launch, focus } = useOS();
  const activity = useActivity();
  const apps = DOCK_ORDER.map((id) => ({ id, name: APPS[id].name }));
  const ids = Object.keys(state.windows) as AppId[];
  const open = ids.filter((id) => state.windows[id]?.status === "open");
  const minimized = ids.filter((id) => state.windows[id]?.status === "minimized");
  const busy = activity.map((s) => s.appId);

  return (
    <div className="pointer-events-none fixed bottom-2.5 left-1/2 z-[900] -translate-x-1/2">
      <Dock
        className="pointer-events-auto"
        apps={apps}
        openApps={open}
        minimizedApps={minimized}
        busyApps={busy}
        // launch() creates a window, or restores a minimized one
        onAppClick={(id) => (state.windows[id]?.status === "open" ? focus(id) : launch(id))}
      />
      <InboxDock />
    </div>
  );
}
