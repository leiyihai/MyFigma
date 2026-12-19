using System.Net;
using System.Net.Http;
using System.Net.Http.Headers;
using System.Text;
using System.Text.Json;

namespace MyFigma.Companion;

public sealed record BridgeTargetIdentity(string SessionId, string FileName, string PageId, string PageName, string PluginVersion)
{
    public string DisplayLabel => $"文件「{FileName}」/ 页面「{PageName}」";
}

public sealed record BridgeTargetResult(bool Ok, BridgeTargetIdentity? Target, string? Error)
{
    public static BridgeTargetResult Success(BridgeTargetIdentity target) => new(true, target, null);
    public static BridgeTargetResult Fail(string error) => new(false, null, error);
}

public sealed record BridgeInsertResult(bool Success, bool OutcomeUnknown, string? NodeId, string? Error)
{
    public static BridgeInsertResult Ok(string nodeId) => new(true, false, nodeId, null);
    public static BridgeInsertResult Fail(string error, bool outcomeUnknown = false) => new(false, outcomeUnknown, null, error);
}

public interface IFigwrightBridge
{
    Task<BridgeTargetResult> GetCurrentTargetAsync(CancellationToken cancellationToken = default);
    Task<BridgeInsertResult> InsertImageAsync(BridgeTargetIdentity confirmedTarget, ImageAttachment image, CancellationToken cancellationToken = default);
}

public static class FigwrightCompatibility
{
    // These pairs were checked against the protocol version and relay handshake.
    // Unknown combinations are refused until they are verified, rather than guessed compatible.
    private static readonly HashSet<(string Server, string Plugin)> SupportedPairs =
    [
        ("0.7.0", "0.7.0"),
        ("0.8.1", "0.7.0"),
        ("0.8.1", "0.8.1"),
    ];

    public static bool IsSupported(string? serverVersion, string? pluginVersion)
        => serverVersion is not null
           && pluginVersion is not null
           && SupportedPairs.Contains((serverVersion, pluginVersion));

    public static string DescribeRequirement() => "已验证的组合：服务 0.8.1 + 插件 0.7.0/0.8.1，或服务 0.7.0 + 插件 0.7.0";
}

public sealed class FigwrightClient : IFigwrightBridge, IDisposable
{
    private readonly HttpClient _http;
    private readonly Uri _baseUri;

    public FigwrightClient(string bridgeUrl)
    {
        if (!Uri.TryCreate(bridgeUrl.TrimEnd('/') + "/", UriKind.Absolute, out var baseUri)
            || (baseUri.Scheme != Uri.UriSchemeHttp && baseUri.Scheme != Uri.UriSchemeHttps))
        {
            throw new ArgumentException("桥接地址无效。", nameof(bridgeUrl));
        }
        _baseUri = baseUri;
        var handler = new SocketsHttpHandler
        {
            UseProxy = false,
            AllowAutoRedirect = false,
            ConnectTimeout = TimeSpan.FromSeconds(3),
        };
        _http = new HttpClient(handler)
        {
            Timeout = Timeout.InfiniteTimeSpan,
            BaseAddress = baseUri,
        };
    }

