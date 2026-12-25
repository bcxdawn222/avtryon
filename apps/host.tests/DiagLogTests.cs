using System.Reflection;
using System.Text.Json;

namespace Avtryon.Host.Tests;

public sealed class DiagLogTests : IDisposable
{
    static readonly DateTimeOffset Now = new(2026, 12, 16, 1, 0, 0, TimeSpan.Zero);

    // Every field the log can write. A new field has to be added here on purpose.
    static readonly Dictionary<string, string[]> Fields = new()
    {
        ["start"] = ["t", "at", "host", "os"],
        ["stageTimed"] = ["t", "at", "stage", "ms"],
        ["page"] = ["t", "at", "ui", "webView2"],
        ["frames"] = ["t", "at", "seconds", "count", "frameErrors", "rejected", "seqGaps", "seqMissed", "ageP50", "ageP95", "ageMax"],
        ["tryonPerformance"] = ["t", "at", "windowMs", "inputWidth", "inputHeight", "cameraFps", "sourceFps", "uploadWidth", "uploadHeight", "sentFps", "pushP95Ms", "pushMaxMs", "rateLimitedFrames", "uplinkCaptureFps", "uplinkEncodeFps", "uplinkSendFps", "uplinkKbps", "uplinkLossPercent", "uplinkWidth", "uplinkHeight", "downlinkDecodeFps", "downlinkRenderFps", "downlinkKbps", "downlinkLossPercent", "downlinkDelayMs", "downlinkWidth", "downlinkHeight", "sdkCameraMs", "sdkPermissionMs", "sdkSessionMs", "sdkRtcJoinMs", "sdkPublishMs", "sdkFirstFrameMs", "sdkRenderWarmupMs", "sdkTotalMs", "faceRestoration"],
        ["failure"] = ["t", "at", "code", "status"],
        ["crash"] = ["t", "at", "exceptionType", "hResult", "frames"],
    };

    // The only string fields; each goes through DiagRecord.Safe.
    static readonly string[] StringFields = ["Host", "Os", "Ui", "WebView2", "ExceptionType", "Frames"];

    readonly string dir = Path.Combine(Path.GetTempPath(), "avtryon-diag-" + Guid.NewGuid().ToString("N"));

    public void Dispose()
    {
        if (Directory.Exists(dir)) Directory.Delete(dir, true);
    }

    static Exception Thrown()
    {
        try { throw new InvalidOperationException(@"C:\Users\someone\secret key=abc"); }
        catch (Exception e) { return e; }
    }

    static DiagRecord[] Samples() =>
    [
        new Start("0.1.0+abc", "10.0.26100.0"),
        new StageTimed(Stage.PageReady, 812),
        new Page("0.1.0", "158.0.4370.61"),
        new Frames(10, 300, 0, 0, 1, 2, 1.2, 3.4, 9.9),
        new TryonPerformance(10_000, 1280, 720, 30, 29, 720, 1280, 24, 2, 3, 4,
            30, 29, 24, 1800, 0.1, 720, 1280, 24, 24, 1700, 0.2, 80, 720, 1280,
            200, 15, 45, 100, 80, 300, 50, 500, false),
        new Failure(ErrorCode.NavigationFailed, 7),
        new Crash(Thrown()),
    ];

    static Type[] RecordTypes() =>
        typeof(DiagRecord).Assembly.GetTypes().Where(t => t.IsSubclassOf(typeof(DiagRecord)) && !t.IsAbstract).ToArray();

    [Fact]
    public void Every_record_type_writes_exactly_its_pinned_fields()
    {
        var samples = Samples();
        Assert.Empty(RecordTypes().Except(samples.Select(s => s.GetType())));
        foreach (var record in samples)
        {
            using var doc = JsonDocument.Parse(DiagLog.Format(record, Now));
            string t = doc.RootElement.GetProperty("t").GetString()!;
            Assert.Equal(Fields[t].Order(), doc.RootElement.EnumerateObject().Select(p => p.Name).Order());
        }
    }

