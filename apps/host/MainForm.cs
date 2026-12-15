using System.Text.Json;
using Microsoft.Web.WebView2.Core;
using Microsoft.Web.WebView2.WinForms;

namespace Avtryon.Host;

sealed class MainForm : Form
{
    const string BundledHost = "app.avtryon";
    readonly HostOptions options;
    readonly WebView2 web = new() { Dock = DockStyle.Fill };

    public MainForm(HostOptions options)
    {
        this.options = options;
        Text = "avtryon";
        ClientSize = new Size(1280, 800);
        Controls.Add(web);
        Load += async (_, _) => await StartAsync();
    }

    async Task StartAsync()
    {
        string userData = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "avtryon", "webview2");
        var env = await CoreWebView2Environment.CreateAsync(null, userData);
        await web.EnsureCoreWebView2Async(env);
        var core = web.CoreWebView2;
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
        if (HostMessage.Parse(json) is Ready ready)
            WriteStatus("ready", web.CoreWebView2.Source, ready.UiVersion, webview2, null);
    }

    void WriteStatus(string state, string url, string? ui, string webview2, string? error)
    {
        var status = new { state, pid = Environment.ProcessId, url, ui, webview2, error, at = DateTimeOffset.Now };
        string json = JsonSerializer.Serialize(status);
        // stdout reaches `verify.py up` (its ready check matches this line) even from a WinExe.
        Console.WriteLine(json);
        if (options.StatusFile is null) return;
        Directory.CreateDirectory(Path.GetDirectoryName(Path.GetFullPath(options.StatusFile))!);
        File.WriteAllText(options.StatusFile, json);
    }
}
