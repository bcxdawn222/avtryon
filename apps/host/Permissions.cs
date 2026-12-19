using Microsoft.Web.WebView2.Core;

namespace Avtryon.Host;

/// <summary>
/// The page's own camera, microphone and Web Audio autoplay requests are allowed without WebView2's prompt; camera.ts
/// is the only place that opens the media devices (microphone audio is routed to a virtual cable by the voice router).
/// Autoplay lets the AudioContext start/resume without another click. Every other permission, and any request from
/// another page, is denied.
/// </summary>
static class Permissions
{
    public static CoreWebView2PermissionState Decide(CoreWebView2PermissionKind kind, string uri, string bundledHost, Uri? devUi)
    {
        bool allowed = kind == CoreWebView2PermissionKind.Camera
            || kind == CoreWebView2PermissionKind.Microphone
            || kind == CoreWebView2PermissionKind.Autoplay;
        if (!allowed || !Uri.TryCreate(uri, UriKind.Absolute, out Uri? page))
            return CoreWebView2PermissionState.Deny;
        bool bundled = page.Scheme == Uri.UriSchemeHttps && page.Host == bundledHost;
        bool dev = devUi is not null && page.Scheme == devUi.Scheme && page.Authority == devUi.Authority;
        return bundled || dev ? CoreWebView2PermissionState.Allow : CoreWebView2PermissionState.Deny;
    }
}
