"""Record real model streams to JSONL and replay them offline (Track E).

Fixture format, one JSON object per ``stream`` call, in call order::

    {"note": "optional", "chunks": [{"type": "text_delta", "text": "..."}, {"type": "tool_calls", "tool_calls": [...]},
                                    {"type": "usage", "usage": {...}}, {"type": "finish", "finish_reason": "stop"}]}

``RecordingLLM`` wraps any provider and appends those lines; ``maybe_record`` turns that on when ``RECORD=1``.
``ReplayLLM`` streams them back with no network; it fails loudly (``ReplayExhausted``) when the code under test makes
more model calls than the fixture holds, so a behaviour change shows up as a test failure instead of a silent drift.
"""
from __future__ import annotations

import json
import os
from dataclasses import asdict
from pathlib import Path
from typing import Any, AsyncIterator, List, Optional

from llm.client_factory import LLMProvider, StreamChunk


class ReplayExhausted(AssertionError):
    pass


def chunk_to_dict(chunk: StreamChunk) -> dict:
    return {k: v for k, v in asdict(chunk).items() if v is not None}


def load_fixture(path: str | Path) -> List[dict]:
    rows = []
    for n, line in enumerate(Path(path).read_text(encoding="utf-8").splitlines(), 1):
        if line.strip() and not line.lstrip().startswith("#"):
            try:
                rows.append(json.loads(line))
            except ValueError as exc:
                raise ValueError(f"{path}:{n}: bad JSON ({exc})") from exc
    return rows


class ReplayLLM(LLMProvider):
    """Streams recorded outputs. ``calls`` keeps what the code sent, for assertions on prompts and tools."""

    default_model = "replay"

    def __init__(self, source: str | Path | List[dict], strict: bool = True) -> None:
        self.rows = list(source) if isinstance(source, list) else load_fixture(source)
        self.strict = strict
        self.calls: List[dict] = []
        self._i = 0

    @property
    def remaining(self) -> int:
        return len(self.rows) - self._i

    async def stream(self, messages, system, tools=None, model=None) -> AsyncIterator[StreamChunk]:
        self.calls.append({"messages": [dict(m) for m in messages], "system": system, "tools": tools, "model": model})
        if self._i >= len(self.rows):
            if self.strict:
                raise ReplayExhausted(f"fixture has {len(self.rows)} model calls but call #{self._i + 1} was made")
            row = {"chunks": [{"type": "text_delta", "text": "done"}, {"type": "finish", "finish_reason": "stop"}]}
        else:
            row = self.rows[self._i]
        self._i += 1
        for c in row.get("chunks", []):
            yield StreamChunk(**c)


class RecordingLLM(LLMProvider):
    """Pass-through provider that appends every stream to a JSONL fixture."""

    def __init__(self, inner: LLMProvider, path: str | Path) -> None:
        self.inner, self.path = inner, Path(path)
        self.default_model = getattr(inner, "default_model", "auto")
        self.path.parent.mkdir(parents=True, exist_ok=True)

    async def stream(self, messages, system, tools=None, model=None) -> AsyncIterator[StreamChunk]:
        chunks: List[dict] = []
        try:
            async for ch in self.inner.stream(messages, system, tools, model):
                chunks.append(chunk_to_dict(ch))
                yield ch
        finally:
            if chunks:
                with self.path.open("a", encoding="utf-8") as f:
                    f.write(json.dumps({"chunks": _merge_text(chunks)}, ensure_ascii=False) + "\n")

    async def aclose(self) -> None:
        await self.inner.aclose()


def _merge_text(chunks: List[dict]) -> List[dict]:
    """Join adjacent text deltas so fixtures stay readable."""
    out: List[dict] = []
    for c in chunks:
        if c.get("type") == "text_delta" and out and out[-1].get("type") == "text_delta":
            out[-1]["text"] += c.get("text", "")
        else:
            out.append(dict(c))
    return out


def maybe_record(llm: LLMProvider, path: str | Path, env: Optional[dict] = None) -> LLMProvider:
    """Wrap ``llm`` in a recorder when RECORD=1 (live runs refresh fixtures; CI replays them)."""
    flag = (env if env is not None else os.environ).get("RECORD", "")
    return RecordingLLM(llm, path) if flag.strip() in ("1", "true", "yes") else llm
