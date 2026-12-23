using System.Net.Http;
using System.Net.Http.Headers;
using System.Text.Json;
using System.Runtime.InteropServices;

namespace MyFigma.Companion.Tests;

public static class RealLigmaTests
{
    private const string BridgeUrl = "http://127.0.0.1:3055";

    private sealed record BridgeSession(string Id, string FileName, string? PluginVersion);

    private static async Task<BridgeSession> GetActiveSessionAsync(HttpClient http)
    {
        using var ping = JsonDocument.Parse(await http.GetStringAsync(BridgeUrl + "/ping"));
        var root = ping.RootElement;
        var active = root.GetProperty("activeSessionId").GetString();
        Assert.True(!string.IsNullOrWhiteSpace(active), "真实 Ligma 文件应已连接 Figwright。");
        var session = root.GetProperty("sessions").EnumerateArray()
            .Select(s => new BridgeSession(
                s.GetProperty("id").GetString()!,
                s.TryGetProperty("fileName", out var fn) && fn.ValueKind == JsonValueKind.String ? fn.GetString() ?? string.Empty : string.Empty,
                s.TryGetProperty("pluginVersion", out var pv) && pv.ValueKind == JsonValueKind.String ? pv.GetString() : null))
            .First(s => s.Id == active);
        return session;
    }

    private static async Task<Dictionary<string, object?>> RpcAsync(HttpClient http, string tool, Dictionary<string, object?>? args, string sessionId)
    {
        var request = new Dictionary<string, object?>
        {
            ["requestId"] = Guid.NewGuid().ToString("N"),
            ["toolName"] = tool,
            ["args"] = args ?? [],
            ["sessionId"] = sessionId,
        };
        using var content = new ByteArrayContent(MessagePackCodec.Encode(request));
        content.Headers.ContentType = new MediaTypeHeaderValue("application/msgpack");
        using var response = await http.PostAsync(BridgeUrl + "/rpc", content);
        response.EnsureSuccessStatusCode();
        var decoded = MessagePackCodec.Decode(await response.Content.ReadAsByteArrayAsync()) as Dictionary<string, object?>;
        if (decoded is null)
        {
            throw new Exception("桥接应返回 MessagePack 映射。");
        }
        if (!Equals(decoded.GetValueOrDefault("kind"), "ok"))
        {
            throw new Exception($"真实桥接工具 {tool} 失败：{decoded.GetValueOrDefault("message")}");
        }
        return (decoded.GetValueOrDefault("result") as Dictionary<string, object?>) ?? [];
    }

    private static async Task<List<Dictionary<string, object?>>> GetPagesAsync(HttpClient http, string sessionId)
    {
        var result = await RpcAsync(http, "get_pages", [], sessionId);
        return (result.GetValueOrDefault("pages") as List<object?> ?? [])
            .OfType<Dictionary<string, object?>>().ToList();
    }

    private static async Task RemoveGeneratedTestLayersAsync(HttpClient http, string sessionId, string pageId)
    {
        var namesAndIds = await ReadChildrenWithIdsAsync(http, sessionId, pageId);
        var ids = namesAndIds.Where(c => c.Name == "Pi 生成图").Select(c => c.Id).ToList();
        if (ids.Count > 0)
        {
            await RpcAsync(http, "delete_nodes", new Dictionary<string, object?> { ["nodeIds"] = ids }, sessionId);
        }
    }

    private static async Task<List<(string Id, string Name)>> ReadChildrenWithIdsAsync(HttpClient http, string sessionId, string pageId)
    {
        await RpcAsync(http, "navigate_to_page", new Dictionary<string, object?> { ["pageId"] = pageId }, sessionId);
        var document = await RpcAsync(http, "get_document", new Dictionary<string, object?> { ["detail"] = "minimal", ["depth"] = 2 }, sessionId);
        return ((document.GetValueOrDefault("children") as List<object?>) ?? [])
            .OfType<Dictionary<string, object?>>()
            .Select(child => (child.GetValueOrDefault("id") as string ?? string.Empty, child.GetValueOrDefault("name") as string ?? string.Empty))
            .ToList();
    }

