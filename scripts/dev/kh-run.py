#!/usr/bin/env python
"""One folder per kh-workflow run, and a status read from the harness's own session records.

  python scripts/dev/kh-run.py init <slug>                 create .kh/runs/<date>-<slug>/ in the main checkout
  python scripts/dev/kh-run.py status [<run>] [--write]    who works on the run, their state, last activity
  python scripts/dev/kh-run.py path [<run>]                print the run folder (latest run when omitted)

The folder lives in the main checkout (found with ``git rev-parse --git-common-dir``), so every worktree and session
reaches the same place and removing a worktree loses nothing. It holds ``plan.md`` (the root writes it) and
``decisions.tsv`` (``decision-log.py --log <run>/decisions.tsv``). No one keeps a worker list by hand: ``status``
builds it from Claude Code transcripts (``~/.claude/projects/<slug>/<session>.jsonl`` and its ``subagents/``) and
Codex rollouts (``~/.codex/sessions/``). A session belongs to the run when its transcript contains the run id, which
is why every brief and handoff names the run folder: a subagent whose brief does not name it is not on the list, even
when its parent session is. ``--write`` also saves the table as ``status.md`` in the run folder.

A worker is ``done`` when its last record is a finished assistant turn, ``running`` while it is still acting, and
``stale`` when it is running but has shown nothing new for ``--stale-min`` minutes (default 20): probe or replace it.
Standard library only. Set ``KH_CLAUDE_PROJECTS`` or ``KH_CODEX_SESSIONS`` to read other folders.
"""

from __future__ import annotations

import argparse
import datetime
import glob
import json
import os
import re
import subprocess
import sys

for _stream in (sys.stdout, sys.stderr):
    if hasattr(_stream, "reconfigure"):
        _stream.reconfigure(encoding="utf-8")

PLAN = """# {run_id}

Run folder: `{path}`. Every brief and handoff for this run names this folder.

Three headings only. A heading may stay empty; never fill one with filler. Decisions go to decisions.tsv;
progress and workers come from `kh-run.py status`, not from this file. Add no phase or progress section.
Each entry is at most 3 lines: the owner's words and one line of what to do. Details go to a findings or brief
file in this folder, linked from the entry. When an ask is done, delete its entry and log one line in decisions.tsv.

## Goal

<!-- The owner's words, quoted. Then the done predicate. -->

## Must not change

<!-- Behaviour and looks that stay as they are, unless listed here as changing. -->

## Open asks

<!-- Every ask the owner made during the run that is not done yet. Strike it through when done. -->
"""


def now() -> datetime.datetime:
    return datetime.datetime.now(datetime.timezone.utc)


def main_checkout() -> str:
    try:
        common = subprocess.run(["git", "rev-parse", "--path-format=absolute", "--git-common-dir"],
                                capture_output=True, text=True, check=True).stdout.strip()
        return os.path.dirname(os.path.normpath(common))
    except (OSError, subprocess.CalledProcessError):
        return os.getcwd()


def runs_dir(root: str) -> str:
    return os.path.join(root, ".kh", "runs")


def find_run(root: str, name: str | None) -> str:
    base = runs_dir(root)
    if name and os.path.isdir(name):
        return os.path.abspath(name)
    found = sorted(d for d in glob.glob(os.path.join(base, "*")) if os.path.isdir(d))
    if name:
        found = [d for d in found if os.path.basename(d) == name or os.path.basename(d).endswith("-" + name)]
    if not found:
        sys.exit(f"no run{' named ' + name if name else ''} under {base}; start one with: kh-run.py init <slug>")
    return max(found, key=os.path.getmtime)


def init(root: str, slug: str) -> None:
    slug = re.sub(r"[^a-z0-9]+", "-", slug.lower()).strip("-") or "run"
    run_id = f"{now().astimezone().strftime('%Y%m%d')}-{slug}"
    path = os.path.join(runs_dir(root), run_id)
    os.makedirs(path, exist_ok=True)
    ignore = os.path.join(runs_dir(root), ".gitignore")
    if not os.path.exists(ignore):
        with open(ignore, "w", encoding="utf-8") as handle:
            handle.write("# kh-workflow run folders: local working records, not committed\n*\n")
    meta = os.path.join(path, "run.json")
    if not os.path.exists(meta):
        with open(meta, "w", encoding="utf-8") as handle:
            json.dump({"id": run_id, "started": now().isoformat()}, handle)
    plan = os.path.join(path, "plan.md")
    if not os.path.exists(plan):
        with open(plan, "w", encoding="utf-8") as handle:
            handle.write(PLAN.format(run_id=run_id, path=path.replace(os.sep, "/")))
    print(path.replace(os.sep, "/"))
    print(f"run: {run_id}  (put this line in every brief and handoff)")


