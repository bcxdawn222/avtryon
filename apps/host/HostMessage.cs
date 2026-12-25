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
                "tryonStats" => TryonStatsMessage.Parse(root.GetProperty("stats")),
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


/// <summary>A fixed numeric-only diagnostics window; no user, device, URL, credential, or media fields.</summary>
sealed record TryonStatsMessage(TryonPerformance Stats) : HostMessage
{
    public static TryonStatsMessage Parse(JsonElement value) => new(new TryonPerformance(
        value.GetProperty("windowMs").GetDouble(),
        value.GetProperty("inputWidth").GetInt32(), value.GetProperty("inputHeight").GetInt32(),
        Optional(value, "cameraFps"), value.GetProperty("sourceFps").GetDouble(),
        value.GetProperty("uploadWidth").GetInt32(), value.GetProperty("uploadHeight").GetInt32(),
        value.GetProperty("sentFps").GetDouble(), value.GetProperty("pushP95Ms").GetDouble(),
        value.GetProperty("pushMaxMs").GetDouble(), value.GetProperty("rateLimitedFrames").GetInt32(), Optional(value, "uplinkCaptureFps"),
        Optional(value, "uplinkEncodeFps"), Optional(value, "uplinkSendFps"), Optional(value, "uplinkKbps"),
        Optional(value, "uplinkLossPercent"), OptionalInt(value, "uplinkWidth"), OptionalInt(value, "uplinkHeight"),
        Optional(value, "downlinkDecodeFps"), Optional(value, "downlinkRenderFps"), Optional(value, "downlinkKbps"),
        Optional(value, "downlinkLossPercent"), Optional(value, "downlinkDelayMs"),
        OptionalInt(value, "downlinkWidth"), OptionalInt(value, "downlinkHeight"),
        Optional(value, "sdkCameraMs"), Optional(value, "sdkPermissionMs"), Optional(value, "sdkSessionMs"),
        Optional(value, "sdkRtcJoinMs"), Optional(value, "sdkPublishMs"), Optional(value, "sdkFirstFrameMs"),
        Optional(value, "sdkRenderWarmupMs"), Optional(value, "sdkTotalMs"),
        value.GetProperty("faceRestoration").GetBoolean()));

    static double? Optional(JsonElement value, string name) =>
        value.GetProperty(name).ValueKind == JsonValueKind.Null ? null : value.GetProperty(name).GetDouble();
    static int? OptionalInt(JsonElement value, string name) =>
        value.GetProperty(name).ValueKind == JsonValueKind.Null ? null : value.GetProperty(name).GetInt32();
}

sealed record TryonPerformance(double WindowMs, int InputWidth, int InputHeight, double? CameraFps,
    double SourceFps, int UploadWidth, int UploadHeight, double SentFps, double PushP95Ms, double PushMaxMs,
    int RateLimitedFrames, double? UplinkCaptureFps, double? UplinkEncodeFps,
    double? UplinkSendFps, double? UplinkKbps, double? UplinkLossPercent, int? UplinkWidth, int? UplinkHeight,
    double? DownlinkDecodeFps, double? DownlinkRenderFps, double? DownlinkKbps, double? DownlinkLossPercent,
    double? DownlinkDelayMs, int? DownlinkWidth, int? DownlinkHeight, double? SdkCameraMs, double? SdkPermissionMs,
    double? SdkSessionMs, double? SdkRtcJoinMs, double? SdkPublishMs, double? SdkFirstFrameMs,
    double? SdkRenderWarmupMs, double? SdkTotalMs, bool FaceRestoration) : DiagRecord;
