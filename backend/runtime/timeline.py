"""Timeline document model + pure edit operations for the Remotion-based video editor.

The JSON produced by ``Timeline.to_dict()`` is exactly what the Remotion ``TimelineComposition``
receives as ``inputProps.timeline`` (field names mirror docs/prd2.md §5.3). Every edit operation
mutates the model and returns a list of patch ops the frontend can apply as one undo step.
"""
from __future__ import annotations

import uuid
from typing import Annotated, Any, Dict, List, Literal, Optional, Tuple, Union

from pydantic import BaseModel, ConfigDict, Field, TypeAdapter


class TimelineError(ValueError):
    """Invalid edit (unknown item, out-of-range frame, wrong track kind...)."""


def _id(prefix: str = "i") -> str:
    return f"{prefix}_{uuid.uuid4().hex[:8]}"


class Transition(BaseModel):
    type: Literal["fade", "slide", "wipe", "zoom"] = "fade"
    durationInFrames: int = Field(default=15, ge=1)


class Caption(BaseModel):
    text: str
    startMs: float
    endMs: float
    timestampMs: Optional[float] = None
    confidence: Optional[float] = None


class CaptionStyle(BaseModel):
    fontSize: int = 64
    color: str = "#ffffff"
    activeColor: str = "#ffd60a"
    groupMs: int = 1200


class _Base(BaseModel):
    model_config = ConfigDict(populate_by_name=True)
    id: str = Field(default_factory=_id)
    from_: int = Field(default=0, ge=0, alias="from")
    durationInFrames: int = Field(default=30, ge=1)
    transitionIn: Optional[Transition] = None
    transitionOut: Optional[Transition] = None


class VideoItem(_Base):
    type: Literal["video"] = "video"
    src: str
    trimStart: int = Field(default=0, ge=0)
    trimEnd: Optional[int] = None
    playbackRate: float = Field(default=1.0, gt=0, le=16)
    volume: float = Field(default=1.0, ge=0, le=4)
    opacity: float = Field(default=1.0, ge=0, le=1)
    fit: Literal["cover", "contain"] = "cover"
    x: float = 0
    y: float = 0
    scale: float = Field(default=1.0, gt=0)


class AudioItem(_Base):
    type: Literal["audio"] = "audio"
    src: str
    trimStart: int = Field(default=0, ge=0)
    volume: float = Field(default=1.0, ge=0, le=4)
    fadeInFrames: Optional[int] = Field(default=None, ge=0)
    fadeOutFrames: Optional[int] = Field(default=None, ge=0)


class ImageItem(_Base):
    type: Literal["image"] = "image"
    src: str
    fit: Literal["cover", "contain"] = "cover"
    x: float = 0
    y: float = 0
    scale: float = Field(default=1.0, gt=0)
    kenBurns: bool = False


class TextItem(_Base):
    type: Literal["text"] = "text"
    text: str
    fontFamily: str = "Inter, sans-serif"
    fontSize: int = Field(default=72, ge=1)
    color: str = "#ffffff"
    x: float = 0
    y: float = 0
    align: Literal["left", "center", "right"] = "center"
    animation: Literal["none", "fade", "slide-up", "pop", "typewriter"] = "none"


class CaptionItem(_Base):
    type: Literal["caption"] = "caption"
    captions: List[Caption] = Field(default_factory=list)
    style: CaptionStyle = Field(default_factory=CaptionStyle)


class ShapeItem(_Base):
    type: Literal["shape"] = "shape"
    shape: Literal["rect", "circle"] = "rect"
    fill: str = "#000000"
    x: float = 0
    y: float = 0
    width: float = 200
    height: float = 200


class MotionItem(_Base):
    """Motion graphics evaluated per frame by video/src/motion (MotionComponent[] + effects, or a template reference).

    ``motion`` is the MotionSpec: {"components": [...], "tokens": {...}, "artboard": {"width", "height"}}. Component
    internals (keyframes, easing, masks, parenting...) are validated by the TypeScript engine, not here.
    """

    type: Literal["motion"] = "motion"
    motion: Dict[str, Any] = Field(default_factory=lambda: {"components": []})
    templateId: Optional[str] = None
    params: Optional[Dict[str, Any]] = None


