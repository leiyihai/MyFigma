using System.Collections.ObjectModel;
using System.Text.Json;
using System.Windows.Threading;

namespace MyFigma.Companion;

public partial class MainWindow
{
    private void OnPiRecord(JsonElement record)
    {
        if (_disposedResources)
        {
            return;
        }
        if (!Dispatcher.CheckAccess())
        {
            Dispatcher.BeginInvoke(() =>
            {
                if (!_disposedResources) HandlePiRecord(record);
            });
            return;
        }
        HandlePiRecord(record);
    }

    private void OnPiProcessExited(string message)
    {
        if (_disposedResources)
        {
            return;
        }
        if (!Dispatcher.CheckAccess())
        {
            Dispatcher.BeginInvoke(() =>
            {
                if (!_disposedResources) OnPiProcessExited(message);
            });
            return;
        }
        _busy = false;
        _sending = false;
        _stopping = false;
        foreach (var entry in Messages)
        {
            entry.IsStreaming = false;
        }
        SetNotification(message, true);
        RefreshAll();
    }

    private void HandlePiRecord(JsonElement record)
    {
        var type = ReadString(record, "type");
        switch (type)
        {
            case "message_start":
                HandleMessageStart(record);
                break;
            case "message_update":
                HandleMessageUpdate(record);
                break;
            case "message_end":
                HandleMessageEnd(record);
                break;
            case "tool_execution_start":
            case "tool_execution_end":
                HandleToolExecution(record, type);
                break;
            case "agent_settled":
                HandleAgentSettled(record);
                break;
            case "auto_retry_start":
                SetNotification($"模型请求失败，正在重试（{ReadNumber(record, "attempt") ?? 1}/{ReadNumber(record, "maxAttempts") ?? 3}）…", false);
                RefreshAll();
                break;
            case "extension_ui_request":
                HandleExtensionUiRequest(record);
                break;
            case "extension_error":
                SetNotification($"扩展错误：{ReadString(record, "error") ?? "未知错误"}", true);
                RefreshAll();
                break;
        }
    }

    private void HandleMessageStart(JsonElement record)
    {
        if (!record.TryGetProperty("message", out var message) || message.ValueKind != JsonValueKind.Object)
        {
            return;
        }
        if (ReadString(message, "role") == "assistant")
        {
            _currentAssistant = new ChatEntry
            {
                Role = "assistant",
                Header = "Pi",
                IsStreaming = true,
            };
            Messages.Add(_currentAssistant);
            RefreshAll();
        }
    }

    private void HandleMessageUpdate(JsonElement record)
    {
        if (!record.TryGetProperty("assistantMessageEvent", out var update) || update.ValueKind != JsonValueKind.Object)
        {
            return;
        }
        var eventType = ReadString(update, "type");
        if (eventType == "text_delta")
        {
            var delta = ReadString(update, "delta");
            if (delta is not null && _currentAssistant is not null)
            {
                _currentAssistant.Text += delta;
                RefreshChat();
            }
        }
        else if (eventType == "toolcall_end" && _currentAssistant is not null)
        {
            if (update.TryGetProperty("toolCall", out var call) && call.ValueKind == JsonValueKind.Object)
            {
                UpsertToolCall(_currentAssistant, call);
                RefreshChat();
            }
        }
    }

    private void HandleMessageEnd(JsonElement record)
    {
        if (!record.TryGetProperty("message", out var message) || message.ValueKind != JsonValueKind.Object)
        {
            return;
        }
        var role = ReadString(message, "role");
        if (role == "assistant")
        {
            HandleAssistantMessageEnd(message);
        }
        else if (role == "toolResult")
        {
            HandleToolResultMessage(message);
        }
    }

