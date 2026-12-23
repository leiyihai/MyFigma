namespace MyFigma.Companion.Tests;

public static class FigwrightClientTests
{
    [Test]
    public static async Task ClientConfirmsFileAndPageIdentityAndImportsIntoPinnedPage()
    {
        using var server = new FakeFigwrightHttpServer();
        using var client = new FigwrightClient(server.BaseUri.ToString());
        var target = await client.GetCurrentTargetAsync();
        Assert.True(target.Ok, target.Error);
        var identity = target.Target!;
        Assert.Equal("sess-a", identity.SessionId);
        Assert.Equal("同名稿", identity.FileName);
        Assert.Equal("page-a", identity.PageId);
        Assert.Equal("Page A", identity.PageName);
        Assert.Equal("0.7.0", identity.PluginVersion);
        var image = ImageAttachment.FromPng(TestFixtures.Png);

        var result = await client.InsertImageAsync(identity, image);

        Assert.True(result.Success, result.Error);
        Assert.False(result.OutcomeUnknown);
        Assert.Equal("fake-node-1", result.NodeId);
        Assert.Equal(1, server.Writes.Count);
        Assert.Equal("sess-a", server.Writes[0].SessionId);
        Assert.Equal("page-a", server.Writes[0].Args["parentId"], "写入必须钉在确认过的页面 ID。");
        Assert.Equal(TestFixtures.PngBase64, server.Writes[0].Args["data"]);
        Assert.True(server.RpcCalls.All(c => c.Tool is "list_files" or "get_selection" or "import_image"),
            "只应使用读取目标与导入图片的工具，不应删除或替换选区。");
        var writeCall = server.RpcCalls.Last(c => c.Tool == "import_image");
        Assert.Equal("sess-a", writeCall.SessionId);
    }

    [Test]
    public static async Task ClientRefusesStalePageOrFileBeforeImport()
    {
        using var server = new FakeFigwrightHttpServer();
        using var client = new FigwrightClient(server.BaseUri.ToString());
        var target = (await client.GetCurrentTargetAsync()).Target!;
        server.SetCurrentPage("sess-a", "page-b");

        var stalePage = await client.InsertImageAsync(target, ImageAttachment.FromPng(TestFixtures.Png));

        Assert.False(stalePage.Success, "确认后切页时不得向旧页写入。");
        Assert.Equal(0, server.Writes.Count);
        Assert.Contains("回贴目标已变化", stalePage.Error ?? string.Empty);

        server.SetTarget("sess-b", "同名稿", "page-a", "Page A");
        var staleFile = await client.InsertImageAsync(target, ImageAttachment.FromPng(TestFixtures.Png));
        Assert.False(staleFile.Success, "同名文件不同会话时不得串写。");
        Assert.Equal(0, server.Writes.Count);
        Assert.Contains("回贴目标已变化", staleFile.Error ?? string.Empty);
    }

    [Test]
    public static async Task ClientRejectsUnverifiedVersionsDisconnectedBridgeAndNetworkFailure()
    {
        using var server = new FakeFigwrightHttpServer();
        server.Sessions[0].PluginVersion = "0.6.0";
        using var client = new FigwrightClient(server.BaseUri.ToString());
        var version = await client.GetCurrentTargetAsync();
        Assert.False(version.Ok);
        Assert.Contains("不兼容", version.Error ?? string.Empty);
        Assert.True(server.RpcCalls.All(c => c.Tool == "list_files"), "版本不兼容时只允许查询文件/版本，不应读取页面或写入。");

        server.Sessions[0].PluginVersion = "0.7.0";
        server.ActiveSessionId = null;
        server.Sessions.Clear();
        var disconnected = await client.GetCurrentTargetAsync();
        Assert.False(disconnected.Ok);
        Assert.Contains("没有已连接", disconnected.Error ?? string.Empty);

        var unavailableUri = server.BaseUri.ToString();
        server.Dispose();
        using var offline = new FigwrightClient(unavailableUri);
        var offlineResult = await offline.GetCurrentTargetAsync();
        Assert.False(offlineResult.Ok);
        Assert.Contains("桥接不可用", offlineResult.Error ?? string.Empty);
    }

    [Test]
    public static async Task ClientReportsUnknownOutcomeWhenImportConnectionDropsAndDoesNotRetry()
    {
        using var server = new FakeFigwrightHttpServer { AbortImportConnection = true };
        using var client = new FigwrightClient(server.BaseUri.ToString());
        var target = (await client.GetCurrentTargetAsync()).Target!;

        var result = await client.InsertImageAsync(target, ImageAttachment.FromPng(TestFixtures.Png));

        Assert.False(result.Success);
        Assert.True(result.OutcomeUnknown, "写入连接中断应报告结果未知。");
        Assert.Contains("结果未知", result.Error ?? string.Empty);
        Assert.Equal(1, server.RpcCalls.Count(c => c.Tool == "import_image"), "结果未知时不应自动重试。");
    }
}
