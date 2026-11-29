"""Tabular-data tools for the Data app: profile, clean, summarize and chart-spec user files without a sandbox run.

Pure standard library (csv/json), bounded by size and row caps, so they work on uploaded CSV/TSV/JSON files directly.
"""
from __future__ import annotations

import csv
import io
import json
import statistics
from typing import Any, Dict, List, Optional, Tuple

from runtime.tools import ToolContext, ToolDefinition

MAX_BYTES = 8_000_000
MAX_ROWS = 100_000
AGGS = ("count", "sum", "mean", "min", "max", "median")
CHART_TYPES = ("bar", "line", "pie", "scatter", "histogram")
MAX_CHART_POINTS = 200


def _schema(props: dict, required: list | None = None) -> dict:
    return {"type": "object", "properties": props, "required": required or []}


def parse_table(filename: str, raw: bytes) -> Tuple[List[str], List[Dict[str, str]]]:
    """Parse CSV/TSV/JSON (array of objects) bytes into (columns, rows). Raises ValueError for unsupported input."""
    if len(raw) > MAX_BYTES:
        raise ValueError(f"file is larger than {MAX_BYTES // 1_000_000} MB; use load_dataset + run_python instead")
    text = raw.decode("utf-8-sig", errors="replace")
    name = filename.lower()
    if name.endswith(".json"):
        data = json.loads(text)
        if isinstance(data, dict):
            data = next((v for v in data.values() if isinstance(v, list)), [data])
        if not isinstance(data, list) or not all(isinstance(r, dict) for r in data):
            raise ValueError("JSON must be an array of objects")
        cols: List[str] = []
        for r in data[:MAX_ROWS]:
            for k in r:
                if k not in cols:
                    cols.append(str(k))
        rows = [{c: ("" if r.get(c) is None else str(r.get(c))) for c in cols} for r in data[:MAX_ROWS]]
        return cols, rows
    if not name.endswith((".csv", ".tsv", ".txt")):
        raise ValueError("supported table formats: .csv, .tsv, .json")
    delim = "\t" if name.endswith(".tsv") else None
    if delim is None:
        try:
            delim = csv.Sniffer().sniff(text[:4096], delimiters=",;\t|").delimiter
        except csv.Error:
            delim = ","
    reader = csv.reader(io.StringIO(text), delimiter=delim)
    try:
        header = next(reader)
    except StopIteration:
        raise ValueError("file is empty")
    cols = []
    for i, h in enumerate(header):
        h = h.strip() or f"column_{i + 1}"
        base, n = h, 2
        while h in cols:
            h, n = f"{base}_{n}", n + 1
        cols.append(h)
    rows = []
    for rec in reader:
        if not any(c.strip() for c in rec):
            continue
        rec = (rec + [""] * len(cols))[:len(cols)]
        rows.append(dict(zip(cols, rec)))
        if len(rows) >= MAX_ROWS:
            break
    return cols, rows


def to_number(v: Any) -> Optional[float]:
    if v is None:
        return None
    s = str(v).strip().replace(",", "").replace("$", "").replace("%", "")
    if not s:
        return None
    try:
        return float(s)
    except ValueError:
        return None


def column_kind(values: List[str]) -> str:
    filled = [v for v in values if v.strip()]
    if not filled:
        return "empty"
    nums = sum(1 for v in filled if to_number(v) is not None)
    return "number" if nums / len(filled) >= 0.75 else "text"


def profile(cols: List[str], rows: List[Dict[str, str]], sample: int = 5) -> dict:
    out = []
    for c in cols:
        vals = [r[c] for r in rows]
        kind = column_kind(vals)
        blanks = sum(1 for v in vals if not v.strip())
        info: Dict[str, Any] = {"name": c, "type": kind, "missing": blanks, "unique": len({v for v in vals if v.strip()})}
        if kind == "number":
            nums = [n for n in (to_number(v) for v in vals) if n is not None]
            info.update(min=min(nums), max=max(nums), mean=round(statistics.fmean(nums), 4), median=statistics.median(nums))
        else:
            counts: Dict[str, int] = {}
            for v in vals:
                if v.strip():
                    counts[v] = counts.get(v, 0) + 1
            info["top"] = [{"value": k[:60], "count": n} for k, n in sorted(counts.items(), key=lambda kv: -kv[1])[:3]]
        out.append(info)
    return {"rows": len(rows), "columns": out, "sample": rows[:max(1, min(sample, 20))]}