    private void HandleAssistantMessageEnd(JsonElement message)
    {
        var entry = _currentAssistant;
        if (entry is null)
        {
            entry = new ChatEntry { Role = "assistant", Header = "Pi" };
            Messages.Add(entry);
        }
        var textParts = new List<string>();
        if (message.TryGetProperty("content", out var content) && content.ValueKind == JsonValueKind.Array)
        {
            foreach (var block in content.EnumerateArray())
            {
                if (block.ValueKind != JsonValueKind.Object)
                {
                    continue;
                }
                var blockType = ReadString(block, "type");
                if (blockType == "text")
                {
                    var text = ReadString(block, "text");
                    if (!string.IsNullOrEmpty(text)) textParts.Add(text);
                }
                else if (blockType == "image")
                {
                    TryAddImageToEntry(entry, block);
                }
                else if (blockType == "toolCall")
                {
                    UpsertToolCall(entry, block);
                }
            }
        }
        entry.Text = string.Join("\n", textParts);
        entry.IsStreaming = false;
        var stopReason = ReadString(message, "stopReason");
        if (stopReason == "error")
        {
            entry.IsError = true;
            var error = ReadString(message, "errorMessage") ?? "模型返回错误。";
            entry.Text = string.IsNullOrEmpty(entry.Text) ? $"错误：{error}" : $"{entry.Text}\n错误：{error}";
            SetNotification($"Pi 错误：{error}", true);
        }
        else if (stopReason == "aborted")
        {
            entry.IsStreaming = false;
        }
        _currentAssistant = null;
        RefreshAll();
    }

    private void HandleToolResultMessage(JsonElement message)
    {
        var toolName = ReadString(message, "toolName") ?? "工具";
        var isError = message.TryGetProperty("isError", out var errEl) && errEl.ValueKind == JsonValueKind.True;
        var entry = new ChatEntry
        {
            Role = "tool",
            Header = $"工具结果 · {toolName}",
            CanInsertImages = true,
            ToolName = toolName,
            IsError = isError,
        };
        var textParts = new List<string>();
        if (message.TryGetProperty("content", out var content) && content.ValueKind == JsonValueKind.Array)
        {
            foreach (var block in content.EnumerateArray())
            {
                if (block.ValueKind != JsonValueKind.Object) continue;
                var blockType = ReadString(block, "type");
                if (blockType == "image")
                {
                    TryAddImageToEntry(entry, block);
                }
                else if (blockType == "text")
                {
                    var text = ReadString(block, "text");
                    if (!string.IsNullOrEmpty(text)) textParts.Add(text);
                }
            }
        }
        var resultText = string.Join("\n", textParts);
        if (!string.IsNullOrEmpty(resultText))
        {
            entry.ToolCalls.Add(new ToolCallView
            {
                Id = "result",
                Name = toolName,
                Status = isError ? "失败" : "完成",
                ResultText = resultText,
                IsError = isError,
            });
        }
        Messages.Add(entry);
        if (isError)
        {
            SetNotification($"工具 {toolName} 执行失败，详情已折叠。", true);
        }
        RefreshAll();
    }

    private void HandleToolExecution(JsonElement record, string type)
    {
        var callId = ReadString(record, "toolCallId");
        var toolName = ReadString(record, "toolName");
        var assistant = _currentAssistant
            ?? Messages.LastOrDefault(m => m.Role == "assistant" && m.ToolCalls.Count > 0);
        if (assistant is null)
        {
            return;
        }
        var call = assistant.ToolCalls.FirstOrDefault(c => c.Id == callId)
            ?? assistant.ToolCalls.FirstOrDefault(c => c.Name == toolName && c.Status == "准备执行");
        if (call is null)
        {
            call = new ToolCallView { Id = callId ?? Guid.NewGuid().ToString("N"), Name = toolName ?? "工具" };
            assistant.ToolCalls.Add(call);
        }
        if (type == "tool_execution_start")
        {
            call.Status = "运行中";
        }
        else
        {
            var isError = record.TryGetProperty("isError", out var errEl) && errEl.ValueKind == JsonValueKind.True;
            call.IsError = isError;
            call.Status = isError ? "失败" : "完成";
            if (record.TryGetProperty("result", out var result) && result.ValueKind == JsonValueKind.Object)
            {
                call.ResultText = ReadResultText(result);
            }
        }
        RefreshChat();
    }

    private static string ReadResultText(JsonElement result)
    {
        var parts = new List<string>();
        if (result.TryGetProperty("content", out var content) && content.ValueKind == JsonValueKind.Array)
        {
            foreach (var block in content.EnumerateArray())
            {
                if (block.ValueKind == JsonValueKind.Object && ReadString(block, "type") == "text")
                {
                    var text = ReadString(block, "text");
                    if (!string.IsNullOrEmpty(text)) parts.Add(text);
                }
            }
        }
        return string.Join("\n", parts);
    }

