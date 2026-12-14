---
name: avtryon-build
description: How to build, test, push, and release avtryon: local commands, which checks must pass before pushing, where CI is, where it releases to, how to roll back. Read this skill first whenever you build, run tests, push, release, or look into why CI is red (for the general approach see kh-start's shipping and gate-red playbooks).
---

# avtryon build and release

> Skeleton generated at initialization. Commands were detected from build files and package.json; run them once to confirm, then remove the [CONFIRM] marks.

## Product form

- First version is a Windows desktop client: WebView2 UI, try-on output through a virtual camera usable by WeChat video, Tencent Meeting, OBS and Douyin live companion.
- The project `.gitignore` excludes `__pycache__/`, `node_modules/`, build output (`dist/`, `build/`, `out/`) and `.env*` (except `.env.example`). Keep it that way when adding toolchains.

## Local commands

[CONFIRM] No commands yet (no code). Add build, test and run commands when the first module lands.

Before pushing:

```bash
python scripts/check-lint.py --ci
```

## CI

- No CI yet; not wired. When CI is added, its gate step is `python scripts/check-lint.py --ci` (reproduce locally with the same command).

## Release

- Not defined yet. At the first release, follow kh-start's shipping playbook and write here: where it releases to, who may release, how to roll back, and how to confirm it is really running (hand off to `avtryon-verify`). Releasing always needs the owner's yes.

## Pitfalls already hit

- None yet. For each new one: the symptom, the cause, and how to avoid it now. Anything that can become a check goes to `kh-rule`.
