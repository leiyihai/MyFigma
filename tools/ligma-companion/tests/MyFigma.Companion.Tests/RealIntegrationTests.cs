using System.Diagnostics;
using System.Text.Json;

namespace MyFigma.Companion.Tests;

public static class RealIntegrationTests
{
    private static CompanionOptions RealOptions(TestWorkspace workspace, bool allowWindowTracking = false)
    {
        var repo = CompanionOptions.FindWorkspaceRoot();
        return new CompanionOptions
        {
            WorkspacePath = repo,
            ConfigPath = workspace.ConfigPath,
            SessionDirectory = workspace.Sessions,
            BridgeUrl = "http://127.0.0.1:3055",
            UsageBridgeExtensionPath = Path.Combine(repo, "tools", "ligma-companion", "src", "MyFigma.Companion", "pi-extension", "usage-bridge.js"),
            EnableTray = false,
            EnableWindowTracking = allowWindowTracking,
            EnableHotkey = false,
            StartVisible = false,
        };
    }

    [Test]
    public static async Task RealPiWindowShowsModelStatusAndStructuredSubscriptionUsage()
    {
        if (Environment.GetEnvironmentVariable("MYFIGMA_RUN_REAL_PI") != "1")
        {
            return;
        }
        using var workspace = new TestWorkspace();
        var options = RealOptions(workspace);
        await using var pi = new PiRpcClient(options.ResolvePiLaunch());
        using var bridge = new FigwrightClient(options.BridgeUrl);
        using var foreground = new FakeForegroundMonitor();
        using var hotkeys = new FakeHotkeyService();
        var window = new MainWindow(options, pi, bridge, foreground, hotkeys);
        try
        {
            await window.InitializeAsync();
            Console.WriteLine($"  real pi model={window.ModelLabel} thinking={window.ThinkingLabel} context={window.ContextSummary}");
            Assert.True(window.ModelLabel != "模型不可用", $"真实 Pi 应返回模型：{window.NotificationText}");
            await Wait.UntilAsync(() => window.QuotaSummary != "额度不可用", "真实订阅额度扩展应经 bridge 转发到伴随窗口", 25000);
            Console.WriteLine($"  real usage summary={window.QuotaSummary}");
            Assert.Contains("剩 ", window.QuotaSummary);
            var details = window.DetailsText;
            Assert.Contains("订阅额度：", details);
            Assert.Contains("重置 ", details);
            Assert.DoesNotContain("额度不可用", details);
            Assert.True(window.ContextSummary.StartsWith("上下文 "), "真实会话应显示上下文状态。");
        }
        finally
        {
            window.Hide();
            window.DisposeResources();
        }
    }

    [Test]
    public static async Task RealPiConversationThroughWindowStreamsReplyAndSettles()
    {
        if (Environment.GetEnvironmentVariable("MYFIGMA_RUN_REAL_PI") != "1")
        {
            return;
        }
        using var workspace = new TestWorkspace();
        var options = RealOptions(workspace);
        await using var pi = new PiRpcClient(options.ResolvePiLaunch());
        using var bridge = new FigwrightClient(options.BridgeUrl);
        using var foreground = new FakeForegroundMonitor();
        using var hotkeys = new FakeHotkeyService();
        var window = new MainWindow(options, pi, bridge, foreground, hotkeys);
        try
        {
            await window.InitializeAsync();
            window.DraftText = "请只回复：OK";
            var watch = Stopwatch.StartNew();
            Assert.True(await window.SendAsync(), $"真实发送应被接受：{window.NotificationText}");
            await Wait.UntilAsync(() => !window.IsBusy && window.Messages.Any(m => m.Role == "assistant" && !m.IsStreaming), "真实模型回复应流式完成", 120000);
            var assistant = window.Messages.Last(m => m.Role == "assistant");
            Console.WriteLine($"  real reply ({watch.ElapsedMilliseconds}ms): {assistant.Text}");
            Assert.True(assistant.Text.Length > 0, "真实回复应有可见文本。");
            Assert.False(assistant.IsError, $"真实回复不应报错：{window.NotificationText}");
            Assert.True(window.DetailsText.Contains("Token："), "真实会话应有 Token 统计。");
        }
        finally
        {
            window.Hide();
            window.DisposeResources();
        }
    }


