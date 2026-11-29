"use client";

import { Suspense, useEffect } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import Link from "next/link";
import Image from "next/image";
import { useAuth } from "@/hooks/useAuth";
import { API_URL } from "@/lib/api";
import { safeNext } from "@/lib/lumiaMcp";
import LoginScreen from "@/components/auth/LoginScreen";
import Wallpaper from "@/components/Wallpaper";

function AuthContent() {
  const { phase } = useAuth();
  const router = useRouter();
  const searchParams = useSearchParams();
  const rawMode = searchParams.get("mode");
  const mode = rawMode === "signup" ? "signup" : "login";

  useEffect(() => {
    if (phase !== "authed") return;
    // `?next=` comes from the backend's /oauth/authorize (and the consent page): same-origin paths or the authorize URL only.
    const dest = safeNext(searchParams.get("next"), API_URL, window.location.origin);
    if (dest?.kind === "external") window.location.assign(dest.url);
    else router.replace(dest?.url ?? "/");
  }, [phase, router, searchParams]);

  if (phase === "loading") {
    return (
      <div className="fixed inset-0 z-[1500] grid place-items-center bg-[#07090e]" role="status" aria-label="Loading Lumia">
        <Image
          src="/brand/lumia-mark-128.png"
          alt=""
          width={128}
          height={100}
          priority
          className="mark h-12 w-auto animate-pulse opacity-80"
        />
      </div>
    );
  }

  return (
    <main className="fixed inset-0 overflow-hidden">
      <Wallpaper />
      <div className="absolute top-6 left-6 z-[1600]">
        <Link
          href="/landing"
          className="flex items-center gap-2 px-4 py-2 rounded-full bg-black/40 hover:bg-black/60 border border-white/10 backdrop-blur-xl text-xs font-medium text-white/80 hover:text-white transition-all shadow-lg"
        >
          <svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor">
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M10 19l-7-7m0 0l7-7m-7 7h18" />
          </svg>
          Back to website
        </Link>
      </div>
      <LoginScreen initialMode={mode} />
    </main>
  );
}

export default function AuthPage() {
  return (
    <Suspense
      fallback={
        <div className="fixed inset-0 z-[1500] grid place-items-center bg-[#07090e]" role="status">
          <Image
            src="/brand/lumia-mark-128.png"
            alt=""
            width={128}
            height={100}
            priority
            className="mark h-12 w-auto animate-pulse opacity-80"
          />
        </div>
      }
    >
      <AuthContent />
    </Suspense>
  );
}
