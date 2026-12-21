#pragma once
// Frame ring between apps/host (writer) and the virtual camera media source (reader): one file mapping under
// ProgramData, readable by Frame Server (LocalService, session 0). The host writes compositor frames only, so the
// reader never draws: it copies NV12 bytes, and falls back to the paused card the host wrote (black if there is none).
// Layout constants are mirrored in apps/host/FrameRing.cs; lint frame_ring_layout keeps both files equal.
#include <atomic>
#include <cassert>
#include <cstdint>
#include <cstring>
#include <vector>

namespace avtryon::ring {

constexpr uint32_t kMagic = 0x52545641;  // "AVTR"
constexpr uint32_t kVersion = 3;  // 3: slots hold any supported NV12 size; the header says which one is live
constexpr uint32_t kWidth = 1280;  // default active size: 16:9 720p
constexpr uint32_t kHeight = 720;
constexpr uint32_t kFourccNv12 = 0x3231564E;  // "NV12"
constexpr uint32_t kMaxFrameBytes = 3110400;  // 1920x1080 NV12: the largest supported frame, one slot's image capacity
constexpr uint32_t kFrameSlots = 3;
constexpr uint32_t kPausedSlot = 3;
constexpr uint32_t kHeaderBytes = 4096;
constexpr uint32_t kSlotHeaderBytes = 64;
constexpr uint32_t kSlotStride = 3112960;  // 64 + kMaxFrameBytes rounded up to 4096
constexpr uint32_t kTotalBytes = 12455936;
constexpr uint64_t kStaleUs = 1000000;

// Header fields. OffWidth, OffHeight and OffFrameBytes describe the frame size that is live right now
// (width * height * 3 / 2 bytes at the front of each slot), never the slot capacity.
constexpr uint32_t kOffMagic = 0;
constexpr uint32_t kOffVersion = 4;
constexpr uint32_t kOffWidth = 8;
constexpr uint32_t kOffHeight = 12;
constexpr uint32_t kOffFormat = 16;
constexpr uint32_t kOffFrameBytes = 20;
constexpr uint32_t kOffSlotCount = 24;
constexpr uint32_t kOffWriterPid = 28;
constexpr uint32_t kOffLatest = 32;  // uint64: frame seq << 32 | (slot + 1); 0 = nothing written yet

// Slot header fields; the NV12 bytes follow at kSlotHeaderBytes.
constexpr uint32_t kOffLock = 0;  // seqlock: odd while the writer is inside the slot
constexpr uint32_t kOffFrameSeq = 4;
constexpr uint32_t kOffTimestampUs = 8;  // QueryPerformanceCounter in microseconds, the same clock in every process

/** One output size the ring carries (NV12, both sides even). */
struct Size {
  uint32_t width;
  uint32_t height;
};

/** Every supported size, the default 1280x720 first. */
inline constexpr Size kSupportedSizes[] = {
    {kWidth, kHeight},  // 1280x720 16:9 720p
    {kHeight, kWidth},  // 720x1280 9:16 720p
    {1920, 1080},       // 1920x1080 16:9 1080p
    {1080, 1920},       // 1080x1920 9:16 1080p
    {1536, 1152},       // 1536x1152 4:3
    {1152, 1536},       // 1152x1536 3:4
};

static_assert(kMaxFrameBytes == 1920u * 1080u * 3 / 2);
static_assert(kSlotStride % 4096 == 0 && kSlotStride >= kSlotHeaderBytes + kMaxFrameBytes);
static_assert(kSlotStride - 4096 < kSlotHeaderBytes + kMaxFrameBytes);
static_assert(kTotalBytes == kHeaderBytes + (kFrameSlots + 1) * kSlotStride);
static_assert(kSupportedSizes[0].width == kWidth && kSupportedSizes[0].height == kHeight);

constexpr uint32_t SlotOffset(uint32_t slot) { return kHeaderBytes + slot * kSlotStride; }

/** True when width x height is one of kSupportedSizes. */
constexpr bool SizeOk(uint32_t width, uint32_t height) {
  for (const Size& size : kSupportedSizes)
    if (size.width == width && size.height == height) return true;
  return false;
}

/** NV12 bytes of one width x height frame, or 0 when the size is not supported. */
constexpr uint32_t FrameBytesOf(uint32_t width, uint32_t height) {
  return SizeOk(width, height) ? width * height * 3 / 2 : 0;
}

/** True when a is after b, also across the 2^32 wrap. */
constexpr bool Newer(uint32_t a, uint32_t b) { return static_cast<int32_t>(a - b) > 0; }

template <typename T>
T Load(const uint8_t* base, uint32_t offset) {
  return std::atomic_ref<T>(*reinterpret_cast<T*>(const_cast<uint8_t*>(base) + offset)).load(std::memory_order_acquire);
}

template <typename T>
void Store(uint8_t* base, uint32_t offset, T value) {
  std::atomic_ref<T>(*reinterpret_cast<T*>(base + offset)).store(value, std::memory_order_release);
}

enum class Read { Fresh, Repeat, Paused, Conflict };

/** Seqlock reader. One per mapping view, not thread-safe. frame() always holds a whole frame of the active size. */
class Reader {
 public:
  explicit Reader(const uint8_t* base)
      : base_(base),
        frame_(static_cast<size_t>(kWidth) * kHeight * 3 / 2),
        scratch_(static_cast<size_t>(kWidth) * kHeight * 3 / 2) {
    Black(frame_, width_, height_);
    Sync();
  }

