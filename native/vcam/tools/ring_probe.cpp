// Read-only probe of the real frame ring file with the same Reader the camera uses.
//   ring_probe.exe [--seconds N] [--path P]
// Samples at 30 Hz like the camera and prints one JSON line: what it read, frames per second, content changes.
// writerFps comes from the seq advance, so it does not depend on how often the probe samples.
#include <windows.h>
#include <timeapi.h>

#include <cstdio>
#include <cstdlib>
#include <string>

#include "frame_ring.h"

using namespace avtryon::ring;

static uint64_t NowUs() {
  LARGE_INTEGER t, f;
  QueryPerformanceCounter(&t);
  QueryPerformanceFrequency(&f);
  return static_cast<uint64_t>(t.QuadPart / f.QuadPart * 1000000 + t.QuadPart % f.QuadPart * 1000000 / f.QuadPart);
}

static uint64_t Fingerprint(const std::vector<uint8_t>& frame) {
  uint64_t hash = 1469598103934665603ull;
  for (size_t i = 0; i < frame.size(); i += 997) hash = (hash ^ frame[i]) * 1099511628211ull;
  return hash;
}

int wmain(int argc, wchar_t** argv) {
  double seconds = 5;
  wchar_t programData[MAX_PATH] = L"C:\\ProgramData";
  GetEnvironmentVariableW(L"ProgramData", programData, MAX_PATH);
  std::wstring path = std::wstring(programData) + L"\\avtryon\\frames.ring";
  for (int i = 1; i + 1 < argc; ++i) {
    if (std::wstring(argv[i]) == L"--seconds") seconds = _wtof(argv[++i]);
    else if (std::wstring(argv[i]) == L"--path") path = argv[++i];
  }
  HANDLE file = CreateFileW(path.c_str(), GENERIC_READ, FILE_SHARE_READ | FILE_SHARE_WRITE | FILE_SHARE_DELETE, nullptr,
                            OPEN_EXISTING, FILE_ATTRIBUTE_NORMAL, nullptr);
  if (file == INVALID_HANDLE_VALUE) {
    std::printf("{\"error\":\"cannot open ring\",\"win32\":%lu}\n", GetLastError());
    return 2;
  }
  HANDLE mapping = CreateFileMappingW(file, nullptr, PAGE_READONLY, 0, kTotalBytes, nullptr);
  const auto* base = mapping ? static_cast<const uint8_t*>(MapViewOfFile(mapping, FILE_MAP_READ, 0, 0, kTotalBytes)) : nullptr;
  if (!base) {
    std::printf("{\"error\":\"cannot map ring\",\"win32\":%lu}\n", GetLastError());
    return 2;
  }
  timeBeginPeriod(1);  // Sleep(33) would otherwise last about 46 ms (15.6 ms timer steps)
  Reader reader(base);
  const bool layout = reader.LayoutMatches();
  const auto latestSeq = [&] { return static_cast<uint32_t>(Load<uint64_t>(base, kOffLatest) >> 32); };
  const uint32_t firstSeq = latestSeq();
  int fresh = 0, repeat = 0, paused = 0, conflict = 0, changes = 0;
  uint64_t lastPrint = 0;
  const uint64_t start = NowUs(), end = start + static_cast<uint64_t>(seconds * 1e6);
  for (uint64_t now = start; now < end; now = NowUs()) {
    switch (reader.Next(now)) {
      case Read::Fresh: ++fresh; break;
      case Read::Repeat: ++repeat; break;
      case Read::Paused: ++paused; break;
      case Read::Conflict: ++conflict; break;
    }
    const uint64_t print = Fingerprint(reader.frame());
    if (print != lastPrint) ++changes;
    lastPrint = print;
    Sleep(33);
  }
  const double elapsed = (NowUs() - start) / 1e6;
  const uint32_t advanced = latestSeq() - firstSeq;
  timeEndPeriod(1);
  std::printf("{\"layout\":%s,\"width\":%u,\"height\":%u,\"frameBytes\":%u,\"writerPid\":%u,\"seconds\":%.2f,"
              "\"writerFps\":%.2f,\"fresh\":%d,\"freshFps\":%.2f,"
              "\"repeat\":%d,\"paused\":%d,\"conflict\":%d,\"contentChanges\":%d,\"lastSeq\":%u}\n",
              layout ? "true" : "false", reader.width(), reader.height(), reader.frameBytes(),
              Load<uint32_t>(base, kOffWriterPid), elapsed, advanced / elapsed, fresh, fresh / elapsed, repeat, paused,
              conflict, changes, reader.seq());
  return layout ? 0 : 3;
}
