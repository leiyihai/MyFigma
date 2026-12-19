using System.Collections.ObjectModel;
using System.ComponentModel;
using System.Diagnostics;
using System.Runtime.CompilerServices;
using System.Windows;
using System.Windows.Controls;
using System.Windows.Input;
using System.Windows.Interop;
using System.Windows.Media;
using System.Windows.Threading;

namespace MyFigma.Companion;

public partial class MainWindow : Window
{
    private static readonly SolidColorBrush BackgroundBrush = Frozen("#1e1f22");
    private static readonly SolidColorBrush PanelBrush = Frozen("#25272b");
    private static readonly SolidColorBrush ControlBrush = Frozen("#33363c");
    private static readonly SolidColorBrush LineBrush = Frozen("#454952");
    private static readonly SolidColorBrush TextBrush = Frozen("#eceef2");
    private static readonly SolidColorBrush DimBrush = Frozen("#a5abb7");
    private static readonly SolidColorBrush UserBrush = Frozen("#24364b");
    private static readonly SolidColorBrush AssistantBrush = Frozen("#292c31");
    private static readonly SolidColorBrush ErrorBrush = Frozen("#ffb4ab");
    private static readonly SolidColorBrush WarningBrush = Frozen("#ffd18a");
    private static readonly SolidColorBrush SuccessBrush = Frozen("#b7e4c7");

    private readonly CompanionOptions _options;
    private readonly IPiBackend? _pi;
    private readonly IFigwrightBridge _bridge;
    private readonly IForegroundMonitor _foreground;
    private readonly IHotkeyService _hotkeys;
    private readonly CompanionSettingsStore _settings;
    private readonly string? _piUnavailableReason;
    private readonly List<ModelOption> _models = [];
    private readonly List<string> _filteredModels = [];
    private readonly List<string> _availableThinkingLevels = [];

    private TextBox _inputBox = null!;
    private Button _sendButton = null!;
    private Button _stopButton = null!;
    private Button _newSessionButton = null!;
    private Button _modelButton = null!;
    private Button _thinkingButton = null!;
    private Button _detailsButton = null!;
    private Button _hotkeyButton = null!;
    private TextBlock _quotaText = null!;
    private TextBlock _contextText = null!;
    private TextBlock _notificationText = null!;
    private TextBlock _detailsText = null!;
    private TextBlock _targetText = null!;
    private TextBlock _targetIdentityText = null!;
    private StackPanel _chatPanel = null!;
    private StackPanel _pendingPanel = null!;
    private StackPanel _modelsPanel = null!;
    private StackPanel _levelsPanel = null!;
    private Border _notificationBorder = null!;
    private Border _detailsPanel = null!;
    private Border _targetPanel = null!;
    private Border _modelPickerPanel = null!;
    private ScrollViewer _chatScroll = null!;
    private TextBox _modelSearchBox = null!;
    private System.Windows.Forms.NotifyIcon? _trayIcon;
    private System.Windows.Forms.ContextMenuStrip? _trayMenu;

    private bool _initialized;
    private bool _osIntegrationStarted;
    private bool _disposedResources;
    private bool _exiting;
    private bool _busy;
    private bool _sending;
    private bool _stopping;
    private bool _switchingModel;
    private bool _desiredVisible;
    private bool _capturingHotkey;
    private bool _notificationIsError;
    private string _notification = string.Empty;
    private string _focusLocation = string.Empty;
    private string _modelLabel = "模型不可用";
    private string _thinkingLabel = "—";
    private string _contextSummary = "上下文 —";
    private SubscriptionUsage _usage = SubscriptionUsage.Unavailable;
    private long _modelChangedAtMs;
    private double? _contextPercent;
    private double? _contextWindow;
    private string? _sessionId;
    private string? _sessionName;
    private string? _currentProvider;
    private string? _currentModelId;
    private string? _gitBranch;
    private JsonStats? _stats;
    private LastUsage? _lastAssistantUsage;
    private ChatEntry? _currentAssistant;
    private BridgeTargetIdentity? _pendingInsertTarget;
    private ImageAttachment? _pendingInsertImage;
    private bool _modelPickerOpen;
    private string _modelSearch = string.Empty;

    private sealed record JsonStats(
        bool HasTokens,
        double Input,
        double Output,
        double CacheRead,
        double CacheWrite,
        bool HasCost,
        double Cost,
        bool HasContext,
        double? ContextTokens,
        double? ContextWindow,
        double? ContextPercent);

    private sealed record LastUsage(double Input, double Output, double CacheRead, double CacheWrite);

    public ObservableCollection<ChatEntry> Messages { get; } = [];
    public ObservableCollection<ImageAttachment> PendingAttachments { get; } = [];
    public bool IsBusy => _busy;
    public bool IsSending => _sending;
    public bool IsStopping => _stopping;
    public string NotificationText => _notification;
    public bool NotificationIsError => _notificationIsError;
    public string ModelLabel => _modelLabel;
    public string ThinkingLabel => _thinkingLabel;
    public string ContextSummary => _contextSummary;
    public string QuotaSummary => _usage.Summary;
    public string DetailsText => BuildDetailsText();
    public bool IsDetailsOpen { get; private set; }
    public bool IsModelPickerOpen => _modelPickerOpen;
    public string ModelSearchText => _modelSearch;
    public IReadOnlyList<ModelOption> FilteredModels => _models.Where(MatchesModelSearch).ToList();
    public IReadOnlyList<string> AvailableThinkingLevels => _availableThinkingLevels;
    public string HotkeyLabel => _hotkeys.Shortcut;
    public bool IsCapturingHotkey => _capturingHotkey;
    public string FocusLocation => _focusLocation;
    public ImageAttachment? PendingInsertImage => _pendingInsertImage;
    public BridgeTargetIdentity? PendingInsertTarget => _pendingInsertTarget;
    public string PendingTargetText => _pendingInsertTarget?.DisplayLabel ?? string.Empty;
    public string PendingTargetIdentityText => _pendingInsertTarget is null
        ? string.Empty
        : $"会话 {ShortId(_pendingInsertTarget.SessionId)} · 页面 {_pendingInsertTarget.PageId} · Figwright {_pendingInsertTarget.PluginVersion}";

