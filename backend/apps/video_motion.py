"""Motion-graphics tools for the video agent, defined as a data table: one ``Row`` per tool.

``motion_tools(tc, edit, load, frames)`` is called by ``apps.video.video_tools``. Every mutating row runs inside the
shared ``edit`` wrapper (load -> mutate -> validate -> save -> timeline_patch event + undo checkpoint). After each
mutation the spec is re-checked and the edit is rejected if it introduced a NEW hard error (missing parent, cycle,
bad offset, unknown property...), so the stored timeline never gets worse; fixes are included in the error text.

The template catalog (runtime/motion_catalog.json) is generated from the TS engine once with:
    cd video && npx tsx -e "import {listTemplates} from './src/motion/templates'; ..." (id,name,category,description,tags,durationMs)
"""
from __future__ import annotations

import copy
import math
from dataclasses import dataclass
from typing import Any, Callable, Dict, List, Optional

from runtime import motion as M
from runtime.timeline import Timeline, TimelineError
from runtime.tools import ToolDefinition

S, N, I, B = {"type": "string"}, {"type": "number"}, {"type": "integer"}, {"type": "boolean"}
OBJ, ARR = {"type": "object"}, {"type": "array"}
PRESET = {"type": "string", "enum": list(M.EASING_PRESETS)}
KF_SCHEMA = {"type": "array", "description": "[{offset:0..1, properties:{opacity,translateX,translateY,scale,rotate,...}, easing?}]",
             "items": {"type": "object"}}


@dataclass
class Row:
    name: str
    desc: str
    props: dict
    required: list
    fn: Callable
    kind: str = "item"   # item: explicit components required | any: template items allowed | create: fn(tl,a)->(ops,extra)


# ── spec helpers ─────────────────────────────────────────────────────────────

def _spec(item) -> dict:
    spec = item.motion
    spec.setdefault("components", [])
    return spec


def _comp(item, cid: str) -> dict:
    return M.get_component(_spec(item), cid)


def _num(v: Any, name: str, lo: Optional[float] = None, hi: Optional[float] = None) -> float:
    if isinstance(v, bool) or not isinstance(v, (int, float)) or math.isnan(v):
        raise TimelineError(f"{name} must be a number")
    if (lo is not None and v < lo) or (hi is not None and v > hi):
        raise TimelineError(f"{name} must be in {lo}..{hi}")
    return v


def _clean_keyframes(kfs: Any) -> list:
    if not isinstance(kfs, list):
        raise TimelineError("keyframes must be an array of {offset, properties}")
    out = []
    for i, k in enumerate(kfs):
        if not isinstance(k, dict) or not isinstance(k.get("properties"), dict):
            raise TimelineError(f"keyframe {i} needs {{offset, properties}}")
        _num(k.get("offset"), f"keyframe {i} offset", 0, 1)
        for p in k["properties"]:
            if p not in M.KEYFRAME_PROPS:
                raise TimelineError(f"keyframe property '{p}' is not animatable; use {sorted(M.KEYFRAME_PROPS)}")
        nk = {"offset": k["offset"], "properties": k["properties"]}
        if k.get("easing"):
            err = M.easing_ok(k["easing"])
            if err:
                raise TimelineError(err)
            nk["easing"] = k["easing"]
        out.append(nk)
    return M.sort_keyframes(out)


def _validate_fields(f: dict) -> dict:
    bad = [k for k in f if k not in M.COMPONENT_KEYS]
    if bad:
        raise TimelineError(f"unknown component field(s) {bad}; allowed: {sorted(M.COMPONENT_KEYS)}")
    f = dict(f)
    if "keyframes" in f:
        f["keyframes"] = _clean_keyframes(f["keyframes"])
    if "easing" in f and M.easing_ok(f["easing"]):
        raise TimelineError(M.easing_ok(f["easing"]))
    if "durationMs" in f:
        _num(f["durationMs"], "durationMs", 1)
    if "delayMs" in f:
        _num(f["delayMs"], "delayMs", 0)
    return f


ANIMS = {
    "none": [],
    "fade": [M._kf(0, opacity=0), M._kf(1, opacity=1)],
    "slide-up": [M._kf(0, translateY=40, opacity=0), M._kf(1, translateY=0, opacity=1)],
    "pop": [M._kf(0, scale=0.5, opacity=0), M._kf(1, scale=1, opacity=1)],
    "slide-left": [M._kf(0, translateX=60, opacity=0), M._kf(1, translateX=0, opacity=1)],
}
ANIM_ENUM = {"type": "string", "enum": list(ANIMS)}


def _add(item, comp: dict, index: Optional[int] = None) -> dict:
    comps = _spec(item)["components"]
    comp = _validate_fields(comp)
    if not comp.get("id"):
        comp["id"] = M.new_component_id(_spec(item), "c")
    if any(c["id"] == comp["id"] for c in comps):
        raise TimelineError(f"component id '{comp['id']}' already exists")
    full = M.normalize_component(comp, len(comps))
    comps.insert(len(comps) if index is None else max(0, min(int(index), len(comps))), full)
    for i, c in enumerate(comps):
        c["orderIndex"] = i
    return full


def _dedupe_id(item, base: str) -> str:
    ids = {c["id"] for c in _spec(item)["components"]}
    if base not in ids:
        return base
    return M.new_component_id(_spec(item), base)


# ── row implementations ──────────────────────────────────────────────────────

