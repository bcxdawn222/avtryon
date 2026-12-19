using System.Diagnostics;
using System.IO.MemoryMappedFiles;
using System.Security.AccessControl;
using System.Security.Principal;

namespace Avtryon.Host;

// Writer side of the frame ring. native/vcam/include/frame_ring.h holds the layout and the reference Writer this class
// follows; lint frame_ring_layout keeps the constants below equal to it. The host copies compositor NV12 bytes and
// never changes them, so every frame in the ring stays exactly as the compositor drew it.
//
// One ring file carries every supported output size (NV12, even sides): 1280x720, 720x1280, 1920x1080, 1080x1920,
// 1536x1152 and 1152x1536. Slots are sized for the largest (1920x1080); the header's width, height and frameBytes say
// which size is live right now, so readers copy only its leading activeFrameBytes from each slot.
sealed unsafe class FrameRing : IDisposable
{
    public const uint Magic = 0x52545641;
    public const uint Version = 3;
    public const uint Width = 1280;
    public const uint Height = 720;
    public const uint FourccNv12 = 0x3231564E;
    public const uint MaxFrameBytes = 3110400;  // 1920x1080 NV12: slot image capacity, not the live frame length
    public const uint FrameSlots = 3;
    public const uint PausedSlot = 3;
    public const uint HeaderBytes = 4096;
    public const uint SlotHeaderBytes = 64;
    public const uint SlotStride = 3112960;  // 64 + MaxFrameBytes rounded up to 4096
    public const uint TotalBytes = 12455936;

    const uint OffMagic = 0;
    const uint OffVersion = 4;
    const uint OffWidth = 8;
    const uint OffHeight = 12;
    const uint OffFormat = 16;
    const uint OffFrameBytes = 20;
    const uint OffSlotCount = 24;
    const uint OffWriterPid = 28;
    const uint OffLatest = 32;
    const uint OffLock = 0;
    const uint OffFrameSeq = 4;
    const uint OffTimestampUs = 8;