    [Fact]
    public void No_free_text_reaches_the_log()
    {
        foreach (var type in RecordTypes())
            foreach (var p in type.GetProperties(BindingFlags.Public | BindingFlags.Instance))
            {
                var pt = Nullable.GetUnderlyingType(p.PropertyType) ?? p.PropertyType;
                bool text = pt == typeof(string) || pt == typeof(string[]);
                Assert.True(pt.IsEnum || pt.IsPrimitive || (text && StringFields.Contains(p.Name)), $"{type.Name}.{p.Name} is {pt.Name}");
            }

        string all = string.Join("\n", Samples().Select(r => DiagLog.Format(r, Now)));
        Assert.DoesNotContain("someone", all);
        Assert.DoesNotContain("secret", all);
        Assert.Equal("invalid", new Start(@"C:\Users\someone\avtryon", "10.0").Host);
        Assert.Equal("invalid", new Page("0.1.0 key=abc", null).Ui);
    }

    [Fact]
    public void Prune_drops_files_past_seven_days_then_everything_older_than_the_size_cap()
    {
        Directory.CreateDirectory(dir);
        string Make(string name, int kb, double daysAgo)
        {
            string path = Path.Combine(dir, name);
            File.WriteAllBytes(path, new byte[kb * 1024]);
            File.SetLastWriteTimeUtc(path, Now.UtcDateTime.AddDays(-daysAgo));
            return path;
        }
        string current = Make("avtryon-5.jsonl", 1, 0);
        string recent = Make("avtryon-4.jsonl", 4, 1);
        string over = Make("avtryon-3.jsonl", 4, 2);
        string olderSmall = Make("avtryon-2.jsonl", 1, 3);
        string stale = Make("avtryon-1.jsonl", 1, 8);
        string notOurs = Make("notes.txt", 1, 30);

        DiagLog.Prune(dir, Now.UtcDateTime, maxTotalBytes: 6 * 1024, TimeSpan.FromDays(7), keep: current);

        Assert.True(File.Exists(current));
        Assert.True(File.Exists(recent));
        Assert.False(File.Exists(over));
        Assert.False(File.Exists(olderSmall));
        Assert.False(File.Exists(stale));
        Assert.True(File.Exists(notOurs));
    }

    [Fact]
    public void Write_rolls_to_a_new_file_at_the_file_cap_and_keeps_the_total_capped()
    {
        using (var log = new DiagLog(dir, maxFileBytes: 2048, maxTotalBytes: 8192))
        {
            for (int i = 0; i < 400; i++) log.Write(new StageTimed(Stage.PageReady, i));
        }
        var files = Directory.GetFiles(dir, "avtryon-*.jsonl").Select(f => new FileInfo(f)).ToArray();
        Assert.True(files.Length > 1);
        Assert.All(files, f => Assert.True(f.Length <= 2048, $"{f.Name} is {f.Length} bytes"));
        Assert.True(files.Sum(f => f.Length) <= 8192 + 2048);
        string newest = files.OrderByDescending(f => f.Name, StringComparer.Ordinal).First().FullName;
        using var last = JsonDocument.Parse(File.ReadLines(newest).Last());
        Assert.Equal(399, last.RootElement.GetProperty("ms").GetInt64());
    }

    [Fact]
    public void Frame_stats_count_gaps_across_the_uint_wrap_and_ignore_restarts()
    {
        var stats = new FrameStats();
        // Wraps without a gap, skips 2 and 3, then the page reloads and starts again at 1.
        foreach (uint seq in new uint[] { uint.MaxValue - 1, uint.MaxValue, 0, 1, 4, 5, 1, 2 }) stats.Frame(seq, seq % 10);
        stats.FrameError();
        stats.Rejected();

        Assert.Equal(new Frames(10, 8, 1, 1, 1, 2, 2, 5, 5), stats.Drain(TimeSpan.FromSeconds(10)));
        Assert.Null(stats.Drain(TimeSpan.FromSeconds(10)));
    }
}
