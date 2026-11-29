"""Video Studio app: an AI editor that edits the timeline JSON rendered by Remotion."""
from __future__ import annotations

import asyncio
import functools
import json
import logging
from typing import Callable, List, Optional

from pydantic import ValidationError

from apps.video_motion import motion_tools
from runtime.registry import AppDefinition
from runtime.timeline import Timeline, TimelineError
from runtime.tools import ToolContext, ToolDefinition

logger = logging.getLogger(__name__)

RENDER_ACTIVE = ("queued", "rendering")


class RenderError(Exception):
    def __init__(self, message: str, status: int = 400) -> None:
        super().__init__(message)
        self.status = status


# ── logic shared with api/video.py ───────────────────────────────────────────

def resolve_assets(ctx, timeline: dict) -> dict:
    """Replace ``asset:<id>`` sources with short-lived signed URLs the render service can fetch."""
    for track in timeline["tracks"]:
        for item in track["items"]:
            src = item.get("src", "")
            if src.startswith("asset:"):
                item["src"] = ctx.data.asset_url(src[6:], ttl_sec=6 * 3600)
    return timeline


async def assert_assets_owned(ctx, user_id: str, timeline: Timeline) -> None:
    for asset_id in set(timeline.asset_ids()):
        if await ctx.data.get_asset(user_id, asset_id) is None:
            raise TimelineError(f"unknown asset: {asset_id}")


async def transcribe_asset(ctx, user_id: str, asset_id: str, language: Optional[str] = None) -> list:
    found = await ctx.data.read_asset_bytes(user_id, asset_id)
    if found is None:
        raise LookupError("asset not found")
    doc, data = found
    if doc["kind"] not in ("audio", "video"):
        raise ValueError("asset must be audio or video")
    return await (await ctx.whisper_for(user_id)).transcribe_words(
        data, filename=doc["filename"], content_type=doc["content_type"], language=language)


async def launch_render(ctx, user_id: str, project: dict, fmt: str, scale: float, worker) -> dict:
    """Create a render job and run ``worker(ctx, job, timeline_dict)`` in the background."""
    active = await ctx.db.render_jobs.find_one({"user_id": user_id, "status": {"$in": list(RENDER_ACTIVE)}})
    if active:
        raise RenderError("A render is already in progress", 409)
    timeline = Timeline.from_dict(project["timeline"])
    if not any(t.items for t in timeline.tracks):
        raise RenderError("Timeline is empty", 400)
    job = await ctx.data.create_render_job(user_id, project["id"], fmt, scale)
    task = asyncio.get_running_loop().create_task(worker(ctx, job, resolve_assets(ctx, timeline.to_dict())))
    ctx.tasks.add(task)
    task.add_done_callback(ctx.tasks.discard)
    return job


# ── agent tools ──────────────────────────────────────────────────────────────

def _schema(props: dict, required: Optional[list] = None) -> dict:
    return {"type": "object", "properties": props, "required": required or []}


def _make_render_worker():
    from api.video import _render_worker  # local import: api.video imports this module
    return _render_worker


