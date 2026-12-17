"""Native third-party manifest matches what ships (hard zero).

The open-source license page lists UI packages from the bundle itself and host or camera components from
third_party/native.json (apps/ui/build/third-party.ts). Nothing generates native.json, so this compares it with the
real sources: NuGet PackageReference in apps/host/*.csproj, FetchContent_Declare in native/**/CMakeLists.txt (version
from the URL tag), vendored source folders (a README.md whose first line ends with "(vendored)"), and the C++/WinRT
headers from the Windows SDK. A component on one side only, a version that differs, or a missing license file goes red.
"""

from __future__ import annotations

import glob
import json
import os
import re

from .._base import ROOT

TITLE = "Native third-party manifest matches what ships"
SKILL = "avtryon-code"
SCENE = "code"
MANIFEST = "third_party/native.json"
PACKAGE_REF = re.compile(r'<PackageReference\s+Include="([^"]+)"\s+Version="([^"]+)"')
FETCH = re.compile(r"FetchContent_Declare\(\s*(\w+)\s+URL\s+\S*?v?(\d+(?:\.\d+)+)\.(?:tar\.gz|zip)", re.S)
FETCH_ARCHIVE = re.compile(r'set\(WIL_ARCHIVE\s+"[^"]*?v(\d+(?:\.\d+)+)\.tar\.gz"')


def read(rel: str) -> str:
    with open(os.path.join(ROOT, rel), encoding="utf-8-sig") as handle:
        return handle.read()


def repo_files(pattern: str) -> list[str]:
    return sorted(os.path.relpath(p, ROOT).replace(os.sep, "/") for p in glob.glob(os.path.join(ROOT, pattern), recursive=True)
                  if "/out/" not in p.replace(os.sep, "/") and "node_modules" not in p)


def actual() -> dict[tuple[str, str], str]:
    """(kind, key) -> version (or '' when there is no version to compare) for everything the repo really uses."""
    found: dict[tuple[str, str], str] = {}
    for csproj in repo_files("apps/host/*.csproj"):
        for name, version in PACKAGE_REF.findall(read(csproj)):
            found[("nuget", name)] = version
    for cmake in repo_files("native/**/CMakeLists.txt"):
        text = read(cmake)
        archive = FETCH_ARCHIVE.search(text)
        for name in re.findall(r"FetchContent_Declare\(\s*(\w+)", text):
            match = next((m for m in FETCH.finditer(text) if m.group(1) == name), None)
            found[("cmake-fetch", name)] = match.group(2) if match else (archive.group(1) if archive else "")
        if "cppwinrt" in text:
            found[("sdk-header", "cppwinrt")] = ""
    for readme in repo_files("native/**/README.md") + repo_files("apps/**/README.md"):
        first = read(readme).splitlines()[0] if read(readme) else ""
        if first.rstrip().endswith("(vendored)"):
            found[("vendored", os.path.dirname(readme))] = ""
    return found


def declared(manifest: dict) -> dict[tuple[str, str], str]:
    out: dict[tuple[str, str], str] = {}
    for c in manifest.get("components", []):
        s = c.get("source", {})
        kind = s.get("kind", "")
        key = {"nuget": s.get("id"), "cmake-fetch": s.get("name"), "vendored": s.get("path"), "sdk-header": s.get("marker")}.get(kind)
        out[(kind, key or "")] = s.get("version", "") if kind in ("nuget", "cmake-fetch") else ""
    return out


def check(save: bool) -> list[str]:
    del save
    if not os.path.isfile(os.path.join(ROOT, MANIFEST)):
        return [f"{MANIFEST} is missing; the license page needs it"]
    manifest = json.loads(read(MANIFEST))
    found = []
    for c in manifest.get("components", []):
        for f in c.get("files", []) or [None]:
            if not f or not os.path.isfile(os.path.join(ROOT, f)):
                found.append(f"{MANIFEST}: {c.get('name')} names license file {f}, which does not exist")
    real, listed = actual(), declared(manifest)
    for key, version in sorted(real.items()):
        if key not in listed:
            found.append(f"{key[0]} {key[1]} ships but is not in {MANIFEST}; add it with its license file")
        elif version and listed[key] != version:
            found.append(f"{key[0]} {key[1]} is {version} in the build but {listed[key]} in {MANIFEST}")
    found += [f"{MANIFEST} lists {k[0]} {k[1]}, which the build no longer uses; remove it" for k in sorted(listed) if k not in real]
    if not found:
        print(f"  {len(listed)} native components match the build")
    return found
