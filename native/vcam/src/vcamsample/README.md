# VCamSample media source (vendored)

From https://github.com/smourier/VCamSample, MIT license, copyright Simon Mourier.

Changes for avtryon:

- `FrameGenerator` removed. `MediaStream` takes frames from the frame ring through `src/ring_feed.h`, paced at 30 fps.
- NV12 at 30 fps in every ring size: 1280x720, 720x1280, 1920x1080, 1080x1920, 1536x1152 and 1152x1536 (the ring's
  active size is offered first), CPU sample buffers.
- `MediaSource` keeps the legacy 30 fps sensor profile only and no longer reads AppX package info.
- Own CLSID, defined once in `native/vcam/include/vcam_ids.h`, so it never collides with the VCamSample prototype.
- `SetStreamState` compared nothing (`if (_state = value)`); it now compares.
