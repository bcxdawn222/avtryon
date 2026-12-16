---
name: avtryon-code
description: How to write code in avtryon: where directories go, naming, layering, common commands. Read this skill first whenever you create or change code files or when a gate is red.
---

# avtryon code

> Anything a machine can check goes to `kh-rule`. Set by PR1 (2026-12-15); see `docs/plans/v1-virtual-camera.md`.

## Placement and naming

| Directory | What | Stack |
|---|---|---|
| `apps/ui/` | The page in WebView2: camera, Xmax session, compositor (burns the AI label), frame readout | Vue 3 + Vite + TypeScript (strict) |
| `apps/host/` | Desktop window, WebView2, frame receive, shared memory writer, virtual camera registration | .NET 10 WinForms, assembly `avtryon` |
| `native/vcam/` | Media Foundation virtual camera media source DLL | C++20, CMake, MSVC |
| `services/api/` | Account, ticket and Xmax proxy service, deployed on its own (plan decision 2); the only holder of the Xmax keys | Node 22 TypeScript (type stripping, erasable syntax only), fastify, `node --test` |
| `scripts/verify/` | Verification helpers for `scripts/dev/verify.py` (doctor checks, window screenshot) | Python, PowerShell |

- `scripts/` is tooling, never product code. `build.ps1` at the root builds everything.
- All paths ASCII/English only (see AGENTS.md hard constraints). PowerShell scripts are ASCII only too: Windows PowerShell 5.1 misreads UTF-8 without a BOM.

## Layering and dependencies

- Xmax keys stay in `services/api`. The client gets an `av1.` ticket that seals one temporary key (`src/ticket.ts`); the SDK sends it as its API key to the proxy (`src/proxy.ts`), which calls Xmax with the key inside. One ticket opens one session; temporary keys are capped at 900 s / 600 points in `src/config.ts`.
- `apps/ui` talks to `apps/host` only through `HostMessage`, defined twice with the same shape: `apps/ui/src/host.ts` and `apps/host/HostMessage.cs`. Change both in the same commit.
- Consent owns whether the camera may open: `apps/ui/src/consent/consent.ts` issues a `Grant` for the current agreement version and revokes it. Only `apps/ui/src/camera/camera.ts` calls `getUserMedia`, through `camera.open(grant)` (lint `camera_boundary`, hard zero). Any change to the texts in `consent/texts.ts` bumps `CONSENT_VERSION`.
- `apps/host` talks to `native/vcam` only through the shared memory frame ring (PR2): `Frame { width, height, format: NV12, timestampUs, seq }`.
- Pixels are changed in one place only: the `apps/ui` compositor, before frames are read out. Host and DLL copy frames and never touch pixel content, so nothing can bypass the AI label.
- The AI label has no options: no flag, config key, env var or UI text may hide, move, fade or skip it (lint `ai_label_switch`, hard zero). Frames leave only through `readFrame`, which copies the label in last. Outside `apps/ui/src/compositor/` nothing imports `nv12` or `nv12-gpu` (lint `compositor_boundary`).

## Commands

- Build everything: `powershell -File build.ps1` (details in `avtryon-build`).
- Unit and pixel tests (local Edge, headless): `pnpm -C apps/ui test`. Compositor perf gate (p95 <= 8 ms): `pnpm -C apps/ui test:perf`; it first runs `scripts/verify/test_video.py` to make person-free test videos.
- Type check the UI: `pnpm -C apps/ui typecheck`. Browser preview without the host: `pnpm -C apps/ui dev` (http://127.0.0.1:5310).
