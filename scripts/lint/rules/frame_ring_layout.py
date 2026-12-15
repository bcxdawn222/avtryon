"""Frame ring layout is the same on both sides (hard zero).

apps/host/FrameRing.cs writes the ring and native/vcam/include/frame_ring.h reads it, in two languages with no shared
header. A constant that differs (slot size, an offset, the version) makes the camera read garbage or nothing. This
goes red when a constant exists on one side only or has a different value. kStaleUs is reader-only.
"""

from __future__ import annotations

import os
import re

from .._base import ROOT

TITLE = "Frame ring layout is the same in C++ and C#"
SKILL = "avtryon-code"
SCENE = "code"
CPP = "native/vcam/include/frame_ring.h"
CS = "apps/host/FrameRing.cs"
READER_ONLY = {"StaleUs"}
CPP_CONST = re.compile(r"^\s*constexpr\s+uint\d+_t\s+k(\w+)\s*=\s*(0x[0-9A-Fa-f]+|\d+)\s*;", re.M)
CS_CONST = re.compile(r"^\s*(?:public\s+|private\s+)?const\s+u?(?:int|long)\s+(\w+)\s*=\s*(0x[0-9A-Fa-f]+|\d+)\s*;", re.M)


def constants(rel: str, pattern: re.Pattern) -> dict[str, int] | None:
    path = os.path.join(ROOT, rel)
    if not os.path.isfile(path):
        return None
    with open(path, encoding="utf-8") as handle:
        return {name: int(value.replace("_", ""), 0) for name, value in pattern.findall(handle.read())}


def check(save: bool) -> list[str]:
    del save
    cpp, cs = constants(CPP, CPP_CONST), constants(CS, CS_CONST)
    if cpp is None or cs is None:
        return [f"{CPP if cpp is None else CS} is missing; both sides of the frame ring must exist"]
    found = []
    for name, value in sorted(cpp.items()):
        if name in READER_ONLY:
            continue
        if name not in cs:
            found.append(f"{CS}: constant {name} = {value} is missing (defined as k{name} in {CPP})")
        elif cs[name] != value:
            found.append(f"{CS}: {name} = {cs[name]} but {CPP} has k{name} = {value}; change both together")
    found += [f"{CS}: constant {name} has no k{name} in {CPP}" for name in sorted(cs) if name not in cpp]
    if not found:
        print(f"  {len(cs)} frame ring constants match")
    return found
