"""No switch for the AI label (hard zero).

Every frame that leaves avtryon carries the visible "AI 合成" label (docs/compliance.md section 6); the compositor in
apps/ui/src/compositor/ burns it in with no way around it. This goes red when code, config, scripts or UI text add
something that could turn it off: an option, flag, env var or config key that pairs label / watermark with hide,
show, disable, enable, skip, off, opacity ... (``hideLabel``, ``AI_LABEL_OFF``, ``--no-watermark``, ``labelOpacity``),
or UI text such as 关闭标识 / 去水印. Docs (.md) and whole-line comments are not scanned: they describe the label
and cannot switch it. C/C++ preprocessor lines (#define, #if ...) are scanned, since they can.
"""

from __future__ import annotations

import re

from .._base import walk

TITLE = "No switch for the AI label"
SKILL = "avtryon-code"
SCENE = "code"
EXTS = (".ts", ".tsx", ".js", ".jsx", ".mjs", ".cjs", ".vue", ".html", ".py", ".cs", ".cpp", ".h", ".hpp",
        ".json", ".yaml", ".yml", ".toml", ".ini", ".ps1", ".bat", ".cmd", ".example")
SELF = "scripts/lint/"
NOUNS = {"label", "labels", "watermark", "watermarks"}
SWITCHES = {"hide", "hidden", "show", "disable", "disabled", "enable", "enabled", "toggle", "skip", "no", "without",
            "off", "remove", "strip", "bypass", "visible", "visibility", "invisible", "opacity", "optional", "suppress"}
CAMEL = re.compile(r"(?<=[a-z0-9])(?=[A-Z])|(?<=[A-Z])(?=[A-Z][a-z])")
WORD = re.compile(r"[A-Za-z0-9]+")
COMMENT = re.compile(r"^\s*(//|/\*|\*|<!--|#(?!\s*(define|undef|if|ifdef|ifndef|elif)\b)|(?i:rem)\s|::)")
CHINESE = re.compile(r"(关闭|隐藏|去掉|去除|移除|取消|不显示|不要|去)\s*(AI\s*)?(合成\s*)?(标识|水印)")
FIX = ("reads as a switch for the AI label. The label is on every frame with no way to turn it off, hide, move or "
       "fade it, see docs/compliance.md section 6. Delete the option. If it is not about the AI label, rename it so "
       "label or watermark is not next to a show or hide word")


def switch_words(line: str) -> list[str]:
    """Adjacent (switch, noun) or (noun, switch) word pairs; camelCase, snake_case and kebab-case are split, 'ai' skipped."""
    words = [w.lower() for w in WORD.findall(CAMEL.sub(" ", line))]
    words = [w for w in words if w != "ai"]
    return [f"{a} {b}" for a, b in zip(words, words[1:])
            if (a in SWITCHES and b in NOUNS) or (a in NOUNS and b in SWITCHES)]


def check(save: bool) -> list[str]:
    del save
    found = []
    for path, rel in walk(EXTS, include_tests=True):
        if rel.startswith(SELF):
            continue
        with open(path, encoding="utf-8", errors="replace") as handle:
            for number, line in enumerate(handle, 1):
                if COMMENT.match(line):
                    continue
                hits = switch_words(line) + [m.group(0) for m in CHINESE.finditer(line)]
                found += [f"{rel}:{number}: '{hit}' {FIX}" for hit in hits]
    if not found:
        print("  No AI label switches")
    return found
