using System.Net;
using System.Net.Http.Headers;
using System.Security.Cryptography;
using System.Text.Json;
using System.Text.RegularExpressions;

namespace Avtryon.Host;

static class UpdateDownload
{
    const string Site = "https://47.116.6.0/avtryon";
    internal const string ApiBase = Site + "/api";
    const int ManifestLimit = 64 * 1024;
    const int ArchiveLimit = 64 * 1024 * 1024;

    public static async Task PrepareAsync(string version, string sha256, string staging, Action<string> progress,
        CancellationToken cancellation)
    {
        var installed = typeof(UpdateDownload).Assembly.GetName().Version!;
        var handler = new HttpClientHandler { AllowAutoRedirect = false, UseCookies = false };
        await PrepareAsync(version, sha256, staging, progress, cancellation, handler, installed);
    }

    internal static async Task PrepareAsync(string version, string sha256, string staging, Action<string> progress,
        CancellationToken cancellation, HttpMessageHandler handler, Version installed)
    {
        using var client = new HttpClient(handler);
        cancellation.ThrowIfCancellationRequested();
        if (!Regex.IsMatch(version, @"\A(0|[1-9][0-9]{0,8})(\.(0|[1-9][0-9]{0,8})){2}\z") ||
            Version.Parse(version) <= installed || !Regex.IsMatch(sha256, @"\A[0-9A-Fa-f]{64}\z"))
            throw new InvalidDataException("Invalid update version or SHA-256.");

        staging = Path.GetFullPath(staging);
        if (File.GetAttributes(staging).HasFlag(FileAttributes.ReparsePoint) || Directory.EnumerateFileSystemEntries(staging).Any())
            throw new IOException("Update staging must be an empty local directory.");

        // Recheck the exact release the user accepted. Never navigate to a URL supplied by the page or manifest.
        string url = $"{Site}/releases/avtryon-v{version}-win-x64.zip";
        using var manifest = new MemoryStream();
        client.DefaultRequestHeaders.CacheControl = new CacheControlHeaderValue { NoCache = true };
        await DownloadAsync(client, ApiBase + "/version", manifest, ManifestLimit, cancellation);
        using var json = JsonDocument.Parse(manifest.ToArray(), new() { AllowDuplicateProperties = false });
        var release = json.RootElement;
        string? tag = release.GetProperty("version").GetString();
        if (tag != version && !string.Equals(tag, "v" + version, StringComparison.OrdinalIgnoreCase))
            throw new InvalidDataException("The published version has changed.");
        if (release.GetProperty("url").GetString() != url ||
            !sha256.Equals(release.GetProperty("sha256").GetString(), StringComparison.OrdinalIgnoreCase))
            throw new InvalidDataException("Release manifest does not match the confirmed update.");

        // Keep a single exclusive handle from download through verification and extraction.
        using var zip = new FileStream(Path.Combine(staging, Path.GetRandomFileName()), FileMode.CreateNew,
            FileAccess.ReadWrite, FileShare.None, 81920, FileOptions.Asynchronous | FileOptions.DeleteOnClose);
        await DownloadAsync(client, url, zip, ArchiveLimit, cancellation);
        progress("checking");
        zip.Position = 0;
        var digest = await SHA256.HashDataAsync(zip, cancellation).ConfigureAwait(false);
        if (!digest.AsSpan().SequenceEqual(Convert.FromHexString(sha256)))
            throw new InvalidDataException("Update archive SHA-256 mismatch.");

        await Task.Run(() => UpdateArchive.Extract(zip, staging, version, cancellation), cancellation).ConfigureAwait(false);
    }

    static async Task DownloadAsync(HttpClient client, string url, Stream target, int limit, CancellationToken cancellation)
    {
        using var timeout = CancellationTokenSource.CreateLinkedTokenSource(cancellation);
        timeout.CancelAfter(TimeSpan.FromMinutes(5));
        using var response = await client.GetAsync(url, HttpCompletionOption.ResponseHeadersRead, timeout.Token).ConfigureAwait(false);
        if (response.StatusCode != HttpStatusCode.OK ||
            (response.RequestMessage?.RequestUri is Uri actual && actual.OriginalString != url))
            throw new HttpRequestException("Unexpected update response.", null, response.StatusCode);

        long? length = response.Content.Headers.ContentLength;
        if (length <= 0 || length > limit) throw new InvalidDataException("Invalid update response size.");
        using var body = await response.Content.ReadAsStreamAsync(timeout.Token).ConfigureAwait(false);
        byte[] buffer = new byte[81920];
        int count;
        while ((count = await body.ReadAsync(buffer, timeout.Token).ConfigureAwait(false)) > 0)
        {
            if (target.Length + count > (length ?? limit)) throw new InvalidDataException("Update response too large.");
            await target.WriteAsync(buffer.AsMemory(0, count), timeout.Token).ConfigureAwait(false);
        }
        if (target.Length == 0 || (length.HasValue && target.Length != length))
            throw new InvalidDataException("Incomplete update response.");
    }
}
