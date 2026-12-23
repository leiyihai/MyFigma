using System.ComponentModel;
using System.Diagnostics;
using System.Runtime.InteropServices;
using System.Windows;
using System.Windows.Input;
using System.Windows.Interop;
using System.Windows.Threading;

namespace MyFigma.Companion;

public sealed record ForegroundState(IntPtr WindowHandle, int ProcessId, string ProcessName, bool IsLigma, bool IsCompanion, bool IsLigmaMinimized);

public interface IForegroundMonitor : IDisposable
{
    ForegroundState Current { get; }
    event Action<ForegroundState>? Changed;
    void Start();
    void FocusLigma();
}

public sealed class Win32ForegroundMonitor : IForegroundMonitor
{
    private readonly DispatcherTimer _timer;
    private ForegroundState _current = new(IntPtr.Zero, 0, string.Empty, false, false, false);
    private bool _started;
    private IntPtr _lastLigmaWindow;

    public ForegroundState Current => _current;

    public event Action<ForegroundState>? Changed;

    public Win32ForegroundMonitor()
    {
        _timer = new DispatcherTimer(DispatcherPriority.Background)
        {
            Interval = TimeSpan.FromMilliseconds(140),
        };
        _timer.Tick += (_, _) => Poll();
    }

    public void Start()
    {
        if (_started)
        {
            return;
        }
        _started = true;
        Poll();
        _timer.Start();
    }

    private void Poll()
    {
        var next = ReadForeground();
        if (next == _current)
        {
            return;
        }
        _current = next;
        Changed?.Invoke(next);
    }

    private ForegroundState ReadForeground()
    {
        var hwnd = GetForegroundWindow();
        if (hwnd == IntPtr.Zero)
        {
            return new ForegroundState(IntPtr.Zero, 0, string.Empty, false, false, false);
        }
        GetWindowThreadProcessId(hwnd, out var pid);
        if (pid == 0)
        {
            return new ForegroundState(IntPtr.Zero, 0, string.Empty, false, false, false);
        }
        var processName = string.Empty;
        try
        {
            processName = Process.GetProcessById((int)pid).ProcessName;
        }
        catch (ArgumentException)
        {
            // Process already exited.
        }
        var isCompanion = pid == Environment.ProcessId;
        var isLigma = string.Equals(processName, "ligma", StringComparison.OrdinalIgnoreCase);
        if (isLigma)
        {
            _lastLigmaWindow = hwnd;
        }
        var minimized = isLigma && IsIconic(hwnd);
        return new ForegroundState(hwnd, (int)pid, processName, isLigma, isCompanion, minimized);
    }

    public void FocusLigma()
    {
        var handle = _lastLigmaWindow;
        if (handle == IntPtr.Zero || !IsWindow(handle))
        {
            handle = Process.GetProcessesByName("ligma")
                .Where(p => p.MainWindowHandle != IntPtr.Zero)
                .Select(p => p.MainWindowHandle)
                .FirstOrDefault();
        }
        if (handle != IntPtr.Zero)
        {
            SetForegroundWindow(handle);
        }
    }

    public void Dispose()
    {
        _timer.Stop();
        _started = false;
    }

    [DllImport("user32.dll")]
    private static extern IntPtr GetForegroundWindow();

    [DllImport("user32.dll")]
    private static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint processId);

    [DllImport("user32.dll")]
    [return: MarshalAs(UnmanagedType.Bool)]
    private static extern bool IsIconic(IntPtr hWnd);

    [DllImport("user32.dll")]
    [return: MarshalAs(UnmanagedType.Bool)]
    private static extern bool IsWindow(IntPtr hWnd);

    [DllImport("user32.dll")]
    [return: MarshalAs(UnmanagedType.Bool)]
    private static extern bool SetForegroundWindow(IntPtr hWnd);
}

[Flags]
public enum HotkeyModifiers
{
    None = 0,
    Alt = 0x0001,
    Control = 0x0002,
    Shift = 0x0004,
    Windows = 0x0008,
    NoRepeat = 0x4000,
}

public sealed record HotkeyGesture(HotkeyModifiers Modifiers, uint VirtualKey, string KeyName)
{
    public override string ToString()
    {
        var parts = new List<string>();
        if (Modifiers.HasFlag(HotkeyModifiers.Control)) parts.Add("Ctrl");
        if (Modifiers.HasFlag(HotkeyModifiers.Alt)) parts.Add("Alt");
        if (Modifiers.HasFlag(HotkeyModifiers.Shift)) parts.Add("Shift");
        if (Modifiers.HasFlag(HotkeyModifiers.Windows)) parts.Add("Win");
        parts.Add(KeyName);
        return string.Join("+", parts);
    }

