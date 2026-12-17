// Frame ring unit tests (PR2): rotation, the paused card after a stale frame, seq wrap, conflict drop, restart, and a two-thread
// torn-frame check. Plain executable registered with CTest: exit code 0 = all checks passed.
#include <atomic>
#include <chrono>
#include <cstdio>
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

static std::vector<uint8_t> Filled(uint8_t value) { return std::vector<uint8_t>(kFrameBytes, value); }

static bool Uniform(const std::vector<uint8_t>& frame, uint8_t value) {
  for (uint8_t b : frame)
    if (b != value) return false;
  return true;
}

static bool IsBlack(const std::vector<uint8_t>& frame) {
  return frame[0] == 16 && frame[kWidth * kHeight - 1] == 16 && frame[kWidth * kHeight] == 128 && frame[kFrameBytes - 1] == 128;
}

static void EmptyRingIsBlack() {
  Ring r;
  Reader reader(r.base());
  CHECK(!reader.LayoutMatches());
  CHECK(reader.Next(T0) == Read::Paused);
  CHECK(IsBlack(reader.frame()));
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
  }
}

static void RepeatsThenPausesAfterOneSecond() {
  Ring r;
  Writer writer(r.base(), 42);
  Reader reader(r.base());
  writer.WritePaused(Filled(200).data());
  writer.Write(1, T0, Filled(7).data());
  CHECK(reader.Next(T0) == Read::Fresh);
  CHECK(reader.Next(T0 + 500000) == Read::Repeat);
  CHECK(reader.Next(T0 + kStaleUs) == Read::Repeat);
  CHECK(Uniform(reader.frame(), 7));
  CHECK(reader.Next(T0 + kStaleUs + 1) == Read::Paused);
  CHECK(Uniform(reader.frame(), 200));
  writer.Write(2, T0 + 2 * kStaleUs, Filled(9).data());
  CHECK(reader.Next(T0 + 2 * kStaleUs) == Read::Fresh);
  CHECK(Uniform(reader.frame(), 9));
}

static void PausedWithoutPausedCardIsBlack() {
  Ring r;
  Writer writer(r.base(), 42);
  Reader reader(r.base());
  writer.Write(1, T0, Filled(7).data());
  CHECK(reader.Next(T0) == Read::Fresh);
  CHECK(reader.Next(T0 + kStaleUs + 1) == Read::Paused);
  CHECK(IsBlack(reader.frame()));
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

static void ConflictKeepsLastFrame() {
  Ring r;
  Writer writer(r.base(), 42);
  Reader reader(r.base());
  writer.Write(1, T0, Filled(1).data());
  CHECK(reader.Next(T0) == Read::Fresh);
  writer.Write(2, T0, Filled(2).data());  // latest is now slot 1
  uint8_t* inside = writer.Begin(1);      // the writer laps into the slot the reader wants
  std::memset(inside, 3, 4096);
  CHECK(reader.Next(T0) == Read::Conflict);
  CHECK(Uniform(reader.frame(), 1));
  writer.Commit(1, 5, T0);
  CHECK(reader.Next(T0) == Read::Fresh);
  CHECK(reader.seq() == 5);
  CHECK(reader.frame()[0] == 3 && reader.frame()[kFrameBytes - 1] == 2);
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

static void RestartedWriterSkipsTheLatestSlot() {
  Ring r;
  {
    Writer first(r.base(), 42);
    first.Write(1, T0, Filled(1).data());
    first.Write(2, T0, Filled(2).data());  // latest = slot 1
  }
  Writer second(r.base(), 43);
  CHECK(second.NextSlot() == 2);
}

static void NoTornFramesUnderConcurrency() {
  Ring r;
  Writer writer(r.base(), 42);
  std::atomic<bool> stop{false};
  std::thread producer([&] {
    std::vector<uint8_t> frame(kFrameBytes);
    for (uint32_t seq = 1; !stop.load(std::memory_order_relaxed); ++seq) {
      uint8_t* dst = writer.Begin(writer.NextSlot());
      std::memset(dst, static_cast<uint8_t>(seq), kFrameBytes);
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
    const uint8_t v = f[0];
    for (uint32_t i = 0; i < kFrameBytes; i += 4093)
      if (f[i] != v) { ++torn; break; }
    if (f[kFrameBytes - 1] != v) ++torn;
  }
  stop = true;
  producer.join();
  std::printf("  concurrency: %d fresh, %d conflicts dropped, %d torn\n", fresh, conflicts, torn);
  CHECK(fresh > 50);
  CHECK(torn == 0);
}

static void PortraitRingIsReadWithItsWidth() {
  Ring r;
  Writer writer(r.base(), 42, true);
  Reader reader(r.base());
  CHECK(reader.LayoutMatches());
  CHECK(reader.width() == kHeight);
  const auto frame = Filled(7);
  writer.Write(1, T0, frame.data());
  CHECK(reader.Next(T0 + 1000) == Read::Fresh);
  CHECK(Uniform(reader.frame(), 7));
}

static void OtherSizesAndVersionOneDoNotMatch() {
  CHECK(SizeOk(kWidth, kHeight) && SizeOk(kHeight, kWidth));
  CHECK(!SizeOk(kWidth, kWidth) && !SizeOk(1920, 1080));
  Ring r;
  Writer writer(r.base(), 42);
  Reader reader(r.base());
  CHECK(reader.width() == kWidth);
  Store<uint32_t>(r.base(), kOffWidth, 1920);
  CHECK(!reader.LayoutMatches());
  Store<uint32_t>(r.base(), kOffWidth, kWidth);
  Store<uint32_t>(r.base(), kOffVersion, 1);
  CHECK(!reader.LayoutMatches());
}

int main() {
  EmptyRingIsBlack();
  PortraitRingIsReadWithItsWidth();
  OtherSizesAndVersionOneDoNotMatch();
  FreshFramesRotateThroughThreeSlots();
  RepeatsThenPausesAfterOneSecond();
  PausedWithoutPausedCardIsBlack();
  SeqWrapsAround();
  ConflictKeepsLastFrame();
  FrameFromEarlierRunIsNeverLive();
  RestartedWriterSkipsTheLatestSlot();
  NoTornFramesUnderConcurrency();
  std::printf("%d checks, %d failed\n", g_checks, g_failures);
  return g_failures == 0 ? 0 : 1;
}
