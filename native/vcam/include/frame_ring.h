#pragma once
// Frame ring between apps/host (writer) and the virtual camera media source (reader): one file mapping under
// ProgramData, readable by Frame Server (LocalService, session 0). The host writes compositor frames only, so the
// reader never draws: it copies NV12 bytes, and falls back to the paused card the host wrote (black if there is none).
// Layout constants are mirrored in apps/host/FrameRing.cs; lint frame_ring_layout keeps both files equal.
#include <atomic>
#include <cstdint>
#include <cstring>
#include <vector>

namespace avtryon::ring {

constexpr uint32_t kMagic = 0x52545641;  // "AVTR"
constexpr uint32_t kVersion = 2;  // 2: the header's width and height are 1280x720 or 720x1280 (portrait)
constexpr uint32_t kWidth = 1280;
constexpr uint32_t kHeight = 720;
constexpr uint32_t kFourccNv12 = 0x3231564E;  // "NV12"
constexpr uint32_t kFrameBytes = 1382400;
constexpr uint32_t kFrameSlots = 3;
constexpr uint32_t kPausedSlot = 3;
constexpr uint32_t kHeaderBytes = 4096;
constexpr uint32_t kSlotHeaderBytes = 64;
constexpr uint32_t kSlotStride = 1384448;
constexpr uint32_t kTotalBytes = 5541888;
constexpr uint64_t kStaleUs = 1000000;

// Header fields.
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

static_assert(kFrameBytes == kWidth * kHeight * 3 / 2);
static_assert(kSlotStride % 4096 == 0 && kSlotStride >= kSlotHeaderBytes + kFrameBytes);
static_assert(kSlotStride - 4096 < kSlotHeaderBytes + kFrameBytes);
static_assert(kTotalBytes == kHeaderBytes + (kFrameSlots + 1) * kSlotStride);

constexpr uint32_t SlotOffset(uint32_t slot) { return kHeaderBytes + slot * kSlotStride; }

/** Landscape kWidth x kHeight or portrait kHeight x kWidth: the same NV12 byte count, so slots never change. */
constexpr bool SizeOk(uint32_t width, uint32_t height) {
  return (width == kWidth && height == kHeight) || (width == kHeight && height == kWidth);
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

/** Seqlock reader. One per mapping view, not thread-safe. frame() always holds a whole frame. */
class Reader {
 public:
  explicit Reader(const uint8_t* base) : base_(base), frame_(kFrameBytes), scratch_(kFrameBytes) { Black(frame_); }

  bool LayoutMatches() const {
    return Load<uint32_t>(base_, kOffMagic) == kMagic && Load<uint32_t>(base_, kOffVersion) == kVersion &&
           SizeOk(Load<uint32_t>(base_, kOffWidth), Load<uint32_t>(base_, kOffHeight)) &&
           Load<uint32_t>(base_, kOffFormat) == kFourccNv12 && Load<uint32_t>(base_, kOffFrameBytes) == kFrameBytes &&
           Load<uint32_t>(base_, kOffSlotCount) == kFrameSlots;
  }

  /** Decide what to show at nowUs (writer's clock) and update frame(). Repeat and Conflict keep the last frame. */
  Read Next(uint64_t nowUs) {
    const uint64_t latest = Load<uint64_t>(base_, kOffLatest);
    const uint32_t slotPlusOne = static_cast<uint32_t>(latest);
    const uint32_t seq = static_cast<uint32_t>(latest >> 32);
    if (slotPlusOne != 0 && slotPlusOne <= kFrameSlots && (!have_ || Newer(seq, seq_))) {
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
      Black(frame_);
    } else if (Copy(kPausedSlot, &unused, &pausedTs)) {
      frame_.swap(scratch_);
    }
    return Read::Paused;
  }

  const std::vector<uint8_t>& frame() const { return frame_; }
  uint32_t seq() const { return seq_; }
  /** The writer's frame width: kWidth for landscape, kHeight for portrait. */
  uint32_t width() const { return Load<uint32_t>(base_, kOffWidth); }

  /** Limited-range black NV12 (Y 16, UV 128): shown when there is no ring or no paused card. */
  static void Black(std::vector<uint8_t>& nv12) {
    std::memset(nv12.data(), 16, kWidth * kHeight);
    std::memset(nv12.data() + kWidth * kHeight, 128, kFrameBytes - kWidth * kHeight);
  }

 private:
  bool Copy(uint32_t slot, uint32_t* seq, uint64_t* ts) {
    const uint8_t* s = base_ + SlotOffset(slot);
    const uint32_t before = Load<uint32_t>(s, kOffLock);
    if (before & 1) return false;
    *seq = Load<uint32_t>(s, kOffFrameSeq);
    *ts = Load<uint64_t>(s, kOffTimestampUs);
    std::memcpy(scratch_.data(), s + kSlotHeaderBytes, kFrameBytes);
    std::atomic_thread_fence(std::memory_order_acquire);
    return Load<uint32_t>(s, kOffLock) == before;
  }

  const uint8_t* base_;
  std::vector<uint8_t> frame_;
  std::vector<uint8_t> scratch_;
  bool have_ = false;
  uint32_t seq_ = 0;
  uint64_t timestampUs_ = 0;
};

/** Reference writer: the algorithm apps/host/FrameRing.cs follows. Used by tests and the ring probe. */
class Writer {
 public:
  explicit Writer(uint8_t* base, uint32_t pid, bool portrait = false) : base_(base) {
    Store<uint32_t>(base_, kOffMagic, kMagic);
    Store<uint32_t>(base_, kOffVersion, kVersion);
    Store<uint32_t>(base_, kOffWidth, portrait ? kHeight : kWidth);
    Store<uint32_t>(base_, kOffHeight, portrait ? kWidth : kHeight);
    Store<uint32_t>(base_, kOffFormat, kFourccNv12);
    Store<uint32_t>(base_, kOffFrameBytes, kFrameBytes);
    Store<uint32_t>(base_, kOffSlotCount, kFrameSlots);
    Store<uint32_t>(base_, kOffWriterPid, pid);
    const uint32_t last = static_cast<uint32_t>(Load<uint64_t>(base_, kOffLatest));
    next_ = last != 0 && last <= kFrameSlots ? last % kFrameSlots : 0;
  }

  /** Next frame slot in rotation; it is never the latest one, which a reader may be copying. */
  uint32_t NextSlot() const { return next_; }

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
    std::memcpy(Begin(slot), nv12, kFrameBytes);
    Commit(slot, seq, timestampUs);
  }

  void WritePaused(const uint8_t* nv12) {
    std::memcpy(Begin(kPausedSlot), nv12, kFrameBytes);
    Commit(kPausedSlot, 0, 0);
  }

 private:
  uint8_t* base_;
  uint32_t next_ = 0;
};

}  // namespace avtryon::ring