def aggregate(rows: List[Dict[str, str]], group_by: str, value: str, agg: str) -> List[dict]:
    groups: Dict[str, List[float]] = {}
    for r in rows:
        key = r.get(group_by, "")
        if agg == "count":
            groups.setdefault(key, []).append(1.0)
            continue
        n = to_number(r.get(value))
        if n is not None:
            groups.setdefault(key, []).append(n)
    fn = {"count": len, "sum": sum, "mean": statistics.fmean, "min": min, "max": max, "median": statistics.median}[agg]
    return [{group_by: k, f"{agg}_{value}" if agg != "count" else "count": round(float(fn(v)), 4)} for k, v in groups.items()]


def tabular_tools(tc: ToolContext) -> List[ToolDefinition]:
    data, uid = tc.services.data, tc.user_id
    S, I, B = {"type": "string"}, {"type": "integer"}, {"type": "boolean"}

    async def _load(asset_id: str):
        found = await data.read_asset_bytes(uid, asset_id)
        if found is None:
            return None, {"error": "file not found"}
        doc, raw = found
        try:
            cols, rows = parse_table(doc["filename"], raw)
        except (ValueError, json.JSONDecodeError) as exc:
            return None, {"error": str(exc), "filename": doc["filename"]}
        return (doc, cols, rows), None

    async def profile_table(asset_id: str, sample: int = 5):
        loaded, err = await _load(asset_id)
        if err:
            return err
        doc, cols, rows = loaded
        return {"filename": doc["filename"], **profile(cols, rows, int(sample))}

    async def clean_table(asset_id: str, drop_duplicates: bool = True, trim_whitespace: bool = True,
                          drop_empty_rows: bool = True, fill_missing: dict | None = None, drop_columns: list | None = None,
                          rename: dict | None = None, output_name: str = ""):
        loaded, err = await _load(asset_id)
        if err:
            return err
        doc, cols, rows = loaded
        before = len(rows)
        drop = set(drop_columns or [])
        unknown = [c for c in list(drop) + list((fill_missing or {}) | (rename or {})) if c not in cols]
        if unknown:
            return {"error": f"unknown columns: {sorted(set(unknown))}", "columns": cols}
        cols = [c for c in cols if c not in drop]
        out, seen = [], set()
        for r in rows:
            r = {c: (r[c].strip() if trim_whitespace else r[c]) for c in cols}
            for c, fill in (fill_missing or {}).items():
                if c in r and not r[c].strip():
                    r[c] = str(fill)
            if drop_empty_rows and not any(v.strip() for v in r.values()):
                continue
            key = tuple(r.values())
            if drop_duplicates and key in seen:
                continue
            seen.add(key)
            out.append(r)
        names = {c: (rename or {}).get(c, c) for c in cols}
        buf = io.StringIO()
        w = csv.writer(buf)
        w.writerow([names[c] for c in cols])
        for r in out:
            w.writerow([r[c] for c in cols])
        base = doc["filename"].rsplit(".", 1)[0]
        a = await data.create_asset(uid, output_name or f"{base}-clean.csv", buf.getvalue().encode("utf-8"), "text/csv",
                                    kind="file", meta={"generated": "clean_table", "source": asset_id})
        return {"asset_id": a["id"], "filename": a["filename"], "rows_before": before, "rows_after": len(out),
                "columns": [names[c] for c in cols]}

    async def summarize_table(asset_id: str, group_by: str, value: str = "", agg: str = "count", limit: int = 25,
                              sort_desc: bool = True):
        loaded, err = await _load(asset_id)
        if err:
            return err
        doc, cols, rows = loaded
        if agg not in AGGS:
            return {"error": f"agg must be one of {', '.join(AGGS)}"}
        if group_by not in cols or (agg != "count" and value not in cols):
            return {"error": "unknown column", "columns": cols}
        res = aggregate(rows, group_by, value, agg)
        metric = next(k for k in (res[0] if res else {group_by: 0}) if k != group_by) if res else agg
        res.sort(key=lambda r: r.get(metric, 0), reverse=bool(sort_desc))
        limit = min(max(int(limit), 1), 100)
        return {"filename": doc["filename"], "groups": len(res), "rows": res[:limit], "truncated": len(res) > limit}

    async def chart_spec(asset_id: str, chart: str, x: str, y: str = "", agg: str = "sum", title: str = ""):
        """Emit a declarative chart (rendered by the UI) computed from the file; no sandbox needed."""
        loaded, err = await _load(asset_id)
        if err:
            return err
        doc, cols, rows = loaded
        if chart not in CHART_TYPES:
            return {"error": f"chart must be one of {', '.join(CHART_TYPES)}"}
        if x not in cols or (y and y not in cols):
            return {"error": "unknown column", "columns": cols}
        if chart == "histogram":
            nums = [n for n in (to_number(r[x]) for r in rows) if n is not None]
            if not nums:
                return {"error": f"column {x!r} has no numeric values"}
            lo, hi, bins = min(nums), max(nums), 10
            width = (hi - lo) / bins or 1
            counts = [0] * bins
            for n in nums:
                counts[min(int((n - lo) / width), bins - 1)] += 1
            points = [{"x": f"{lo + i * width:.4g}", "y": c} for i, c in enumerate(counts)]
        elif chart == "scatter":
            if not y:
                return {"error": "scatter needs y"}
            points = [{"x": to_number(r[x]), "y": to_number(r[y])} for r in rows
                      if to_number(r[x]) is not None and to_number(r[y]) is not None][:MAX_CHART_POINTS]
        else:
            if agg not in AGGS:
                return {"error": f"agg must be one of {', '.join(AGGS)}"}
            a = aggregate(rows, x, y, "count" if not y else agg)
            if chart != "line":
                a.sort(key=lambda r: -list(r.values())[1])
            points = [{"x": list(r.values())[0], "y": list(r.values())[1]} for r in a][:MAX_CHART_POINTS]
        spec = {"type": chart, "title": title or f"{y or 'count'} by {x}", "x": x, "y": y or "count",
                "points": points, "source": doc["filename"]}
        tc.emit({"type": "chart_spec", "spec": spec})
        return {"ok": True, "chart": chart, "points": len(points), "spec": spec if len(points) <= 30 else None}

    return [
        ToolDefinition("profile_table", "Profile an uploaded CSV/TSV/JSON file: row count, per-column type, missing values, "
                       "unique counts, numeric stats, top values and sample rows. Start here.",
                       _schema({"asset_id": S, "sample": I}, ["asset_id"]), profile_table, True),
        ToolDefinition("clean_table", "Clean a table and save the result as a new CSV file: trim, drop empty/duplicate rows, "
                       "fill missing values per column, drop or rename columns. The original is never changed.",
                       _schema({"asset_id": S, "drop_duplicates": B, "trim_whitespace": B, "drop_empty_rows": B,
                                "fill_missing": {"type": "object", "description": "{column: fill value}"},
                                "drop_columns": {"type": "array", "items": S}, "rename": {"type": "object"},
                                "output_name": S}, ["asset_id"]), clean_table),
        ToolDefinition("summarize_table", "Group a table by a column and aggregate (count/sum/mean/min/max/median) another.",
                       _schema({"asset_id": S, "group_by": S, "value": S, "agg": {"type": "string", "enum": list(AGGS)},
                                "limit": I, "sort_desc": B}, ["asset_id", "group_by"]), summarize_table, True),
        ToolDefinition("chart_spec", "Create an interactive chart (bar/line/pie/scatter/histogram) straight from a table file; "
                       "shown to the user. Use run_python + matplotlib for anything more custom.",
                       _schema({"asset_id": S, "chart": {"type": "string", "enum": list(CHART_TYPES)}, "x": S, "y": S,
                                "agg": {"type": "string", "enum": list(AGGS)}, "title": S}, ["asset_id", "chart", "x"]),
                       chart_spec),
    ]
