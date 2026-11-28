"use client";

import { getIconData, iconToSVG, replaceIDs } from "@iconify/utils";
import { useSyncExternalStore, type CSSProperties, type ComponentType } from "react";

/* Codicons: the icon set VS Code itself uses (@iconify-json/codicon, Microsoft, CC BY 4.0), rendered as inline SVG.
   Same lazy, cached approach as the IDE file icons: the ~660-icon JSON stays out of the main bundle and is
   fetched once, on first use. Icons are single-colour and take `currentColor`. */

type IconSet = Parameters<typeof getIconData>[0];

let iconSet: IconSet | null = null;
let loading: Promise<void> | null = null;
const listeners = new Set<() => void>();
const cache = new Map<string, { body: string; viewBox: string } | null>();

function ensureLoaded() {
  loading ??= import("@iconify-json/codicon/icons.json")
    .then((m) => {
      iconSet = (m.default ?? m) as unknown as IconSet;
      listeners.forEach((l) => l());
    })
    .catch(() => {
      loading = null; // retry on the next render that asks
    });
}

// Start fetching as soon as any client bundle that draws chrome icons evaluates.
if (typeof window !== "undefined") ensureLoaded();

function useReady(): boolean {
  return useSyncExternalStore(
    (cb) => {
      listeners.add(cb);
      ensureLoaded();
      return () => listeners.delete(cb);
    },
    () => iconSet !== null,
    () => false,
  );
}

function glyph(name: string) {
  if (cache.has(name)) return cache.get(name) ?? null;
  const data = iconSet ? getIconData(iconSet, name) : null;
  if (!data) return null; // not loaded yet, or unknown: do not cache
  const r = iconToSVG(data, { height: "1em", width: "1em" });
  const out = { body: replaceIDs(r.body), viewBox: r.attributes.viewBox };
  cache.set(name, out);
  return out;
}

export interface IconProps {
  /** Codicon name, e.g. "search", "terminal", "settings-gear". */
  name: string;
  size?: number | string;
  className?: string;
  style?: CSSProperties;
  /** Accessible label; the icon is decorative (aria-hidden) without one. */
  label?: string;
}

export function Icon({ name, size = 16, className, style, label }: IconProps) {
  const ready = useReady();
  const g = ready ? glyph(name) : null;
  return (
    <svg
      viewBox={g?.viewBox ?? "0 0 16 16"}
      width={size}
      height={size}
      fill="currentColor"
      className={className}
      style={{ flexShrink: 0, ...style }}
      aria-hidden={label ? undefined : true}
      aria-label={label}
      role={label ? "img" : undefined}
      focusable="false"
      // SVG markup comes from the bundled Codicon set, never from user input.
      dangerouslySetInnerHTML={{ __html: g?.body ?? "" }}
    />
  );
}

/** Props shared by lucide components and `codicon()`, so either can fill an `icon` slot. */
export type IconComponent = ComponentType<{ size?: number | string; strokeWidth?: number; className?: string; style?: CSSProperties }>;

const factories = new Map<string, IconComponent>();

/** A component for a named Codicon, interchangeable with a lucide icon (strokeWidth is ignored). */
export function codicon(name: string): IconComponent {
  let c = factories.get(name);
  if (!c) {
    const Named: IconComponent = ({ size, className, style }) => <Icon name={name} size={size} className={className} style={style} />;
    Named.displayName = `Codicon(${name})`;
    c = Named;
    factories.set(name, c);
  }
  return c;
}
