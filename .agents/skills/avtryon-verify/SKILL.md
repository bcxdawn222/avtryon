---
name: avtryon-verify
description: How to run avtryon like a user and leave evidence: environment, credentials, start and doctor through scripts/dev/verify.py, the feature map with a recipe per feature, cleanup. Use it before saying "done", when verifying a change, when reproducing a problem (kh-start's prove-it-works points here), or on a new machine.
---

# Verify avtryon

> **Draft**: filled in from detected facts; the rest is marked [TODO]. Before relying on it, run `kh-verify` (Build):
> it completes this skill, `scripts/verify/control.json` and the feature map, and runs start -> doctor -> one feature
> -> evidence -> cleanup end to end. It removes this note only after that run passes.

Keep this skill true as the app changes: when a step here is wrong or a feature is missing, fix it in the same change
(`kh-start/references/evidence.md`). A full check of every feature is `kh-verify` (Audit).

## Environment [TODO]

What a new machine needs before the first start, written as steps someone else can follow. Detected clues:

- Toolchain clues: not detected
- Containers: not detected
- Local config files: not detected
- Database migrations: not detected; seed / schema files: not detected
- Devices: none needed (detected)
- Setup docs: not detected

Fill in, each with the command that checks it:
- Toolchain: versions and where they are installed (JDK, build tool, Node, IDE-only builders such as HBuilderX). [TODO]
- Database: which instance is used for testing (local container, shared test server), and how to get the schema and
  seed data onto an empty one. [TODO]
- External services: for each (outside APIs, message queues, SMS, payment), use a test account or a stub, and which. [TODO]
- Devices: emulator or device, how it is started and connected (for example `adb connect`), read from env vars, not hard-coded. [TODO]
- Parallel copies: ports and database names per worktree come from `.env`, so two lines of work do not hit the same instance. [TODO]

## Credentials

Verification needs real connection settings and test accounts. They live in `.env` at the project root, never in git,
skills or scripts; `.env.example` (keys only, no values) is committed so the next person knows what is needed.

1. **Look before asking.** Existing credential sources detected in this project (key names only):

   - No existing credential files were detected.

   Also check setup docs and the local config files above. For each value you need and find, ask the owner only to
   confirm it, one short list: 「测试库用 .env 里的 XXX_TEST_DB_*，对吗？」 (show the file and key, never the value).
2. **Ask only for what is missing**, in one message: each key, what it is for, and where it will be stored
   (「放在项目根目录的 .env，已被 git 忽略」). Owners usually provide them.
3. **Store**: write the values to `.env`; make sure it is ignored (`git check-ignore -q .env`, otherwise add `.env` to
   `.gitignore`); add the keys without values to `.env.example`. Scripts read them from the environment or `.env`.
4. **Not provided**: mark that step 「需要人工接入」 here and in your report, verify everything that does not need it,
   and say exactly what was not verified. Do not guess, borrow other credentials, or skip silently.
5. **Never use production credentials for verification.** If only production ones exist, stop and ask the owner.
   Never echo secret values back in replies or logs.

## Start, doctor, stop

The services and checks are in `scripts/verify/control.json`; the commands are the same in every project:

```bash
python scripts/dev/verify.py up          # start what is not running; waits for each ready signal; safe to rerun
python scripts/dev/verify.py doctor      # read-only: worth driving? run it first, and again after anything surprising
python scripts/dev/verify.py down        # stops only what up started; evidence stays
```

Detected start commands (drafted into `control.json`):

- [CONFIRM]

Detected doctor checks:

- [CONFIRM]

Migrations and seed data needed from an empty database: [TODO].

## Driving the app

The real host window, driven by Playwright over CDP: `scripts/verify/host_drive.mjs` exports `launchHost()`, which
starts `out/host/avtryon.exe` with a WebView2 debugging port set for that launch only (the shipped host never opens
one) and returns its page and `close()`. No login yet. Each feature's recipe is in its map file; recipes are
`scripts/verify/<feature>_drive.mjs`.

## Evidence

- `python scripts/dev/verify.py evidence <feature> -- <command>` keeps one file per run in
  `.kh/tmp/evidence/<date>-<feature>/` (git-ignored): `NN-command.txt` with the command, time, exit code, then
  `--- stdout` and `--- stderr` sections. It prints only the sizes and the path; read the parts you need (`--echo`
  prints it all). Screenshots and exports go in the folder it prints.
- On a shared target (staging), a result counts only if the target runs your commit: a doctor check with
  `"commit": true` checks that. Without your commit there, the result is not evidence for your change.
- Proof rules are in `features/README.md` (Proof and skip reporting).

## Scripts

- One-off scripts and logs for a single check: `.kh/tmp/`; never committed.
- Checks worth running again: [TODO] the folder for kept verification scripts (for example `scripts/verify/`).
  No hard-coded machine paths, devices or accounts: read them from `.env` or arguments, and list each script here
  with the command that runs it.

## Feature list

- First feature to prove end to end: open the camera, try on one garment in real time, select the avtryon virtual camera in Tencent Meeting, and see the restyled picture there.
- [CONFIRM] Top 3-5 user features: not listed yet; fill in with `kh-verify` once the app runs.

## Feature map

`features/README.md` lists one file per feature: how a user gets there, how to drive it, what result proves it, and
gotchas. Read the index before driving the app, then follow the matching file.

## Tools

- `python scripts/verify/host_ready.py [--built]`: doctor check: the host is built, running, and its page reported ready (already wired in scripts/verify/control.json).
- `powershell -File scripts/verify/window-shot.ps1 -ProcessId <pid> -Out .kh/tmp/evidence/<name>.png`: evidence: screenshot the host window (or any window) by process id, even when covered.
- `node scripts/verify/camera_drive.mjs [--fake] [evidence dir]`: camera passthrough in the real host: open, close, avtryon Camera output; see features/camera.md.
- `AVTRYON_INVITE=<invite code> node scripts/verify/tryon_drive.mjs [--fake] [--seconds 30]`: checking a live Xmax try-on end to end (first frame, avtryon Camera output, heartbeats, close, relay); needs services/api running with a key and costs Xmax points, so ask the owner first.
- `node scripts/verify/admin_e2e.mjs`: checking the admin backend end to end (setup link, TOTP login, accounts, disable, audit, CSRF) on a throwaway database; free, no Xmax.
- `node scripts/verify/web_capabilities.mjs [网页构建目录] [截图目录]`：`build:web` 后，用本地 Chrome 模拟素材、相机和接口，验证能力提示、切镜复查、旋转画面与首帧拦截，不连接真实服务。