    private void UpsertToolCall(ChatEntry entry, JsonElement block)
    {
        var id = ReadString(block, "id") ?? Guid.NewGuid().ToString("N");
        var name = ReadString(block, "name") ?? "工具";
        var existing = entry.ToolCalls.FirstOrDefault(c => c.Id == id);
        if (existing is null)
        {
            existing = new ToolCallView { Id = id, Name = name, Status = "准备执行" };
            entry.ToolCalls.Add(existing);
        }
        existing.ArgumentsJson = block.TryGetProperty("arguments", out var args) ? args.GetRawText() : string.Empty;
    }

    private void TryAddImageToEntry(ChatEntry entry, JsonElement block)
    {
        var data = ReadString(block, "data");
        var mime = ReadString(block, "mimeType") ?? "image/png";
        if (string.IsNullOrWhiteSpace(data))
        {
            return;
        }
        try
        {
            var bytes = Convert.FromBase64String(data);
            entry.Images.Add(ImageAttachment.FromImageBytes(bytes, mime, "生成结果"));
        }
        catch (Exception ex)
        {
            entry.IsError = true;
            SetNotification($"图片无法解码：{ex.Message}", true);
        }
    }

    private void HandleAgentSettled(JsonElement record)
    {
        var aborted = record.TryGetProperty("aborted", out var abortedEl) && abortedEl.ValueKind == JsonValueKind.True;
        _busy = false;
        _sending = false;
        _stopping = false;
        foreach (var entry in Messages)
        {
            entry.IsStreaming = false;
        }
        if (aborted)
        {
            SetNotification("已停止生成。", false);
        }
        RefreshAll();
        FireAndForget(() => RefreshStatsAsync(silent: true));
    }

    private void HandleExtensionUiRequest(JsonElement record)
    {
        var method = ReadString(record, "method");
        if (method == "setStatus"
            && ReadString(record, "statusKey") == SubscriptionUsageParser.StatusKey)
        {
            if (SubscriptionUsageParser.TryParse(ReadString(record, "statusText"), out var usage))
            {
                ApplyUsage(usage);
            }
            return;
        }
        if (method is "select" or "confirm" or "input" or "editor")
        {
            var id = ReadString(record, "id");
            if (_pi is not null && !string.IsNullOrWhiteSpace(id))
            {
                var response = new Dictionary<string, object?>
                {
                    ["type"] = "extension_ui_response",
                    ["id"] = id,
                    ["cancelled"] = true,
                };
                try
                {
                    _ = _pi.SendAsync(response);
                }
                catch (Exception)
                {
                    // Extension dialogs have no UI in the companion; cancellation is best effort.
                }
            }
            return;
        }
        if (method == "notify")
        {
            var notifyText = ReadString(record, "message");
            var notifyType = ReadString(record, "notifyType");
            if (!string.IsNullOrWhiteSpace(notifyText))
            {
                SetNotification(notifyText, notifyType is "error" or "warning");
                RefreshAll();
            }
        }
    }

    private void ApplyUsage(SubscriptionUsage usage)
    {
        if (usage.Available && usage.CapturedAtMs < _modelChangedAtMs)
        {
            return;
        }
        _usage = usage;
        RefreshStatusOnly();
    }

    private async Task<PiCommandResult?> RequestPiAsync(
        string type,
        IReadOnlyDictionary<string, object?>? payload = null,
        TimeSpan? timeout = null,
        bool silent = false)
    {
        if (_pi is null)
        {
            if (!silent) SetNotification($"Pi 不可用：{_piUnavailableReason ?? "未配置 Pi 命令。"}", true);
            return null;
        }
        try
        {
            if (!_pi.IsRunning)
            {
                await _pi.StartAsync();
            }
            return await _pi.RequestAsync(type, payload, timeout);
        }
        catch (Exception ex)
        {
            if (!silent) SetNotification($"Pi 命令失败（{type}）：{ex.Message}", true);
            return null;
        }
    }

