using System.Diagnostics;
using System.IO.MemoryMappedFiles;
using System.Security.AccessControl;
using System.Security.Principal;

namespace Avtryon.Host;

// Writer side of the frame ring. native/vcam/include/frame_ring.h holds the layout and the reference Writer this class
// follows; lint frame_ring_layout keeps the constants below equal to it. The host copies compositor NV12 bytes and
// never changes them, so every frame in the ring stays exactly as the compositor drew it.
sealed unsafe class FrameRing : IDisposable
{
    public const uint Magic = 0x52545641;
    public const uint Version = 2;
    public const uint Width = 1280;
    public const uint Height = 720;
    public const uint FourccNv12 = 0x3231564E;
    public const uint FrameBytes = 1382400;
    public const uint FrameSlots = 3;
    public const uint PausedSlot = 3;
    public const uint HeaderBytes = 4096;
    public const uint SlotHeaderBytes = 64;
    public const uint SlotStride = 1384448;
    public const uint TotalBytes = 5541888;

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

    /// <summary>The page composes this size: landscape Width x Height or portrait Height x Width. Same bytes per frame.</summary>
    public static bool SizeOk(uint width, uint height) => (width == Width && height == Height) || (width == Height && height == Width);

    /// <summary>Tells the camera which orientation the frames are; it shows black to a stream opened on the other one.</summary>
    public void SetSize(uint width, uint height)
    {
        if (!SizeOk(width, height)) throw new ArgumentException($"frame size {width}x{height} is neither {Width}x{Height} nor {Height}x{Width}");
        Volatile.Write(ref U32(ring + OffWidth), width);
        Volatile.Write(ref U32(ring + OffHeight), height);
    }

    void WriteHeader(bool resized)
    {
        Volatile.Write(ref U32(ring + OffMagic), Magic);
        Volatile.Write(ref U32(ring + OffVersion), Version);
        Volatile.Write(ref U32(ring + OffWidth), Width);
        Volatile.Write(ref U32(ring + OffHeight), Height);
        Volatile.Write(ref U32(ring + OffFormat), FourccNv12);
        Volatile.Write(ref U32(ring + OffFrameBytes), FrameBytes);
        Volatile.Write(ref U32(ring + OffSlotCount), FrameSlots);
        Volatile.Write(ref U32(ring + OffWriterPid), (uint)Environment.ProcessId);
        if (resized) Interlocked.Exchange(ref *(long*)(ring + OffLatest), 0);
        uint last = (uint)Interlocked.Read(ref *(long*)(ring + OffLatest));
        next = last != 0 && last <= FrameSlots ? last % FrameSlots : 0;
    }

    void Fill(uint slot, ReadOnlySpan<byte> nv12)
    {
        if (nv12.Length != FrameBytes) throw new ArgumentException($"NV12 frame must be {FrameBytes} bytes, got {nv12.Length}");
        byte* s = Slot(slot);
        Interlocked.Increment(ref *(int*)(s + OffLock));
        nv12.CopyTo(new Span<byte>(s + SlotHeaderBytes, (int)FrameBytes));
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
