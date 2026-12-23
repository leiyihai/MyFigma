using System.Globalization;
using System.Text.Json;

namespace MyFigma.Companion;

public sealed record UsageWindow(
    string Kind,
    string Label,
    double RemainingPercent,
    double UsedPercent,
    double? WindowMinutes,
    double? ResetsAtEpochSeconds,
    string? ResetCountdown);

public sealed record SubscriptionUsage(bool Available, string? ProviderId, long CapturedAtMs, IReadOnlyList<UsageWindow> Windows)
{
    public static SubscriptionUsage Unavailable { get; } = new(false, null, 0, []);

    public string Summary => BuildSummary();
    public string Details => BuildDetails();

    private string BuildSummary()
    {
        if (!Available || Windows.Count == 0)
        {
            return "额度不可用";
        }

        var shortWindow = Windows.FirstOrDefault(w => w.Kind is "hourly" or "rolling" or "quota");
        var weeklyWindow = Windows.FirstOrDefault(w => w.Kind == "weekly");
        var chosen = new List<UsageWindow>();
        if (shortWindow is not null)
        {
            chosen.Add(shortWindow);
        }
        if (weeklyWindow is not null)
        {
            chosen.Add(weeklyWindow);
        }
        if (chosen.Count == 0)
        {
            chosen.AddRange(Windows.Take(2));
        }
        return string.Join(" · ", chosen.Select(w => $"{WindowLabel(w)}剩 {FormatPercent(w.RemainingPercent)}%"));
    }

    private string BuildDetails()
    {
        if (!Available || Windows.Count == 0)
        {
            return "订阅额度：额度不可用";
        }
        var lines = new List<string>
        {
            $"订阅额度：{ProviderId ?? "未知供应商"}",
        };
        foreach (var window in Windows)
        {
            var used = FormatPercent(window.UsedPercent);
            var reset = FormatReset(window);
            lines.Add($"{WindowLabel(window)}：剩 {FormatPercent(window.RemainingPercent)}%（已用 {used}%）{reset}");
        }
        if (CapturedAtMs > 0)
        {
            var captured = DateTimeOffset.FromUnixTimeMilliseconds(CapturedAtMs).LocalDateTime;
            lines.Add($"额度更新时间：{captured:HH:mm}");
        }
        return string.Join(Environment.NewLine, lines);
    }

    public static string WindowLabel(UsageWindow window)
    {
        if (window.Kind == "weekly") return "7 天";
        if (window.Kind == "monthly") return "30 天";
        if (window.WindowMinutes is > 0)
        {
            var minutes = window.WindowMinutes.Value;
            if (Math.Abs(minutes % 60) < 0.001)
            {
                return $"{Math.Round(minutes / 60)} 小时";
            }
            return $"{Math.Round(minutes)} 分钟";
        }
        if (string.Equals(window.Label, "5h", StringComparison.OrdinalIgnoreCase)) return "5 小时";
        if (string.Equals(window.Label, "1w", StringComparison.OrdinalIgnoreCase)) return "7 天";
        if (string.Equals(window.Label, "1m", StringComparison.OrdinalIgnoreCase)) return "30 天";
        return string.IsNullOrWhiteSpace(window.Label) ? "额度" : window.Label;
    }

    private static string FormatReset(UsageWindow window)
    {
        if (window.ResetsAtEpochSeconds is not > 0)
        {
            return string.Empty;
        }
        var reset = DateTimeOffset.FromUnixTimeSeconds((long)window.ResetsAtEpochSeconds.Value).LocalDateTime;
        if (reset <= DateTime.Now)
        {
            return " · 已过重置时间，待刷新";
        }
        return $" · 重置 {reset:MM/dd HH:mm}";
    }

    public static string FormatPercent(double value)
    {
        var rounded = Math.Round(value, 1, MidpointRounding.AwayFromZero);
        return Math.Abs(rounded - Math.Round(rounded)) < 0.05
            ? Math.Round(rounded).ToString(CultureInfo.InvariantCulture)
            : rounded.ToString("0.0", CultureInfo.InvariantCulture);
    }
}

public static class SubscriptionUsageParser
{
    public const string StatusKey = "ligma-companion-usage";

    public static bool TryParse(string? statusText, out SubscriptionUsage usage)
    {
        usage = SubscriptionUsage.Unavailable;
        if (string.IsNullOrWhiteSpace(statusText) || statusText.Length > 256 * 1024)
        {
            return false;
        }
        try
        {
            using var doc = JsonDocument.Parse(statusText);
            var root = doc.RootElement;
            if (root.ValueKind != JsonValueKind.Object
                || !root.TryGetProperty("v", out var version)
                || version.ValueKind != JsonValueKind.Number
                || version.GetInt32() != 1
                || !root.TryGetProperty("status", out var statusEl)
                || statusEl.ValueKind != JsonValueKind.String)
            {
                return false;
            }

            var status = statusEl.GetString();
            if (status == "unavailable")
            {
                usage = SubscriptionUsage.Unavailable;
                return true;
            }
            if (status != "ready")
            {
                return false;
            }

            var providerId = root.TryGetProperty("providerId", out var pid) && pid.ValueKind == JsonValueKind.String
                ? pid.GetString()
                : null;
            var capturedAt = ReadNumber(root, "capturedAt") ?? DateTimeOffset.UtcNow.ToUnixTimeMilliseconds();
            var windows = new List<UsageWindow>();
            if (root.TryGetProperty("windows", out var wins) && wins.ValueKind == JsonValueKind.Array)
            {
                foreach (var item in wins.EnumerateArray().Take(32))
                {
                    if (item.ValueKind != JsonValueKind.Object)
                    {
                        continue;
                    }
                    var kind = ReadString(item, "kind") ?? string.Empty;
                    var label = ReadString(item, "label") ?? kind;
                    var remaining = ReadNumber(item, "remainingPercent");
                    var used = ReadNumber(item, "usedPercent");
                    if (kind.Length == 0 || remaining is null || used is null)
                    {
                        continue;
                    }
                    windows.Add(new UsageWindow(
                        kind,
                        label,
                        Math.Clamp(remaining.Value, 0, 100),
                        Math.Clamp(used.Value, 0, 100),
                        ReadNumber(item, "windowMinutes"),
                        ReadNumber(item, "resetsAt"),
                        ReadString(item, "resetCountdown")));
                }
            }

            usage = windows.Count == 0
                ? SubscriptionUsage.Unavailable
                : new SubscriptionUsage(true, providerId, (long)capturedAt, windows);
            return true;
        }
        catch (JsonException)
        {
            return false;
        }
        catch (InvalidOperationException)
        {
            return false;
        }
        catch (FormatException)
        {
            return false;
        }
    }

    private static string? ReadString(JsonElement element, string name)
        => element.TryGetProperty(name, out var value) && value.ValueKind == JsonValueKind.String
            ? value.GetString()
            : null;

    private static double? ReadNumber(JsonElement element, string name)
    {
        if (!element.TryGetProperty(name, out var value) || value.ValueKind != JsonValueKind.Number)
        {
            return null;
        }
        return value.TryGetDouble(out var number) && double.IsFinite(number) ? number : null;
    }
}