def video_tools(tc: ToolContext) -> List[ToolDefinition]:
    svc, uid, pid = tc.services, tc.user_id, tc.project_id

    async def load() -> Timeline:
        project = await svc.data.get_video_project(uid, pid)
        if project is None:
            raise TimelineError("video project not found")
        return Timeline.from_dict(project["timeline"])

    async def commit(tl: Timeline, ops: list, **extra) -> dict:
        await svc.data.update_video_project(uid, pid, timeline=tl.to_dict())
        tc.emit({"type": "timeline_patch", "ops": ops, "timeline": tl.to_dict()})
        return {"ok": True, "durationSeconds": round(tl.durationInFrames / tl.fps, 2), **extra}

    def edit(fn: Callable) -> Callable:
        """Wrap a tool body ``fn(tl, **args) -> (ops, extra)`` with load / validate / save / emit."""
        async def tool(**kwargs):
            try:
                tl = await load()
                before = tl.to_dict()
                kwargs.pop("tl", None)
                ops, extra = await fn(tl, **kwargs)
                if not tc.cache.get("video_checkpoint"):  # one undo checkpoint per agent turn, taken before its first edit
                    tc.cache["video_checkpoint"] = True
                    await svc.data.add_video_version(uid, pid, before, "before agent edit")
                return await commit(tl, ops, **extra)
            except (TimelineError, ValidationError, LookupError, ValueError) as exc:
                return {"error": str(exc).splitlines()[0] if isinstance(exc, ValidationError) else str(exc)}
        return functools.wraps(fn)(tool)

    def frames(tl: Timeline, seconds: float) -> int:
        return max(0, round(float(seconds) * tl.fps))

    async def asset_src(asset_id: str, kinds: tuple) -> dict:
        doc = await svc.data.get_asset(uid, asset_id)
        if doc is None:
            raise TimelineError(f"asset '{asset_id}' not found (use list_assets)")
        if doc["kind"] not in kinds:
            raise TimelineError(f"asset '{asset_id}' is a {doc['kind']}, expected {' or '.join(kinds)}")
        return doc

    async def get_timeline():
        try:
            tl = await load()
            return {"canvas": f"{tl.width}x{tl.height} @ {tl.fps}fps", "durationSeconds": round(tl.durationInFrames / tl.fps, 2),
                    "items": tl.outline(), "tracks": [{"id": t.id, "kind": t.kind} for t in tl.tracks]}
        except TimelineError as exc:
            return {"error": str(exc)}

    async def list_assets(kind: str = ""):
        assets = await svc.data.list_assets(uid, kind or None)
        return [{"id": a["id"], "filename": a["filename"], "kind": a["kind"], "size": a["size"]} for a in assets]

    @edit
    async def add_clip(tl: Timeline, kind: str, asset_id: str, start_sec: float = 0, duration_sec: float = 5,
                       track_id: str = "", volume: float = 1.0, fit: str = "cover"):
        if kind not in ("video", "image", "audio"):
            raise TimelineError("kind must be video, image or audio")
        await asset_src(asset_id, (kind,))
        data = {"type": kind, "src": f"asset:{asset_id}", "from": frames(tl, start_sec),
                "durationInFrames": max(1, frames(tl, duration_sec))}
        if kind in ("video", "audio"):
            data["volume"] = volume
        if kind in ("video", "image"):
            data["fit"] = fit
        item, ops = tl.add_item(data, track_id or None)
        return ops, {"item_id": item.id}

    @edit
    async def add_text(tl: Timeline, text: str, start_sec: float = 0, duration_sec: float = 3, font_size: int = 72,
                       color: str = "#ffffff", x: float = 0, y: float = 0, animation: str = "fade",
                       align: str = "center"):
        item, ops = tl.add_item({"type": "text", "text": text, "from": frames(tl, start_sec),
                                 "durationInFrames": max(1, frames(tl, duration_sec)), "fontSize": font_size,
                                 "color": color, "x": x, "y": y, "animation": animation, "align": align})
        return ops, {"item_id": item.id}

    @edit
    async def split_clip(tl: Timeline, item_id: str, at_sec: float):
        right, ops = tl.split(item_id, frames(tl, at_sec))
        return ops, {"new_item_id": right.id}

    @edit
    async def trim_clip(tl: Timeline, item_id: str, start_sec: float, end_sec: float):
        return tl.trim(item_id, frames(tl, start_sec), frames(tl, end_sec)), {}

    @edit
    async def move_clip(tl: Timeline, item_id: str, start_sec: float, track_id: str = ""):
        return tl.move(item_id, frames(tl, start_sec), track_id or None), {}

    @edit
    async def delete_clip(tl: Timeline, item_id: str, ripple: bool = False):
        return tl.delete(item_id, ripple), {}

    @edit
    async def set_properties(tl: Timeline, item_id: str, properties: dict):
        return tl.set_props(item_id, properties), {}

    @edit
    async def add_transition(tl: Timeline, from_item_id: str, to_item_id: str, type: str = "fade",
                             duration_sec: float = 0.5):
        return tl.add_transition(from_item_id, to_item_id, type, max(1, frames(tl, duration_sec))), {}

    @edit
    async def set_canvas(tl: Timeline, width: int = 0, height: int = 0, fps: int = 0, background: str = ""):
        return tl.set_canvas(width or None, height or None, fps or None, background or None), {}

    @edit
    async def reframe(tl: Timeline, aspect: str):
        return tl.reframe(aspect), {}

    @edit
    async def generate_captions(tl: Timeline, asset_id: str, language: str = "", start_sec: float = 0):
        await asset_src(asset_id, ("audio", "video"))
        captions = await transcribe_asset(svc, uid, asset_id, language or None)
        if not captions:
            raise TimelineError("no speech was detected")
        end_ms = max(c["endMs"] for c in captions)
        item, ops = tl.add_item({"type": "caption", "captions": captions, "from": frames(tl, start_sec),
                                 "durationInFrames": max(1, round(end_ms / 1000 * tl.fps))})
        return ops, {"item_id": item.id, "words": len(captions)}

    @edit
    async def generate_voiceover(tl: Timeline, text: str, start_sec: float = 0, lang: str = "en"):
        if svc.media is None:
            raise TimelineError("media generation is not available")
        audio = await svc.media.speech(text, lang)
        asset = await svc.data.create_asset(uid, "voiceover.mp3", audio, "audio/mpeg", kind="audio",
                                            meta={"generated": "tts", "text": text[:200]})
        est_sec = max(1.0, len(text.split()) / 2.6)  # ~156 wpm; trim afterwards if needed
        item, ops = tl.add_item({"type": "audio", "src": f"asset:{asset['id']}", "from": frames(tl, start_sec),
                                 "durationInFrames": max(1, frames(tl, est_sec))})
        return ops, {"item_id": item.id, "asset_id": asset["id"], "estimated_seconds": round(est_sec, 1)}

    @edit
    async def generate_image(tl: Timeline, prompt: str, start_sec: float = 0, duration_sec: float = 4):
        if svc.media is None:
            raise TimelineError("media generation is not available")
        img = await svc.media.image(prompt)
        asset = await svc.data.create_asset(uid, "generated.png", img, "image/png", kind="image",
                                            meta={"generated": "image", "prompt": prompt[:300]})
        item, ops = tl.add_item({"type": "image", "src": f"asset:{asset['id']}", "from": frames(tl, start_sec),
                                 "durationInFrames": max(1, frames(tl, duration_sec)), "kenBurns": True})
        return ops, {"item_id": item.id, "asset_id": asset["id"]}

    @edit
    async def add_scene(tl: Timeline, title: str = "", image_prompt: str = "", asset_id: str = "", voiceover: str = "",
                        duration_sec: float = 0, captions: bool = True, lang: str = "en"):
        """Append one complete scene at the end of the timeline: visual + voiceover + title + captions."""
        if not (title or image_prompt or asset_id or voiceover):
            raise TimelineError("a scene needs at least one of title, image_prompt, asset_id, voiceover")
        start = max((i.from_ + i.durationInFrames for t in tl.tracks for i in t.items), default=0)
        fade = {"type": "fade", "durationInFrames": 8}
        info: dict = {"start_sec": round(start / tl.fps, 2)}

        speech_ms, words, audio_asset = 0, [], None
        if voiceover.strip():
            if svc.media is None:
                raise TimelineError("media generation is not available")
            audio = await svc.media.speech(voiceover.strip(), lang)
            audio_asset = await svc.data.create_asset(uid, "voiceover.mp3", audio, "audio/mpeg", kind="audio",
                                                      meta={"generated": "tts", "text": voiceover[:200]})
            try:  # exact speech timing + word captions from Whisper; fall back to a words-per-second estimate
                words = await transcribe_asset(svc, uid, audio_asset["id"], lang)
            except Exception as exc:
                logger.info("scene transcription unavailable (%s); estimating duration", exc)
            speech_ms = max((w["endMs"] for w in words), default=round(len(voiceover.split()) / 2.6 * 1000))
        seconds = max(float(duration_sec or 0), speech_ms / 1000 + (0.5 if speech_ms else 0), 1.0 if not speech_ms else 0)
        frames_ = max(1, round(seconds * tl.fps))
        info["duration_sec"] = round(frames_ / tl.fps, 2)

        if asset_id:
            doc = await asset_src(asset_id, ("image", "video"))
            visual = {"type": doc["kind"], "src": f"asset:{asset_id}", "from": start, "durationInFrames": frames_, "transitionIn": fade}
        elif image_prompt:
            if svc.media is None:
                raise TimelineError("media generation is not available")
            img = await svc.media.image(image_prompt)
            a = await svc.data.create_asset(uid, "scene.png", img, "image/png", kind="image",
                                            meta={"generated": "image", "prompt": image_prompt[:300]})
            visual = {"type": "image", "src": f"asset:{a['id']}", "from": start, "durationInFrames": frames_, "kenBurns": True,
                      "transitionIn": fade}
        else:
            visual = None
        ops: list = []
        if visual:
            item, o = tl.add_item(visual)
            ops += o
            info["visual_item_id"] = item.id
        if title:
            size = max(48, round(tl.height * 0.07))
            item, o = tl.add_item({"type": "text", "text": title, "from": start, "durationInFrames": frames_, "fontSize": size,
                                   "animation": "pop", "y": -round(tl.height * 0.3), "transitionIn": fade})
            ops += o
            info["title_item_id"] = item.id
        if audio_asset:
            item, o = tl.add_item({"type": "audio", "src": f"asset:{audio_asset['id']}", "from": start,
                                   "durationInFrames": frames_})
            ops += o
            info["audio_item_id"] = item.id
            if captions and words:
                item, o = tl.add_item({"type": "caption", "captions": words, "from": start, "durationInFrames": frames_})
                ops += o
                info["caption_item_id"] = item.id
        return ops, info

    @edit
    async def remove_silence(tl: Timeline, item_id: str, min_gap_sec: float = 0.7, padding_sec: float = 0.15):
        """Cut pauses (gaps between spoken words) out of a video/audio clip using transcript timestamps."""
        _, item = tl.find(item_id)
        if item.type not in ("video", "audio") or not item.src.startswith("asset:"):
            raise TimelineError("remove_silence needs a video/audio clip backed by an uploaded asset")
        words = await transcribe_asset(svc, uid, item.src[6:])
        rate = getattr(item, "playbackRate", 1.0)
        start, end = item.from_, item.from_ + item.durationInFrames

        def to_frame(ms: float) -> int:
            return item.from_ + round((ms / 1000 * tl.fps - item.trimStart) / rate)

        gaps = []
        for a, b in zip(words, words[1:]):
            if (b["startMs"] - a["endMs"]) / 1000 >= min_gap_sec:
                lo, hi = to_frame(a["endMs"] + padding_sec * 1000), to_frame(b["startMs"] - padding_sec * 1000)
                if hi > lo and lo > start and hi < end:
                    gaps.append((lo, hi))
        ops: list = []
        for lo, hi in reversed(gaps):  # back-to-front keeps earlier frame numbers valid
            _, o1 = tl.split(item_id, hi)
            mid, o2 = tl.split(item_id, lo)
            ops += o1 + o2 + tl.delete(mid.id, ripple=True)
        return ops, {"gaps_removed": len(gaps), "frames_removed": sum(h - l for l, h in gaps)}

    async def render_video(format: str = "mp4", scale: float = 1.0):
        if format not in ("mp4", "webm", "gif"):
            return {"error": "format must be mp4, webm or gif"}
        try:
            project = await svc.data.get_video_project(uid, pid)
            job = await launch_render(svc, uid, project, format, min(max(float(scale), 0.25), 2.0), _make_render_worker())
        except RenderError as exc:
            return {"error": str(exc)}
        tc.emit({"type": "render_started", "job_id": job["id"]})
        return {"job_id": job["id"], "status": job["status"],
                "note": "Rendering started; the user can follow progress in the export dialog."}

    S, I = {"type": "string"}, {"type": "integer"}
    N = {"type": "number"}
    return motion_tools(tc, edit, load, frames) + [
        ToolDefinition("get_timeline", "Get the current timeline (tracks, items, ids, durations). Call this before editing.",
                       _schema({}), get_timeline, True),
        ToolDefinition("list_assets", "List the user's uploaded/generated media (id, filename, kind).",
                       _schema({"kind": {"type": "string", "enum": ["video", "audio", "image", "file", ""]}}),
                       list_assets, True),
        ToolDefinition("add_clip", "Add a video, image or audio clip from an asset at a time position (seconds).",
                       _schema({"kind": {"type": "string", "enum": ["video", "image", "audio"]}, "asset_id": S,
                                "start_sec": N, "duration_sec": N, "track_id": S, "volume": N,
                                "fit": {"type": "string", "enum": ["cover", "contain"]}}, ["kind", "asset_id"]), add_clip),
        ToolDefinition("add_text", "Add a text layer.",
                       _schema({"text": S, "start_sec": N, "duration_sec": N, "font_size": I, "color": S, "x": N, "y": N,
                                "animation": {"type": "string", "enum": ["none", "fade", "slide-up", "pop", "typewriter"]},
                                "align": {"type": "string", "enum": ["left", "center", "right"]}}, ["text"]), add_text),
        ToolDefinition("split_clip", "Split a clip at a time (seconds, on the timeline).",
                       _schema({"item_id": S, "at_sec": N}, ["item_id", "at_sec"]), split_clip),
        ToolDefinition("trim_clip", "Trim a clip to a visible range (timeline seconds, inside its current range).",
                       _schema({"item_id": S, "start_sec": N, "end_sec": N}, ["item_id", "start_sec", "end_sec"]), trim_clip),
        ToolDefinition("move_clip", "Move a clip to a new start time and optionally another track of the same kind.",
                       _schema({"item_id": S, "start_sec": N, "track_id": S}, ["item_id", "start_sec"]), move_clip),
        ToolDefinition("delete_clip", "Delete a clip; ripple=true closes the gap on its track.",
                       _schema({"item_id": S, "ripple": {"type": "boolean"}}, ["item_id"]), delete_clip),
        ToolDefinition("set_properties", "Change item properties (e.g. volume, opacity, playbackRate, text, color, fontSize, x, y, scale).",
                       _schema({"item_id": S, "properties": {"type": "object"}}, ["item_id", "properties"]), set_properties),
        ToolDefinition("add_transition", "Add a transition between two consecutive clips.",
                       _schema({"from_item_id": S, "to_item_id": S, "type": {"type": "string", "enum": ["fade", "slide", "wipe", "zoom"]},
                                "duration_sec": N}, ["from_item_id", "to_item_id"]), add_transition),
        ToolDefinition("set_canvas", "Change canvas size, fps or background color.",
                       _schema({"width": I, "height": I, "fps": I, "background": S}), set_canvas),
        ToolDefinition("reframe", "Switch the canvas aspect ratio and re-center media.",
                       _schema({"aspect": {"type": "string", "enum": ["16:9", "9:16", "1:1", "4:5"]}}, ["aspect"]), reframe),
        ToolDefinition("generate_captions", "Transcribe an audio/video asset and add a word-highlighted caption track.",
                       _schema({"asset_id": S, "language": S, "start_sec": N}, ["asset_id"]), generate_captions, timeout=300),
        ToolDefinition("generate_voiceover", "Generate speech from text (TTS) and add it as an audio clip.",
                       _schema({"text": S, "start_sec": N, "lang": S}, ["text"]), generate_voiceover),
        ToolDefinition("generate_image", "Generate an image from a prompt and add it as an image clip.",
                       _schema({"prompt": S, "start_sec": N, "duration_sec": N}, ["prompt"]), generate_image),
        ToolDefinition("add_scene", "BEST for prompt-to-video: append one full scene at the end of the timeline - generated image (image_prompt) or "
                       "existing asset, optional voiceover narration (auto-timed with Whisper, adds captions) and an on-screen title. "
                       "Scene length follows the narration. Call once per scene, in order.",
                       _schema({"title": S, "image_prompt": S, "asset_id": S, "voiceover": S, "duration_sec": N,
                                "captions": {"type": "boolean"}, "lang": S}), add_scene, timeout=300),
        ToolDefinition("remove_silence", "Cut pauses out of a video/audio clip using transcript timestamps.",
                       _schema({"item_id": S, "min_gap_sec": N, "padding_sec": N}, ["item_id"]), remove_silence, timeout=300),
        ToolDefinition("render_video", "Export the video (mp4/webm/gif).",
                       _schema({"format": {"type": "string", "enum": ["mp4", "webm", "gif"]}, "scale": N}), render_video, timeout=900),
    ]