  /** The header names a supported size whose frame byte count matches it (never the slot capacity). */
  bool LayoutMatches() const {
    uint32_t width = 0, height = 0, frameBytes = 0;
    return ReadHeader(&width, &height, &frameBytes);
  }

  /** Re-read the header; on a valid layout different from the current one, switch buffers to it and show black until
   * the writer commits a frame of the new size. */
  bool Sync() {
    uint32_t width = 0, height = 0, frameBytes = 0;
    if (!ReadHeader(&width, &height, &frameBytes)) return false;
    if (width != width_ || height != height_ || frameBytes != frameBytes_) {
      width_ = width;
      height_ = height;
      frameBytes_ = frameBytes;
      frame_.assign(frameBytes_, 0);
      scratch_.assign(frameBytes_, 0);
      Black(frame_, width_, height_);
      have_ = false;
      seq_ = 0;
      timestampUs_ = 0;
    }
    return true;
  }

  /** Decide what to show at nowUs (writer's clock) and update frame(). Repeat and Conflict keep the last frame. */
  Read Next(uint64_t nowUs) {
    Sync();
    const uint64_t latest = Load<uint64_t>(base_, kOffLatest);
    const uint32_t slotPlusOne = static_cast<uint32_t>(latest);
    const uint32_t seq = static_cast<uint32_t>(latest >> 32);
    // A desktop restart or page reload resets seq while the capture client can stay connected.
    // Only a strictly newer machine-clock timestamp can override the sequence ordering.
    if (slotPlusOne != 0 && slotPlusOne <= kFrameSlots &&
        (!have_ || Newer(seq, seq_) || Load<uint64_t>(base_ + SlotOffset(slotPlusOne - 1), kOffTimestampUs) > timestampUs_)) {
      uint64_t ts = 0;
      uint32_t copied = 0;
      if (!Copy(slotPlusOne - 1, &copied, &ts)) return Read::Conflict;
      if (nowUs - ts <= kStaleUs) {
        frame_.swap(scratch_);
        have_ = true;
        seq_ = copied;
        timestampUs_ = ts;
        return Read::Fresh;
      }
      // A frame left from an earlier run: never show it as live.
      have_ = true;
      seq_ = copied;
      timestampUs_ = ts;
    }
    if (have_ && nowUs - timestampUs_ <= kStaleUs) return Read::Repeat;
    uint32_t unused = 0;
    uint64_t pausedTs = 0;
    if (Load<uint32_t>(base_ + SlotOffset(kPausedSlot), kOffLock) == 0) {
      Black(frame_, width_, height_);
    } else if (Copy(kPausedSlot, &unused, &pausedTs)) {
      frame_.swap(scratch_);
    }
    return Read::Paused;
  }

