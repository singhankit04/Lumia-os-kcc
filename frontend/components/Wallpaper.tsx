"use client";

import Image from "next/image";
import { useOS } from "@/hooks/useOS";

/** The wallpaper is CSS-authored and anchored by the Lumia ring: glass visibly lenses it. */
export default function Wallpaper() {
  const { state } = useOS();
  return (
    <div data-desktop className="wp" data-wp={state.prefs.wallpaper}>
      <Image
        src="/brand/lumia-mark-1024.png"
        alt=""
        width={1024}
        height={798}
        priority
        sizes="74vmin"
        className="wp-ring"
        draggable={false}
      />
    </div>
  );
}
