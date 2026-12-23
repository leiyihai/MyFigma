using System.Diagnostics;
using System.Runtime.InteropServices;

namespace MyFigma.Companion.Tests;

public static class RealWindowsHotkeyTests
{
    private delegate bool EnumWindowsProc(IntPtr hWnd, IntPtr lParam);
    [DllImport("user32.dll")] private static extern bool EnumWindows(EnumWindowsProc proc, IntPtr lParam);
    [DllImport("user32.dll")] private static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint processId);
    [DllImport("user32.dll")] private static extern IntPtr GetForegroundWindow();
    [DllImport("user32.dll")] private static extern bool SetForegroundWindow(IntPtr hWnd);
    [DllImport("user32.dll")] private static extern bool IsWindowVisible(IntPtr hWnd);
    [DllImport("user32.dll")] private static extern bool ShowWindow(IntPtr hWnd, int cmd);
    [DllImport("user32.dll")] private static extern void keybd_event(byte vk, byte scan, uint flags, UIntPtr extraInfo);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] private static extern int GetWindowText(IntPtr hWnd, System.Text.StringBuilder text, int maxCount);

    private const int SwRestore = 9;
    private const int SwMinimize = 6;

    private static IntPtr FindWindowForProcess(int pid, string? title = null)
    {
        IntPtr found = IntPtr.Zero;
        EnumWindows((hWnd, _) =>
        {
            GetWindowThreadProcessId(hWnd, out var windowPid);
            if (windowPid != pid) return true;
            if (title is not null)
            {
                var buffer = new System.Text.StringBuilder(256);
                GetWindowText(hWnd, buffer, buffer.Capacity);
                if (!buffer.ToString().Contains(title, StringComparison.Ordinal)) return true;
            }
            found = hWnd;
            return false;
        }, IntPtr.Zero);
        return found;
    }

    private static void SendAltQ()
    {
        const byte vkMenu = 0x12;
        const byte vkQ = 0x51;
        keybd_event(vkMenu, 0, 0, UIntPtr.Zero);
        Thread.Sleep(40);
        keybd_event(vkQ, 0, 0, UIntPtr.Zero);
        Thread.Sleep(40);
        keybd_event(vkQ, 0, 2, UIntPtr.Zero);
        Thread.Sleep(40);
        keybd_event(vkMenu, 0, 2, UIntPtr.Zero);
    }

    private static async Task<bool> WaitAsync(Func<bool> condition, int timeoutMs = 4000)
    {
        var watch = Stopwatch.StartNew();
        while (watch.ElapsedMilliseconds < timeoutMs)
        {
            if (condition()) return true;
            await Task.Delay(25);
        }
        return condition();
    }

    [Test]
    public static async Task RealWindowsForegroundTrackingAndGlobalHotkeySmoke()
    {
        if (Environment.GetEnvironmentVariable("MYFIGMA_RUN_REAL_WINDOWS") != "1")
        {
            return;
        }
        var ligma = Process.GetProcessesByName("ligma").FirstOrDefault(p => p.MainWindowHandle != IntPtr.Zero)
            ?? throw new Exception("真实 Windows 快捷键验收需要运行中的官方 Ligma 窗口。");
        var ligmaHwnd = ligma.MainWindowHandle;
        ShowWindow(ligmaHwnd, SwRestore);
        SetForegroundWindow(ligmaHwnd);
        await Task.Delay(500);
        Assert.Equal(ligmaHwnd, GetForegroundWindow(), "测试开始时应由 Ligma 位于前台。");

        var repo = CompanionOptions.FindWorkspaceRoot();
        var appExe = Path.Combine(repo, "tools", "ligma-companion", "src", "MyFigma.Companion", "bin", "Debug", "net10.0-windows", "MyFigma.Companion.exe");
        Assert.True(File.Exists(appExe), $"需要先构建真实应用：{appExe}");
        using var app = Process.Start(new ProcessStartInfo
        {
            FileName = appExe,
            Arguments = "--hidden",
            UseShellExecute = false,
            WorkingDirectory = repo,
        }) ?? throw new Exception("无法启动 MyFigma.Companion.exe。");
        try
        {
            IntPtr appHwnd = IntPtr.Zero;
            var started = await WaitAsync(() =>
            {
                appHwnd = FindWindowForProcess(app.Id, "Pi 伴随窗口");
                return appHwnd != IntPtr.Zero;
            }, 8000);
            Assert.True(started, "真实应用窗口句柄应创建（即使初始隐藏）。");
            Assert.False(IsWindowVisible(appHwnd), "以 --hidden 启动时应保持隐藏。");
            await Task.Delay(3500); // allow Pi initialization and hotkey registration
            Assert.False(app.HasExited, "真实应用启动 Pi 后不应退出。");

            // Ligma in front: Alt+Q summons and focuses the companion.
            SetForegroundWindow(ligmaHwnd);
            await Task.Delay(400);
            SendAltQ();
            Assert.True(await WaitAsync(() => IsWindowVisible(appHwnd) && GetForegroundWindow() == appHwnd), "Alt+Q 应由 Ligma 主动唤出窗口并把焦点交给伴随窗口。");
            Console.WriteLine("  real hotkey: shown + focused from Ligma");

            // Pressing again hides and returns focus to Ligma.
            SendAltQ();
            Assert.True(await WaitAsync(() => !IsWindowVisible(appHwnd) && GetForegroundWindow() == ligmaHwnd), "再次按 Alt+Q 应收起并归还 Ligma 焦点。");
            Console.WriteLine("  real hotkey: hidden + focus returned to Ligma");

            // Other application in front: hotkey must not activate, and companion auto-hides when leaving Ligma.
            SetForegroundWindow(ligmaHwnd);
            await Task.Delay(400);
            SendAltQ();
            Assert.True(await WaitAsync(() => IsWindowVisible(appHwnd) && GetForegroundWindow() == appHwnd), "重新唤出应成功。");
            var other = new System.Windows.Window { Title = "其他应用测试窗口", Width = 240, Height = 140, Left = 40, Top = 40, ShowInTaskbar = false };
            other.Show();
            await other.Dispatcher.InvokeAsync(() => other.Activate());
            await Task.Delay(300);
            var otherHwnd = new System.Windows.Interop.WindowInteropHelper(other).Handle;
            SetForegroundWindow(otherHwnd);
            Assert.True(await WaitAsync(() => !IsWindowVisible(appHwnd)), "切到其他应用时伴随窗口应自动隐藏。");
            var visibleBefore = IsWindowVisible(appHwnd);
            SendAltQ();
            await Task.Delay(500);
            Assert.False(visibleBefore);
            Assert.False(IsWindowVisible(appHwnd), "其他应用在前台时 Alt+Q 不应唤出伴随窗口。");
            Console.WriteLine("  real hotkey: other app ignored + auto-hidden");

            // Returning to Ligma restores visibility without taking foreground focus.
            SetForegroundWindow(ligmaHwnd);
            Assert.True(await WaitAsync(() => IsWindowVisible(appHwnd)), "回到 Ligma 应恢复先前显示状态。");
            await Task.Delay(300);
            Assert.Equal(ligmaHwnd, GetForegroundWindow(), "自动恢复不应抢走 Ligma 的画布焦点。");
            Console.WriteLine("  real foreground: restored without stealing focus");

            // Manual hide while Ligma is in front must survive leaving and returning to Ligma.
            SendAltQ();
            Assert.True(await WaitAsync(() => !IsWindowVisible(appHwnd)), "手动收起应隐藏窗口。");
            SetForegroundWindow(otherHwnd);
            await Task.Delay(300);
            SetForegroundWindow(ligmaHwnd);
            await Task.Delay(600);
            Assert.False(IsWindowVisible(appHwnd), "手动收起后回到 Ligma 不应自行弹出。");
            Console.WriteLine("  real foreground: manual hidden stays hidden");

            // Minimize Ligma hides; restoring Ligma restores visibility without stealing focus.
            SendAltQ();
            Assert.True(await WaitAsync(() => IsWindowVisible(appHwnd)), "再次唤出应成功。");
            SetForegroundWindow(ligmaHwnd);
            await Task.Delay(400);
            ShowWindow(ligmaHwnd, SwMinimize);
            Assert.True(await WaitAsync(() => !IsWindowVisible(appHwnd)), "最小化 Ligma 时伴随窗口应隐藏。");
            ShowWindow(ligmaHwnd, SwRestore);
            SetForegroundWindow(ligmaHwnd);
            Assert.True(await WaitAsync(() => IsWindowVisible(appHwnd)), "恢复 Ligma 时伴随窗口应恢复。");
            await Task.Delay(300);
            Assert.Equal(ligmaHwnd, GetForegroundWindow(), "恢复 Ligma 后的自动显示不应抢焦点。");
            Console.WriteLine("  real foreground: minimized + restored without stealing focus");

            other.Close();
        }
        finally
        {
            try
            {
                if (!app.HasExited)
                {
                    app.Kill(entireProcessTree: true);
                    app.WaitForExit(3000);
                }
            }
            catch (Exception) { }
        }
    }
}