    public string DraftText
    {
        get => _inputBox?.Text ?? string.Empty;
        set
        {
            if (_inputBox is not null)
            {
                _inputBox.Text = value ?? string.Empty;
            }
        }
    }

    public event Action? ExitRequested;

    public MainWindow() : this(new CompanionOptions())
    {
    }

    public MainWindow(
        CompanionOptions options,
        IPiBackend? pi = null,
        IFigwrightBridge? bridge = null,
        IForegroundMonitor? foreground = null,
        IHotkeyService? hotkeys = null,
        CompanionSettingsStore? settings = null)
    {
        _options = options;
        _settings = settings ?? CompanionSettingsStore.Load(options.ConfigPath, options.DefaultHotkey);
        _desiredVisible = options.StartVisible;
        _bridge = bridge ?? new FigwrightClient(options.BridgeUrl);
        _foreground = foreground ?? new Win32ForegroundMonitor();

        if (pi is not null)
        {
            _pi = pi;
        }
        else
        {
            try
            {
                _pi = new PiRpcClient(options.ResolvePiLaunch());
            }
            catch (Exception ex)
            {
                _piUnavailableReason = ex.Message;
            }
        }

        if (hotkeys is not null)
        {
            _hotkeys = hotkeys;
        }
        else
        {
            _hotkeys = new Win32HotkeyService(_settings.Hotkey);
        }
        _hotkeys.RegistrationFailed += OnHotkeyRegistrationFailed;
        if (_pi is not null)
        {
            _pi.RecordReceived += OnPiRecord;
            _pi.ProcessExited += OnPiProcessExited;
        }

        Title = "Pi 伴随窗口";
        Width = 410;
        Height = 780;
        MinWidth = 360;
        MinHeight = 480;
        Background = BackgroundBrush;
        Foreground = TextBrush;
        ShowInTaskbar = true;
        WindowStartupLocation = WindowStartupLocation.Manual;
        var area = SystemParameters.WorkArea;
        Left = Math.Max(area.Left, area.Right - Width - 24);
        Top = area.Top + 36;
        FontFamily = new FontFamily("Microsoft YaHei UI, Segoe UI");

        BuildUi();
        Closing += OnWindowClosing;
        Closed += OnWindowClosed;
        PreviewKeyDown += OnWindowPreviewKeyDown;
        RefreshAll();
    }

    private static SolidColorBrush Frozen(string color)
    {
        var brush = new SolidColorBrush((Color)ColorConverter.ConvertFromString(color));
        brush.Freeze();
        return brush;
    }

