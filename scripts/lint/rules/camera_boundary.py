"""Only apps/ui/src/camera/ opens a camera (hard zero).

The camera module checks the consent Grant before every getUserMedia call and stops the stream the moment consent is
revoked (docs/compliance.md section 6: separate consent before face data is captured). A getUserMedia or
getDisplayMedia call anywhere else in product code (apps/) would skip that check, so either name there outside
apps/ui/src/camera/ goes red. Verification scripts under scripts/ do not ship; docs (.md), whole-line comments and
build output are not scanned.
"""

from __future__ import annotations

import re

from .._base import walk

TITLE = "Only the camera module opens a camera"
SKILL = "avtryon-code"
SCENE = "code"
EXTS = (".ts", ".tsx", ".js", ".jsx", ".mjs", ".cjs", ".vue", ".html")
ALLOWED = "apps/ui/src/camera/"
PRODUCT = "apps/"
SKIP = ("apps/ui/dist/",)
CALL = re.compile(r"\b(getUserMedia|getDisplayMedia)\b")
COMMENT = re.compile(r"^\s*(//|/\*|\*|<!--)")
FIX = ("opens a camera outside apps/ui/src/camera/. Use camera.open(grant) from apps/ui/src/camera/camera.ts: it "
       "checks consent first and stops on revoke, see docs/compliance.md section 6")


def check(save: bool) -> list[str]:
    del save
    found = []
    for path, rel in walk(EXTS, include_tests=True):
        if not rel.startswith(PRODUCT) or rel.startswith(ALLOWED) or rel.startswith(SKIP) or "/node_modules/" in rel:
            continue
        with open(path, encoding="utf-8", errors="replace") as handle:
            for number, line in enumerate(handle, 1):
                if not COMMENT.match(line) and (hit := CALL.search(line)):
                    found.append(f"{rel}:{number}: '{hit.group(0)}' {FIX}")
    if not found:
        print("  Camera opened only in apps/ui/src/camera/")
    return found
