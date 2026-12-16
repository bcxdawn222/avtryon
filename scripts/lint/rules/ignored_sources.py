"""No source file is ignored by git (hard zero).

An ignore pattern that is too wide hides source files: ``build/`` once matched ``apps/ui/build/``, so the Vite plugins
the UI build imports were never committed and a clean checkout could not build, while every local build passed.
This lists files git ignores (``git ls-files --others --ignored --exclude-standard``) and goes red for any with a
source extension outside dependency, build output and local data folders. Fix the pattern (anchor it, e.g.
``/build/``) and commit the file.
"""

from __future__ import annotations

import subprocess

from .._base import ROOT

TITLE = "Source files are tracked by git"
SKILL = "avtryon-build"
SCENE = "repo"
SOURCE = (".ts", ".tsx", ".vue", ".js", ".mjs", ".cjs", ".cs", ".csproj", ".cpp", ".h", ".hpp", ".py", ".ps1",
          ".cmake", ".sql")
# Folders whose contents are generated, downloaded or local by design.
NOT_SOURCE = {"node_modules", "dist", "out", "bin", "obj", "__pycache__", "test-media", "data", ".vitest-attachments",
              "__screenshots__", ".kh", ".claude"}


def check(save: bool) -> list[str]:
    del save
    listed = subprocess.run(["git", "ls-files", "--others", "--ignored", "--exclude-standard", "-z"], cwd=ROOT,
                            capture_output=True, check=True).stdout.decode("utf-8", "replace")
    found = []
    for rel in filter(None, listed.split("\0")):
        parts = rel.split("/")
        if rel.endswith(SOURCE) and not NOT_SOURCE.intersection(parts[:-1]) and parts[0] != "build":
            found.append(f"{rel}: ignored by git, so it is never committed; anchor or narrow the .gitignore pattern "
                         f"that matches it (git check-ignore -v {rel}) and commit it")
    if not found:
        print("  No ignored source files")
    return found
