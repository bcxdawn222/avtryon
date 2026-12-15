using System.Text.Json;
using Microsoft.Web.WebView2.Core;
using Microsoft.Web.WebView2.WinForms;

namespace Avtryon.Host;

sealed class MainForm : Form
{
    const string BundledHost = "app.avtryon";
    // Frame slots 0-2 plus the paused card in slot 3, as in apps/ui/src/output.ts.
    const uint SharedSlots = FrameRing.FrameSlots + 1;
    // Keep the page's 30 fps timer running while the window is minimized or covered.
    const string BrowserArgs = "--disable-background-timer-throttling --disable-renderer-backgrounding --disable-backgrounding-occluded-windows";

    readonly HostOptions options;
    readonly WebView2 web = new() { Dock = DockStyle.Fill };
    FrameRing? ring;
    CoreWebView2SharedBuffer? shared;

    public MainForm(HostOptions options)
    {
        this.options = options;
        Text = "avtryon";
        ClientSize = new Size(1280, 800);
        Controls.Add(web);
        Load += async (_, _) => await StartAsync();
        FormClosed += (_, _) => { shared?.Dispose(); ring?.Dispose(); };
    }

    async Task StartAsync()
    {
        string userData = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "avtryon", "webview2");
        var env = await CoreWebView2Environment.CreateAsync(null, userData, new CoreWebView2EnvironmentOptions { AdditionalBrowserArguments = BrowserArgs });
        await web.EnsureCoreWebView2Async(env);
        var core = web.CoreWebView2;
        try
        {
            ring = FrameRing.Open(options.RingPath ?? FrameRing.DefaultPath);
        }
        catch (Exception e) when (e is IOException or UnauthorizedAccessException)
        {
            WriteStatus("failed", "", null, env.BrowserVersionString, "frame ring: " + e.Message);
        }
        shared = env.CreateSharedBuffer(SharedSlots * FrameRing.FrameBytes);
        core.WebMessageReceived += (_, e) => OnMessage(e.WebMessageAsJson, env.BrowserVersionString);
        core.NavigationCompleted += (_, e) =>
        {
            if (!e.IsSuccess) WriteStatus("failed", core.Source, null, env.BrowserVersionString, e.WebErrorStatus.ToString());
        };

        Uri target = options.UiUrl ?? MapBundledUi(core);
        core.Navigate(target.ToString());
    }

    static Uri MapBundledUi(CoreWebView2 core)
    {
        string uiDir = Path.Combine(AppContext.BaseDirectory, "ui");
        core.SetVirtualHostNameToFolderMapping(BundledHost, uiDir, CoreWebView2HostResourceAccessKind.Allow);
        return new Uri($"https://{BundledHost}/index.html");
    }

    void OnMessage(string json, string webview2)
    {
        switch (HostMessage.Parse(json))
        {
            case Ready ready:
                if (ring is not null && shared is not null)
                    web.CoreWebView2.PostSharedBufferToScript(shared, CoreWebView2SharedBufferAccess.ReadWrite, null);
                WriteStatus("ready", web.CoreWebView2.Source, ready.UiVersion, webview2, null);
                break;
            case FrameSent frame when frame.Slot is >= 0 and < (int)FrameRing.FrameSlots:
                ring?.Write(frame.Seq, SharedSlot(frame.Slot));
                break;
            case PausedCardSent paused when paused.Slot == (int)FrameRing.PausedSlot:
                ring?.WritePaused(SharedSlot(paused.Slot));
                break;
        }
    }

    unsafe ReadOnlySpan<byte> SharedSlot(int slot) =>
        new((byte*)shared!.Buffer + (long)slot * FrameRing.FrameBytes, (int)FrameRing.FrameBytes);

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
