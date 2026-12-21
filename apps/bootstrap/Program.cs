using System.Security.Principal;

namespace Avtryon.Bootstrap;

static class Program
{
    const string Title = "幻映 Live 安装";

    [STAThread]
    static int Main()
    {
        ApplicationConfiguration.Initialize();
        try
        {
            using var identity = WindowsIdentity.GetCurrent();
            if (new WindowsPrincipal(identity).IsInRole(WindowsBuiltInRole.Administrator))
                throw new UnauthorizedAccessException("请关闭此窗口，直接双击安装程序，不要以管理员身份运行。");

            var installer = new Installer(LocalFolder(Environment.SpecialFolder.LocalApplicationData));
            if (installer.ExistingInstallation() is string message)
            {
                MessageBox.Show(message, Title, MessageBoxButtons.OK, MessageBoxIcon.Information);
                return 0;
            }

            var install = new TaskDialogButton("现在安装");
            var cancel = new TaskDialogButton("取消");
            var choice = TaskDialog.ShowDialog(new TaskDialogPage
            {
                Caption = Title,
                Heading = $"安装幻映 Live {Installer.VersionNumber}",
                Text = $"请先退出旧版。将保留旧版目录和登录资料，创建桌面快捷方式（重名时自动编号）并启动新版。\n\n安装位置：\n{installer.App}",
                Buttons = { install, cancel }, DefaultButton = cancel, AllowCancel = true
            });
            if (choice != install) return 0;

            installer.Install(LocalFolder(Environment.SpecialFolder.DesktopDirectory),
                LocalFolder(Environment.SpecialFolder.CommonDesktopDirectory));
            return 0;
        }
        catch (Exception error) when (error is not OutOfMemoryException)
        {
            MessageBox.Show($"{error.Message}\n\n旧版目录未改动。", Title, MessageBoxButtons.OK, MessageBoxIcon.Warning);
            return 1;
        }
    }

    static string LocalFolder(Environment.SpecialFolder folder)
    {
        string path = Environment.GetFolderPath(folder, Environment.SpecialFolderOption.DoNotVerify);
        if (!Path.IsPathFullyQualified(path) || Path.GetPathRoot(path)!.StartsWith(@"\\") ||
            new DriveInfo(path).DriveType != DriveType.Fixed || !Directory.Exists(path))
            throw new IOException($"无法访问本机目录 {folder}，请检查后重试。");
        return path;
    }
}
