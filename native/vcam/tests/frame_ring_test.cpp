// Frame ring unit tests: every supported size (720p, 1080p, 4:3 and both orientations), the active frame byte count
// from the header, size switching, rotation, the paused card after a stale frame, seq wrap, conflict drop, restart, and
// a two-thread torn-frame check. Plain executable registered with CTest: exit code 0 = all checks passed.
#include <atomic>
#include <chrono>
#include <cstdio>
#include <cstring>
#include <thread>
#include <vector>

#include "frame_ring.h"

using namespace avtryon::ring;

static int g_checks = 0;
static int g_failures = 0;
#define CHECK(cond)                                                     \
  do {                                                                  \
    ++g_checks;                                                         \
    if (!(cond)) {                                                      \
      std::printf("FAIL %s:%d  %s\n", __FILE__, __LINE__, #cond);       \
      ++g_failures;                                                     \
    }                                                                   \
  } while (0)

constexpr uint64_t T0 = 5000000000ull;  // any QPC microsecond value

struct Ring {
  std::vector<uint8_t> bytes = std::vector<uint8_t>(kTotalBytes, 0);
  uint8_t* base() { return bytes.data(); }
};

static std::vector<uint8_t> Filled(uint32_t width, uint32_t height, uint8_t value) {
  return std::vector<uint8_t>(FrameBytesOf(width, height), value);
}

static std::vector<uint8_t> Filled(uint8_t value) { return Filled(kWidth, kHeight, value); }

static std::vector<uint8_t> Pattern(uint32_t width, uint32_t height, uint8_t seed) {
  std::vector<uint8_t> frame(FrameBytesOf(width, height));
  for (size_t i = 0; i < frame.size(); ++i) frame[i] = static_cast<uint8_t>(seed + i * 7);
  return frame;
}

static bool Uniform(const std::vector<uint8_t>& frame, uint8_t value) {
  for (uint8_t b : frame)
    if (b != value) return false;
  return true;
}

static bool IsBlack(const std::vector<uint8_t>& frame, uint32_t width = kWidth, uint32_t height = kHeight) {
  const size_t pixels = static_cast<size_t>(width) * height;
  if (frame.size() != pixels * 3 / 2) return false;
  for (size_t i = 0; i < pixels; ++i)
    if (frame[i] != 16) return false;
  for (size_t i = pixels; i < frame.size(); ++i)
    if (frame[i] != 128) return false;
  return true;
}

static void LayoutConstants() {
  static_assert(kVersion == 3);
  static_assert(kMaxFrameBytes == 1920u * 1080u * 3 / 2);
  static_assert(kSlotStride == 3112960);
  static_assert(kSlotStride % 4096 == 0);
  static_assert(kSlotStride >= kSlotHeaderBytes + kMaxFrameBytes);
  static_assert(kSlotStride - 4096 < kSlotHeaderBytes + kMaxFrameBytes);
  static_assert(kTotalBytes == 12455936);
  static_assert(kTotalBytes == kHeaderBytes + (kFrameSlots + 1) * kSlotStride);
  static_assert(sizeof(kSupportedSizes) / sizeof(kSupportedSizes[0]) == 6);
}

static void SupportedSizes() {
  // 1280x720, 720x1280, 1920x1080, 1080x1920, 1536x1152, 1152x1536.
  static_assert(SizeOk(1280, 720) && SizeOk(720, 1280));
  static_assert(SizeOk(1920, 1080) && SizeOk(1080, 1920));
  static_assert(SizeOk(1536, 1152) && SizeOk(1152, 1536));
  static_assert(!SizeOk(1280, 1280) && !SizeOk(720, 720));
  static_assert(!SizeOk(640, 480) && !SizeOk(1366, 768));
  static_assert(!SizeOk(1920, 1200) && !SizeOk(3840, 2160));
  static_assert(FrameBytesOf(1280, 720) == 1382400 && FrameBytesOf(720, 1280) == 1382400);
  static_assert(FrameBytesOf(1920, 1080) == 3110400 && FrameBytesOf(1080, 1920) == 3110400);
  static_assert(FrameBytesOf(1536, 1152) == 2654208 && FrameBytesOf(1152, 1536) == 2654208);
  static_assert(FrameBytesOf(1280, 1280) == 0 && FrameBytesOf(1920, 1200) == 0);
  for (const Size& size : kSupportedSizes) {
    CHECK(SizeOk(size.width, size.height));
    CHECK(size.width % 2 == 0 && size.height % 2 == 0);
    CHECK(FrameBytesOf(size.width, size.height) == static_cast<uint32_t>(size.width) * size.height * 3 / 2);
    CHECK(FrameBytesOf(size.width, size.height) <= kMaxFrameBytes);
  }
  static_assert(kSupportedSizes[0].width == kWidth && kSupportedSizes[0].height == kHeight);
}

static void EmptyRingIsBlack() {
  Ring r;
  Reader reader(r.base());
  CHECK(!reader.LayoutMatches());
  CHECK(reader.width() == kWidth && reader.height() == kHeight && reader.frameBytes() == 1382400);
  CHECK(reader.Next(T0) == Read::Paused);
  CHECK(IsBlack(reader.frame()));
  CHECK(reader.frame().size() == 1382400);
}

static void DefaultRingIs1280x720() {
  Ring r;
  Writer writer(r.base(), 42);
  Reader reader(r.base());
  CHECK(reader.LayoutMatches());
  CHECK(writer.width() == kWidth && writer.height() == kHeight && writer.frameBytes() == 1382400);
  CHECK(reader.width() == kWidth && reader.height() == kHeight && reader.frameBytes() == 1382400);
  CHECK(Load<uint32_t>(r.base(), kOffWidth) == kWidth);
  CHECK(Load<uint32_t>(r.base(), kOffHeight) == kHeight);
  CHECK(Load<uint32_t>(r.base(), kOffFrameBytes) == 1382400);
  CHECK(Load<uint32_t>(r.base(), kOffVersion) == kVersion);
}

static void FreshFramesRotateThroughThreeSlots() {
  Ring r;
  Writer writer(r.base(), 42);
  Reader reader(r.base());
  CHECK(reader.LayoutMatches());
  for (uint32_t i = 1; i <= 4; ++i) {
    CHECK(writer.NextSlot() == (i - 1) % kFrameSlots);
    const auto frame = Filled(static_cast<uint8_t>(i));
    writer.Write(i, T0 + i * 33333, frame.data());
    CHECK(reader.Next(T0 + i * 33333 + 1000) == Read::Fresh);
    CHECK(reader.seq() == i);
    CHECK(Uniform(reader.frame(), static_cast<uint8_t>(i)));
    CHECK(reader.frame().size() == 1382400);
  }
}

static void EverySupportedSizeReadsItsOwnFrameBytes() {
  for (const Size& size : kSupportedSizes) {
    Ring r;
    Writer writer(r.base(), 42, size.width, size.height);
    Reader reader(r.base());
    const uint32_t bytes = FrameBytesOf(size.width, size.height);
    CHECK(reader.LayoutMatches());
    CHECK(Load<uint32_t>(r.base(), kOffWidth) == size.width);
    CHECK(Load<uint32_t>(r.base(), kOffHeight) == size.height);
    CHECK(Load<uint32_t>(r.base(), kOffFrameBytes) == bytes);
    CHECK(writer.width() == size.width && writer.height() == size.height && writer.frameBytes() == bytes);
    CHECK(reader.width() == size.width && reader.height() == size.height && reader.frameBytes() == bytes);
    const auto frame = Pattern(size.width, size.height, static_cast<uint8_t>(size.width));
    writer.Write(1, T0, frame.data());
    CHECK(reader.Next(T0 + 1000) == Read::Fresh);
    CHECK(reader.seq() == 1);
    CHECK(reader.frame().size() == bytes);
    CHECK(std::memcmp(reader.frame().data(), frame.data(), bytes) == 0);
  }
}

static void ActiveFrameBytesIsNotSlotCapacity() {
  Ring r;
  Writer writer(r.base(), 42);
  Reader reader(r.base());
  const auto frame = Filled(7);
  writer.Write(1, T0, frame.data());
  // Scribble over the image capacity beyond the 1280x720 active bytes in the slot the reader is about to copy.
  uint8_t* image = r.base() + SlotOffset(0) + kSlotHeaderBytes;
  std::memset(image + frame.size(), 0xEE, kMaxFrameBytes - frame.size());
  CHECK(reader.Next(T0 + 1000) == Read::Fresh);
  CHECK(reader.frame().size() == frame.size());
  CHECK(reader.frameBytes() == frame.size());
  CHECK(Uniform(reader.frame(), 7));
}

static void PausedCardAndStaleFollowTheActiveSize() {
  for (const Size& size : kSupportedSizes) {
    Ring r;
    Writer writer(r.base(), 42, size.width, size.height);
    Reader reader(r.base());
    const uint32_t bytes = FrameBytesOf(size.width, size.height);
    const auto paused = Pattern(size.width, size.height, 200);
    const auto live = Pattern(size.width, size.height, 7);
    writer.WritePaused(paused.data());
    writer.Write(1, T0, live.data());
    CHECK(reader.Next(T0) == Read::Fresh);
    CHECK(reader.frame().size() == bytes);
    CHECK(std::memcmp(reader.frame().data(), live.data(), bytes) == 0);
    CHECK(reader.Next(T0 + 500000) == Read::Repeat);
    CHECK(reader.Next(T0 + kStaleUs) == Read::Repeat);
    CHECK(std::memcmp(reader.frame().data(), live.data(), bytes) == 0);
    CHECK(reader.Next(T0 + kStaleUs + 1) == Read::Paused);
    CHECK(reader.frame().size() == bytes);
    CHECK(std::memcmp(reader.frame().data(), paused.data(), bytes) == 0);
    const auto next = Pattern(size.width, size.height, 9);
    writer.Write(2, T0 + 2 * kStaleUs, next.data());
    CHECK(reader.Next(T0 + 2 * kStaleUs) == Read::Fresh);
    CHECK(std::memcmp(reader.frame().data(), next.data(), bytes) == 0);
  }
}

static void PausedWithoutPausedCardIsBlackAtTheActiveSize() {
  for (const Size& size : kSupportedSizes) {
    Ring r;
    Writer writer(r.base(), 42, size.width, size.height);
    Reader reader(r.base());
    const auto frame = Filled(size.width, size.height, 7);
    writer.Write(1, T0, frame.data());
    CHECK(reader.Next(T0) == Read::Fresh);
    CHECK(reader.Next(T0 + kStaleUs + 1) == Read::Paused);
    CHECK(reader.frame().size() == FrameBytesOf(size.width, size.height));
    CHECK(IsBlack(reader.frame(), size.width, size.height));
  }
}

static void SizeSwitchFollowsTheHeaderAndDropsOldContent() {
  Ring r;
  Writer writer(r.base(), 42);
  Reader reader(r.base());
  writer.WritePaused(Filled(200).data());
  writer.Write(1, T0, Filled(7).data());
  CHECK(reader.Next(T0) == Read::Fresh);
  CHECK(reader.frame().size() == 1382400);

  writer.SetSize(1920, 1080);
  CHECK(writer.width() == 1920 && writer.height() == 1080 && writer.frameBytes() == 3110400);
  CHECK(Load<uint32_t>(r.base(), kOffWidth) == 1920);
  CHECK(Load<uint32_t>(r.base(), kOffHeight) == 1080);
  CHECK(Load<uint32_t>(r.base(), kOffFrameBytes) == 3110400);
  CHECK(Load<uint64_t>(r.base(), kOffLatest) == 0);
  CHECK(Load<uint32_t>(r.base() + SlotOffset(kPausedSlot), kOffLock) == 0);
  CHECK(reader.Next(T0 + 1000) == Read::Paused);
  CHECK(reader.width() == 1920 && reader.height() == 1080 && reader.frameBytes() == 3110400);
  CHECK(reader.frame().size() == 3110400);
  CHECK(IsBlack(reader.frame(), 1920, 1080));

  const auto hd = Filled(1920, 1080, 9);
  writer.Write(2, T0 + 2000, hd.data());
  CHECK(reader.Next(T0 + 3000) == Read::Fresh);
  CHECK(reader.seq() == 2);
  CHECK(Uniform(reader.frame(), 9));
  CHECK(reader.frame().size() == 3110400);

  // Switching to a portrait size of the same byte count still republishes the layout.
  writer.SetSize(720, 1280);
  CHECK(Load<uint32_t>(r.base(), kOffWidth) == 720);
  CHECK(Load<uint32_t>(r.base(), kOffHeight) == 1280);
  CHECK(Load<uint32_t>(r.base(), kOffFrameBytes) == 1382400);
  CHECK(reader.Next(T0 + 4000) == Read::Paused);
  CHECK(reader.width() == 720 && reader.height() == 1280 && reader.frameBytes() == 1382400);
  CHECK(IsBlack(reader.frame(), 720, 1280));
  const auto portrait = Filled(720, 1280, 11);
  writer.Write(3, T0 + 5000, portrait.data());
  CHECK(reader.Next(T0 + 6000) == Read::Fresh);
  CHECK(Uniform(reader.frame(), 11));
  CHECK(reader.frame().size() == 1382400);

  // And to 4:3.
  writer.SetSize(1536, 1152);
  CHECK(reader.Next(T0 + 7000) == Read::Paused);
  CHECK(reader.width() == 1536 && reader.height() == 1152 && reader.frameBytes() == 2654208);
  CHECK(IsBlack(reader.frame(), 1536, 1152));
  const auto r43 = Filled(1536, 1152, 13);
  writer.Write(4, T0 + 8000, r43.data());
  CHECK(reader.Next(T0 + 9000) == Read::Fresh);
  CHECK(Uniform(reader.frame(), 13));
  CHECK(reader.frame().size() == 2654208);
}

static void SeqWrapsAround() {
  Ring r;
  Writer writer(r.base(), 42);
  Reader reader(r.base());
  const uint32_t seqs[] = {0xFFFFFFFEu, 0xFFFFFFFFu, 0u, 1u};
  uint8_t fill = 1;
  for (uint32_t seq : seqs) {
    writer.Write(seq, T0, Filled(fill).data());
    CHECK(reader.Next(T0) == Read::Fresh);
    CHECK(reader.seq() == seq);
    CHECK(Uniform(reader.frame(), fill));
    ++fill;
  }
  writer.Write(0xFFFFFFFFu, T0, Filled(99).data());  // older than 1 after the wrap
  CHECK(reader.Next(T0) == Read::Repeat);
  CHECK(Uniform(reader.frame(), 4));
}

static void ConflictKeepsLastFrameAt1080p() {
  Ring r;
  Writer writer(r.base(), 42, 1920, 1080);
  Reader reader(r.base());
  const uint32_t bytes = writer.frameBytes();
  writer.Write(1, T0, Filled(1920, 1080, 1).data());
  CHECK(reader.Next(T0) == Read::Fresh);
  writer.Write(2, T0, Filled(1920, 1080, 2).data());  // latest is now slot 1
  uint8_t* inside = writer.Begin(1);                  // the writer laps into the slot the reader wants
  std::memset(inside, 3, 4096);
  CHECK(reader.Next(T0) == Read::Conflict);
  CHECK(Uniform(reader.frame(), 1));
  CHECK(reader.frame().size() == bytes);
  writer.Commit(1, 5, T0);
  CHECK(reader.Next(T0) == Read::Fresh);
  CHECK(reader.seq() == 5);
  CHECK(reader.frame().size() == bytes);
  CHECK(reader.frame()[0] == 3 && reader.frame()[bytes - 1] == 2);
}

static void FrameFromEarlierRunIsNeverLive() {
  Ring r;
  {
    Writer writer(r.base(), 42);
    writer.WritePaused(Filled(200).data());
    writer.Write(1, T0, Filled(5).data());
  }
  Reader reader(r.base());
  CHECK(reader.Next(T0 + 10 * kStaleUs) == Read::Paused);
  CHECK(Uniform(reader.frame(), 200));
}

static void ConnectedReaderFollowsRestartedSequence() {
  Ring r;
  Writer first(r.base(), 42);
  Reader reader(r.base());
  first.Write(10000, T0, Filled(60).data());
  CHECK(reader.Next(T0) == Read::Fresh);
  Writer next(r.base(), 43);
  next.Write(1, T0 + 1000, Filled(80).data());
  CHECK(reader.Next(T0 + 1000) == Read::Fresh);
  CHECK(Uniform(reader.frame(), 80));
  next.Write(1, T0 + 2000, Filled(90).data());
  CHECK(reader.Next(T0 + 2000) == Read::Fresh);
  CHECK(Uniform(reader.frame(), 90));
  CHECK(reader.Next(T0 + 3000) == Read::Repeat);
  CHECK(reader.Next(T0 + 3000 + kStaleUs) == Read::Paused);
  CHECK(IsBlack(reader.frame()));
}

static void RestartedWriterSkipsTheLatestSlot() {
  Ring r;
  {
    Writer first(r.base(), 42);
    first.Write(1, T0, Filled(1).data());
    first.Write(2, T0, Filled(2).data());  // latest = slot 1
  }
  Writer second(r.base(), 43);
  CHECK(second.NextSlot() == 2);
  CHECK(Load<uint64_t>(r.base(), kOffLatest) != 0);
}

static void RestartedWriterWithAnotherSizeDropsOldFrames() {
  Ring r;
  {
    Writer first(r.base(), 42);
    first.Write(1, T0, Filled(1).data());
    first.Write(2, T0, Filled(2).data());
  }
  Writer second(r.base(), 43, 1920, 1080);
  CHECK(second.width() == 1920 && second.height() == 1080 && second.frameBytes() == 3110400);
  CHECK(Load<uint32_t>(r.base(), kOffWidth) == 1920);
  CHECK(Load<uint32_t>(r.base(), kOffHeight) == 1080);
  CHECK(Load<uint32_t>(r.base(), kOffFrameBytes) == 3110400);
  CHECK(Load<uint64_t>(r.base(), kOffLatest) == 0);
  CHECK(second.NextSlot() == 0);
  Reader reader(r.base());
  CHECK(reader.LayoutMatches());
  CHECK(reader.Next(T0) == Read::Paused);
  CHECK(IsBlack(reader.frame(), 1920, 1080));
}

static void HeaderMustMatchTheActiveSizeAndVersion() {
  Ring r;
  Writer writer(r.base(), 42);
  Reader reader(r.base());
  CHECK(reader.LayoutMatches());
  CHECK(reader.width() == kWidth);
  // An unsupported width/height pair, even with kMaxFrameBytes, does not match.
  Store<uint32_t>(r.base(), kOffWidth, 1920);
  CHECK(!reader.LayoutMatches());
  Store<uint32_t>(r.base(), kOffHeight, 1080);
  CHECK(!reader.LayoutMatches());  // frame bytes still 1382400, not 3110400
  Store<uint32_t>(r.base(), kOffFrameBytes, kMaxFrameBytes);
  CHECK(reader.LayoutMatches());  // 1920x1080 is a real layout
  CHECK(reader.Sync());
  CHECK(reader.width() == 1920 && reader.height() == 1080 && reader.frameBytes() == 3110400);
  // Version 2 (fixed 1382400-byte slots) and a slot capacity written as the frame length do not match.
  Store<uint32_t>(r.base(), kOffVersion, 2);
  CHECK(!reader.LayoutMatches());
  Store<uint32_t>(r.base(), kOffVersion, kVersion);
  Store<uint32_t>(r.base(), kOffWidth, kWidth);
  Store<uint32_t>(r.base(), kOffHeight, kHeight);
  Store<uint32_t>(r.base(), kOffFrameBytes, kMaxFrameBytes);
  CHECK(!reader.LayoutMatches());  // 1280x720 never carries the slot capacity as its frame length
  Store<uint32_t>(r.base(), kOffFrameBytes, 1382400);
  CHECK(reader.LayoutMatches());
  Store<uint32_t>(r.base(), kOffSlotCount, 2);
  CHECK(!reader.LayoutMatches());
  Store<uint32_t>(r.base(), kOffSlotCount, kFrameSlots);
  CHECK(reader.LayoutMatches());
}

static void NoTornFramesUnderConcurrency() {
  constexpr uint32_t kW = 1920, kH = 1080;
  const uint32_t bytes = FrameBytesOf(kW, kH);
  Ring r;
  Writer writer(r.base(), 42, kW, kH);
  std::atomic<bool> stop{false};
  std::thread producer([&] {
    for (uint32_t seq = 1; !stop.load(std::memory_order_relaxed); ++seq) {
      uint8_t* dst = writer.Begin(writer.NextSlot());
      std::memset(dst, static_cast<uint8_t>(seq), bytes);
      writer.Commit(writer.NextSlot(), seq, T0);
    }
  });
  Reader reader(r.base());
  int fresh = 0, conflicts = 0, torn = 0;
  const auto end = std::chrono::steady_clock::now() + std::chrono::milliseconds(400);
  while (std::chrono::steady_clock::now() < end) {
    const Read result = reader.Next(T0);
    if (result == Read::Conflict) ++conflicts;
    if (result != Read::Fresh) continue;
    ++fresh;
    const auto& f = reader.frame();
    if (f.size() != bytes) {
      ++torn;
      continue;
    }
    const uint8_t v = f[0];
    for (uint32_t i = 0; i < bytes; i += 4093)
      if (f[i] != v) { ++torn; break; }
    if (f[bytes - 1] != v) ++torn;
  }
  stop = true;
  producer.join();
  std::printf("  concurrency: %d fresh, %d conflicts dropped, %d torn\n", fresh, conflicts, torn);
  CHECK(fresh > 20);
  CHECK(torn == 0);
}

int main() {
  LayoutConstants();
  SupportedSizes();
  EmptyRingIsBlack();
  DefaultRingIs1280x720();
  FreshFramesRotateThroughThreeSlots();
  EverySupportedSizeReadsItsOwnFrameBytes();
  ActiveFrameBytesIsNotSlotCapacity();
  PausedCardAndStaleFollowTheActiveSize();
  PausedWithoutPausedCardIsBlackAtTheActiveSize();
  SizeSwitchFollowsTheHeaderAndDropsOldContent();
  SeqWrapsAround();
  ConflictKeepsLastFrameAt1080p();
  FrameFromEarlierRunIsNeverLive();
  ConnectedReaderFollowsRestartedSequence();
  RestartedWriterSkipsTheLatestSlot();
  RestartedWriterWithAnotherSizeDropsOldFrames();
  HeaderMustMatchTheActiveSizeAndVersion();
  NoTornFramesUnderConcurrency();
  std::printf("%d checks, %d failed\n", g_checks, g_failures);
  return g_failures == 0 ? 0 : 1;
}