    private void BuildUi()
    {
        var root = new Grid { Background = BackgroundBrush };
        var main = new Grid { Margin = new Thickness(0) };
        main.RowDefinitions.Add(new RowDefinition { Height = GridLength.Auto });
        main.RowDefinitions.Add(new RowDefinition { Height = new GridLength(1, GridUnitType.Star) });
        main.RowDefinitions.Add(new RowDefinition { Height = GridLength.Auto });
        main.RowDefinitions.Add(new RowDefinition { Height = GridLength.Auto });
        main.RowDefinitions.Add(new RowDefinition { Height = GridLength.Auto });
        root.Children.Add(main);

        // Header
        var header = new Border
        {
            Background = PanelBrush,
            BorderBrush = LineBrush,
            BorderThickness = new Thickness(0, 0, 0, 1),
            Padding = new Thickness(10, 8, 10, 8),
        };
        var headerDock = new DockPanel { LastChildFill = true };
        var title = MakeText("Pi", 15, TextBrush, FontWeights.SemiBold);
        headerDock.Children.Add(title);
        var headerButtons = new StackPanel { Orientation = Orientation.Horizontal, HorizontalAlignment = HorizontalAlignment.Right };
        _stopButton = MakeButton("停止", (_, _) => FireAndForget(StopAsync()));
        _newSessionButton = MakeButton("新建会话", (_, _) => FireAndForget(NewSessionAsync()));
        headerButtons.Children.Add(_stopButton);
        headerButtons.Children.Add(_newSessionButton);
        DockPanel.SetDock(headerButtons, Dock.Right);
        headerDock.Children.Add(headerButtons);
        header.Child = headerDock;
        Grid.SetRow(header, 0);
        main.Children.Add(header);

        // Chat area
        _chatScroll = new ScrollViewer
        {
            VerticalScrollBarVisibility = ScrollBarVisibility.Auto,
            HorizontalScrollBarVisibility = ScrollBarVisibility.Disabled,
            Padding = new Thickness(10, 8, 10, 8),
            Background = BackgroundBrush,
        };
        _chatPanel = new StackPanel { Orientation = Orientation.Vertical };
        _chatScroll.Content = _chatPanel;
        Grid.SetRow(_chatScroll, 1);
        main.Children.Add(_chatScroll);

        // Composer area
        var composer = new StackPanel { Margin = new Thickness(10, 6, 10, 8) };
        _pendingPanel = new StackPanel { Orientation = Orientation.Vertical };
        composer.Children.Add(_pendingPanel);

        _targetPanel = new Border
        {
            Background = PanelBrush,
            BorderBrush = WarningBrush,
            BorderThickness = new Thickness(1),
            CornerRadius = new CornerRadius(4),
            Padding = new Thickness(8),
            Margin = new Thickness(0, 4, 0, 6),
            Visibility = Visibility.Collapsed,
        };
        var targetStack = new StackPanel();
        _targetText = MakeText(string.Empty, 12, TextBrush, FontWeights.SemiBold);
        _targetIdentityText = MakeText(string.Empty, 11, DimBrush);
        var targetButtons = new StackPanel { Orientation = Orientation.Horizontal, Margin = new Thickness(0, 6, 0, 0) };
        targetButtons.Children.Add(MakeButton("确认插入", (_, _) => FireAndForget(ConfirmInsertAsync())));
        targetButtons.Children.Add(MakeButton("取消", (_, _) => CancelInsert()));
        targetStack.Children.Add(_targetText);
        targetStack.Children.Add(_targetIdentityText);
        targetStack.Children.Add(targetButtons);
        _targetPanel.Child = targetStack;
        composer.Children.Add(_targetPanel);

        _notificationBorder = new Border
        {
            Background = PanelBrush,
            CornerRadius = new CornerRadius(4),
            Padding = new Thickness(8, 5, 8, 5),
            Margin = new Thickness(0, 4, 0, 6),
            Visibility = Visibility.Collapsed,
        };
        _notificationText = MakeText(string.Empty, 12, TextBrush);
        _notificationBorder.Child = _notificationText;
        composer.Children.Add(_notificationBorder);

        var inputGrid = new Grid();
        inputGrid.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(1, GridUnitType.Star) });
        inputGrid.ColumnDefinitions.Add(new ColumnDefinition { Width = GridLength.Auto });
        _inputBox = new TextBox
        {
            AcceptsReturn = true,
            TextWrapping = TextWrapping.Wrap,
            MinHeight = 62,
            MaxHeight = 170,
            VerticalScrollBarVisibility = ScrollBarVisibility.Auto,
            Background = ControlBrush,
            Foreground = TextBrush,
            CaretBrush = TextBrush,
            BorderBrush = LineBrush,
            Padding = new Thickness(7),
            FontSize = 13,
        };
        _inputBox.TextChanged += (_, _) =>
        {
            RefreshSendState();
        };
        inputGrid.Children.Add(_inputBox);
        _sendButton = MakeButton("发送", (_, _) => FireAndForget(SendAsync()));
        _sendButton.Margin = new Thickness(6, 0, 0, 0);
        _sendButton.VerticalAlignment = VerticalAlignment.Bottom;
        Grid.SetColumn(_sendButton, 1);
        inputGrid.Children.Add(_sendButton);
        composer.Children.Add(inputGrid);
        composer.Children.Add(MakeText("Ctrl+Enter 发送 · Shift+Enter 换行 · Ctrl+V 可粘贴 PNG 参考图", 10.5, DimBrush));
        Grid.SetRow(composer, 2);
        main.Children.Add(composer);

        // Details panel
        _detailsPanel = new Border
        {
            Background = PanelBrush,
            BorderBrush = LineBrush,
            BorderThickness = new Thickness(0, 1, 0, 1),
            Padding = new Thickness(10, 7, 10, 7),
            Visibility = Visibility.Collapsed,
        };
        var detailsStack = new StackPanel();
        _detailsText = MakeText(string.Empty, 11.5, TextBrush);
        detailsStack.Children.Add(_detailsText);
        _hotkeyButton = MakeButton("更改快捷键", (_, _) => StartHotkeyCapture());
        _hotkeyButton.HorizontalAlignment = HorizontalAlignment.Left;
        _hotkeyButton.Margin = new Thickness(0, 6, 0, 0);
        detailsStack.Children.Add(_hotkeyButton);
        _detailsPanel.Child = detailsStack;
        Grid.SetRow(_detailsPanel, 3);
        main.Children.Add(_detailsPanel);

        // Status bar
        var statusBorder = new Border
        {
            Background = PanelBrush,
            BorderBrush = LineBrush,
            BorderThickness = new Thickness(0, 1, 0, 0),
            Padding = new Thickness(8, 5, 8, 6),
        };
        var statusStack = new StackPanel();
        var statusRow = new WrapPanel { Orientation = Orientation.Horizontal };
        _modelButton = MakeButton("模型不可用", (_, _) => FireAndForget(OpenModelPickerAsync()));
        _thinkingButton = MakeButton("推理 —", (_, _) => FireAndForget(OpenModelPickerAsync()));
        _contextText = MakeText("上下文 —", 11.5, DimBrush);
        _contextText.Margin = new Thickness(4, 5, 4, 0);
        _detailsButton = MakeButton("详情", (_, _) => ToggleDetails());
        statusRow.Children.Add(_modelButton);
        statusRow.Children.Add(_thinkingButton);
        statusRow.Children.Add(_contextText);
        statusRow.Children.Add(_detailsButton);
        statusStack.Children.Add(statusRow);
        _quotaText = MakeText("额度不可用", 11.5, DimBrush);
        _quotaText.Margin = new Thickness(1, 4, 0, 0);
        statusStack.Children.Add(_quotaText);
        statusBorder.Child = statusStack;
        Grid.SetRow(statusBorder, 4);
        main.Children.Add(statusBorder);

        // Model picker overlay
        _modelPickerPanel = new Border
        {
            Background = PanelBrush,
            BorderBrush = LineBrush,
            BorderThickness = new Thickness(1),
            CornerRadius = new CornerRadius(6),
            Padding = new Thickness(10),
            Margin = new Thickness(18),
            VerticalAlignment = VerticalAlignment.Center,
            Visibility = Visibility.Collapsed,
        };
        var pickerGrid = new Grid();
        pickerGrid.RowDefinitions.Add(new RowDefinition { Height = GridLength.Auto });
        pickerGrid.RowDefinitions.Add(new RowDefinition { Height = new GridLength(1, GridUnitType.Star) });
        pickerGrid.RowDefinitions.Add(new RowDefinition { Height = GridLength.Auto });
        pickerGrid.RowDefinitions.Add(new RowDefinition { Height = GridLength.Auto });
        var pickerHeader = new DockPanel();
        pickerHeader.Children.Add(MakeText("选择模型", 13, TextBrush, FontWeights.SemiBold));
        var closeButton = MakeButton("关闭", (_, _) => CloseModelPicker());
        DockPanel.SetDock(closeButton, Dock.Right);
        pickerHeader.Children.Add(closeButton);
        pickerGrid.Children.Add(pickerHeader);
        _modelSearchBox = new TextBox
        {
            Background = ControlBrush,
            Foreground = TextBrush,
            CaretBrush = TextBrush,
            BorderBrush = LineBrush,
            Padding = new Thickness(5),
            Margin = new Thickness(0, 7, 0, 6),
        };
        _modelSearchBox.TextChanged += (_, _) =>
        {
            _modelSearch = _modelSearchBox.Text ?? string.Empty;
            RefreshModels();
        };
        Grid.SetRow(_modelSearchBox, 1);
        _modelSearchBox.VerticalAlignment = VerticalAlignment.Top;
        // Search is placed above the list with a nested grid instead of stretching row 1.
        pickerGrid.RowDefinitions[1] = new RowDefinition { Height = GridLength.Auto };
        pickerGrid.Children.Add(_modelSearchBox);
        var listScroll = new ScrollViewer
        {
            MaxHeight = 260,
            VerticalScrollBarVisibility = ScrollBarVisibility.Auto,
            Margin = new Thickness(0, 0, 0, 6),
        };
        _modelsPanel = new StackPanel();
        listScroll.Content = _modelsPanel;
        Grid.SetRow(listScroll, 2);
        pickerGrid.Children.Add(listScroll);
        var levelsStack = new StackPanel { Margin = new Thickness(0, 4, 0, 0) };
        levelsStack.Children.Add(MakeText("当前模型支持的推理档位", 11.5, DimBrush));
        _levelsPanel = new StackPanel { Orientation = Orientation.Horizontal };
        levelsStack.Children.Add(_levelsPanel);
        var hint = MakeText("切换只影响此伴随会话，下一条消息生效；草稿与附件不会丢失。", 10.5, DimBrush);
        hint.Margin = new Thickness(0, 5, 0, 0);
        levelsStack.Children.Add(hint);
        Grid.SetRow(levelsStack, 3);
        pickerGrid.Children.Add(levelsStack);
        _modelPickerPanel.Child = pickerGrid;
        root.Children.Add(_modelPickerPanel);

        Content = root;
    }

    private static TextBlock MakeText(string text, double size, Brush brush, FontWeight? weight = null) => new()
    {
        Text = text,
        FontSize = size,
        Foreground = brush,
        TextWrapping = TextWrapping.Wrap,
        FontWeight = weight ?? FontWeights.Normal,
    };

    private static Button MakeButton(string text, RoutedEventHandler click)
    {
        var button = new Button
        {
            Content = text,
            FontSize = 12,
            Padding = new Thickness(8, 4, 8, 4),
            Margin = new Thickness(0, 0, 4, 0),
            Background = ControlBrush,
            Foreground = TextBrush,
            BorderBrush = LineBrush,
            BorderThickness = new Thickness(1),
            Cursor = Cursors.Hand,
            HorizontalContentAlignment = HorizontalAlignment.Center,
            VerticalContentAlignment = VerticalAlignment.Center,
        };
        var template = new ControlTemplate(typeof(Button));
        var border = new FrameworkElementFactory(typeof(Border)) { Name = "ButtonChrome" };
        border.SetValue(Border.BackgroundProperty, new TemplateBindingExtension(Button.BackgroundProperty));
        border.SetValue(Border.BorderBrushProperty, new TemplateBindingExtension(Button.BorderBrushProperty));
        border.SetValue(Border.BorderThicknessProperty, new TemplateBindingExtension(Button.BorderThicknessProperty));
        border.SetValue(Border.PaddingProperty, new TemplateBindingExtension(Button.PaddingProperty));
        border.SetValue(Border.CornerRadiusProperty, new CornerRadius(3));
        var presenter = new FrameworkElementFactory(typeof(ContentPresenter));
        presenter.SetValue(ContentPresenter.HorizontalAlignmentProperty, new TemplateBindingExtension(Button.HorizontalContentAlignmentProperty));
        presenter.SetValue(ContentPresenter.VerticalAlignmentProperty, new TemplateBindingExtension(Button.VerticalContentAlignmentProperty));
        presenter.SetValue(System.Windows.Documents.TextElement.ForegroundProperty, new TemplateBindingExtension(Button.ForegroundProperty));
        border.AppendChild(presenter);
        template.VisualTree = border;
        var hover = new Trigger { Property = UIElement.IsMouseOverProperty, Value = true };
        hover.Setters.Add(new Setter(Border.BackgroundProperty, Frozen("#3f434b"), "ButtonChrome"));
        template.Triggers.Add(hover);
        var pressed = new Trigger { Property = Button.IsPressedProperty, Value = true };
        pressed.Setters.Add(new Setter(Border.BackgroundProperty, Frozen("#4b505a"), "ButtonChrome"));
        template.Triggers.Add(pressed);
        var disabled = new Trigger { Property = UIElement.IsEnabledProperty, Value = false };
        disabled.Setters.Add(new Setter(UIElement.OpacityProperty, 0.5, "ButtonChrome"));
        template.Triggers.Add(disabled);
        button.Template = template;
        button.Click += click;
        return button;
    }

    public async Task InitializeAsync()
    {
        if (_initialized)
        {
            return;
        }
        _initialized = true;
        await EnsurePiStartedAsync();
        StartOsIntegration();
        await LoadInitialStateAsync();
        RefreshAll();
    }

    private async Task EnsurePiStartedAsync()
    {
        if (_pi is null)
        {
            SetNotification($"无法启动 Pi：{_piUnavailableReason ?? "未配置 Pi。"}", true);
            return;
        }
        try
        {
            if (!_pi.IsRunning)
            {
                await _pi.StartAsync();
            }
        }
        catch (Exception ex)
        {
            SetNotification($"无法启动 Pi：{ex.Message}", true);
        }
    }

    private async Task LoadInitialStateAsync()
    {
        if (_pi is null)
        {
            RefreshStatusOnly();
            return;
        }
        _gitBranch = GitWorkspaceInfo.TryGetBranch(_options.WorkspacePath);
        if (!_pi.IsRunning)
        {
            RefreshAll();
            return;
        }
        try
        {
            await RefreshStateAsync();
            await RefreshModelsAsync(silent: true);
            await RefreshThinkingLevelsAsync(silent: true);
            await RefreshStatsAsync(silent: true);
        }
        catch (Exception ex)
        {
            SetNotification($"读取 Pi 状态失败：{ex.Message}", true);
        }
    }

    private void StartOsIntegration()
    {
        if (_osIntegrationStarted)
        {
            return;
        }
        _osIntegrationStarted = true;

        if (_options.EnableTray)
        {
            CreateTrayIcon();
        }
        if (_options.EnableWindowTracking || _foreground is not Win32ForegroundMonitor)
        {
            _foreground.Changed += OnForegroundChanged;
            _foreground.Start();
        }
        if (_options.EnableHotkey || _hotkeys is not Win32HotkeyService)
        {
            _hotkeys.Attach(this, OnHotkeyPressed);
            var current = _foreground.Current;
            _hotkeys.SetEligible(current.IsLigma || current.IsCompanion);
        }
        ApplyForegroundState(_foreground.Current);
    }

    private void CreateTrayIcon()
    {
        if (_trayIcon is not null)
        {
            return;
        }
        _trayMenu = new System.Windows.Forms.ContextMenuStrip();
        var showItem = new System.Windows.Forms.ToolStripMenuItem("显示 Pi 伴随窗口");
        showItem.Click += (_, _) => ShowFromTray();
        var exitItem = new System.Windows.Forms.ToolStripMenuItem("退出 Pi 伴随窗口");
        exitItem.Click += (_, _) => ExitFromTray();
        _trayMenu.Items.Add(showItem);
        _trayMenu.Items.Add(exitItem);
        _trayIcon = new System.Windows.Forms.NotifyIcon
        {
            Text = "Pi 伴随窗口",
            Icon = System.Drawing.SystemIcons.Application,
            ContextMenuStrip = _trayMenu,
            Visible = true,
        };
        _trayIcon.DoubleClick += (_, _) => ShowFromTray();
    }

    private void ShowFromTray()
    {
        if (!Dispatcher.CheckAccess())
        {
            Dispatcher.BeginInvoke(ShowFromTray);
            return;
        }
        _desiredVisible = true;
        ShowCompanion(activate: true, focusInput: true);
        RefreshAll();
    }

    private void ExitFromTray()
    {
        if (!Dispatcher.CheckAccess())
        {
            Dispatcher.BeginInvoke(ExitFromTray);
            return;
        }
        _exiting = true;
        Close();
        ExitRequested?.Invoke();
    }

    private void OnForegroundChanged(ForegroundState state)
    {
        if (!Dispatcher.CheckAccess())
        {
            Dispatcher.BeginInvoke(() => OnForegroundChanged(state));
            return;
        }
        ApplyForegroundState(state);
    }

    private void ApplyForegroundState(ForegroundState state)
    {
        var inGroup = state.IsLigma || state.IsCompanion;
        _hotkeys.SetEligible(state.IsCompanion || (state.IsLigma && !state.IsLigmaMinimized));
        if (!inGroup)
        {
            if (IsVisible)
            {
                HideCompanion(returnFocusToLigma: false);
            }
            return;
        }
        if (state.IsCompanion)
        {
            return;
        }
        if (state.IsLigmaMinimized)
        {
            if (IsVisible)
            {
                HideCompanion(returnFocusToLigma: false);
            }
            return;
        }
        if (state.IsLigma && _desiredVisible && !IsVisible)
        {
            ShowCompanion(activate: false, focusInput: false);
        }
    }

    private void OnHotkeyPressed()
    {
        if (!Dispatcher.CheckAccess())
        {
            Dispatcher.BeginInvoke(OnHotkeyPressed);
            return;
        }
        var current = _foreground.Current;
        if (!current.IsLigma && !current.IsCompanion)
        {
            return;
        }
        if (IsVisible && _desiredVisible)
        {
            _desiredVisible = false;
            HideCompanion(returnFocusToLigma: true);
        }
        else
        {
            _desiredVisible = true;
            ShowCompanion(activate: true, focusInput: true);
        }
        RefreshAll();
    }

    private void ShowCompanion(bool activate, bool focusInput)
    {
        ShowActivated = activate;
        if (!IsVisible)
        {
            Show();
        }
        if (activate)
        {
            Activate();
            if (focusInput)
            {
                _inputBox.Focus();
                Keyboard.Focus(_inputBox);
                _focusLocation = "Input";
            }
        }
        RefreshAll();
    }

    private void HideCompanion(bool returnFocusToLigma)
    {
        if (IsVisible)
        {
            Hide();
        }
        if (returnFocusToLigma)
        {
            _foreground.FocusLigma();
            _focusLocation = "Canvas";
        }
        else
        {
            _focusLocation = "Other";
        }
        RefreshAll();
    }

    private void OnHotkeyRegistrationFailed(string message)
    {
        if (!Dispatcher.CheckAccess())
        {
            Dispatcher.BeginInvoke(() => OnHotkeyRegistrationFailed(message));
            return;
        }
        SetNotification(message, true);
        RefreshAll();
    }

    private void OnWindowPreviewKeyDown(object sender, KeyEventArgs e)
    {
        if (_capturingHotkey)
        {
            e.Handled = true;
            var pressedKey = e.Key == Key.System ? e.SystemKey : e.Key;
            if (pressedKey == Key.Escape)
            {
                _capturingHotkey = false;
                SetNotification("已取消更改快捷键。", false);
                RefreshAll();
                return;
            }
            if (pressedKey is Key.LeftCtrl or Key.RightCtrl or Key.LeftAlt or Key.RightAlt
                or Key.LeftShift or Key.RightShift or Key.LWin or Key.RWin)
            {
                return;
            }
            var gesture = HotkeyGesture.FromWpfKey(Keyboard.Modifiers, pressedKey);
            if (gesture is null)
            {
                SetNotification("快捷键需包含 Ctrl、Alt 或 Win，并使用字母、数字或 F1–F24。", true);
                RefreshAll();
                return;
            }
            FireAndForget(ChangeHotkeyAfterCaptureAsync(gesture.ToString()));
            return;
        }

        if (e.Key == Key.Escape && _modelPickerOpen)
        {
            CloseModelPicker();
            e.Handled = true;
            return;
        }
        if (e.Key == Key.V && Keyboard.Modifiers == ModifierKeys.Control)
        {
            var pasted = SystemClipboard.ReadPng();
            if (pasted is not null)
            {
                AddPendingAttachment(pasted);
                SetNotification("已粘贴参考图，点击发送后才会提交给 Pi。", false);
                RefreshAll();
                e.Handled = true;
            }
            return;
        }
        if (e.Key == Key.Enter && Keyboard.Modifiers == ModifierKeys.Control)
        {
            e.Handled = true;
            FireAndForget(SendAsync());
        }
    }

    private void OnWindowClosing(object? sender, CancelEventArgs e)
    {
        if (_exiting)
        {
            return;
        }
        e.Cancel = true;
        _desiredVisible = false;
        HideCompanion(returnFocusToLigma: true);
    }

    private void OnWindowClosed(object? sender, EventArgs e)
    {
        DisposeResources();
    }

    public void DisposeResources()
    {
        if (_disposedResources)
        {
            return;
        }
        _disposedResources = true;
        try
        {
            _foreground.Changed -= OnForegroundChanged;
            _foreground.Dispose();
        }
        catch (Exception) { }
        try
        {
            _hotkeys.RegistrationFailed -= OnHotkeyRegistrationFailed;
            _hotkeys.Dispose();
        }
        catch (Exception) { }
        if (_pi is not null)
        {
            _pi.RecordReceived -= OnPiRecord;
            _pi.ProcessExited -= OnPiProcessExited;
            try
            {
                _pi.DisposeAsync().AsTask().Wait(TimeSpan.FromSeconds(4));
            }
            catch (Exception) { }
        }
        if (_bridge is IDisposable disposableBridge)
        {
            try { disposableBridge.Dispose(); } catch (Exception) { }
        }
        try
        {
            _trayIcon?.Dispose();
            _trayIcon = null;
            _trayMenu?.Dispose();
            _trayMenu = null;
        }
        catch (Exception) { }
    }

    private void FireAndForget(Func<Task> action)
    {
        _ = RunSafelyAsync(action);
    }

    private void FireAndForget(Task task)
    {
        _ = RunSafelyAsync(() => task);
    }

    private async Task RunSafelyAsync(Func<Task> action)
    {
        try
        {
            await action();
        }
        catch (Exception ex)
        {
            SetNotification(ex.Message, true);
            RefreshAll();
        }
    }

    private void RefreshSendState()
    {
        if (_sendButton is null)
        {
            return;
        }
        var hasContent = !string.IsNullOrWhiteSpace(DraftText) || PendingAttachments.Count > 0;
        _sendButton.IsEnabled = !_busy && !_sending && hasContent;
        _stopButton.IsEnabled = _busy && !_stopping;
        _newSessionButton.IsEnabled = !_busy && !_sending && !_switchingModel;
        _modelButton.IsEnabled = !_busy && !_sending && !_switchingModel;
        _thinkingButton.IsEnabled = !_busy && !_sending && !_switchingModel;
    }

    private void RefreshStatusOnly()
    {
        if (_modelButton is null)
        {
            return;
        }
        _modelButton.Content = _modelLabel;
        _thinkingButton.Content = $"推理 {_thinkingLabel}";
        _contextText.Text = _contextSummary;
        _usage = _usage ?? SubscriptionUsage.Unavailable;
        _quotaText.Text = _usage.Summary;
        _detailsButton.Content = IsDetailsOpen ? "收起详情" : "详情";
        _detailsPanel.Visibility = IsDetailsOpen ? Visibility.Visible : Visibility.Collapsed;
        _detailsText.Text = DetailsText;
        _hotkeyButton.Content = _capturingHotkey ? "等待按键…" : "更改快捷键";
    }

    public void ToggleDetails()
    {
        IsDetailsOpen = !IsDetailsOpen;
        RefreshAll();
    }

    private void RefreshAll()
    {
        RefreshChat();
        RefreshPending();
        RefreshTarget();
        RefreshNotification();
        RefreshStatusOnly();
        RefreshModels();
        RefreshSendState();
    }

    private void RefreshChat()
    {
        if (_chatPanel is null)
        {
            return;
        }
        _chatPanel.Children.Clear();
        if (Messages.Count == 0)
        {
            var empty = MakeText("在 Ligma 复制参考图后，在这里按 Ctrl+V 粘贴；点击发送后由 Pi 处理。", 12, DimBrush);
            empty.Margin = new Thickness(0, 12, 0, 0);
            _chatPanel.Children.Add(empty);
        }
        foreach (var entry in Messages)
        {
            var bubble = new Border
            {
                Background = entry.Role == "user" ? UserBrush : AssistantBrush,
                CornerRadius = new CornerRadius(5),
                Padding = new Thickness(8, 6, 8, 7),
                Margin = new Thickness(0, 0, 0, 7),
            };
            var stack = new StackPanel();
            var headerText = entry.Header + (entry.IsStreaming ? " · 生成中" : string.Empty);
            var header = MakeText(headerText, 10.5, entry.IsError ? ErrorBrush : DimBrush, FontWeights.SemiBold);
            stack.Children.Add(header);

            if (entry.ToolCalls.Count > 0)
            {
                foreach (var call in entry.ToolCalls)
                {
                    var expander = new Expander
                    {
                        Header = $"工具 {call.Name} · {call.Status}",
                        IsExpanded = false,
                        Foreground = DimBrush,
                        Margin = new Thickness(0, 3, 0, 2),
                        Content = MakeText(string.IsNullOrWhiteSpace(call.ResultText)
                            ? call.ArgumentsJson
                            : $"{call.ArgumentsJson}{Environment.NewLine}{call.ResultText}", 11, DimBrush),
                    };
                    stack.Children.Add(expander);
                }
            }

            if (!string.IsNullOrEmpty(entry.Text))
            {
                var text = MakeText(entry.Text, 13, entry.IsError ? ErrorBrush : TextBrush);
                text.Margin = new Thickness(0, 3, 0, 0);
                stack.Children.Add(text);
            }
            foreach (var image in entry.Images)
            {
                stack.Children.Add(BuildImageBlock(image, entry.CanInsertImages));
            }
            bubble.Child = stack;
            _chatPanel.Children.Add(bubble);
        }
        _chatScroll?.Dispatcher.BeginInvoke(() =>
        {
            try { _chatScroll?.ScrollToEnd(); } catch (Exception) { }
        }, DispatcherPriority.Background);
    }

    private FrameworkElement BuildImageBlock(ImageAttachment image, bool canInsert)
    {
        var stack = new StackPanel { Margin = new Thickness(0, 5, 0, 0) };
        var preview = new Image
        {
            Source = image.Preview,
            MaxWidth = 330,
            MaxHeight = 250,
            Stretch = Stretch.Uniform,
            HorizontalAlignment = HorizontalAlignment.Left,
        };
        stack.Children.Add(preview);
        stack.Children.Add(MakeText($"{image.Name} · {image.SizeLabel}", 10.5, DimBrush));
        if (canInsert)
        {
            var buttons = new StackPanel { Orientation = Orientation.Horizontal, Margin = new Thickness(0, 4, 0, 0) };
            buttons.Children.Add(MakeButton("插入当前页面", (_, _) => FireAndForget(() => InsertImageAsync(image))));
            buttons.Children.Add(MakeButton("复制图片", (_, _) => CopyImage(image)));
            stack.Children.Add(buttons);
        }
        return stack;
    }

    private void RefreshPending()
    {
        if (_pendingPanel is null)
        {
            return;
        }
        _pendingPanel.Children.Clear();
        _pendingPanel.Visibility = PendingAttachments.Count == 0 ? Visibility.Collapsed : Visibility.Visible;
        if (PendingAttachments.Count == 0)
        {
            return;
        }
        _pendingPanel.Children.Add(MakeText("待发送附件", 11, DimBrush));
        var wrap = new WrapPanel { Orientation = Orientation.Horizontal };
        foreach (var attachment in PendingAttachments)
        {
            var item = new Border
            {
                Background = PanelBrush,
                BorderBrush = LineBrush,
                BorderThickness = new Thickness(1),
                CornerRadius = new CornerRadius(4),
                Padding = new Thickness(5),
                Margin = new Thickness(0, 3, 6, 3),
            };
            var stack = new StackPanel { Width = 92 };
            stack.Children.Add(new Image
            {
                Source = attachment.Preview,
                Width = 86,
                Height = 64,
                Stretch = Stretch.Uniform,
            });
            stack.Children.Add(MakeText(attachment.SizeLabel, 10, DimBrush));
            var remove = MakeButton("移除", (_, _) => RemoveAttachment(attachment));
            remove.HorizontalAlignment = HorizontalAlignment.Left;
            remove.Margin = new Thickness(0, 2, 0, 0);
            stack.Children.Add(remove);
            item.Child = stack;
            wrap.Children.Add(item);
        }
        _pendingPanel.Children.Add(wrap);
    }

    private void RefreshTarget()
    {
        if (_targetPanel is null)
        {
            return;
        }
        var hasTarget = _pendingInsertImage is not null && _pendingInsertTarget is not null;
        _targetPanel.Visibility = hasTarget ? Visibility.Visible : Visibility.Collapsed;
        if (hasTarget)
        {
            _targetText.Text = $"回贴目标：{_pendingInsertTarget!.DisplayLabel}";
            _targetIdentityText.Text = PendingTargetIdentityText;
        }
    }

    private void RefreshNotification()
    {
        if (_notificationBorder is null)
        {
            return;
        }
        _notificationBorder.Visibility = string.IsNullOrEmpty(_notification) ? Visibility.Collapsed : Visibility.Visible;
        _notificationText.Text = _notification;
        _notificationText.Foreground = _notificationIsError ? ErrorBrush : TextBrush;
        _notificationBorder.Background = _notificationIsError ? Frozen("#37272a") : PanelBrush;
    }

    private void RefreshModels()
    {
        if (_modelsPanel is null)
        {
            return;
        }
        _modelPickerPanel.Visibility = _modelPickerOpen ? Visibility.Visible : Visibility.Collapsed;
        if (!_modelPickerOpen)
        {
            return;
        }
        if (!string.Equals(_modelSearchBox.Text, _modelSearch, StringComparison.Ordinal))
        {
            _modelSearchBox.Text = _modelSearch;
        }
        _modelsPanel.Children.Clear();
        var filtered = FilteredModels;
        if (filtered.Count == 0)
        {
            _modelsPanel.Children.Add(MakeText(_models.Count == 0 ? "暂无可用模型。" : "没有匹配的模型。", 12, DimBrush));
        }
        foreach (var option in filtered)
        {
            var selected = string.Equals(option.Provider, _currentProvider, StringComparison.Ordinal)
                && string.Equals(option.Id, _currentModelId, StringComparison.Ordinal);
            var button = MakeButton((selected ? "● " : string.Empty) + option.DisplayLabel, (_, _) => FireAndForget(() => SelectModelAsync(option.Provider, option.Id)));
            button.HorizontalAlignment = HorizontalAlignment.Stretch;
            button.HorizontalContentAlignment = HorizontalAlignment.Left;
            button.Margin = new Thickness(0, 2, 0, 2);
            _modelsPanel.Children.Add(button);
        }
        _levelsPanel.Children.Clear();
        if (_availableThinkingLevels.Count == 0)
        {
            _levelsPanel.Children.Add(MakeText("—", 12, DimBrush));
        }
        foreach (var level in _availableThinkingLevels)
        {
            var selected = string.Equals(level, _thinkingLabel, StringComparison.Ordinal);
            var button = MakeButton((selected ? "● " : string.Empty) + level,
                (_, _) => FireAndForget(() => SelectThinkingLevelAsync(level)));
            _levelsPanel.Children.Add(button);
        }
    }

    private bool MatchesModelSearch(ModelOption option)
    {
        if (string.IsNullOrWhiteSpace(_modelSearch))
        {
            return true;
        }
        var query = _modelSearch.Trim();
        return option.Id.Contains(query, StringComparison.OrdinalIgnoreCase)
            || option.Name.Contains(query, StringComparison.OrdinalIgnoreCase)
            || option.Provider.Contains(query, StringComparison.OrdinalIgnoreCase);
    }

    private string BuildDetailsText()
    {
        var lines = new List<string>
        {
            $"工作区：{_options.WorkspacePath}",
            $"Git 分支：{_gitBranch ?? "—"}",
            $"会话：{_sessionName ?? "未命名会话"}{(_sessionId is null ? string.Empty : $"（{ShortId(_sessionId)}）")}",
            $"模型：{_modelLabel} · 推理 {_thinkingLabel}",
        };
        if (_stats is { HasTokens: true })
        {
            lines.Add($"Token：输入 {FormatNumber(_stats.Input)} · 输出 {FormatNumber(_stats.Output)} · 缓存读 {FormatNumber(_stats.CacheRead)} · 写 {FormatNumber(_stats.CacheWrite)}");
        }
        else
        {
            lines.Add("Token：—");
        }
        var hitRate = CacheHitRate();
        lines.Add($"缓存命中率：{(hitRate is null ? "暂无" : SubscriptionUsage.FormatPercent(hitRate.Value) + "%")}");
        lines.Add(_stats is { HasCost: true }
            ? $"估算费用：${_stats.Cost.ToString("0.0000", System.Globalization.CultureInfo.InvariantCulture)}"
            : "估算费用：—");
        lines.Add(_contextSummary);
        lines.Add(_usage.Details);
        lines.Add($"快捷键：{_hotkeys.Shortcut}");
        return string.Join(Environment.NewLine, lines);
    }

    private double? CacheHitRate()
    {
        if (_lastAssistantUsage is not { } usage)
        {
            return null;
        }
        var denominator = usage.Input + usage.CacheRead + usage.CacheWrite;
        return denominator > 0 ? usage.CacheRead / denominator * 100d : null;
    }

    private static string FormatNumber(double value)
        => Math.Round(value).ToString(System.Globalization.CultureInfo.InvariantCulture);

    private static string ShortId(string id) => id.Length <= 8 ? id : id[..8];

    private void SetNotification(string message, bool isError)
    {
        _notification = message ?? string.Empty;
        _notificationIsError = isError;
    }

    private void AddPendingAttachment(ImageAttachment attachment)
    {
        PendingAttachments.Add(attachment);
    }

    public Task RemoveAttachment(ImageAttachment attachment)
    {
        PendingAttachments.Remove(attachment);
        RefreshAll();
        return Task.CompletedTask;
    }

    public Task<bool> PasteFromClipboardAsync()
    {
        var pasted = SystemClipboard.ReadPng();
        if (pasted is null)
        {
            return Task.FromResult(false);
        }
        AddPendingAttachment(pasted);
        SetNotification("已粘贴参考图，点击发送后才会提交给 Pi。", false);
        RefreshAll();
        return Task.FromResult(true);
    }

    public void StartHotkeyCapture()
    {
        _capturingHotkey = true;
        SetNotification("请按下新的快捷键（需包含 Ctrl、Alt 或 Win），按 Esc 取消。", false);
        RefreshAll();
    }

    public Task<bool> ChangeHotkeyAsync(string shortcut)
    {
        if (!_hotkeys.TryChange(shortcut, out var error))
        {
            SetNotification(error ?? "无法更改快捷键，已保留原快捷键。", true);
            RefreshAll();
            return Task.FromResult(false);
        }
        _settings.Hotkey = _hotkeys.Shortcut;
        _settings.Save();
        _capturingHotkey = false;
        SetNotification($"快捷键已改为 {_hotkeys.Shortcut}。", false);
        RefreshAll();
        return Task.FromResult(true);
    }

    private async Task<bool> ChangeHotkeyAfterCaptureAsync(string shortcut)
    {
        return await ChangeHotkeyAsync(shortcut);
    }

    private void RefreshStateFromJson(System.Text.Json.JsonElement data)
    {
        if (data.TryGetProperty("model", out var model) && model.ValueKind == System.Text.Json.JsonValueKind.Object)
        {
            _currentProvider = ReadString(model, "provider");
            _currentModelId = ReadString(model, "id");
            _modelLabel = !string.IsNullOrWhiteSpace(_currentModelId)
                ? _currentModelId!
                : ReadString(model, "name") ?? "模型不可用";
        }
        if (data.TryGetProperty("thinkingLevel", out var thinking) && thinking.ValueKind == System.Text.Json.JsonValueKind.String)
        {
            _thinkingLabel = thinking.GetString() ?? "—";
        }
        _sessionId = ReadString(data, "sessionId") ?? _sessionId;
        _sessionName = ReadString(data, "sessionName");
        if (data.TryGetProperty("isStreaming", out var streaming) && streaming.ValueKind == System.Text.Json.JsonValueKind.True)
        {
            _busy = true;
        }
    }

    private static string? ReadString(System.Text.Json.JsonElement element, string name)
        => element.TryGetProperty(name, out var value) && value.ValueKind == System.Text.Json.JsonValueKind.String
            ? value.GetString()
            : null;

    private static double? ReadNumber(System.Text.Json.JsonElement element, string name)
    {
        if (!element.TryGetProperty(name, out var value) || value.ValueKind != System.Text.Json.JsonValueKind.Number)
        {
            return null;
        }
        return value.TryGetDouble(out var number) && double.IsFinite(number) ? number : null;
    }
}