    public async Task<BridgeTargetResult> GetCurrentTargetAsync(CancellationToken cancellationToken = default)
    {
        try
        {
            var firstPing = await GetPingAsync(cancellationToken);
            if (!firstPing.Ok)
            {
                return BridgeTargetResult.Fail(firstPing.Error ?? "桥接不可用。");
            }
            if (string.IsNullOrWhiteSpace(firstPing.ActiveSessionId))
            {
                return BridgeTargetResult.Fail("没有已连接的 Figma 文件。请在官方 Ligma 打开可编辑的文件并确认 Figwright 已连接。");
            }

            // /rpc dispatches directly to the pinned plugin. Its list_files answer carries the live
            // file name and current page; session ids and plugin versions come from /ping.
            var filesResponse = await SendRpcAsync("list_files", new Dictionary<string, object?>(), firstPing.ActiveSessionId, cancellationToken);
            if (!filesResponse.TryGetValue("kind", out var kind) || !Equals(kind, "ok"))
            {
                return BridgeTargetResult.Fail(ReadRpcError(filesResponse) ?? "无法列出已连接的 Figma 文件。");
            }

            var files = AsMap(filesResponse.GetValueOrDefault("result")) is { } resultMap
                && AsList(resultMap.GetValueOrDefault("files")) is { } list
                ? list.Select(AsMap).Where(m => m is not null).Cast<Dictionary<string, object?>>().ToList()
                : [];
            var file = files.FirstOrDefault();
            if (file is null)
            {
                return BridgeTargetResult.Fail("当前前台文件未连接或已切换，无法确认回贴目标。");
            }
            if (file.TryGetValue("error", out var fileError) && AsString(fileError) is { Length: > 0 } errorText)
            {
                return BridgeTargetResult.Fail($"当前文件不可写或不可读取：{errorText}");
            }

            var fileName = AsString(file.GetValueOrDefault("fileName"));
            var pingSession = firstPing.Sessions.FirstOrDefault(s => string.Equals(s.Id, firstPing.ActiveSessionId, StringComparison.Ordinal));
            var pluginVersion = pingSession?.PluginVersion ?? AsString(file.GetValueOrDefault("pluginVersion"));
            if (string.IsNullOrWhiteSpace(fileName))
            {
                return BridgeTargetResult.Fail("无法确认当前文件的名称。");
            }
            if (!FigwrightCompatibility.IsSupported(firstPing.ServerVersion, pluginVersion))
            {
                return BridgeTargetResult.Fail(
                    $"Figwright 版本不兼容（服务 {firstPing.ServerVersion ?? "未知"}，插件 {pluginVersion ?? "未知"}）。{FigwrightCompatibility.DescribeRequirement()}");
            }

            var selectionResponse = await SendRpcAsync("get_selection", new Dictionary<string, object?>(), firstPing.ActiveSessionId, cancellationToken);
            if (!string.Equals(AsString(selectionResponse.GetValueOrDefault("kind")), "ok", StringComparison.Ordinal))
            {
                return BridgeTargetResult.Fail(ReadRpcError(selectionResponse) ?? "无法读取当前页面。");
            }
            var selection = AsMap(selectionResponse.GetValueOrDefault("result"));
            var pageId = AsString(selection?.GetValueOrDefault("pageId"));
            var pageName = AsString(selection?.GetValueOrDefault("pageName"));
            if (selection is null || string.IsNullOrWhiteSpace(pageId) || string.IsNullOrWhiteSpace(pageName))
            {
                return BridgeTargetResult.Fail("无法确认当前页面，未执行写入。");
            }

            var lastPing = await GetPingAsync(cancellationToken);
            if (!lastPing.Ok
                || !string.Equals(lastPing.ActiveSessionId, firstPing.ActiveSessionId, StringComparison.Ordinal)
                || lastPing.Sessions.All(s => !string.Equals(s.Id, firstPing.ActiveSessionId, StringComparison.Ordinal)))
            {
                return BridgeTargetResult.Fail("确认期间前台文件已变化，未执行写入。请回到目标页面后重试。");
            }

            return BridgeTargetResult.Success(new BridgeTargetIdentity(
                firstPing.ActiveSessionId,
                fileName,
                pageId,
                pageName,
                pluginVersion!));
        }
        catch (OperationCanceledException) when (!cancellationToken.IsCancellationRequested)
        {
            return BridgeTargetResult.Fail("桥接响应超时。请确认官方 Ligma 和 Figwright 已连接。");
        }
        catch (HttpRequestException ex)
        {
            return BridgeTargetResult.Fail($"桥接不可用（{_baseUri.Host}:{_baseUri.Port}）：{ex.Message}");
        }
    }

