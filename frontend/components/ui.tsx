"use client";

import clsx from "clsx";
import type { CSSProperties, ReactNode, Ref } from "react";
import type { AppId } from "@/lib/types";
import { AppMark } from "./icons/AppIcon";
import { Icon as Codicon, type IconComponent } from "./icons/Icon";

/** A glass surface is a background layer, never an ancestor of other glass:
 *  backdrop-filter creates a backdrop root that would flatten nested blur. */
export function GlassLayer({
  variant,
  radius = 0,
  inactive,
  spec,
  className,
  ref,
}: {
  variant: "glass-chrome" | "glass-bar" | "glass-window" | "glass-pop";
  radius?: number | string;
  inactive?: boolean;
  spec?: boolean;
  className?: string;
  ref?: Ref<HTMLDivElement>;
}) {
  return (
    <div
      ref={ref}
      aria-hidden
      className={clsx("glass pointer-events-none absolute inset-0", variant, spec && "spec", inactive && "is-inactive", className)}
      style={{ borderRadius: radius }}
    />
  );
}

/** A floating glass panel (menus, Control Center). */
export function Popover({
  children,
  className,
  style,
  label,
}: {
  children: ReactNode;
  className?: string;
  style?: CSSProperties;
  label?: string;
}) {
  return (
    <div role="dialog" aria-label={label} className={clsx("relative rounded-[22px]", className)} style={style}>
      <GlassLayer variant="glass-pop" radius={22} />
      <div className="relative z-10">{children}</div>
    </div>
  );
}

export function AppIcon({ id, flat }: { id: AppId; flat?: boolean }) {
  return (
    <span className="app-icon">
      <AppMark id={id} flat={flat} />
    </span>
  );
}

export type MenuEntry =
  | { kind: "item"; label: string; hint?: string; checked?: boolean; disabled?: boolean; onSelect: () => void }
  | { kind: "sep" }
  | { kind: "label"; text: string };

export function MenuList({ entries, onDone }: { entries: MenuEntry[]; onDone: () => void }) {
  return (
    <div role="menu" className="min-w-[210px] p-1.5 text-[13px]">
      {entries.map((e, i) => {
        if (e.kind === "sep") return <div key={i} role="separator" className="mx-2 my-1 h-px bg-[var(--edge)]" />;
        if (e.kind === "label")
          return (
            <div key={i} className="px-2.5 pt-1.5 pb-1 text-[12px] font-semibold text-fg-2">
              {e.text}
            </div>
          );
        return (
          <button
            key={i}
            role="menuitem"
            disabled={e.disabled}
            onClick={() => {
              e.onSelect();
              onDone();
            }}
            className="flex h-7 w-full items-center gap-1.5 rounded-lg px-2 text-left hover:bg-[var(--glass-selected)] disabled:text-fg-3 disabled:hover:bg-transparent"
          >
            <span className="grid w-4 place-items-center">{e.checked && <Codicon name="check" size={14} />}</span>
            <span className="flex-1 truncate">{e.label}</span>
            {e.hint && <span className="tnum text-[12px] text-fg-2">{e.hint}</span>}
          </button>
        );
      })}
    </div>
  );
}

/** Control Center tile: a filled circle with a glyph, and a two-line label. */
export function Tile({
  icon: Icon,
  title,
  subtitle,
  on,
  onClick,
  className,
}: {
  icon: IconComponent;
  title: string;
  subtitle: string;
  on?: boolean;
  onClick?: () => void;
  className?: string;
}) {
  return (
    <button
      onClick={onClick}
      aria-pressed={on}
      className={clsx("control flex items-center gap-2.5 rounded-[18px] p-2.5 text-left", className)}
    >
      <span
        className={clsx(
          "grid size-9 shrink-0 place-items-center rounded-full",
          on ? "bg-accent text-on-accent" : "bg-[var(--glass-control)] text-fg",
        )}
      >
        <Icon size={17} strokeWidth={1.75} />
      </span>
      <span className="min-w-0">
        <span className="block truncate text-[13px] leading-tight font-semibold">{title}</span>
        <span className="block truncate text-[11.5px] leading-tight text-fg-2">{subtitle}</span>
      </span>
    </button>
  );
}

/** Fat pill slider with a leading glyph, per the Control Center reference. */
export function PillSlider({
  icon: Icon,
  label,
  value,
  min,
  max,
  step,
  onChange,
}: {
  icon: IconComponent;
  label: string;
  value: number;
  min: number;
  max: number;
  step: number;
  onChange: (v: number) => void;
}) {
  const pct = ((value - min) / (max - min)) * 100;
  return (
    <div className="relative">
      <input
        type="range"
        aria-label={label}
        className="pill-range"
        min={min}
        max={max}
        step={step}
        value={value}
        style={{ "--p": `${pct}%` } as CSSProperties}
        onChange={(e) => onChange(Number(e.target.value))}
      />
      <Icon
        size={15}
        strokeWidth={1.75}
        className="pointer-events-none absolute top-1/2 left-3 -translate-y-1/2 text-[var(--on-fg)]"
      />
    </div>
  );
}