    [Test]
    public static async Task RealPiReceivesPastedPngReferenceThroughWindow()
    {
        if (Environment.GetEnvironmentVariable("MYFIGMA_RUN_REAL_PI") != "1")
        {
            return;
        }
        using var workspace = new TestWorkspace();
        var options = RealOptions(workspace);
        await using var pi = new PiRpcClient(options.ResolvePiLaunch());
        using var bridge = new FigwrightClient(options.BridgeUrl);
        using var foreground = new FakeForegroundMonitor();
        using var hotkeys = new FakeHotkeyService();
        var window = new MainWindow(options, pi, bridge, foreground, hotkeys);
        try
        {
            await window.InitializeAsync();
            SystemClipboard.WritePng(ImageAttachment.FromPng(TestFixtures.Png, "参考图"));
            Assert.True(await window.PasteFromClipboardAsync(), "真实 Windows 剪贴板应可粘贴参考 PNG。");
            Assert.Equal(1, window.PendingAttachments.Count);
            Assert.Equal(0, window.Messages.Count, "粘贴参考图后尚未发送。");
            window.DraftText = "请只回答这张参考图的像素宽高，以及左半和右半各是什么颜色。回答格式：宽x高；左半=颜色；右半=颜色。";
            Assert.True(await window.SendAsync(), $"真实发送参考图应被接受：{window.NotificationText}");
            await Wait.UntilAsync(() => !window.IsBusy && window.Messages.Any(m => m.Role == "assistant" && !m.IsStreaming), "真实模型应回答参考图问题", 120000);
            // Verify the real Pi session actually carries the image block in its user message context.
            var history = await pi.RequestAsync("get_messages");
            Assert.True(history.Success, $"应能读取真实 Pi 会话消息：{history.Error}");
            var userMessages = history.Data?.GetProperty("messages").EnumerateArray()
                .Where(m => m.TryGetProperty("role", out var r) && r.GetString() == "user").ToList() ?? [];
            Assert.True(userMessages.Count > 0, "真实 Pi 会话应有刚发送的用户消息。");
            var content = userMessages[^1].GetProperty("content");
            Assert.Equal(System.Text.Json.JsonValueKind.Array, content.ValueKind, "带参考图的 Pi 用户消息内容应为内容块数组。");
            var imageBlock = content.EnumerateArray().FirstOrDefault(b =>
                b.TryGetProperty("type", out var t) && t.GetString() == "image" &&
                b.TryGetProperty("data", out var d) && d.ValueKind == System.Text.Json.JsonValueKind.String && d.GetString()!.Length > 0);
            Assert.True(imageBlock.ValueKind == System.Text.Json.JsonValueKind.Object, "真实 Pi 会话的用户消息应包含非空图片内容块，证明参考图已进入模型上下文。");
            Console.WriteLine($"  real pi context has image block mime={imageBlock.GetProperty("mimeType").GetString()} bytes(base64)={imageBlock.GetProperty("data").GetString()!.Length}");
            var assistant = window.Messages.Last(m => m.Role == "assistant");
            Console.WriteLine($"  real image reply: {assistant.Text}");
            Assert.True(assistant.Text.Length > 0, "真实模型收到参考图后应有可见回复。");
        }
        finally
        {
            window.Hide();
            window.DisposeResources();
        }
    }

    [Test]
    public static async Task LocalFigwrightPingShowsInstalledCompatibilityWithoutWriting()
    {
        if (Environment.GetEnvironmentVariable("MYFIGMA_RUN_REAL_PI") != "1")
        {
            return;
        }
        using var client = new FigwrightClient("http://127.0.0.1:3055");
        var target = await client.GetCurrentTargetAsync();
        Console.WriteLine($"  local bridge target ok={target.Ok} error={target.Error}");
        if (!target.Ok)
        {
            Assert.True(!string.IsNullOrWhiteSpace(target.Error));
        }
        else
        {
            Console.WriteLine($"  local bridge target file={target.Target?.FileName} page={target.Target?.PageName} plugin={target.Target?.PluginVersion}");
        }
    }
}
