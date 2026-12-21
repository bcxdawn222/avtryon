using System.Diagnostics;
using System.Text.Json;
using Microsoft.Web.WebView2.Core;
using Microsoft.Web.WebView2.WinForms;

namespace Avtryon.Host;

sealed partial class MainForm : Form
{
    const string BundledHost = "app.avtryon";
    // Frame slots 0-2 plus the paused card in slot 3, as in apps/ui/src/output.ts.
    const uint SharedSlots = FrameRing.FrameSlots + 1;
    // Keep the page's 30 fps timer running while the window is minimized or covered.
    const string BrowserArgs = "--disable-background-timer-throttling --disable-renderer-backgrounding --disable-backgrounding-occluded-windows";
    // One diagnostics line per 10 s of frames.
    const int StatsIntervalMs = 10_000;

    readonly HostOptions options;
    readonly DiagLog log;
    readonly long started;
    readonly WebView2 web = new() { Dock = DockStyle.Fill };
    readonly FrameStats stats = new();
    readonly System.Windows.Forms.Timer statsTimer = new() { Interval = StatsIntervalMs };
    long statsSince = Stopwatch.GetTimestamp();
    FrameRing? ring;
    CoreWebView2SharedBuffer? shared;

    public MainForm(HostOptions options, DiagLog log, long started)
    {
        this.options = options;
        this.log = log;
        this.started = started;
        Text = Application.ProductName;
        Icon = new Icon(typeof(MainForm), "avtryon.ico");
        ClientSize = new Size(1280, 800);
        Controls.Add(web);
        statsTimer.Tick += (_, _) => FlushStats();
        Load += async (_, _) => await StartAsync();
        FormClosed += (_, _) =>
        {
            Icon?.Dispose();
            statsTimer.Dispose();
            FlushStats();
            shared?.Dispose();
            ring?.Dispose();
        };
    }

    async Task StartAsync()
    {
        // Installed MiraLive builds keep their login/profile in webview2-production; dev builds keep webview2.
        bool installed = AppContext.BaseDirectory.Contains(Path.Combine("Programs", "MiraLive"), StringComparison.OrdinalIgnoreCase);
        string profile = installed ? "webview2-production" : "webview2";
        string userData = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "avtryon", profile);
        var env = await CoreWebView2Environment.CreateAsync(null, userData, new CoreWebView2EnvironmentOptions { AdditionalBrowserArguments = BrowserArgs });
        await web.EnsureCoreWebView2Async(env);
        Reached(Stage.WebView2Ready);
        var core = web.CoreWebView2;
        core.PermissionRequested += (_, e) => e.State = Permissions.Decide(e.PermissionKind, e.Uri, BundledHost, options.UiUrl);
        try
        {
            ring = FrameRing.Open(options.RingPath ?? FrameRing.DefaultPath);
            Reached(Stage.RingOpened);
        }
        catch (Exception e) when (e is IOException or UnauthorizedAccessException)
        {
            log.Write(new Failure(ErrorCode.RingOpenFailed, e.HResult));
            WriteStatus("failed", "", null, env.BrowserVersionString, "frame ring: " + e.Message);
        }
        // Four slots sized for the largest supported frame (1920x1080 NV12); a frame only fills the active size.
        shared = env.CreateSharedBuffer(SharedSlots * FrameRing.MaxFrameBytes);
        core.WebMessageReceived += (_, e) => OnMessage(e.WebMessageAsJson, env.BrowserVersionString, e.Source);
        core.NavigationStarting += (_, e) => e.Cancel = updating;
        FormClosing += (_, e) =>
        {
            if (updating && e.CloseReason == CloseReason.UserClosing) e.Cancel = true;
        };
        core.NavigationCompleted += (_, e) =>
        {
            if (e.IsSuccess) return;
            log.Write(new Failure(ErrorCode.NavigationFailed, (int)e.WebErrorStatus));
            WriteStatus("failed", core.Source, null, env.BrowserVersionString, e.WebErrorStatus.ToString());
        };
        statsTimer.Start();

