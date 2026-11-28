import type {
  AudioItem,
  CaptionItem,
  Item,
  ItemType,
  PatchOp,
  ShapeItem,
  TextItem,
  Timeline,
  Track,
  VideoItem,
  ImageItem,
} from "./types";

/* Pure timeline operations. Local edits and backend patches both end up here, so every change is a
   new immutable Timeline that the store can push onto its undo stack as a single step. */

export function newId(prefix = "i"): string {
  return `${prefix}_${crypto.randomUUID().replace(/-/g, "").slice(0, 8)}`;
}

export function recomputeDuration(tl: Timeline): Timeline {
  let end = 0;
  for (const t of tl.tracks) for (const it of t.items) end = Math.max(end, it.from + it.durationInFrames);
  return { ...tl, durationInFrames: Math.max(1, end) };
}

export function findItem(tl: Timeline, id: string): { track: Track; item: Item } | null {
  for (const track of tl.tracks) {
    const item = track.items.find((i) => i.id === id);
    if (item) return { track, item };
  }
  return null;
}

function sortItems(t: Track): Track {
  return { ...t, items: [...t.items].sort((a, b) => a.from - b.from) };
}

function mapTracks(tl: Timeline, fn: (t: Track) => Track): Timeline {
  return { ...tl, tracks: tl.tracks.map(fn) };
}

/** Apply backend patch ops (add / update / remove / add_track / canvas). Unknown ids are skipped. */
export function applyPatchOps(tl: Timeline, ops: PatchOp[]): Timeline {
  let out = tl;
  for (const op of ops) {
    switch (op.op) {
      case "add_track": {
        const tracks = [...out.tracks];
        const idx = typeof op.index === "number" ? Math.min(op.index, tracks.length) : tracks.length;
        tracks.splice(idx, 0, op.track);
        out = { ...out, tracks };
        break;
      }
      case "add":
        out = mapTracks(out, (t) => (t.id === op.track_id ? sortItems({ ...t, items: [...t.items, op.item] }) : t));
        break;
      case "update":
        out = mapTracks(out, (t) =>
          t.items.some((i) => i.id === op.item_id)
            ? sortItems({ ...t, items: t.items.map((i) => (i.id === op.item_id ? op.item : i)) })
            : t,
        );
        break;
      case "remove":
        out = mapTracks(out, (t) => ({ ...t, items: t.items.filter((i) => i.id !== op.item_id) }));
        break;
      case "canvas":
        out = { ...out, width: op.width, height: op.height, fps: op.fps, background: op.background };
        break;
    }
  }
  return recomputeDuration(out);
}

export function updateItem(tl: Timeline, id: string, patch: Partial<Item>): Timeline {
  return recomputeDuration(
    mapTracks(tl, (t) =>
      t.items.some((i) => i.id === id)
        ? sortItems({ ...t, items: t.items.map((i) => (i.id === id ? ({ ...i, ...patch } as Item) : i)) })
        : t,
    ),
  );
}

function overlaps(t: Track, from: number, dur: number, ignoreId?: string): boolean {
  return t.items.some((o) => o.id !== ignoreId && o.from < from + dur && from < o.from + o.durationInFrames);
}

export function addTrack(tl: Timeline, kind: ItemType): { tl: Timeline; track: Track } {
  const count = tl.tracks.filter((t) => t.kind === kind).length + 1;
  const track: Track = {
    id: newId("t"),
    kind,
    name: `${kind[0].toUpperCase()}${kind.slice(1)} ${count}`,
    muted: false,
    locked: false,
    items: [],
  };
  // Text and captions sit above everything, like the backend.
  const tracks = kind === "text" || kind === "caption" ? [track, ...tl.tracks] : [...tl.tracks, track];
  return { tl: { ...tl, tracks }, track };
}

/** Add an item to the given track, or to the first free track of its kind (creating one when needed). */
export function addItem(tl: Timeline, item: Item, trackId?: string): { tl: Timeline; trackId: string } {
  let out = tl;
  let target = trackId ? out.tracks.find((t) => t.id === trackId && t.kind === item.type) : undefined;
  target ??= out.tracks.find((t) => t.kind === item.type && !t.locked && !overlaps(t, item.from, item.durationInFrames));
  if (!target) {
    const made = addTrack(out, item.type);
    out = made.tl;
    target = made.track;
  }
  const id = target.id;
  out = mapTracks(out, (t) => (t.id === id ? sortItems({ ...t, items: [...t.items, item] }) : t));
  return { tl: recomputeDuration(out), trackId: id };
}

export function removeItem(tl: Timeline, id: string, ripple = false): Timeline {
  const found = findItem(tl, id);
  if (!found) return tl;
  const { from, durationInFrames } = found.item;
  return recomputeDuration(
    mapTracks(tl, (t) => {
      if (t.id !== found.track.id) return t;
      const items = t.items
        .filter((i) => i.id !== id)
        .map((i) => (ripple && i.from >= from + durationInFrames ? { ...i, from: i.from - durationInFrames } : i));
      return { ...t, items };
    }),
  );
}

