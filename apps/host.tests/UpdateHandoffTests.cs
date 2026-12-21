namespace Avtryon.Host.Tests;

public sealed class UpdateHandoffTests : IDisposable
{
    readonly DirectoryInfo root = Directory.CreateTempSubdirectory("avtryon-swap-");
    readonly string app;
    readonly string staging;
    readonly string candidate;
    readonly string previous;

    public UpdateHandoffTests()
    {
        app = root.CreateSubdirectory("app").FullName;
        staging = root.CreateSubdirectory("stage").FullName;
        candidate = Directory.CreateDirectory(Path.Combine(staging, "app")).FullName;
        previous = Path.Combine(staging, "previous");
        File.WriteAllText(Path.Combine(app, "version"), "old");
        File.WriteAllText(Path.Combine(candidate, "version"), "new");
    }

    public void Dispose() => root.Delete(recursive: true);
    static string VersionAt(string dir) => File.ReadAllText(Path.Combine(dir, "version"));

    [Fact]
    public void Only_bundled_index_can_request_install()
    {
        const string bundled = "https://app.avtryon/index.html";
        Assert.True(MainForm.TrustedUpdatePage(null, bundled, bundled));
        Assert.False(MainForm.TrustedUpdatePage(new Uri(bundled), bundled, bundled));
        Assert.False(MainForm.TrustedUpdatePage(null, "https://app.avtryon.example/index.html", bundled));
        Assert.False(MainForm.TrustedUpdatePage(null, bundled, bundled + "?test"));
        const string id = "e831157a-b1f5-4d55-95da-2345fa554640";
        Assert.Equal(new ProbeUpdate(id), HostMessage.Parse($$"""{"t":"probeUpdate","id":"{{id}}"}"""));
        Assert.Null(HostMessage.Parse("""{"t":"probeUpdate","id":""}"""));
        Assert.Equal(new InstallUpdate("1.0.0", "digest"),
            HostMessage.Parse("""{"t":"installUpdate","version":"1.0.0","sha256":"digest"}"""));
        Assert.Null(HostMessage.Parse("""{"t":"installUpdate","url":"file:///invalid"}"""));
    }

    [Fact]
    public void Parent_exit_timeout_is_reported_before_touching_files()
    {
        using var parent = System.Diagnostics.Process.GetCurrentProcess();
        var error = Assert.Throws<TimeoutException>(() => UpdateHandoff.WaitForParent(parent, 1));
        Assert.Contains("原版本未变", error.Message);
        Assert.Equal("old", VersionAt(app));
    }

    [Fact]
    public void Successful_launch_keeps_the_original_path_and_a_backup()
    {
        UpdateHandoff.Swap(app, staging, () => Assert.Equal("new", VersionAt(app)));
        UpdateHandoff.DiscardUninstalled(staging);
        Assert.Equal("old", VersionAt(previous));
        Assert.Equal("new", VersionAt(app));
    }

    [Fact]
    public void Startup_failure_restores_the_entire_old_installation()
    {
        Assert.Throws<IOException>(() => UpdateHandoff.Swap(app, staging, () => throw new IOException("not ready")));
        Assert.Equal("old", VersionAt(app));
        Assert.Equal("new", VersionAt(candidate));
    }

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public void Status_access_failure_never_moves_a_live_or_uninspectable_child(bool checkFails)
    {
        bool checkedExit = false;
        Assert.Throws<UpdateHandoff.StillRunningException>(() => UpdateHandoff.Swap(app, staging,
            () => UpdateHandoff.VerifyBeforeRollback(() => throw new UnauthorizedAccessException(), () =>
            {
                checkedExit = true;
                if (checkFails) throw new InvalidOperationException();
                return false;
            })));
        Assert.True(checkedExit);
        Assert.Equal("old", VersionAt(previous));
        Assert.Equal("new", VersionAt(app));
    }

    [Fact]
    public void Status_access_failure_rolls_back_when_exit_is_confirmed()
    {
        Assert.Throws<UnauthorizedAccessException>(() => UpdateHandoff.Swap(app, staging,
            () => UpdateHandoff.VerifyBeforeRollback(() => throw new UnauthorizedAccessException(), () => true)));
        Assert.Equal("old", VersionAt(app));
        Assert.Equal("new", VersionAt(candidate));
    }

    [Fact]
    public void Missing_staged_folder_rolls_back_before_launch()
    {
        Directory.Move(candidate, Path.Combine(staging, "missing"));
        Assert.ThrowsAny<IOException>(() => UpdateHandoff.Swap(app, staging, () => Assert.Fail("no launch")));
        Assert.Equal("old", VersionAt(app));
    }

    [Fact]
    public void Existing_backup_is_never_overwritten()
    {
        Directory.CreateDirectory(previous);
        Assert.ThrowsAny<IOException>(() => UpdateHandoff.Swap(app, staging, () => Assert.Fail("no launch")));
        Assert.Equal("old", VersionAt(app));
        Assert.Equal("new", VersionAt(candidate));
    }
}
