using System.IO.Compression;
using System.Security.Cryptography;
using Avtryon.Host;

// Only run on the build machine. The digest and release version come from the publisher.
if (args.Length != 4) throw new ArgumentException("Expected: release.zip SHA256 version staging");
try
{
    using var input = File.OpenRead(args[0]);
    if (input.Length > 64 * 1024 * 1024 || !SHA256.HashData(input).AsSpan().SequenceEqual(Convert.FromHexString(args[1])))
        throw new InvalidDataException("Invalid release ZIP size or SHA-256.");
    input.Position = 0;
    UpdateArchive.Extract(input, args[3], args[2], CancellationToken.None);
    ZipFile.CreateFromDirectory(Path.Combine(args[3], "app"), Path.Combine(args[3], "payload.zip"));
    return 0;
}
catch (Exception error) when (error is not OutOfMemoryException)
{
    Console.Error.WriteLine($"Release verification failed: {error.Message}");
    return 1;
}