    private async Task<bool> RefreshStateAsync(bool silent = false)
    {
        var result = await RequestPiAsync("get_state", silent: silent);
        if (result is null || !result.Success || result.Data is not { } data || data.ValueKind != JsonValueKind.Object)
        {
            if (!silent && result is { Success: false }) SetNotification($"读取会话状态失败：{result.Error}", true);
            return false;
        }
        RefreshStateFromJson(data);
        RefreshStatusOnly();
        return true;
    }

    private async Task<bool> RefreshModelsAsync(bool silent = false)
    {
        var result = await RequestPiAsync("get_available_models", silent: silent);
        if (result is null || !result.Success || result.Data is not { } data)
        {
            if (!silent && result is { Success: false }) SetNotification($"获取模型列表失败：{result.Error}", true);
            return false;
        }
        if (!data.TryGetProperty("models", out var models) || models.ValueKind != JsonValueKind.Array)
        {
            return false;
        }
        _models.Clear();
        foreach (var item in models.EnumerateArray())
        {
            if (item.ValueKind != JsonValueKind.Object) continue;
            var provider = ReadString(item, "provider");
            var id = ReadString(item, "id");
            if (string.IsNullOrWhiteSpace(provider) || string.IsNullOrWhiteSpace(id)) continue;
            _models.Add(new ModelOption(provider, id, ReadString(item, "name") ?? id, ReadNumber(item, "contextWindow")));
        }
        RefreshModels();
        return true;
    }

    private async Task<bool> RefreshThinkingLevelsAsync(bool silent = false)
    {
        var result = await RequestPiAsync("get_available_thinking_levels", silent: silent);
        if (result is null || !result.Success || result.Data is not { } data
            || !data.TryGetProperty("levels", out var levels) || levels.ValueKind != JsonValueKind.Array)
        {
            if (!silent && result is { Success: false }) SetNotification($"获取推理档位失败：{result.Error}", true);
            return false;
        }
        _availableThinkingLevels.Clear();
        foreach (var item in levels.EnumerateArray())
        {
            if (item.ValueKind == JsonValueKind.String && item.GetString() is { Length: > 0 } level)
            {
                _availableThinkingLevels.Add(level);
            }
        }
        RefreshModels();
        return true;
    }

    private async Task<bool> RefreshStatsAsync(bool silent = false)
    {
        var result = await RequestPiAsync("get_session_stats", silent: silent);
        if (result is null || !result.Success || result.Data is not { } data || data.ValueKind != JsonValueKind.Object)
        {
            if (!silent && result is { Success: false }) SetNotification($"读取会话统计失败：{result.Error}", true);
            return false;
        }
        if (data.TryGetProperty("tokens", out var tokens) && tokens.ValueKind == JsonValueKind.Object)
        {
            _stats = new JsonStats(
                HasTokens: true,
                Input: ReadNumber(tokens, "input") ?? 0,
                Output: ReadNumber(tokens, "output") ?? 0,
                CacheRead: ReadNumber(tokens, "cacheRead") ?? 0,
                CacheWrite: ReadNumber(tokens, "cacheWrite") ?? 0,
                HasCost: data.TryGetProperty("cost", out var costEl) && costEl.ValueKind == JsonValueKind.Number && costEl.TryGetDouble(out _),
                Cost: data.TryGetProperty("cost", out var costValue) && costValue.ValueKind == JsonValueKind.Number ? costValue.GetDouble() : 0,
                HasContext: false,
                ContextTokens: null,
                ContextWindow: null,
                ContextPercent: null);
        }
        else
        {
            _stats = null;
        }
        if (data.TryGetProperty("contextUsage", out var contextUsage) && contextUsage.ValueKind == JsonValueKind.Object)
        {
            _contextWindow = ReadNumber(contextUsage, "contextWindow");
            _contextPercent = ReadNumber(contextUsage, "percent");
            _contextSummary = UiFormat.ContextSummary(_contextPercent, _contextWindow);
        }
        else
        {
            _contextWindow = null;
            _contextPercent = null;
            _contextSummary = "上下文 —";
        }

        var messagesResult = await RequestPiAsync("get_messages", silent: true);
        if (messagesResult is { Success: true, Data: { } messageData }
            && messageData.TryGetProperty("messages", out var messagesArray)
            && messagesArray.ValueKind == JsonValueKind.Array)
        {
            LastUsage? latest = null;
            foreach (var message in messagesArray.EnumerateArray())
            {
                if (message.ValueKind != JsonValueKind.Object || ReadString(message, "role") != "assistant")
                {
                    continue;
                }
                if (message.TryGetProperty("usage", out var usage) && usage.ValueKind == JsonValueKind.Object)
                {
                    latest = new LastUsage(
                        ReadNumber(usage, "input") ?? 0,
                        ReadNumber(usage, "output") ?? 0,
                        ReadNumber(usage, "cacheRead") ?? 0,
                        ReadNumber(usage, "cacheWrite") ?? 0);
                }
            }
            _lastAssistantUsage = latest;
        }
        RefreshStatusOnly();
        return true;
    }

