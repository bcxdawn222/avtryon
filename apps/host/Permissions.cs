using Microsoft.Web.WebView2.Core;

namespace Avtryon.Host;

/// <summary>
/// The page's own camera request is allowed without WebView2's prompt: the page asks for consent first, and only
/// apps/ui/src/camera/camera.ts opens the camera. Every other permission, and any request from another page, is denied
/// (v1 sends no audio).
/// </summary>
static class Permissions
{
    public static CoreWebView2PermissionState Decide(CoreWebView2PermissionKind kind, string uri, string bundledHost, Uri? devUi)
    {
        if (kind != CoreWebView2PermissionKind.Camera || !Uri.TryCreate(uri, UriKind.Absolute, out Uri? page))
            return CoreWebView2PermissionState.Deny;
        bool bundled = page.Scheme == Uri.UriSchemeHttps && page.Host == bundledHost;
        bool dev = devUi is not null && page.Scheme == devUi.Scheme && page.Authority == devUi.Authority;
        return bundled || dev ? CoreWebView2PermissionState.Allow : CoreWebView2PermissionState.Deny;
    }
}
