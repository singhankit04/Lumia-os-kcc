"""Pure helpers for the video agent's motion graphics tools: template catalog, recipes, spec editing and review.

The authoritative engine is TypeScript (video/src/motion); this module mirrors only the constraints Python can check
(property names, keyframe offsets, parenting, timing, easing presets) so the agent gets concrete fixes before rendering.
``runtime/motion_catalog.json`` is generated from ``listTemplates()`` (see apps/video_motion.py docstring).
"""
from __future__ import annotations

import copy
import json
from functools import lru_cache
from pathlib import Path
from typing import Any, Dict, List, Optional

from runtime.timeline import TimelineError

CATALOG_PATH = Path(__file__).with_name("motion_catalog.json")

TRANSFORM_PROPS = ("translateX", "translateY", "translateZ", "scale", "scaleX", "scaleY", "rotate", "rotateX", "rotateY",
                   "rotateZ", "skewX", "skewY")
OTHER_PROPS = ("opacity", "blur", "color", "backgroundColor", "width", "height", "borderRadius", "fontSize", "letterSpacing",
               "boxShadow", "clipPath")
GRADE_KEYS = ("exposure", "brightness", "contrast", "saturation", "hue", "temperature", "tint", "gamma", "invert", "sepia")
KEYFRAME_PROPS = set(TRANSFORM_PROPS) | set(OTHER_PROPS) | {f"grade.{g}" for g in GRADE_KEYS}
EASING_PRESETS = ("linear", "ease", "ease-in", "ease-out", "ease-in-out", "ease-in-quad", "ease-out-quad", "ease-in-out-quad",
                  "ease-in-cubic", "ease-out-cubic", "ease-in-out-cubic", "bounce", "back", "elastic", "snappy", "smooth", "soft")
DIRECTIONS = ("normal", "reverse", "alternate", "alternate-reverse")
FILL_MODES = ("none", "forwards", "backwards", "both")
SHADER_IDS = ("plasma", "gradient", "noise", "rings", "aurora")
COMPONENT_KEYS = {"id", "name", "templateId", "durationMs", "delayMs", "iterationCount", "direction", "fillMode", "easing",
                  "keyframes", "style", "orderIndex", "parentId", "position", "isNull", "hidden", "motionBlur", "masks",
                  "matte", "timeRemap", "grade", "textAnimator", "particles", "shader"}
TEMPLATE_PARAM_KEYS = {"text", "texts", "color", "accent", "fontSize", "speed", "durationMs", "delayMs", "loop", "idPrefix", "tokens"}
CATEGORIES = ("entrance", "emphasis", "load", "transition", "exit")


# ── catalog ──────────────────────────────────────────────────────────────────

@lru_cache(maxsize=1)
def catalog() -> List[dict]:
    return json.loads(CATALOG_PATH.read_text(encoding="utf-8"))


def catalog_ids() -> set:
    return {t["id"] for t in catalog()}


def search_catalog(category: str = "", search: str = "", limit: int = 40) -> dict:
    rows = catalog()
    if category:
        if category not in CATEGORIES:
            raise TimelineError(f"category must be one of {', '.join(CATEGORIES)}")
        rows = [t for t in rows if t["category"] == category]
    if search:
        words = search.lower().split()
        rows = [t for t in rows if all(w in f"{t['id']} {t['name']} {t['description']} {' '.join(t['tags'])}".lower() for w in words)]
    total = len(rows)
    out = [{"id": t["id"], "name": t["name"], "category": t["category"], "durationMs": t["durationMs"],
            "tags": t["tags"][:4]} for t in rows[:limit]]
    return {"total": total, "shown": len(out), "templates": out,
            "categories": {c: sum(t["category"] == c for t in catalog()) for c in CATEGORIES}}


# ── component helpers ────────────────────────────────────────────────────────

def normalize_component(c: dict, index: int = 0) -> dict:
    base = {"name": c.get("id", ""), "templateId": None, "durationMs": 800, "delayMs": 0, "iterationCount": 1,
            "direction": "normal", "fillMode": "forwards", "easing": {"type": "preset", "name": "ease-out"},
            "keyframes": [], "style": {}, "orderIndex": index, "parentId": None}
    base.update(copy.deepcopy(c))
    return base