def build_rows(frames: Callable, fps_of: Callable) -> List[Row]:
    rows: List[Row] = []

    def row(name, desc, props, required, kind="item"):
        def deco(fn):
            rows.append(Row(name, desc, props, required, fn, kind))
            return fn
        return deco

    # -- item creation --------------------------------------------------------
    @row("add_motion_template", "Add an animated template (ids start with tpl-, see list_motion_templates) as a motion item. "
         "Use for titles, lower thirds, transitions, loaders. text/texts fill its text layers.",
         {"template_id": S, "start_sec": N, "duration_sec": N, "text": S, "texts": {"type": "array", "items": S}, "color": S,
          "accent": S, "font_size": I, "speed": N, "loop": B, "delay_ms": I, "track_id": S}, ["template_id"], "create")
    def _(tl, a):
        tid = a["template_id"]
        info = next((t for t in M.catalog() if t["id"] == tid), None)
        if info is None:
            near = [t["id"] for t in M.catalog() if tid.replace("tpl-", "") in t["id"]][:5]
            raise TimelineError(f"unknown template '{tid}'" + (f"; did you mean {near}?" if near else "; call list_motion_templates"))
        params: Dict[str, Any] = {}
        for src, dst in (("text", "text"), ("texts", "texts"), ("color", "color"), ("accent", "accent"), ("font_size", "fontSize"),
                         ("speed", "speed"), ("loop", "loop"), ("delay_ms", "delayMs")):
            if a.get(src) not in (None, "", 0, False) or (src == "loop" and a.get("loop")):
                params[dst] = a[src]
        if "speed" in params:
            _num(params["speed"], "speed", 0.1, 10)
        dur_ms = info["durationMs"] / params.get("speed", 1) + params.get("delayMs", 0)
        dur = float(a.get("duration_sec") or 0) or max(0.5, round(dur_ms / 1000 + 0.1, 2))
        item, ops = tl.add_item({"type": "motion", "from": frames(tl, a.get("start_sec", 0)), "durationInFrames": max(1, frames(tl, dur)),
                                 "templateId": tid, "params": params or None, "motion": {"components": []}}, a.get("track_id") or None)
        return ops, {"item_id": item.id, "template_ms": info["durationMs"]}

    @row("create_motion_item", "Create an empty custom motion item (components added with add_component / add_text_component...).",
         {"start_sec": N, "duration_sec": N, "artboard_width": I, "artboard_height": I, "background": S, "tokens": OBJ,
          "components": ARR, "track_id": S}, [], "create")
    def _(tl, a):
        motion: Dict[str, Any] = {"components": []}
        if a.get("tokens"):
            motion["tokens"] = a["tokens"]
        if a.get("artboard_width") or a.get("artboard_height"):
            motion["artboard"] = {"width": a.get("artboard_width") or 640, "height": a.get("artboard_height") or 360}
            if a.get("background"):
                motion["artboard"]["background"] = a["background"]
        item, ops = tl.add_item({"type": "motion", "from": frames(tl, a.get("start_sec", 0)),
                                 "durationInFrames": max(1, frames(tl, a.get("duration_sec", 3))), "motion": motion},
                                a.get("track_id") or None)
        for c in a.get("components") or []:
            _add(item, c)
        return ops + [{"op": "update", "item_id": item.id, "item": tl.item_to_dict(item)}], {"item_id": item.id}

    @row("duplicate_motion_item", "Copy a motion item to a new start time (same track if free).",
         {"item_id": S, "start_sec": N}, ["item_id", "start_sec"], "create")
    def _(tl, a):
        _, it = tl.find(a["item_id"])
        if it.type != "motion":
            raise TimelineError("not a motion item")
        data = tl.item_to_dict(it)
        data.pop("id")
        data["from"] = frames(tl, a["start_sec"])
        item, ops = tl.add_item(data)
        return ops, {"item_id": item.id}

    @row("set_motion_item_timing", "Set a motion item's start and/or duration on the timeline (seconds).",
         {"item_id": S, "start_sec": N, "duration_sec": N}, [], "any")
    def _(tl, item, a):
        if a.get("start_sec") is not None:
            item.from_ = frames(tl, _num(a["start_sec"], "start_sec", 0))
        if a.get("duration_sec") is not None:
            item.durationInFrames = max(1, frames(tl, _num(a["duration_sec"], "duration_sec", 0.03)))
        return {"start_sec": round(item.from_ / tl.fps, 2), "duration_sec": round(item.durationInFrames / tl.fps, 2)}

    # -- components -----------------------------------------------------------
    @row("add_component", "Add a raw MotionComponent (partial ok; defaults are filled). Fields: id,name,durationMs,delayMs,"
         "iterationCount,direction,fillMode,easing,keyframes,style(CSS + _content text),position{x,y},parentId,isNull,hidden. "
         "Prefer add_text_component/add_shape_component for simple layers.",
         {"item_id": S, "component": OBJ, "index": I}, ["component"])
    def _(tl, item, a):
        c = _add(item, a["component"], a.get("index"))
        return {"component_id": c["id"]}

    @row("add_text_component", "Add an animated text layer to a motion item. Position x/y are artboard px offsets from centre "
         "(default artboard 640x360, so font_size 24-56 is normal). animation: fade|slide-up|pop|slide-left|none.",
         {"item_id": S, "text": S, "id": S, "x": N, "y": N, "font_size": I, "color": S, "weight": I, "animation": ANIM_ENUM,
          "start_ms": I, "duration_ms": I, "easing": PRESET}, ["text"])
    def _(tl, item, a):
        anim = a.get("animation", "fade")
        if anim not in ANIMS:
            raise TimelineError(f"animation must be one of {list(ANIMS)}")
        cid = _dedupe_id(item, a.get("id") or "text")
        c = _add(item, {"id": cid, "name": cid, "delayMs": a.get("start_ms", 0), "durationMs": a.get("duration_ms", 700),
                        "easing": {"type": "preset", "name": a.get("easing", "ease-out-cubic")}, "keyframes": copy.deepcopy(ANIMS[anim]),
                        "position": {"x": a.get("x", 0), "y": a.get("y", 0)},
                        "style": {"_content": a["text"], "fontSize": a.get("font_size", 40), "fontWeight": a.get("weight", 700),
                                  "color": a.get("color", "#f4f6fb")}})
        return {"component_id": c["id"]}

    @row("add_shape_component", "Add a rectangle/circle/pill shape layer (width/height px on the artboard) with an entrance animation.",
         {"item_id": S, "shape": {"type": "string", "enum": ["rect", "circle", "pill"]}, "id": S, "width": N, "height": N, "color": S,
          "x": N, "y": N, "radius": N, "animation": ANIM_ENUM, "start_ms": I, "duration_ms": I}, [])
    def _(tl, item, a):
        shape = a.get("shape", "rect")
        w, h = a.get("width", 120), a.get("height", 120 if shape != "pill" else 40)
        radius = {"circle": max(w, h) / 2, "pill": h / 2}.get(shape, a.get("radius", 0))
        anim = a.get("animation", "fade")
        if anim not in ANIMS:
            raise TimelineError(f"animation must be one of {list(ANIMS)}")
        cid = _dedupe_id(item, a.get("id") or "shape")
        c = _add(item, {"id": cid, "name": cid, "delayMs": a.get("start_ms", 0), "durationMs": a.get("duration_ms", 700),
                        "keyframes": copy.deepcopy(ANIMS[anim]), "position": {"x": a.get("x", 0), "y": a.get("y", 0)},
                        "style": {"width": w, "height": h, "borderRadius": radius, "backgroundColor": a.get("color", "#EE8F63")}})
        return {"component_id": c["id"]}

    @row("add_null_object", "Add an invisible null object; parent other components to it to move/rotate/scale them together.",
         {"item_id": S, "id": S, "x": N, "y": N, "keyframes": KF_SCHEMA, "duration_ms": I}, [])
    def _(tl, item, a):
        cid = _dedupe_id(item, a.get("id") or "null")
        c = _add(item, {"id": cid, "name": cid, "isNull": True, "durationMs": a.get("duration_ms", 1000),
                        "position": {"x": a.get("x", 0), "y": a.get("y", 0)}, "keyframes": a.get("keyframes") or []})
        return {"component_id": c["id"]}

    @row("update_component", "Merge fields into a component (any MotionComponent field except id; style is merged, others replaced).",
         {"item_id": S, "component_id": S, "fields": OBJ}, ["component_id", "fields"])
    def _(tl, item, a):
        c = _comp(item, a["component_id"])
        f = dict(a["fields"])
        if "id" in f and f["id"] != c["id"]:
            raise TimelineError("component ids cannot change; use duplicate_component + remove_component")
        f.pop("id", None)
        f = _validate_fields(f)
        if "style" in f:
            f["style"] = {**c.get("style", {}), **f["style"]}
        c.update(f)
        return {"updated": sorted(f)}

    @row("remove_component", "Delete a component; its children are detached and mattes using it are cleared.",
         {"item_id": S, "component_id": S}, ["component_id"])
    def _(tl, item, a):
        spec, c = _spec(item), _comp(item, a["component_id"])
        spec["components"].remove(c)
        detached = []
        for o in spec["components"]:
            if o.get("parentId") == c["id"]:
                o["parentId"] = None
                detached.append(o["id"])
            if (o.get("matte") or {}).get("sourceId") == c["id"]:
                o.pop("matte")
        for i, o in enumerate(spec["components"]):
            o["orderIndex"] = i
        return {"detached_children": detached}

    @row("duplicate_component", "Copy a component (optionally offset in position and delayed) under a new id.",
         {"item_id": S, "component_id": S, "new_id": S, "dx": N, "dy": N, "delay_ms": I}, ["component_id"])
    def _(tl, item, a):
        src = copy.deepcopy(_comp(item, a["component_id"]))
        src["id"] = a.get("new_id") or M.new_component_id(_spec(item), src["id"])
        src["name"] = src["id"]
        pos = src.get("position") or {"x": 0, "y": 0}
        src["position"] = {"x": pos["x"] + a.get("dx", 0), "y": pos["y"] + a.get("dy", 0)}
        src["delayMs"] = src.get("delayMs", 0) + a.get("delay_ms", 0)
        return {"component_id": _add(item, src)["id"]}

    @row("reorder_component", "Move a component to a new z/stack index (0 = back).",
         {"item_id": S, "component_id": S, "to_index": I}, ["component_id", "to_index"])
    def _(tl, item, a):
        comps = _spec(item)["components"]
        c = _comp(item, a["component_id"])
        comps.remove(c)
        comps.insert(max(0, min(int(a["to_index"]), len(comps))), c)
        for i, o in enumerate(comps):
            o["orderIndex"] = i
        return {"order": [o["id"] for o in comps]}

    @row("parent_component", "Parent a component to another (transform inheritance). parent_id='' detaches. Cycles are rejected.",
         {"item_id": S, "component_id": S, "parent_id": S}, ["component_id", "parent_id"])
    def _(tl, item, a):
        c = _comp(item, a["component_id"])
        pid = a["parent_id"] or None
        if pid:
            _comp(item, pid)
            if pid == c["id"]:
                raise TimelineError("a component cannot be its own parent")
        c["parentId"] = pid
        return {"parent": pid}

    # -- animation ------------------------------------------------------------
    @row("set_keyframes", "Replace a component's keyframes. Offsets 0..1; properties: translateX/Y/Z, scale(X/Y), rotate(X/Y/Z), skewX/Y, "
         "opacity, blur, color, backgroundColor, width, height, borderRadius, fontSize, letterSpacing, boxShadow, clipPath, grade.<param>.",
         {"item_id": S, "component_id": S, "keyframes": KF_SCHEMA}, ["component_id", "keyframes"])
    def _(tl, item, a):
        c = _comp(item, a["component_id"])
        c["keyframes"] = _clean_keyframes(a["keyframes"])
        return {"keyframes": len(c["keyframes"])}

    @row("add_keyframe", "Add or merge one keyframe at an offset (0..1).",
         {"item_id": S, "component_id": S, "offset": N, "properties": OBJ, "easing": PRESET}, ["component_id", "offset", "properties"])
    def _(tl, item, a):
        c = _comp(item, a["component_id"])
        new = {"offset": a["offset"], "properties": a["properties"]}
        if a.get("easing"):
            new["easing"] = M.make_easing(a["easing"])
        _clean_keyframes([new])
        for k in c["keyframes"]:
            if abs(k["offset"] - a["offset"]) < 1e-6:
                k["properties"].update(a["properties"])
                if "easing" in new:
                    k["easing"] = new["easing"]
                break
        else:
            c["keyframes"].append(new)
        c["keyframes"] = M.sort_keyframes(c["keyframes"])
        return {"keyframes": len(c["keyframes"])}

    @row("remove_keyframe", "Remove the keyframe at an offset.", {"item_id": S, "component_id": S, "offset": N}, ["component_id", "offset"])
    def _(tl, item, a):
        c = _comp(item, a["component_id"])
        before = len(c["keyframes"])
        c["keyframes"] = [k for k in c["keyframes"] if abs(k["offset"] - a["offset"]) > 1e-6]
        if len(c["keyframes"]) == before:
            raise TimelineError(f"no keyframe at offset {a['offset']}; offsets: {[k['offset'] for k in c['keyframes']]}")
        return {"keyframes": len(c["keyframes"])}

    @row("set_easing", "Set easing on a component (or on one keyframe via keyframe_offset). Use preset, or bezier=[x1,y1,x2,y2], "
         "or spring={stiffness,damping,mass}.",
         {"item_id": S, "component_id": S, "preset": PRESET, "bezier": {"type": "array", "items": N}, "spring": OBJ, "keyframe_offset": N},
         ["component_id"])
    def _(tl, item, a):
        c = _comp(item, a["component_id"])
        e = M.make_easing(a.get("preset", ""), a.get("bezier"), a.get("spring"))
        if a.get("keyframe_offset") is None:
            c["easing"] = e
        else:
            for k in c["keyframes"]:
                if abs(k["offset"] - a["keyframe_offset"]) < 1e-6:
                    k["easing"] = e
                    break
            else:
                raise TimelineError(f"no keyframe at offset {a['keyframe_offset']}")
        return {"easing": e}

    @row("set_style", "Merge CSS style into a component (fontSize, color, backgroundColor, width, height, borderRadius, fontWeight, "
         "_content = text...). remove=[keys] deletes keys.",
         {"item_id": S, "component_id": S, "style": OBJ, "remove": {"type": "array", "items": S}}, ["component_id"])
    def _(tl, item, a):
        c = _comp(item, a["component_id"])
        for k, v in (a.get("style") or {}).items():
            if not isinstance(v, (str, int, float)):
                raise TimelineError(f"style '{k}' must be a string or number")
        c["style"] = {k: v for k, v in {**c.get("style", {}), **(a.get("style") or {})}.items() if k not in (a.get("remove") or [])}
        return {"style_keys": sorted(c["style"])}

    @row("set_position", "Set a component's offset from artboard centre (px).", {"item_id": S, "component_id": S, "x": N, "y": N},
         ["component_id"])
    def _(tl, item, a):
        c = _comp(item, a["component_id"])
        p = c.get("position") or {"x": 0, "y": 0}
        c["position"] = {"x": _num(a.get("x", p["x"]), "x"), "y": _num(a.get("y", p["y"]), "y")}
        return {"position": c["position"]}

    @row("set_timing", "Set component timing: duration_ms, delay_ms, iterations (number or 'infinite'), direction, fill_mode.",
         {"item_id": S, "component_id": S, "duration_ms": I, "delay_ms": I, "iterations": {"type": ["number", "string"]},
          "direction": {"type": "string", "enum": list(M.DIRECTIONS)}, "fill_mode": {"type": "string", "enum": list(M.FILL_MODES)}},
         ["component_id"])
    def _(tl, item, a):
        c = _comp(item, a["component_id"])
        if a.get("duration_ms") is not None:
            c["durationMs"] = _num(a["duration_ms"], "duration_ms", 1)
        if a.get("delay_ms") is not None:
            c["delayMs"] = _num(a["delay_ms"], "delay_ms", 0)
        if a.get("iterations") is not None:
            it = a["iterations"]
            if it != "infinite":
                _num(it, "iterations", 0.1)
            c["iterationCount"] = it
        for src, dst, allowed in (("direction", "direction", M.DIRECTIONS), ("fill_mode", "fillMode", M.FILL_MODES)):
            if a.get(src):
                if a[src] not in allowed:
                    raise TimelineError(f"{src} must be one of {allowed}")
                c[dst] = a[src]
        return {"durationMs": c["durationMs"], "delayMs": c["delayMs"], "endMs": M.component_end_ms(c, 0)}

    @row("set_hidden", "Hide/show a component (hidden components still work as matte sources and parents).",
         {"item_id": S, "component_id": S, "hidden": B}, ["component_id", "hidden"])
    def _(tl, item, a):
        _comp(item, a["component_id"])["hidden"] = bool(a["hidden"])
        return {}

    # -- effects --------------------------------------------------------------
    @row("add_mask", "Add a mask to a component. shape_type rect{x,y,width,height,radius?} | ellipse{cx,cy,rx,ry} | polygon{points} | path{d} "
         "(artboard px, top-left origin). animate = keyframes over numeric shape fields (offset 0..1).",
         {"item_id": S, "component_id": S, "mask_id": S, "shape_type": {"type": "string", "enum": ["rect", "ellipse", "polygon", "path"]},
          "shape": OBJ, "mode": {"type": "string", "enum": ["add", "subtract"]}, "feather": N, "opacity": N, "animate": ARR},
         ["component_id", "shape_type", "shape"])
    def _(tl, item, a):
        c = _comp(item, a["component_id"])
        need = {"rect": ("x", "y", "width", "height"), "ellipse": ("cx", "cy", "rx", "ry"), "polygon": ("points",), "path": ("d",)}[a["shape_type"]]
        miss = [k for k in need if k not in a["shape"]]
        if miss:
            raise TimelineError(f"{a['shape_type']} mask needs {need}; missing {miss}")
        mask = {"id": a.get("mask_id") or f"mask-{len(c.get('masks') or []) + 1}", "mode": a.get("mode", "add"),
                "shape": {"type": a["shape_type"], **{k: a["shape"][k] for k in need}}}
        if a["shape_type"] == "rect" and "radius" in a["shape"]:
            mask["shape"]["radius"] = a["shape"]["radius"]
        for k in ("feather", "opacity"):
            if a.get(k) is not None:
                mask[k] = a[k]
        if a.get("animate"):
            mask["animate"] = _clean_keyframes_mask(a["animate"])
        masks = c.setdefault("masks", [])
        if any(m["id"] == mask["id"] for m in masks):
            raise TimelineError(f"mask '{mask['id']}' already exists")
        masks.append(mask)
        return {"mask_id": mask["id"]}

    @row("remove_mask", "Remove a mask by id (or all masks if mask_id omitted).", {"item_id": S, "component_id": S, "mask_id": S}, ["component_id"])
    def _(tl, item, a):
        c = _comp(item, a["component_id"])
        c["masks"] = [m for m in c.get("masks", []) if a.get("mask_id") and m["id"] != a["mask_id"]]
        if not c["masks"]:
            c.pop("masks")
        return {}

    @row("set_matte", "Use another component as a track matte for this one. mode alpha|alpha-inverted|luma|luma-inverted; source_id='' clears.",
         {"item_id": S, "component_id": S, "source_id": S, "mode": {"type": "string", "enum": ["alpha", "alpha-inverted", "luma", "luma-inverted"]}},
         ["component_id", "source_id"])
    def _(tl, item, a):
        c = _comp(item, a["component_id"])
        if not a["source_id"]:
            c.pop("matte", None)
            return {}
        if a["source_id"] == c["id"]:
            raise TimelineError("a component cannot be its own matte")
        _comp(item, a["source_id"])
        c["matte"] = {"sourceId": a["source_id"], "mode": a.get("mode", "alpha")}
        return {}

    @row("set_time_remap", "Remap time: rate (speed), freeze_at_ms (hold a frame) or points [[localMs, sourceMs],...] ascending. clear=true removes.",
         {"item_id": S, "component_id": S, "rate": N, "freeze_at_ms": N, "points": ARR, "clear": B}, ["component_id"])
    def _(tl, item, a):
        c = _comp(item, a["component_id"])
        if a.get("clear"):
            c.pop("timeRemap", None)
            return {}
        tr: Dict[str, Any] = {}
        if a.get("rate") is not None:
            tr["rate"] = _num(a["rate"], "rate", 0.01, 16)
        if a.get("freeze_at_ms") is not None:
            tr["freezeAtMs"] = _num(a["freeze_at_ms"], "freeze_at_ms", 0)
        if a.get("points"):
            tr["points"] = [[_num(p[0], "point.localMs", 0), _num(p[1], "point.sourceMs", 0)] for p in a["points"]]
        if not tr:
            raise TimelineError("give rate, freeze_at_ms or points (or clear=true)")
        c["timeRemap"] = tr
        return {}

    @row("set_grade", "Colour-grade a component: exposure, brightness, contrast, saturation, hue, temperature, tint, gamma, invert, sepia. "
         "Animate with keyframe property 'grade.<param>'. clear=true removes.",
         {"item_id": S, "component_id": S, "grade": OBJ, "clear": B}, ["component_id"])
    def _(tl, item, a):
        c = _comp(item, a["component_id"])
        if a.get("clear"):
            c.pop("grade", None)
            return {}
        g = a.get("grade") or {}
        bad = [k for k in g if k not in M.GRADE_KEYS]
        if bad or not g:
            raise TimelineError(f"grade keys must be from {list(M.GRADE_KEYS)}" + (f"; unknown {bad}" if bad else ""))
        for k, v in g.items():
            _num(v, f"grade.{k}")
        c["grade"] = {**c.get("grade", {}), **g}
        return {"grade": c["grade"]}

    @row("add_text_animator", "Per-character/word/line text animation on a text component (needs style._content). keyframes default to a fade-up.",
         {"item_id": S, "component_id": S, "unit": {"type": "string", "enum": ["char", "word", "line"]}, "stagger_ms": N,
          "order": {"type": "string", "enum": ["forward", "reverse", "center", "random"]}, "seed": I, "duration_ms": N, "easing": PRESET,
          "keyframes": KF_SCHEMA}, ["component_id"])
    def _(tl, item, a):
        c = _comp(item, a["component_id"])
        if not (c.get("style") or {}).get("_content"):
            raise TimelineError("component has no text; set_style {_content: '...'} first")
        ta = {"unit": a.get("unit", "char"), "staggerMs": _num(a.get("stagger_ms", 40), "stagger_ms", 0), "order": a.get("order", "forward"),
              "durationMs": _num(a.get("duration_ms", 500), "duration_ms", 1), "easing": M.make_easing(a.get("easing", "ease-out")),
              "keyframes": _clean_keyframes(a.get("keyframes") or ANIMS["slide-up"])}
        if a.get("seed") is not None:
            ta["seed"] = a["seed"]
        c["textAnimator"] = ta
        return {}

    @row("add_particles", "Add a particle emitter (confetti/sparks/bubbles). Creates a new component unless component_id is given. "
         "count<=400, life_ms; speed=[min,max], gravity, size=[min,max], colors[], shape circle|square, loop, fade_out.",
         {"item_id": S, "component_id": S, "count": I, "life_ms": I, "spawn_ms": I, "loop": B, "origin_x": N, "origin_y": N, "angle": N,
          "spread": N, "speed": ARR, "gravity": N, "size": ARR, "colors": ARR, "shape": {"type": "string", "enum": ["circle", "square"]},
          "fade_out": B, "seed": I}, [])
    def _(tl, item, a):
        p: Dict[str, Any] = {"count": int(_num(a.get("count", 60), "count", 1, 400)), "lifeMs": _num(a.get("life_ms", 1500), "life_ms", 50)}
        for src, dst in (("spawn_ms", "spawnMs"), ("loop", "loop"), ("origin_x", "originX"), ("origin_y", "originY"), ("angle", "angle"),
                         ("spread", "spread"), ("speed", "speed"), ("gravity", "gravity"), ("size", "size"), ("colors", "colors"),
                         ("shape", "shape"), ("fade_out", "fadeOut"), ("seed", "seed")):
            if a.get(src) is not None:
                p[dst] = a[src]
        for k in ("speed", "size"):
            if k in p and not (isinstance(p[k], list) and len(p[k]) == 2):
                raise TimelineError(f"{k} must be [min, max]")
        c = _comp(item, a["component_id"]) if a.get("component_id") else _add(item, {"id": _dedupe_id(item, "particles"), "durationMs": int(p["lifeMs"]) + int(p.get("spawnMs", 0))})
        c["particles"] = p
        return {"component_id": c["id"]}

    @row("add_shader", "Add a shader background layer (id plasma|gradient|noise|rings|aurora; colors=[a,b]; uniforms{num}; blend CSS mode). "
         "Creates a component unless component_id given.",
         {"item_id": S, "component_id": S, "shader_id": {"type": "string", "enum": list(M.SHADER_IDS)}, "colors": ARR, "uniforms": OBJ,
          "blend": S, "duration_ms": I}, [])
    def _(tl, item, a):
        sh: Dict[str, Any] = {"id": a.get("shader_id", "gradient")}
        if sh["id"] not in M.SHADER_IDS:
            raise TimelineError(f"shader_id must be one of {M.SHADER_IDS}")
        if a.get("colors"):
            if len(a["colors"]) != 2:
                raise TimelineError("colors must be [colorA, colorB]")
            sh["colors"] = a["colors"]
        for k in ("uniforms", "blend"):
            if a.get(k):
                sh[k] = a[k]
        c = _comp(item, a["component_id"]) if a.get("component_id") else _add(item, {"id": _dedupe_id(item, "shader"), "durationMs": a.get("duration_ms", 3000), "iterationCount": "infinite"})
        c["shader"] = sh
        return {"component_id": c["id"]}

    @row("set_motion_blur", "Enable/disable motion blur on a component (samples 2-32, shutter_angle 0-360).",
         {"item_id": S, "component_id": S, "enabled": B, "samples": I, "shutter_angle": N}, ["component_id"])
    def _(tl, item, a):
        c = _comp(item, a["component_id"])
        if a.get("enabled") is False:
            c.pop("motionBlur", None)
        else:
            c["motionBlur"] = {"samples": int(_num(a.get("samples", 8), "samples", 2, 32)),
                               "shutterAngle": _num(a.get("shutter_angle", 180), "shutter_angle", 0, 360)}
        return {}

    @row("remove_effect", "Remove an effect from a component: masks|matte|timeRemap|grade|textAnimator|particles|shader|motionBlur.",
         {"item_id": S, "component_id": S, "effect": {"type": "string", "enum": ["masks", "matte", "timeRemap", "grade", "textAnimator", "particles", "shader", "motionBlur"]}},
         ["component_id", "effect"])
    def _(tl, item, a):
        c = _comp(item, a["component_id"])
        if a["effect"] not in ("masks", "matte", "timeRemap", "grade", "textAnimator", "particles", "shader", "motionBlur"):
            raise TimelineError("unknown effect")
        c.pop(a["effect"], None)
        return {}

    # -- item level -----------------------------------------------------------
    @row("set_artboard", "Set the design canvas (px) the motion is authored on; it is scaled to fit the video frame. Default 640x360.",
         {"item_id": S, "width": I, "height": I, "background": S}, ["width", "height"], "any")
    def _(tl, item, a):
        ab = {"width": _num(a["width"], "width", 16, 8192), "height": _num(a["height"], "height", 16, 8192)}
        if a.get("background"):
            ab["background"] = a["background"]
        item.motion["artboard"] = ab
        return {"artboard": ab}

    @row("apply_brand_tokens", "Store brand tokens (e.g. {accent:'#EE8F63', text:'#fff', font:'Inter'}); '$name' strings in styles/keyframes resolve to them. "
         "bind=true rewires existing backgroundColor -> $accent and text colour -> $text.",
         {"item_id": S, "tokens": OBJ, "bind": B}, ["tokens"], "any")
    def _(tl, item, a):
        toks = a["tokens"]
        if not toks or any(not isinstance(v, (str, int, float)) for v in toks.values()):
            raise TimelineError("tokens must be a non-empty {name: string|number} map")
        item.motion["tokens"] = {**(item.motion.get("tokens") or {}), **toks}
        if item.templateId and not item.motion.get("components"):
            item.params = {**(item.params or {}), "tokens": {**((item.params or {}).get("tokens") or {}), **toks}}
            for src, dst in (("accent", "accent"), ("text", "color")):
                if src in toks:
                    item.params[dst] = toks[src]
        bound = 0
        if a.get("bind"):
            for c in item.motion.get("components", []):
                st = c.setdefault("style", {})
                if "accent" in toks and "backgroundColor" in st:
                    st["backgroundColor"], bound = "$accent", bound + 1
                if "text" in toks and st.get("_content"):
                    st["color"], bound = "$text", bound + 1
                if "font" in toks and st.get("_content"):
                    st["fontFamily"], bound = "$font", bound + 1
        return {"tokens": item.motion["tokens"], "bound": bound}

    @row("stagger_components", "Offset component start times: delay = start_ms + i * step_ms (order reverse/center supported). "
         "component_ids omitted = all non-null components.",
         {"item_id": S, "component_ids": {"type": "array", "items": S}, "step_ms": I, "start_ms": I,
          "order": {"type": "string", "enum": ["forward", "reverse", "center"]}}, ["step_ms"])
    def _(tl, item, a):
        ids = a.get("component_ids") or [c["id"] for c in _spec(item)["components"] if not c.get("isNull")]
        comps = [_comp(item, i) for i in ids]
        step, start = _num(a["step_ms"], "step_ms", 0), _num(a.get("start_ms", 0), "start_ms", 0)
        order = a.get("order", "forward")
        n = len(comps)
        for i, c in enumerate(comps):
            rank = {"forward": i, "reverse": n - 1 - i, "center": abs(i - (n - 1) / 2) * 2}[order]
            c["delayMs"] = round(start + rank * step)
        return {"staggered": n, "endMs": M.spec_end_ms(_spec(item))}

    @row("scale_motion_time", "Speed the whole motion up/down: factor 2 = twice as fast (scales every duration and delay).",
         {"item_id": S, "factor": N}, ["factor"])
    def _(tl, item, a):
        f = _num(a["factor"], "factor", 0.1, 10)
        for c in _spec(item)["components"]:
            c["durationMs"] = max(1, round(c["durationMs"] / f))
            c["delayMs"] = round(c.get("delayMs", 0) / f)
        return {"endMs": M.spec_end_ms(_spec(item))}

    @row("fit_item_duration", "Set the item's timeline duration to the end of its animation (plus hold_sec).",
         {"item_id": S, "hold_sec": N}, [], "any")
    def _(tl, item, a):
        if item.motion.get("components"):
            end = M.spec_end_ms(item.motion)
        else:
            info = next((t for t in M.catalog() if t["id"] == item.templateId), None)
            if info is None:
                raise TimelineError("item has no components and no known template")
            p = item.params or {}
            end = info["durationMs"] / (p.get("speed") or 1) + p.get("delayMs", 0)
        item.durationInFrames = max(1, math.ceil((end / 1000 + _num(a.get("hold_sec", 0), "hold_sec", 0)) * tl.fps))
        return {"duration_sec": round(item.durationInFrames / tl.fps, 2)}

    @row("set_template_params", "Change a template item's params: text, texts, color, accent, fontSize, speed, durationMs, delayMs, loop, tokens.",
         {"item_id": S, "params": OBJ}, ["params"], "any")
    def _(tl, item, a):
        if not item.templateId or item.motion.get("components"):
            raise TimelineError("this item has explicit components; edit them with update_component / set_style")
        bad = [k for k in a["params"] if k not in M.TEMPLATE_PARAM_KEYS]
        if bad:
            raise TimelineError(f"unknown template params {bad}; allowed {sorted(M.TEMPLATE_PARAM_KEYS)}")
        item.params = {**(item.params or {}), **a["params"]}
        return {"params": item.params}

    return rows


