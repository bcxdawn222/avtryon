# 合规要点清单（音视频换装）

> 第 1–4 节来自项目负责人 2026-12-14 的整理；第 5 节原文已找不到，按 avtryon 的实际实现重写；第 6 节由 shanshang-lead 补充。全部内容需法务确认后再定稿。

## 1. MIT / Apache-2.0 / BSD / zlib 类组件

- 在产品“关于 / 开源许可”页面保留本声明和各组件的版权声明。
- Apache-2.0 组件还要保留 NOTICE 文件（如果有）。

## 2. FFmpeg（GPL 构建）

- 安装包里附带 FFmpeg 许可证文本和版权声明。
- 准备好对应源码，或者提供书面的源码获取承诺。
- 不得把 GPL 库静态链接进主程序后闭源分发。目前是独立进程调用，要一直保持这种隔离方式。

## 3. WebView2

- 控件本身按 BSD-3-Clause 分发。
- 终端运行依赖的 Microsoft Edge WebView2 Runtime 是微软专有组件，最终用户许可以微软条款为准。

## 4. 云 RTC / COS SDK

- 在应用内或官网注明使用了腾讯云 TRTC、声网 Agora、火山引擎 VeRTC、腾讯云 COS。
- 遵守这些平台的开放平台协议和隐私政策。
- avtryon 实际情况（2026-12-17，PR5b）：客户端只带 Xmax Web SDK（MIT）和它的传输层声网 Agora Web SDK 4.24.8。
  Agora 的 npm 包声明 MIT，但没有附许可证原文，只有文件头「Copyright AgoraInc.」，分发条款待法务确认
  （`third_party/licenses/agora-rtc-sdk-ng-NOTICE.txt`）。TRTC、VeRTC、COS 上传和 Agora 美颜扩展都不随客户端分发
  （`apps/ui/build/xmax-proxy.ts`），衣服图片由服务端上传到 Xmax 的 COS。「关于」页列出的就是实际打包的组件。

## 5. 虚拟摄像头滤镜（第 20 项）

> 原清单这一项的原文已找不到（2026-12-16 确认）。以下按 avtryon 的实际实现重写，待法务确认。

- 实现方式：avtryon 的虚拟摄像头是自己的 Media Foundation 媒体源，用 Windows 11 的 `MFCreateVirtualCamera` 注册成系统摄像头，设备名为「avtryon Camera」。没有使用 DirectShow 滤镜，也没有附带 OBS Virtual Camera、Softcam 等第三方虚拟摄像头驱动。
- 代码来源：媒体源基于 VCamSample（MIT，Simon Mourier）修改。许可证全文在 `third_party/licenses/VCamSample-LICENSE.txt`，已列入「关于 / 开源许可」页；改动记录在 `native/vcam/src/vcamsample/README.md`。
- 不引入 GPL 代码：以后如果换用或参考别的虚拟摄像头实现（比如 OBS 的 virtualcam 模块，GPL-2.0），不能把它的代码拷进摄像头 DLL。新组件要先登记进 `third_party/native.json`，lint 规则 `third_party_manifest` 会核对。
- 设备名不能冒充真实硬件或其他品牌，不用「Integrated Camera」「OBS Virtual Camera」这类名字。
- 画面内容：摄像头只输出宿主写进帧环的画面、暂停卡或黑帧，自己不生成、不修改画面。要让第三方软件里的观众看到 AI 合成标识，标识必须烧录在帧里（见第 6 节）。
- 卸载：先移除虚拟摄像头，再注销 COM 组件，注册表里不能留下 CLSID（PR7 验收项）。

## 6. 深度合成与人脸信息（补充，待法务确认）

- 直播、视频通话里实时换装、换脸、换背景，很可能属于《互联网信息服务深度合成管理规定》的管理范围：可能让观众混淆或误认的合成画面，要在显著位置标注“AI 合成”。
- 《人工智能生成合成内容标识办法》（2025-09-01 起施行）要求显式标识；保存或导出的录像文件还要在元数据里加隐式标识。
- 虚拟摄像头把画面输出到第三方会议或直播软件时，标识要直接烧录在画面里。只在本应用界面上显示，对方看不到。
- 人脸属于敏感个人信息：采集、处理前要取得本人的单独同意；用户编辑他人的人脸或形象时，要提示用户先取得对方同意。
- 实现（PR5d「换成图片里的人」）：
  - 每张人物图上传前单独确认：「图中是我本人、原创或虚构形象，或已取得图中本人同意」。
  - 确认说明只在 `services/api/src/character.ts` 维护一份，版本号由文本摘要决定，改一个字就要重新确认。
  - 服务端先写确认记录（账号、图片 sha256、说明版本、确认时间，表 `character_image`），再上传到 Xmax 的 COS；没有当前版本的确认就不上传。上传失败时确认记录也保留。
  - 换人票据绑定这张图地址的 sha256，relay 里换成别的图会被拒。
  - 素材库不放他人或他人作品的形象，包括网上 AI 生成的写实人像。
- 已知限制：
  - 从列表删除人物图时，COS 上的文件不会删。
  - relay 校验只管 HTTP 冗余信令，走 RTC 的指令直接发给 Xmax，服务端拦不到。闪裳也有同样的限制。
