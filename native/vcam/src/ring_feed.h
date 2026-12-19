#pragma once
// What the camera stream shows, and when. Opens the frame ring read-only (retrying once a second while the host has
// never run) and paces delivery at 30 fps: frame n is due at anchor + n/30 s, sample times only go forward, and a stream
// that fell more than two frames behind starts a new anchor instead of sending a burst.
// The bytes always come from the ring (compositor frames or its paused card), or are black when there is no ring.
#include <windows.h>
#include <mfapi.h>
#include <knownfolders.h>
#include <shlobj.h>

#include <memory>
#include <string>
#include <vector>

#include "frame_ring.h"

class RingFeed {
 public:
  static constexpr LONGLONG kFrame100ns = 10000000 / 30;

  RingFeed() {
    timer_ = CreateWaitableTimerExW(nullptr, nullptr, CREATE_WAITABLE_TIMER_HIGH_RESOLUTION, TIMER_ALL_ACCESS);
  }

  ~RingFeed() {
    Close();
    if (timer_) CloseHandle(timer_);
  }

  RingFeed(const RingFeed&) = delete;
  RingFeed& operator=(const RingFeed&) = delete;

  /** The stream (re)started: the next frame is due now. */
  void Restart() { count_ = 0; }

  /** Wait until the next frame is due; returns its sample time (100 ns, MFGetSystemTime clock), strictly increasing. */
  LONGLONG WaitNextFrame() {
    LONGLONG now = MFGetSystemTime();
    LONGLONG due = anchor_ + count_ * 10000000 / 30;
    if (count_ == 0 || now - due > 2 * kFrame100ns) {
      anchor_ = now;
      count_ = 0;
      due = now;
    }
    if (due > now) {
      LARGE_INTEGER relative{};
      relative.QuadPart = -(due - now);
      if (timer_ && SetWaitableTimerEx(timer_, &relative, 0, nullptr, nullptr, nullptr, 0))
        WaitForSingleObject(timer_, 100);
      else
        Sleep(static_cast<DWORD>((due - now) / 10000));
    }
    ++count_;
    if (due <= last_) due = last_ + 1;
    last_ = due;
    return due;
  }

  /** NV12 bytes (width x height, the stream's active size) to show now. Black at that size when the ring is missing,
   * invalid, or writes another size: the bytes would be a valid frame of the wrong shape. */
  const uint8_t* Frame(uint32_t width, uint32_t height) {
    const uint64_t nowUs = QpcMicroseconds();
    if (!reader_ && nowUs >= nextOpenUs_) Open(nowUs);
    if (reader_ && reader_->Sync()) {
      reader_->Next(nowUs);
      if (reader_->width() == width && reader_->height() == height) return reader_->frame().data();
    }
    return BlackFor(width, height);
  }

  /** The size the host writes now (1280x720 until a ring is there), so the stream can offer it first. */
  avtryon::ring::Size RingSize() {
    const uint64_t nowUs = QpcMicroseconds();
    if (!reader_ && nowUs >= nextOpenUs_) Open(nowUs);
    if (reader_ && reader_->Sync()) return {reader_->width(), reader_->height()};
    return {avtryon::ring::kWidth, avtryon::ring::kHeight};
  }

  /** The clock the host stamps frames with (FrameRing.NowUs in apps/host). */
  static uint64_t QpcMicroseconds() {
    LARGE_INTEGER t, f;
    QueryPerformanceCounter(&t);
    QueryPerformanceFrequency(&f);
    return static_cast<uint64_t>(t.QuadPart / f.QuadPart * 1000000 + t.QuadPart % f.QuadPart * 1000000 / f.QuadPart);
  }

  static std::wstring RingPath() {
    PWSTR folder = nullptr;
    std::wstring path = L"C:\\ProgramData";
    if (SUCCEEDED(SHGetKnownFolderPath(FOLDERID_ProgramData, 0, nullptr, &folder))) path = folder;
    CoTaskMemFree(folder);
    return path + L"\\avtryon\\frames.ring";
  }

 private:
  const uint8_t* BlackFor(uint32_t width, uint32_t height) {
    if (blackWidth_ != width || blackHeight_ != height) {
      avtryon::ring::Reader::Black(black_, width, height);
      blackWidth_ = width;
      blackHeight_ = height;
    }
    return black_.data();
  }

  void Open(uint64_t nowUs) {
    nextOpenUs_ = nowUs + 1000000;
    Close();
    file_ = CreateFileW(RingPath().c_str(), GENERIC_READ, FILE_SHARE_READ | FILE_SHARE_WRITE | FILE_SHARE_DELETE, nullptr,
                        OPEN_EXISTING, FILE_ATTRIBUTE_NORMAL, nullptr);
    if (file_ == INVALID_HANDLE_VALUE) return;
    mapping_ = CreateFileMappingW(file_, nullptr, PAGE_READONLY, 0, avtryon::ring::kTotalBytes, nullptr);
    if (!mapping_) return Close();
    view_ = static_cast<const uint8_t*>(MapViewOfFile(mapping_, FILE_MAP_READ, 0, 0, avtryon::ring::kTotalBytes));
    if (!view_) return Close();
    reader_ = std::make_unique<avtryon::ring::Reader>(view_);
  }

  void Close() {
    reader_.reset();
    if (view_) UnmapViewOfFile(view_);
    if (mapping_) CloseHandle(mapping_);
    if (file_ != INVALID_HANDLE_VALUE) CloseHandle(file_);
    view_ = nullptr;
    mapping_ = nullptr;
    file_ = INVALID_HANDLE_VALUE;
  }

  std::vector<uint8_t> black_;
  uint32_t blackWidth_ = 0;
  uint32_t blackHeight_ = 0;
  HANDLE timer_ = nullptr;
  HANDLE file_ = INVALID_HANDLE_VALUE;
  HANDLE mapping_ = nullptr;
  const uint8_t* view_ = nullptr;
  std::unique_ptr<avtryon::ring::Reader> reader_;
  uint64_t nextOpenUs_ = 0;
  LONGLONG anchor_ = 0;
  LONGLONG count_ = 0;
  LONGLONG last_ = 0;
};
