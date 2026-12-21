using System.Diagnostics;
using System.Security.Principal;
using System.Text.Json;

namespace Avtryon.Host;

// A copy of the running host waits outside the app directory. The page never supplies a path,
// command or PID. No installer from the downloaded archive runs before the swap.
static class UpdateHandoff
{
    const string Exe = "avtryon.exe";
    static readonly string[] HelperFiles = [Exe, "avtryon.dll", "avtryon.deps.json", "avtryon.runtimeconfig.json"];
    record Plan(string Version, string? Ring, string? Log);

    internal static DirectoryInfo Installation(string executable, int? parentId = null)
    {
        using var identity = WindowsIdentity.GetCurrent();
        if (new WindowsPrincipal(identity).IsInRole(WindowsBuiltInRole.Administrator))
            throw new UnauthorizedAccessException("Run the application as a regular user.");
        var app = new FileInfo(executable).Directory!;
        if (Path.GetFileName(executable) != Exe || app.Parent == null ||
            app.Name is not ("app" or "MiraLive" or "MiraLive-Production") ||
            new DriveInfo(app.Root.FullName).DriveType != DriveType.Fixed ||
            !File.Exists(Path.Combine(app.FullName, "ui", "build-info.json")))
            throw new InvalidDataException("Not a desktop installation.");
        for (var dir = app; dir != null; dir = dir.Parent)
            if (dir.Attributes.HasFlag(FileAttributes.ReparsePoint)) throw new IOException("Linked installation.");
        using var self = Process.GetCurrentProcess();
        foreach (var other in Process.GetProcessesByName("avtryon"))
        {
            using (other)
            {
                if (other.Id == Environment.ProcessId || other.Id == parentId || other.HasExited) continue;
                string? running;
                try
                {
                    if (other.SessionId != self.SessionId) continue;
                    running = other.MainModule?.FileName;
                }
                catch (InvalidOperationException) when (other.HasExited) { continue; }
                if (executable.Equals(running, StringComparison.OrdinalIgnoreCase))
                    throw new IOException("Another instance is running.");
            }
        }
        return app;
    }

    internal static async Task StartAsync(DirectoryInfo app, string staging, string version, HostOptions options)
    {
        string helper = Directory.CreateDirectory(Path.Combine(staging, "helper")).FullName;
        foreach (string file in HelperFiles)
            File.Copy(Path.Combine(app.FullName, file), Path.Combine(helper, file));
        var start = new ProcessStartInfo(Path.Combine(helper, Exe))
        {
            WorkingDirectory = helper, UseShellExecute = false, CreateNoWindow = true,
            RedirectStandardInput = true, RedirectStandardOutput = true,
            ArgumentList = { "--finish-update", Environment.ProcessId.ToString() }
        };
        using var child = Process.Start(start) ?? throw new IOException("Updater unavailable.");
        using var pipe = child.StandardInput;
        pipe.WriteLine(JsonSerializer.Serialize(new Plan(version, options.RingPath, options.LogDir)));
        using var timeout = new CancellationTokenSource(TimeSpan.FromSeconds(15));
        if (await child.StandardOutput.ReadLineAsync(timeout.Token) != "ready") throw new IOException("Updater not ready.");
        pipe.WriteLine("install");
    }

    public static void Finish(int pid)
    {
        if (!Console.IsInputRedirected || !Console.IsOutputRedirected) return;
        bool accepted = false;
        var staging = new DirectoryInfo(AppContext.BaseDirectory).Parent!;
        try
        {
            using var parent = Process.GetProcessById(pid);
            var app = Installation(parent.MainModule!.FileName, pid);
            if (staging.Parent?.FullName != app.Parent!.FullName || !staging.Name.StartsWith(".avtryon-") ||
                !Guid.TryParseExact(staging.Name[".avtryon-".Length..], "N", out _) || staging.Attributes.HasFlag(FileAttributes.ReparsePoint)) return;
            using var gate = new FileStream(Path.Combine(app.Parent.FullName, $".{app.Name}.update-lock"),
                FileMode.CreateNew, FileAccess.Write, FileShare.None, 1, FileOptions.DeleteOnClose);
            var plan = JsonSerializer.Deserialize<Plan>(Console.ReadLine()!);
            string candidate = Path.Combine(staging.FullName, "app", Exe);
            if (plan == null || FileVersionInfo.GetVersionInfo(candidate).ProductVersion?.Split('+')[0] != plan.Version ||
                Version.Parse(plan.Version) <= typeof(UpdateHandoff).Assembly.GetName().Version) return;
            Console.WriteLine("ready");
            if (Console.ReadLine() != "install") return;
            accepted = true;
            WaitForParent(parent, 30_000);
            try
            {
                Swap(app.FullName, staging.FullName, () => StartAndVerify(app.FullName, staging.FullName, plan));
            }
            catch (Exception) when (Directory.Exists(app.FullName) && !Directory.Exists(Path.Combine(staging.FullName, "previous")))
            {
                using var restored = Launch(app.FullName, plan, null);
                MessageBox.Show("更新未完成，已保留原版本并尝试重新打开。", "幻映 Live");
            }
        }
        catch (TimeoutException error) when (accepted)
        {
            MessageBox.Show(error.Message, "幻映 Live");
        }
        catch (Exception ex) when (ex is not OutOfMemoryException)
        {
            if (accepted) MessageBox.Show($"更新未完成，原版或备份保留在安装目录下。更新目录：{staging.FullName}", "幻映 Live");
        }
    }

