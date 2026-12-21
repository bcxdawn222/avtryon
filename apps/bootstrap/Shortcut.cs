using System.Runtime.InteropServices;
using System.Runtime.InteropServices.ComTypes;

namespace Avtryon.Bootstrap;

static class Shortcut
{
    public static void Create(string staging, string exe, string desktop, string commonDesktop)
    {
        // Save via the Unicode shell API, never via a command or a script from the release.
        string source = Path.Combine(staging, "app.lnk");
        var link = (IShellLinkW)new ShellLink();
        link.SetPath(exe);
        link.SetWorkingDirectory(Path.GetDirectoryName(exe)!);
        // Keep pointing at app\avtryon.exe, not at a file ID moved into the updater's backup.
        const uint forceNoLinkTrack = 0x00040000;
        var data = (IShellLinkDataList)link;
        data.GetFlags(out uint flags);
        data.SetFlags(flags | forceNoLinkTrack);
        ((IPersistFile)link).Save(source, true);
        if (new FileInfo(source).Length == 0) throw new IOException("快捷方式创建失败，请重试。");

        for (int i = 1; i <= 100; i++)
        {
            string name = i == 1 ? "幻映 Live.lnk" : $"幻映 Live ({i}).lnk";
            string destination = Path.Combine(desktop, name);
            if (Path.Exists(Path.Combine(commonDesktop, name)) || Path.Exists(destination)) continue;
            try
            {
                File.Move(source, destination, overwrite: false);
                return;
            }
            catch (IOException) when (Path.Exists(destination)) { /* name taken during move */ }
        }
        throw new IOException("桌面快捷方式重名，请整理后重试。");
    }

    [ComImport, Guid("00021401-0000-0000-C000-000000000046")]
    class ShellLink { }

    [ComImport, Guid("000214F9-0000-0000-C000-000000000046"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    interface IShellLinkW
    {
        void GetPath(nint path, int size, nint data, uint flags);
        void GetIDList(out nint id);
        void SetIDList(nint id);
        void GetDescription(nint description, int size);
        void SetDescription([MarshalAs(UnmanagedType.LPWStr)] string description);
        void GetWorkingDirectory(nint path, int size);
        void SetWorkingDirectory([MarshalAs(UnmanagedType.LPWStr)] string path);
        void GetArguments(nint args, int size);
        void SetArguments([MarshalAs(UnmanagedType.LPWStr)] string args);
        void GetHotkey(out ushort key);
        void SetHotkey(ushort key);
        void GetShowCmd(out int cmd);
        void SetShowCmd(int cmd);
        void GetIconLocation(nint path, int size, out int index);
        void SetIconLocation([MarshalAs(UnmanagedType.LPWStr)] string path, int index);
        void SetRelativePath([MarshalAs(UnmanagedType.LPWStr)] string path, uint reserved);
        void Resolve(nint owner, uint flags);
        void SetPath([MarshalAs(UnmanagedType.LPWStr)] string path);
    }

    [ComImport, Guid("45E2B4AE-B1C3-11D0-B92F-00A0C90312E1"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    interface IShellLinkDataList
    {
        void AddDataBlock(nint block);
        void CopyDataBlock(uint signature, out nint block);
        void RemoveDataBlock(uint signature);
        void GetFlags(out uint flags);
        void SetFlags(uint flags);
    }
}
