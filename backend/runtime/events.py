from __future__ import annotations

from dataclasses import dataclass, field
import time
from typing import Literal

# Event type literals
EventType = Literal[
    "turn/start",
    "turn/end",
    "step/start",
    "step/end",
    "user/message",
    "assistant/message",
    "assistant/attempt",
    "tool/call",
    "tool/result",
    "system/message",
]

SurfaceOp = Literal["append", "skip", "replace"]


@dataclass
class SessionEvent:
    seq: int
    type: str
    data: dict
    timestamp: float = field(default_factory=time.time)
    surface_op: str = "append"
