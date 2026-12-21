using System.Diagnostics;
using System.IO.Compression;
using System.Reflection;
using System.Security.Cryptography;

namespace Avtryon.Bootstrap;

sealed class Installer(string local)
{
    static readonly Assembly Bundle = typeof(Installer).Assembly;
    public static readonly Version VersionNumber = Version.Parse(Bundle.GetName().Version!.ToString(3));
    readonly string root = Path.Combine(local, "Programs", "AvtryonDesktop");
    public string App => Path.Combine(root, "app");
    string Exe => Path.Combine(App, "avtryon.exe");

    public string? ExistingInstallation()
    {
        // Host swap requires a real directory on a fixed disk, not a junction or a symlink.
        for (var dir = new DirectoryInfo(App); dir != null; dir = dir.Parent)
            if (dir.Attributes != (FileAttributes)(-1) && dir.Attributes.HasFlag(FileAttributes.ReparsePoint))
                throw new IOException($"安装路径包含链接，请检查后重试：{dir.FullName}");

        if (Path.Exists(App))
        {
            if (!File.Exists(Exe) || File.GetAttributes(Exe).HasFlag(FileAttributes.ReparsePoint) ||
                !Version.TryParse(FileVersionInfo.GetVersionInfo(Exe).ProductVersion?.Split('+')[0], out var current))
                throw new IOException($"已有目录无法识别，不会覆盖。请检查后重试：{App}");
            string reason = current > VersionNumber ? "不能降级。" : "此安装程序仅供首次安装。";
            return $"已安装幻映 Live {current}，{reason}\n请打开已安装的版本，在“关于”中检查更新。\n\n{Exe}";
        }
        // A previous version may be parked in the host's update directory after an interrupted swap.
        if (Directory.Exists(root) && Directory.EnumerateDirectories(root, ".avtryon-*").Any())
            throw new IOException($"检测到未完成的更新，未覆盖任何文件。请先恢复原版本：{root}");
        return null;
    }

    public void Install(string desktop, string commonDesktop)
    {
        if (ExistingInstallation() is string existing) throw new IOException(existing);
        Directory.CreateDirectory(root);
        string gatePath = Path.Combine(root, ".app.update-lock");
        if (Path.Exists(gatePath)) throw new IOException("另一项安装或更新正在进行，请稍后重试。");
        using var gate = new FileStream(gatePath, FileMode.CreateNew,
            FileAccess.Write, FileShare.None, 1, FileOptions.DeleteOnClose);
        if (ExistingInstallation() is string changed) throw new IOException(changed);
        using var self = Process.GetCurrentProcess();
        foreach (var host in Process.GetProcessesByName("avtryon"))
        {
            using (host)
                if (host.Id != self.Id && !host.HasExited && host.SessionId == self.SessionId)
                    throw new IOException("请先退出正在运行的幻映 Live，再双击安装程序重试。");
        }

        string staging = Path.Combine(root, $".bootstrap-{Guid.NewGuid():N}");
        string candidate = Path.Combine(staging, "app");
        Directory.CreateDirectory(staging);
        try
        {
            Extract(candidate);
            Directory.Move(candidate, App);
            try
            {
                Shortcut.Create(staging, Exe, desktop, commonDesktop);
            }
            catch (Exception error) when (error is not OutOfMemoryException)
            {
                Directory.Move(App, candidate);
                throw new IOException($"无法创建快捷方式，请检查桌面目录后重新安装。\n{error.Message}", error);
            }
        }
        finally
        {
            Directory.Delete(staging, recursive: true);
        }

        // Once the shortcut is published the app can already be in use. Never remove it on launch failure.
        try
        {
            using var child = Process.Start(new ProcessStartInfo(Exe) { WorkingDirectory = App, UseShellExecute = false });
            if (child == null || child.WaitForExit(1000)) throw new IOException("启动失败。");
        }
        catch (Exception error) when (error is IOException or System.ComponentModel.Win32Exception)
        {
            throw new IOException($"安装已完成，但未能启动。请从桌面快捷方式重试，或直接打开：\n{Exe}", error);
        }
    }

    static void Extract(string candidate)
    {
        using var source = Bundle.GetManifestResourceStream("app.zip") ?? throw new InvalidDataException("缺少安装资源，请重新下载。");
        string? expected = Bundle.GetCustomAttributes<AssemblyMetadataAttribute>().Single(a => a.Key == "PayloadSha256").Value;
        if (Convert.ToHexString(SHA256.HashData(source)) != expected)
            throw new InvalidDataException("安装资源校验失败，请重新下载。");
        source.Position = 0;
        ZipFile.ExtractToDirectory(source, candidate);
    }
}
