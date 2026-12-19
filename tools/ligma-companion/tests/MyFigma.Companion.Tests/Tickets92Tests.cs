using System.Text.Json;

namespace MyFigma.Companion.Tests;

public static class Tickets92Tests
{
    private static string ReadyJson(
        string providerId,
        long capturedAtMs,
        params (string Kind, string Label, double Remaining, double Used, double? WindowMinutes)[] windows)
    {
        var resetsAt = DateTimeOffset.UtcNow.AddHours(3).ToUnixTimeSeconds();
        return JsonSerializer.Serialize(new Dictionary<string, object?>
        {
            ["v"] = 1,
            ["status"] = "ready",
            ["providerId"] = providerId,
            ["capturedAt"] = capturedAtMs,
            ["displayMode"] = "remaining",
            ["accountEmail"] = "private@example.com",
            ["accessToken"] = "must-not-leak",
            ["windows"] = windows.Select(w => new Dictionary<string, object?>
            {
                ["kind"] = w.Kind,
                ["label"] = w.Label,
                ["remainingPercent"] = w.Remaining,
                ["usedPercent"] = w.Used,
                ["displayPercent"] = w.Remaining,
                ["windowMinutes"] = w.WindowMinutes,
                ["resetsAt"] = resetsAt,
                ["resetCountdown"] = "3h",
            }).ToList(),
        });
    }

    [Test]
    public static async Task ReadyUsageShowsShortAndWeeklyInBarAndAllWindowsInDetails()
    {
        using var host = await TestUiHost.CreateAsync();
        var window = host.Window;
        Assert.Equal("额度不可用", window.QuotaSummary, "没有额度扩展事件时默认不可用。");
        var now = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds();
        host.Pi.EmitUsage(ReadyJson("openai-codex", now,
            ("hourly", "5h", 84, 16, 300),
            ("weekly", "1w", 37, 63, 10080),
            ("monthly", "1m", 80, 20, 43200)));

        await Wait.UntilAsync(() => window.QuotaSummary == "5 小时剩 84% · 7 天剩 37%", "额度事件应更新状态栏");

        Assert.DoesNotContain("30 天", window.QuotaSummary, "状态栏只简显短/周窗口。");
        var details = window.DetailsText;
        Assert.Contains("订阅额度：openai-codex", details);
        Assert.Contains("5 小时：剩 84%（已用 16%）", details);
        Assert.Contains("7 天：剩 37%（已用 63%）", details);
        Assert.Contains("30 天：剩 80%（已用 20%）", details);
        Assert.Contains("重置 ", details);
        Assert.DoesNotContain("private@example.com", details, "不应转发或显示账号邮箱。");
        Assert.DoesNotContain("must-not-leak", details, "不应转发或显示凭据字段。");
        Assert.DoesNotContain("private@example.com", window.NotificationText);
    }

    [Test]
    public static async Task UnavailableUsageStillAllowsChat()
    {
        using var host = await TestUiHost.CreateAsync();
        var window = host.Window;
        var now = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds();
        host.Pi.EmitUsage(ReadyJson("openai-codex", now, ("hourly", "5h", 84, 16, 300)));
        await Wait.UntilAsync(() => window.QuotaSummary != "额度不可用", "先显示一份额度");
        host.Pi.EmitUsage("{\"v\":1,\"status\":\"unavailable\"}");

        await Wait.UntilAsync(() => window.QuotaSummary == "额度不可用", "不可用事件应清除额度");
        Assert.Contains("额度不可用", window.DetailsText);
        window.DraftText = "没有额度也能聊天";
        Assert.True(await window.SendAsync(), "额度不可用不应影响图文对话。");
        Assert.Equal(1, host.Pi.PromptCount);
    }

    [Test]
    public static async Task SwitchingModelClearsOldQuotaAndIgnoresStaleEvent()
    {
        using var host = await TestUiHost.CreateAsync();
        var window = host.Window;
        var oldTime = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds() - 10000;
        host.Pi.EmitUsage(ReadyJson("openai-codex", oldTime, ("hourly", "5h", 84, 16, 300), ("weekly", "1w", 37, 63, 10080)));
        await Wait.UntilAsync(() => window.QuotaSummary.Contains("84%"), "先显示旧模型额度");

        Assert.True(await window.OpenModelPickerAsync());
        Assert.True(await window.SelectModelAsync("q", "model-b"));

        Assert.Equal("额度不可用", window.QuotaSummary, "切换模型时应立即清除旧模型额度。");
        Assert.DoesNotContain("84%", window.DetailsText);
        Assert.DoesNotContain("37%", window.DetailsText);

        var switchTime = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds();
        host.Pi.EmitUsage(ReadyJson("stale-provider", switchTime - 5000, ("hourly", "5h", 99, 1, 300)));
        await Task.Delay(30);
        Assert.Equal("额度不可用", window.QuotaSummary, "旧模型的迟到事件不应覆盖。");
        Assert.DoesNotContain("99%", window.DetailsText);

        host.Pi.EmitUsage(ReadyJson("q", DateTimeOffset.UtcNow.ToUnixTimeMilliseconds(), ("hourly", "5h", 50, 50, 300), ("weekly", "1w", 20, 80, 10080)));
        await Wait.UntilAsync(() => window.QuotaSummary == "5 小时剩 50% · 7 天剩 20%", "新模型额度应显示");
        Assert.DoesNotContain("84%", window.DetailsText);
        Assert.DoesNotContain("37%", window.DetailsText);

        host.Pi.EmitUsage("{\"v\":1,\"status\":\"unavailable\"}");
        await Wait.UntilAsync(() => window.QuotaSummary == "额度不可用", "扩展不可用事件应清除");
    }

    [Test]
    public static void UsageParserIgnoresUnknownShapeAndKeepsOnlyDisplayFields()
    {
        var now = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds();
        var json = ReadyJson("p", now, ("hourly", "5h", 42, 58, 300));
        Assert.True(SubscriptionUsageParser.TryParse(json, out var usage));
        Assert.True(usage.Available);
        Assert.Equal("5 小时剩 42%", usage.Summary);
        var serialized = JsonSerializer.Serialize(usage);
        Assert.DoesNotContain("private@example.com", serialized);
        Assert.DoesNotContain("must-not-leak", serialized);
        Assert.False(SubscriptionUsageParser.TryParse("not-json", out _));
        Assert.False(SubscriptionUsageParser.TryParse("{\"v\":2,\"status\":\"ready\",\"windows\":[]}", out _));
        Assert.True(SubscriptionUsageParser.TryParse("{\"v\":1,\"status\":\"unavailable\"}", out var unavailable));
        Assert.False(unavailable.Available);
        Assert.Equal("额度不可用", unavailable.Summary);
    }
}