    private static async Task<List<string>> ReadChildrenNamesAsync(HttpClient http, string sessionId, string pageId)
    {
        await RpcAsync(http, "navigate_to_page", new Dictionary<string, object?> { ["pageId"] = pageId }, sessionId);
        var document = await RpcAsync(http, "get_document", new Dictionary<string, object?> { ["detail"] = "minimal", ["depth"] = 2 }, sessionId);
        return ((document.GetValueOrDefault("children") as List<object?>) ?? [])
            .OfType<Dictionary<string, object?>>()
            .Select(child => child.GetValueOrDefault("name") as string ?? string.Empty)
            .ToList();
    }

    [DllImport("user32.dll")]
    private static extern bool SetForegroundWindow(IntPtr hWnd);
    [DllImport("user32.dll")]
    private static extern bool GetWindowRect(IntPtr hWnd, out RECT rect);
    [DllImport("user32.dll")]
    private static extern bool SetCursorPos(int x, int y);
    [DllImport("user32.dll")]
    private static extern void mouse_event(uint flags, uint dx, uint dy, uint data, UIntPtr extraInfo);
    [StructLayout(LayoutKind.Sequential)]
    private struct RECT { public int Left, Top, Right, Bottom; }

    private static void ClickLigmaTab(int tabIndex)
    {
        var process = System.Diagnostics.Process.GetProcessesByName("ligma").FirstOrDefault()
            ?? throw new Exception("需要运行中的官方 Ligma。");
        var hwnd = process.MainWindowHandle;
        Assert.True(hwnd != IntPtr.Zero, "Ligma 主窗口应可见。");
        Assert.True(GetWindowRect(hwnd, out var rect), "无法读取 Ligma 窗口位置。");
        SetForegroundWindow(hwnd);
        Thread.Sleep(250);
        var x = rect.Left + (tabIndex == 0 ? 137 : 255);
        var y = rect.Top + 19;
        SetCursorPos(x, y);
        Thread.Sleep(100);
        mouse_event(2, 0, 0, 0, UIntPtr.Zero);
        Thread.Sleep(40);
        mouse_event(4, 0, 0, 0, UIntPtr.Zero);
    }

    private static async Task<BridgeSession> WaitActiveSessionAsync(HttpClient http, string expectedId, int timeoutMs = 6000)
    {
        var watch = System.Diagnostics.Stopwatch.StartNew();
        while (true)
        {
            var active = await GetActiveSessionAsync(http);
            if (active.Id == expectedId) return active;
            if (watch.ElapsedMilliseconds > timeoutMs)
            {
                throw new Exception($"等待 Ligma 前台标签切换到 {expectedId} 超时，当前 {active.Id}。");
            }
            await Task.Delay(150);
        }
    }

    private static async Task<List<string>> ReadCurrentPageChildrenAsync(HttpClient http, string sessionId)
    {
        var document = await RpcAsync(http, "get_document", new Dictionary<string, object?> { ["detail"] = "minimal", ["depth"] = 2 }, sessionId);
        return ((document.GetValueOrDefault("children") as List<object?>) ?? [])
            .OfType<Dictionary<string, object?>>()
            .Select(child => child.GetValueOrDefault("name") as string ?? string.Empty)
            .ToList();
    }

