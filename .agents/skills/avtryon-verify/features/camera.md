# Camera passthrough

With consent given, the 画面 tab opens a camera: pick one (avtryon Camera is never offered, it is our output), press
打开摄像头, and the preview and avtryon Camera show the person with the AI label. 关闭摄像头, revoking consent, or
unplugging the camera takes the person off the output and shows the paused card.

## Sub-features

- Open the default or a chosen camera; the chosen one is remembered.
- Output line under the preview says what goes out: 摄像头, 连接卡 or 暂停卡.
- Close, revoke, unplug: paused card, camera light off.
- Failures (no permission, camera busy, no camera besides avtryon Camera) are named in the status line.

## How to get to it (user's view)

Start avtryon, consent if asked, 画面 tab → 打开摄像头. Other apps pick 「avtryon Camera」.

## Driving it

Preconditions: host built (`python scripts/verify/host_ready.py --built`), no avtryon.exe running, avtryon Camera
installed (`out/vcam/Release/vcamctl.exe status`).

- `node scripts/verify/camera_drive.mjs --fake` uses Chromium's fake camera and saves screenshots to
  `.kh/tmp/evidence/pr4/`.
- `node scripts/verify/camera_drive.mjs` uses the real camera and saves no picture, only states and numbers, plus
  `vcamctl grab` reading avtryon Camera like an app.
- Both put the stored consent and remembered camera back at the end.

## Gotchas

- Device names stay hidden until the camera was opened once, so the list only offers 默认摄像头 before that.
- The real-camera run turns the camera light on for a few seconds.
- What the other side of a meeting sees needs a second device (PR4 live boxes); this recipe stops at avtryon Camera.
