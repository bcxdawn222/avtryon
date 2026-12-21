using System.Buffers.Binary;
using System.Diagnostics;
using System.IO.Compression;
using System.Net;
using System.Security.Cryptography;
using System.Text.Json;

namespace Avtryon.Host.Tests;

public sealed class UpdateDownloadTests : IDisposable
{
    const string Site = "https://47.116.6.0/avtryon";
    static readonly Version Current = typeof(UpdateDownload).Assembly.GetName().Version!;
    static readonly string Release = Current.ToString(3);
    static readonly string Url = $"{Site}/releases/avtryon-v{Release}-win-x64.zip";
    static readonly Version Older = new(0, 0, 0);
    readonly DirectoryInfo staging = Directory.CreateTempSubdirectory("avtryon-update-");
    readonly List<string> stages = [];

    public void Dispose() => staging.Delete(recursive: true);

    sealed class Server(params HttpResponseMessage[] replies) : HttpMessageHandler
    {
        public List<string> Requests { get; } = [];

        protected override Task<HttpResponseMessage> SendAsync(HttpRequestMessage request, CancellationToken cancellationToken)
        {
            Assert.Equal(HttpMethod.Get, request.Method);
            Requests.Add(request.RequestUri!.OriginalString);
            return Task.FromResult(replies[Requests.Count - 1]);
        }
    }

    static HttpResponseMessage Ok(byte[] bytes) => new(HttpStatusCode.OK) { Content = new ByteArrayContent(bytes) };
    static string Hash(byte[] data) => Convert.ToHexString(SHA256.HashData(data));
    static HttpResponseMessage Manifest(string hash, string? url = null, string? version = null) =>
        Ok(JsonSerializer.SerializeToUtf8Bytes(new { version = version ?? Release, url = url ?? Url, sha256 = hash }));

    Task Prepare(Server server, string hash, CancellationToken cancellation = default) =>
        UpdateDownload.PrepareAsync(Release, hash, staging.FullName, stages.Add, cancellation, server, Older);

    static byte[] Package(string? omit = null, string? extra = null, int? attributes = null,
        string? version = null, string? apiBase = null, bool windowsPaths = false, string? wrongProduct = null)
    {
        using var zip = new MemoryStream();
        using (var archive = new ZipArchive(zip, ZipArchiveMode.Create, leaveOpen: true))
        {
            void Add(string name, byte[] data, int? flags = null)
            {
                if (name == omit) return;
                var entry = archive.CreateEntry(windowsPaths ? name.Replace('/', '\\') : name);
                if (flags.HasValue) entry.ExternalAttributes = flags.Value;
                using var file = entry.Open();
                file.Write(data);
            }

            foreach (string file in new[] { "avtryon.exe", "avtryon.dll", "avtryon.deps.json", "avtryon.runtimeconfig.json",
                "Microsoft.Web.WebView2.Core.dll", "Microsoft.Web.WebView2.WinForms.dll", "runtimes/win-x64/native/WebView2Loader.dll" })
            {
                string path = Path.Combine(AppContext.BaseDirectory, file);
                byte[] bytes = File.ReadAllBytes(path);
                if (file == wrongProduct)
                {
                    // Change just the Windows version resource in the in-memory fixture, not the file on disk.
                    var marker = System.Text.Encoding.Unicode.GetBytes(FileVersionInfo.GetVersionInfo(path).ProductVersion + "\0");
                    int start = bytes.AsSpan().IndexOf(marker);
                    Assert.True(start >= 0);
                    bytes[start] ^= 1;
                }
                Add("app/" + file, bytes);
            }
            Add("app/ui/build-info.json", JsonSerializer.SerializeToUtf8Bytes(new { version = version ?? Release, apiBase = apiBase ?? Site + "/api" }));
            Add("app/ui/index.html", "<script src=\"./assets/index-1234_6-a.js\"></script>"u8.ToArray());
            foreach (string name in new[] { "README.txt", "vcam/vcamctl.exe", "register-camera.cmd", "app/ui/license.json",
                "app/ui/decoy.bin", "app/ui/assets/index-1234_6-a.js", "app/drivers/vbcable/VBCABLE_Driver_Pack45.zip",
                "app/ui/honeypot-src/.gitignore", "app/ui/honeypot-src/LICENSE", "app/ui/traps/cache/sample.json", "app/ui/decoys/README.md" })
                Add(name, [42]);
            if (extra != null) Add(extra, [1], attributes);
        }
        return zip.ToArray();
    }