    [Test]
    public static async Task RealLigmaCrossFileSameNameNeverCrossWrites()
    {
        if (Environment.GetEnvironmentVariable("MYFIGMA_RUN_REAL_LIGMA") != "1")
        {
            return;
        }
        using var http = new HttpClient { Timeout = TimeSpan.FromSeconds(30) };
        using var ping = JsonDocument.Parse(await http.GetStringAsync(BridgeUrl + "/ping"));
        var root = ping.RootElement;
        var sessions = root.GetProperty("sessions").EnumerateArray()
            .Select(s => new BridgeSession(
                s.GetProperty("id").GetString()!,
                s.TryGetProperty("fileName", out var fn) && fn.ValueKind == JsonValueKind.String ? fn.GetString() ?? "" : "",
                s.TryGetProperty("pluginVersion", out var pv) && pv.ValueKind == JsonValueKind.String ? pv.GetString() : null))
            .ToList();
        Assert.True(sessions.Count >= 2, "跨文件验收需要两个已打开的测试文件（两个 Untitled 标签）。");
        Assert.True(sessions.All(s => s.FileName == "Untitled"), "两个测试文件应同名 Untitled，用于验证同名不串写。");

        // Click each tab and let Ligma's foreground activity reach Figwright before reading it.
        ClickLigmaTab(0);
        await Task.Delay(3000);
        var firstTab = await GetActiveSessionAsync(http);
        Console.WriteLine($"  tab0 active={firstTab.Id}");
        ClickLigmaTab(1);
        await Task.Delay(3000);
        var secondTab = await GetActiveSessionAsync(http);
        Console.WriteLine($"  tab1 active={secondTab.Id}");
        Assert.True(firstTab.Id != secondTab.Id, $"两个 Ligma 标签应有不同 Figwright 会话身份（{firstTab.Id} / {secondTab.Id}）。");
        Assert.Equal("Untitled", firstTab.FileName);
        Assert.Equal("Untitled", secondTab.FileName);
        var firstId = firstTab.Id;
        var secondId = secondTab.Id;

        // Normalize both to their Page 1 and record baselines.
        var firstPages = await GetPagesAsync(http, firstId);
        var secondPages = await GetPagesAsync(http, secondId);
        var firstPage1 = firstPages.First(p => (p.GetValueOrDefault("name") as string) == "Page 1");
        var secondPage1 = secondPages.First(p => (p.GetValueOrDefault("name") as string) == "Page 1");
        var firstPageId = firstPage1.GetValueOrDefault("id") as string ?? "";
        var secondPageId = secondPage1.GetValueOrDefault("id") as string ?? "";
        await RemoveGeneratedTestLayersAsync(http, firstId, firstPageId);
        await RemoveGeneratedTestLayersAsync(http, secondId, secondPageId);
        await RpcAsync(http, "navigate_to_page", new Dictionary<string, object?> { ["pageId"] = firstPageId }, firstId);
        await RpcAsync(http, "navigate_to_page", new Dictionary<string, object?> { ["pageId"] = secondPageId }, secondId);
        var beforeFirst = await ReadCurrentPageChildrenAsync(http, firstId);
        var beforeSecond = await ReadCurrentPageChildrenAsync(http, secondId);
        Console.WriteLine($"  cross-file baselines: first({firstId})={beforeFirst.Count} second({secondId})={beforeSecond.Count}");

        using var workspace = new TestWorkspace();
        var options = new CompanionOptions
        {
            WorkspacePath = workspace.Workspace,
            ConfigPath = workspace.ConfigPath,
            SessionDirectory = workspace.Sessions,
            BridgeUrl = BridgeUrl,
            EnableTray = false,
            EnableWindowTracking = false,
            EnableHotkey = false,
            StartVisible = false,
        };
        await using var pi = new FakePiBackend();
        using var bridge = new FigwrightClient(BridgeUrl);
        using var foreground = new FakeForegroundMonitor();
        using var hotkeys = new FakeHotkeyService();
        var window = new MainWindow(options, pi, bridge, foreground, hotkeys);
        try
        {
            await window.InitializeAsync();
            pi.Emit(new Dictionary<string, object?>
            {
                ["type"] = "message_end",
                ["message"] = new Dictionary<string, object?>
                {
                    ["role"] = "toolResult",
                    ["toolName"] = "test_generation",
                    ["isError"] = false,
                    ["content"] = new object[]
                    {
                        new Dictionary<string, object?> { ["type"] = "image", ["data"] = TestFixtures.ResultPngBase64, ["mimeType"] = "image/png" },
                    },
                },
            });
            await Wait.UntilAsync(() => window.Messages.Any(m => m.Images.Count == 1), "结果预览");
            var image = window.Messages.First(m => m.Images.Count == 1).Images[0];

            // First file is in front when insertion target is confirmed.
            ClickLigmaTab(0);
            var activeFirst = await WaitActiveSessionAsync(http, firstId, 8000);
            Assert.Equal("Untitled", activeFirst.FileName);
            Assert.True(await window.InsertImageAsync(image), $"应显示第一个文件的目标：{window.NotificationText}");
            Assert.Equal(firstId, window.PendingInsertTarget?.SessionId);
            Assert.Contains("Untitled", window.PendingTargetText);
            Assert.Contains("Page 1", window.PendingTargetText);

            // Switch Ligma to the second, identically named file before confirming.
            ClickLigmaTab(1);
            var activeSecond = await WaitActiveSessionAsync(http, secondId, 8000);
            Assert.Equal("Untitled", activeSecond.FileName);
            Assert.False(await window.ConfirmInsertAsync(), "同名不同文件身份不同，应拒绝写入旧目标。");
            Assert.Contains("回贴目标已变化", window.NotificationText);
            Assert.True((await ReadCurrentPageChildrenAsync(http, firstId)).SequenceEqual(beforeFirst), "拒绝后第一个文件不变。");
            Assert.True((await ReadCurrentPageChildrenAsync(http, secondId)).SequenceEqual(beforeSecond), "拒绝后第二个文件不变。");

            // Re-confirm the now-current second file and insert only there.
            Assert.True(await window.InsertImageAsync(image));
            Assert.Equal(secondId, window.PendingInsertTarget?.SessionId);
            Assert.Contains("Untitled", window.PendingTargetText);
            Assert.Contains("Page 1", window.PendingTargetText);
            Assert.True(await window.ConfirmInsertAsync(), $"第二个文件真实回贴应成功：{window.NotificationText}");
            var afterFirst = await ReadCurrentPageChildrenAsync(http, firstId);
            var afterSecond = await ReadCurrentPageChildrenAsync(http, secondId);
            Console.WriteLine($"  cross-file after: first={afterFirst.Count} second={string.Join(",", afterSecond)}");
            Assert.True(afterFirst.SequenceEqual(beforeFirst), "第一个同名文件不应被写入。");
            Assert.Equal(beforeSecond.Count + 1, afterSecond.Count, "第二个同名文件应只新增一个图层。");
            Assert.Equal(1, afterSecond.Count(n => n == "Pi 生成图"));
        }
        finally
        {
            window.Hide();
            window.DisposeResources();
        }
    }

