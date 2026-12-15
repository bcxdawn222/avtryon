"""Only the compositor converts frames to NV12 (hard zero).

Frames for other apps must leave through readFrame in apps/ui/src/compositor/compositor.ts, which copies the AI label in
and checks its bytes. nv12.ts and nv12-gpu.ts turn any picture into NV12, so a file outside apps/ui/src/compositor/ that
imports them could send a camera frame with no label. This goes red on such an import. NV12_BYTES is re-exported from
compositor.ts for callers that only need the buffer size.
"""

from __future__ import annotations

import re

from .._base import walk

TITLE = "Only the compositor converts frames to NV12"
SKILL = "avtryon-code"
SCENE = "code"
INSIDE = "apps/ui/src/compositor/"
IMPORT = re.compile(r"""(?:from|import)\s*\(?\s*['"]([^'"]*/nv12(?:-gpu)?)(?:\.ts)?['"]""")


def check(save: bool) -> list[str]:
    del save
    found = []
    for path, rel in walk((".ts", ".tsx", ".vue", ".js", ".mjs"), include_tests=True):
        if not rel.startswith("apps/ui/") or rel.startswith(INSIDE):
            continue
        with open(path, encoding="utf-8", errors="replace") as handle:
            for number, line in enumerate(handle, 1):
                for match in IMPORT.finditer(line):
                    found.append(f"{rel}:{number}: imports {match.group(1)}. Frames leave only through readFrame in "
                                 "compositor.ts, which adds the AI label. Use createCompositor().readFrame, and import "
                                 "NV12_BYTES from ./compositor/compositor")
    if not found:
        print("  NV12 conversion is imported only inside the compositor")
    return found
