using System.Diagnostics;
using System.Reflection;

namespace Avtryon.Host;

static class Program
{
    [STAThread]
    static void Main(string[] args)
    {
        if (args is ["--finish-update", var parentId] && int.TryParse(parentId, out int pid))
        {
            UpdateHandoff.Finish(pid);
            return;
        }
        long started = Stopwatch.GetTimestamp();
        var options = HostOptions.Parse(args);
        using var log = new DiagLog(options.LogDir ?? DiagLog.DefaultDir);
        log.Write(new Start(HostVersion, Environment.OSVersion.Version.ToString()));
        // UI-thread exceptions also go to UnhandledException, so every crash leaves a summary line instead of a WinForms
        // continue/quit dialog. The summary stays on this machine (plan rule 11).
        Application.SetUnhandledExceptionMode(UnhandledExceptionMode.ThrowException);
        AppDomain.CurrentDomain.UnhandledException += (_, e) =>
        {
            if (e.ExceptionObject is Exception crash) log.Write(new Crash(crash));
        };
        ApplicationConfiguration.Initialize();
        Application.Run(new MainForm(options, log, started));
    }

    static string? HostVersion =>
        typeof(Program).Assembly.GetCustomAttribute<AssemblyInformationalVersionAttribute>()?.InformationalVersion;
}

/// <param name="UiUrl">Load the page from here (Vite dev server); null loads the bundled build.</param>
/// <param name="StatusFile">Where to write host status for the verify doctor; null writes nothing.</param>
/// <param name="RingPath">Frame ring file; null uses FrameRing.DefaultPath under ProgramData.</param>
/// <param name="LogDir">Diagnostics log folder; null uses DiagLog.DefaultDir under LocalAppData.</param>
sealed record HostOptions(Uri? UiUrl, string? StatusFile, string? RingPath, string? LogDir)
{
    public static HostOptions Parse(string[] args)
    {
        string? Value(string key)
        {
            int i = Array.IndexOf(args, key);
            return i >= 0 && i + 1 < args.Length ? args[i + 1] : null;
        }
        string? url = Value("--ui-url");
        return new HostOptions(url is null ? null : new Uri(url), Value("--status-file"), Value("--ring"), Value("--log-dir"));
    }
}
