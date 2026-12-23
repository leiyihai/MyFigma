using System.Windows;

namespace MyFigma.Companion.Tests;

public static class Tickets87Tests
{
    [Test]
    public static async Task PastePngFromRealClipboardOnlyPreviewsAndNeverSends()
    {
        using var host = await TestUiHost.CreateAsync();
        var window = host.Window;
        var source = ImageAttachment.FromPng(TestFixtures.Png, "Ligma 选区");
        SystemClipboard.WritePng(source);

        var requestsBefore = host.Pi.Requests.Count;
        var pasted = await window.PasteFromClipboardAsync();

        Assert.True(pasted, "应能从真实 Windows 剪贴板读取 PNG。");
        Assert.Equal(1, window.PendingAttachments.Count, "粘贴后应只有一个待发送附件。");
        var attachment = window.PendingAttachments[0];
        Assert.BytesEqual(source.PngBytes, attachment.PngBytes, "保留剪贴板中的原始 PNG 字节。");
        Assert.Equal(16, attachment.PixelWidth);
        Assert.Equal(12, attachment.PixelHeight);
        Assert.Equal("16 × 12", attachment.SizeLabel);
        Assert.True(attachment.Preview.PixelWidth == 16 && attachment.Preview.PixelHeight == 12, "预览应能解码真实 PNG。");
        Assert.Equal(0, window.Messages.Count, "粘贴不应产生对话消息。");
        Assert.Equal(0, host.Pi.PromptCount, "粘贴不应向 Pi 提交 prompt。");
        Assert.Equal(requestsBefore, host.Pi.Requests.Count, "粘贴不应触发额外的 Pi 命令。");
        Assert.Equal(0, host.Bridge.Queries.Count, "粘贴不应读取画布选区或访问 Figwright。");
        Assert.Equal(string.Empty, window.DraftText, "粘贴附件不应改动输入框草稿。");
        Assert.Contains("点击发送后才会提交", window.NotificationText);
    }

    [Test]
    public static async Task RemovingPreviewedAttachmentClearsItWithoutSending()
    {
        using var host = await TestUiHost.CreateAsync();
        var window = host.Window;
        SystemClipboard.WritePng(ImageAttachment.FromPng(TestFixtures.Png));
        Assert.True(await window.PasteFromClipboardAsync());

        var attachment = window.PendingAttachments.Single();
        await window.RemoveAttachment(attachment);

        Assert.Equal(0, window.PendingAttachments.Count, "移除后不应再保留待发送附件。");
        Assert.Equal(0, window.Messages.Count);
        Assert.Equal(0, host.Pi.PromptCount);
        Assert.Equal(0, host.Bridge.Queries.Count);
    }

    [Test]
    public static async Task PlainTextClipboardDoesNotBecomeAnImageAttachment()
    {
        using var host = await TestUiHost.CreateAsync();
        System.Windows.Clipboard.SetText("这是一段纯文本");

        var pasted = await host.Window.PasteFromClipboardAsync();

        Assert.False(pasted, "纯文本不应被当作 PNG 附件。");
        Assert.Equal(0, host.Window.PendingAttachments.Count);
        Assert.Equal(0, host.Pi.PromptCount);
        Assert.Equal(0, host.Bridge.Queries.Count);
    }
}
