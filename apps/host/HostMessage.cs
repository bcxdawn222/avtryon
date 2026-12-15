using System.Text.Json;

namespace Avtryon.Host;

// Mirrors apps/ui/src/host.ts HostMessage.
abstract record HostMessage
{
    public static HostMessage? Parse(string json)
    {
        using var doc = JsonDocument.Parse(json);
        var root = doc.RootElement;
        if (root.ValueKind != JsonValueKind.Object || !root.TryGetProperty("t", out var t)) return null;
        return t.GetString() switch
        {
            "ready" => new Ready(root.GetProperty("ui").GetString() ?? ""),
            "frame" => new FrameSent(root.GetProperty("seq").GetUInt32(), root.GetProperty("slot").GetInt32()),
            "pausedCard" => new PausedCardSent(root.GetProperty("slot").GetInt32()),
            _ => null,
        };
    }
}

sealed record Ready(string UiVersion) : HostMessage;

/// <summary>The page put frame Seq into shared buffer slot Slot (0-2).</summary>
sealed record FrameSent(uint Seq, int Slot) : HostMessage;

/// <summary>The page put the paused card into shared buffer slot Slot (3).</summary>
sealed record PausedCardSent(int Slot) : HostMessage;
