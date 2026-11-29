"use client";

import { Suspense, useEffect } from "react";
import { useRouter, useSearchParams } from "next/navigation";

/** The backend redirects unauthenticated OAuth users to `/login?next=...`; the sign-in screen lives at /auth. */
function Redirect() {
  const router = useRouter();
  const params = useSearchParams();
  useEffect(() => {
    const next = params.get("next");
    router.replace(next ? `/auth?next=${encodeURIComponent(next)}` : "/auth");
  }, [router, params]);
  return <div className="fixed inset-0 bg-[#07090e]" role="status" aria-label="Loading Lumia" />;
}

export default function LoginRedirect() {
  return (
    <Suspense fallback={<div className="fixed inset-0 bg-[#07090e]" />}>
      <Redirect />
    </Suspense>
  );
}
