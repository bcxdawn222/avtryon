#pragma once

#include "frame_ring.h"

namespace avtryon::capture {

using ring::Size;

// Capture-only sizes. The shared ring still has its original six modes.
inline constexpr Size kCallSizes[] = {{640, 480}, {640, 360}, {320, 240}, {960, 540}};

constexpr bool Supports(uint32_t width, uint32_t height) {
  for (const auto& size : kCallSizes)
    if (width == size.width && height == size.height) return true;
  return ring::SizeOk(width, height);
}

constexpr uint32_t Bytes(uint32_t width, uint32_t height, bool yuy2) {
  return yuy2 ? width * height * 2 : width * height * 3 / 2;
}

// Adapt the already composed frame to the capture format. Never crop a label or paused card.
class Adapter {
 public:
  const uint8_t* Frame(const uint8_t* nv12, Size in, Size out, bool yuy2) {
    if (!nv12) {
      ring::Reader::Black(scaled_, out.width, out.height);
      nv12 = scaled_.data();
    } else if (in.width != out.width || in.height != out.height) {
      Fit(nv12, in, out);
      nv12 = scaled_.data();
    }
    if (!yuy2) return nv12;

    packed_.resize(Bytes(out.width, out.height, true));
    const auto* uv = nv12 + out.width * out.height;
    for (uint32_t y = 0; y < out.height; ++y) {
      const auto* luma = nv12 + y * out.width;
      const auto* chroma = uv + (y / 2) * out.width;
      auto* row = packed_.data() + y * out.width * 2;
      // Y0 U Y1 V: an NV12 chroma row serves both luma rows.
      for (uint32_t x = 0; x < out.width; ++x) {
        row[2 * x] = luma[x];
        row[2 * x + 1] = chroma[x];
      }
    }
    return packed_.data();
  }

 private:
  void Fit(const uint8_t* src, Size in, Size out) {
    Size fit = out;
    if (in.width * out.height > in.height * out.width)
      fit.height = (in.height * out.width / in.width) & ~1u;
    else
      fit.width = (in.width * out.height / in.height) & ~1u;
    // Chroma pairs require even offsets and dimensions.
    const uint32_t left = ((out.width - fit.width) / 2) & ~1u;
    const uint32_t top = ((out.height - fit.height) / 2) & ~1u;
    ring::Reader::Black(scaled_, out.width, out.height);
    Scale<1>(src, in, scaled_.data() + top * out.width + left, fit, out.width);
    Scale<2>(src + in.width * in.height, in,
             scaled_.data() + (out.height + top / 2) * out.width + left, fit, out.width);
  }

  template <uint32_t unit>
  void Scale(const uint8_t* src, Size in, uint8_t* dst, Size fit, uint32_t stride) {
    // One sample per luma pixel or UV pair. Map columns once per plane, not once per row.
    columns_.resize(fit.width / unit);
    for (uint32_t x = 0; x < fit.width / unit; ++x)
      columns_[x] = ((2 * x + 1) * in.width / (2 * fit.width)) * unit;
    for (uint32_t y = 0; y < fit.height / unit; ++y) {
      const auto* row = src + ((2 * y + 1) * in.height / (2 * fit.height)) * in.width;
      for (uint32_t x = 0; x < fit.width / unit; ++x)
        std::memcpy(dst + y * stride + x * unit, row + columns_[x], unit);
    }
  }

  std::vector<uint32_t> columns_;
  std::vector<uint8_t> scaled_;
  std::vector<uint8_t> packed_;
};

}  // namespace avtryon::capture
