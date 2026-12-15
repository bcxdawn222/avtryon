# 计划：第一版可跑通链路（摄像头 → 换装 → 带标识的虚拟摄像头）

## 改变什么

用户在 avtryon 客户端里开摄像头、选衣服，云端 Xmax 实时换装后，画面带着烧录的「AI 合成」标识，
作为虚拟摄像头「avtryon Camera」出现在腾讯会议、微信视频、OBS 里。

- 执行方式：`kh-start` 单代理（本机没有子代理工具），每个 PR 收尾跑 solo-review。
- 每个 PR 走 `feature` 做法；PR0 走 `prototype`。没有成片改动，不涉及 `mechanical-change`。
- 每个 PR 的固定关口：`python scripts/check-lint.py --ci` 绿；跨层边界核对（UI ↔ 宿主 ↔ 虚拟摄像头 DLL）；
  `kh-unslop` 清理；solo-review；在真实界面上按验收项走一遍并把证据放 `.kh/tmp/evidence/`。

## 调查结论（2026-12-14，已核实）

| 事实 | 来源 | 影响 |
|---|---|---|
| Windows 11 build 26200，RTX 5060 笔记本 | `Win32_OperatingSystem` | 可用系统自带 MF 虚拟摄像头（`MFCreateVirtualCamera`，Win11 起） |
| 有 .NET 10、cmake 4.4、Node 22、pnpm、FFmpeg 8；**没有 MSVC** | 本机命令 | 虚拟摄像头 DLL 要 C++，需先装 VS Build Tools |
| Xmax Web SDK 自带 Agora / TRTC 作传输，`onResultTrack` 给出结果 `MediaStreamTrack` | `门店换装/shanshang-buyout-20261110-startup-background/apps/device/src/views/xmaxSession.ts` | 不需要自己接 RTC；结果轨道可直接画进合成画布 |
| 永久密钥 `uk-...` 只能放服务端，客户端用临时密钥 | `门店换装/xmax-tryon/README.md` | 需要一个发临时密钥的服务 |
| OBS 虚拟摄像头模块在 `门店换装/tools/obs-studio`，GPL | 目录清单 | 不用它：协议不合适，且依赖用户装 OBS |

## 已定（负责人 2026-12-14 确认）

1. 安装 VS 2022 Build Tools（C++ 工作负载）。
2. 第一版只支持 Windows 11，不做 DirectShow 版本。
3. 临时密钥：开发阶段本机小服务；正式发放方式在 PR5 前定。
4. 第一版不接自己的 RTC（Agora 等），AGENTS.md 已同步。

## 结构（数据形状先定）

```
apps/ui/         Vue 3 + Vite，跑在 WebView2 里：取摄像头、调 Xmax、合成画布（烧录标识）、取帧
apps/host/       .NET 10 + WebView2 宿主：窗口、经 CoreWebView2SharedBuffer 收帧、写共享内存、注册/启停虚拟摄像头
native/vcam/     C++ MF 虚拟摄像头媒体源 DLL：从共享内存读帧，输出 NV12 1280x720@30
```

帧在各层之间只有一种形状：`Frame { width, height, format: NV12, timestampUs, seq }`，放在一块命名共享内存的环形缓冲里
（宿主写、DLL 读，单写单读，无锁序号）。「AI 合成」标识只在一个地方画：`apps/ui` 的合成器，在取帧之前。
宿主和 DLL 不碰像素内容，所以没有绕过标识的路径。

## PR 顺序与依赖

```
PR0 原型（不合并）
 └─ PR1 骨架
     ├─ PR2 虚拟摄像头（native/vcam + apps/host 写端）
     └─ PR3 合成器与 AI 标识（apps/ui）
         └─ PR4 本地摄像头直通全链路（等 PR2 + PR3）
             └─ PR5 接 Xmax 换装 + 临时密钥服务
 PR6 同意弹窗与开源许可页（PR1 之后任何时候，发布前必须合入）
```

PR2 与 PR3 改不同目录，可以并行。PR4、PR5 改变交互，合并前等负责人看过。

