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
- [x] B 补测（2026-12-15 第二次会话，扣 64 积分）：给 `RTCPeerConnection` 套壳，自己调 `getStats()`；底层传输是火山 RTC（WebRTC）。
      网络：RTT p50 199ms（p95 227），下行丢包 9.4%，抖动 p50 7ms，接收缓冲 237ms，解码 1ms/帧，下行 544kbps。
      上行实际是 1280x720、23fps、181kbps（请求的是 1472x832@24、1200kbps），编码 5.1ms/帧，没有被限速。
      帧率：WebRTC 统计的下行接收帧率 p50 24，页面实际显示帧率中位只有 17（两次会话都这样），差额原因没查清。
      首帧这次 11.8s；远端「收到 → 显示」p50 208ms、p95 296ms。
      端到端延迟**没测出来**：方法是比对本地和结果两路画面的动作曲线，但镜头前全程没有动作
      （本地动作量每 5 秒的最大值都在 0.52–0.62，是噪声水平），相关系数 ≤ 0.12，结果作废。原始数据在证据文件里，可以离线重算。
      推算下限：RTT 约 200ms + 接收缓冲约 240ms + 服务端生成（未知），端到端至少约 0.45s（推算，不是实测）。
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
- [x] 结论（2026-12-15）：
      A 成立：OBS 实测 30fps；会议对方端能否看到，留到 PR4。
      B 成立，但有代价：首帧 12–15s，显示帧率中位 17fps，端到端推算至少约 0.45s，约 60 积分/分钟。
      C 成立：30fps，p95 4.4ms，选页面内转 NV12。
      结构不改。新增要求：媒体源按 30fps 匀速发帧，缺帧时重复上一帧；输出统一 1280x720；
      界面要有「连接中」状态，临时密钥和衣服 URL 提前取好。精确的端到端延迟放到 PR5 的性能项，用真实链路实测。

## PR1 骨架

- [x] 阶段入口
- [x] 依赖：PR0 三项成立。改动：`apps/ui`、`apps/host`、`native/vcam`（空壳）、根目录构建脚本、
      `scripts/verify/control.json`、`avtryon-build` 与 `avtryon-code` 的 [CONFIRM] 项、AGENTS.md 的构建命令
- [x] 看到的结果：一条命令构建并启动宿主窗口，里面显示 Vite 页面
      （2026-12-15：`build.ps1` 冷构建 24s；窗口截图在 `.kh/tmp/evidence/pr1-host-window.png`，页面显示「已在宿主窗口中运行」v0.1.0）
- [x] 阶段出口：边界核对、kh-unslop、solo-review（单代理降级审查）
- [x] 单元：无（只有骨架）  实机：`verify.py up` 起窗口并等到 ready，`doctor` 通过；`down` 后 `doctor` 报进程已退出  性能：n/a
- 遗留：`HostMessage` 两端靠注释约定同形，消息超过一种时加生成或校验（kh-rule）；`avtryon-verify` 仍是草稿，功能图在 PR2 补

## PR2 之后

2026-12-15 起由 `docs/plans/v1-release.md` 取代（三份独立方案合并：顺序改为 PR0-E → PR3 → PR2，新增 PR5a 账号与密钥服务、PR5c 声画同步、PR6a 首次同意、PR7 安装）。

## 备选：开源换装模型（2026-12-15 调研，负责人说先记着）

调研报告在 `.kh/tmp/research/`（models.md、cn.md）。负责人定了：先做出来，暂不考虑商用。

- **云端方案（记着，没开始做）**：租一张 4090 / 5090 云卡，跑 WearAct-480p 的 C++/FP8 引擎（locraftapp/locavatar）。
  作者自述：4090 上 384x672 约 40fps、显存 9.3GB；5090 上 480x832 约 35fps、显存 10.7GB。
  结构和 Xmax 一样（本机推流、云端换装），帧桥和虚拟摄像头不用改。要负责人开一个云平台账号。
  WearAct 权重协议 CC-BY-NC-ND-4.0，只能研究和评估，商用要找淘宝天猫团队授权。
- **本机方案（在试）**：RTX 5060 笔记本 8GB 跑不了官方版（峰值 28.4GB）。
  WearAct C++ 引擎：按作者两组数字外推，分辨率趋近 0 也要约 7.1GB，加上桌面占用放不下；C++ 版没有权重换入换出，构建脚本只写了 Linux（推算，未实测）。
  **DM-VTON 跑通（2026-12-15，原型在 `D:\dev\proto\DM-VTON`）**：协议 CC-BY-NC-SA-4.0，只做评估。
  随机输入测速：fp32 每帧 p50 26ms（38fps）、p95 41ms，显存 160MB；fp16 要改代码，没做。
  摄像头实测 90 秒：2250 帧，窗口刷新 p50 28fps，推理 p50 29ms / p95 55ms。输入只有 256x192，画质待负责人看。
  改动：cupy 14 换成 `RawKernel` 并装 `cupy-cuda12x[ctk]`；权重加载只放行旧名 `numpy.core.multiarray.scalar`；
  衣服用 rembg `u2net_cloth_seg` 抠到白底（g2 蝴蝶结抠坏，g1/g3/g5 干净，g4 带一小截人台脖子）。

## 已定（负责人 2026-12-15）

5. 换装效果用 Xmax。本机 DM-VTON 画质不可用（衣服像贴图、会盖住脸、把胳膊画坏），停止。云端 WearAct 留作备选。
   Xmax 第三次会话（30 秒，扣 32 积分）截图在本机 `D:\dev\proto\evidence\xmax-snap-sheet.jpg`，不进仓库。
   首帧 10.4s，显示帧率中位 21fps，中途换衣服（上传 + set）0.22s。
   截图里看到的问题，PR5 处理：
   - 输出画面左右相反，进虚拟摄像头前要翻回来（原因未查）。
   - 画面里的其他人也会被换装或改坏，界面要提示只留一人入镜。
   - 手里的物品（手机）会变形或消失。

## 没有证明的

- 腾讯会议 / 微信能不能识别 MF 虚拟摄像头：推测可以，PR0-A 验证
- Xmax 端到端延迟：只有推算下限约 0.45s，PR5 实测
- 声画同步：会议软件直接从麦克风取声音，画面要绕 Xmax 一圈，至少慢约 0.45s，对方会看到口型对不上。
  要不要给声音加同样的延迟（虚拟麦克风），PR5 前定
- RTT 约 200ms 偏高：服务器在哪、是不是走了中继，下次会话记下候选地址类型再看
- 页面显示帧率（17）低于 WebRTC 接收帧率（24）的原因
- Windows 10 用户：第一版不支持（已定 2）
