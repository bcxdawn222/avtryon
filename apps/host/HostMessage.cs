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
            _ => null,
        };
    }
}

sealed record Ready(string UiVersion) : HostMessage;
