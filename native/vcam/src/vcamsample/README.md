# VCamSample media source (vendored)

From https://github.com/smourier/VCamSample, MIT license, copyright Simon Mourier.

Changes for avtryon:

- `FrameGenerator` removed. `MediaStream` takes frames from the frame ring through `src/ring_feed.h`, paced at 30 fps.
- 以 30 fps 提供 NV12 和 YUY2。优先使用帧环当前的 NV12 尺寸，另提供 640×480、640×360、320×240、960×540。
  仅在输出端按协商尺寸等比缩放并补边，不改变合成内容、帧环格式或暂停卡策略。
- `MediaSource` keeps the legacy 30 fps sensor profile only and no longer reads AppX package info.
- Own CLSID, defined once in `native/vcam/include/vcam_ids.h`, so it never collides with the VCamSample prototype.
- `SetStreamState` compared nothing (`if (_state = value)`); it now compares.
