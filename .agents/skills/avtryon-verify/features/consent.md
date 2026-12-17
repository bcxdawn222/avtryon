# First-run consent and revoke

Before the camera can open, the 画面 tab shows the consent page: 服务协议, 隐私政策 and a separate face-data consent,
each with its full text. Accepting all three shows the preview; 设置 shows the agreement version and time and can
revoke, which stops the camera at once and brings the consent page back.

## Sub-features

- First run: consent page, accept disabled until all three are ticked, full text per item.
- Accept: record with agreement version and time, kept across restarts.
- Revoke in 设置: record marked revoked, camera tracks stopped, consent page says it was revoked.
- New agreement version: asks again ("协议内容更新了").

## How to get to it (user's view)

Start avtryon. With no consent the 画面 tab is the consent page. Revoke: 设置 → 撤回同意.

## Driving it

Preconditions: host built (`python scripts/verify/host_ready.py --built`), no avtryon.exe running.

- `node scripts/verify/consent_drive.mjs [evidence dir]` drives the real host window over CDP and prints one line per
  check; exit 0 means every check passed. Screenshots go to `.kh/tmp/evidence/pr6a/` by default.
- It counts `getUserMedia` calls per page load (must be 0 without consent) and reads the stored record from
  `localStorage['avtryon.consent']` as the second view of each change.
- It saves the stored consent first and puts it back at the end.

## Gotchas

- The host uses the owner's real WebView2 profile (`%LOCALAPPDATA%\avtryon\webview2`), so a recipe that changes the
  consent must restore it.
- Times on the 设置 page follow the Windows time zone of the machine.
- Agreement texts are drafts until legal signs them off; new text needs a new `CONSENT_VERSION` (`texts.test.ts`).
