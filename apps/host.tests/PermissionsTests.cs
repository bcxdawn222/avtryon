using Microsoft.Web.WebView2.Core;

namespace Avtryon.Host.Tests;

public sealed class PermissionsTests
{
    const string Bundled = "app.avtryon";

    [Theory]
    [InlineData("https://app.avtryon/index.html", null, CoreWebView2PermissionState.Allow)]
    [InlineData("http://app.avtryon/index.html", null, CoreWebView2PermissionState.Deny)]
    [InlineData("https://app.avtryon.evil.example/index.html", null, CoreWebView2PermissionState.Deny)]
    [InlineData("https://example.com/", null, CoreWebView2PermissionState.Deny)]
    [InlineData("http://127.0.0.1:5310/", "http://127.0.0.1:5310/", CoreWebView2PermissionState.Allow)]
    [InlineData("http://127.0.0.1:5311/", "http://127.0.0.1:5310/", CoreWebView2PermissionState.Deny)]
    [InlineData("http://127.0.0.1:5310/", null, CoreWebView2PermissionState.Deny)]
    [InlineData("not a uri", null, CoreWebView2PermissionState.Deny)]
    public void Camera_only_for_our_own_page(string uri, string? dev, CoreWebView2PermissionState expected) =>
        Assert.Equal(expected, Permissions.Decide(CoreWebView2PermissionKind.Camera, uri, Bundled, dev is null ? null : new Uri(dev)));

    [Theory]
    [InlineData("https://app.avtryon/index.html", null, CoreWebView2PermissionState.Allow)]
    [InlineData("http://app.avtryon/index.html", null, CoreWebView2PermissionState.Deny)]
    [InlineData("https://app.avtryon.evil.example/index.html", null, CoreWebView2PermissionState.Deny)]
    [InlineData("https://example.com/", null, CoreWebView2PermissionState.Deny)]
    [InlineData("http://127.0.0.1:5310/", "http://127.0.0.1:5310/", CoreWebView2PermissionState.Allow)]
    [InlineData("http://127.0.0.1:5311/", "http://127.0.0.1:5310/", CoreWebView2PermissionState.Deny)]
    [InlineData("http://127.0.0.1:5310/", null, CoreWebView2PermissionState.Deny)]
    [InlineData("not a uri", null, CoreWebView2PermissionState.Deny)]
    public void Microphone_only_for_our_own_page(string uri, string? dev, CoreWebView2PermissionState expected) =>
        Assert.Equal(expected, Permissions.Decide(CoreWebView2PermissionKind.Microphone, uri, Bundled, dev is null ? null : new Uri(dev)));

    [Theory]
    [InlineData("https://app.avtryon/index.html", null, CoreWebView2PermissionState.Allow)]
    [InlineData("http://app.avtryon/index.html", null, CoreWebView2PermissionState.Deny)]
    [InlineData("https://app.avtryon.evil.example/index.html", null, CoreWebView2PermissionState.Deny)]
    [InlineData("https://example.com/", null, CoreWebView2PermissionState.Deny)]
    [InlineData("http://127.0.0.1:5310/", "http://127.0.0.1:5310/", CoreWebView2PermissionState.Allow)]
    [InlineData("http://127.0.0.1:5311/", "http://127.0.0.1:5310/", CoreWebView2PermissionState.Deny)]
    [InlineData("http://127.0.0.1:5310/", null, CoreWebView2PermissionState.Deny)]
    [InlineData("not a uri", null, CoreWebView2PermissionState.Deny)]
    public void Autoplay_only_for_our_own_page(string uri, string? dev, CoreWebView2PermissionState expected) =>
        Assert.Equal(expected, Permissions.Decide(CoreWebView2PermissionKind.Autoplay, uri, Bundled, dev is null ? null : new Uri(dev)));

    [Theory]
    [InlineData(CoreWebView2PermissionKind.Geolocation)]
    [InlineData(CoreWebView2PermissionKind.Notifications)]
    [InlineData(CoreWebView2PermissionKind.ClipboardRead)]
    [InlineData(CoreWebView2PermissionKind.UnknownPermission)]
    public void Everything_else_is_denied_even_for_our_page(CoreWebView2PermissionKind kind) =>
        Assert.Equal(CoreWebView2PermissionState.Deny, Permissions.Decide(kind, "https://app.avtryon/index.html", Bundled, null));
}
