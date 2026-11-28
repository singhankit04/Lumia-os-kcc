"use client";

import { useEffect } from "react";
import { useRouter } from "next/navigation";
import Image from "next/image";
import AuthGate from "@/components/AuthGate";
import { useAuth } from "@/hooks/useAuth";

export default function Home() {
  const { phase } = useAuth();
  const router = useRouter();

  useEffect(() => {
    if (phase === "guest") {
      router.replace("/landing");
    }
  }, [phase, router]);

  if (phase === "loading" || phase === "guest") {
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

  return <AuthGate />;
}
