using System.Diagnostics;
using System.Globalization;
using System.Text;
using System.Text.Encodings.Web;
using System.Text.Json;
using System.Text.Json.Nodes;
using System.Text.Json.Serialization;
using System.Text.RegularExpressions;

namespace Avtryon.Host;

// Local diagnostics log, plan v1 rule 11: JSON lines in %LOCALAPPDATA%\avtryon\logs, at most 7 days and 20 MB in total,
// never sent anywhere. Callers can only write the DiagRecord types below. They hold numbers, fixed codes and sanitized
// version or type names, no free text, so frames, audio, keys, exception messages and user paths have no way in.
// DiagLogTests pins every field.

enum Stage { WebView2Ready, RingOpened, PageReady }

enum ErrorCode { RingOpenFailed, NavigationFailed }

abstract record DiagRecord
{
    // Version and type names keep only these characters; anything else (a path, a sentence) is written as "invalid".
    static readonly Regex SafeName = new(@"^[0-9A-Za-z_.+\-<>`]{1,96}$");
    protected static string Safe(string? s) => s is not null && SafeName.IsMatch(s) ? s : "invalid";
}

/// <summary>The host started. Os is the Windows version, for example 10.0.26100.0.</summary>
sealed record Start : DiagRecord
{
    public Start(string? host, string? os) { Host = Safe(host); Os = Safe(os); }
    public string Host { get; }
    public string Os { get; }
}

/// <summary>Milliseconds from process start until Stage was reached.</summary>
sealed record StageTimed(Stage Stage, long Ms) : DiagRecord;

/// <summary>The page said ready: its version and the WebView2 runtime it runs in.</summary>
sealed record Page : DiagRecord
{
    public Page(string? ui, string? webView2) { Ui = Safe(ui); WebView2 = Safe(webView2); }
    public string Ui { get; }
    public string WebView2 { get; }
}

/// <summary>
/// One stats window. Count frames arrived; FrameErrors the page could not produce; Rejected messages the host could
/// not use; SeqGaps times the sequence skipped, SeqMissed frames skipped in total; Age* milliseconds from the page's
/// readout to the host.
/// </summary>
sealed record Frames(double Seconds, int Count, int FrameErrors, int Rejected, int SeqGaps, long SeqMissed,
    double AgeP50, double AgeP95, double AgeMax) : DiagRecord;

/// <summary>A failure with a fixed code; Status is the HRESULT or WebView2 error status.</summary>
sealed record Failure(ErrorCode Code, int Status) : DiagRecord;

/// <summary>Crash summary: exception type, HRESULT and the method names on the stack. No message, no file paths.</summary>
sealed record Crash : DiagRecord
{
    const int MaxFrames = 12;

    public Crash(System.Exception e)
    {
        ExceptionType = Safe(e.GetType().FullName);
        HResult = e.HResult;
        Frames = (new StackTrace(e, false).GetFrames() ?? [])
            .Select(f => f.GetMethod())
            .Where(m => m is not null)
            .Take(MaxFrames)
            .Select(m => Safe($"{m!.DeclaringType?.FullName}.{m.Name}"))
            .ToArray();
    }

    public string ExceptionType { get; }
    public int HResult { get; }
    public string[] Frames { get; }
}