    public static bool TryParse(string? text, out HotkeyGesture? gesture, out string? error)
    {
        gesture = null;
        error = null;
        if (string.IsNullOrWhiteSpace(text))
        {
            error = "快捷键不能为空。";
            return false;
        }
        var tokens = text.Split('+', StringSplitOptions.RemoveEmptyEntries | StringSplitOptions.TrimEntries);
        if (tokens.Length < 2)
        {
            error = "快捷键需包含修饰键和主键，例如 Alt+Q。";
            return false;
        }
        var modifiers = HotkeyModifiers.None;
        for (var i = 0; i < tokens.Length - 1; i++)
        {
            switch (tokens[i].ToLowerInvariant())
            {
                case "ctrl":
                case "control":
                    modifiers |= HotkeyModifiers.Control;
                    break;
                case "alt":
                    modifiers |= HotkeyModifiers.Alt;
                    break;
                case "shift":
                    modifiers |= HotkeyModifiers.Shift;
                    break;
                case "win":
                case "windows":
                    modifiers |= HotkeyModifiers.Windows;
                    break;
                default:
                    error = $"无法识别修饰键「{tokens[i]}」。";
                    return false;
            }
        }
        if ((modifiers & (HotkeyModifiers.Control | HotkeyModifiers.Alt | HotkeyModifiers.Windows)) == 0)
        {
            error = "快捷键需包含 Ctrl、Alt 或 Win，避免影响普通输入。";
            return false;
        }
        var keyToken = tokens[^1].ToUpperInvariant();
        if (!TryVirtualKey(keyToken, out var vk))
        {
            error = $"无法识别按键「{tokens[^1]}」。";
            return false;
        }
        gesture = new HotkeyGesture(modifiers, vk, keyToken);
        return true;
    }

    public static HotkeyGesture? FromWpfKey(ModifierKeys modifiers, Key key)
    {
        var mapped = key switch
        {
            >= Key.A and <= Key.Z => (uint)(0x41 + (key - Key.A)),
            >= Key.D0 and <= Key.D9 => (uint)(0x30 + (key - Key.D0)),
            >= Key.F1 and <= Key.F24 => (uint)(0x70 + (key - Key.F1)),
            _ => 0u,
        };
        if (mapped == 0)
        {
            return null;
        }
        var hotkeyModifiers = HotkeyModifiers.None;
        if (modifiers.HasFlag(ModifierKeys.Control)) hotkeyModifiers |= HotkeyModifiers.Control;
        if (modifiers.HasFlag(ModifierKeys.Alt)) hotkeyModifiers |= HotkeyModifiers.Alt;
        if (modifiers.HasFlag(ModifierKeys.Shift)) hotkeyModifiers |= HotkeyModifiers.Shift;
        if (modifiers.HasFlag(ModifierKeys.Windows)) hotkeyModifiers |= HotkeyModifiers.Windows;
        var name = key switch
        {
            >= Key.D0 and <= Key.D9 => ((char)('0' + (key - Key.D0))).ToString(),
            _ => key.ToString().ToUpperInvariant(),
        };
        var gesture = new HotkeyGesture(hotkeyModifiers, mapped, name);
        return TryParse(gesture.ToString(), out var parsed, out _) ? parsed : null;
    }

    private static bool TryVirtualKey(string token, out uint vk)
    {
        vk = 0;
        if (token.Length == 1 && token[0] is >= 'A' and <= 'Z')
        {
            vk = (uint)token[0];
            return true;
        }
        if (token.Length == 1 && token[0] is >= '0' and <= '9')
        {
            vk = (uint)token[0];
            return true;
        }
        if (token.StartsWith('F') && int.TryParse(token[1..], out var f) && f is >= 1 and <= 24)
        {
            vk = (uint)(0x70 + f - 1);
            return true;
        }
        return false;
    }
}

public interface IHotkeyService : IDisposable
{
    string Shortcut { get; }
    bool IsEligible { get; }
    event Action<string>? RegistrationFailed;
    void Attach(Window window, Action onPressed);
    bool TryChange(string shortcut, out string? error);
    void SetEligible(bool eligible);
}

