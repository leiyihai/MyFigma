using System.Text.Json;

namespace MyFigma.Companion.Tests;

public static class Tickets91Tests
{
    [Test]
    public static async Task StatusBarAndDetailsShowKnownModelSessionAndUsageFacts()
    {
        using var host = await TestUiHost.CreateAsync(initialize: false);
        host.Pi.Messages.Add(TestFixtures.Json(new Dictionary<string, object?>
        {
            ["role"] = "assistant",
            ["content"] = new object[] { new Dictionary<string, object?> { ["type"] = "text", ["text"] = "回复" } },
            ["usage"] = new Dictionary<string, object?>
            {
                ["input"] = 100,
                ["output"] = 0,
                ["cacheRead"] = 300,
                ["cacheWrite"] = 50,
            },
        }));
        host.Pi.StatsOverride = TestFixtures.Json(new Dictionary<string, object?>
        {
            ["tokens"] = new Dictionary<string, object?>
            {
                ["input"] = 1000,
                ["output"] = 200,
                ["cacheRead"] = 300,
                ["cacheWrite"] = 50,
            },
            ["cost"] = 0.0123,
            ["contextUsage"] = new Dictionary<string, object?>
            {
                ["tokens"] = 48500,
                ["contextWindow"] = 500000,
                ["percent"] = 9.7,
            },
        });
        await host.Window.InitializeAsync();
        var window = host.Window;

        Assert.Equal("model-a", window.ModelLabel);
        Assert.Equal("high", window.ThinkingLabel);
        Assert.Equal("上下文 9.7% / 500k", window.ContextSummary);
        window.ToggleDetails();
        Assert.True(window.IsDetailsOpen);
        var details = window.DetailsText;
        Assert.Contains(host.Workspace.Workspace, details);
        Assert.Contains("Git 分支：设计分支", details);
        Assert.Contains("会话：设计会话", details);
        Assert.Contains("输入 1000", details);
        Assert.Contains("输出 200", details);
        Assert.Contains("缓存读 300", details);
        Assert.Contains("写 50", details);
        Assert.Contains("缓存命中率：66.7%", details);
        Assert.Contains("估算费用：$0.0123", details);
        Assert.Contains("额度不可用", details);
        Assert.Contains("快捷键：Alt+Q", details);
    }

    [Test]
    public static async Task UnknownStatusValuesAreShownAsUnavailableInsteadOfZero()
    {
        using var host = await TestUiHost.CreateAsync(initialize: false);
        host.Pi.StatsOverride = TestFixtures.Json(new Dictionary<string, object?>());
        await host.Window.InitializeAsync();
        var window = host.Window;

        Assert.Equal("上下文 —", window.ContextSummary);
        Assert.Equal("额度不可用", window.QuotaSummary);
        var details = window.DetailsText;
        Assert.Contains("Token：—", details);
        Assert.Contains("缓存命中率：暂无", details);
        Assert.Contains("估算费用：—", details);
        Assert.DoesNotContain("估算费用：$0", details);
        Assert.DoesNotContain("缓存命中率：0", details);
    }

