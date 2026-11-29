"use client";

import { Suspense, useEffect, useRef, useState } from "react";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import Image from "next/image";
import { useAuth } from "@/hooks/useAuth";
import { ApiError } from "@/lib/api";
import { oauthApi } from "@/lib/lumiaApi";
import { normScopes, scopeLabel, toggleScope, type ConsentRequestDoc, type ServerScope } from "@/lib/lumiaMcp";
import Wallpaper from "@/components/Wallpaper";
import { GlassLayer } from "@/components/ui";

type State =
  | { s: "loading" }
  | { s: "ready"; req: ConsentRequestDoc }
  | { s: "error"; message: string }
  | { s: "redirecting"; denied: boolean };

function Consent() {
  const { phase, user } = useAuth();
  const router = useRouter();
  const pathname = usePathname();
  const params = useSearchParams();
  const requestId = params.get("request_id") ?? "";
  const [loadState, setState] = useState<State>({ s: "loading" });
  const state: State = requestId ? loadState : { s: "error", message: "This authorization link is missing its request id. Start again from the app you are connecting." };
  const [granted, setGranted] = useState<ServerScope[]>([]);
  const [busy, setBusy] = useState(false);
  const loaded = useRef(false);

  // Guests sign in first and come straight back here.
  useEffect(() => {
    if (phase === "guest") router.replace(`/auth?next=${encodeURIComponent(`${pathname}?${params.toString()}`)}`);
  }, [phase, router, pathname, params]);

  useEffect(() => {
    if (phase !== "authed" || loaded.current) return;
    loaded.current = true;
    if (!requestId) return;
    oauthApi.request(requestId).then(
      (req) => {
        setGranted(normScopes(req.scopes));
        setState({ s: "ready", req });
      },
      (e: unknown) =>
        setState({
          s: "error",
          message: e instanceof ApiError && e.status === 404 ? "This authorization request expired or was already used. Start again from the app you are connecting." : e instanceof Error ? e.message : "Could not load the request",
        }),
    );
  }, [phase, requestId]);

  const decide = async (decision: "allow" | "deny") => {
    if (busy || state.s !== "ready") return;
    setBusy(true);
    try {
      const { redirect_url } = await oauthApi.consent({ request_id: state.req.id, decision, ...(decision === "allow" ? { scopes: granted } : {}) });
      setState({ s: "redirecting", denied: decision === "deny" });
      window.location.assign(redirect_url);
    } catch (e) {
      setState({ s: "error", message: e instanceof Error ? e.message : "Could not complete the request" });
      setBusy(false);
    }
  };

  const mark = <Image src="/brand/lumia-mark-128.png" alt="" width={128} height={100} priority className="mark h-10 w-auto" />;
  const req = state.s === "ready" ? state.req : null;

  return (
    <main className="fixed inset-0 overflow-hidden">
      <Wallpaper />
      <div className="fixed inset-0 z-[1500] grid place-items-center px-4">
        <div className="relative w-full max-w-[440px] rounded-[28px]">
          <GlassLayer variant="glass-pop" radius={28} />
          <div className="relative z-10 px-7 pt-8 pb-7" role="region" aria-label="Authorize an app">
            <div className="flex justify-center">{mark}</div>
            {(state.s === "loading" || phase === "loading" || phase === "guest") && (
              <p role="status" className="mt-5 text-center text-[13.5px] text-fg-2">
                {phase === "guest" ? "Taking you to sign in" : "Loading the request"}
              </p>
            )}
            {state.s === "error" && (
              <div className="mt-5 text-center">
                <h1 className="text-[20px] font-semibold tracking-[-0.02em]">Cannot continue</h1>
                <p role="alert" className="mt-2 text-[13.5px] text-fg-2">{state.message}</p>
              </div>
            )}
            {state.s === "redirecting" && (
              <p role="status" className="mt-5 text-center text-[13.5px] text-fg-2">{state.denied ? "Denied. Returning to the app" : "Allowed. Returning to the app"}</p>
            )}
            {req && (
              <>
                <h1 className="mt-4 text-center text-[21px] leading-tight font-semibold tracking-[-0.02em]">
                  Allow {req.client_name || "this app"} to use Lumia?
                </h1>
                <p className="mt-1.5 text-center text-[13px] text-fg-2">
                  Signed in as {user?.email}. You will be sent back to <b className="text-fg-1">{req.redirect_host}</b>.
                </p>
                <fieldset className="mt-5 space-y-2">
                  <legend className="mb-1 text-[12px] font-semibold text-fg-2">It will be able to</legend>
                  {req.scopes.map((sc) => {
                    const scope = sc as ServerScope;
                    const required = scope === "read" && granted.includes("write");
                    return (
                      <label key={sc} className="flex cursor-pointer items-start gap-3 rounded-[12px] bg-[var(--glass-control)] px-3 py-2.5 text-[13.5px]">
                        <input
                          type="checkbox"
                          className="mt-0.5 size-4 accent-[var(--accent)]"
                          checked={granted.includes(scope)}
                          disabled={required || busy}
                          onChange={(e) => setGranted(toggleScope(granted, scope, e.target.checked))}
                        />
                        <span>{scopeLabel(sc, req.descriptions)}</span>
                      </label>
                    );
                  })}
                </fieldset>
                <p className="mt-3 text-[12px] text-fg-2">You can revoke access any time in Settings, Lumia everywhere.</p>
                <div className="mt-5 flex gap-2.5">
                  <button
                    type="button"
                    onClick={() => void decide("deny")}
                    disabled={busy}
                    className="h-10 flex-1 rounded-full bg-[var(--glass-control)] text-[14px] font-medium hover:bg-[var(--glass-selected)] disabled:opacity-50"
                  >
                    Deny
                  </button>
                  <button
                    type="button"
                    onClick={() => void decide("allow")}
                    disabled={busy || granted.length === 0}
                    className="h-10 flex-1 rounded-full bg-[var(--accent)] text-[14px] font-semibold text-[var(--on-accent)] disabled:opacity-50"
                  >
                    Allow
                  </button>
                </div>
              </>
            )}
          </div>
        </div>
      </div>
    </main>
  );
}

export default function ConsentPage() {
  return (
    <Suspense fallback={<div className="fixed inset-0 bg-[#07090e]" role="status" aria-label="Loading Lumia" />}>
      <Consent />
    </Suspense>
  );
}
