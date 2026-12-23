using System.Collections.Generic;
using System.Text.Json;

namespace MyFigma.Companion.Tests;

public sealed class FakePiBackend : IPiBackend
{
    public bool IsRunning { get; private set; } = true;
    public event Action<JsonElement>? RecordReceived;
    public event Action<string>? ProcessExited;

    public sealed record RecordedRequest(string Type, IReadOnlyDictionary<string, object?>? Payload);

    public List<RecordedRequest> Requests { get; } = [];
    public List<IReadOnlyDictionary<string, object?>> RawSent { get; } = [];
    public List<ModelOption> Models { get; set; } =
    [
        new ModelOption("p", "model-a", "模型 A", 200000),
        new ModelOption("q", "model-b", "模型 B", 128000),
    ];
    public Dictionary<string, List<string>> LevelsByModel { get; } = new()
    {
        ["model-a"] = ["off", "medium", "high"],
        ["model-b"] = ["low", "high"],
    };
    public string CurrentProvider { get; set; } = "p";
    public string CurrentModelId { get; set; } = "model-a";
    public string ThinkingLevel { get; set; } = "high";
    public string SessionId { get; set; } = "sess-1";
    public string? SessionName { get; set; } = "设计会话";
    public int SessionCounter { get; set; } = 1;
    public bool FailSetModel { get; set; }
    public string? SetModelError { get; set; }
    public bool FailSetThinking { get; set; }
    public string? SetThinkingError { get; set; }
    public bool FailPrompt { get; set; }
    public string? PromptError { get; set; }
    public string PromptDisposition { get; set; } = "started";
    public bool NewSessionCancelled { get; set; }
    public JsonElement? StatsOverride { get; set; }
    public List<JsonElement> Messages { get; } = [];
    public string? LastPromptText { get; private set; }
    public string? LastPromptModel { get; private set; }
    public string? LastPromptThinking { get; private set; }
    public List<IReadOnlyDictionary<string, object?>?> PromptPayloads { get; } = [];

    public int PromptCount => Requests.Count(r => r.Type == "prompt");
    public IEnumerable<RecordedRequest> RequestsOf(string type) => Requests.Where(r => r.Type == type);

    public Task StartAsync(CancellationToken cancellationToken = default)
    {
        IsRunning = true;
        return Task.CompletedTask;
    }

    public Task SendAsync(IReadOnlyDictionary<string, object?> record, CancellationToken cancellationToken = default)
    {
        RawSent.Add(record);
        return Task.CompletedTask;
    }

    public void Emit(object record)
    {
        var element = JsonSerializer.SerializeToElement(record);
        RecordReceived?.Invoke(element);
    }

    public void EmitElement(JsonElement record)
    {
        RecordReceived?.Invoke(record);
    }

    public void EmitUsage(string statusText)
    {
        Emit(new Dictionary<string, object?>
        {
            ["type"] = "extension_ui_request",
            ["id"] = Guid.NewGuid().ToString("N"),
            ["method"] = "setStatus",
            ["statusKey"] = SubscriptionUsageParser.StatusKey,
            ["statusText"] = statusText,
        });
    }

    public void EmitExited(string message = "Pi 进程已退出（代码 1）。")
    {
        IsRunning = false;
        ProcessExited?.Invoke(message);
    }