  const std::vector<uint8_t>& frame() const { return frame_; }
  uint32_t seq() const { return seq_; }
  /** The active frame size and byte count read from the header; never the slot capacity. */
  uint32_t width() const { return width_; }
  uint32_t height() const { return height_; }
  uint32_t frameBytes() const { return frameBytes_; }

  /** Limited-range black NV12 (Y 16, UV 128) at width x height, resized to its byte count. */
  static void Black(std::vector<uint8_t>& nv12, uint32_t width = kWidth, uint32_t height = kHeight) {
    const size_t pixels = static_cast<size_t>(width) * height;
    if (nv12.size() != pixels * 3 / 2) nv12.resize(pixels * 3 / 2);
    std::memset(nv12.data(), 16, pixels);
    std::memset(nv12.data() + pixels, 128, pixels / 2);
  }

 private:
  bool ReadHeader(uint32_t* width, uint32_t* height, uint32_t* frameBytes) const {
    const uint32_t w = Load<uint32_t>(base_, kOffWidth);
    const uint32_t h = Load<uint32_t>(base_, kOffHeight);
    const uint32_t bytes = Load<uint32_t>(base_, kOffFrameBytes);
    if (Load<uint32_t>(base_, kOffMagic) != kMagic || Load<uint32_t>(base_, kOffVersion) != kVersion ||
        Load<uint32_t>(base_, kOffFormat) != kFourccNv12 || Load<uint32_t>(base_, kOffSlotCount) != kFrameSlots ||
        !SizeOk(w, h) || bytes != FrameBytesOf(w, h))
      return false;
    *width = w;
    *height = h;
    *frameBytes = bytes;
    return true;
  }

  bool Copy(uint32_t slot, uint32_t* seq, uint64_t* ts) {
    const uint8_t* s = base_ + SlotOffset(slot);
    const uint32_t before = Load<uint32_t>(s, kOffLock);
    if (before & 1) return false;
    *seq = Load<uint32_t>(s, kOffFrameSeq);
    *ts = Load<uint64_t>(s, kOffTimestampUs);
    std::memcpy(scratch_.data(), s + kSlotHeaderBytes, frameBytes_);
    std::atomic_thread_fence(std::memory_order_acquire);
    return Load<uint32_t>(s, kOffLock) == before;
  }