def new_component_id(spec: dict, hint: str = "c") -> str:
    ids = {c.get("id") for c in spec.get("components", [])}
    n = len(ids) + 1
    while f"{hint}-{n}" in ids:
        n += 1
    return f"{hint}-{n}"


def get_component(spec: dict, cid: str) -> dict:
    for c in spec.get("components", []):
        if c.get("id") == cid:
            return c
    ids = [c.get("id") for c in spec.get("components", [])]
    raise TimelineError(f"component '{cid}' not found; components: {ids[:20]}")


def easing_ok(e: Any) -> Optional[str]:
    if not isinstance(e, dict):
        return "easing must be an object like {type:'preset',name:'ease-out'}"
    t = e.get("type")
    if t == "preset":
        return None if e.get("name") in EASING_PRESETS else f"unknown easing preset '{e.get('name')}'"
    if t == "bezier":
        p1, p2 = e.get("p1"), e.get("p2")
        ok = all(isinstance(p, list) and len(p) == 2 and all(isinstance(v, (int, float)) for v in p) for p in (p1, p2))
        return None if ok and 0 <= p1[0] <= 1 and 0 <= p2[0] <= 1 else "bezier needs p1,p2 as [x,y] with x in 0..1"
    if t == "spring":
        return None if all(isinstance(e.get(k), (int, float)) and e[k] > 0 for k in ("stiffness", "damping")) \
            else "spring needs positive stiffness and damping"
    return "easing.type must be preset, bezier or spring"


def make_easing(preset: str = "", bezier: Optional[list] = None, spring: Optional[dict] = None) -> dict:
    if bezier:
        e = {"type": "bezier", "p1": list(bezier[:2]), "p2": list(bezier[2:4])}
    elif spring:
        e = {"type": "spring", "stiffness": spring.get("stiffness", 170), "damping": spring.get("damping", 18),
             "mass": spring.get("mass", 1)}
    else:
        e = {"type": "preset", "name": preset or "ease-out"}
    err = easing_ok(e)
    if err:
        raise TimelineError(err)
    return e


def sort_keyframes(kfs: list) -> list:
    return sorted(kfs, key=lambda k: k.get("offset", 0) if isinstance(k, dict) else 0)


def component_end_ms(c: dict, item_ms: float) -> float:
    it = c.get("iterationCount", 1)
    n = 1 if it == "infinite" else (it if isinstance(it, (int, float)) else 1)
    return c.get("delayMs", 0) + c.get("durationMs", 800) * n


def spec_end_ms(spec: dict) -> float:
    return max((component_end_ms(c, 0) for c in spec.get("components", [])), default=0)


# ── validation / review ──────────────────────────────────────────────────────

def _issue(sev: str, code: str, cid: Optional[str], message: str, fix: str) -> dict:
    return {"severity": sev, "code": code, "component": cid, "message": message, "fix": fix}


