from __future__ import annotations

from .agents import (BROWSER_APP, CODE_GENERATOR_APP, CREW_APP, DATA_APP, DESIGNER_APP, DOCS_APP, FILES_APP,
                     MEMORY_APP, RESEARCH_APP, SETTINGS_APP)
from .assistant import ASSISTANT_APP
from .ide import IDE_APP
from .video import VIDEO_STUDIO_APP

__all__ = [
    "ASSISTANT_APP", "IDE_APP", "VIDEO_STUDIO_APP", "RESEARCH_APP", "DATA_APP", "BROWSER_APP", "DOCS_APP",
    "DESIGNER_APP", "FILES_APP", "CREW_APP", "MEMORY_APP", "CODE_GENERATOR_APP", "SETTINGS_APP",
]