    public async Task<bool> OpenModelPickerAsync()
    {
        if (_busy || _sending || _switchingModel)
        {
            SetNotification("任务运行中，暂时不能切换模型。", true);
            RefreshAll();
            return false;
        }
        if (_pi is null || !_pi.IsRunning)
        {
            await EnsurePiStartedAsync();
        }
        if (_pi is null || !_pi.IsRunning)
        {
            RefreshAll();
            return false;
        }
        await RefreshModelsAsync(silent: false);
        await RefreshThinkingLevelsAsync(silent: true);
        _modelPickerOpen = true;
        _modelSearch = string.Empty;
        _modelSearchBox.Text = string.Empty;
        RefreshAll();
        return true;
    }

    public void CloseModelPicker()
    {
        _modelPickerOpen = false;
        RefreshAll();
    }

    public Task SearchModelsAsync(string query)
    {
        _modelSearch = query ?? string.Empty;
        if (_modelSearchBox is not null) _modelSearchBox.Text = _modelSearch;
        RefreshModels();
        return Task.CompletedTask;
    }

    public async Task<bool> SelectModelAsync(string provider, string modelId)
    {
        if (_busy || _sending || _switchingModel)
        {
            SetNotification("任务运行中，暂时不能切换模型。", true);
            RefreshAll();
            return false;
        }
        _switchingModel = true;
        var previousUsage = _usage;
        var switchStartedAtMs = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds();
        _modelChangedAtMs = switchStartedAtMs;
        _usage = SubscriptionUsage.Unavailable;
        RefreshAll();
        try
        {
            var result = await RequestPiAsync("set_model", new Dictionary<string, object?>
            {
                ["provider"] = provider,
                ["modelId"] = modelId,
            }, TimeSpan.FromSeconds(30));
            if (result is null || !result.Success)
            {
                _usage = previousUsage;
                SetNotification($"切换模型失败：{result?.Error ?? "Pi 没有响应"}。当前模型保持不变。", true);
                return false;
            }
            _currentProvider = provider;
            _currentModelId = modelId;
            _modelLabel = modelId;
            await RefreshThinkingLevelsAsync(silent: true);
            await RefreshStateAsync(silent: true);
            await RefreshStatsAsync(silent: true);
            SetNotification($"已切换模型：{modelId}", false);
            return true;
        }
        finally
        {
            _switchingModel = false;
            RefreshAll();
        }
    }

    public async Task<bool> SelectThinkingLevelAsync(string level)
    {
        if (_busy || _sending || _switchingModel)
        {
            SetNotification("任务运行中，暂时不能切换推理档位。", true);
            RefreshAll();
            return false;
        }
        if (!_availableThinkingLevels.Contains(level))
        {
            SetNotification($"当前模型不支持推理档位：{level}。", true);
            RefreshAll();
            return false;
        }
        _switchingModel = true;
        RefreshAll();
        try
        {
            var result = await RequestPiAsync("set_thinking_level", new Dictionary<string, object?>
            {
                ["level"] = level,
            }, TimeSpan.FromSeconds(15));
            if (result is null || !result.Success)
            {
                SetNotification($"切换推理档位失败：{result?.Error ?? "Pi 没有响应"}。当前档位保持不变。", true);
                return false;
            }
            await RefreshStateAsync(silent: true);
            SetNotification($"推理档位：{_thinkingLabel}", false);
            return true;
        }
        finally
        {
            _switchingModel = false;
            RefreshAll();
        }
    }

