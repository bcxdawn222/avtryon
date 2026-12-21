using System.Text.Json;

namespace Avtryon.Host;

sealed partial class MainForm
{
    bool updating;

    internal static bool TrustedUpdatePage(Uri? devPage, string sender, string current) =>
        devPage is null && sender == $"https://{BundledHost}/index.html" && current == sender;

    void ReportUpdate(string stage, string message)
    {
        if (!IsDisposed && !Disposing)
            web.CoreWebView2.PostWebMessageAsJson(JsonSerializer.Serialize(new { t = "updateStatus", stage, message }));
    }

    async Task InstallAsync(InstallUpdate request)
    {
        updating = true;
        string? staging = null;
        string error = "当前安装位置无法更新，请关闭其他幻映窗口并确认目录可写。";
        try
        {
            ReportUpdate("downloading", "正在下载更新…");
            var app = UpdateHandoff.Installation(Environment.ProcessPath!);
            staging = Directory.CreateDirectory(Path.Combine(app.Parent!.FullName, $".avtryon-{Guid.NewGuid():N}")).FullName;
            error = "下载或校验失败，当前版本未变。请重试或稍后重新检查更新。";
            using var timeout = new CancellationTokenSource(TimeSpan.FromMinutes(3));
            IProgress<string> progress = new Progress<string>(stage =>
            {
                if (updating) ReportUpdate(stage, "正在校验更新包…");
            });
            await UpdateDownload.PrepareAsync(request.Version, request.Sha256, staging,
                progress.Report, timeout.Token);
            error = "未能启动更新程序，请关闭其他幻映窗口后重试。";
            ReportUpdate("installing", "正在安装，完成后将自动重新打开…");
            await UpdateHandoff.StartAsync(app, staging, request.Version, options);
        }
        catch (Exception ex) when (ex is not OutOfMemoryException)
        {
            // This boundary translates network, validation, disk and process errors, never leaking paths to the page.
            updating = false;
            if (staging != null) UpdateHandoff.DiscardUninstalled(staging);
            ReportUpdate("failed", error);
            return;
        }
        updating = false;
        Close();
    }
}
