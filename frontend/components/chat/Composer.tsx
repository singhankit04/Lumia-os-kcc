"use client";

import clsx from "clsx";
import { ArrowUp, Square } from "lucide-react";
import { useRef, useState, type ReactNode } from "react";

export type ComposerVariant = "bubble" | "hero" | "bar";

export interface ComposerProps {
  onSubmit: (text: string) => void;
  busy?: boolean;
  onStop?: () => void;
  placeholder?: string;
  variant?: ComposerVariant;
  /** Rendered before the text field (a mic slot, a context chip ...). */
  leading?: ReactNode;
  /** Rendered between the text field and the send control. */
  trailing?: ReactNode;
  /** Controlled value; omit for an internal draft. */
  value?: string;
  onChange?: (v: string) => void;
  /** Keeps the text after sending (prompt bars that iterate on one prompt). */
  keepDraft?: boolean;
  label?: string;
  className?: string;
  autoFocus?: boolean;
  sendLabel?: string;
}

const SHELL: Record<ComposerVariant, string> = {
  bubble: "max-w-[720px] gap-2 rounded-[24px] py-1.5 pr-1.5 pl-4",
  hero: "max-w-[760px] gap-3 rounded-[34px] py-2.5 pr-2.5 pl-6",
  bar: "w-full gap-2 rounded-[18px] py-1.5 pr-1.5 pl-3.5",
};
const FIELD: Record<ComposerVariant, string> = {
  bubble: "text-[15px] leading-[1.45] min-h-[28px]",
  hero: "text-[19px] leading-[1.45] min-h-[40px] py-2",
  bar: "text-[14px] leading-[1.45] min-h-[26px]",
};
const BTN: Record<ComposerVariant, string> = {
  bubble: "size-8",
  hero: "size-11",
  bar: "size-8",
};

/** The text box every workspace shares. Variants differ in scale and shell, not in behavior. */
export function Composer({
  onSubmit,
  busy,
  onStop,
  placeholder,
  variant = "bubble",
  leading,
  trailing,
  value,
  onChange,
  keepDraft,
  label = "Message",
  className,
  autoFocus,
  sendLabel = "Send",
}: ComposerProps) {
  const [inner, setInner] = useState("");
  const draft = value ?? inner;
  const setDraft = onChange ?? setInner;
  const ta = useRef<HTMLTextAreaElement>(null);

  const submit = () => {
    const t = draft.trim();
    if (!t || busy) return;
    onSubmit(t);
    if (!keepDraft) {
      setDraft("");
      requestAnimationFrame(() => ta.current && (ta.current.style.height = "auto"));
    }
  };

  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        submit();
      }}
      className={clsx("control mx-auto flex items-end focus-within:outline-2 focus-within:outline-offset-2 focus-within:outline-[var(--ws-ring,var(--ring))]", SHELL[variant], className)}
    >
      {leading}
      <textarea
        ref={ta}
        value={draft}
        rows={1}
        autoFocus={autoFocus}
        aria-label={label}
        placeholder={placeholder}
        onChange={(e) => {
          setDraft(e.target.value);
          e.target.style.height = "auto";
          e.target.style.height = `${Math.min(e.target.scrollHeight, 160)}px`;
        }}
        onKeyDown={(e) => {
          if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
            e.preventDefault();
            submit();
          }
        }}
        className={clsx("max-h-[160px] min-w-0 flex-1 resize-none bg-transparent py-1 outline-none placeholder:text-fg-3 focus-visible:outline-none", FIELD[variant])}
      />
      {trailing}
      {busy ? (
        <button type="button" onClick={onStop} aria-label="Stop" className={clsx("grid shrink-0 place-items-center rounded-full bg-[var(--glass-selected)]", BTN[variant])}>
          <Square size={variant === "hero" ? 14 : 12} fill="currentColor" />
        </button>
      ) : (
        <button
          type="submit"
          aria-label={sendLabel}
          disabled={!draft.trim()}
          className={clsx("btn-primary grid shrink-0 place-items-center rounded-full disabled:opacity-40 disabled:shadow-none", BTN[variant])}
        >
          <ArrowUp size={variant === "hero" ? 20 : 16} strokeWidth={2.25} />
        </button>
      )}
    </form>
  );
}
