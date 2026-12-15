"""Generate the person-free test videos the compositor perf test plays (apps/ui/test-media/, git-ignored).

ffmpeg testsrc2 (moving pattern and counter, no people), VP9 so every Chromium build can decode it.
Existing files are kept; pass --force to regenerate.
"""

from __future__ import annotations

import os
import shutil
import subprocess
import sys

ROOT = os.path.normpath(os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", ".."))
OUT = os.path.join(ROOT, "apps", "ui", "test-media")
SIZES = {"testsrc-720p.webm": "1280x720", "testsrc-1080p.webm": "1920x1080"}


def main() -> int:
    if shutil.which("ffmpeg") is None:
        print("ffmpeg not found on PATH (winget install Gyan.FFmpeg)", file=sys.stderr)
        return 1
    os.makedirs(OUT, exist_ok=True)
    for name, size in SIZES.items():
        path = os.path.join(OUT, name)
        if os.path.isfile(path) and "--force" not in sys.argv:
            continue
        subprocess.run(["ffmpeg", "-v", "error", "-y", "-f", "lavfi", "-i", f"testsrc2=size={size}:rate=30", "-t", "15",
                        "-c:v", "libvpx-vp9", "-deadline", "realtime", "-cpu-used", "8", "-b:v", "3M", path], check=True)
        print(f"wrote {os.path.relpath(path, ROOT)}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
