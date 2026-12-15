<!-- kh:begin maintained by kamioj-harness; replaced as a whole block on upgrade; put project-specific rules outside this block -->
## How we work (kamioj-harness)

- kh modes start only when the user asks. "kh start" / 「开工」: call `kh_skill(name="kh-start")` and follow the
  playbook it routes to (solo, no autonomous subagents). "kh workflow" / 「走 workflow」: call
  `kh_skill(name="kh-workflow")` first (multi-agent delegation and independent review). Without either, work by this
  project's rules. Once a mode is on, a new task gets a new route, and after a compaction re-read it and the active
  playbook before the next Phase or task. A heavy task (15+ files, several phases or PRs) with no mode on: ask once
  whether to use kh workflow. A subagent whose kickoff names `worker.md` reads that instead; a `kh-agent` also reads
  kh-start. (Some clients, Codex among them, do not show MCP server instructions, so this line is the trigger there.)
- The working rules and the situation table come from the kamioj-harness (kh) MCP server: its instructions, and its
  skills read with `kh_skill(name)` (supporting files with `kh_skill_file`). kh skills are not copied into this repo.
- If the kh MCP server is not connected or its token (`KH_MCP_TOKEN`) is missing or rejected, tell the owner once
  (「kh MCP 没连上，先只按项目自己的规矩做」) and follow this project's own rules only.
- This project's own rules win over kh: this file outside the block, `.agents/skills/`, and its lint rules.
- Run `python scripts/check-lint.py --ci` before pushing. Baselines may only shrink: fix the code, do not add exemptions or rebuild the baseline.
- `.claude/skills/` is generated; do not edit it by hand. After changing `.agents/skills/`, run `python scripts/lint/lintctl.py claude-skills`.
<!-- kh:end -->

# AGENTS.md

avtryon: real-time AI virtual try-on for live streaming and video calls; the user's camera feed is restyled (clothes, later background) and sent out as a virtual camera. Current focus: first runnable version (PR1 skeleton landed; next PR2 virtual camera and PR3 compositor). Sibling in-store products (shanshang, magicmirror) live in `../../门店换装/` and are not part of this repo.

## Tech stack

- `apps/ui`: Vue 3 + Vite + TypeScript. `apps/host`: .NET 10 WinForms + WebView2. `native/vcam`: C++20 + CMake (MSVC). Placement and layering: `avtryon-code`.
- Python under `scripts/` is kamioj-harness and verification tooling, not product code.
- Added by subagent: The repo has no source code and no commits yet; besides the files kh just installed, the only project file is docs/compliance.md (source: git status --short; kh scan 'no commits yet').
- Added by subagent: Planned components named in the compliance list: FFmpeg run as a separate process, not linked into the main binary (source: docs/compliance.md:10-14).
- Added by subagent: Planned UI host is WebView2 on Windows (source: docs/compliance.md:16-19).
- Added by subagent: Planned real-time transport is a cloud RTC SDK (Tencent TRTC, Agora, or Volcengine VeRTC) plus Tencent COS for storage (source: docs/compliance.md:21-24).
- Added by subagent: Output to other apps is planned through a virtual camera filter (source: docs/compliance.md:26-28).
- Added by subagent: Sibling product shanshang uses Vue single-file components for its admin UI (source: ../../门店换装/shanshang/apps/admin/src/views/admin/Ads.vue).

## Hard constraints

- Contracts: published docs (including `docs/compliance.md`). When you change one, update every caller or reader in the same change and state it in the commit message.
- Ask the owner first, never do it yourself: force-push to a shared branch, deploy, delete data (including any change to a production database or production config), send messages to customers.
- Every frame that leaves the app for someone else to see (virtual camera, RTC stream, recording, export) must have a visible "AI 合成" label burned into the picture. No setting, flag or code path may turn it off. Saved or exported files also carry an implicit AI-generated marker in metadata. See `docs/compliance.md` section 6.
- Paths inside this repo (code, scripts, assets, build output) are ASCII/English only: no Chinese directory or file names. Native builds, camera drivers and OpenCV break on non-ASCII paths. (The parent folder `音视频换装` is outside the repo and stays as is.)
- Architecture decision records: none yet. When the first one is written, record its path here.
- FFmpeg stays a separate process; never link GPL libraries into the main binary (see `docs/compliance.md` section 2).
- Do not commit secrets, `.env`, or generated logs and evidence files.

## Testing

- Tests are not mandatory yet. Add tests when you change core logic (frame pipeline, RTC session handling, AI label rendering).
- How to verify: lint and type check on changed files, `python scripts/check-lint.py --ci`, and walk a real path with `avtryon-verify`.

## Replies

- Reply to the owner in Chinese, conversational, conclusion first then evidence, minimal jargon.

## Project notes

- First version: Windows 11 desktop client (the MF virtual camera needs Windows 11; Windows 10 is not supported in v1). UI runs in WebView2; the try-on result is output through a virtual camera so WeChat video, Tencent Meeting, OBS and Douyin live companion can pick it as a camera.
- The real-time try-on model runs on cloud GPUs (Xmax-class real-time model). The client only captures the camera, uploads frames, and receives the restyled frames.
- No RTC of our own in v1: the Xmax Web SDK loads Agora/TRTC itself for the cloud link, and the meeting or live app carries the virtual camera picture to viewers. Add an RTC layer only when a feature needs our own stream, behind one interface. Decided 2026-12-14, see `docs/plans/v1-virtual-camera.md`.
- Client UI: Vue 3 + Vite inside WebView2, consistent with the shanshang admin.

## Project routing

| Situation | Read first |
|---|---|
| Creating or changing code | `avtryon-code` |
| Build, test, push, release, CI is red | `avtryon-build` |
| Verifying a change, reproducing a problem, before saying "done" | `avtryon-verify` |

## Build and release

- Build: `powershell -File build.ps1` (`-Run` starts the host). Run and check like a user: `python scripts/dev/verify.py up` / `doctor` / `down`. Details: `avtryon-build`.
- No git pre-push hook installed; run `python scripts/check-lint.py --ci` yourself before pushing.
- No CI yet.

## Repeated mistakes

None yet (no commit history at init). When the owner corrects the same mistake a second time, land it with `kh-rule` as a check or a project skill, and leave only a one-line pointer here to where it landed.

## Where to look

- Skills: `.agents/skills/` (read natively by Codex); `.claude/skills/` is a generated entry for Claude Code, do not edit it by hand.
- Check catalog: `docs/LINT-CATALOG.md`; gate config: `scripts/lint/lint.json`.
