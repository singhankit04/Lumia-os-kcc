"use client";

import clsx from "clsx";
import { Eye, EyeOff, LoaderCircle } from "lucide-react";
import { motion } from "motion/react";
import Image from "next/image";
import { useEffect, useId, useState, type FormEvent } from "react";
import { useAuth } from "@/hooks/useAuth";
import { ApiError } from "@/lib/api";
import { GlassLayer } from "../ui";

function Field({
  label,
  type = "text",
  value,
  onChange,
  autoComplete,
  autoFocus,
  trailing,
  minLength,
}: {
  label: string;
  type?: string;
  value: string;
  onChange: (v: string) => void;
  autoComplete: string;
  autoFocus?: boolean;
  trailing?: React.ReactNode;
  minLength?: number;
}) {
  const id = useId();
  return (
    <div>
      <label htmlFor={id} className="mb-1.5 block px-1 text-[12px] font-semibold text-fg-2">
        {label}
      </label>
      <div className="control flex h-11 items-center rounded-[14px] px-3.5 focus-within:outline-2 focus-within:outline-offset-2 focus-within:outline-[var(--ring)]">
        <input
          id={id}
          type={type}
          required
          value={value}
          minLength={minLength}
          autoFocus={autoFocus}
          autoComplete={autoComplete}
          onChange={(e) => onChange(e.target.value)}
          className="h-full w-full bg-transparent text-[14.5px] outline-none focus-visible:outline-none"
        />
        {trailing}
      </div>
    </div>
  );
}

export default function LoginScreen({ initialMode = "login" }: { initialMode?: "login" | "signup" } = {}) {
  const { login, signup, offline, retry } = useAuth();
  const [mode, setMode] = useState<"login" | "signup">(initialMode);

  useEffect(() => {
    if (initialMode) {
      setMode(initialMode);
    }
  }, [initialMode]);
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [show, setShow] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const signingUp = mode === "signup";

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      if (signingUp) await signup(name.trim(), email.trim(), password);
      else await login(email.trim(), password);
    } catch (err) {
      setError(
        err instanceof ApiError
          ? err.status === 429
            ? "Too many attempts. Wait a moment and try again."
            : err.message
          : "Could not reach Lumia. Check that the backend is running.",
      );
      setBusy(false);
    }
  };

  return (
    <div className="fixed inset-0 z-[1500] grid place-items-center px-4">
      <motion.div
        initial={{ opacity: 0, y: 10, scale: 0.98 }}
        animate={{ opacity: 1, y: 0, scale: 1 }}
        transition={{ duration: 0.28, ease: [0.16, 1, 0.3, 1] }}
        className="relative w-full max-w-[400px] rounded-[28px]"
      >
        <GlassLayer variant="glass-pop" radius={28} />
        <div className="relative z-10 px-7 pt-9 pb-7">
          <div className="flex flex-col items-center text-center">
            <Image src="/brand/lumia-mark-128.png" alt="" width={128} height={100} priority className="mark h-12 w-auto" />
            <h1 className="mt-4 text-[24px] leading-tight font-semibold tracking-[-0.02em]">
              {signingUp ? "Create your Lumia" : "Welcome back"}
            </h1>
            <p className="mt-1 text-[13.5px] text-fg-2">
              {signingUp ? "One account for every Lumia app." : "Sign in to open Lumia OS."}
            </p>
          </div>

          {offline ? (
            <div className="mt-6 rounded-[14px] bg-[var(--glass-control)] p-4 text-center">
              <p className="text-[13.5px]">Lumia can&apos;t reach its server.</p>
              <p className="mt-1 text-[12.5px] text-fg-2">Start the backend, then try again.</p>
              <button onClick={retry} className="btn-primary mt-3 h-9 rounded-full px-5 text-[13px] font-semibold">
                Try again
              </button>
            </div>
          ) : (
            <form onSubmit={submit} className="mt-6 space-y-3.5">
              {signingUp && <Field label="Name" value={name} onChange={setName} autoComplete="name" autoFocus />}
              <Field label="Email" type="email" value={email} onChange={setEmail} autoComplete="email" autoFocus={!signingUp} />
              <Field
                label="Password"
                type={show ? "text" : "password"}
                value={password}
                onChange={setPassword}
                autoComplete={signingUp ? "new-password" : "current-password"}
                minLength={signingUp ? 8 : undefined}
                trailing={
                  <button
                    type="button"
                    onClick={() => setShow((s) => !s)}
                    aria-label={show ? "Hide password" : "Show password"}
                    className="ml-2 grid size-7 shrink-0 place-items-center rounded-full text-fg-2 hover:text-fg"
                  >
                    {show ? <EyeOff size={15} /> : <Eye size={15} />}
                  </button>
                }
              />
              {signingUp && <p className="px-1 text-[12px] text-fg-2">At least 8 characters.</p>}

              {error && (
                <p role="alert" className="rounded-[12px] bg-[var(--glass-control)] px-3 py-2 text-[13px] text-danger">
                  {error}
                </p>
              )}

              <button
                type="submit"
                disabled={busy}
                className={clsx("btn-primary flex h-11 w-full items-center justify-center gap-2 rounded-full text-[14.5px] font-semibold", busy && "opacity-70")}
              >
                {busy && <LoaderCircle size={16} className="animate-spin" />}
                {signingUp ? "Create account" : "Sign in"}
              </button>
            </form>
          )}

          {!offline && (
            <p className="mt-5 text-center text-[13px] text-fg-2">
              {signingUp ? "Already have an account?" : "New to Lumia?"}{" "}
              <button
                onClick={() => {
                  setMode(signingUp ? "login" : "signup");
                  setError(null);
                }}
                className="font-semibold text-fg underline decoration-[var(--fg-3)] underline-offset-[3px] hover:decoration-[var(--fg)]"
              >
                {signingUp ? "Sign in" : "Create an account"}
              </button>
            </p>
          )}
        </div>
      </motion.div>
    </div>
  );
}