def _clean_keyframes_mask(kfs: list) -> list:
    out = []
    for k in kfs:
        _num(k.get("offset"), "mask keyframe offset", 0, 1)
        if not isinstance(k.get("properties"), dict):
            raise TimelineError("mask keyframes need {offset, properties}")
        out.append({"offset": k["offset"], "properties": k["properties"], **({"easing": k["easing"]} if k.get("easing") else {})})
    return M.sort_keyframes(out)


# ── tool assembly ────────────────────────────────────────────────────────────

def motion_tools(tc, edit: Callable, load: Callable, frames: Callable) -> List[ToolDefinition]:
    rows = build_rows(frames, None)
    tools: List[ToolDefinition] = []

    def resolve(tl: Timeline, item_id: str):
        if item_id:
            _, it = tl.find(item_id)
            if it.type != "motion":
                raise TimelineError(f"'{item_id}' is a {it.type} item, not a motion item")
            return it
        motion = [it for t in tl.tracks for it in t.items if it.type == "motion"]
        if len(motion) == 1:
            return motion[0]
        raise TimelineError("item_id is required" + (f" (motion items: {[i.id for i in motion]})" if motion else "; create one first"))

    def make(r: Row) -> ToolDefinition:
        allowed = set(r.props) | ({"item_id"} if r.kind != "create" else set())

        @edit
        async def run(tl: Timeline, **a):
            unknown = [k for k in a if k not in allowed]
            if unknown:
                raise TimelineError(f"unknown argument(s) {unknown}; allowed {sorted(allowed)}")
            missing = [k for k in r.required if a.get(k) is None]
            if missing:
                raise TimelineError(f"missing required argument(s) {missing}")
            try:
                if r.kind == "create":
                    return r.fn(tl, a)
                item = resolve(tl, a.pop("item_id", ""))
                if r.kind == "item" and item.templateId and not item.motion.get("components"):
                    raise TimelineError("this item is a template instance with no explicit components: tune it with set_template_params, "
                                        "or create_motion_item and build components yourself")
                before = M.hard_errors(tl.item_to_dict(item), tl.fps)
                extra = r.fn(tl, item, a) or {}
                new = [i for i in M.review_spec(tl.item_to_dict(item), tl.fps)
                       if i["severity"] == "error" and (i["code"], i["component"], i["message"]) not in before]
                if new:
                    raise TimelineError(f"{new[0]['message']} -> fix: {new[0]['fix']}")
                tl.recompute_duration()
                return [{"op": "update", "item_id": item.id, "item": tl.item_to_dict(item)}], {"item_id": item.id, **extra}
            except (KeyError, TypeError, AttributeError, IndexError) as exc:
                raise TimelineError(f"bad arguments for {r.name}: {type(exc).__name__} {exc}") from exc

        props = dict(r.props) if r.kind == "create" else {"item_id": S, **r.props}
        return ToolDefinition(r.name, r.desc, {"type": "object", "properties": props, "required": r.required}, run)

    tools.extend(make(r) for r in rows)

    # ── read-only / planning tools ──
    async def list_motion_templates(category: str = "", search: str = "", limit: int = 30):
        try:
            return M.search_catalog(category, search, max(1, min(int(limit), 80)))
        except TimelineError as exc:
            return {"error": str(exc)}

    async def get_motion(item_id: str = ""):
        try:
            tl = await load()
            it = resolve(tl, item_id)
        except (TimelineError, LookupError) as exc:
            return {"error": str(exc)}
        d = tl.item_to_dict(it)
        comps = [{"id": c["id"], "text": (c.get("style") or {}).get("_content", "")[:40] or None, "start_ms": c.get("delayMs", 0),
                  "end_ms": M.component_end_ms(c, 0), "parent": c.get("parentId"), "keyframes": len(c.get("keyframes") or []),
                  "effects": [k for k in ("masks", "matte", "timeRemap", "grade", "textAnimator", "particles", "shader", "motionBlur") if c.get(k)]}
                 for c in d["motion"].get("components", [])]
        return {"item_id": it.id, "start_sec": round(it.from_ / tl.fps, 2), "duration_sec": round(it.durationInFrames / tl.fps, 2),
                "templateId": it.templateId, "params": it.params, "artboard": d["motion"].get("artboard"),
                "tokens": d["motion"].get("tokens"), "components": comps}

    async def review_motion(item_id: str = ""):
        try:
            tl = await load()
            items = [resolve(tl, item_id)] if item_id else [i for t in tl.tracks for i in t.items if i.type == "motion"]
        except (TimelineError, LookupError) as exc:
            return {"error": str(exc)}
        out = []
        for it in items:
            out += [{"item_id": it.id, **i} for i in M.review_spec(tl.item_to_dict(it), tl.fps)]
        errors = sum(i["severity"] == "error" for i in out)
        return {"ok": errors == 0, "errors": errors, "warnings": len(out) - errors, "issues": out[:40], "items_checked": len(items)}

    @edit
    async def autofix_motion(tl: Timeline, item_id: str = ""):
        """Apply the safe mechanical fixes: sort keyframes, detach missing/cyclic parents, drop dangling mattes, fit duration."""
        item = resolve(tl, item_id)
        fixed: List[str] = []
        spec = _spec(item)
        by_id = {c["id"]: c for c in spec["components"]}
        for c in spec["components"]:
            sk = M.sort_keyframes(c.get("keyframes") or [])
            if sk != (c.get("keyframes") or []):
                c["keyframes"] = sk
                fixed.append(f"sorted keyframes of {c['id']}")
            seen, cur = {c["id"]}, c.get("parentId")
            while cur:
                if cur not in by_id or cur in seen:
                    c["parentId"] = None
                    fixed.append(f"detached {c['id']} (bad parent '{cur}')")
                    break
                seen.add(cur)
                cur = by_id[cur].get("parentId")
            if c.get("matte") and c["matte"].get("sourceId") not in by_id:
                c.pop("matte")
                fixed.append(f"removed dangling matte on {c['id']}")
        if spec["components"] and any(i["code"] == "exceeds_item" for i in M.review_spec(tl.item_to_dict(item), tl.fps)):
            item.durationInFrames = max(1, math.ceil(M.spec_end_ms(spec) / 1000 * tl.fps))
            fixed.append("extended item duration to fit the animation")
        tl.recompute_duration()
        return [{"op": "update", "item_id": item.id, "item": tl.item_to_dict(item)}], {"item_id": item.id, "fixed": fixed}

    async def plan_motion(goal: str, steps: list):
        if not isinstance(steps, list) or not steps or not all(isinstance(s, str) and s.strip() for s in steps):
            return {"error": "steps must be a non-empty list of short strings"}
        if len(steps) > 12:
            return {"error": "keep the plan to 12 steps or fewer"}
        plan = {"goal": goal[:200], "steps": [{"text": s[:160], "status": "pending"} for s in steps]}
        tc.cache["motion_plan"] = plan
        tc.emit({"type": "plan_updated", "plan": plan})
        return {"ok": True, "steps": len(steps), "note": "Plan shown to the user. Now execute it step by step, then call review_motion."}

    async def recall_motion_recipe(name: str = "", texts: Optional[list] = None, color: str = "#f4f6fb", accent: str = "#EE8F63"):
        if not name:
            return {"recipes": M.list_recipes(),
                    "how": "recall_motion_recipe(name, texts) shows the concrete components; apply_motion_recipe adds them in one step."}
        try:
            r = M.build_recipe(name, texts, color, accent)
        except TimelineError as exc:
            return {"error": str(exc)}
        return {"name": name, "total_ms": r["total_ms"], "minSeconds": r["minSeconds"], "components": r["components"],
                "tip": "Adapt via update_component/set_style, or apply as-is with apply_motion_recipe."}

    @edit
    async def apply_motion_recipe(tl: Timeline, name: str, start_sec: float = 0, duration_sec: float = 0, texts: Optional[list] = None,
                                  color: str = "#f4f6fb", accent: str = "#EE8F63", item_id: str = ""):
        r = M.build_recipe(name, texts, color, accent)
        if item_id:  # append recipe components to an existing item
            item = resolve(tl, item_id)
            ids = {c["id"] for c in _spec(item)["components"]}
            for c in r["components"]:
                if c["id"] in ids:
                    c["id"] = M.new_component_id(_spec(item), c["id"])
                _add(item, c)
            return [{"op": "update", "item_id": item.id, "item": tl.item_to_dict(item)}], {"item_id": item.id, "components": len(r["components"])}
        dur = float(duration_sec or 0) or max(r["minSeconds"], round(r["total_ms"] / 1000 + 0.8, 2))
        item, ops = tl.add_item({"type": "motion", "from": frames(tl, start_sec), "durationInFrames": max(1, frames(tl, dur)),
                                 "motion": {"components": r["components"]}})
        return ops, {"item_id": item.id, "components": len(r["components"]), "duration_sec": round(dur, 2)}

    R = "read"
    tools += [
        ToolDefinition("list_motion_templates", "Search the 140 motion templates (tpl-*). category: entrance|emphasis|load|transition|exit; "
                       "search: words matched against name, tags, description. Returns id, name, durationMs.",
                       {"type": "object", "properties": {"category": {"type": "string", "enum": [""] + list(M.CATEGORIES)}, "search": S, "limit": I},
                        "required": []}, list_motion_templates, True),
        ToolDefinition("get_motion", "Compact view of a motion item: components with timing, parenting and effects (no keyframe dump).",
                       {"type": "object", "properties": {"item_id": S}, "required": []}, get_motion, True),
        ToolDefinition("review_motion", "Validate motion items: unknown properties, keyframe offsets, parenting cycles/missing parents, "
                       "durations beyond the item, overlapping text, bad easing/effects. Returns issues with concrete fixes. Run after building.",
                       {"type": "object", "properties": {"item_id": S}, "required": []}, review_motion, True),
        ToolDefinition("autofix_motion", "Apply the safe mechanical fixes found by review_motion (sort keyframes, detach bad parents, drop dangling mattes, fit duration).",
                       {"type": "object", "properties": {"item_id": S}, "required": []}, autofix_motion),
        ToolDefinition("plan_motion", "Record a short plan (goal + 3-8 steps) BEFORE building motion graphics; the user sees it live. Call once, then execute.",
                       {"type": "object", "properties": {"goal": S, "steps": {"type": "array", "items": S}}, "required": ["goal", "steps"]},
                       plan_motion, True),
        ToolDefinition("recall_motion_recipe", "Recall a proven motion recipe (kinetic_typography_intro, logo_reveal, lower_third, data_counter, title_card): "
                       "no name lists them; with name returns concrete component JSON to adapt.",
                       {"type": "object", "properties": {"name": {"type": "string", "enum": [""] + list(M.RECIPES)}, "texts": {"type": "array", "items": S},
                                                         "color": S, "accent": S}, "required": []}, recall_motion_recipe, True),
        ToolDefinition("apply_motion_recipe", "Add a recipe as a new motion item (or into item_id) at a start time. texts fill its text layers.",
                       {"type": "object", "properties": {"name": {"type": "string", "enum": list(M.RECIPES)}, "start_sec": N, "duration_sec": N,
                                                         "texts": {"type": "array", "items": S}, "color": S, "accent": S, "item_id": S},
                        "required": ["name"]}, apply_motion_recipe),
    ]
    return tools
