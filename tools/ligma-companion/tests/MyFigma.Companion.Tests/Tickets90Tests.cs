namespace MyFigma.Companion.Tests;

public static class Tickets90Tests
{
    [Test]
    public static async Task HotkeyTogglesOnlyInLigmaOrCompanionAndRespectsFocusAndVisibility()
    {
        using var host = await TestUiHost.CreateAsync(startVisible: false, foregroundIsLigma: true);
        var window = host.Window;
        window.Left = -32000;
        window.Top = -32000;
        SystemClipboard.WritePng(ImageAttachment.FromPng(TestFixtures.Png));
        Assert.True(await window.PasteFromClipboardAsync());
        window.DraftText = "未发送草稿";

        Assert.False(window.IsVisible, "启动时隐藏的窗口不应自行显示。");
        Assert.True(host.Hotkeys.IsEligible, "Ligma 在前台时应启用快捷键。");
        Assert.True(host.Hotkeys.Press(), "快捷键应唤出窗口。");
        Assert.True(window.IsVisible);
        Assert.Equal("Input", window.FocusLocation, "主动唤出时输入框应获得焦点。");
        Assert.Equal("未发送草稿", window.DraftText, "唤出后草稿仍在。");
        Assert.Equal(1, window.PendingAttachments.Count, "唤出后未发送附件仍在。");

        Assert.True(host.Hotkeys.Press());
        Assert.False(window.IsVisible, "再次按键应收起窗口。");
        Assert.Equal("Canvas", window.FocusLocation, "收起后焦点应回到 Ligma。");
        Assert.Equal(1, host.Foreground.FocusLigmaCalls);
        Assert.Equal("未发送草稿", window.DraftText, "手动收起后草稿仍在。");
        Assert.Equal(1, window.PendingAttachments.Count, "手动收起后附件仍在。");

        host.Foreground.Set(ForegroundKind.Other);
        Assert.False(host.Hotkeys.IsEligible, "其他应用在前台时快捷键不应生效。");
        Assert.False(host.Hotkeys.Press(), "其他应用在前台时按键不应唤出窗口。");
        Assert.False(window.IsVisible);

        host.Foreground.Set(ForegroundKind.Ligma);
        Assert.True(host.Hotkeys.IsEligible);
        Assert.False(window.IsVisible, "原本隐藏的窗口不因切回 Ligma 而自行弹出。");

        Assert.True(host.Hotkeys.Press());
        Assert.True(window.IsVisible);
        var focusLigmaBefore = host.Foreground.FocusLigmaCalls;
        host.Foreground.Set(ForegroundKind.Other);
        Assert.False(window.IsVisible, "离开 Ligma 时应自动隐藏。");
        Assert.Equal(focusLigmaBefore, host.Foreground.FocusLigmaCalls, "自动隐藏不应抢回 Ligma 焦点。");
        host.Foreground.Set(ForegroundKind.Ligma);
        Assert.True(window.IsVisible, "回到 Ligma 时恢复先前的显示状态。");
        Assert.True(window.FocusLocation != "Input", "自动恢复不应把焦点抢到输入框。");
        Assert.Equal(focusLigmaBefore, host.Foreground.FocusLigmaCalls);

        host.Foreground.Set(ForegroundKind.Companion);
        Assert.True(window.IsVisible, "焦点切到伴随窗口不应触发自动隐藏。");
        Assert.False(host.Hotkeys.IsEligible == false, "伴随窗口在前台时快捷键应启用。");
        host.Foreground.Set(ForegroundKind.Ligma);
        Assert.True(window.IsVisible, "在两个窗口之间切换不应隐藏。");

        Assert.True(host.Hotkeys.Press());
        Assert.False(window.IsVisible);
        host.Foreground.Set(ForegroundKind.Ligma, ligmaMinimized: true);
        Assert.False(window.IsVisible);
        Assert.True(host.Hotkeys.Press() == false, "Ligma 最小化时快捷键不应生效。");

        host.Foreground.Set(ForegroundKind.Ligma);
        host.Hotkeys.Press();
        Assert.True(window.IsVisible);
        host.Foreground.Set(ForegroundKind.Ligma, ligmaMinimized: true);
        Assert.False(window.IsVisible, "最小化 Ligma 时聊天窗应隐藏。");
        host.Foreground.Set(ForegroundKind.Ligma, ligmaMinimized: false);
        Assert.True(window.IsVisible, "恢复 Ligma 时恢复先前显示状态且不抢焦点。");
        Assert.True(window.FocusLocation != "Input");
    }

