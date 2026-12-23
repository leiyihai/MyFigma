using System.Diagnostics;
using System.Windows.Threading;

namespace MyFigma.Companion.Tests;

[AttributeUsage(AttributeTargets.Method)]
public sealed class TestAttribute : Attribute
{
}

public static class Assert
{
    public static void True(bool condition, string? message = null)
    {
        if (!condition) throw new Exception(message ?? "Expected true.");
    }

    public static void False(bool condition, string? message = null) => True(!condition, message ?? "Expected false.");

    public static void Equal<T>(T expected, T actual, string? message = null)
    {
        if (!EqualityComparer<T>.Default.Equals(expected, actual))
        {
            throw new Exception($"{message ?? "Values differ."}\n  expected: {expected}\n  actual:   {actual}");
        }
    }

    public static void BytesEqual(byte[] expected, byte[] actual, string? message = null)
    {
        if (!expected.AsSpan().SequenceEqual(actual))
        {
            throw new Exception(message ?? $"Bytes differ (expected {expected.Length}, actual {actual.Length}).");
        }
    }

    public static void Contains(string expected, string actual, string? message = null)
    {
        if (!actual.Contains(expected, StringComparison.Ordinal))
        {
            throw new Exception($"{message ?? "Text does not contain expected value."}\n  expected to contain: {expected}\n  actual: {actual}");
        }
    }

    public static void DoesNotContain(string unexpected, string actual, string? message = null)
    {
        if (actual.Contains(unexpected, StringComparison.Ordinal))
        {
            throw new Exception($"{message ?? "Text unexpectedly contains value."}\n  unexpected: {unexpected}\n  actual: {actual}");
        }
    }
}

public static class Wait
{
    public static async Task UntilAsync(Func<bool> condition, string because, int timeoutMs = 4000)
    {
        var watch = Stopwatch.StartNew();
        while (!condition())
        {
            if (watch.ElapsedMilliseconds > timeoutMs)
            {
                throw new Exception($"等待超时（{timeoutMs}ms）：{because}");
            }
            await Task.Delay(10);
        }
    }
}

public sealed class TestUiHost : IDisposable
{
    public TestWorkspace Workspace { get; } = new();
    public FakePiBackend Pi { get; } = new();
    public FakeFigwrightBridge Bridge { get; } = new();
    public FakeForegroundMonitor Foreground { get; } = new();
    public FakeHotkeyService Hotkeys { get; } = new();
    public MainWindow Window { get; }

    private TestUiHost(bool startVisible)
    {
        Window = new MainWindow(
            Workspace.Options(startVisible),
            Pi,
            Bridge,
            Foreground,
            Hotkeys);
    }

    public static async Task<TestUiHost> CreateAsync(
        bool initialize = true,
        bool startVisible = false,
        bool foregroundIsLigma = false)
    {
        var host = new TestUiHost(startVisible);
        if (foregroundIsLigma)
        {
            host.Foreground.Set(ForegroundKind.Ligma);
        }
        if (initialize)
        {
            await host.Window.InitializeAsync();
        }
        return host;
    }

    public void Dispose()
    {
        try { Window.Hide(); } catch (Exception) { }
        Window.DisposeResources();
        Workspace.Dispose();
    }
}

public static class TestRunner
{
    public static IEnumerable<(string Name, Func<Task> Body)> Discover()
    {
        var methods = typeof(TestRunner).Assembly.GetTypes()
            .SelectMany(t => t.GetMethods(System.Reflection.BindingFlags.Public | System.Reflection.BindingFlags.Static))
            .Where(m => m.GetCustomAttributes(typeof(TestAttribute), false).Length > 0)
            .Where(m => m.DeclaringType?.Name != "RealIntegrationTests" || Environment.GetEnvironmentVariable("MYFIGMA_RUN_REAL_PI") == "1")
            .Where(m => m.DeclaringType?.Name != "RealLigmaTests" || Environment.GetEnvironmentVariable("MYFIGMA_RUN_REAL_LIGMA") == "1")
            .Where(m => m.DeclaringType?.Name != "RealWindowsHotkeyTests" || Environment.GetEnvironmentVariable("MYFIGMA_RUN_REAL_WINDOWS") == "1")
            .OrderBy(m => m.DeclaringType?.Name, StringComparer.Ordinal)
            .ThenBy(m => m.MetadataToken)
            .ToList();
        foreach (var method in methods)
        {
            var name = $"{method.DeclaringType?.Name}.{method.Name}";
            yield return (name, async () =>
            {
                var result = method.Invoke(null, null);
                if (result is Task task)
                {
                    await task;
                }
            });
        }
    }
}
