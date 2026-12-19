namespace Avtryon.Host.Tests;

public sealed class HostMessageTests
{
    [Fact]
    public void Frame_carries_its_readout_time() =>
        Assert.Equal(new FrameSent(7, 2, 1765850000123.5), HostMessage.Parse("{\"t\":\"frame\",\"seq\":7,\"slot\":2,\"at\":1765850000123.5}"));

    [Fact]
    public void Ready_carries_the_frame_size() =>
        Assert.Equal(new Ready("0.1.0", 720, 1280), HostMessage.Parse("{\"t\":\"ready\",\"ui\":\"0.1.0\",\"w\":720,\"h\":1280}"));

    [Theory]
    [InlineData(1280u, 720u, true)]
    [InlineData(720u, 1280u, true)]
    [InlineData(1920u, 1080u, true)]
    [InlineData(1080u, 1920u, true)]
    [InlineData(1536u, 1152u, true)]
    [InlineData(1152u, 1536u, true)]
    [InlineData(640u, 480u, false)]
    [InlineData(720u, 720u, false)]
    public void Only_supported_sizes_fit_the_ring(uint w, uint h, bool ok) => Assert.Equal(ok, FrameRing.SizeOk(w, h));

    [Fact]
    public void Frame_error_has_no_fields() => Assert.Equal(new FrameFailed(), HostMessage.Parse("{\"t\":\"frameError\"}"));

    [Fact]
    public void Install_audio_driver_has_no_fields() => Assert.Equal(new InstallAudioDriver(), HostMessage.Parse("{\"t\":\"installAudioDriver\"}"));

    [Theory]
    [InlineData("{\"t\":\"frame\",\"seq\":-1,\"slot\":0,\"at\":1}")]
    [InlineData("{\"t\":\"frame\",\"seq\":1,\"slot\":0}")]
    [InlineData("{\"t\":\"ready\",\"ui\":\"0.1.0\"}")]
    [InlineData("{\"t\":5}")]
    [InlineData("{\"t\":\"nope\"}")]
    [InlineData("[1]")]
    [InlineData("not json")]
    public void Bad_messages_parse_to_null_instead_of_throwing(string json) => Assert.Null(HostMessage.Parse(json));
}