sealed class DiagLog : IDisposable
{
    public static string DefaultDir =>
        Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "avtryon", "logs");

    static readonly JsonSerializerOptions Json = new()
    {
        PropertyNamingPolicy = JsonNamingPolicy.CamelCase,
        Converters = { new JsonStringEnumConverter(JsonNamingPolicy.CamelCase) },
    };

    // Every string is a sanitized name (see DiagRecord.Safe), so the relaxed encoder only stops "+" turning into \u002B.
    static readonly JsonSerializerOptions Line = new() { Encoder = JavaScriptEncoder.UnsafeRelaxedJsonEscaping };

    readonly string dir;
    readonly long maxFileBytes;
    readonly long maxTotalBytes;
    readonly TimeSpan maxAge;
    readonly Func<DateTimeOffset> clock;
    readonly object gate = new();
    StreamWriter? writer;
    long written;
    int opened;

    public DiagLog(string dir, long maxFileBytes = 4 << 20, long maxTotalBytes = 20 << 20, TimeSpan? maxAge = null,
        Func<DateTimeOffset>? clock = null)
    {
        this.dir = dir;
        this.maxFileBytes = maxFileBytes;
        this.maxTotalBytes = maxTotalBytes;
        this.maxAge = maxAge ?? TimeSpan.FromDays(7);
        this.clock = clock ?? (() => DateTimeOffset.UtcNow);
    }

    public string? CurrentFile { get; private set; }

    public void Write(DiagRecord record)
    {
        string line = Format(record, clock());
        long bytes = Encoding.UTF8.GetByteCount(line) + Environment.NewLine.Length;
        lock (gate)
        {
            try
            {
                if (writer is null || written + bytes > maxFileBytes) Rotate();
                writer!.WriteLine(line);
                written += bytes;
            }
            catch (Exception e) when (e is IOException or UnauthorizedAccessException)
            {
                // Diagnostics never stop the host: a full disk or a locked folder only loses log lines.
                writer?.Dispose();
                writer = null;
            }
        }
    }

    public static string Format(DiagRecord record, DateTimeOffset at)
    {
        var line = new JsonObject
        {
            ["t"] = JsonNamingPolicy.CamelCase.ConvertName(record.GetType().Name),
            ["at"] = at.UtcDateTime.ToString("yyyy-MM-dd'T'HH:mm:ss.fff'Z'", CultureInfo.InvariantCulture),
        };
        foreach (var (key, value) in JsonSerializer.SerializeToNode(record, record.GetType(), Json)!.AsObject())
            line[key] = value?.DeepClone();
        return line.ToJsonString(Line);
    }

    /// <summary>
    /// Deletes our log files older than maxAge, then, newest first, every file from the one that would take the total
    /// past maxTotalBytes. Keep (the file being written) always stays. Files another instance holds open are skipped.
    /// </summary>
    public static void Prune(string dir, DateTime nowUtc, long maxTotalBytes, TimeSpan maxAge, string? keep)
    {
        string? kept = keep is null ? null : Path.GetFullPath(keep);
        long total = 0;
        bool full = false;
        var files = new DirectoryInfo(dir).GetFiles("avtryon-*.jsonl")
            .OrderByDescending(f => f.LastWriteTimeUtc).ThenByDescending(f => f.Name, StringComparer.Ordinal);
        foreach (var file in files)
        {
            bool current = string.Equals(file.FullName, kept, StringComparison.OrdinalIgnoreCase);
            full |= !current && total + file.Length > maxTotalBytes;
            if (current || (!full && nowUtc - file.LastWriteTimeUtc <= maxAge))
            {
                total += file.Length;
                continue;
            }
            try { file.Delete(); }
            catch (Exception e) when (e is IOException or UnauthorizedAccessException) { total += file.Length; }
        }
    }

    void Rotate()
    {
        writer?.Dispose();
        writer = null;
        Directory.CreateDirectory(dir);
        DateTimeOffset now = clock();
        CurrentFile = Path.Combine(dir, $"avtryon-{now.UtcDateTime:yyyyMMdd-HHmmss}-{Environment.ProcessId}-{opened++:D4}.jsonl");
        var stream = new FileStream(CurrentFile, FileMode.Append, FileAccess.Write, FileShare.Read);
        writer = new StreamWriter(stream, new UTF8Encoding(false)) { AutoFlush = true };
        written = stream.Length;
        Prune(dir, now.UtcDateTime, maxTotalBytes, maxAge, CurrentFile);
    }

    public void Dispose()
    {
        lock (gate)
        {
            writer?.Dispose();
            writer = null;
        }
    }
}
