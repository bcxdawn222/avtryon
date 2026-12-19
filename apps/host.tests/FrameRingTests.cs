namespace Avtryon.Host.Tests;

public sealed class FrameRingTests : IDisposable
{
    const uint DefaultBytes = 1280 * 720 * 3 / 2;
    const uint MaxBytes = 1920 * 1080 * 3 / 2;

    readonly string dir = Path.Combine(Path.GetTempPath(), "avtryon-ring-" + Guid.NewGuid().ToString("N"));
    readonly string path;

    public FrameRingTests()
    {
        Directory.CreateDirectory(dir);
        path = Path.Combine(dir, "frames.ring");
    }

    public void Dispose()
    {
        if (Directory.Exists(dir)) Directory.Delete(dir, true);
    }

    static uint U32(byte[] bytes, int offset) => BitConverter.ToUInt32(bytes, offset);
    static ulong U64(byte[] bytes, int offset) => BitConverter.ToUInt64(bytes, offset);

    byte[] ReadAt(long offset, int count)
    {
        using var stream = new FileStream(path, FileMode.Open, FileAccess.Read, FileShare.ReadWrite | FileShare.Delete);
        stream.Seek(offset, SeekOrigin.Begin);
        var buffer = new byte[count];
        stream.ReadExactly(buffer);
        return buffer;
    }

    static byte[] Bytes(int length, byte value)
    {
        var bytes = new byte[length];
        Array.Fill(bytes, value);
        return bytes;
    }

    [Fact]
    public void Opens_with_the_1280x720_default_and_the_new_layout_constants()
    {
        using var ring = FrameRing.Open(path);
        Assert.Equal(3u, FrameRing.Version);
        Assert.Equal(1280u, FrameRing.Width);
        Assert.Equal(720u, FrameRing.Height);
        Assert.Equal(MaxBytes, FrameRing.MaxFrameBytes);
        Assert.Equal(3112960u, FrameRing.SlotStride);
        Assert.Equal(12455936u, FrameRing.TotalBytes);
        Assert.Equal(FrameRing.TotalBytes, (uint)new FileInfo(path).Length);
        Assert.Equal(DefaultBytes, FrameRing.DefaultFrameBytes);
        Assert.Equal(1280u, ring.ActiveWidth);
        Assert.Equal(720u, ring.ActiveHeight);
        Assert.Equal(DefaultBytes, ring.ActiveFrameBytes);

        var header = ReadAt(0, 64);
        Assert.Equal(FrameRing.Magic, U32(header, 0));
        Assert.Equal(FrameRing.Version, U32(header, 4));
        Assert.Equal(1280u, U32(header, 8));
        Assert.Equal(720u, U32(header, 12));
        Assert.Equal(FrameRing.FourccNv12, U32(header, 16));
        Assert.Equal(DefaultBytes, U32(header, 20));
        Assert.Equal(FrameRing.FrameSlots, U32(header, 24));
        Assert.Equal((uint)Environment.ProcessId, U32(header, 28));
        Assert.Equal(0ul, U64(header, 32));
    }

    [Theory]
    [InlineData(1280u, 720u, true, 1382400u)]
    [InlineData(720u, 1280u, true, 1382400u)]
    [InlineData(1920u, 1080u, true, 3110400u)]
    [InlineData(1080u, 1920u, true, 3110400u)]
    [InlineData(1536u, 1152u, true, 2654208u)]
    [InlineData(1152u, 1536u, true, 2654208u)]
    [InlineData(640u, 480u, false, 0u)]
    [InlineData(1366u, 768u, false, 0u)]
    [InlineData(1280u, 1280u, false, 0u)]
    [InlineData(1920u, 1200u, false, 0u)]
    [InlineData(3840u, 2160u, false, 0u)]
    public void Supported_sizes_and_frame_bytes(uint w, uint h, bool ok, uint bytes)
    {
        Assert.Equal(ok, FrameRing.SizeOk(w, h));
        Assert.Equal(bytes, FrameRing.FrameBytesOf(w, h));
        if (ok)
        {
            Assert.Equal(0u, w % 2);
            Assert.Equal(0u, h % 2);
            Assert.True(bytes <= FrameRing.MaxFrameBytes);
        }
    }