def review_spec(item: dict, fps: int = 30) -> List[dict]:
    """Return a list of {severity: error|warning, code, component, message, fix}. ``item`` is a timeline motion item dict."""
    issues: List[dict] = []
    spec = item.get("motion") or {}
    comps = spec.get("components") or []
    item_ms = item.get("durationInFrames", 30) / fps * 1000
    tid = item.get("templateId")
    if not comps:
        if not tid:
            issues.append(_issue("error", "empty", None, "motion item has no components and no templateId",
                                 "call add_motion_template or add_component / apply_motion_recipe"))
        elif tid not in catalog_ids():
            issues.append(_issue("error", "unknown_template", None, f"templateId '{tid}' does not exist",
                                 "call list_motion_templates and pick an id that starts with tpl-"))
        for k in (item.get("params") or {}):
            if k not in TEMPLATE_PARAM_KEYS:
                issues.append(_issue("warning", "unknown_param", None, f"template param '{k}' is ignored",
                                     f"use one of {sorted(TEMPLATE_PARAM_KEYS)} via set_template_params"))
        info = next((t for t in catalog() if t["id"] == tid), None)
        if info and info["durationMs"] > item_ms + 1:
            issues.append(_issue("warning", "exceeds_item", None,
                                 f"template runs {info['durationMs']}ms but the item is {round(item_ms)}ms (it will be cut)",
                                 "increase the item duration or pass params.speed / params.durationMs"))
        return issues

    ids = [c.get("id") for c in comps]
    seen: set = set()
    for cid in ids:
        if cid in seen:
            issues.append(_issue("error", "duplicate_id", cid, f"component id '{cid}' is used twice",
                                 "remove one with remove_component or give it a new id via update_component"))
        seen.add(cid)
    by_id = {c.get("id"): c for c in comps}
    ab = spec.get("artboard")
    if ab is not None and not (isinstance(ab, dict) and ab.get("width", 0) > 0 and ab.get("height", 0) > 0):
        issues.append(_issue("error", "bad_artboard", None, "artboard needs positive width and height", "call set_artboard"))

    for c in comps:
        cid = c.get("id")
        for k in c:
            if k not in COMPONENT_KEYS:
                issues.append(_issue("warning", "unknown_field", cid, f"unknown component field '{k}' is ignored",
                                     "use update_component / set_style (CSS goes in style)"))
        if not isinstance(c.get("durationMs", 1), (int, float)) or c.get("durationMs", 1) <= 0:
            issues.append(_issue("error", "bad_duration", cid, "durationMs must be > 0", f"set_timing {cid} duration_ms=800"))
        if c.get("direction", "normal") not in DIRECTIONS or c.get("fillMode", "forwards") not in FILL_MODES:
            issues.append(_issue("error", "bad_timing_enum", cid, "invalid direction or fillMode", "call set_timing with valid values"))
        err = easing_ok(c["easing"]) if "easing" in c else None
        if err:
            issues.append(_issue("error", "bad_easing", cid, err, f"set_easing {cid} preset='ease-out'"))
        prev = -1.0
        for i, k in enumerate(c.get("keyframes") or []):
            off = k.get("offset") if isinstance(k, dict) else None
            if not isinstance(off, (int, float)) or not 0 <= off <= 1:
                issues.append(_issue("error", "bad_offset", cid, f"keyframe {i} offset {off!r} must be a number in 0..1",
                                     f"set_keyframes {cid} with offsets between 0 and 1"))
                continue
            if off < prev:
                issues.append(_issue("warning", "unsorted_keyframes", cid, "keyframes are not sorted by offset", "call set_keyframes (it sorts them)"))
            prev = off
            for p in (k.get("properties") or {}):
                if p not in KEYFRAME_PROPS:
                    close = [q for q in sorted(KEYFRAME_PROPS) if q.lower().startswith(p[:3].lower())][:4]
                    issues.append(_issue("error", "unknown_property", cid, f"keyframe property '{p}' is not animatable",
                                         f"use one of {close or sorted(KEYFRAME_PROPS)[:8]} (CSS other than these goes in style)"))
            if k.get("easing") and easing_ok(k["easing"]):
                issues.append(_issue("error", "bad_easing", cid, f"keyframe {i}: {easing_ok(k['easing'])}", "set_easing with keyframe_offset"))
        kfs = c.get("keyframes") or []
        if kfs and len(kfs) == 1 and kfs[0].get("offset") not in (0, 1):
            issues.append(_issue("warning", "single_keyframe", cid, "one keyframe in the middle has no start/end state",
                                 "add keyframes at offset 0 and 1"))
        # parenting
        pid = c.get("parentId")
        if pid:
            if pid not in by_id:
                issues.append(_issue("error", "missing_parent", cid, f"parentId '{pid}' does not exist",
                                     f"parent_component {cid} parent_id='' to detach, or add the parent first"))
            else:
                chain, cur = {cid}, pid
                while cur:
                    if cur in chain:
                        issues.append(_issue("error", "parent_cycle", cid, f"parenting cycle through '{cur}'",
                                             f"parent_component {cid} parent_id=''"))
                        break
                    chain.add(cur)
                    cur = (by_id.get(cur) or {}).get("parentId")
        m = c.get("matte")
        if m and m.get("sourceId") not in by_id:
            issues.append(_issue("error", "missing_matte", cid, f"matte source '{m.get('sourceId')}' not found",
                                 "set_matte with an existing component id, or clear it with source_id=''"))
        for mk in c.get("masks") or []:
            if (mk.get("shape") or {}).get("type") not in ("rect", "ellipse", "polygon", "path"):
                issues.append(_issue("error", "bad_mask", cid, f"mask '{mk.get('id')}' has an invalid shape", "add_mask with shape_type rect|ellipse|polygon|path"))
        tr = c.get("timeRemap")
        if tr:
            pts = tr.get("points") or []
            if any(not isinstance(p, list) or len(p) != 2 for p in pts) or [p[0] for p in pts] != sorted(p[0] for p in pts):
                issues.append(_issue("error", "bad_time_remap", cid, "timeRemap.points must be [localMs, sourceMs] pairs sorted by localMs",
                                     "call set_time_remap with ascending points"))
            if tr.get("rate") is not None and tr["rate"] <= 0:
                issues.append(_issue("error", "bad_time_remap", cid, "timeRemap.rate must be > 0", "set_time_remap rate=1"))
        if c.get("shader") and c["shader"].get("id") not in (None, *SHADER_IDS) and not c["shader"].get("fragment"):
            issues.append(_issue("error", "bad_shader", cid, f"unknown shader id '{c['shader'].get('id')}'", f"use one of {SHADER_IDS}"))
        pc = c.get("particles")
        if pc and (pc.get("count", 0) > 400 or pc.get("count", 1) < 1):
            issues.append(_issue("warning", "particles_heavy", cid, f"particle count {pc.get('count')} is outside 1..400",
                                 "add_particles with count <= 400 for smooth renders"))
        ta = c.get("textAnimator")
        if ta and not (c.get("style") or {}).get("_content"):
            issues.append(_issue("warning", "animator_no_text", cid, "textAnimator needs style._content text", "set_style with {_content: '...'}"))
        if ta and not ta.get("keyframes"):
            issues.append(_issue("error", "animator_no_keyframes", cid, "textAnimator.keyframes is empty", "add_text_animator with keyframes"))
        end = component_end_ms(c, item_ms)
        if c.get("iterationCount") != "infinite" and end > item_ms + 1:
            issues.append(_issue("warning", "exceeds_item", cid,
                                 f"ends at {round(end)}ms but the item lasts {round(item_ms)}ms; the tail is cut",
                                 f"fit_item_duration (to {round(spec_end_ms(spec))}ms) or set_timing {cid} with a shorter duration/delay"))
        fs = (c.get("style") or {}).get("fontSize")
        if (c.get("style") or {}).get("_content") and isinstance(fs, (int, float)) and fs < 14:
            issues.append(_issue("warning", "tiny_text", cid, f"fontSize {fs} is hard to read on the artboard", f"set_style {cid} fontSize=24"))

    # overlapping text: same area, overlapping time
    texts = [c for c in comps if (c.get("style") or {}).get("_content") and not c.get("hidden") and not c.get("parentId")]
    for i, a in enumerate(texts):
        for b in texts[i + 1:]:
            if component_end_ms(a, item_ms) <= b.get("delayMs", 0) or component_end_ms(b, item_ms) <= a.get("delayMs", 0):
                continue
            ax, ay = _anchor(a)
            bx, by = _anchor(b)
            fs = max(_fs(a), _fs(b))
            if abs(ax - bx) < fs * 2 and abs(ay - by) < fs * 0.9:
                issues.append(_issue("warning", "overlapping_text", a["id"],
                                     f"'{a['id']}' and '{b['id']}' sit at nearly the same place while both visible",
                                     f"move one with update_component position, e.g. y offset {round(fs * 1.2)}, or stagger with set_timing delay"))
    return issues


