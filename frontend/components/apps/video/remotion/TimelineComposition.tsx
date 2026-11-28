import { AbsoluteFill, Sequence } from "remotion";
import type { TimelineCompositionProps } from "../../../../lib/video/types";
import { ItemRenderer } from "./ItemRenderer";

/** One composition renders any Timeline: the single source of truth for preview and export. */
export const TimelineComposition: React.FC<TimelineCompositionProps> = ({ timeline, assetBase, assetUrls }) => (
  <AbsoluteFill style={{ backgroundColor: timeline.background }}>
    {timeline.tracks.map((track, trackIndex) =>
      track.muted
        ? null
        : track.items.map((item) => (
            <Sequence
              key={item.id}
              from={item.from}
              durationInFrames={Math.max(1, item.durationInFrames)}
              // earlier tracks sit on top, like most editors
              style={{ zIndex: timeline.tracks.length - trackIndex }}
              layout="absolute-fill"
            >
              <ItemRenderer item={item} assetBase={assetBase} assetUrls={assetUrls} />
            </Sequence>
          )),
    )}
  </AbsoluteFill>
);