    public async Task<BridgeInsertResult> InsertImageAsync(BridgeTargetIdentity confirmedTarget, ImageAttachment image, CancellationToken cancellationToken = default)
    {
        var current = await GetCurrentTargetAsync(cancellationToken);
        if (!current.Ok || current.Target is null)
        {
            return BridgeInsertResult.Fail(current.Error ?? "无法确认回贴目标，未执行写入。");
        }
        if (current.Target.SessionId != confirmedTarget.SessionId
            || current.Target.PageId != confirmedTarget.PageId
            || !string.Equals(current.Target.FileName, confirmedTarget.FileName, StringComparison.Ordinal))
        {
            return BridgeInsertResult.Fail($"回贴目标已变化（当前为 {current.Target.DisplayLabel}），未执行写入。请重新确认。");
        }

        Dictionary<string, object?> response;
        try
        {
            response = await SendRpcAsync("import_image", new Dictionary<string, object?>
            {
                ["name"] = "Pi 生成图",
                ["data"] = image.Base64,
                ["parentId"] = confirmedTarget.PageId,
            }, confirmedTarget.SessionId, cancellationToken, TimeSpan.FromSeconds(60));
        }
        catch (OperationCanceledException) when (!cancellationToken.IsCancellationRequested)
        {
            return BridgeInsertResult.Fail("写入请求超时，结果未知。请检查目标页面后再决定是否重试。", outcomeUnknown: true);
        }
        catch (HttpRequestException ex)
        {
            return BridgeInsertResult.Fail($"写入连接中断，结果未知：{ex.Message}。请检查目标页面后再决定是否重试。", outcomeUnknown: true);
        }

        if (!string.Equals(AsString(response.GetValueOrDefault("kind")), "ok", StringComparison.Ordinal))
        {
            return BridgeInsertResult.Fail(ReadRpcError(response) ?? "Figwright 拒绝了图片写入。");
        }
        var result = AsMap(response.GetValueOrDefault("result"));
        var nodeId = AsString(result?.GetValueOrDefault("nodeId"));
        var ok = result?.GetValueOrDefault("ok") is true;
        if (!ok || string.IsNullOrWhiteSpace(nodeId))
        {
            return BridgeInsertResult.Fail("写入响应不完整，结果未知。请检查目标页面。", outcomeUnknown: true);
        }
        return BridgeInsertResult.Ok(nodeId);
    }

    private async Task<PingInfo> GetPingAsync(CancellationToken cancellationToken)
    {
        using var timeout = CancellationTokenSource.CreateLinkedTokenSource(cancellationToken);
        timeout.CancelAfter(TimeSpan.FromSeconds(4));
        using var request = new HttpRequestMessage(HttpMethod.Get, new Uri(_baseUri, "/ping"));
        using var response = await _http.SendAsync(request, HttpCompletionOption.ResponseHeadersRead, timeout.Token);
        if (!response.IsSuccessStatusCode)
        {
            return PingInfo.Failure($"桥接服务返回 HTTP {(int)response.StatusCode}。");
        }
        await using var stream = await response.Content.ReadAsStreamAsync(timeout.Token);
        using var doc = await JsonDocument.ParseAsync(stream, cancellationToken: timeout.Token);
        var root = doc.RootElement;
        if (root.ValueKind != JsonValueKind.Object || !root.TryGetProperty("ok", out var ok) || ok.ValueKind != JsonValueKind.True)
        {
            return PingInfo.Failure("桥接服务状态异常。");
        }
        var serverVersion = root.TryGetProperty("serverVersion", out var sv) && sv.ValueKind == JsonValueKind.String ? sv.GetString() : null;
        var active = root.TryGetProperty("activeSessionId", out var activeEl) && activeEl.ValueKind == JsonValueKind.String ? activeEl.GetString() : null;
        var sessions = new List<PingSession>();
        if (root.TryGetProperty("sessions", out var sessionsEl) && sessionsEl.ValueKind == JsonValueKind.Array)
        {
            foreach (var item in sessionsEl.EnumerateArray())
            {
                if (item.ValueKind != JsonValueKind.Object) continue;
                var id = item.TryGetProperty("id", out var idEl) && idEl.ValueKind == JsonValueKind.String ? idEl.GetString() : null;
                if (id is null) continue;
                var pluginVersion = item.TryGetProperty("pluginVersion", out var pv) && pv.ValueKind == JsonValueKind.String ? pv.GetString() : null;
                var fileName = item.TryGetProperty("fileName", out var fn) && fn.ValueKind == JsonValueKind.String ? fn.GetString() : null;
                sessions.Add(new PingSession(id, fileName, pluginVersion));
            }
        }
        return PingInfo.Success(serverVersion, active, sessions);
    }