    [Test]
    public static async Task HidingCompanionDoesNotPauseRunningPiTask()
    {
        using var host = await TestUiHost.CreateAsync(startVisible: false, foregroundIsLigma: true);
        var window = host.Window;
        window.Left = -32000;
        window.Top = -32000;
        Assert.True(host.Hotkeys.Press());
        window.DraftText = "慢任务";
        Assert.True(await window.SendAsync());
        Assert.True(window.IsBusy);

        Assert.True(host.Hotkeys.Press());
        Assert.False(window.IsVisible);
        Assert.True(window.IsBusy, "隐藏窗口不应停止 Pi 任务。");
        host.Pi.Emit(new Dictionary<string, object?>
        {
            ["type"] = "message_start",
            ["message"] = new Dictionary<string, object?> { ["role"] = "assistant", ["content"] = Array.Empty<object>() },
        });
        host.Pi.Emit(new Dictionary<string, object?>
        {
            ["type"] = "message_update",
            ["assistantMessageEvent"] = new Dictionary<string, object?> { ["type"] = "text_delta", ["delta"] = "隐藏期间仍在进行" },
        });
        await Wait.UntilAsync(() => window.Messages.Any(m => m.Text.Contains("隐藏期间仍在进行")), "隐藏期间应继续接收流式输出");
        host.Pi.Emit(new Dictionary<string, object?>
        {
            ["type"] = "message_end",
            ["message"] = new Dictionary<string, object?>
            {
                ["role"] = "assistant",
                ["content"] = new object[] { new Dictionary<string, object?> { ["type"] = "text", ["text"] = "隐藏期间完成" } },
                ["stopReason"] = "stop",
            },
        });
        host.Pi.Emit(new Dictionary<string, object?> { ["type"] = "agent_settled", ["aborted"] = false });
        await Wait.UntilAsync(() => !window.IsBusy, "隐藏期间任务应正常收尾");

        Assert.True(host.Hotkeys.Press());
        Assert.True(window.IsVisible);
        Assert.True(window.Messages.Any(m => m.Text == "隐藏期间完成"), "重新显示后应保留任务结果。");
    }

    [Test]
    public static async Task HotkeyCanBeChangedValidatedAndPersisted()
    {
        using var host = await TestUiHost.CreateAsync();
        var window = host.Window;
        Assert.True(host.Hotkeys.Attached, "窗口应接入快捷键服务。");

        window.StartHotkeyCapture();
        Assert.True(window.IsCapturingHotkey);
        Assert.True(await window.ChangeHotkeyAsync("Ctrl+Shift+Y"));
        Assert.False(window.IsCapturingHotkey);
        Assert.Equal("Ctrl+Shift+Y", window.HotkeyLabel);
        Assert.Equal("Ctrl+Shift+Y", host.Hotkeys.Shortcut);
        var stored = CompanionSettingsStore.Load(host.Workspace.ConfigPath, "Alt+Q");
        Assert.Equal("Ctrl+Shift+Y", stored.Hotkey, "改键结果应持久化到个人配置。");

        Assert.False(await window.ChangeHotkeyAsync("Q"), "无修饰键的按键应被拒绝。");
        Assert.Equal("Ctrl+Shift+Y", window.HotkeyLabel, "无效快捷键不应替换原值。");
        Assert.Contains("快捷键", window.NotificationText);

        host.Hotkeys.ConflictOnChange = true;
        Assert.False(await window.ChangeHotkeyAsync("Alt+Z"), "被占用的快捷键应被拒绝。");
        Assert.Equal("Ctrl+Shift+Y", window.HotkeyLabel, "冲突时应保留原快捷键。");
        Assert.Contains("已被占用", window.NotificationText);
    }
}
