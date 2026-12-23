using System.Windows;

namespace MyFigma.Companion;

public sealed class CompanionApplication : Application
{
    private CompanionOptions _options = new();

    protected override async void OnStartup(StartupEventArgs e)
    {
        base.OnStartup(e);
        ShutdownMode = ShutdownMode.OnExplicitShutdown;
        var hidden = e.Args.Any(a => string.Equals(a, "--hidden", StringComparison.OrdinalIgnoreCase));
        _options = new CompanionOptions { StartVisible = !hidden };
        var window = new MainWindow(_options);
        MainWindow = window;
        window.ExitRequested += () => Shutdown();
        if (_options.StartVisible)
        {
            window.Show();
            window.Activate();
        }
        try
        {
            await window.InitializeAsync();
        }
        catch (Exception ex)
        {
            MessageBox.Show($"Pi 伴随窗口初始化失败：{ex.Message}", "Pi 伴随窗口", MessageBoxButton.OK, MessageBoxImage.Warning);
        }
    }

    protected override void OnExit(ExitEventArgs e)
    {
        if (MainWindow is MainWindow window)
        {
            window.DisposeResources();
        }
        base.OnExit(e);
    }
}

public static class Program
{
    [STAThread]
    public static int Main(string[] args)
    {
        var app = new CompanionApplication();
        return app.Run();
    }
}
