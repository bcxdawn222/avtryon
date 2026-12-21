---
name: avtryon-build
description: How to build, test, push, and release avtryon: local commands, which checks must pass before pushing, where CI is, where it releases to, how to roll back. Read this skill first whenever you build, run tests, push, release, or look into why CI is red (for the general approach see kh-start's shipping and gate-red playbooks).
---

# avtryon build and release

> Commands confirmed by running them in PR1 (2026-12-15).

## Product form

- First version is a Windows desktop client: WebView2 UI, try-on output through a virtual camera usable by WeChat video, Tencent Meeting, OBS and Douyin live companion.
- The project `.gitignore` excludes `__pycache__/`, `node_modules/`, build output (`dist/`, `build/`, `out/`) and `.env*` (except `.env.example`). Keep it that way when adding toolchains.

## Local commands

Needs: Node 22 + pnpm, .NET 10 SDK, CMake 3.28+, VS 2022 Build Tools (C++ workload), WebView2 Runtime.

```powershell
powershell -File build.ps1        # ui -> host -> vcam -> api tests, output in out/ (about 25 s cold, 10 s warm)
powershell -File build.ps1 -Run   # build, then start out\host\avtryon.exe
```

- Output: `out/host/avtryon.exe` (UI bundled in `out/host/ui/`), `out/vcam/Release/avtryon_vcam.dll`.
- The repo sits under a Chinese parent folder. `build.ps1` notices that, creates the junction `D:\dev\avtryon` (override with `AVTRYON_ASCII_ROOT`) and re-runs itself from there, so MSVC and CMake only see ASCII paths.
- Run it like a user: `python scripts/dev/verify.py up`, then `doctor`, then `down` (see `avtryon-verify`).

Before pushing:

```bash
python scripts/check-lint.py --ci
```

## CI

- No CI yet; not wired. When CI is added, its gate step is `python scripts/check-lint.py --ci` (reproduce locally with the same command).

## Release

- Not defined yet. At the first release, follow kh-start's shipping playbook and write here: where it releases to, who may release, how to roll back, and how to confirm it is really running (hand off to `avtryon-verify`). Releasing always needs the owner's yes.

## Pitfalls already hit

- Native build fails or garbles paths under `音视频换装`: build through the ASCII junction (`build.ps1` does it).
- A `.ps1` with Chinese text fails to parse in Windows PowerShell 5.1: keep scripts ASCII only.
- `vue-tsc` cannot see a Vite `define` constant inside a template: assign it to a variable in `<script setup>` first.
- `MSB1008: only one project can be specified` when calling `cmake --build ... -- /nologo /v:minimal` from Git Bash: MSYS rewrites arguments that start with `/` into paths. Prefix the command with `MSYS_NO_PATHCONV=1`, or run it through `build.ps1`.
- Frame ring unit tests only: `ctest --test-dir out/vcam -C Release --output-on-failure` (`build.ps1` runs them after the vcam build).
- Host unit tests only: `dotnet test apps/host.tests -c Release` (`build.ps1` runs them after the host build). The test project is not shipped.
- Diagnostics log of a run: `%LOCALAPPDATA%\avtryon\logs\avtryon-*.jsonl` (local only, 7 days / 20 MB). Start the host with `--log-dir <dir>` to keep a check's log apart from the real one.
- Camera checks (from the ASCII root, camera installed): `out/vcam/Release/vcamctl.exe status` lists cameras and the CLSID;
  `vcamctl.exe grab --seconds 10 [--dump f.nv12]` reads the camera like an app and prints fps, interval p50/p95 and
  timestamp order; `ring_probe.exe --seconds 5` reads the ring file the host writes; `ring_feeder.exe --fps 17 --seconds 12`
  writes the ring at a chosen rate to measure camera pacing (only while the host is not running).
- Convert a dumped frame to PNG: `ffmpeg -f rawvideo -pix_fmt nv12 -s 1280x720 -i f.nv12 -frames:v 1 f.png`.
- `host build failed` after `MSB3026 ... being used by another process`: a host started for a check is still running and locks `out\host\avtryon.exe`. `build.ps1` now stops at the start and names the pid. Stop hosts by image path after a check (`taskkill /IM avtryon.exe /F`), not only by the pid you remembered.
- Commit only after lint, build and tests all pass: `python scripts/check-lint.py --ci && powershell -File build.ps1 && pnpm -C apps/ui test && git commit ...`.
- For each new one: the symptom, the cause, and how to avoid it now. Anything that can become a check goes to `kh-rule`.

## Tools

- `Start-Process powershell -Verb RunAs -Wait -ArgumentList "-NoProfile -ExecutionPolicy Bypass -File <repo>/scripts/verify/vcam-install.ps1 -Dll <repo>/out/vcam/Release/avtryon_vcam.dll -User DOMAIN\user -Log <repo>/.kh/tmp/vcam-install.log", then out/vcam/Release/vcamctl.exe install (absolute <repo> paths: the elevated shell starts in System32)`: first time on a machine, or after the media source CLSID changes: registers the camera DLL in HKLM (admin, one UAC; dev only, release uses the PR7 installer).
- `bash scripts/deploy/deploy-api.sh [git ref] [root@host]`: deploying services/api to the server behind nginx HTTPS (47.116.6.0); writes /etc/avtryon/avtryon.env only on the first deploy.
- `powershell -File scripts/release/package.ps1 -Tag <tag>`: packaging out/host and out/vcam/Release into the self-contained release zip after build.ps1.
- `scripts/release/register-camera.cmd (packaged into zip root)`: shipped in the release zip so users can register avtryon Camera with one UAC prompt.
- `scripts/release/unregister-camera.cmd (packaged into zip root)`: shipped in the release zip so users can remove avtryon Camera via vcamctl remove.
- `scripts/release/vcam-install-release.ps1 -Dll <dll> -Log <log> (elevated; shipped as vcam-install.ps1 in the zip)`: registering avtryon Camera from the release zip: the DLL folder is writable by administrators only.
- `bash scripts/deploy/deploy-web.sh [root@host]`: publishing the admin pages (apps/admin at /avtryon/admin/) to the server; run deploy-api.sh first for the nginx locations. There is no web version of apps/ui: the front end ships only as the desktop app, and /avtryon/app/ returns 404 (owner, item 240, 2026-12-17).
- `powershell -File scripts/release/build-bootstrap.ps1 -Tag <tag> -ZipPath <zip> -Sha256 <hash>`: 为仅支持下载的旧版生成一次性过渡安装程序，使用已核验的发行 ZIP。