---

## PR0 原型（结论写回本文件，代码丢在 `.kh/tmp/`）

- [ ] 阶段入口：kh-start 与 prototype 做法仍在上下文里
- [ ] A 虚拟摄像头：用微软 VCamSample（MIT）编一个输出测试图案的 MF 虚拟摄像头。
      通过标准：腾讯会议、微信视频、OBS 三个里都能选中，且**对方那一端**（另一台设备或另一个账号）看到图案（截图）。
      只有本机预览能看到不算通过：VCamSample 作者记录过 Teams 本机预览有画面、对方收不到的问题。看不到的软件记下来。
- [x] A 结果（2026-12-15）：VCamSample 用 v143 编译通过；DirectShow 能列出并抓帧（ffmpeg）；OBS 32.2.2 能选中，
      协商成 NV12（CPU 路径），间隔 1 秒的两张截图 Frame# 714 → 922，OBS 渲染 30fps、CPU 1.2%。
      **未证明**：腾讯会议 / 微信对方端能否看到，负责人决定留到 PR4 在会议里确认。
      发现：示例源发帧不节流（约 200fps），我们的媒体源必须按 30fps 和时间戳发帧。
      发现：仓库上级路径含中文，原生构建放在纯英文路径（原型用 `D:\dev\proto`），PR1 定正式做法。
- [ ] B 进展（2026-12-15，第一次真实会话跑通，部分完成）：
      密钥用闪裳 `apps/server/.env` 的 `XMAX_API_KEY`，临时密钥上限 300 积分 / 15 分钟；笔记本摄像头，衣服 g1.jpg。
      计时（从页面启动算）：领临时密钥 2.9s → 上传衣服 5.8s → 建好会话 13.2s → 换装首帧 15.1s。
      下行帧率（58 秒）：中位 17fps，p10 11，最低 6，最高 24；输出 1472x832；无报错、无提示。
      计费：会话约 63s，余额 15637 → 15574，扣 63 积分（约 60 积分/分钟）。
      更正：之前两次「积分不足」（错误码 46017）是用了 HANDOVER.md 里旧账户的密钥（余额 0），不是余额问题。
      未测到：RTC 统计（RTT、丢包）没采到样本，端到端延迟没测，下次补。
      对 v1 的影响：虚拟摄像头要按 30fps 匀速输出，缺帧时重复上一帧；输出缩放到 1280x720；
      启动约 15s，界面要有「连接中」状态，临时密钥和衣服 URL 要提前取好、缓存。
      重跑：`D:\dev\proto\keysrv-start-shanshang.ps1`，再 `POINTS_LIMIT=300 node run.mjs`。
- [ ] B Xmax 链路：用现有国内站密钥在浏览器里跑一次 `createXmaxSession`，拿到 `onResultTrack`。
      记录：首帧耗时、端到端延迟 `endToEndDelayMs`、下行帧率、每分钟积分消耗。
- [x] C 帧桥：WebView2 页面把 1280x720 画布每帧经 SharedBuffer 发给 .NET 宿主。
      通过标准：30fps 持续 60 秒，单帧传输 p95 < 8ms，CPU 占用记下来。
- [x] C 结果（2026-12-15）：原型在 `D:\dev\proto\framebridge`，WebView2 运行时 158、SDK 1.0.4402.50，画的是合成测试画面，不含视频解码。
      两种做法各跑 60 秒，都收到 1797 帧，29.7–29.9fps，序号无断档。
      `nv12`（页面里转 NV12，每帧 1.4MB）：页面写入 p95 4.2ms，宿主读 0.13ms，合计 p95 4.44ms；CPU 宿主 1.3%、WebView2 32.6%（单核百分比，本机 32 核）。
      `rgba`（页面写 RGBA，宿主转）：页面写入 p95 2.0ms，宿主转换 p95 2.05ms，合计 p95 4.36ms；CPU 宿主 6.5%、WebView2 28.9%。
      选 `nv12`：各层只有一种帧形状，宿主只拷贝、不碰像素；代价是页面主线程每帧多约 2ms（占 33ms 预算的 13%）。
      未证明：画布里画真实视频和 Xmax 结果轨道时，读回（getImageData）会不会变慢，PR3 的性能项复测。