    [Theory]
    [InlineData(true)]
    [InlineData(false)]
    public async Task ChecksFreshManifestAndExtractsOnlyApp(bool windowsPaths)
    {
        byte[] zip = Package(windowsPaths: windowsPaths);
        var server = new Server(Manifest(Hash(zip), version: windowsPaths ? "v" + Release : Release), Ok(zip));
        await Prepare(server, Hash(zip).ToLowerInvariant());

        Assert.Equal([Site + "/api/version", Url], server.Requests);
        Assert.Equal(["checking"], stages);
        var app = Assert.IsType<DirectoryInfo>(Assert.Single(staging.GetFileSystemInfos()));
        Assert.Equal("app", app.Name);
        Assert.True(File.Exists(Path.Combine(app.FullName, "avtryon.exe")));
        Assert.Equal(new byte[] { 42 }, File.ReadAllBytes(Path.Combine(app.FullName, "ui/traps/cache/sample.json")));
    }

    [Theory]
    [InlineData("0.0.0")]
    [InlineData("01.2.3")]
    [InlineData("10.2.3.4")]
    [InlineData("10.2.3-beta")]
    [InlineData("1.2.3\n")]
    [InlineData("v1.2.3")]
    [InlineData(null)]
    public async Task RejectsDowngradeEqualAndMalformedVersionsBeforeHttp(string? version)
    {
        var server = new Server();
        await Assert.ThrowsAsync<InvalidDataException>(() => UpdateDownload.PrepareAsync(version ?? Release,
            Hash([]), staging.FullName, stages.Add, default, server, Current));
        Assert.Empty(server.Requests);
    }

    [Fact]
    public async Task RejectsMalformedHashBeforeHttp()
    {
        var server = new Server();
        await Assert.ThrowsAsync<InvalidDataException>(() => Prepare(server, new string('g', 64)));
        Assert.Empty(server.Requests);
    }

    [Theory]
    [InlineData("http://47.116.6.0/avtryon/releases/")]
    [InlineData("https://example.org/avtryon/releases/")]
    [InlineData(Site + "/other/")]
    [InlineData(Site + "/releases/", "?download=true")]
    [InlineData(Site + "/releases/", "#fragment")]
    [InlineData(Site + "/releases/", "", "9.9.9")]
    [InlineData(Site + "/releases/", "", null, true)]
    public async Task RejectsUnconfirmedManifestBeforeDownloading(string prefix, string suffix = "", string? version = null, bool changedHash = false)
    {
        var server = new Server(Manifest(Hash([]), prefix + $"avtryon-v{Release}-win-x64.zip" + suffix, version));
        await Assert.ThrowsAsync<InvalidDataException>(() => Prepare(server, changedHash ? Hash([1]) : Hash([])));
        Assert.Single(server.Requests);
        Assert.Empty(stages);
    }

    [Theory]
    [InlineData(true)]
    [InlineData(false)]
    public async Task RedirectIsNotFollowed(bool manifest)
    {
        var redirect = new HttpResponseMessage(HttpStatusCode.Redirect);
        redirect.Headers.Location = new Uri("https://example.org/");
        var server = manifest ? new Server(redirect) : new Server(Manifest(Hash([])), redirect);
        await Assert.ThrowsAsync<HttpRequestException>(() => Prepare(server, Hash([])));
        Assert.Equal(manifest ? 1 : 2, server.Requests.Count);
        Assert.Empty(stages);
    }

    [Fact]
    public async Task EnforcesManifestLimitWithoutContentLength()
    {
        var response = Ok(new byte[65537]);
        response.Content.Headers.ContentLength = null;
        await Assert.ThrowsAsync<InvalidDataException>(() => Prepare(new Server(response), Hash([])));
        Assert.Empty(stages);
    }

    [Theory]
    [InlineData(67108865)]
    [InlineData(10)]
    public async Task RejectsOversizedOrTruncatedArchive(long declared)
    {
        var response = Ok([1]);
        response.Content.Headers.ContentLength = declared;
        await Assert.ThrowsAsync<InvalidDataException>(() => Prepare(new Server(Manifest(Hash([1])), response), Hash([1])));
        Assert.Empty(stages);
        Assert.Empty(staging.GetFileSystemInfos());
    }

