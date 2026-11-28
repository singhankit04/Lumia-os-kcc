"use client";

import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from "react";
import { ApiError, authApi, setUnauthorizedHandler } from "@/lib/api";
import { resetAgentSessions } from "@/hooks/useAgentSession";
import { refreshLLMCatalog, resetLLMCatalog } from "@/hooks/useLLMCatalog";
import { resetVoiceSession } from "@/lib/voice/agent";
import type { User } from "@/lib/types";

type Phase = "loading" | "authed" | "guest";

interface AuthApi {
  phase: Phase;
  user: User | null;
  /** Backend unreachable while resuming; the login screen shows a retry. */
  offline: boolean;
  login: (email: string, password: string) => Promise<void>;
  signup: (name: string, email: string, password: string) => Promise<void>;
  logout: () => Promise<void>;
  retry: () => void;
  /** Mark the Setup Assistant finished (or reset it with `false` to run it again). */
  setOnboarded: (done: boolean) => Promise<void>;
}

const AuthContext = createContext<AuthApi | null>(null);

export function useAuth(): AuthApi {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error("useAuth must be used inside <AuthProvider>");
  return ctx;
}

export function AuthProvider({ children }: { children: ReactNode }) {
  const [phase, setPhase] = useState<Phase>("loading");
  const [user, setUser] = useState<User | null>(null);
  const [offline, setOffline] = useState(false);
  const [attempt, setAttempt] = useState(0);

  // Resume from the cookies: /me, then one refresh, then /me again.
  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        let me: User | null = null;
        try {
          me = await authApi.me();
        } catch (e) {
          if (!(e instanceof ApiError) || e.status !== 401) throw e;
          if (await authApi.refresh()) me = await authApi.me().catch(() => null);
        }
        if (cancelled) return;
        setOffline(false);
        setUser(me);
        setPhase(me ? "authed" : "guest");
        if (me) void refreshLLMCatalog(false);
        else resetLLMCatalog();
      } catch {
        if (cancelled) return;
        setOffline(true);
        setPhase("guest");
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [attempt]);

  // Any request that stays unauthorized after a refresh ends the session.
  useEffect(() => {
    setUnauthorizedHandler(() => {
      resetAgentSessions();
      resetLLMCatalog();
      resetVoiceSession();
      setUser(null);
      setPhase("guest");
    });
    return () => setUnauthorizedHandler(null);
  }, []);

  const login = useCallback(async (email: string, password: string) => {
    const u = await authApi.login(email, password);
    resetLLMCatalog();
    setUser(u);
    setPhase("authed");
    void refreshLLMCatalog(false);
  }, []);

  const signup = useCallback(async (name: string, email: string, password: string) => {
    const u = await authApi.signup(name, email, password);
    resetLLMCatalog();
    setUser(u);
    setPhase("authed");
    void refreshLLMCatalog(false);
  }, []);

  const logout = useCallback(async () => {
    try {
      await authApi.logout();
    } catch {
      /* cookies are cleared by the server when reachable; the UI signs out regardless */
    }
    resetAgentSessions();
    resetLLMCatalog();
    resetVoiceSession();
    setUser(null);
    setPhase("guest");
  }, []);

  const retry = useCallback(() => {
    setPhase("loading");
    setAttempt((n) => n + 1);
  }, []);

  const setOnboarded = useCallback(async (done: boolean) => {
    // Optimistic: the desktop should not wait on a round trip. A failed write only means
    // the assistant may show once more on another browser.
    setUser((u) => (u ? { ...u, onboarded: done } : u));
    try {
      const u = await authApi.patchMe({ onboarded: done });
      setUser((cur) => (cur ? { ...cur, ...u, onboarded: done } : cur));
    } catch {
      /* keep the optimistic value */
    }
  }, []);

  const value = useMemo<AuthApi>(
    () => ({ phase, user, offline, login, signup, logout, retry, setOnboarded }),
    [phase, user, offline, login, signup, logout, retry, setOnboarded],
  );
  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}