    internal static void WaitForParent(Process parent, int timeoutMs)
    {
        if (!parent.WaitForExit(timeoutMs))
            throw new TimeoutException("旧版未能及时退出，更新已停止，原版本未变。请在正常退出后重试。");
    }

    internal sealed class StillRunningException(Exception reason) : Exception("Could not confirm child exit.", reason);

    internal static void Swap(string app, string staging, Action startAndVerify)
    {
        string previous = Path.Combine(staging, "previous");
        string candidate = Path.Combine(staging, "app");
        bool installed = false;
        Directory.Move(app, previous);
        try
        {
            Directory.Move(candidate, app);
            installed = true;
            startAndVerify();
        }
        catch (Exception error) when (error is not StillRunningException)
        {
            if (installed) Directory.Move(app, candidate);
            Directory.Move(previous, app);
            throw;
        }
    }

    static Process Launch(string app, Plan plan, string? status)
    {
        var start = new ProcessStartInfo(Path.Combine(app, Exe)) { WorkingDirectory = app, UseShellExecute = false };
        void Option(string name, string? value)
        {
            if (value == null) return;
            start.ArgumentList.Add(name);
            start.ArgumentList.Add(value);
        }
        Option("--ring", plan.Ring);
        Option("--log-dir", plan.Log);
        Option("--status-file", status);
        return Process.Start(start) ?? throw new IOException("Startup failed.");
    }

    static void StartAndVerify(string app, string staging, Plan plan)
    {
        string status = Path.Combine(staging, "startup.json");
        using var process = Launch(app, plan, status);
        VerifyBeforeRollback(() => VerifyStartup(process, status, plan.Version), () =>
        {
            if (process.HasExited) return true;
            process.CloseMainWindow();
            return process.WaitForExit(5000);
        });
    }

    // After launch, even failure to inspect the child or its status file must not trigger
    // a rename until Windows has confirmed that the child is no longer running.
    internal static void VerifyBeforeRollback(Action verify, Func<bool> confirmExit)
    {
        try { verify(); }
        catch (Exception failure)
        {
            bool stopped;
            try { stopped = confirmExit(); }
            catch (Exception unknown) { throw new StillRunningException(unknown); }
            if (!stopped) throw new StillRunningException(failure);
            throw;
        }
    }

    static void VerifyStartup(Process process, string status, string version)
    {
        var timer = Stopwatch.StartNew();
        while (timer.Elapsed < TimeSpan.FromSeconds(45) && !process.WaitForExit(150))
        {
            if (!File.Exists(status)) continue;
            try
            {
                using var json = JsonDocument.Parse(File.ReadAllText(status));
                var root = json.RootElement;
                if (root.GetProperty("pid").GetInt32() == process.Id && root.GetProperty("state").GetString() == "ready" &&
                    root.GetProperty("url").GetString() == "https://app.avtryon/index.html" &&
                    root.GetProperty("ui").GetString() == version && !process.WaitForExit(500)) return;
                break;
            }
            catch (Exception e) when (e is IOException or JsonException) { /* status file is being written */ }
            catch (Exception e) when (e is InvalidOperationException or KeyNotFoundException or FormatException) { break; }
        }
        throw new IOException("Updated app did not become ready.");
    }

    internal static void DiscardUninstalled(string staging)
    {
        // Only called before handoff; never clean up a previous installation.
        try
        {
            if (Directory.Exists(staging) && !Directory.Exists(Path.Combine(staging, "previous")))
                Directory.Delete(staging, true);
        }
        catch (Exception e) when (e is IOException or UnauthorizedAccessException) { /* locked staging files are harmless */ }
    }
}
