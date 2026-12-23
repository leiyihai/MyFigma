using System.Collections.ObjectModel;
using System.Globalization;

namespace MyFigma.Companion;

public sealed class ChatEntry
{
    public required string Role { get; init; }
    public required string Header { get; init; }
    public string Text { get; set; } = string.Empty;
    public bool IsStreaming { get; set; }
    public bool IsError { get; set; }
    public bool CanInsertImages { get; init; }
    public string? ToolName { get; set; }
    public ObservableCollection<ImageAttachment> Images { get; } = [];
    public ObservableCollection<ToolCallView> ToolCalls { get; } = [];
}

public sealed class ToolCallView
{
    public required string Id { get; init; }
    public required string Name { get; init; }
    public string ArgumentsJson { get; set; } = string.Empty;
    public string Status { get; set; } = "准备执行";
    public string ResultText { get; set; } = string.Empty;
    public bool IsError { get; set; }
}

public sealed record ModelOption(string Provider, string Id, string Name, double? ContextWindow)
{
    public string DisplayId => string.IsNullOrWhiteSpace(Id) ? Provider : Id;
    public string DisplayLabel => $"{DisplayId} · {Provider}";
}

public static class UiFormat
{
    public static string ContextWindow(double? tokens)
    {
        if (tokens is not > 0 || !double.IsFinite(tokens.Value))
        {
            return "—";
        }
        if (tokens.Value >= 1_000_000)
        {
            var millions = tokens.Value / 1_000_000d;
            return millions.ToString("0.#", CultureInfo.InvariantCulture) + "M";
        }
        if (tokens.Value >= 1000)
        {
            var thousands = tokens.Value / 1000d;
            return thousands.ToString("0.#", CultureInfo.InvariantCulture) + "k";
        }
        return Math.Round(tokens.Value).ToString(CultureInfo.InvariantCulture);
    }

    public static string ContextSummary(double? percent, double? windowTokens)
    {
        if (percent is null || !double.IsFinite(percent.Value) || windowTokens is not > 0)
        {
            return "上下文 —";
        }
        return $"上下文 {SubscriptionUsage.FormatPercent(percent.Value)}% / {ContextWindow(windowTokens)}";
    }
}
