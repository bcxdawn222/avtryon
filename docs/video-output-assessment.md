# 虚拟摄像头画质与输出评估

**结论：当前可以采集 1080p 及更高分辨率，但不能对外输出横屏或竖屏 1080p。** 现有输出是 1280×720 或 720×1280、NV12、30 帧/秒。提高采集分辨率能增加裁切前的可用细节，不会改变输出协议。以下仅评估，不更改驱动、安装、上传或输出。源码位置以仓库根目录为起点。

## 1080p 需要哪些改动

| 环节 | 现状与依据 | 若支持横屏 1920×1080、竖屏 1080×1920 |
| --- | --- | --- |
| 合成器 | `apps/ui/src/orientation.ts:19` 的 `frameFor` 和 `apps/ui/src/compositor/layout.ts:7` 的 `FRAME` 固定输出大小。`apps/ui/src/compositor/nv12-gpu.ts:43` 用一像素打包四个字节。 | 两个方向在数学上都能打包，纹理分别为 480×1620、270×2880。需协商输出档位，重建画布、纹理、卡片和读回缓冲，并验证 GPU 尺寸限制、CPU 回落及预览一致性。 |
| 界面与主机 | `apps/ui/src/output.ts:37` 按 `NV12_BYTES` 划分三个视频槽和一个暂停卡槽；`apps/host/MainForm.cs:65` 分配共享缓冲，`:99` 检查尺寸。 | 双端须同步容量、槽偏移、帧长度和就绪校验，切换时不能沿用旧缓冲。 |
| 帧环 | `apps/host/FrameRing.cs:14`、`native/vcam/include/frame_ring.h:14` 的 v2 协议固定每帧 1,382,400 字节、槽跨度 1,384,448 字节。`native/vcam/include/frame_ring.h:51` 只接受现有两种尺寸，`native/vcam/tests/frame_ring_test.cpp:198` 明确拒绝 1920×1080。 | 升级协议版本，同步两端帧长度、含槽头的 4096 字节对齐跨度、映射总长、读写校验及测试。若保留 720p，区分槽容量与当前有效字节；旧版本不兼容时回落到双方支持的档位或拒绝连接。 |
| 虚拟摄像头 | `native/vcam/src/vcamsample/MediaStream.cpp:32` 仅构造两个方向的媒体类型，`:203` 按固定长度复制；`native/vcam/src/ring_feed.h:62` 对布局或宽度不匹配返回黑帧。 | 同步媒体类型、默认顺序、行跨度、码率、样本容量、逐行复制和黑帧。消费者选择的尺寸必须匹配主机实际输出；仅多列两个媒体类型无法完成适配。需要新 DLL 和真实消费端协商、切换及回归测试。 |

**估算：** 8 位 NV12 每帧为宽 × 高 × 1.5 字节，横竖互换不改变大小。按 30 帧/秒、十进制 MB 计：

| 输出 | 单帧字节 | 单次完整搬运 | 四槽净载荷 |
| --- | ---: | ---: | ---: |
| 720p | 1,382,400 | 41.472 MB/s | 5.5296 MB |
| 1080p | 3,110,400 | 93.312 MB/s | 12.4416 MB |

每次搬运的有效数据量为原来的 2.25 倍；GPU 读回、主机复制、驱动取帧分别产生流量。上表不含对齐、额外纹理和读写两端的内存开销，不代表总线实测、网络上传带宽或耗时倍率。低分辨率换装结果放大不会恢复真实细节。

## 色彩声明与 DLL 更新

`apps/ui/src/compositor/nv12.ts:7` 和 `apps/ui/src/compositor/nv12-gpu.ts:58` 均按 BT.709 有限范围编码，亮度 Y 为 16–235，色度 UV 为 16–240。`native/vcam/src/vcamsample/MediaStream.cpp:32` 设置了 NV12 和尺寸等属性，但没有显式声明矩阵与范围。消费者若按全范围解释，黑位可能抬高、白位可能变暗；这不是已证实的实机偏色原因。