def stamp(value: str | None) -> datetime.datetime | None:
    if not value:
        return None
    try:
        return datetime.datetime.fromisoformat(value.replace("Z", "+00:00"))
    except ValueError:
        return None


def mentions(path: str, needle: str) -> bool:
    with open(path, encoding="utf-8", errors="replace") as handle:
        return any(needle in line for line in handle)


def scan(path: str) -> dict:
    """First and last timestamps, whether the last record is a finished turn, first prompt, last text."""
    info = {"first": None, "last": None, "done": False, "prompt": "", "text": "", "model": ""}
    with open(path, encoding="utf-8", errors="replace") as handle:
        for line in handle:
            try:
                rec = json.loads(line)
            except ValueError:
                continue
            when = stamp(rec.get("timestamp"))
            if when:
                info["first"] = info["first"] or when
                info["last"] = when
            msg = rec.get("message") or {}
            if rec.get("type") == "user" and not info["prompt"] and isinstance(msg.get("content"), str):
                text = re.sub(r"<system-reminder>.*?</system-reminder>", "", msg["content"], flags=re.S).strip()
                info["prompt"] = text
            if rec.get("type") == "assistant":
                info["model"] = msg.get("model") or info["model"]
                parts = [x for x in msg.get("content") or [] if isinstance(x, dict)]
                texts = [x.get("text", "") for x in parts if x.get("type") == "text" and x.get("text", "").strip()]
                if texts:
                    info["text"] = texts[-1]
                info["done"] = msg.get("stop_reason") == "end_turn" and not any(x.get("type") == "tool_use" for x in parts)
            elif rec.get("type") == "user":
                info["done"] = False
    return info


def one_line(text: str, width: int) -> str:
    text = re.sub(r"\s+", " ", text).strip().replace("|", "/")
    return text if len(text) <= width else text[: width - 1] + "…"


def state(info: dict, stale_min: int) -> str:
    if info["done"]:
        return "done"
    if info["last"] and (now() - info["last"]).total_seconds() > stale_min * 60:
        return "stale"
    return "running"