        Uri target = options.UiUrl ?? MapBundledUi(core);
        core.Navigate(target.ToString());
    }

    static Uri MapBundledUi(CoreWebView2 core)
    {
        string uiDir = Path.Combine(AppContext.BaseDirectory, "ui");
        core.SetVirtualHostNameToFolderMapping(BundledHost, uiDir, CoreWebView2HostResourceAccessKind.Allow);
        return new Uri($"https://{BundledHost}/index.html");
    }

    void Reached(Stage stage) => log.Write(new StageTimed(stage, (long)Stopwatch.GetElapsedTime(started).TotalMilliseconds));

    void FlushStats()
    {
        long now = Stopwatch.GetTimestamp();
        if (stats.Drain(Stopwatch.GetElapsedTime(statsSince, now)) is Frames frames) log.Write(frames);
        statsSince = now;
    }

    void OnMessage(string json, string webview2, string source)
    {
        switch (HostMessage.Parse(json))
        {
            case Ready ready when !FrameRing.SizeOk(ready.Width, ready.Height):
                log.Write(new Page(ready.UiVersion, webview2));
                WriteStatus("failed", web.CoreWebView2.Source, ready.UiVersion, webview2, $"page frame size {ready.Width}x{ready.Height}");
                break;
            case Ready ready:
                ring?.SetSize(ready.Width, ready.Height);
                if (ring is not null && shared is not null)
                    web.CoreWebView2.PostSharedBufferToScript(shared, CoreWebView2SharedBufferAccess.ReadWrite, null);
                Reached(Stage.PageReady);
                log.Write(new Page(ready.UiVersion, webview2));
                // Do not overwrite a ring-open failure with a false ready signal to the updater.
                if (ring is not null) WriteStatus("ready", web.CoreWebView2.Source, ready.UiVersion, webview2, null);
                break;
            case FrameSent frame when frame.Slot is >= 0 and < (int)FrameRing.FrameSlots:
                stats.Frame(frame.Seq, (DateTimeOffset.UtcNow - DateTimeOffset.UnixEpoch).TotalMilliseconds - frame.At);
                if (ring is not null) ring.Write(frame.Seq, SharedSlot(frame.Slot, ring.ActiveFrameBytes));
                break;
            case PausedCardSent paused when paused.Slot == (int)FrameRing.PausedSlot:
                if (ring is not null) ring.WritePaused(SharedSlot(paused.Slot, ring.ActiveFrameBytes));
                break;
            case FrameFailed:
                stats.FrameError();
                break;
            case ProbeUpdate probe when !updating && TrustedUpdatePage(options.UiUrl, source, web.CoreWebView2.Source):
                web.CoreWebView2.PostWebMessageAsJson(JsonSerializer.Serialize(new { t = "updateAvailable", id = probe.Id }));
                break;
            case InstallUpdate request when !updating:
                if (TrustedUpdatePage(options.UiUrl, source, web.CoreWebView2.Source))
                    _ = InstallAsync(request);
                else
                    ReportUpdate("failed", "请在正式桌面版中更新。");
                break;
            case InstallAudioDriver:
                if (!VbCableInstaller.TryStart(out string message)) Console.Error.WriteLine("vb-cable: " + message);
                break;
            default:
                // Unknown, malformed, or a slot out of range: counted, never thrown back into WebView2.
                stats.Rejected();
                break;
        }
    }

    // The shared buffer has four slots of FrameRing.MaxFrameBytes each (slot 3 is the paused card); only the first
    // ActiveFrameBytes of a slot are the live frame.
    unsafe ReadOnlySpan<byte> SharedSlot(int slot, uint frameBytes) =>
        new((byte*)shared!.Buffer + (long)slot * FrameRing.MaxFrameBytes, (int)frameBytes);

    void WriteStatus(string state, string url, string? ui, string webview2, string? error)
    {
        var status = new { state, pid = Environment.ProcessId, url, ui, webview2, ring = options.RingPath ?? FrameRing.DefaultPath, error, at = DateTimeOffset.Now };
        string json = JsonSerializer.Serialize(status);
        // stdout reaches `verify.py up` (its ready check matches this line) even from a WinExe.
        Console.WriteLine(json);
        if (options.StatusFile is null) return;
        Directory.CreateDirectory(Path.GetDirectoryName(Path.GetFullPath(options.StatusFile))!);
        File.WriteAllText(options.StatusFile, json);
    }
}