async def video_context(tc: ToolContext) -> str:
    project = await tc.services.data.get_video_project(tc.user_id, tc.project_id)
    if project is None:
        return ""
    tl = Timeline.from_dict(project["timeline"])
    head = {"canvas": f"{tl.width}x{tl.height}@{tl.fps}fps", "durationSeconds": round(tl.durationInFrames / tl.fps, 2)}
    items = tl.outline()
    text = json.dumps({**head, "items": items}, separators=(",", ":"))
    if len(text) > 6000:  # shrink rows first (drop track ids, shorten text), then elide the middle; never cut mid-JSON
        slim = [{k: v for k, v in r.items() if k != "track"} | ({"text": r["text"][:24]} if "text" in r else {}) for r in items]
        text = json.dumps({**head, "items": slim}, separators=(",", ":"))
        if len(text) > 6000:
            keep = len(slim) // 2
            while keep > 3:  # elide the middle until the outline fits the budget; never cut mid-JSON
                hidden = len(slim) - 2 * keep
                shown = slim[:keep] + [{"type": "...", "note": f"{hidden} more items; call get_timeline"}] + slim[-keep:]
                text = json.dumps({**head, "items": shown}, separators=(",", ":"))
                if len(text) <= 6000:
                    break
                keep -= max(1, keep // 6)
    return f"## Current video project: {project['name']}\nTimeline now (times in seconds):\n{text}"


VIDEO_STUDIO_APP = AppDefinition(
    app_id="video",
    name="Video Studio",
    icon="🎬",
    description="AI video editor powered by Remotion",
    color="#EE8F63",
    project_kind="video",
    agentic=True,
    max_steps=25,
    system_prompt=(
        "You are Lumia Video Studio, an expert video editor. You edit videos ONLY by calling tools that modify "
        "the timeline; the user sees changes live.\n"
        "- Call get_timeline before editing and list_assets to find media. Times you pass to tools are in SECONDS.\n"
        "- Keep text readable (font size >= 48 at 1080p), keep audio balanced, prefer short punchy scenes.\n"
        "- Prompt-to-video workflow: (1) write a short plan of 3-6 scenes (hook, key points, call to action) with a "
        "visual idea and one or two narration sentences each; (2) build it with ONE add_scene call per scene, in "
        "order (image_prompt should be a rich visual description - subject, style, lighting, no text in the image; "
        "voiceover is the spoken script; title is a short on-screen headline); (3) check get_timeline; (4) fix "
        "anything off (set_properties, trim_clip, add_transition between scenes, reframe for the requested aspect); "
        "(5) tell the user it is ready and offer to render_video. Only render when asked.\n"
        "- scene length = max(duration_sec, narration length). To hit a target length, give each scene duration_sec (e.g. 5 for a 20s video with 4 scenes). add_scene appends after the last item, so never move/trim scenes just to place them. If a call returns ok, do not redo it; rebuilding or deleting finished scenes is wasteful.\n"
        "- For edits of existing videos use the fine-grained tools (split_clip, trim_clip, move_clip, "
        "set_properties, remove_silence, generate_captions...). Total length 15-60s unless told otherwise.\n"
        "- MOTION GRAPHICS: use motion items (not add_text) for titles, lower thirds, logo reveals, counters, transitions and any "
        "animated graphic. Workflow: (1) plan_motion (goal + 3-8 steps; the user sees it) before building anything non-trivial; "
        "(2) for a standard look call list_motion_templates(category/search) then add_motion_template(template_id, start_sec, text...); "
        "for these five recurring jobs FIRST call recall_motion_recipe (kinetic_typography_intro, logo_reveal, lower_third, "
        "data_counter, title_card) and then apply_motion_recipe with the user's texts/colours; (3) for custom work use "
        "create_motion_item then add_text_component / add_shape_component / add_component, set_keyframes, set_easing, "
        "parent_component, stagger_components and effects (add_mask, set_matte, set_grade, add_text_animator, add_particles, add_shader); "
        "(4) ALWAYS finish with review_motion and fix every error (autofix_motion handles the mechanical ones). Motion component times "
        "are in MILLISECONDS on a 640x360 artboard (font 24-56); item times are in seconds. Use apply_brand_tokens for brand colours. "
        "get_timeline shows motion items only as an outline; use get_motion(item_id) for component detail.\n"
        "- Every turn's edits are checkpointed; the user can undo them.\n"
        "- Never invent asset ids. After editing, summarize what you changed in a sentence or two."
    ),
    tool_factory=video_tools,
    context_provider=video_context,
)