- [ ] 结论：三项各写一行「成立 / 不成立 + 数字」；有不成立的，改结构再往下走

## PR1 骨架

- [ ] 阶段入口
- [ ] 依赖：PR0 三项成立。改动：`apps/ui`、`apps/host`、`native/vcam`（空壳）、根目录构建脚本、
      `scripts/verify/control.json`、`avtryon-build` 与 `avtryon-code` 的 [CONFIRM] 项、AGENTS.md 的构建命令
- [ ] 看到的结果：一条命令构建并启动宿主窗口，里面显示 Vite 页面
- [ ] 阶段出口：边界核对、kh-unslop、solo-review
- [ ] 单元：无（只有骨架）  实机：`verify.py up` 起窗口，`doctor` 检查页面已加载  性能：n/a

## PR2 虚拟摄像头

- [ ] 阶段入口
- [ ] 依赖 PR1。改动：`native/vcam/`、`apps/host/` 的共享内存写端与注册代码
- [ ] 看到的结果：宿主启动后系统出现「avtryon Camera」，宿主写入的测试图案在腾讯会议里可见；宿主退出后摄像头消失或显示占位
- [ ] 阶段出口：边界核对（帧形状两端一致）、kh-unslop、solo-review
- [ ] 单元：环形缓冲读写、序号回绕  实机：腾讯会议选中并截图  性能：宿主写入到会议可见的延迟，先测再定门槛

## PR3 合成器与 AI 标识

- [ ] 阶段入口
- [ ] 依赖 PR1。改动：`apps/ui/src/compositor/`
- [ ] 看到的结果：任意输入轨道 → 画布输出带「AI 合成」角标的 NV12 帧；标识没有开关
- [ ] 加一条门禁规则：仓库里不得出现关闭或隐藏标识的配置项（kh-rule）
- [ ] 阶段出口：边界核对、kh-unslop、solo-review
- [ ] 单元：输出帧的标识区域像素与基准一致  实机：页面预览可见标识  性能：合成每帧耗时 p95

## PR4 本地摄像头直通全链路（交互变化，合并前等负责人）

- [ ] 阶段入口
- [ ] 依赖 PR2、PR3。改动：`apps/ui` 摄像头选择与启停、宿主启停按钮
- [ ] 看到的结果：选本机摄像头 → 腾讯会议里看到自己，带标识（还没换装）
- [ ] 阶段出口：边界核对、kh-unslop、solo-review
- [ ] 实机：腾讯会议 + 微信各一次，截图  性能：摄像头到会议画面的延迟和帧率，基线先测

## PR5 接 Xmax 换装（交互变化，合并前等负责人）

- [ ] 阶段入口
- [ ] 依赖 PR4。改动：`apps/ui/src/tryon/`、临时密钥服务（开发用本机服务；正式方式 PR5 前定）
- [ ] 看到的结果：选一件衣服 → 会议里的人穿上它，带标识；换装断线时输出原画面（仍带标识）并提示
- [ ] 阶段出口：边界核对、kh-unslop、solo-review
- [ ] 实机：腾讯会议里换两件衣服，录 30 秒  性能：端到端延迟、帧率、每分钟积分，对照 PR0-B

## PR6 同意与许可（发布前必须）

- [ ] 依赖 PR1。改动：`apps/ui` 首次启动同意弹窗（人脸单独同意）、关于 / 开源许可页
- [ ] 对照 `docs/compliance.md` 第 1–4、6 节逐条打勾

## 没有证明的

- 腾讯会议 / 微信能不能识别 MF 虚拟摄像头：推测可以，PR0-A 验证
- Xmax 在直播场景的延迟和积分成本能不能接受：PR0-B 给数字
- Windows 10 用户：第一版不支持（已定 2）