def _fs(c: dict) -> float:
    v = (c.get("style") or {}).get("fontSize", 24)
    return float(v) if isinstance(v, (int, float)) else 24.0


def _anchor(c: dict) -> tuple:
    p = c.get("position") or {}
    x, y = float(p.get("x", 0)), float(p.get("y", 0))
    last = (c.get("keyframes") or [{}])[-1].get("properties", {}) if c.get("keyframes") else {}
    tx, ty = last.get("translateX", 0), last.get("translateY", 0)
    return x + (tx if isinstance(tx, (int, float)) else 0), y + (ty if isinstance(ty, (int, float)) else 0)


def hard_errors(item: dict, fps: int = 30) -> set:
    return {(i["code"], i["component"], i["message"]) for i in review_spec(item, fps) if i["severity"] == "error"}


# ── recipes ──────────────────────────────────────────────────────────────────

def _kf(offset: float, **props: Any) -> dict:
    return {"offset": offset, "properties": props}


def _comp(cid: str, order: int, **kw: Any) -> dict:
    c = normalize_component({"id": cid, "name": kw.pop("name", cid)}, order)
    c.update(kw)
    return c


def _recipe_kinetic(texts: List[str], color: str, accent: str, **_: Any) -> dict:
    words = (texts[0] if texts else "Make it move").split()[:6] or ["Make"]
    comps = []
    for i, w in enumerate(words):
        comps.append(_comp(f"word-{i + 1}", i, durationMs=700, delayMs=120 * i, easing={"type": "preset", "name": "back"},
                           keyframes=[_kf(0, translateY=60, scale=0.6, opacity=0), _kf(1, translateY=0, scale=1, opacity=1)],
                           position={"x": round((i - (len(words) - 1) / 2) * 120), "y": 0},
                           style={"_content": w, "fontSize": 44, "fontWeight": 800, "color": color if i % 2 == 0 else accent}))
    comps.append(_comp("underline", len(words), durationMs=600, delayMs=120 * len(words), easing={"type": "preset", "name": "ease-out-cubic"},
                       keyframes=[_kf(0, scaleX=0, opacity=0), _kf(1, scaleX=1, opacity=1)], position={"x": 0, "y": 50},
                       style={"width": 320, "height": 6, "backgroundColor": accent, "borderRadius": 3}))
    return {"components": comps, "total_ms": 120 * len(words) + 700}