    public Task<PiCommandResult> RequestAsync(
        string type,
        IReadOnlyDictionary<string, object?>? payload = null,
        TimeSpan? timeout = null,
        CancellationToken cancellationToken = default)
    {
        Requests.Add(new RecordedRequest(type, payload));
        switch (type)
        {
            case "get_state":
                return Task.FromResult(PiCommandResult.Ok(JsonSerializer.SerializeToElement(new Dictionary<string, object?>
                {
                    ["model"] = ModelJson(CurrentProvider, CurrentModelId),
                    ["thinkingLevel"] = ThinkingLevel,
                    ["isStreaming"] = false,
                    ["isCompacting"] = false,
                    ["sessionId"] = SessionId,
                    ["sessionName"] = SessionName,
                    ["sessionFile"] = SessionName is null ? null : $"C:\\sessions\\{SessionId}.jsonl",
                })));
            case "get_available_models":
                return Task.FromResult(PiCommandResult.Ok(JsonSerializer.SerializeToElement(new Dictionary<string, object?>
                {
                    ["models"] = Models.Select(m => new Dictionary<string, object?>
                    {
                        ["provider"] = m.Provider,
                        ["id"] = m.Id,
                        ["name"] = m.Name,
                        ["contextWindow"] = m.ContextWindow,
                    }).ToList(),
                })));
            case "get_available_thinking_levels":
                return Task.FromResult(PiCommandResult.Ok(JsonSerializer.SerializeToElement(new Dictionary<string, object?>
                {
                    ["levels"] = CurrentLevels(),
                })));
            case "get_session_stats":
                return Task.FromResult(PiCommandResult.Ok(StatsOverride ?? DefaultStats()));
            case "get_messages":
                return Task.FromResult(PiCommandResult.Ok(JsonSerializer.SerializeToElement(new Dictionary<string, object?>
                {
                    ["messages"] = Messages,
                })));
            case "set_model":
            {
                var provider = payload?.GetValueOrDefault("provider") as string ?? string.Empty;
                var modelId = payload?.GetValueOrDefault("modelId") as string ?? string.Empty;
                if (FailSetModel)
                {
                    return Task.FromResult(PiCommandResult.Fail(SetModelError ?? "Model not found"));
                }
                var model = Models.FirstOrDefault(m => m.Provider == provider && m.Id == modelId);
                if (model is null)
                {
                    return Task.FromResult(PiCommandResult.Fail($"Model not found: {provider}/{modelId}"));
                }
                CurrentProvider = provider;
                CurrentModelId = modelId;
                var levels = CurrentLevels();
                ThinkingLevel = levels.Contains("medium") ? "medium" : levels.FirstOrDefault() ?? "off";
                return Task.FromResult(PiCommandResult.Ok(JsonSerializer.SerializeToElement(ModelMap(model))));
            }
            case "set_thinking_level":
            {
                var level = payload?.GetValueOrDefault("level") as string ?? string.Empty;
                if (FailSetThinking)
                {
                    return Task.FromResult(PiCommandResult.Fail(SetThinkingError ?? "Thinking level not supported"));
                }
                if (!CurrentLevels().Contains(level))
                {
                    return Task.FromResult(PiCommandResult.Fail("Thinking level not supported"));
                }
                ThinkingLevel = level;
                return Task.FromResult(PiCommandResult.Ok());
            }
            case "prompt":
            {
                PromptPayloads.Add(payload);
                LastPromptText = payload?.GetValueOrDefault("message") as string;
                LastPromptModel = CurrentModelId;
                LastPromptThinking = ThinkingLevel;
                if (FailPrompt)
                {
                    return Task.FromResult(PiCommandResult.Fail(PromptError ?? "prompt rejected"));
                }
                return Task.FromResult(PiCommandResult.Ok(JsonSerializer.SerializeToElement(new Dictionary<string, object?>
                {
                    ["disposition"] = PromptDisposition,
                })));
            }
            case "abort":
            case "clear_queue":
                return Task.FromResult(PiCommandResult.Ok());
            case "new_session":
            {
                if (NewSessionCancelled)
                {
                    return Task.FromResult(PiCommandResult.Ok(JsonSerializer.SerializeToElement(new Dictionary<string, object?>
                    {
                        ["cancelled"] = true,
                    })));
                }
                SessionCounter++;
                SessionId = $"sess-{SessionCounter}";
                SessionName = null;
                Messages.Clear();
                return Task.FromResult(PiCommandResult.Ok(JsonSerializer.SerializeToElement(new Dictionary<string, object?>
                {
                    ["cancelled"] = false,
                })));
            }
            default:
                return Task.FromResult(PiCommandResult.Fail($"unknown command: {type}"));
        }
    }

    private List<string> CurrentLevels()
        => LevelsByModel.TryGetValue(CurrentModelId, out var levels) ? levels : ["off"];

    private object ModelJson(string provider, string id)
    {
        var model = Models.FirstOrDefault(m => m.Provider == provider && m.Id == id)
            ?? new ModelOption(provider, id, id, null);
        return ModelMap(model);
    }

    private static Dictionary<string, object?> ModelMap(ModelOption model) => new()
    {
        ["provider"] = model.Provider,
        ["id"] = model.Id,
        ["name"] = model.Name,
        ["contextWindow"] = model.ContextWindow,
    };

    private static JsonElement DefaultStats() => JsonSerializer.SerializeToElement(new Dictionary<string, object?>
    {
        ["tokens"] = new Dictionary<string, object?>
        {
            ["input"] = 1000,
            ["output"] = 200,
            ["cacheRead"] = 300,
            ["cacheWrite"] = 50,
            ["total"] = 1550,
        },
        ["cost"] = 0.0123,
        ["contextUsage"] = new Dictionary<string, object?>
        {
            ["tokens"] = 50000,
            ["contextWindow"] = 500000,
            ["percent"] = 10.0,
        },
    });

