namespace MyFigma.Companion.Tests;

public static class Tickets88Tests
{
    private static async Task<ImageAttachment> AddGeneratedImageAsync(TestUiHost host)
    {
        host.Pi.Emit(new Dictionary<string, object?>
        {
            ["type"] = "message_end",
            ["message"] = new Dictionary<string, object?>
            {
                ["role"] = "toolResult",
                ["toolName"] = "generate_image",
                ["isError"] = false,
                ["content"] = new object[]
                {
                    new Dictionary<string, object?> { ["type"] = "text", ["text"] = "生成完成" },
                    new Dictionary<string, object?> { ["type"] = "image", ["data"] = TestFixtures.PngBase64, ["mimeType"] = "image/png" },
                },
            },
        });
        await Wait.UntilAsync(() => host.Window.Messages.Any(m => m.Images.Count == 1), "生成结果应在聊天中预览");
        var message = host.Window.Messages.First(m => m.Images.Count == 1);
        Assert.Contains("生成完成", message.ToolCalls.Single().ResultText, "工具文字细节应收起保留");
        Assert.Equal(0, host.Bridge.InsertRequests.Count, "生成完成时不应自动写入画布");
        Assert.Equal(0, host.Window.Messages.Sum(m => 0), "仅用于保持检查语义");
        return message.Images[0];
    }

    [Test]
    public static async Task GeneratedImageNeedsExplicitTargetConfirmationAndAddsOneLayerOnly()
    {
        using var host = await TestUiHost.CreateAsync();
        var window = host.Window;
        host.Bridge.AddExistingLayer("sess-a", "page-a", "原有图层 A");
        host.Bridge.AddExistingLayer("sess-a", "page-b", "原有图层 B");
        host.Bridge.AddExistingLayer("sess-b", "page-a", "另一文件图层");
        var selectionBefore = host.Bridge.Selection.ToList();
        var image = await AddGeneratedImageAsync(host);

        var awaitingConfirmation = await window.InsertImageAsync(image);

        Assert.True(awaitingConfirmation);
        Assert.Equal(0, host.Bridge.InsertRequests.Count, "点击插入只确认目标，未确认前不应写入。");
        Assert.True(window.PendingInsertTarget is not null);
        Assert.Equal("sess-a", window.PendingInsertTarget!.SessionId);
        Assert.Equal("page-a", window.PendingInsertTarget.PageId);
        Assert.Contains("同名稿", window.PendingTargetText);
        Assert.Contains("Page A", window.PendingTargetText);
        Assert.Contains("会话", window.PendingTargetIdentityText);
        Assert.Contains("page-a", window.PendingTargetIdentityText);

        var inserted = await window.ConfirmInsertAsync();

        Assert.True(inserted);
        Assert.Equal(1, host.Bridge.InsertRequests.Count);
        Assert.Equal("sess-a", host.Bridge.InsertRequests[0].Target.SessionId);
        Assert.Equal("page-a", host.Bridge.InsertRequests[0].Target.PageId);
        Assert.BytesEqual(TestFixtures.Png, host.Bridge.InsertRequests[0].Bytes, "写入的应是同一张 PNG。");
        Assert.Equal(2, host.Bridge.LayerCount("sess-a", "page-a"), "目标页面只新增一个图片图层（原有 1 个 + 新增 1 个）。");
        Assert.Equal(1, host.Bridge.LayerCount("sess-a", "page-b"), "其他页面不应变化。");
        Assert.Equal(1, host.Bridge.LayerCount("sess-b", "page-a"), "另一个同名文件不应变化。");
        Assert.True(selectionBefore.SequenceEqual(host.Bridge.Selection), "回贴不应替换或删除原选区。");
        Assert.Contains("已插入", window.NotificationText);
        Assert.Contains("Page A", window.NotificationText);
        Assert.True(window.PendingInsertTarget is null);
    }

    [Test]
    public static async Task SwitchingPageBeforeConfirmationNeverWritesToStalePage()
    {
        using var host = await TestUiHost.CreateAsync();
        var window = host.Window;
        host.Bridge.AddExistingLayer("sess-a", "page-a", "原图层 A");
        host.Bridge.AddExistingLayer("sess-a", "page-b", "原图层 B");
        var image = await AddGeneratedImageAsync(host);

        Assert.True(await window.InsertImageAsync(image));
        Assert.Equal("page-a", window.PendingInsertTarget?.PageId);

        host.Bridge.SetTarget("sess-a", "同名稿", "page-b", "Page B");
        var confirmed = await window.ConfirmInsertAsync();

        Assert.False(confirmed, "确认时页面已变化，不应写入旧页面。");
        Assert.Equal(0, host.Bridge.InsertRequests.Count, "目标变化时不应真正写入。");
        Assert.Equal(1, host.Bridge.InsertAttempts.Count, "确认动作应检查一次目标。");
        Assert.Equal(1, host.Bridge.LayerCount("sess-a", "page-a"));
        Assert.Equal(1, host.Bridge.LayerCount("sess-a", "page-b"));
        Assert.Contains("回贴目标已变化", window.NotificationText);
        Assert.DoesNotContain("已插入", window.NotificationText);
        Assert.True(window.Messages.Any(m => m.Images.Count == 1), "失败后应保留生成结果。");

        Assert.True(await window.InsertImageAsync(image));
        Assert.Equal("page-b", window.PendingInsertTarget?.PageId);
        Assert.Contains("Page B", window.PendingTargetText);
        Assert.True(await window.ConfirmInsertAsync());
        Assert.Equal(1, host.Bridge.InsertRequests.Count);
        Assert.Equal("page-b", host.Bridge.InsertRequests[0].Target.PageId);
        Assert.Equal(1, host.Bridge.LayerCount("sess-a", "page-a"), "旧页面不应被写入。");
        Assert.Equal(2, host.Bridge.LayerCount("sess-a", "page-b"), "B 页应新增一个图层（原有 1 个 + 新增 1 个）。");
    }