    /// <summary>%ProgramData%\avtryon\frames.ring: Frame Server (LocalService, session 0) can open it by path.</summary>
    public static string DefaultPath =>
        Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.CommonApplicationData), "avtryon", "frames.ring");

    readonly MemoryMappedFile map;
    readonly MemoryMappedViewAccessor view;
    readonly byte* ring;
    uint next;
    uint activeWidth = Width;
    uint activeHeight = Height;
    uint activeFrameBytes = DefaultFrameBytes;

    FrameRing(MemoryMappedFile map, MemoryMappedViewAccessor view)
    {
        this.map = map;
        this.view = view;
        byte* p = null;
        view.SafeMemoryMappedViewHandle.AcquirePointer(ref p);
        ring = p + view.PointerOffset;
    }

    public static FrameRing Open(string path)
    {
        Directory.CreateDirectory(Path.GetDirectoryName(path)!);
        var stream = new FileStream(path, FileMode.OpenOrCreate, FileAccess.ReadWrite, FileShare.ReadWrite | FileShare.Delete);
        bool resized = stream.Length != TotalBytes;
        if (resized) stream.SetLength(TotalBytes);
        GrantRead(path);
        var map = MemoryMappedFile.CreateFromFile(stream, null, TotalBytes, MemoryMappedFileAccess.ReadWrite, HandleInheritability.None, leaveOpen: false);
        var r = new FrameRing(map, map.CreateViewAccessor(0, TotalBytes, MemoryMappedFileAccess.ReadWrite));
        r.WriteHeader(resized);
        return r;
    }

    /// <summary>QueryPerformanceCounter in microseconds, the clock frame_ring.h readers compare against.</summary>
    public static ulong NowUs()
    {
        long t = Stopwatch.GetTimestamp(), f = Stopwatch.Frequency;
        return (ulong)(t / f * 1_000_000 + t % f * 1_000_000 / f);
    }

    public uint NextSlot => next;

    /// <summary>The width the header currently publishes (1280 until the page sends ready).</summary>
    public uint ActiveWidth => Volatile.Read(ref activeWidth);

    /// <summary>The height the header currently publishes (720 until the page sends ready).</summary>
    public uint ActiveHeight => Volatile.Read(ref activeHeight);

    /// <summary>Bytes of one live frame: width * height * 3 / 2 of the active size, never MaxFrameBytes by default.</summary>
    public uint ActiveFrameBytes => Volatile.Read(ref activeFrameBytes);

    /// <summary>The default landscape 720p frame size, shown before the page's ready message arrives.</summary>
    public static uint DefaultFrameBytes => Width * Height * 3 / 2;

    /// <summary>Every output size the ring carries (NV12, even sides): 720p and 1080p both ways plus 4:3 and 3:4.</summary>
    public static bool SizeOk(uint width, uint height) =>
        (width == Width && height == Height) || (width == Height && height == Width) ||
        (width == 1920 && height == 1080) || (width == 1080 && height == 1920) ||
        (width == 1536 && height == 1152) || (width == 1152 && height == 1536);

    /// <summary>NV12 bytes of one frame at width x height, or 0 when the size is not supported.</summary>
    public static uint FrameBytesOf(uint width, uint height) => SizeOk(width, height) ? width * height * 3 / 2 : 0;

    public void Write(uint seq, ReadOnlySpan<byte> nv12)
    {
        uint slot = next;
        Fill(slot, nv12);
        Commit(slot, seq, NowUs());
    }

    /// <summary>The compositor's paused card, shown by the camera once frames stop for a second.</summary>
    public void WritePaused(ReadOnlySpan<byte> nv12)
    {
        Fill(PausedSlot, nv12);
        Commit(PausedSlot, 0, 0);
    }

    /// <summary>Switches the active frame size (one of the supported sizes) and publishes it in the header.</summary>
    public void SetSize(uint width, uint height)
    {
        if (!SizeOk(width, height))
            throw new ArgumentException($"frame size {width}x{height} is not supported (supported: 1280x720, 720x1280, 1920x1080, 1080x1920, 1536x1152, 1152x1536)");
        if (width == activeWidth && height == activeHeight) return;
        uint bytes = FrameBytesOf(width, height);
        // Drop old frames and the old paused card first, then publish frameBytes, height, width in that order: a reader
        // that sees a half-written set rejects it (the frame byte count does not match width x height) and shows black.
        Interlocked.Exchange(ref *(long*)(ring + OffLatest), 0);
        Volatile.Write(ref U32(Slot(PausedSlot) + OffLock), 0);
        Volatile.Write(ref U32(ring + OffFrameBytes), bytes);
        Volatile.Write(ref U32(ring + OffHeight), height);
        Volatile.Write(ref U32(ring + OffWidth), width);
        Volatile.Write(ref activeFrameBytes, bytes);
        Volatile.Write(ref activeHeight, height);
        Volatile.Write(ref activeWidth, width);
    }

    void WriteHeader(bool resized)
    {
        uint previousVersion = Volatile.Read(ref U32(ring + OffVersion));
        uint previousWidth = Volatile.Read(ref U32(ring + OffWidth));
        uint previousHeight = Volatile.Read(ref U32(ring + OffHeight));
        uint previousBytes = Volatile.Read(ref U32(ring + OffFrameBytes));
        bool layoutChanged = resized || previousVersion != Version || previousWidth != Width || previousHeight != Height ||
                             previousBytes != DefaultFrameBytes;
        activeWidth = Width;
        activeHeight = Height;
        activeFrameBytes = DefaultFrameBytes;
        Volatile.Write(ref U32(ring + OffMagic), Magic);
        Volatile.Write(ref U32(ring + OffVersion), Version);
        Volatile.Write(ref U32(ring + OffWidth), Width);
        Volatile.Write(ref U32(ring + OffHeight), Height);
        Volatile.Write(ref U32(ring + OffFormat), FourccNv12);
        Volatile.Write(ref U32(ring + OffFrameBytes), DefaultFrameBytes);
        Volatile.Write(ref U32(ring + OffSlotCount), FrameSlots);
        Volatile.Write(ref U32(ring + OffWriterPid), (uint)Environment.ProcessId);
        if (layoutChanged)
        {
            Interlocked.Exchange(ref *(long*)(ring + OffLatest), 0);
            Volatile.Write(ref U32(Slot(PausedSlot) + OffLock), 0);
        }
        uint last = (uint)Interlocked.Read(ref *(long*)(ring + OffLatest));
        next = last != 0 && last <= FrameSlots ? last % FrameSlots : 0;
    }

    void Fill(uint slot, ReadOnlySpan<byte> nv12)
    {
        uint bytes = activeFrameBytes;
        if (nv12.Length != bytes)
            throw new ArgumentException($"NV12 frame must be {bytes} bytes for {activeWidth}x{activeHeight}, got {nv12.Length}");
        byte* s = Slot(slot);
        Interlocked.Increment(ref *(int*)(s + OffLock));
        nv12.CopyTo(new Span<byte>(s + SlotHeaderBytes, (int)bytes));
    }

    void Commit(uint slot, uint seq, ulong timestampUs)
    {
        byte* s = Slot(slot);
        Volatile.Write(ref U32(s + OffFrameSeq), seq);
        Volatile.Write(ref *(ulong*)(s + OffTimestampUs), timestampUs);
        Interlocked.Increment(ref *(int*)(s + OffLock));
        if (slot == PausedSlot) return;
        Interlocked.Exchange(ref *(long*)(ring + OffLatest), (long)((ulong)seq << 32 | (slot + 1)));
        next = (slot + 1) % FrameSlots;
    }

    byte* Slot(uint slot) => ring + HeaderBytes + slot * SlotStride;

    static ref uint U32(byte* p) => ref *(uint*)p;

    static void GrantRead(string path)
    {
        var file = new FileInfo(path);
        var acl = file.GetAccessControl();
        foreach (var sid in new[] { WellKnownSidType.LocalServiceSid, WellKnownSidType.AuthenticatedUserSid })
            acl.AddAccessRule(new FileSystemAccessRule(new SecurityIdentifier(sid, null), FileSystemRights.Read, AccessControlType.Allow));
        file.SetAccessControl(acl);
    }

    public void Dispose()
    {
        view.SafeMemoryMappedViewHandle.ReleasePointer();
        view.Dispose();
        map.Dispose();
    }
}