    public async Task<bool> SendAsync()
    {
        if (_sending || _busy)
        {
            SetNotification("当前任务尚未结束，请先等待或停止。", true);
            RefreshAll();
            return false;
        }
        var text = _inputBox.Text ?? string.Empty;
        var attachments = PendingAttachments.ToList();
        if (string.IsNullOrWhiteSpace(text) && attachments.Count == 0)
        {
            return false;
        }
        if (_pi is null || !_pi.IsRunning)
        {
            await EnsurePiStartedAsync();
        }
        if (_pi is null || !_pi.IsRunning)
        {
            RefreshAll();
            return false;
        }
        _sending = true;
        var userEntry = new ChatEntry { Role = "user", Header = "你", Text = text };
        foreach (var attachment in attachments)
        {
            userEntry.Images.Add(attachment);
        }
        Messages.Add(userEntry);
        SetNotification(string.Empty, false);
        RefreshAll();
        try
        {
            var payload = new Dictionary<string, object?>
            {
                ["message"] = text,
            };
            if (attachments.Count > 0)
            {
                payload["images"] = attachments.Select(a => new Dictionary<string, object?>
                {
                    ["type"] = "image",
                    ["data"] = a.Base64,
                    ["mimeType"] = "image/png",
                }).ToList();
            }
            PiCommandResult response;
            try
            {
                response = await _pi.RequestAsync("prompt", payload, TimeSpan.FromSeconds(30));
            }
            catch (Exception ex)
            {
                Messages.Remove(userEntry);
                SetNotification($"发送失败：{ex.Message}", true);
                return false;
            }
            if (!response.Success)
            {
                Messages.Remove(userEntry);
                SetNotification($"发送失败：{response.Error ?? "Pi 拒绝了消息"}", true);
                return false;
            }
            var disposition = "started";
            if (response.Data is { ValueKind: JsonValueKind.Object } responseData)
            {
                disposition = ReadString(responseData, "disposition") ?? disposition;
            }
            _inputBox.Text = string.Empty;
            PendingAttachments.Clear();
            _busy = disposition != "handled";
            SetNotification(string.Empty, false);
            return true;
        }
        finally
        {
            _sending = false;
            RefreshAll();
        }
    }

    public async Task StopAsync()
    {
        if (!_busy || _stopping)
        {
            return;
        }
        _stopping = true;
        RefreshAll();
        if (_pi is null || !_pi.IsRunning)
        {
            _busy = false;
            _stopping = false;
            RefreshAll();
            return;
        }
        try
        {
            await _pi.RequestAsync("clear_queue", null, TimeSpan.FromSeconds(5));
        }
        catch (Exception)
        {
            // Clearing an empty queue is best effort.
        }
        PiCommandResult? response = null;
        try
        {
            response = await _pi.RequestAsync("abort", null, TimeSpan.FromSeconds(65));
        }
        catch (Exception ex)
        {
            _stopping = false;
            SetNotification($"停止失败：{ex.Message}", true);
            RefreshAll();
            return;
        }
        if (response.Success)
        {
            _busy = false;
            _stopping = false;
            _sending = false;
            foreach (var entry in Messages)
            {
                entry.IsStreaming = false;
            }
            _currentAssistant = null;
            SetNotification("已停止生成。", false);
            RefreshAll();
            await RefreshStatsAsync(silent: true);
        }
        else
        {
            _stopping = false;
            SetNotification($"停止失败：{response.Error}", true);
            RefreshAll();
        }
    }

