namespace Avtryon.Host;

static class Program
{
    [STAThread]
    static void Main(string[] args)
    {
        ApplicationConfiguration.Initialize();
        Application.Run(new MainForm(HostOptions.Parse(args)));
    }
}

/// <param name="UiUrl">Load the page from here (Vite dev server); null loads the bundled build.</param>
/// <param name="StatusFile">Where to write host status for the verify doctor; null writes nothing.</param>
/// <param name="RingPath">Frame ring file; null uses FrameRing.DefaultPath under ProgramData.</param>
sealed record HostOptions(Uri? UiUrl, string? StatusFile, string? RingPath)
{
    public static HostOptions Parse(string[] args)
    {
        string? Value(string key)
        {
            int i = Array.IndexOf(args, key);
            return i >= 0 && i + 1 < args.Length ? args[i + 1] : null;
        }
        string? url = Value("--ui-url");
        return new HostOptions(url is null ? null : new Uri(url), Value("--status-file"), Value("--ring"));
    }
}