    [Theory]
    [InlineData(720u, 1280u, 1382400u)]
    [InlineData(1920u, 1080u, 3110400u)]
    [InlineData(1080u, 1920u, 3110400u)]
    [InlineData(1536u, 1152u, 2654208u)]
    [InlineData(1152u, 1536u, 2654208u)]
    public void SetSize_publishes_the_active_layout_in_the_header(uint w, uint h, uint bytes)
    {
        using var ring = FrameRing.Open(path);
        ring.Write(1, new byte[DefaultBytes]);
        ring.WritePaused(new byte[DefaultBytes]);
        ring.SetSize(w, h);

        Assert.Equal(w, ring.ActiveWidth);
        Assert.Equal(h, ring.ActiveHeight);
        Assert.Equal(bytes, ring.ActiveFrameBytes);
        var header = ReadAt(0, 64);
        Assert.Equal(w, U32(header, 8));
        Assert.Equal(h, U32(header, 12));
        Assert.Equal(bytes, U32(header, 20));
        Assert.Equal(0ul, U64(header, 32));  // old-size frames no longer count until a new-size frame arrives
        var pausedLockOffset = FrameRing.HeaderBytes + FrameRing.PausedSlot * FrameRing.SlotStride;
        Assert.Equal(0u, U32(ReadAt(pausedLockOffset, 4), 0));  // and neither does the old-size paused card
    }

    [Fact]
    public void Write_rotates_three_slots_and_copies_only_the_active_frame_bytes()
    {
        using var ring = FrameRing.Open(path);
        var frame = new byte[DefaultBytes];
        for (int i = 0; i < frame.Length; i++) frame[i] = (byte)(i % 251 + 1);

        for (uint seq = 1; seq <= 4; seq++)
        {
            uint slot = ring.NextSlot;
            Assert.Equal((seq - 1) % FrameRing.FrameSlots, slot);
            ring.Write(seq, frame);
            Assert.Equal((slot + 1) % FrameRing.FrameSlots, ring.NextSlot);

            var slotBytes = ReadAt(FrameRing.HeaderBytes + slot * FrameRing.SlotStride, (int)FrameRing.SlotStride);
            Assert.Equal(0u, U32(slotBytes, 0) & 1u);  // seqlock even after commit
            Assert.Equal(seq, U32(slotBytes, 4));
            Assert.Equal(frame, slotBytes.AsSpan((int)FrameRing.SlotHeaderBytes, (int)DefaultBytes).ToArray());
            // The rest of the slot's 1920x1080 image capacity is padding at this size: the host copied none of it.
            var padding = slotBytes.AsSpan((int)(FrameRing.SlotHeaderBytes + DefaultBytes), (int)(FrameRing.MaxFrameBytes - DefaultBytes)).ToArray();
            Assert.True(Array.TrueForAll(padding, b => b == 0));

            var header = ReadAt(0, 64);
            Assert.Equal(((ulong)seq << 32) | (slot + 1), U64(header, 32));
        }
    }

    [Theory]
    [InlineData(1920u, 1080u)]
    [InlineData(1080u, 1920u)]
    [InlineData(1536u, 1152u)]
    [InlineData(1152u, 1536u)]
    [InlineData(720u, 1280u)]
    public void Non_default_sizes_write_exact_bytes_at_the_max_slot_stride(uint w, uint h)
    {
        using var ring = FrameRing.Open(path);
        ring.SetSize(w, h);
        uint bytes = FrameRing.FrameBytesOf(w, h);
        Assert.Equal(bytes, ring.ActiveFrameBytes);
        var frame = new byte[bytes];
        for (int i = 0; i < frame.Length; i++) frame[i] = (byte)(i * 13 + 3);

        uint slot = ring.NextSlot;
        ring.Write(9, frame);
        var slotBytes = ReadAt(FrameRing.HeaderBytes + slot * FrameRing.SlotStride, 64 + (int)FrameRing.MaxFrameBytes);
        Assert.Equal(9u, U32(slotBytes, 4));
        Assert.Equal(frame, slotBytes.AsSpan(64, (int)bytes).ToArray());
        Assert.True(Array.TrueForAll(slotBytes.AsSpan(64 + (int)bytes).ToArray(), b => b == 0));
        var header = ReadAt(0, 64);
        Assert.Equal(w, U32(header, 8));
        Assert.Equal(h, U32(header, 12));
        Assert.Equal(bytes, U32(header, 20));
        Assert.Equal((9ul << 32) | (slot + 1), U64(header, 32));
    }