Item = Annotated[
    Union[VideoItem, AudioItem, ImageItem, TextItem, CaptionItem, ShapeItem, MotionItem], Field(discriminator="type")
]
_item_adapter: TypeAdapter = TypeAdapter(Item)

TrackKind = Literal["video", "audio", "image", "text", "caption", "shape", "motion"]


class Track(BaseModel):
    id: str = Field(default_factory=lambda: _id("t"))
    kind: TrackKind
    name: str = ""
    muted: bool = False
    locked: bool = False
    items: List[Item] = Field(default_factory=list)


ASPECTS: Dict[str, Tuple[int, int]] = {"16:9": (1920, 1080), "9:16": (1080, 1920), "1:1": (1080, 1080), "4:5": (1080, 1350)}


class Timeline(BaseModel):
    version: Literal[1] = 1
    fps: int = Field(default=30, ge=1, le=120)
    width: int = Field(default=1920, ge=16, le=7680)
    height: int = Field(default=1080, ge=16, le=7680)
    durationInFrames: int = Field(default=30, ge=1)
    background: str = "#000000"
    tracks: List[Track] = Field(default_factory=list)

    # ── (de)serialization ──────────────────────────────────────────────────
    @classmethod
    def from_dict(cls, data: dict) -> "Timeline":
        return cls.model_validate(data)

    def to_dict(self) -> dict:
        return self.model_dump(by_alias=True, mode="json")

    @staticmethod
    def item_to_dict(item: Any) -> dict:
        return item.model_dump(by_alias=True, mode="json")

    # ── lookup ─────────────────────────────────────────────────────────────
    def find(self, item_id: str) -> Tuple[Track, Any]:
        for t in self.tracks:
            for it in t.items:
                if it.id == item_id:
                    return t, it
        raise TimelineError(f"item '{item_id}' not found")

    def track(self, track_id: str) -> Track:
        for t in self.tracks:
            if t.id == track_id:
                return t
        raise TimelineError(f"track '{track_id}' not found")

    def recompute_duration(self) -> None:
        end = max((it.from_ + it.durationInFrames for t in self.tracks for it in t.items), default=0)
        self.durationInFrames = max(1, end)

    # ── operations (each returns patch ops) ────────────────────────────────
    def add_track(self, kind: str, name: str = "") -> Tuple[Track, List[dict]]:
        track = Track(kind=kind, name=name or f"{kind.title()} {sum(t.kind == kind for t in self.tracks) + 1}")
        self.tracks.insert(0 if kind in ("text", "caption") else len(self.tracks), track)
        return track, [{"op": "add_track", "track": track.model_dump(by_alias=True, mode="json"),
                        "index": self.tracks.index(track)}]

    def add_item(self, data: dict, track_id: Optional[str] = None) -> Tuple[Any, List[dict]]:
        item = _item_adapter.validate_python(data)
        ops: List[dict] = []
        if track_id:
            track = self.track(track_id)
            if track.kind != item.type:
                raise TimelineError(f"cannot put a {item.type} item on a {track.kind} track")
        else:
            track = next((t for t in self.tracks if t.kind == item.type and not self._overlaps(t, item)), None)
            if track is None:
                track, ops = self.add_track(item.type)
        track.items.append(item)
        track.items.sort(key=lambda i: i.from_)
        self.recompute_duration()
        ops.append({"op": "add", "track_id": track.id, "item": self.item_to_dict(item)})
        return item, ops

    @staticmethod
    def _overlaps(track: Track, item: Any) -> bool:
        return any(o.from_ < item.from_ + item.durationInFrames and item.from_ < o.from_ + o.durationInFrames
                   for o in track.items)

    def split(self, item_id: str, at_frame: int) -> Tuple[Any, List[dict]]:
        """Split at an absolute timeline frame. Returns (new_right_item, ops)."""
        track, item = self.find(item_id)
        if not (item.from_ < at_frame < item.from_ + item.durationInFrames):
            raise TimelineError(f"frame {at_frame} is not inside the item ({item.from_}-{item.from_ + item.durationInFrames})")
        offset = at_frame - item.from_
        right = item.model_copy(deep=True, update={"id": _id(), "from_": at_frame,
                                                   "durationInFrames": item.durationInFrames - offset,
                                                   "transitionIn": None})
        item.durationInFrames = offset
        item.transitionOut = None
        rate = getattr(item, "playbackRate", 1.0)
        if item.type in ("video", "audio"):
            consumed = round(offset * rate)
            if item.type == "video":
                item.trimEnd = item.trimStart + consumed
            right.trimStart = item.trimStart + consumed
        track.items.append(right)
        track.items.sort(key=lambda i: i.from_)
        return right, [{"op": "update", "item_id": item.id, "item": self.item_to_dict(item)},
                       {"op": "add", "track_id": track.id, "item": self.item_to_dict(right)}]

    def trim(self, item_id: str, new_start: int, new_end: int) -> List[dict]:
        """Set the clip's visible range in absolute timeline frames (must stay within the current range)."""
        _, item = self.find(item_id)
        old_start, old_end = item.from_, item.from_ + item.durationInFrames
        if not (old_start <= new_start < new_end <= old_end):
            raise TimelineError(f"trim range must lie within {old_start}-{old_end} and be non-empty")
        if item.type in ("video", "audio"):
            rate = getattr(item, "playbackRate", 1.0)
            item.trimStart += round((new_start - old_start) * rate)
            if item.type == "video":
                item.trimEnd = item.trimStart + round((new_end - new_start) * rate)
        item.from_, item.durationInFrames = new_start, new_end - new_start
        self.recompute_duration()
        return [{"op": "update", "item_id": item.id, "item": self.item_to_dict(item)}]

    def move(self, item_id: str, from_frame: int, track_id: Optional[str] = None) -> List[dict]:
        track, item = self.find(item_id)
        if from_frame < 0:
            raise TimelineError("from_frame must be >= 0")
        ops: List[dict] = []
        item.from_ = from_frame
        if track_id and track_id != track.id:
            dest = self.track(track_id)
            if dest.kind != item.type:
                raise TimelineError(f"cannot move a {item.type} item to a {dest.kind} track")
            track.items.remove(item)
            dest.items.append(item)
            dest.items.sort(key=lambda i: i.from_)
            ops.append({"op": "remove", "item_id": item.id})
            ops.append({"op": "add", "track_id": dest.id, "item": self.item_to_dict(item)})
        else:
            track.items.sort(key=lambda i: i.from_)
            ops.append({"op": "update", "item_id": item.id, "item": self.item_to_dict(item)})
        self.recompute_duration()
        return ops

    def delete(self, item_id: str, ripple: bool = False) -> List[dict]:
        track, item = self.find(item_id)
        track.items.remove(item)
        ops: List[dict] = [{"op": "remove", "item_id": item_id}]
        if ripple:
            for other in track.items:
                if other.from_ >= item.from_ + item.durationInFrames:
                    other.from_ -= item.durationInFrames
                    ops.append({"op": "update", "item_id": other.id, "item": self.item_to_dict(other)})
        self.recompute_duration()
        return ops

    def set_props(self, item_id: str, props: dict) -> List[dict]:
        track, item = self.find(item_id)
        props = dict(props)
        for forbidden in ("id", "type"):
            if forbidden in props:
                raise TimelineError(f"'{forbidden}' cannot be changed")
        if "from_" in props:
            props["from"] = props.pop("from_")
        merged = {**self.item_to_dict(item), **props}
        try:
            new_item = _item_adapter.validate_python(merged)
        except Exception as exc:
            raise TimelineError(f"invalid properties: {exc}") from exc
        track.items[track.items.index(item)] = new_item
        track.items.sort(key=lambda i: i.from_)
        self.recompute_duration()
        return [{"op": "update", "item_id": item_id, "item": self.item_to_dict(new_item)}]

    def add_transition(self, item_a: str, item_b: str, type_: str = "fade", frames: int = 15) -> List[dict]:
        _, a = self.find(item_a)
        _, b = self.find(item_b)
        tr = Transition(type=type_, durationInFrames=frames)
        a.transitionOut, b.transitionIn = tr, tr.model_copy()
        return [{"op": "update", "item_id": a.id, "item": self.item_to_dict(a)},
                {"op": "update", "item_id": b.id, "item": self.item_to_dict(b)}]

    def set_canvas(self, width: Optional[int] = None, height: Optional[int] = None, fps: Optional[int] = None,
                   background: Optional[str] = None) -> List[dict]:
        probe = Timeline.model_validate({**self.to_dict(), **{k: v for k, v in
                                          dict(width=width, height=height, fps=fps, background=background).items()
                                          if v is not None}})
        self.width, self.height, self.fps, self.background = probe.width, probe.height, probe.fps, probe.background
        return [{"op": "canvas", "width": self.width, "height": self.height, "fps": self.fps,
                 "background": self.background}]

    def reframe(self, aspect: str) -> List[dict]:
        if aspect not in ASPECTS:
            raise TimelineError(f"unknown aspect '{aspect}'; choose one of {', '.join(ASPECTS)}")
        w, h = ASPECTS[aspect]
        ops = self.set_canvas(width=w, height=h)
        for t in self.tracks:
            for it in t.items:
                if it.type in ("video", "image"):
                    it.fit, it.x, it.y, it.scale = "cover", 0, 0, 1.0
                    ops.append({"op": "update", "item_id": it.id, "item": self.item_to_dict(it)})
        return ops

    # ── views ──────────────────────────────────────────────────────────────
    def summary(self) -> dict:
        """Compact view for the LLM (drops bulky caption arrays)."""
        d = self.to_dict()
        for t in d["tracks"]:
            for it in t["items"]:
                if it["type"] == "caption":
                    it["captions"] = f"<{len(it['captions'])} words>"
        d["durationSeconds"] = round(self.durationInFrames / self.fps, 2)
        return d

    def outline(self) -> List[dict]:
        """Flat, time-ordered list of items in seconds - far easier for an LLM to read than nested tracks."""
        rows = []
        for t in self.tracks:
            for it in t.items:
                row = {"id": it.id, "type": it.type, "track": t.id, "start_sec": round(it.from_ / self.fps, 2),
                       "end_sec": round((it.from_ + it.durationInFrames) / self.fps, 2)}
                if it.type == "text":
                    row["text"] = it.text[:60]
                elif it.type == "caption":
                    row["words"] = len(it.captions)
                elif it.type == "motion":
                    comps = it.motion.get("components") or []
                    if it.templateId and not comps:
                        row["template"] = it.templateId
                        if it.params and it.params.get("text"):
                            row["text"] = str(it.params["text"])[:60]
                    else:
                        row["components"] = len(comps)
                        texts = [str((c.get("style") or {}).get("_content", ""))[:30] for c in comps if (c.get("style") or {}).get("_content")]
                        if texts:
                            row["text"] = " | ".join(texts[:3])[:60]
                elif hasattr(it, "src"):
                    row["src"] = it.src[:40]
                rows.append(row)
        return sorted(rows, key=lambda r: (r["start_sec"], r["type"]))

    def asset_ids(self) -> List[str]:
        return [it.src[6:] for t in self.tracks for it in t.items
                if getattr(it, "src", "").startswith("asset:")]


def new_timeline(aspect: str = "16:9", fps: int = 30) -> Timeline:
    w, h = ASPECTS.get(aspect, ASPECTS["16:9"])
    return Timeline(width=w, height=h, fps=fps)