    public async Task<bool> NewSessionAsync()
    {
        if (_busy || _sending || _switchingModel)
        {
            SetNotification("请先停止当前任务，再新建会话。", true);
            RefreshAll();
            return false;
        }
        if (_pi is null || !_pi.IsRunning)
        {
            await EnsurePiStartedAsync();
        }
        if (_pi is null || !_pi.IsRunning)
        {
            RefreshAll();
            return false;
        }
        _switchingModel = true;
        var previousUsage = _usage;
        var sessionStartedAtMs = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds();
        RefreshAll();
        try
        {
            var result = await RequestPiAsync("new_session", new Dictionary<string, object?>(), TimeSpan.FromSeconds(30));
            if (result is null || !result.Success)
            {
                _usage = previousUsage;
                SetNotification($"新建会话失败：{result?.Error ?? "Pi 没有响应"}", true);
                return false;
            }
            if (result.Data is { ValueKind: JsonValueKind.Object } data
                && data.TryGetProperty("cancelled", out var cancelled)
                && cancelled.ValueKind == JsonValueKind.True)
            {
                _usage = previousUsage;
                SetNotification("新建会话被扩展取消。", true);
                return false;
            }
            Messages.Clear();
            _currentAssistant = null;
            _pendingInsertImage = null;
            _pendingInsertTarget = null;
            _usage = SubscriptionUsage.Unavailable;
            _modelChangedAtMs = sessionStartedAtMs;
            _sessionId = null;
            _sessionName = null;
            _stats = null;
            _lastAssistantUsage = null;
            _contextPercent = null;
            _contextWindow = null;
            _contextSummary = "上下文 —";
            RefreshStatusOnly();
            await RefreshStateAsync(silent: true);
            await RefreshModelsAsync(silent: true);
            await RefreshThinkingLevelsAsync(silent: true);
            await RefreshStatsAsync(silent: true);
            SetNotification("已新建会话。", false);
            return true;
        }
        finally
        {
            _switchingModel = false;
            RefreshAll();
        }
    }

    public async Task<bool> InsertImageAsync(ImageAttachment image)
    {
        _pendingInsertImage = null;
        _pendingInsertTarget = null;
        SetNotification("正在确认回贴目标…", false);
        RefreshAll();
        BridgeTargetResult result;
        try
        {
            result = await _bridge.GetCurrentTargetAsync();
        }
        catch (Exception ex)
        {
            result = BridgeTargetResult.Fail(ex.Message);
        }
        if (!result.Ok || result.Target is null)
        {
            SetNotification($"无法插入：{result.Error ?? "回贴目标不可用"}。可点击「复制图片」手动粘贴。", true);
            RefreshAll();
            return false;
        }
        _pendingInsertImage = image;
        _pendingInsertTarget = result.Target;
        SetNotification($"请确认回贴目标：{result.Target.DisplayLabel}。确认后才会写入设计稿。", false);
        RefreshAll();
        return true;
    }

    public async Task<bool> ConfirmInsertAsync()
    {
        var image = _pendingInsertImage;
        var target = _pendingInsertTarget;
        if (image is null || target is null)
        {
            return false;
        }
        _pendingInsertImage = null;
        _pendingInsertTarget = null;
        SetNotification("正在确认目标并写入…", false);
        RefreshAll();
        BridgeInsertResult result;
        try
        {
            result = await _bridge.InsertImageAsync(target, image);
        }
        catch (Exception ex)
        {
            result = BridgeInsertResult.Fail($"写入请求异常，结果未知：{ex.Message}", outcomeUnknown: true);
        }
        if (result.Success)
        {
            SetNotification($"已插入到{target.DisplayLabel}（新图层）。", false);
            RefreshAll();
            return true;
        }
        var suffix = result.OutcomeUnknown
            ? "写入结果未知，请检查目标页面后再决定是否重试。"
            : "未写入设计稿，可点击「复制图片」手动粘贴。";
        SetNotification($"插入失败：{result.Error ?? "桥接拒绝了写入"}。{suffix}", true);
        RefreshAll();
        return false;
    }

    public void CancelInsert()
    {
        _pendingInsertImage = null;
        _pendingInsertTarget = null;
        SetNotification("已取消插入。", false);
        RefreshAll();
    }

    public void CopyImage(ImageAttachment image)
    {
        try
        {
            SystemClipboard.WritePng(image);
            SetNotification("已复制图片，可手动粘贴到设计稿。", false);
        }
        catch (Exception ex)
        {
            SetNotification($"复制图片失败：{ex.Message}", true);
        }
        RefreshAll();
    }
}