def _recipe_logo(texts: List[str], color: str, accent: str, **_: Any) -> dict:
    name = texts[0] if texts else "BRAND"
    comps = [
        _comp("ring", 0, durationMs=900, easing={"type": "preset", "name": "ease-out-cubic"},
              keyframes=[_kf(0, scale=0.2, opacity=0, rotate=-90), _kf(1, scale=1, opacity=1, rotate=0)],
              style={"width": 120, "height": 120, "borderRadius": 60, "borderColor": accent, "borderWidth": 6, "borderStyle": "solid"}),
        _comp("mark", 1, durationMs=700, delayMs=250, easing={"type": "preset", "name": "back"},
              keyframes=[_kf(0, scale=0, opacity=0), _kf(1, scale=1, opacity=1)],
              style={"width": 56, "height": 56, "borderRadius": 14, "backgroundColor": accent}),
        _comp("wordmark", 2, durationMs=700, delayMs=600, easing={"type": "preset", "name": "ease-out-cubic"},
              keyframes=[_kf(0, translateY=20, opacity=0, letterSpacing=12), _kf(1, translateY=0, opacity=1, letterSpacing=4)],
              position={"x": 0, "y": 110}, style={"_content": name, "fontSize": 36, "fontWeight": 700, "color": color}),
    ]
    return {"components": comps, "total_ms": 1300}


def _recipe_lower_third(texts: List[str], color: str, accent: str, **_: Any) -> dict:
    title = texts[0] if texts else "Speaker Name"
    sub = texts[1] if len(texts) > 1 else "Title or role"
    comps = [
        _comp("bar", 0, durationMs=500, easing={"type": "preset", "name": "ease-out-cubic"}, position={"x": -150, "y": 110},
              keyframes=[_kf(0, translateX=-60, opacity=0), _kf(1, translateX=0, opacity=1)],
              style={"width": 6, "height": 64, "backgroundColor": accent}),
        _comp("title", 1, durationMs=500, delayMs=150, easing={"type": "preset", "name": "ease-out-cubic"}, position={"x": -60, "y": 95},
              keyframes=[_kf(0, translateX=-40, opacity=0), _kf(1, translateX=0, opacity=1)],
              style={"_content": title, "fontSize": 28, "fontWeight": 700, "color": color}),
        _comp("subtitle", 2, durationMs=500, delayMs=300, easing={"type": "preset", "name": "ease-out-cubic"}, position={"x": -60, "y": 128},
              keyframes=[_kf(0, translateX=-40, opacity=0), _kf(1, translateX=0, opacity=1)],
              style={"_content": sub, "fontSize": 18, "color": "#cfd6e4"}),
    ]
    return {"components": comps, "total_ms": 800}