  const uint8_t* base_;
  uint32_t width_ = kWidth;
  uint32_t height_ = kHeight;
  uint32_t frameBytes_ = kWidth * kHeight * 3 / 2;
  std::vector<uint8_t> frame_;
  std::vector<uint8_t> scratch_;
  bool have_ = false;
  uint32_t seq_ = 0;
  uint64_t timestampUs_ = 0;
};

/** Reference writer: the algorithm apps/host/FrameRing.cs follows. Used by tests and the ring feeder. */
class Writer {
 public:
  explicit Writer(uint8_t* base, uint32_t pid, uint32_t width = kWidth, uint32_t height = kHeight)
      : base_(base), width_(width), height_(height), frameBytes_(FrameBytesOf(width, height)) {
    assert(SizeOk(width, height));
    // Reopening the ring with another layout drops the old frames and paused card from the live path; the same
    // layout keeps them (a restarted writer skips the slot the last writer made latest).
    const bool sameLayout = Load<uint32_t>(base_, kOffMagic) == kMagic && Load<uint32_t>(base_, kOffVersion) == kVersion &&
                            Load<uint32_t>(base_, kOffWidth) == width_ && Load<uint32_t>(base_, kOffHeight) == height_ &&
                            Load<uint32_t>(base_, kOffFrameBytes) == frameBytes_;
    if (!sameLayout) {
      Store<uint64_t>(base_, kOffLatest, 0);
      Store<uint32_t>(base_ + SlotOffset(kPausedSlot), kOffLock, 0);
    }
    Store<uint32_t>(base_, kOffMagic, kMagic);
    Store<uint32_t>(base_, kOffVersion, kVersion);
    Store<uint32_t>(base_, kOffWidth, width_);
    Store<uint32_t>(base_, kOffHeight, height_);
    Store<uint32_t>(base_, kOffFormat, kFourccNv12);
    Store<uint32_t>(base_, kOffFrameBytes, frameBytes_);
    Store<uint32_t>(base_, kOffSlotCount, kFrameSlots);
    Store<uint32_t>(base_, kOffWriterPid, pid);
    const uint32_t last = static_cast<uint32_t>(Load<uint64_t>(base_, kOffLatest));
    next_ = last != 0 && last <= kFrameSlots ? last % kFrameSlots : 0;
  }

  /** Next frame slot in rotation; it is never the latest one, which a reader may be copying. */
  uint32_t NextSlot() const { return next_; }
  uint32_t width() const { return width_; }
  uint32_t height() const { return height_; }
  uint32_t frameBytes() const { return frameBytes_; }

  /** Switches the active frame size. Frames and the paused card of the old size stop counting until new-size writes. */
  void SetSize(uint32_t width, uint32_t height) {
    assert(SizeOk(width, height));
    if (width == width_ && height == height_) return;
    // Drop old-size content first, then publish frameBytes, height, width: a reader rejects torn combinations.
    Store<uint64_t>(base_, kOffLatest, 0);
    Store<uint32_t>(base_ + SlotOffset(kPausedSlot), kOffLock, 0);
    width_ = width;
    height_ = height;
    frameBytes_ = FrameBytesOf(width, height);
    Store<uint32_t>(base_, kOffFrameBytes, frameBytes_);
    Store<uint32_t>(base_, kOffHeight, height_);
    Store<uint32_t>(base_, kOffWidth, width_);
  }

  uint8_t* Begin(uint32_t slot) {
    uint8_t* s = base_ + SlotOffset(slot);
    Store<uint32_t>(s, kOffLock, Load<uint32_t>(s, kOffLock) + 1);
    std::atomic_thread_fence(std::memory_order_release);
    return s + kSlotHeaderBytes;
  }

  void Commit(uint32_t slot, uint32_t seq, uint64_t timestampUs) {
    uint8_t* s = base_ + SlotOffset(slot);
    Store<uint32_t>(s, kOffFrameSeq, seq);
    Store<uint64_t>(s, kOffTimestampUs, timestampUs);
    Store<uint32_t>(s, kOffLock, Load<uint32_t>(s, kOffLock) + 1);
    if (slot == kPausedSlot) return;
    Store<uint64_t>(base_, kOffLatest, static_cast<uint64_t>(seq) << 32 | (slot + 1));
    next_ = (slot + 1) % kFrameSlots;
  }

  void Write(uint32_t seq, uint64_t timestampUs, const uint8_t* nv12) {
    const uint32_t slot = next_;
    std::memcpy(Begin(slot), nv12, frameBytes_);
    Commit(slot, seq, timestampUs);
  }

  void WritePaused(const uint8_t* nv12) {
    std::memcpy(Begin(kPausedSlot), nv12, frameBytes_);
    Commit(kPausedSlot, 0, 0);
  }

 private:
  uint8_t* base_;
  uint32_t width_;
  uint32_t height_;
  uint32_t frameBytes_;
  uint32_t next_ = 0;
};

}  // namespace avtryon::ring
