# VCamSample media source (vendored)

From https://github.com/smourier/VCamSample, MIT license, copyright Simon Mourier.
The license text is in `native/vcam/THIRD_PARTY_VCamSample_LICENSE.txt` and goes on the open-source license page (PR6b).

Changes for avtryon:

- `FrameGenerator` removed. `MediaStream` takes frames from the frame ring through `src/ring_feed.h`, paced at 30 fps.
- One media type: NV12 1280x720 at 30 fps, CPU sample buffers.
- `MediaSource` keeps the legacy 30 fps sensor profile only and no longer reads AppX package info.
- Own CLSID, defined once in `native/vcam/include/vcam_ids.h`, so it never collides with the VCamSample prototype.
- `SetStreamState` compared nothing (`if (_state = value)`); it now compares.