public sealed class Win32HotkeyService : IHotkeyService
{
    private const int WmHotkey = 0x0312;
    private const int HotkeyId = 0xC001;
    private IntPtr _hwnd;
    private HwndSource? _source;
    private Action? _callback;
    private HotkeyGesture _gesture;
    private bool _registered;
    private bool _eligible;
    private HotkeyGesture? _lastReportedFailure;
    private bool _disposed;

    public string Shortcut => _gesture.ToString();
    public bool IsEligible => _eligible;
    public event Action<string>? RegistrationFailed;

    public Win32HotkeyService(string initialShortcut)
    {
        if (!HotkeyGesture.TryParse(initialShortcut, out var gesture, out var error) || gesture is null)
        {
            if (!HotkeyGesture.TryParse("Alt+Q", out gesture, out _))
            {
                throw new InvalidOperationException(error);
            }
        }
        _gesture = gesture!;
    }

    public void Attach(Window window, Action onPressed)
    {
        if (_source is not null)
        {
            return;
        }
        _callback = onPressed;
        _hwnd = new WindowInteropHelper(window).EnsureHandle();
        _source = HwndSource.FromHwnd(_hwnd);
        _source?.AddHook(WndProc);
        if (_eligible)
        {
            TryRegisterCurrent();
        }
    }

    public bool TryChange(string shortcut, out string? error)
    {
        if (!HotkeyGesture.TryParse(shortcut, out var next, out error) || next is null)
        {
            return false;
        }
        var previous = _gesture;
        var wasRegistered = _registered;
        if (_eligible && _registered)
        {
            UnregisterCurrent();
        }
        _gesture = next;
        if (_eligible)
        {
            if (!TryRegisterCurrent())
            {
                _gesture = previous;
                if (wasRegistered)
                {
                    TryRegisterCurrent(force: true);
                }
                error = $"快捷键 {next} 已被占用或不可用，已保留 {previous}。";
                return false;
            }
        }
        _lastReportedFailure = null;
        error = null;
        return true;
    }

    public void SetEligible(bool eligible)
    {
        if (_eligible == eligible || _disposed)
        {
            return;
        }
        _eligible = eligible;
        if (eligible)
        {
            TryRegisterCurrent();
        }
        else
        {
            UnregisterCurrent();
            _lastReportedFailure = null;
        }
    }

    private bool TryRegisterCurrent(bool force = false)
    {
        if (_hwnd == IntPtr.Zero || _registered)
        {
            return _registered;
        }
        var modifiers = _gesture.Modifiers | HotkeyModifiers.NoRepeat;
        if (RegisterHotKey(_hwnd, HotkeyId, (uint)modifiers, _gesture.VirtualKey))
        {
            _registered = true;
            _lastReportedFailure = null;
            return true;
        }
        var win32 = new Win32Exception(Marshal.GetLastWin32Error());
        if (force || _lastReportedFailure != _gesture)
        {
            _lastReportedFailure = _gesture;
            RegistrationFailed?.Invoke($"快捷键 {_gesture} 已被占用或不可用（{win32.Message}）。可以在「详情」中更改快捷键。");
        }
        return false;
    }

    private void UnregisterCurrent()
    {
        if (!_registered)
        {
            return;
        }
        if (_hwnd != IntPtr.Zero)
        {
            UnregisterHotKey(_hwnd, HotkeyId);
        }
        _registered = false;
    }

    private IntPtr WndProc(IntPtr hwnd, int msg, IntPtr wParam, IntPtr lParam, ref bool handled)
    {
        if (msg == WmHotkey && wParam.ToInt32() == HotkeyId)
        {
            handled = true;
            _callback?.Invoke();
        }
        return IntPtr.Zero;
    }

    public void Dispose()
    {
        if (_disposed)
        {
            return;
        }
        _disposed = true;
        UnregisterCurrent();
        _source?.RemoveHook(WndProc);
        _source = null;
        _callback = null;
    }

    [DllImport("user32.dll", SetLastError = true)]
    [return: MarshalAs(UnmanagedType.Bool)]
    private static extern bool RegisterHotKey(IntPtr hWnd, int id, uint fsModifiers, uint vk);

    [DllImport("user32.dll", SetLastError = true)]
    [return: MarshalAs(UnmanagedType.Bool)]
    private static extern bool UnregisterHotKey(IntPtr hWnd, int id);
}