    [Test]
    public static async Task ModelPickerSearchesSwitchesIdleOnlyAndKeepsDraftAndAttachments()
    {
        using var host = await TestUiHost.CreateAsync();
        var window = host.Window;
        SystemClipboard.WritePng(ImageAttachment.FromPng(TestFixtures.Png));
        Assert.True(await window.PasteFromClipboardAsync());
        window.DraftText = "切换前的未发送消息";

        Assert.True(await window.OpenModelPickerAsync());
        Assert.True(window.IsModelPickerOpen);
        Assert.Equal(2, window.FilteredModels.Count);
        await window.SearchModelsAsync("模型 B");
        Assert.Equal(1, window.FilteredModels.Count);
        Assert.Equal("model-b", window.FilteredModels[0].Id);
        await window.SearchModelsAsync("q");
        Assert.Equal(1, window.FilteredModels.Count);
        await window.SearchModelsAsync(string.Empty);

        Assert.True(await window.SelectModelAsync("q", "model-b"));

        Assert.Equal("model-b", window.ModelLabel);
        Assert.Equal("low", window.ThinkingLabel, "切换模型后应显示该模型实际选中的推理档位。");
        Assert.True(window.AvailableThinkingLevels.SequenceEqual(new[] { "low", "high" }));
        Assert.Equal("切换前的未发送消息", window.DraftText, "切换模型不应丢失草稿。");
        Assert.Equal(1, window.PendingAttachments.Count, "切换模型不应丢失未发送附件。");
        Assert.Equal(1, host.Pi.RequestsOf("set_model").Count());

        Assert.True(await window.SelectThinkingLevelAsync("high"));
        Assert.Equal("high", window.ThinkingLabel);
        Assert.False(await window.SelectThinkingLevelAsync("max"), "不应允许未列出的推理档位。");
        Assert.Equal("high", window.ThinkingLabel);
        Assert.Contains("不支持", window.NotificationText);

        Assert.True(await window.SendAsync());
        Assert.Equal("model-b", host.Pi.LastPromptModel, "下一条消息应使用新模型。");
        Assert.Equal("high", host.Pi.LastPromptThinking, "下一条消息应使用所选推理档位。");
        Assert.Equal("切换前的未发送消息", host.Pi.LastPromptText);
    }

    [Test]
    public static async Task BusyTaskBlocksModelSwitchAndFailureKeepsCurrentSelection()
    {
        using var host = await TestUiHost.CreateAsync();
        var window = host.Window;
        window.DraftText = "运行中";
        Assert.True(await window.SendAsync());
        Assert.True(window.IsBusy);
        var setModelCount = host.Pi.RequestsOf("set_model").Count();
        SystemClipboard.WritePng(ImageAttachment.FromPng(TestFixtures.Png));
        Assert.True(await window.PasteFromClipboardAsync());
        window.DraftText = "忙碌期间的草稿";

        Assert.False(await window.OpenModelPickerAsync(), "忙碌时不应打开模型选择器。");
        Assert.False(window.IsModelPickerOpen);
        Assert.False(await window.SelectModelAsync("q", "model-b"), "忙碌时不应切换模型。");
        Assert.Equal("model-a", window.ModelLabel);
        Assert.Equal(setModelCount, host.Pi.RequestsOf("set_model").Count());
        Assert.Contains("任务运行中", window.NotificationText);
        Assert.Equal("忙碌期间的草稿", window.DraftText);
        Assert.Equal(1, window.PendingAttachments.Count);

        host.Pi.Emit(new Dictionary<string, object?> { ["type"] = "agent_settled", ["aborted"] = false });
        await Wait.UntilAsync(() => !window.IsBusy, "等待任务结束");
        host.Pi.FailSetModel = true;
        host.Pi.SetModelError = "Model not found: q/model-b";
        Assert.True(await window.OpenModelPickerAsync());
        Assert.False(await window.SelectModelAsync("q", "model-b"));
        Assert.Equal("model-a", window.ModelLabel, "切换失败应保留原模型。");
        Assert.Equal("high", window.ThinkingLabel);
        Assert.Contains("切换模型失败", window.NotificationText);
        Assert.Contains("Model not found", window.NotificationText);
        Assert.Equal("忙碌期间的草稿", window.DraftText);
        Assert.Equal(1, window.PendingAttachments.Count);
    }

    [Test]
    public static async Task ThinkingLevelChangesOnlyWithinSupportedLevelsAndKeepsModel()
    {
        using var host = await TestUiHost.CreateAsync();
        var window = host.Window;
        Assert.True(window.AvailableThinkingLevels.SequenceEqual(new[] { "off", "medium", "high" }));
        Assert.False(window.AvailableThinkingLevels.Contains("low"));

        Assert.True(await window.OpenModelPickerAsync());
        Assert.True(await window.SelectThinkingLevelAsync("medium"));
        Assert.Equal("medium", window.ThinkingLabel);
        Assert.Equal("model-a", window.ModelLabel);
        window.DraftText = "推理检查";
        Assert.True(await window.SendAsync());
        Assert.Equal("model-a", host.Pi.LastPromptModel);
        Assert.Equal("medium", host.Pi.LastPromptThinking);
    }
}
