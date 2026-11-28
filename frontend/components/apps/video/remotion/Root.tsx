import { Composition } from "remotion";
import type { Timeline, TimelineCompositionProps } from "../../../../lib/video/types";
import { TimelineComposition } from "./TimelineComposition";

const defaultTimeline: Timeline = {
  version: 1,
  fps: 30,
  width: 1920,
  height: 1080,
  durationInFrames: 150,
  background: "#000000",
  tracks: [],
};

const defaultProps: TimelineCompositionProps = { timeline: defaultTimeline };

/** Root for the render-service bundle: `registerRoot(RemotionRoot)` (see ./index.ts). */
export const RemotionRoot: React.FC = () => (
  <Composition
    id="Timeline"
    component={TimelineComposition}
    durationInFrames={defaultTimeline.durationInFrames}
    fps={defaultTimeline.fps}
    width={defaultTimeline.width}
    height={defaultTimeline.height}
    defaultProps={defaultProps}
    calculateMetadata={({ props }) => ({
      durationInFrames: Math.max(1, props.timeline.durationInFrames),
      fps: props.timeline.fps,
      width: props.timeline.width,
      height: props.timeline.height,
    })}
  />
);