    private async Task<Dictionary<string, object?>> SendRpcAsync(
        string toolName,
        Dictionary<string, object?> args,
        string? sessionId,
        CancellationToken cancellationToken,
        TimeSpan? requestTimeout = null)
    {
        using var timeout = CancellationTokenSource.CreateLinkedTokenSource(cancellationToken);
        timeout.CancelAfter(requestTimeout ?? TimeSpan.FromSeconds(25));
        var envelope = new Dictionary<string, object?>
        {
            ["requestId"] = Guid.NewGuid().ToString("N"),
            ["toolName"] = toolName,
            ["args"] = args,
        };
        if (!string.IsNullOrWhiteSpace(sessionId))
        {
            envelope["sessionId"] = sessionId;
        }
        var payload = MessagePackCodec.Encode(envelope);
        using var content = new ByteArrayContent(payload);
        content.Headers.ContentType = new MediaTypeHeaderValue("application/msgpack");
        using var request = new HttpRequestMessage(HttpMethod.Post, new Uri(_baseUri, "/rpc")) { Content = content };
        using var response = await _http.SendAsync(request, HttpCompletionOption.ResponseHeadersRead, timeout.Token);
        await using var stream = await response.Content.ReadAsStreamAsync(timeout.Token);
        using var memory = new MemoryStream();
        await stream.CopyToAsync(memory, timeout.Token);
        var bytes = memory.ToArray();
        var contentType = response.Content.Headers.ContentType?.MediaType ?? string.Empty;
        if (contentType.Contains("msgpack", StringComparison.OrdinalIgnoreCase) && bytes.Length > 0)
        {
            var decoded = MessagePackCodec.Decode(bytes);
            if (decoded is Dictionary<string, object?> map)
            {
                if (!response.IsSuccessStatusCode)
                {
                    var message = ReadRpcError(map) ?? $"桥接服务返回 HTTP {(int)response.StatusCode}。";
                    return new Dictionary<string, object?> { ["kind"] = "err", ["message"] = message };
                }
                return map;
            }
            throw new HttpRequestException("桥接响应格式无效。");
        }
        if (!response.IsSuccessStatusCode)
        {
            var message = $"桥接服务返回 HTTP {(int)response.StatusCode}。";
            try
            {
                using var doc = JsonDocument.Parse(bytes);
                if (doc.RootElement.TryGetProperty("error", out var err) && err.ValueKind == JsonValueKind.String)
                {
                    message = err.GetString() ?? message;
                }
            }
            catch (JsonException)
            {
                // Keep HTTP status message.
            }
            return new Dictionary<string, object?> { ["kind"] = "err", ["message"] = message };
        }
        throw new HttpRequestException("桥接响应不是有效的 MessagePack。");
    }

    private static string? ReadRpcError(Dictionary<string, object?> response)
    {
        if (response.TryGetValue("message", out var message) && AsString(message) is { Length: > 0 } text)
        {
            return text;
        }
        if (AsMap(response.GetValueOrDefault("error")) is { } errorMap && AsString(errorMap.GetValueOrDefault("message")) is { Length: > 0 } nested)
        {
            return nested;
        }
        return null;
    }

    private static string? AsString(object? value) => value as string;

    private static Dictionary<string, object?>? AsMap(object? value) => value as Dictionary<string, object?>;

    private static List<object?>? AsList(object? value) => value as List<object?>;

    public void Dispose() => _http.Dispose();

    private sealed record PingSession(string Id, string? FileName, string? PluginVersion);

    private sealed record PingInfo(bool Ok, string? Error, string? ServerVersion, string? ActiveSessionId, List<PingSession> Sessions)
    {
        public static PingInfo Failure(string error) => new(false, error, null, null, []);
        public static PingInfo Success(string? serverVersion, string? activeSessionId, List<PingSession> sessions)
            => new(true, null, serverVersion, activeSessionId, sessions);
    }
}
