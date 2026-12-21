#include "capture_format.h"
#include <cstdio>

using namespace avtryon;

static int checks = 0;
#define CHECK(test) do { ++checks; if (!(test)) { std::printf("FAIL %d: %s\n", __LINE__, #test); return 1; } } while (0)

int main() {
  capture::Adapter adapter;
  constexpr ring::Size hd{1280, 720};
  std::vector<uint8_t> image(ring::FrameBytesOf(hd.width, hd.height), 90);
  const auto pixels = hd.width * hd.height;
  for (uint32_t i = pixels; i < image.size(); i += 2) {
    image[i] = 80;
    image[i + 1] = 170;
  }
  image[1] = 110;
  CHECK(adapter.Frame(image.data(), hd, hd, false) == image.data());
  const auto* packed = adapter.Frame(image.data(), hd, hd, true);
  CHECK(packed[0] == 90 && packed[1] == 80 && packed[2] == 110 && packed[3] == 170);
  CHECK(packed[2 * hd.width + 1] == 80 && packed[2 * hd.width + 3] == 170);
  CHECK(packed[2 * pixels - 1] == 170);
  const auto* larger = adapter.Frame(image.data(), hd, {1920, 1080}, false);
  CHECK(larger[0] == 90 && larger[1920 * 1080 - 1] == 90);
  CHECK(larger[1920 * 1080] == 80 && larger[1920 * 1080 * 3 / 2 - 1] == 170);
  const auto* vga = adapter.Frame(image.data(), hd, {640, 480}, true);
  CHECK(vga[0] == 16 && vga[1] == 128 && vga[2 * 640 * 60] == 90);
  CHECK(vga[2 * 640 * 420 - 1] == 170 && vga[2 * 640 * 420] == 16);
  const auto* missing = adapter.Frame(nullptr, {}, {640, 480}, true);
  CHECK(missing[2 * 640 * 60] == 16 && missing[2 * 640 * 60 + 1] == 128);
  CHECK(!capture::Supports(641, 480) && !capture::Supports(3840, 2160));
  std::vector<ring::Size> outputs;
  for (auto size : ring::kSupportedSizes) outputs.push_back(size);
  for (auto size : capture::kCallSizes) outputs.push_back(size);
  for (auto in : ring::kSupportedSizes) {
    std::vector<uint8_t> source(ring::FrameBytesOf(in.width, in.height), 95);
    for (auto out : outputs) {
      CHECK(capture::Supports(out.width, out.height));
      for (bool yuy2 : {false, true}) {
        auto* data = adapter.Frame(source.data(), in, out, yuy2);
        const auto middle = out.width * (out.height / 2) + out.width / 2;
        CHECK(data[middle * (yuy2 ? 2 : 1)] == 95);
        CHECK(data[yuy2 ? 2 * middle + 1 : out.width * out.height + out.width * (out.height / 4) + out.width / 2] == 95);
      }
    }
  }
  std::printf("%d checks passed\n", checks);
}