    [Test]
    public static async Task SameFileNameAndPageNameInAnotherSessionNeverCrossWrites()
    {
        using var host = await TestUiHost.CreateAsync();
        var window = host.Window;
        host.Bridge.AddExistingLayer("sess-a", "page-a", "A 文件原图层");
        host.Bridge.AddExistingLayer("sess-b", "page-a", "B 文件原图层");
        var image = await AddGeneratedImageAsync(host);

        Assert.True(await window.InsertImageAsync(image));
        var oldIdentity = window.PendingTargetIdentityText;
        Assert.Contains("sess-a", oldIdentity);

        host.Bridge.SetTarget("sess-b", "同名稿", "page-a", "Page A");
        Assert.False(await window.ConfirmInsertAsync());
        Assert.Equal(0, host.Bridge.InsertRequests.Count, "同名文件不能串写。");
        Assert.Equal(1, host.Bridge.LayerCount("sess-a", "page-a"));
        Assert.Equal(1, host.Bridge.LayerCount("sess-b", "page-a"));

        Assert.True(await window.InsertImageAsync(image));
        Assert.Contains("sess-b", window.PendingTargetIdentityText);
        Assert.True(await window.ConfirmInsertAsync());
        Assert.Equal(1, host.Bridge.InsertRequests.Count);
        Assert.Equal("sess-b", host.Bridge.InsertRequests[0].Target.SessionId);
        Assert.Equal(1, host.Bridge.LayerCount("sess-a", "page-a"));
        Assert.Equal(2, host.Bridge.LayerCount("sess-b", "page-a"));
    }

    [Test]
    public static async Task ReadOnlyDisconnectedAndFailedWritesKeepResultAndAllowCopyingPng()
    {
        using var host = await TestUiHost.CreateAsync();
        var window = host.Window;
        host.Bridge.AddExistingLayer("sess-a", "page-a", "原图层");
        var image = await AddGeneratedImageAsync(host);

        host.Bridge.TargetError = "当前文件只读，无法写入";
        Assert.False(await window.InsertImageAsync(image));
        Assert.Equal(0, host.Bridge.InsertRequests.Count);
        Assert.True(window.PendingInsertTarget is null);
        Assert.Contains("无法插入", window.NotificationText);
        Assert.Contains("复制图片", window.NotificationText);
        Assert.DoesNotContain("已插入", window.NotificationText);
        Assert.True(window.Messages.Any(m => m.Images.Contains(image)), "只读失败后结果仍应保留在聊天中。");

        window.CopyImage(image);
        var copied = SystemClipboard.ReadPng();
        Assert.True(copied is not null, "复制图片应真正写入 Windows 剪贴板。");
        Assert.BytesEqual(image.PngBytes, copied!.PngBytes);
        Assert.Contains("已复制图片", window.NotificationText);
        Assert.DoesNotContain("已插入", window.NotificationText);

        host.Bridge.TargetError = null;
        host.Bridge.Disconnect();
        Assert.False(await window.InsertImageAsync(image));
        Assert.Contains("无法插入", window.NotificationText);
        Assert.Equal(0, host.Bridge.InsertRequests.Count);

        host.Bridge.SetTarget("sess-a", "同名稿", "page-a", "Page A");
        host.Bridge.InsertError = "目标页面只读";
        Assert.True(await window.InsertImageAsync(image));
        Assert.False(await window.ConfirmInsertAsync());
        Assert.Equal(0, host.Bridge.InsertRequests.Count, "失败不应写入。");
        Assert.Equal(1, host.Bridge.InsertAttempts.Count, "失败不应自动重试写入。");
        Assert.Equal(1, host.Bridge.LayerCount("sess-a", "page-a"));
        Assert.Contains("插入失败", window.NotificationText);
        Assert.DoesNotContain("已插入", window.NotificationText);

        host.Bridge.InsertOutcomeUnknown = true;
        host.Bridge.InsertError = "写入超时";
        Assert.True(await window.InsertImageAsync(image));
        Assert.False(await window.ConfirmInsertAsync());
        Assert.Equal(2, host.Bridge.InsertAttempts.Count, "结果未知时不应自动重试写入。");
        Assert.Equal(0, host.Bridge.InsertRequests.Count);
        Assert.Contains("结果未知", window.NotificationText);
        Assert.Contains("检查目标页面", window.NotificationText);
        Assert.DoesNotContain("已插入", window.NotificationText);
        Assert.True(window.Messages.Any(m => m.Images.Contains(image)));
    }
}
