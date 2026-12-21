using System.Buffers.Binary;
using System.Diagnostics;
using System.IO.Compression;
using System.Reflection;
using System.Reflection.PortableExecutable;
using System.Text.Json;
using System.Text.RegularExpressions;

namespace Avtryon.Host;

static class UpdateArchive
{
    const int MiB = 1024 * 1024;
    // Keep in sync with scripts/release/package.ps1. Only UI assets and fixture trees vary by build.
    static readonly string[] Required = [
        "avtryon.exe", "avtryon.dll", "avtryon.deps.json", "avtryon.runtimeconfig.json",
        "Microsoft.Web.WebView2.Core.dll", "Microsoft.Web.WebView2.WinForms.dll",
        "runtimes/win-x64/native/WebView2Loader.dll", "drivers/vbcable/VBCABLE_Driver_Pack45.zip",
        "ui/index.html", "ui/build-info.json", "ui/license.json", "ui/decoy.bin"
    ];

    internal static void Extract(Stream zip, string staging, string version, CancellationToken cancellation)
    {
        int count = CheckDirectory(zip);
        using var archive = new ZipArchive(zip, ZipArchiveMode.Read, leaveOpen: true);
        if (archive.Entries.Count != count) throw new InvalidDataException("Invalid ZIP entry count.");
        var files = AppFiles(archive, out string script);
        string pending = Path.Combine(staging, Path.GetRandomFileName());
        Directory.CreateDirectory(pending);
        try
        {
            byte[] buffer = new byte[81920];
            foreach (var (name, entry) in files)
            {
                cancellation.ThrowIfCancellationRequested();
                string path = Path.Combine(pending, name);
                Directory.CreateDirectory(Path.GetDirectoryName(path)!);
                using var input = entry.Open();
                using var output = new FileStream(path, FileMode.CreateNew, FileAccess.Write, FileShare.None);
                uint crc = uint.MaxValue;
                int read;
                while ((read = input.Read(buffer)) > 0)
                {
                    cancellation.ThrowIfCancellationRequested();
                    if (output.Length + read > entry.Length) throw new InvalidDataException("Oversized ZIP entry.");
                    for (int i = 0; i < read; i++) crc = CrcTable[(crc ^ buffer[i]) & 0xff] ^ (crc >> 8);
                    output.Write(buffer, 0, read);
                }
                if (output.Length != entry.Length || ~crc != entry.Crc32)
                    throw new InvalidDataException("Corrupt ZIP entry.");
            }
            VerifyApp(pending, version, script);
            cancellation.ThrowIfCancellationRequested();
            Directory.Move(pending, Path.Combine(staging, "app"));
        }
        catch
        {
            Directory.Delete(pending, recursive: true);
            throw;
        }
    }

    // .NET 10 exposes the stored CRC32, but does not check it when reading an entry.
    static readonly uint[] CrcTable = BuildCrcTable();

    static uint[] BuildCrcTable()
    {
        var table = new uint[256];
        for (uint i = 0; i < table.Length; i++)
        {
            uint crc = i;
            for (int bit = 0; bit < 8; bit++) crc = (crc >> 1) ^ ((crc & 1) == 0 ? 0 : 0xedb88320u);
            table[i] = crc;
        }
        return table;
    }

    // Bound metadata before ZipArchive materializes entries. Compress-Archive emits a single disk,
    // no ZIP comment and no ZIP64 at our package sizes.
    static int CheckDirectory(Stream zip)
    {
        Span<byte> end = stackalloc byte[22];
        if (zip.Length < end.Length) throw new InvalidDataException("Truncated ZIP.");
        zip.Position = zip.Length - end.Length;
        zip.ReadExactly(end);
        int count = BinaryPrimitives.ReadUInt16LittleEndian(end[10..]);
        long size = BinaryPrimitives.ReadUInt32LittleEndian(end[12..]);
        long offset = BinaryPrimitives.ReadUInt32LittleEndian(end[16..]);
        if (!end[..4].SequenceEqual("PK\x05\x06"u8) || BinaryPrimitives.ReadUInt32LittleEndian(end[4..]) != 0 ||
            count is 0 or > 2048 || BinaryPrimitives.ReadUInt16LittleEndian(end[8..]) != count ||
            size > MiB || offset + size != zip.Length - end.Length || BinaryPrimitives.ReadUInt16LittleEndian(end[20..]) != 0)
            throw new InvalidDataException("Invalid ZIP directory.");
        zip.Position = 0;
        return count;
    }

