import type { MotionSpec, TemplateParams } from "./motion-engine";

/* Timeline document: mirrors backend/runtime/timeline.py field for field (docs/prd2.md §5.3).
   This file is type-only so the Remotion composition and the render-service can import it. */

export type TransitionType = "fade" | "slide" | "wipe" | "zoom";

export interface Transition {
  type: TransitionType;
  durationInFrames: number;
}

export interface Caption {
  text: string;
  startMs: number;
  endMs: number;
  timestampMs?: number | null;
  confidence?: number | null;
}

export interface CaptionStyle {
  fontSize: number;
  color: string;
  activeColor: string;
  groupMs: number;
}

interface Base {
  id: string;
  /** Start frame on the timeline. */
  from: number;
  durationInFrames: number;
  transitionIn?: Transition | null;
  transitionOut?: Transition | null;
}

export type Fit = "cover" | "contain";
export type TextAnimation = "none" | "fade" | "slide-up" | "pop" | "typewriter";
export type Align = "left" | "center" | "right";

export interface VideoItem extends Base {
  type: "video";
  src: string;
  trimStart: number;
  trimEnd?: number | null;
  playbackRate: number;
  volume: number;
  opacity: number;
  fit: Fit;
  x: number;
  y: number;
  scale: number;
}

export interface AudioItem extends Base {
  type: "audio";
  src: string;
  trimStart: number;
  volume: number;
  fadeInFrames?: number | null;
  fadeOutFrames?: number | null;
}

export interface ImageItem extends Base {
  type: "image";
  src: string;
  fit: Fit;
  x: number;
  y: number;
  scale: number;
  kenBurns: boolean;
}

export interface TextItem extends Base {
  type: "text";
  text: string;
  fontFamily: string;
  fontSize: number;
  color: string;
  x: number;
  y: number;
  align: Align;
  animation: TextAnimation;
}

export interface CaptionItem extends Base {
  type: "caption";
  captions: Caption[];
  style: CaptionStyle;
}

export interface ShapeItem extends Base {
  type: "shape";
  shape: "rect" | "circle";
  fill: string;
  x: number;
  y: number;
  width: number;
  height: number;
}

/** Motion graphics: a MotionSpec (components with keyframes/effects) or a template reference, evaluated per frame. */
export interface MotionItem extends Base {
  type: "motion";
  motion: MotionSpec;
  templateId?: string | null;
  params?: TemplateParams | null;
}

export type Item = VideoItem | AudioItem | ImageItem | TextItem | CaptionItem | ShapeItem | MotionItem;
export type ItemType = Item["type"];
export type TrackKind = ItemType;

export interface Track {
  id: string;
  kind: TrackKind;
  name: string;
  muted: boolean;
  locked: boolean;
  items: Item[];
}

export interface Timeline {
  version: 1;
  fps: number;
  width: number;
  height: number;
  durationInFrames: number;
  background: string;
  tracks: Track[];
}

/** Props of the Remotion composition. */
export type TimelineCompositionProps = {
  timeline: Timeline;
  /** Backend origin used to resolve `asset:<id>` when `assetUrls` has no entry. */
  assetBase?: string;
  /** Signed URLs per asset id (browser preview). In a server render `src` is already absolute. */
  assetUrls?: Record<string, string>;
};

/** Patch ops returned by the backend (timeline_patch events). */
export type PatchOp =
  | { op: "add"; track_id: string; item: Item }
  | { op: "update"; item_id: string; item: Item }
  | { op: "remove"; item_id: string }
  | { op: "add_track"; track: Track; index?: number }
  | { op: "canvas"; width: number; height: number; fps: number; background: string };

export interface VideoProject {
  id: string;
  name: string;
  timeline: Timeline;
  updated_at?: number;
  created_at?: number;
}

export interface MediaAsset {
  id: string;
  filename: string;
  kind: "video" | "audio" | "image" | "file";
  content_type: string;
  size: number;
  url: string;
  meta?: Record<string, unknown>;
}

export interface RenderJob {
  id: string;
  status: "queued" | "rendering" | "done" | "error";
  progress: number;
  format: string;
  error?: string;
  download_url?: string | null;
}