def _recipe_counter(texts: List[str], color: str, accent: str, **_: Any) -> dict:
    value = texts[0] if texts else "1,250"
    label = texts[1] if len(texts) > 1 else "Happy customers"
    comps = [
        _comp("number", 0, durationMs=1200, easing={"type": "preset", "name": "ease-out-cubic"},
              keyframes=[_kf(0, translateY=30, opacity=0, scale=0.8), _kf(1, translateY=0, opacity=1, scale=1)],
              style={"_content": value, "fontSize": 96, "fontWeight": 800, "color": accent},
              textAnimator={"unit": "char", "staggerMs": 60, "durationMs": 500, "order": "forward",
                            "easing": {"type": "preset", "name": "ease-out"},
                            "keyframes": [_kf(0, translateY=40, opacity=0), _kf(1, translateY=0, opacity=1)]}),
        _comp("label", 1, durationMs=600, delayMs=700, position={"x": 0, "y": 100},
              keyframes=[_kf(0, translateY=16, opacity=0), _kf(1, translateY=0, opacity=1)],
              style={"_content": label, "fontSize": 24, "color": color}),
    ]
    return {"components": comps, "total_ms": 1300}


def _recipe_title_card(texts: List[str], color: str, accent: str, **_: Any) -> dict:
    title = texts[0] if texts else "Title Card"
    sub = texts[1] if len(texts) > 1 else "A subtitle goes here"
    comps = [
        _comp("backdrop", 0, durationMs=1000, easing={"type": "preset", "name": "ease-out"},
              keyframes=[_kf(0, opacity=0), _kf(1, opacity=0.9)],
              style={"width": 560, "height": 220, "borderRadius": 16, "backgroundColor": "#101521"}),
        _comp("title", 1, durationMs=800, delayMs=250, easing={"type": "preset", "name": "ease-out-cubic"}, position={"x": 0, "y": -20},
              keyframes=[_kf(0, translateY=30, opacity=0), _kf(1, translateY=0, opacity=1)],
              style={"_content": title, "fontSize": 52, "fontWeight": 800, "color": color}),
        _comp("rule", 2, durationMs=600, delayMs=500, easing={"type": "preset", "name": "ease-out-cubic"}, position={"x": 0, "y": 22},
              keyframes=[_kf(0, scaleX=0), _kf(1, scaleX=1)], style={"width": 120, "height": 4, "backgroundColor": accent}),
        _comp("subtitle", 3, durationMs=700, delayMs=700, easing={"type": "preset", "name": "ease-out-cubic"}, position={"x": 0, "y": 56},
              keyframes=[_kf(0, translateY=16, opacity=0), _kf(1, translateY=0, opacity=1)],
              style={"_content": sub, "fontSize": 22, "color": "#a9b4c8"}),
    ]
    return {"components": comps, "total_ms": 1400}


RECIPES: Dict[str, dict] = {
    "kinetic_typography_intro": {"build": _recipe_kinetic, "texts": "1 text: the phrase (up to 6 words, each pops in)",
                                 "use": "punchy opening hook, 2-3s", "minSeconds": 2.5},
    "logo_reveal": {"build": _recipe_logo, "texts": "1 text: brand name", "use": "intro/outro sting, ~2.5s", "minSeconds": 2.5},
    "lower_third": {"build": _recipe_lower_third, "texts": "2 texts: name, role", "use": "name tag over footage, ~4s", "minSeconds": 3.0},
    "data_counter": {"build": _recipe_counter, "texts": "2 texts: big value (e.g. '1,250'), label", "use": "stat callout, ~3s", "minSeconds": 2.5},
    "title_card": {"build": _recipe_title_card, "texts": "2 texts: title, subtitle", "use": "section/opening card, ~3.5s", "minSeconds": 3.0},
}


def list_recipes() -> List[dict]:
    return [{"name": k, "texts": v["texts"], "use": v["use"], "minSeconds": v["minSeconds"]} for k, v in RECIPES.items()]


def build_recipe(name: str, texts: Optional[List[str]] = None, color: str = "#f4f6fb", accent: str = "#EE8F63") -> dict:
    if name not in RECIPES:
        raise TimelineError(f"unknown recipe '{name}'; choose one of {', '.join(RECIPES)}")
    out = RECIPES[name]["build"](texts or [], color, accent)
    out["minSeconds"] = RECIPES[name]["minSeconds"]
    return out
