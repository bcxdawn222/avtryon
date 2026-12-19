// Test feeder: writes frames into the real frame ring at a chosen rate with the reference Writer, so the camera's
// 30 fps pacing can be measured against slow or uneven input (PR2 perf: 6 / 17 / 24 / 30 fps).
//   ring_feeder.exe --fps 17 --seconds 12 [--width 1920 --height 1080]
// Frames are flat grey levels of the chosen supported size (default 1280x720) that change every frame; the paused card
// slot is left as the host wrote it when the size stays the same.
// Only for measurement: do not run it while the host is running, both would write the ring.
#include <windows.h>
#include <timeapi.h>

#include <cstdio>
#include <string>
#include <vector>

#include "frame_ring.h"

using namespace avtryon::ring;

static uint64_t NowUs() {
  LARGE_INTEGER t, f;
  QueryPerformanceCounter(&t);
  QueryPerformanceFrequency(&f);
  return static_cast<uint64_t>(t.QuadPart / f.QuadPart * 1000000 + t.QuadPart % f.QuadPart * 1000000 / f.QuadPart);
}

int wmain(int argc, wchar_t** argv) {
  double fps = 30, seconds = 10;
  uint32_t width = kWidth, height = kHeight;
  wchar_t programData[MAX_PATH] = L"C:\\ProgramData";
  GetEnvironmentVariableW(L"ProgramData", programData, MAX_PATH);
  std::wstring path = std::wstring(programData) + L"\\avtryon\\frames.ring";
  for (int i = 1; i + 1 < argc; ++i) {
    if (std::wstring(argv[i]) == L"--fps") fps = _wtof(argv[++i]);
    else if (std::wstring(argv[i]) == L"--seconds") seconds = _wtof(argv[++i]);
    else if (std::wstring(argv[i]) == L"--path") path = argv[++i];
    else if (std::wstring(argv[i]) == L"--width") width = static_cast<uint32_t>(_wtoi(argv[++i]));
    else if (std::wstring(argv[i]) == L"--height") height = static_cast<uint32_t>(_wtoi(argv[++i]));
  }
  if (!SizeOk(width, height)) {
    std::printf("{\"error\":\"unsupported size\",\"width\":%u,\"height\":%u}\n", width, height);
    return 2;
  }
  HANDLE file = CreateFileW(path.c_str(), GENERIC_READ | GENERIC_WRITE, FILE_SHARE_READ | FILE_SHARE_WRITE | FILE_SHARE_DELETE,
                            nullptr, OPEN_EXISTING, FILE_ATTRIBUTE_NORMAL, nullptr);
  if (file == INVALID_HANDLE_VALUE) {
    std::printf("{\"error\":\"cannot open ring (start the host once)\",\"win32\":%lu}\n", GetLastError());
    return 2;
  }
  HANDLE mapping = CreateFileMappingW(file, nullptr, PAGE_READWRITE, 0, kTotalBytes, nullptr);
  auto* base = mapping ? static_cast<uint8_t*>(MapViewOfFile(mapping, FILE_MAP_WRITE, 0, 0, kTotalBytes)) : nullptr;
  if (!base) {
    std::printf("{\"error\":\"cannot map ring\",\"win32\":%lu}\n", GetLastError());
    return 2;
  }
  timeBeginPeriod(1);
  Writer writer(base, GetCurrentProcessId(), width, height);
  const size_t pixels = static_cast<size_t>(width) * height;
  std::vector<uint8_t> frame(FrameBytesOf(width, height));
  const uint64_t start = NowUs(), end = start + static_cast<uint64_t>(seconds * 1e6);
  const double periodUs = 1e6 / fps;
  uint32_t seq = 0;
  for (uint64_t now = start; now < end; now = NowUs()) {
    const uint64_t due = start + static_cast<uint64_t>(seq * periodUs);
    if (now < due) {
      Sleep(static_cast<DWORD>((due - now) / 1000));
      continue;
    }
    ++seq;
    std::memset(frame.data(), 32 + seq % 192, pixels);
    std::memset(frame.data() + pixels, 128, frame.size() - pixels);
    writer.Write(seq, NowUs(), frame.data());
  }
  timeEndPeriod(1);
  std::printf("{\"fps\":%.1f,\"seconds\":%.2f,\"width\":%u,\"height\":%u,\"written\":%u}\n", fps,
              (NowUs() - start) / 1e6, width, height, seq);
  return 0;
}
