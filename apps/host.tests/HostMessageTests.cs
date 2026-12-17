namespace Avtryon.Host.Tests;

public sealed class HostMessageTests
{
    [Fact]
    public void Frame_carries_its_readout_time() =>
        Assert.Equal(new FrameSent(7, 2, 1765850000123.5), HostMessage.Parse("{\"t\":\"frame\",\"seq\":7,\"slot\":2,\"at\":1765850000123.5}"));

    [Fact]
    public void Frame_error_has_no_fields() => Assert.Equal(new FrameFailed(), HostMessage.Parse("{\"t\":\"frameError\"}"));

    [Theory]
    [InlineData("{\"t\":\"frame\",\"seq\":-1,\"slot\":0,\"at\":1}")]
    [InlineData("{\"t\":\"frame\",\"seq\":1,\"slot\":0}")]
    [InlineData("{\"t\":5}")]
    [InlineData("{\"t\":\"nope\"}")]
    [InlineData("[1]")]
    [InlineData("not json")]
    public void Bad_messages_parse_to_null_instead_of_throwing(string json) => Assert.Null(HostMessage.Parse(json));
}
