"use client";

import Image from "next/image";
import { useEffect, useState } from "react";

interface Mark {
  name: string;
  url: string;
}
const DEFAULTS: Mark[] = [
  { name: "Wikipedia", url: "https://en.wikipedia.org/" },
  { name: "MDN Web Docs", url: "https://developer.mozilla.org/" },
  { name: "OpenStreetMap", url: "https://www.openstreetmap.org/" },
  { name: "Hacker News", url: "https://news.ycombinator.com/" },
  { name: "Internet Archive", url: "https://archive.org/" },
];
const KEY = "lumia.browser.bookmarks";
const ASK = ["Summarize the top Hacker News stories", "Find the pricing page for Vercel", "What changed in the latest React release?"];

function load(): Mark[] {
  try {
    const raw = window.localStorage.getItem(KEY);
    const v = raw ? (JSON.parse(raw) as Mark[]) : null;
    return Array.isArray(v) && v.length ? v.filter((m) => m && typeof m.url === "string" && typeof m.name === "string") : DEFAULTS;
  } catch {
    return DEFAULTS;
  }
}

export default function StartPage({ onOpen, onAsk }: { onOpen: (url: string) => void; onAsk: (q: string) => void }) {
  const [marks, setMarks] = useState<Mark[]>(DEFAULTS);
  useEffect(() => {
    const raf = requestAnimationFrame(() => setMarks(load()));
    return () => cancelAnimationFrame(raf);
  }, []);

  return (
    <div className="mx-auto flex h-full max-w-[640px] flex-col items-center justify-center overflow-y-auto px-6 py-8 text-center">
      <Image src="/brand/lumia-mark-128.png" alt="" width={128} height={100} className="mark h-10 w-auto opacity-90" />
      <h2 className="mt-5 text-[24px] leading-tight font-semibold tracking-[-0.02em]">Where to?</h2>
      <p className="mt-1.5 text-[13.5px] text-fg-2">Type an address above, or ask the browser agent anything.</p>
      <ul className="mt-6 flex flex-wrap justify-center gap-2.5">
        {marks.map((m) => (
          <li key={m.url}>
            <button onClick={() => onOpen(m.url)} className="control rounded-full px-4 py-2 text-[13px] font-medium">
              {m.name}
            </button>
          </li>
        ))}
      </ul>
      <div className="mt-8 w-full text-left">
        <h3 className="mb-2 px-1 text-[12px] font-semibold tracking-wide text-fg-2 uppercase">Ask the agent</h3>
        <ul className="grid gap-1.5">
          {ASK.map((q) => (
            <li key={q}>
              <button onClick={() => onAsk(q)} className="w-full rounded-[12px] px-3 py-2 text-left text-[13.5px] hover:bg-[var(--glass-control)]">
                {q}
              </button>
            </li>
          ))}
        </ul>
      </div>
    </div>
  );
}