    static Dictionary<string, ZipArchiveEntry> AppFiles(ZipArchive archive, out string script)
    {
        var seen = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        var files = new Dictionary<string, ZipArchiveEntry>(StringComparer.Ordinal);
        long total = 0;
        foreach (var entry in archive.Entries)
        {
            // Windows PowerShell 5.1 uses backslashes; validate both forms before selecting app/.
            string name = entry.FullName.Replace('\\', '/');
            bool directory = name.EndsWith('/');
            if (directory) name = name[..^1];
            int type = (entry.ExternalAttributes >> 16) & 0xf000;
            total += entry.Length;
            if (name.Length > 240 || !seen.Add(name) || name.Split('/').Any(InvalidPart) || entry.IsEncrypted ||
                (entry.ExternalAttributes & (int)FileAttributes.ReparsePoint) != 0 ||
                (type != 0 && type != (directory ? 0x4000 : 0x8000)) ||
                (!directory && (entry.ExternalAttributes & (int)FileAttributes.Directory) != 0) ||
                (directory && entry.Length != 0) || entry.Length is < 0 or > 64 * MiB || total > 256 * MiB)
                throw new InvalidDataException("Unsafe ZIP entry.");
            if (directory || !name.StartsWith("app/", StringComparison.Ordinal)) continue;

            string relative = name[4..];
            if (!Required.Contains(relative) && relative != "ui/honeypot-src/.gitignore" &&
                !Regex.IsMatch(relative, @"\Aui/assets/[A-Za-z0-9_-]+-[A-Za-z0-9_-]{8}\.(js|css|svg|png)\z") &&
                !Regex.IsMatch(relative, @"\Aui/(decoys|traps|honeypot-src)/(.+\.(h|txt|json|bin|md|csv|idx|py|ts|dat|sig|key)|LICENSE)\z"))
                throw new InvalidDataException("Unexpected application file.");
            files.Add(relative, entry);
        }
        var scripts = files.Keys.Where(name => Regex.IsMatch(name, @"\Aui/assets/index-[A-Za-z0-9_-]{8}\.js\z")).ToArray();
        if (scripts.Length != 1 || Required.Any(path => !files.TryGetValue(path, out var entry) || entry.Length == 0) ||
            files["ui/index.html"].Length > MiB ||
            files.Any(pair => pair.Key.StartsWith("ui/assets/", StringComparison.Ordinal) && pair.Value.Length == 0))
            throw new InvalidDataException("Incomplete release package.");
        script = scripts[0];
        return files;
    }

    static bool InvalidPart(string part) =>
        (part != ".gitignore" && !Regex.IsMatch(part, @"\A[A-Za-z0-9_-][A-Za-z0-9_.-]*\z")) || part.EndsWith('.') ||
        Regex.IsMatch(part, @"\A(CON|PRN|AUX|NUL|COM[0-9]|LPT[0-9])(\.|\z)", RegexOptions.IgnoreCase | RegexOptions.CultureInvariant);

    static void VerifyApp(string app, string version, string script)
    {
        string html = File.ReadAllText(Path.Combine(app, "ui/index.html"));
        if (!html.Contains(script["ui/".Length..], StringComparison.Ordinal))
            throw new InvalidDataException("UI entry does not match the release assets.");
        using var build = ReadJson(app, "ui/build-info.json");
        if (build.RootElement.GetProperty("version").GetString() != version ||
            build.RootElement.GetProperty("apiBase").GetString() != UpdateDownload.ApiBase)
            throw new InvalidDataException("Incorrect UI build or API base.");

        using var deps = ReadJson(app, "avtryon.deps.json");
        using var config = ReadJson(app, "avtryon.runtimeconfig.json");
        if (!deps.RootElement.GetProperty("libraries").TryGetProperty("avtryon/" + version, out _) ||
            config.RootElement.GetProperty("runtimeOptions").ValueKind != JsonValueKind.Object)
            throw new InvalidDataException("Invalid host manifests.");

        foreach (string name in Required.Where(name => name.EndsWith(".dll", StringComparison.Ordinal) || name == "avtryon.exe"))
        {
            string path = Path.Combine(app, name);
            using var stream = File.OpenRead(path);
            using var pe = new PEReader(stream);
            // Both the native apphost and the managed assembly have an executable entry point.
            bool host = name is "avtryon.exe" or "avtryon.dll";
            bool native = name == "avtryon.exe" || name.EndsWith("/WebView2Loader.dll", StringComparison.Ordinal);
            if (pe.PEHeaders.PEHeader == null || pe.PEHeaders.IsExe != host || pe.HasMetadata == native ||
                (native && pe.PEHeaders.CoffHeader.Machine != Machine.Amd64))
                throw new InvalidDataException("Invalid application binary.");
            if (host && FileVersionInfo.GetVersionInfo(path).ProductVersion?.Split('+')[0] != version)
                throw new InvalidDataException("Incorrect host product version.");
        }
        var assembly = AssemblyName.GetAssemblyName(Path.Combine(app, "avtryon.dll"));
        if (assembly.Name != "avtryon" || assembly.Version?.ToString(3) != version)
            throw new InvalidDataException("Incorrect host assembly.");
    }

    static JsonDocument ReadJson(string app, string name)
    {
        using var file = File.OpenRead(Path.Combine(app, name));
        if (file.Length > MiB) throw new InvalidDataException("Oversized application manifest.");
        return JsonDocument.Parse(file, new() { AllowDuplicateProperties = false });
    }
}
