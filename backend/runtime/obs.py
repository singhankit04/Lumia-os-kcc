"""Observability: request/turn IDs on every log line, structured step logs, Prometheus text metrics (Track E)."""
from __future__ import annotations

import contextvars
import json
import logging
import threading
import time
import uuid
from typing import Dict, Iterable, Tuple

request_id: contextvars.ContextVar[str] = contextvars.ContextVar("request_id", default="-")
turn_id: contextvars.ContextVar[str] = contextvars.ContextVar("turn_id", default="-")

LOG_FORMAT = "%(asctime)s [%(levelname)s] %(name)s [req=%(request_id)s turn=%(turn_id)s]: %(message)s"
step_logger = logging.getLogger("lumia.steps")
_installed = False


def new_id(prefix: str = "") -> str:
    return prefix + uuid.uuid4().hex[:12]


def install_logging() -> None:
    """Make ``%(request_id)s`` / ``%(turn_id)s`` available on every LogRecord (idempotent)."""
    global _installed
    if _installed:
        return
    _installed = True
    previous = logging.getLogRecordFactory()

    def factory(*args, **kwargs):
        record = previous(*args, **kwargs)
        record.request_id = request_id.get()
        record.turn_id = turn_id.get()
        return record

    logging.setLogRecordFactory(factory)


def log_step(**fields) -> None:
    """One structured JSON line per agent step: latency, tokens, tool names, errors."""
    step_logger.info("step %s", json.dumps({"request_id": request_id.get(), "turn_id": turn_id.get(), **fields},
                                           default=str, separators=(",", ":")))


# -- metrics ---------------------------------------------------------------------------------------------------
LATENCY_BUCKETS = (0.5, 1, 2, 5, 10, 20, 40, 80, 160, 320, 640)
Labels = Tuple[Tuple[str, str], ...]


def _fmt(labels: Labels) -> str:
    if not labels:
        return ""
    return "{" + ",".join(f'{k}="{str(v).replace(chr(92), "").replace(chr(34), "")}"' for k, v in labels) + "}"


class Metrics:
    """Tiny in-process registry rendering the Prometheus text exposition format."""

    def __init__(self) -> None:
        self._lock = threading.Lock()
        self.reset()

    def reset(self) -> None:
        with getattr(self, "_lock", threading.Lock()):
            self._counters: Dict[str, Dict[Labels, float]] = {}
            self._hist: Dict[str, Dict[Labels, list]] = {}
            self._help: Dict[str, str] = {}
            self.started = time.time()

    def inc(self, name: str, value: float = 1, help: str = "", **labels: str) -> None:
        key = tuple(sorted((k, str(v)) for k, v in labels.items()))
        with self._lock:
            self._help.setdefault(name, help)
            series = self._counters.setdefault(name, {})
            series[key] = series.get(key, 0) + value

    def observe(self, name: str, value: float, help: str = "", **labels: str) -> None:
        key = tuple(sorted((k, str(v)) for k, v in labels.items()))
        with self._lock:
            self._help.setdefault(name, help)
            series = self._hist.setdefault(name, {})
            row = series.setdefault(key, [[0] * len(LATENCY_BUCKETS), 0, 0.0])  # bucket counts, count, sum
            for i, bound in enumerate(LATENCY_BUCKETS):
                if value <= bound:
                    row[0][i] += 1
            row[1] += 1
            row[2] += value

    def value(self, name: str, **labels: str) -> float:
        key = tuple(sorted((k, str(v)) for k, v in labels.items()))
        return self._counters.get(name, {}).get(key, 0)

    def render(self) -> str:
        out = []
        with self._lock:
            for name, series in sorted(self._counters.items()):
                out += [f"# HELP {name} {self._help.get(name) or name}", f"# TYPE {name} counter"]
                out += [f"{name}{_fmt(k)} {v:g}" for k, v in sorted(series.items())]
            for name, series in sorted(self._hist.items()):
                out += [f"# HELP {name} {self._help.get(name) or name}", f"# TYPE {name} histogram"]
                for k, (buckets, count, total) in sorted(series.items()):
                    for bound, n in zip(LATENCY_BUCKETS, buckets):
                        out.append(f"{name}_bucket{_fmt(k + (('le', str(bound)),))} {n}")
                    out.append(f"{name}_bucket{_fmt(k + (('le', '+Inf'),))} {count}")
                    out += [f"{name}_sum{_fmt(k)} {total:g}", f"{name}_count{_fmt(k)} {count}"]
            out += ["# TYPE lumia_uptime_seconds gauge", f"lumia_uptime_seconds {time.time() - self.started:.0f}"]
        return "\n".join(out) + "\n"


METRICS = Metrics()


def record_turn(app_id: str, reason: str, seconds: float, steps: int) -> None:
    METRICS.inc("lumia_turns_total", help="Agent turns by app and end reason", app=app_id, reason=reason)
    METRICS.observe("lumia_turn_seconds", seconds, help="Agent turn wall time", app=app_id)
    METRICS.inc("lumia_steps_total", steps, help="Agent steps", app=app_id)


def record_error(kind: str, app_id: str = "") -> None:
    METRICS.inc("lumia_errors_total", help="Agent errors by kind", kind=kind, app=app_id)


def record_usage(usage: dict, app_id: str = "") -> None:
    model = str(usage.get("model") or "unknown")
    for key in ("input_tokens", "output_tokens"):
        METRICS.inc("lumia_tokens_total", int(usage.get(key) or 0), help="LLM tokens", direction=key.split("_")[0],
                    model=model, app=app_id)


def tool_names(calls: Iterable[dict]) -> list:
    return [c.get("function", {}).get("name", "") for c in calls]
