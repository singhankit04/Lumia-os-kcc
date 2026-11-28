import { createTikTokStyleCaptions } from "@remotion/captions";
import { AbsoluteFill, useCurrentFrame, useVideoConfig } from "remotion";
import type { CaptionItem } from "../../../../lib/video/types";

/** Word-by-word highlighted captions. */
export const CaptionRenderer: React.FC<{ item: CaptionItem }> = ({ item }) => {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();
  const ms = (frame / fps) * 1000;

  const { pages } = createTikTokStyleCaptions({
    captions: item.captions.map((c) => ({
      text: c.text,
      startMs: c.startMs,
      endMs: c.endMs,
      timestampMs: c.timestampMs ?? null,
      confidence: c.confidence ?? null,
    })),
    combineTokensWithinMilliseconds: item.style.groupMs || 1200,
  });
  const page = pages.find((p) => ms >= p.startMs && ms < p.startMs + p.durationMs);
  if (!page) return null;

  return (
    <AbsoluteFill style={{ justifyContent: "flex-end", alignItems: "center", paddingBottom: "8%" }}>
      <div
        style={{
          fontSize: item.style.fontSize,
          fontWeight: 800,
          textAlign: "center",
          maxWidth: "80%",
          fontFamily: "Inter, system-ui, sans-serif",
          textShadow: "0 2px 12px rgba(0,0,0,0.6)",
        }}
      >
        {page.tokens.map((t) => {
          const active = ms >= t.fromMs && ms < t.toMs;
          return (
            <span key={t.fromMs} style={{ color: active ? item.style.activeColor : item.style.color, whiteSpace: "pre" }}>
              {t.text}
            </span>
          );
        })}
      </div>
    </AbsoluteFill>
  );
};