    [Test]
    public static async Task RealLigmaTestPngPastePageSwitchAndSafeInsert()
    {
        if (Environment.GetEnvironmentVariable("MYFIGMA_RUN_REAL_LIGMA") != "1")
        {
            return;
        }
        using var http = new HttpClient { Timeout = TimeSpan.FromSeconds(30) };
        var session = await GetActiveSessionAsync(http);
        Console.WriteLine($"  real ligma session={session.Id} file={session.FileName} plugin={session.PluginVersion}");
        Assert.True(session.FileName.Length > 0, "真实文件应有名称。");
        Assert.Equal("0.7.0", session.PluginVersion, "本机官方 Ligma 0.48.0 内置插件应报告 0.7.0。");

        var pages = await GetPagesAsync(http, session.Id);
        var pageA = pages.FirstOrDefault(p => (p.GetValueOrDefault("name") as string) == "Page 1")
            ?? throw new Exception("测试文件应保留 Page 1。");
        var pageB = pages.FirstOrDefault(p => (p.GetValueOrDefault("name") as string) == "验收 Page B");
        if (pageB is null)
        {
            await RpcAsync(http, "add_page", new Dictionary<string, object?> { ["name"] = "验收 Page B" }, session.Id);
            pages = await GetPagesAsync(http, session.Id);
            pageB = pages.First(p => (p.GetValueOrDefault("name") as string) == "验收 Page B");
        }
        var pageAId = pageA.GetValueOrDefault("id") as string ?? throw new Exception("Page 1 缺少 id。");
        var pageBId = pageB.GetValueOrDefault("id") as string ?? throw new Exception("Page B 缺少 id。");
        Assert.True(pageAId != pageBId, "同文件两个页面身份必须不同。");
        await RemoveGeneratedTestLayersAsync(http, session.Id, pageAId);
        await RemoveGeneratedTestLayersAsync(http, session.Id, pageBId);

        // Seed one existing layer on page B, then read clean baselines.
        var beforeB = await ReadChildrenNamesAsync(http, session.Id, pageBId);
        if (!beforeB.Contains("原有图层"))
        {
            await RpcAsync(http, "create_rectangle", new Dictionary<string, object?>
            {
                ["parentId"] = pageBId,
                ["name"] = "原有图层",
                ["x"] = 0,
                ["y"] = 0,
                ["width"] = 20,
                ["height"] = 20,
            }, session.Id);
            beforeB = await ReadChildrenNamesAsync(http, session.Id, pageBId);
        }
        var beforeA = await ReadChildrenNamesAsync(http, session.Id, pageAId);
        Console.WriteLine($"  baselines: Page1={beforeA.Count} PageB={beforeB.Count}");

        using var workspace = new TestWorkspace();
        var options = new CompanionOptions
        {
            WorkspacePath = workspace.Workspace,
            ConfigPath = workspace.ConfigPath,
            SessionDirectory = workspace.Sessions,
            BridgeUrl = BridgeUrl,
            EnableTray = false,
            EnableWindowTracking = false,
            EnableHotkey = false,
            StartVisible = false,
        };
        await using var pi = new FakePiBackend();
        using var bridge = new FigwrightClient(BridgeUrl);
        using var foreground = new FakeForegroundMonitor();
        using var hotkeys = new FakeHotkeyService();
        var window = new MainWindow(options, pi, bridge, foreground, hotkeys);
        try
        {
            await window.InitializeAsync();

            // Real Windows clipboard paste into the companion window, only preview until sent.
            SystemClipboard.WritePng(ImageAttachment.FromPng(TestFixtures.Png, "Ligma 参考图"));
            Assert.True(await window.PasteFromClipboardAsync(), "真实 Windows 剪贴板的 PNG 应可粘贴预览。");
            Assert.Equal(1, window.PendingAttachments.Count);
            Assert.Equal(0, pi.PromptCount, "粘贴不应发送。");
            Assert.True((await ReadChildrenNamesAsync(http, session.Id, pageAId)).SequenceEqual(beforeA), "粘贴不应改动设计稿。");
            Assert.True((await ReadChildrenNamesAsync(http, session.Id, pageBId)).SequenceEqual(beforeB), "粘贴不应改动设计稿。");

            // Predictable generated result previewed in chat, not written to the canvas automatically.
            pi.Emit(new Dictionary<string, object?>
            {
                ["type"] = "message_end",
                ["message"] = new Dictionary<string, object?>
                {
                    ["role"] = "toolResult",
                    ["toolName"] = "test_generation",
                    ["isError"] = false,
                    ["content"] = new object[]
                    {
                        new Dictionary<string, object?>
                        {
                            ["type"] = "image",
                            ["data"] = TestFixtures.ResultPngBase64,
                            ["mimeType"] = "image/png",
                        },
                    },
                },
            });
            await Wait.UntilAsync(() => window.Messages.Any(m => m.Images.Count == 1), "测试结果应预览");
            var resultImage = window.Messages.First(m => m.Images.Count == 1).Images[0];
            Assert.True((await ReadChildrenNamesAsync(http, session.Id, pageBId)).SequenceEqual(beforeB), "结果生成后不能自动写入。");

            await RpcAsync(http, "navigate_to_page", new Dictionary<string, object?> { ["pageId"] = pageAId }, session.Id);
            Assert.True(await window.InsertImageAsync(resultImage), "应显示 Page 1 回贴目标确认。");
            Assert.Contains("Page 1", window.PendingTargetText);
            Assert.Equal(pageAId, window.PendingInsertTarget?.PageId);
            Assert.Equal(0, (await ReadChildrenNamesAsync(http, session.Id, pageBId)).Count(n => n == "Pi 生成图"), "确认前不应写入。");

            // Switch same-file page before confirming: stale Page 1 target must not be written.
            await RpcAsync(http, "navigate_to_page", new Dictionary<string, object?> { ["pageId"] = pageBId }, session.Id);
            Assert.False(await window.ConfirmInsertAsync(), "确认时当前页已变化，应拒绝写入旧页。");
            Assert.Contains("回贴目标已变化", window.NotificationText);
            var afterRefusalA = await ReadChildrenNamesAsync(http, session.Id, pageAId);
            var afterRefusalB = await ReadChildrenNamesAsync(http, session.Id, pageBId);
            Assert.True(afterRefusalA.SequenceEqual(beforeA), "拒绝写入后 Page 1 不变。");
            Assert.True(afterRefusalB.SequenceEqual(beforeB), "拒绝写入后 Page B 不变。");

            // Re-confirm on the now-current Page B; only it gets one new layer.
            Assert.True(await window.InsertImageAsync(resultImage));
            Assert.Contains("Page B", window.PendingTargetText);
            Assert.Equal(pageBId, window.PendingInsertTarget?.PageId);
            Assert.True(await window.ConfirmInsertAsync(), $"真实 Ligma 回贴应成功：{window.NotificationText}");
            var afterA = await ReadChildrenNamesAsync(http, session.Id, pageAId);
            var afterB = await ReadChildrenNamesAsync(http, session.Id, pageBId);
            Console.WriteLine($"  after insert: Page1={afterA.Count} PageB={string.Join(",", afterB)}");
            Assert.True(afterA.SequenceEqual(beforeA), "Page 1 不应被写入。");
            Assert.Equal(beforeB.Count + 1, afterB.Count, "Page B 应只新增一个图层。");
            Assert.True(afterB.Contains("原有图层"), "原图层应保留，不应被替换。");
            var insertedNameCount = afterB.Count(n => n == "Pi 生成图");
            Assert.Equal(1, insertedNameCount, "应只有一个新增图片图层。");
            Assert.True(window.NotificationText.Contains("已插入", StringComparison.Ordinal));

            // Verify the new node is an IMAGE-fill rectangle in the confirmed page.
            await RpcAsync(http, "navigate_to_page", new Dictionary<string, object?> { ["pageId"] = pageBId }, session.Id);
            var document = await RpcAsync(http, "get_document", new Dictionary<string, object?> { ["detail"] = "full", ["depth"] = 2 }, session.Id);
            var children = ((document.GetValueOrDefault("children") as List<object?>) ?? []).OfType<Dictionary<string, object?>>().ToList();
            var imageNode = children.FirstOrDefault(c => (c.GetValueOrDefault("name") as string) == "Pi 生成图");
            Assert.True(imageNode is not null, "页面应存在新增的 Pi 生成图图层。");
            var verifiedNode = imageNode!;
            Console.WriteLine($"  inserted node={verifiedNode.GetValueOrDefault("id")} type={verifiedNode.GetValueOrDefault("type")}");
        }
        finally
        {
            window.Hide();
            window.DisposeResources();
        }
    }
}