/** Split at an absolute frame; the right half gets a new id. Returns the new item id (or null). */
export function splitItem(tl: Timeline, id: string, at: number): { tl: Timeline; rightId: string | null } {
  const found = findItem(tl, id);
  if (!found) return { tl, rightId: null };
  const it = found.item;
  if (!(it.from < at && at < it.from + it.durationInFrames)) return { tl, rightId: null };
  const offset = at - it.from;
  const rate = it.type === "video" ? it.playbackRate : 1;
  const consumed = Math.round(offset * rate);
  const rightId = newId();
  const left: Item = { ...it, durationInFrames: offset, transitionOut: null } as Item;
  const right: Item = { ...it, id: rightId, from: at, durationInFrames: it.durationInFrames - offset, transitionIn: null } as Item;
  if (left.type === "video" && right.type === "video") {
    left.trimEnd = left.trimStart + consumed;
    right.trimStart = left.trimStart + consumed;
  } else if (left.type === "audio" && right.type === "audio") {
    right.trimStart = left.trimStart + consumed;
  }
  const next = mapTracks(tl, (t) =>
    t.id === found.track.id ? sortItems({ ...t, items: [...t.items.map((i) => (i.id === id ? left : i)), right] }) : t,
  );
  return { tl: recomputeDuration(next), rightId };
}

/** Trim the clip's visible range edges (absolute frames). Source in-point shifts for media. */
export function trimItem(tl: Timeline, id: string, newStart: number, newEnd: number): Timeline {
  const found = findItem(tl, id);
  if (!found) return tl;
  const it = found.item;
  if (newEnd <= newStart) return tl;
  const rate = it.type === "video" ? it.playbackRate : 1;
  const patch: Partial<Item> = { from: newStart, durationInFrames: newEnd - newStart };
  if (it.type === "video") {
    const trimStart = Math.max(0, it.trimStart + Math.round((newStart - it.from) * rate));
    Object.assign(patch, { trimStart, trimEnd: trimStart + Math.round((newEnd - newStart) * rate) });
  } else if (it.type === "audio") {
    Object.assign(patch, { trimStart: Math.max(0, it.trimStart + Math.round((newStart - it.from) * rate)) });
  }
  return updateItem(tl, id, patch);
}

export function moveItem(tl: Timeline, id: string, from: number, trackId?: string): Timeline {
  const found = findItem(tl, id);
  if (!found) return tl;
  const start = Math.max(0, Math.round(from));
  if (trackId && trackId !== found.track.id) {
    const dest = tl.tracks.find((t) => t.id === trackId);
    if (!dest || dest.kind !== found.item.type || dest.locked) return updateItem(tl, id, { from: start });
    const moved = { ...found.item, from: start } as Item;
    const next = mapTracks(tl, (t) => {
      if (t.id === found.track.id) return { ...t, items: t.items.filter((i) => i.id !== id) };
      if (t.id === trackId) return sortItems({ ...t, items: [...t.items, moved] });
      return t;
    });
    return recomputeDuration(next);
  }
  return updateItem(tl, id, { from: start });
}

export function duplicateItem(tl: Timeline, id: string): { tl: Timeline; newId: string | null } {
  const found = findItem(tl, id);
  if (!found) return { tl, newId: null };
  const copyId = newId();
  const copy = { ...found.item, id: copyId, from: found.item.from + found.item.durationInFrames } as Item;
  const res = addItem(tl, copy, found.track.id);
  return { tl: res.tl, newId: copyId };
}

export function toggleTrack(tl: Timeline, trackId: string, key: "muted" | "locked"): Timeline {
  return mapTracks(tl, (t) => (t.id === trackId ? { ...t, [key]: !t[key] } : t));
}

export function setCanvas(tl: Timeline, width: number, height: number, fps?: number): Timeline {
  return { ...tl, width, height, fps: fps ?? tl.fps };
}

/* ── item factories ───────────────────────────────────────────────────────── */

export function makeVideo(src: string, from: number, dur: number): VideoItem {
  return {
    id: newId(), type: "video", src, from, durationInFrames: dur, trimStart: 0, trimEnd: dur,
    playbackRate: 1, volume: 1, opacity: 1, fit: "cover", x: 0, y: 0, scale: 1,
  };
}
export function makeAudio(src: string, from: number, dur: number): AudioItem {
  return { id: newId(), type: "audio", src, from, durationInFrames: dur, trimStart: 0, volume: 1 };
}
export function makeImage(src: string, from: number, dur: number): ImageItem {
  return { id: newId(), type: "image", src, from, durationInFrames: dur, fit: "cover", x: 0, y: 0, scale: 1, kenBurns: false };
}
export function makeText(text: string, from: number, dur: number, fontSize = 96): TextItem {
  return {
    id: newId(), type: "text", text, from, durationInFrames: dur, fontFamily: "Inter, sans-serif",
    fontSize, color: "#ffffff", x: 0, y: 0, align: "center", animation: "fade",
  };
}
export function makeShape(from: number, dur: number): ShapeItem {
  return { id: newId(), type: "shape", shape: "rect", fill: "#ffffff", from, durationInFrames: dur, x: 100, y: 100, width: 400, height: 240 };
}
export function makeCaption(captions: CaptionItem["captions"], from: number, dur: number): CaptionItem {
  return {
    id: newId(), type: "caption", from, durationInFrames: dur, captions,
    style: { fontSize: 64, color: "#ffffff", activeColor: "#ffd60a", groupMs: 1200 },
  };
}