    [Fact]
    public async Task ReportsCheckingBeforeHashMismatch()
    {
        var server = new Server(Manifest(Hash([1])), Ok([2]));
        var error = await Assert.ThrowsAsync<InvalidDataException>(() => Prepare(server, Hash([1])));
        Assert.Contains("SHA-256", error.Message);
        Assert.Equal(["checking"], stages);
        Assert.Empty(staging.GetFileSystemInfos());
    }

    [Fact]
    public async Task CancelAtCheckingDoesNotPublishApp()
    {
        using var cancel = new CancellationTokenSource();
        byte[] zip = Package();
        var server = new Server(Manifest(Hash(zip)), Ok(zip));
        await Assert.ThrowsAnyAsync<OperationCanceledException>(() => UpdateDownload.PrepareAsync(Release, Hash(zip),
            staging.FullName, _ => cancel.Cancel(), cancel.Token, server, Older));
        Assert.Empty(staging.GetFileSystemInfos());
    }

    async Task RejectPackage(byte[] zip)
    {
        await Assert.ThrowsAsync<InvalidDataException>(() => Prepare(new Server(Manifest(Hash(zip)), Ok(zip)), Hash(zip)));
        Assert.Equal(["checking"], stages);
        Assert.Empty(staging.GetFileSystemInfos());
    }

    [Theory]
    [InlineData("app/../outside.txt")]
    [InlineData("vcam/..\\app/avtryon.exe")]
    [InlineData("/app/avtryon.exe")]
    [InlineData("app/ui/traps/C:/a.txt")]
    [InlineData("app/ui/traps/con.txt")]
    [InlineData("app/ui/traps/file:ads.txt")]
    [InlineData("app/ui/traps/a./file.txt")]
    [InlineData("app/ui/traps//file.txt")]
    [InlineData("app/AVTRYON.exe")]
    [InlineData("app\\avtryon.dll")]
    [InlineData("app/ui/assets/index-99999999.js")]
    [InlineData("app/extra.dll")]
    [InlineData("app/ui/traps/link.txt", unchecked((int)0xa1ff0000))]
    [InlineData("app/ui/traps/link.txt", (int)FileAttributes.ReparsePoint)]
    public Task RejectsUnsafeOrAmbiguousEntries(string name, int? flags = null) => RejectPackage(Package(extra: name, attributes: flags));

    [Theory]
    [InlineData("app/avtryon.exe")]
    [InlineData("app/avtryon.dll")]
    [InlineData("app/avtryon.deps.json")]
    [InlineData("app/avtryon.runtimeconfig.json")]
    [InlineData("app/ui/build-info.json")]
    [InlineData("app/ui/assets/index-1234_6-a.js")]
    [InlineData("app/runtimes/win-x64/native/WebView2Loader.dll")]
    public Task MissingFileCannotProduceApp(string name) => RejectPackage(Package(omit: name));

    [Fact]
    public Task RejectsUnreferencedUiEntry() =>
        RejectPackage(Package(omit: "app/ui/assets/index-1234_6-a.js", extra: "app/ui/assets/index-87654321.js"));

    [Fact]
    public Task RejectsWrongApiBase() => RejectPackage(Package(apiBase: "http://127.0.0.1:8310/api"));

    [Fact]
    public Task RejectsWrongBuildVersion() => RejectPackage(Package(version: "0.0.0"));

    [Theory]
    [InlineData("avtryon.exe")]
    [InlineData("avtryon.dll")]
    public Task RejectsIncorrectProductVersion(string file) => RejectPackage(Package(wrongProduct: file));

    [Fact]
    public Task RejectsOversizedZipEntry()
    {
        byte[] zip = Package();
        int directory = BinaryPrimitives.ReadInt32LittleEndian(zip.AsSpan(zip.Length - 6));
        BinaryPrimitives.WriteInt32LittleEndian(zip.AsSpan(directory + 24), 64 * 1024 * 1024 + 1);
        return RejectPackage(zip);
    }

    [Fact]
    public Task RejectsIncorrectEntryCrc()
    {
        byte[] zip = Package();
        int directory = BinaryPrimitives.ReadInt32LittleEndian(zip.AsSpan(zip.Length - 6));
        zip[14] ^= 1;
        zip[directory + 16] ^= 1;
        return RejectPackage(zip);
    }

    [Fact]
    public Task RejectsInvalidZipEvenWithMatchingHash() => RejectPackage([1, 2, 3]);
}
