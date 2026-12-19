using System.Diagnostics;
using System.IO.Compression;

namespace Avtryon.Host;

/// <summary>
/// Starts the bundled VB-Audio Virtual Cable installer. The package is copied next to the host and extracted to a
/// temp folder; the setup exe asks Windows for elevation through the shell (UAC). The page polls/changes devices
/// after the user finishes, so no result channel is needed here.
/// </summary>
static class VbCableInstaller
{
    public static string PackagePath => Path.Combine(AppContext.BaseDirectory, "drivers", "vbcable", "VBCABLE_Driver_Pack45.zip");

    public static bool TryStart(out string message)
    {
        try
        {
            if (!File.Exists(PackagePath))
            {
                message = "没有找到驱动包：" + PackagePath;
                return false;
            }
            string dir = Path.Combine(Path.GetTempPath(), "avtryon-vbcable");
            if (Directory.Exists(dir)) Directory.Delete(dir, true);
            ZipFile.ExtractToDirectory(PackagePath, dir, true);
            string? setup = Directory.GetFiles(dir, "VBCABLE_Setup_x64.exe", SearchOption.AllDirectories).FirstOrDefault();
            if (setup is null)
            {
                message = "驱动包里没有 VBCABLE_Setup_x64.exe";
                return false;
            }
            var start = new ProcessStartInfo(setup)
            {
                WorkingDirectory = Path.GetDirectoryName(setup)!,
                UseShellExecute = true,
                Verb = "runas",
                Arguments = "-i -h",
            };
            if (Process.Start(start) is null)
            {
                message = "没有启动驱动安装程序";
                return false;
            }
            message = "已启动 VB-CABLE 安装程序，请在 UAC 里允许；装完回到 幻映 Live 点「刷新设备」并重新开启音画同步。";
            return true;
        }
        catch (Exception e) when (e is IOException or UnauthorizedAccessException or InvalidDataException or System.ComponentModel.Win32Exception)
        {
            message = "启动驱动安装失败：" + e.Message;
            return false;
        }
    }
}