def ago(when: datetime.datetime | None) -> str:
    if not when:
        return "?"
    minutes = int((now() - when).total_seconds() // 60)
    return f"{minutes}m" if minutes < 120 else f"{minutes // 60}h{minutes % 60:02d}m"


def claude_rows(root: str, run_id: str, started: datetime.datetime, stale_min: int) -> list[list[str]]:
    base = os.environ.get("KH_CLAUDE_PROJECTS") or os.path.expanduser("~/.claude/projects")
    slug = re.sub(r"[^A-Za-z0-9]", "-", os.path.normpath(root))
    rows = []
    for project in sorted(glob.glob(os.path.join(base, slug + "*"))):
        for session in sorted(glob.glob(os.path.join(project, "*.jsonl"))):
            if datetime.datetime.fromtimestamp(os.path.getmtime(session), datetime.timezone.utc) < started:
                continue
            if not mentions(session, run_id):
                continue
            sid = os.path.basename(session)[:8]
            info = scan(session)
            rows.append([f"session {sid}", "claude", info["model"].replace("claude-", ""), "-",
                         "idle" if info["done"] else state(info, stale_min), ago(info["last"]),
                         one_line(info["prompt"], 60), one_line(info["text"], 90)])
            for meta_path in sorted(glob.glob(os.path.join(session[:-6], "subagents", "*.meta.json"))):
                transcript = meta_path[: -len(".meta.json")] + ".jsonl"
                if not os.path.exists(transcript) or not mentions(transcript, run_id):
                    continue
                sub = scan(transcript)
                if sub["first"] and sub["first"] < started:
                    continue
                try:
                    meta = json.load(open(meta_path, encoding="utf-8"))
                except ValueError:
                    meta = {}
                rows.append([f"  {meta.get('agentType', 'agent')} {os.path.basename(transcript)[6:14]}",
                             one_line(meta.get("description", ""), 40),
                             (sub["model"] or meta.get("model", "")).replace("claude-", ""),
                             meta.get("effort") or "default", state(sub, stale_min), ago(sub["last"]),
                             one_line(sub["prompt"], 60), one_line(sub["text"], 90)])
    return rows


def codex_rows(run_id: str, started: datetime.datetime, stale_min: int) -> list[list[str]]:
    base = os.environ.get("KH_CODEX_SESSIONS") or os.path.expanduser("~/.codex/sessions")
    rows = []
    for rollout in sorted(glob.glob(os.path.join(base, "**", "rollout-*.jsonl"), recursive=True)):
        if datetime.datetime.fromtimestamp(os.path.getmtime(rollout), datetime.timezone.utc) < started:
            continue
        if not mentions(rollout, run_id):
            continue
        first = last = None
        text = ""
        with open(rollout, encoding="utf-8", errors="replace") as handle:
            for line in handle:
                try:
                    rec = json.loads(line)
                except ValueError:
                    continue
                when = stamp(rec.get("timestamp"))
                if when:
                    first = first or when
                    last = when
                payload = rec.get("payload") or {}
                if payload.get("type") == "message" and payload.get("role") == "assistant":
                    for part in payload.get("content") or []:
                        if isinstance(part, dict) and part.get("text"):
                            text = part["text"]
        info = {"done": False, "last": last}
        rows.append([f"codex {os.path.basename(rollout)[-41:-33]}", "codex", "-", "-", state(info, stale_min),
                     ago(last), "", one_line(text, 90)])
    return rows


def status(root: str, name: str | None, write: bool, stale_min: int) -> None:
    path = find_run(root, name)
    run_id = os.path.basename(path)
    try:
        started = stamp(json.load(open(os.path.join(path, "run.json"), encoding="utf-8")).get("started"))
    except (OSError, ValueError):
        started = None
    started = started or datetime.datetime.fromtimestamp(os.path.getmtime(path), datetime.timezone.utc)
    rows = claude_rows(root, run_id, started, stale_min) + codex_rows(run_id, started, stale_min)
    head = ["worker", "what", "model", "effort", "state", "last seen", "brief", "last said"]
    lines = [f"# {run_id} status ({now().astimezone().strftime('%m-%d %H:%M')})", "",
             f"Folder: `{path.replace(os.sep, '/')}`. Plan: `plan.md`. Decisions: `decisions.tsv`.", ""]
    if rows:
        lines += ["| " + " | ".join(head) + " |", "|" + "---|" * len(head)]
        lines += ["| " + " | ".join(row) + " |" for row in rows]
    else:
        lines.append(f"No session mentions `{run_id}` yet: name the run folder in every brief and handoff.")
    counts = {key: sum(1 for row in rows if row[4] == key) for key in ("running", "stale", "done")}
    lines += ["", f"running {counts['running']}, stale {counts['stale']}, done {counts['done']}."]
    decisions = os.path.join(path, "decisions.tsv")
    if os.path.exists(decisions):
        with open(decisions, encoding="utf-8") as handle:
            tail = handle.read().splitlines()[1:][-3:]
        if tail:
            lines += ["", "Latest decisions:"] + [f"- {one_line(' / '.join(r.split(chr(9))[1:4]), 140)}" for r in tail]
    out = "\n".join(lines) + "\n"
    print(out, end="")
    if write:
        with open(os.path.join(path, "status.md"), "w", encoding="utf-8") as handle:
            handle.write(out)


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    sub = parser.add_subparsers(dest="command", required=True)
    sub.add_parser("init").add_argument("slug")
    st = sub.add_parser("status")
    st.add_argument("run", nargs="?")
    st.add_argument("--write", action="store_true")
    st.add_argument("--stale-min", type=int, default=20)
    sub.add_parser("path").add_argument("run", nargs="?")
    args = parser.parse_args()
    root = main_checkout()
    if args.command == "init":
        init(root, args.slug)
    elif args.command == "status":
        status(root, args.run, args.write, args.stale_min)
    else:
        print(find_run(root, args.run).replace(os.sep, "/"))


if __name__ == "__main__":
    main()
