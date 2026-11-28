"use client";

import { AnimatePresence } from "motion/react";
import Image from "next/image";
import { useCallback, useState } from "react";
import { useAuth } from "@/hooks/useAuth";
import BootScreen from "./boot/BootScreen";
import LoginScreen from "./auth/LoginScreen";
import Desktop from "./Desktop";
import SetupAssistant from "./setup/SetupAssistant";
import Wallpaper from "./Wallpaper";

/** Boot → splash while resuming → login for guests → Setup Assistant on first run → desktop. */
export default function AuthGate() {
  const { phase, user } = useAuth();
  const [booted, setBooted] = useState(false);
  const onBooted = useCallback(() => setBooted(true), []);

  const authed = phase === "authed";
  // `onboarded` is undefined for accounts created before the flag existed: those users have
  // already been using Lumia, so only an explicit false triggers the assistant.
  const needsSetup = authed && user?.onboarded === false;

  return (
    <>
      {authed && !needsSetup ? (
        <Desktop />
      ) : (
        <main className="fixed inset-0 overflow-hidden">
          <Wallpaper />
          {phase === "loading" ? (
            <div className="fixed inset-0 z-[1500] grid place-items-center" role="status" aria-label="Loading Lumia">
              <Image src="/brand/lumia-mark-128.png" alt="" width={128} height={100} priority className="mark h-12 w-auto animate-pulse opacity-80" />
            </div>
          ) : needsSetup ? (
            <SetupAssistant />
          ) : (
            <LoginScreen />
          )}
        </main>
      )}
      <AnimatePresence>{!booted && <BootScreen key="boot" onDone={onBooted} />}</AnimatePresence>
    </>
  );
}
