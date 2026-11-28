"use client";

import { motion, useReducedMotion } from "motion/react";
import Image from "next/image";
import { useEffect } from "react";

/* The first thing Lumia does: the ring ignites, a thin line fills, then the screen hands off.
   Ten seconds of waiting is the opposite of premium, so it is ~1.8s and any key or click skips it. */

const DURATION = 1800;

export default function BootScreen({ onDone }: { onDone: () => void }) {
  const reduce = useReducedMotion();
  const total = reduce ? 350 : DURATION;

  useEffect(() => {
    const t = window.setTimeout(onDone, total);
    const skip = () => onDone();
    window.addEventListener("keydown", skip);
    window.addEventListener("pointerdown", skip);
    return () => {
      window.clearTimeout(t);
      window.removeEventListener("keydown", skip);
      window.removeEventListener("pointerdown", skip);
    };
  }, [onDone, total]);

  return (
    <motion.div
      role="status"
      aria-label="Starting Lumia"
      className="fixed inset-0 z-[3000] grid place-items-center bg-[var(--boot-bg,#07080a)]"
      initial={{ opacity: 1 }}
      exit={{ opacity: 0, transition: { duration: 0.35, ease: [0.4, 0, 0.2, 1] } }}
    >
      <div className="flex flex-col items-center">
        <motion.div
          initial={{ opacity: 0, scale: 0.92, filter: "brightness(0.4)" }}
          animate={{ opacity: 1, scale: 1, filter: "brightness(1)" }}
          transition={{ duration: reduce ? 0.2 : 0.9, ease: [0.16, 1, 0.3, 1] }}
        >
          <Image src="/brand/lumia-mark-128.png" alt="" width={128} height={100} priority className="mark h-[72px] w-auto" />
        </motion.div>
        <div className="mt-10 h-[3px] w-40 overflow-hidden rounded-full bg-[color-mix(in_oklch,white_14%,transparent)]">
          <motion.div
            className="h-full rounded-full bg-[var(--accent)]"
            initial={{ width: "0%" }}
            animate={{ width: "100%" }}
            transition={{ duration: total / 1000 - 0.15, ease: [0.45, 0, 0.2, 1] }}
          />
        </div>
      </div>
    </motion.div>
  );
}