    public ValueTask DisposeAsync()
    {
        IsRunning = false;
        return ValueTask.CompletedTask;
    }
}

public sealed class FakeFigwrightBridge : IFigwrightBridge
{
    public BridgeTargetIdentity? CurrentTarget { get; private set; } = new("sess-a", "同名稿", "page-a", "Page A", "0.7.0");
    public string? TargetError { get; set; }
    public string? InsertError { get; set; }
    public bool InsertOutcomeUnknown { get; set; }
    public List<BridgeTargetIdentity> Queries { get; } = [];
    public List<(BridgeTargetIdentity Target, byte[] Bytes)> InsertRequests { get; } = [];
    public List<(BridgeTargetIdentity Target, byte[] Bytes)> InsertAttempts { get; } = [];
    public Dictionary<string, List<string>> Pages { get; } = new();
    public List<string> Selection { get; } = ["existing-layer-a", "existing-layer-b"];
    private int _nodeCounter;

    public void SetTarget(string sessionId, string fileName, string pageId, string pageName, string pluginVersion = "0.7.0")
        => CurrentTarget = new BridgeTargetIdentity(sessionId, fileName, pageId, pageName, pluginVersion);

    public void Disconnect() => CurrentTarget = null;

    public static string Key(BridgeTargetIdentity target) => $"{target.SessionId}/{target.PageId}";

    public int LayerCount(string sessionId, string pageId)
        => Pages.TryGetValue($"{sessionId}/{pageId}", out var layers) ? layers.Count : 0;

    public IReadOnlyList<string> LayersFor(string sessionId, string pageId)
        => Pages.TryGetValue($"{sessionId}/{pageId}", out var layers) ? layers : [];

    public void AddExistingLayer(string sessionId, string pageId, string name)
    {
        var key = $"{sessionId}/{pageId}";
        if (!Pages.TryGetValue(key, out var list))
        {
            list = [];
            Pages[key] = list;
        }
        list.Add(name);
    }

    public Task<BridgeTargetResult> GetCurrentTargetAsync(CancellationToken cancellationToken = default)
    {
        if (TargetError is not null)
        {
            return Task.FromResult(BridgeTargetResult.Fail(TargetError));
        }
        if (CurrentTarget is null)
        {
            return Task.FromResult(BridgeTargetResult.Fail("没有已连接的 Figma 文件。请在官方 Ligma 打开可编辑的文件并确认 Figwright 已连接。"));
        }
        Queries.Add(CurrentTarget);
        return Task.FromResult(BridgeTargetResult.Success(CurrentTarget));
    }

    public Task<BridgeInsertResult> InsertImageAsync(BridgeTargetIdentity confirmedTarget, ImageAttachment image, CancellationToken cancellationToken = default)
    {
        InsertAttempts.Add((confirmedTarget, image.PngBytes));
        if (TargetError is not null)
        {
            return Task.FromResult(BridgeInsertResult.Fail(TargetError));
        }
        var current = CurrentTarget;
        if (current is null
            || current.SessionId != confirmedTarget.SessionId
            || current.PageId != confirmedTarget.PageId
            || !string.Equals(current.FileName, confirmedTarget.FileName, StringComparison.Ordinal))
        {
            return Task.FromResult(BridgeInsertResult.Fail($"回贴目标已变化，未执行写入。"));
        }
        if (InsertError is not null)
        {
            return Task.FromResult(BridgeInsertResult.Fail(InsertError, InsertOutcomeUnknown));
        }
        InsertRequests.Add((confirmedTarget, image.PngBytes));
        var key = Key(confirmedTarget);
        if (!Pages.TryGetValue(key, out var layers))
        {
            layers = [];
            Pages[key] = layers;
        }
        var nodeId = $"new-layer-{++_nodeCounter}";
        layers.Add(nodeId);
        return Task.FromResult(BridgeInsertResult.Ok(nodeId));
    }
}

public enum ForegroundKind
{
    Other,
    Ligma,
    Companion,
}

public sealed class FakeForegroundMonitor : IForegroundMonitor
{
    public ForegroundState Current { get; private set; } = StateFor(ForegroundKind.Other);
    public event Action<ForegroundState>? Changed;
    public int FocusLigmaCalls { get; private set; }
    public bool Started { get; private set; }

    public void Start() => Started = true;

    public void Set(ForegroundKind kind, bool ligmaMinimized = false)
    {
        Current = StateFor(kind, ligmaMinimized);
        Changed?.Invoke(Current);
    }