建议在公共媒体类型构造处对横竖两种类型都设置 `MF_MT_YUV_MATRIX = MFVideoTransferMatrix_BT709` 和 `MF_MT_VIDEO_NOMINAL_RANGE = MFNominalRange_16_235`，校验属性写入及协商后的读回值，用灰阶和色条核对接收端。无需再压缩一次像素范围。原色与传递函数不能仅凭矩阵推断，需另核实输入色彩链路。

`native/vcam/src/vcamsample/dllmain.cpp:98` 将 DLL 路径写入 CLSID 的 `InprocServer32`；`scripts/verify/vcam-install.ps1:21` 展示开发环境复制和注册的区别。改媒体类型后必须重新构建、替换已注册位置的 DLL，并让持有旧模块的实例释放后重新加载、重新协商。只更新桌面程序或构建目录无效。同一路径、同一 CLSID 且注册完整时通常不必重注册；首次安装、位置或 CLSID 改变、注册缺失或失效时才需安装或重新注册。更换 CLSID 还要同步虚拟设备绑定。本次未替换或注册 DLL。

## 读回、旋转和颗粒

- **异步读回：** `apps/ui/src/compositor/nv12-gpu.ts:281` 同步 `readPixels`，`apps/ui/src/output.ts:90` 随即通知主机。双缓冲或三缓冲 PBO 可将本帧读回与其他工作重叠：向 `PIXEL_PACK_BUFFER` 发起读回，以 `fenceSync` 标记完成，后续非阻塞轮询，再用 `getBufferSubData` 取到共享槽。不能立即等待，也不能提前发槽号。需保留原帧序号和时间戳，处理首帧、积压丢帧、切源清空、上下文丢失和回落。双缓冲净容量估算为 2.76 MB 或 6.22 MB；若晚一帧交付，30 帧/秒时约增加 33 毫秒延迟。不能消除复制，未实测加速，建议先测目标设备的等待时间和端到端延迟。
- **软件旋转：** `apps/ui/src/orientation.ts:25` 只裁切，不旋转。1920×1080 横源竖裁只剩 606×1080。物理竖装但仍输出横图的摄像头，可先按 90° 或 270° 交换逻辑宽高，再裁切；在 `apps/ui/src/compositor/nv12-gpu.ts:205` 和 `apps/ui/src/compositor/effect.ts:75` 将采样坐标逆映射到原图，同时校正邻域采样。同步 `apps/ui/src/compositor/compositor.ts:293` 的 2D 回落与 `apps/ui/src/tryon/frame-source.ts:40` 的上传取景，避免已转正的设备或结果流二次旋转。可利用原始像素，不会给普通横装画面增加细节。
- **颗粒：** `apps/ui/src/compositor/effect.ts:105` 只按 `gl_FragCoord` 生成噪声，同一位置逐帧固定；CPU 参考见 `apps/ui/src/compositor/effect-reference.ts:112`。若需要动态胶片感，可传入随帧序号变化的种子，预览、NV12 和参考测试对同一帧共用种子。代价可能是闪烁及编码负担，未实测，不建议仅为提高清晰度而引入。

## 实测边界

2026-12-16 在 NVIDIA GeForce RTX 5060 Laptop GPU（ANGLE D3D11）运行 `pnpm -C apps/ui test:perf`。`apps/ui/src/compositor/compositor.perf.ts:58` 使用生成的 WebM 测试视频，每组预热 20 帧、测 240 帧，记录 `readFrame` 耗时。四组均使用 GPU，P95 均低于 8 毫秒门限：

| 输入 | 关闭美颜 | 默认参数开启美颜 |
| --- | ---: | ---: |
| 1280×720 | 2.4 毫秒 | 2.2 毫秒 |
| 1920×1080 | 2.1 毫秒 | 2.4 毫秒 |

两档输入都输出 720p。该测试不测相机真实帧率、1080p 输出、虚拟设备协商、PBO 增益或端到端延迟，也不能据此推断开启美颜会加速。
