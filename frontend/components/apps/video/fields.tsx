"use client";

import { useId, type ReactNode } from "react";

export const FIELD = "control h-8 w-full rounded-[10px] px-2.5 text-[12.5px] outline-none focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[var(--ring)]";

export function Row({ label, children, htmlFor }: { label: string; children: ReactNode; htmlFor?: string }) {
  return (
    <div className="grid grid-cols-[84px_1fr] items-center gap-2">
      <label htmlFor={htmlFor} className="text-[12px] text-fg-2">
        {label}
      </label>
      <div>{children}</div>
    </div>
  );
}

export function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="space-y-2.5 border-b border-[var(--edge)] px-3 py-3 last:border-0">
      <h3 className="text-[12px] font-semibold text-fg-2">{title}</h3>
      {children}
    </section>
  );
}

export function Num({ label, value, onChange, step = 1, min, max }: { label: string; value: number; onChange: (v: number) => void; step?: number; min?: number; max?: number }) {
  const id = useId();
  return (
    <Row label={label} htmlFor={id}>
      <input
        id={id}
        type="number"
        className={`${FIELD} tnum`}
        value={Number.isFinite(value) ? Math.round(value * 1000) / 1000 : 0}
        step={step}
        min={min}
        max={max}
        onChange={(e) => {
          const v = Number(e.target.value);
          if (Number.isFinite(v)) onChange(min !== undefined ? Math.max(min, v) : v);
        }}
      />
    </Row>
  );
}

export function Slide({ label, value, onChange, min, max, step }: { label: string; value: number; onChange: (v: number) => void; min: number; max: number; step: number }) {
  const id = useId();
  return (
    <Row label={label} htmlFor={id}>
      <div className="flex items-center gap-2">
        <input id={id} type="range" min={min} max={max} step={step} value={value} onChange={(e) => onChange(Number(e.target.value))} className="w-full accent-[var(--accent)]" />
        <span className="tnum w-9 shrink-0 text-right text-[11.5px] text-fg-2">{Math.round(value * 100) / 100}</span>
      </div>
    </Row>
  );
}

export function Pick<T extends string>({ label, value, options, onChange }: { label: string; value: T; options: { id: T; label: string }[]; onChange: (v: T) => void }) {
  const id = useId();
  return (
    <Row label={label} htmlFor={id}>
      <select id={id} className={FIELD} value={value} onChange={(e) => onChange(e.target.value as T)}>
        {options.map((o) => (
          <option key={o.id} value={o.id}>
            {o.label}
          </option>
        ))}
      </select>
    </Row>
  );
}

export function Color({ label, value, onChange }: { label: string; value: string; onChange: (v: string) => void }) {
  const id = useId();
  return (
    <Row label={label} htmlFor={id}>
      <div className="flex items-center gap-2">
        <input id={id} type="color" value={/^#[0-9a-f]{6}$/i.test(value) ? value : "#ffffff"} onChange={(e) => onChange(e.target.value)} className="h-8 w-10 cursor-pointer rounded-[8px] bg-transparent" />
        <span className="tnum text-[12px] text-fg-2">{value}</span>
      </div>
    </Row>
  );
}