    [Fact]
    public void Write_rejects_a_frame_that_is_not_the_active_size()
    {
        using var ring = FrameRing.Open(path);
        ring.SetSize(1920, 1080);
        Assert.Throws<ArgumentException>(() => ring.Write(1, new byte[DefaultBytes]));
        Assert.Equal(0ul, U64(ReadAt(0, 64), 32));  // nothing was committed

        ring.SetSize(1280, 720);
        Assert.Throws<ArgumentException>(() => ring.Write(1, new byte[MaxBytes]));
        Assert.Throws<ArgumentException>(() => ring.WritePaused(new byte[MaxBytes]));
        ring.Write(1, new byte[DefaultBytes]);
        ring.WritePaused(new byte[DefaultBytes]);
        Assert.Equal((1ul << 32) | 1, U64(ReadAt(0, 64), 32));
    }

    [Theory]
    [InlineData(640u, 480u)]
    [InlineData(1366u, 768u)]
    [InlineData(1920u, 1920u)]
    [InlineData(0u, 0u)]
    public void SetSize_rejects_unsupported_sizes_and_keeps_the_old_layout(uint w, uint h)
    {
        using var ring = FrameRing.Open(path);
        Assert.Throws<ArgumentException>(() => ring.SetSize(w, h));
        Assert.Equal(1280u, ring.ActiveWidth);
        Assert.Equal(720u, ring.ActiveHeight);
        Assert.Equal(DefaultBytes, ring.ActiveFrameBytes);
        var header = ReadAt(0, 64);
        Assert.Equal(1280u, U32(header, 8));
        Assert.Equal(720u, U32(header, 12));
        Assert.Equal(DefaultBytes, U32(header, 20));
    }

    [Theory]
    [InlineData(1920u, 1080u, 3110400)]
    [InlineData(1080u, 1920u, 3110400)]
    [InlineData(1536u, 1152u, 2654208)]
    [InlineData(1280u, 720u, 1382400)]
    public void Paused_card_copy_uses_the_active_size_and_leaves_latest_untouched(uint w, uint h, int bytes)
    {
        using var ring = FrameRing.Open(path);
        if (w != 1280 || h != 720) ring.SetSize(w, h);
        var paused = Bytes(bytes, 200);
        ring.WritePaused(paused);

        var slot = ReadAt(FrameRing.HeaderBytes + FrameRing.PausedSlot * FrameRing.SlotStride, 64 + bytes);
        Assert.Equal(0u, U32(slot, 0) & 1u);
        Assert.Equal(0u, U32(slot, 4));
        Assert.Equal(0ul, BitConverter.ToUInt64(slot, 8));
        Assert.Equal(paused, slot.AsSpan(64).ToArray());
        Assert.Equal(0ul, U64(ReadAt(0, 64), 32));
    }

    [Fact]
    public void Reopen_resets_the_layout_to_default_and_drops_an_old_files_frames()
    {
        using (var ring = FrameRing.Open(path))
        {
            ring.SetSize(1536, 1152);
            ring.Write(4, new byte[2654208]);
            ring.WritePaused(new byte[2654208]);
        }

        // Same file length, but the header still says 1536x1152 when the new host process opens it: it writes the
        // default 1280x720 layout and drops frames of the old layout.
        using (var ring = FrameRing.Open(path))
        {
            Assert.Equal(1280u, ring.ActiveWidth);
            Assert.Equal(720u, ring.ActiveHeight);
            Assert.Equal(DefaultBytes, ring.ActiveFrameBytes);
            var header = ReadAt(0, 64);
            Assert.Equal(FrameRing.Version, U32(header, 4));
            Assert.Equal(1280u, U32(header, 8));
            Assert.Equal(720u, U32(header, 12));
            Assert.Equal(DefaultBytes, U32(header, 20));
            Assert.Equal(0ul, U64(header, 32));
            var pausedLockOffset = FrameRing.HeaderBytes + FrameRing.PausedSlot * FrameRing.SlotStride;
            Assert.Equal(0u, U32(ReadAt(pausedLockOffset, 4), 0));
        }

        // A version-2 file (fixed 1,382,400-byte slots) is resized to the new layout and starts with no latest frame.
        using (var ring = FrameRing.Open(path))
        {
            ring.Write(7, new byte[DefaultBytes]);
        }
        File.WriteAllBytes(path, new byte[5541888]);
        using (var ring = FrameRing.Open(path))
        {
            Assert.Equal(FrameRing.TotalBytes, (uint)new FileInfo(path).Length);
            Assert.Equal(DefaultBytes, ring.ActiveFrameBytes);
            Assert.Equal(0ul, U64(ReadAt(0, 64), 32));
            Assert.Equal(1280u, U32(ReadAt(0, 64), 8));
        }
    }
}
