using System.Text.Json;

namespace Avtryon.Host;

// Mirrors apps/ui/src/host.ts HostMessage.
abstract record HostMessage
{
    /// <summary>The message, or null when it is not one the host knows or a field is missing or has the wrong type.</summary>
    public static HostMessage? Parse(string json)
    {
        try
        {
            using var doc = JsonDocument.Parse(json);
            var root = doc.RootElement;
            if (root.ValueKind != JsonValueKind.Object || !root.TryGetProperty("t", out var t)) return null;
            return t.GetString() switch
            {
                "ready" => new Ready(root.GetProperty("ui").GetString() ?? "", root.GetProperty("w").GetUInt32(), root.GetProperty("h").GetUInt32()),
                "frame" => new FrameSent(root.GetProperty("seq").GetUInt32(), root.GetProperty("slot").GetInt32(),
                    root.GetProperty("at").GetDouble()),
                "frameError" => new FrameFailed(),
                "pausedCard" => new PausedCardSent(root.GetProperty("slot").GetInt32()),
                "probeUpdate" when Guid.TryParseExact(root.GetProperty("id").GetString(), "D", out _) =>
                    new ProbeUpdate(root.GetProperty("id").GetString()!),
                "installUpdate" when root.GetProperty("version").GetString() is string version
                    && root.GetProperty("sha256").GetString() is string digest => new InstallUpdate(version, digest),
                "installAudioDriver" => new InstallAudioDriver(),
                _ => null,
            };
        }
        catch (Exception e) when (e is JsonException or KeyNotFoundException or InvalidOperationException or FormatException)
        {
            return null;
        }
    }
}

/// <summary>The page loaded; it composes Width x Height frames (1280x720, or 720x1280 in portrait).</summary>
sealed record Ready(string UiVersion, uint Width, uint Height) : HostMessage;

/// <summary>The page put frame Seq into shared buffer slot Slot (0-2) at At, milliseconds since the Unix epoch.</summary>
sealed record FrameSent(uint Seq, int Slot, double At) : HostMessage;

/// <summary>The page could not produce a frame this tick.</summary>
sealed record FrameFailed : HostMessage;

/// <summary>The page put the paused card into shared buffer slot Slot (3).</summary>
sealed record PausedCardSent(int Slot) : HostMessage;

/// <summary>The page asks the host to start the bundled VB-CABLE installer (UAC is shown by Windows).</summary>
sealed record InstallAudioDriver : HostMessage;

// A capability probe has no side effects. A late reply cannot install anything.
sealed record ProbeUpdate(string Id) : HostMessage;

// The page identifies the release the user accepted, never its source or destination.
sealed record InstallUpdate(string Version, string Sha256) : HostMessage;
