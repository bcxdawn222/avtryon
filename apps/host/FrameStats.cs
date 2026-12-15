namespace Avtryon.Host;

// Counts frame messages between two Drain calls for the diagnostics log. Age is the time from the page's readout to the
// host receiving the message; page and host read the same machine clock. UI thread only.
sealed class FrameStats
{
    readonly List<double> ages = [];
    int frameErrors;
    int rejected;
    int gaps;
    long missed;
    uint? last;

    public void Frame(uint seq, double ageMs)
    {
        if (last is uint prev)
        {
            uint step = unchecked(seq - prev);
            // A step past half the uint range is a restart (page reload) or a reorder, not a gap.
            if (step > 1 && step < 0x8000_0000u)
            {
                gaps++;
                missed += step - 1;
            }
        }
        last = seq;
        ages.Add(ageMs);
    }

    public void FrameError() => frameErrors++;

    public void Rejected() => rejected++;

    /// <summary>The window's numbers, then starts a new window; null when nothing happened.</summary>
    public Frames? Drain(TimeSpan window)
    {
        if (ages.Count == 0 && frameErrors == 0 && rejected == 0) return null;
        ages.Sort();
        var frames = new Frames(Round(window.TotalSeconds), ages.Count, frameErrors, rejected, gaps, missed,
            Percentile(0.50), Percentile(0.95), ages.Count == 0 ? 0 : Round(ages[^1]));
        ages.Clear();
        frameErrors = rejected = gaps = 0;
        missed = 0;
        return frames;
    }

    // Nearest rank.
    double Percentile(double p) => ages.Count == 0 ? 0 : Round(ages[(int)Math.Ceiling(p * ages.Count) - 1]);

    static double Round(double value) => Math.Round(value, 1);
}