    public void FocusLigma() => FocusLigmaCalls++;

    public void Dispose() { }

    private static ForegroundState StateFor(ForegroundKind kind, bool ligmaMinimized = false) => kind switch
    {
        ForegroundKind.Ligma => new ForegroundState(new IntPtr(0x1101), 4242, "ligma", true, false, ligmaMinimized),
        ForegroundKind.Companion => new ForegroundState(new IntPtr(0x1102), Environment.ProcessId, "MyFigma.Companion.Tests", false, true, false),
        _ => new ForegroundState(new IntPtr(0x1103), 9999, "notepad", false, false, false),
    };
}

public sealed class FakeHotkeyService : IHotkeyService
{
    private Action? _callback;
    public string Shortcut { get; private set; }
    public bool IsEligible { get; private set; }
    public bool ConflictOnChange { get; set; }
    public bool Attached { get; private set; }
    public int PressCount { get; private set; }
    public event Action<string>? RegistrationFailed;

    public FakeHotkeyService(string shortcut = "Alt+Q")
    {
        Shortcut = shortcut;
    }

    public void Attach(System.Windows.Window window, Action onPressed)
    {
        _callback = onPressed;
        Attached = true;
    }

    public bool TryChange(string shortcut, out string? error)
    {
        if (!HotkeyGesture.TryParse(shortcut, out var gesture, out error) || gesture is null)
        {
            return false;
        }
        if (ConflictOnChange)
        {
            error = $"快捷键 {gesture} 已被占用，已保留原快捷键。";
            return false;
        }
        Shortcut = gesture.ToString();
        error = null;
        return true;
    }

    public void SetEligible(bool eligible)
    {
        if (IsEligible == eligible)
        {
            return;
        }
        IsEligible = eligible;
        if (eligible && ConflictOnChange)
        {
            RegistrationFailed?.Invoke($"快捷键 {Shortcut} 已被占用或不可用。");
        }
    }

    public bool Press()
    {
        if (!IsEligible)
        {
            return false;
        }
        PressCount++;
        _callback?.Invoke();
        return true;
    }

    public void Dispose() { }
}

public sealed class TestWorkspace : IDisposable
{
    public string Root { get; }
    public string Workspace { get; }
    public string ConfigPath { get; }
    public string Sessions { get; }

    public TestWorkspace(string branch = "设计分支")
    {
        Root = Path.Combine(Path.GetTempPath(), "myfigma-companion-test-" + Guid.NewGuid().ToString("N"));
        Workspace = Path.Combine(Root, "workspace");
        ConfigPath = Path.Combine(Root, "config.json");
        Sessions = Path.Combine(Root, "sessions");
        Directory.CreateDirectory(Path.Combine(Workspace, ".git"));
        Directory.CreateDirectory(Sessions);
        File.WriteAllText(Path.Combine(Workspace, ".git", "HEAD"), $"ref: refs/heads/{branch}\n");
    }

    public CompanionOptions Options(bool startVisible = false) => new()
    {
        WorkspacePath = Workspace,
        ConfigPath = ConfigPath,
        SessionDirectory = Sessions,
        BridgeUrl = "http://127.0.0.1:3055",
        EnableTray = false,
        EnableWindowTracking = true,
        EnableHotkey = true,
        StartVisible = startVisible,
    };

    public void Dispose()
    {
        try
        {
            if (Directory.Exists(Root))
            {
                Directory.Delete(Root, recursive: true);
            }
        }
        catch (Exception)
        {
            // Temp cleanup is best effort.
        }
    }
}

public static class TestFixtures
{
    // 16x12 RGBA PNG: left half coral/blue, right half translucent orange.
    public const string PngBase64 = "iVBORw0KGgoAAAANSUhEUgAAABAAAAAMCAYAAABr5z2BAAAAHUlEQVR4nGPQCn/2Hx/+UGvRgA8zjBowasDwMAAA0hO0MGwihsQAAAAASUVORK5CYII=";
    public static byte[] Png => Convert.FromBase64String(PngBase64);

    // 8x8 solid green PNG used as a predictable generated result for Ligma acceptance.
    public const string ResultPngBase64 = "iVBORw0KGgoAAAANSUhEUgAAAAgAAAAICAYAAADED76LAAAAEklEQVR4nGPQ2BL1Hx9mGBkKAJTgjUFI8bZtAAAAAElFTkSuQmCC";
    public static byte[] ResultPng => Convert.FromBase64String(ResultPngBase64);

    public static JsonElement Json(object value) => JsonSerializer.SerializeToElement(value);
}
