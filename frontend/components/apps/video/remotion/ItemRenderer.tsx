import { AbsoluteFill, Audio, Img, OffthreadVideo, interpolate, spring, useCurrentFrame, useVideoConfig } from "remotion";
import type { Item, Transition } from "../../../../lib/video/types";
import { useMemo } from "react";
import { MotionItem as MotionLayer } from "../../../../lib/video/motion-engine";
import { CaptionRenderer } from "./CaptionRenderer";
import { resolveSrc } from "./resolveSrc";

interface Props {
  item: Item;
  assetBase?: string;
  assetUrls?: Record<string, string>;
}

const clamp = { extrapolateLeft: "clamp", extrapolateRight: "clamp" } as const;

/** Visual effect of the in/out transitions at `frame`. `tx` is a percentage of the canvas width. */
function transitionState(frame: number, duration: number, tin?: Transition | null, tout?: Transition | null) {
  let opacity = 1;
  let tx = 0;
  let scale = 1;
  let clip: string | undefined;
  if (tin) {
    const p = interpolate(frame, [0, Math.max(1, tin.durationInFrames)], [0, 1], clamp);
    if (tin.type === "fade") opacity *= p;
    if (tin.type === "slide") tx += (1 - p) * -100;
    if (tin.type === "zoom") {
      scale *= 0.8 + 0.2 * p;
      opacity *= p;
    }
    if (tin.type === "wipe") clip = `inset(0 ${(1 - p) * 100}% 0 0)`;
  }
  if (tout) {
    const start = duration - Math.max(1, tout.durationInFrames);
    const p = interpolate(frame, [start, Math.max(duration, start + 1)], [0, 1], clamp);
    if (tout.type === "fade") opacity *= 1 - p;
    if (tout.type === "slide") tx += p * 100;
    if (tout.type === "zoom") {
      scale *= 1 + 0.2 * p;
      opacity *= 1 - p;
    }
    if (tout.type === "wipe") clip = `inset(0 0 0 ${p * 100}%)`;
  }
  return { opacity, tx, scale, clip };
}

/** Motion graphics: evaluated per frame by the shared engine (same code the render service uses). */
const MotionClip: React.FC<{ item: Extract<Item, { type: "motion" }> }> = ({ item }) => {
  const data = useMemo(() => ({ motion: item.motion, templateId: item.templateId, params: item.params ?? undefined }), [item.motion, item.templateId, item.params]);
  return <MotionLayer item={data} />;
};

export const ItemRenderer: React.FC<Props> = ({ item, assetBase, assetUrls }) => {
  const frame = useCurrentFrame(); // relative to the Sequence
  const { fps, width } = useVideoConfig();
  const tr = transitionState(frame, item.durationInFrames, item.transitionIn, item.transitionOut);
  const wrap: React.CSSProperties = {
    opacity: tr.opacity,
    transform: `translateX(${(tr.tx / 100) * width}px) scale(${tr.scale})`,
    clipPath: tr.clip,
  };

  switch (item.type) {
    case "video":
      return (
        <AbsoluteFill style={wrap}>
          <AbsoluteFill style={{ opacity: item.opacity }}>
            <OffthreadVideo
              src={resolveSrc(item.src, assetBase, assetUrls)}
              trimBefore={item.trimStart}
              trimAfter={item.trimEnd ?? undefined}
              playbackRate={item.playbackRate}
              volume={item.volume}
              style={{
                width: "100%",
                height: "100%",
                objectFit: item.fit,
                transform: `translate(${item.x}px, ${item.y}px) scale(${item.scale})`,
              }}
            />
          </AbsoluteFill>
        </AbsoluteFill>
      );

    case "audio": {
      const fi = item.fadeInFrames ?? 0;
      const fo = item.fadeOutFrames ?? 0;
      const d = item.durationInFrames;
      return (
        <Audio
          src={resolveSrc(item.src, assetBase, assetUrls)}
          trimBefore={item.trimStart}
          volume={(f) =>
            item.volume *
            interpolate(f, [0, fi + 0.001, Math.max(d - fo, fi + 0.002), Math.max(d, fi + 0.003)], [fi ? 0 : 1, 1, 1, fo ? 0 : 1], clamp)
          }
        />
      );
    }

    case "image": {
      const zoom = item.kenBurns ? interpolate(frame, [0, Math.max(1, item.durationInFrames)], [1, 1.15], clamp) : 1;
      return (
        <AbsoluteFill style={wrap}>
          <Img
            src={resolveSrc(item.src, assetBase, assetUrls)}
            style={{
              width: "100%",
              height: "100%",
              objectFit: item.fit,
              transform: `translate(${item.x}px, ${item.y}px) scale(${item.scale * zoom})`,
            }}
          />
        </AbsoluteFill>
      );
    }

    case "text": {
      const pop = spring({ frame, fps, config: { damping: 12 } });
      const slide = interpolate(frame, [0, 15], [40, 0], clamp);
      const chars =
        item.animation === "typewriter"
          ? Math.floor(interpolate(frame, [0, Math.max(1, item.durationInFrames * 0.6)], [0, item.text.length], clamp))
          : item.text.length;
      const anim = item.animation === "pop" ? `scale(${pop})` : item.animation === "slide-up" ? `translateY(${slide}px)` : "";
      return (
        <AbsoluteFill style={{ ...wrap, justifyContent: "center", alignItems: "center" }}>
          <div
            style={{
              position: "absolute",
              left: "50%",
              top: "50%",
              width: "90%",
              transform: `translate(calc(-50% + ${item.x}px), calc(-50% + ${item.y}px)) ${anim}`,
              fontFamily: item.fontFamily,
              fontSize: item.fontSize,
              color: item.color,
              textAlign: item.align,
              fontWeight: 700,
              whiteSpace: "pre-wrap",
              opacity: item.animation === "fade" ? interpolate(frame, [0, 15], [0, 1], clamp) : 1,
            }}
          >
            {item.text.slice(0, chars)}
          </div>
        </AbsoluteFill>
      );
    }

    case "caption":
      return (
        <AbsoluteFill style={wrap}>
          <CaptionRenderer item={item} />
        </AbsoluteFill>
      );

    case "motion":
      return (
        <AbsoluteFill style={wrap}>
          <MotionClip item={item} />
        </AbsoluteFill>
      );

    case "shape":
      return (
        <AbsoluteFill style={wrap}>
          <div
            style={{
              position: "absolute",
              left: item.x,
              top: item.y,
              width: item.width,
              height: item.height,
              background: item.fill,
              borderRadius: item.shape === "circle" ? "50%" : 0,
            }}
          />
        </AbsoluteFill>
      );
  }
};
