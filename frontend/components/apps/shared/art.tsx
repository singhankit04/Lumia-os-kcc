/* Empty-state art, one drawing per workspace. Line work in the app's own tone (`--ws-tone`), never filled washes. */

const common = {
  fill: "none",
  stroke: "currentColor",
  strokeWidth: 1.5,
  strokeLinecap: "round" as const,
  strokeLinejoin: "round" as const,
};

function Frame({ children, w = 200, h = 140 }: { children: React.ReactNode; w?: number; h?: number }) {
  return (
    <svg aria-hidden viewBox={`0 0 ${w} ${h}`} width={w} height={h} className="ws-art" style={{ color: "var(--ws-ink)" }}>
      {children}
    </svg>
  );
}

/** Ripples from a query point, three sources it lands on. */
export function ResearchArt() {
  return (
    <Frame>
      <g {...common} opacity=".35">
        <circle cx="100" cy="70" r="58" />
        <circle cx="100" cy="70" r="40" />
      </g>
      <g {...common}>
        <circle cx="100" cy="70" r="22" />
        <path d="m116 86 14 14" />
        <path d="M30 40h34M30 52h22" opacity=".6" />
        <path d="M150 28h26M158 40h18" opacity=".6" />
        <path d="M146 112h30M154 124h22" opacity=".6" />
      </g>
      <g className="ws-art-orbit" style={{ transformOrigin: "100px 70px" }}>
        <circle cx="100" cy="12" r="3.5" fill="currentColor" />
      </g>
    </Frame>
  );
}

/** Axes with bars and a trend line. */
export function DataArt() {
  const bars = [34, 52, 44, 68, 60, 86];
  return (
    <Frame>
      <g {...common} opacity=".5">
        <path d="M28 20v100h156" />
      </g>
      <g {...common}>
        {bars.map((v, i) => (
          <rect key={i} x={44 + i * 24} y={120 - v} width="14" height={v} rx="3" opacity={0.35 + i * 0.1} />
        ))}
        <path d="M51 78 75 60l24 12 24-24 24 8 24-30" className="ws-art-draw" />
      </g>
    </Frame>
  );
}

/** A stack of frames, like a contact sheet being dealt. */
export function DesignerArt() {
  return (
    <Frame>
      <g {...common}>
        <rect x="38" y="30" width="90" height="82" rx="10" opacity=".35" transform="rotate(-8 83 71)" />
        <rect x="72" y="26" width="90" height="82" rx="10" opacity=".6" transform="rotate(6 117 67)" />
        <g className="ws-art-float">
          <rect x="54" y="22" width="92" height="88" rx="12" />
          <circle cx="82" cy="50" r="7" />
          <path d="m60 100 24-26 16 16 12-12 24 22" />
        </g>
      </g>
    </Frame>
  );
}

/** A plan that fans out to hands-off steps. */
export function CrewArt() {
  return (
    <Frame>
      <g {...common}>
        <rect x="20" y="52" width="40" height="36" rx="10" />
        <path d="M60 70h22" opacity=".6" />
        <rect x="82" y="22" width="40" height="30" rx="9" opacity=".7" />
        <rect x="82" y="88" width="40" height="30" rx="9" opacity=".7" />
        <path d="M82 70 70 70M70 70V37h12M70 70v33h12" opacity=".6" />
        <path d="M122 37h22M122 103h22" opacity=".6" />
        <rect className="ws-art-pulse" x="144" y="52" width="36" height="36" rx="10" />
        <path d="M144 70h0M150 70l6 6 10-12" />
      </g>
    </Frame>
  );
}

/** A scaffold becoming a window: brackets and a spark. */
export function CreateArt() {
  return (
    <Frame>
      <g {...common}>
        <rect x="30" y="24" width="140" height="92" rx="12" opacity=".4" />
        <path d="M30 46h140" opacity=".4" />
        <path d="m78 68-18 16 18 16M122 68l18 16-18 16" />
        <path d="m108 62-16 44" opacity=".8" />
      </g>
      <g className="ws-art-spark" fill="currentColor" style={{ transformOrigin: "160px 24px" }}>
        <path d="M160 10l3 9 9 3-9 3-3 9-3-9-9-3 9-3z" />
      </g>
    </Frame>
  );
}
