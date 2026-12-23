using System.Collections.Concurrent;
using System.Diagnostics;
using System.Text;
using System.Text.Json;

namespace MyFigma.Companion;

public sealed record PiCommandResult(bool Success, JsonElement? Data, string? Error)
{
    public static PiCommandResult Ok(JsonElement? data = null) => new(true, data, null);
    public static PiCommandResult Fail(string error) => new(false, null, error);
}

public sealed class PiRpcException(string message) : Exception(message);

public interface IPiBackend : IAsyncDisposable
{
    bool IsRunning { get; }
    event Action<JsonElement>? RecordReceived;
    event Action<string>? ProcessExited;
    Task StartAsync(CancellationToken cancellationToken = default);
    Task<PiCommandResult> RequestAsync(string type, IReadOnlyDictionary<string, object?>? payload = null, TimeSpan? timeout = null, CancellationToken cancellationToken = default);
    Task SendAsync(IReadOnlyDictionary<string, object?> record, CancellationToken cancellationToken = default);
}

public sealed class PiRpcClient : IPiBackend
{
    private readonly PiLaunch _launch;
    private readonly object _writeLock = new();
    private readonly object _pendingLock = new();
    private readonly Dictionary<string, PendingRequest> _pending = new();
    private readonly Queue<string> _stderrTail = new();
    private Process? _process;
    private StreamWriter? _stdin;
    private Task? _stdoutPump;
    private Task? _stderrPump;
    private long _nextId;
    private bool _stopping;

    public bool IsRunning => _process is { HasExited: false };
    public event Action<JsonElement>? RecordReceived;
    public event Action<string>? ProcessExited;

    private sealed class PendingRequest
    {
        public required TaskCompletionSource<JsonElement> Completion { get; init; }
        public required string Type { get; init; }
    }

    public PiRpcClient(PiLaunch launch)
    {
        _launch = launch;
    }

    public Task StartAsync(CancellationToken cancellationToken = default)
    {
        cancellationToken.ThrowIfCancellationRequested();
        if (_process is not null)
        {
            return Task.CompletedTask;
        }

        var psi = new ProcessStartInfo
        {
            FileName = _launch.FileName,
            WorkingDirectory = _launch.WorkingDirectory,
            RedirectStandardInput = true,
            RedirectStandardOutput = true,
            RedirectStandardError = true,
            UseShellExecute = false,
            CreateNoWindow = true,
            StandardInputEncoding = new UTF8Encoding(false),
            StandardOutputEncoding = new UTF8Encoding(false),
            StandardErrorEncoding = new UTF8Encoding(false),
        };
        if (_launch.RawArguments is not null)
        {
            psi.Arguments = _launch.RawArguments;
        }
        else
        {
            foreach (var arg in _launch.Arguments)
            {
                psi.ArgumentList.Add(arg);
            }
        }

        var process = new Process { StartInfo = psi, EnableRaisingEvents = true };
        process.Exited += OnProcessExited;
        if (!process.Start())
        {
            throw new PiRpcException("无法启动 Pi 进程。");
        }
        _process = process;
        _stdin = process.StandardInput;
        _stdin.NewLine = "\n";
        _stdoutPump = Task.Run(() => ReadStdoutAsync(process));
        _stderrPump = Task.Run(() => ReadStderrAsync(process));
        return Task.CompletedTask;
    }

    private void OnProcessExited(object? sender, EventArgs e)
    {
        var message = BuildExitMessage();
        FailPending(message);
        ProcessExited?.Invoke(message);
    }

    private string BuildExitMessage()
    {
        string tail;
        lock (_stderrTail)
        {
            tail = string.Join(" ", _stderrTail);
        }
        var code = _process?.HasExited == true ? _process.ExitCode : (int?)null;
        var detail = string.IsNullOrWhiteSpace(tail) ? string.Empty : $"{Environment.NewLine}{tail}";
        return $"Pi 进程已退出{(code is null ? string.Empty : $"（代码 {code}）")}。{detail}";
    }

    private void FailPending(string message)
    {
        List<PendingRequest> pending;
        lock (_pendingLock)
        {
            pending = [.. _pending.Values];
            _pending.Clear();
        }
        foreach (var request in pending)
        {
            request.Completion.TrySetException(new PiRpcException(message));
        }
    }

    public async Task<PiCommandResult> RequestAsync(
        string type,
        IReadOnlyDictionary<string, object?>? payload = null,
        TimeSpan? timeout = null,
        CancellationToken cancellationToken = default)
    {
        if (!IsRunning || _stdin is null)
        {
            throw new PiRpcException("Pi 会话尚未启动或已退出。");
        }

        var id = Interlocked.Increment(ref _nextId).ToString(System.Globalization.CultureInfo.InvariantCulture);
        var completion = new TaskCompletionSource<JsonElement>(TaskCreationOptions.RunContinuationsAsynchronously);
        lock (_pendingLock)
        {
            _pending[id] = new PendingRequest { Completion = completion, Type = type };
        }

        var command = new Dictionary<string, object?>
        {
            ["id"] = id,
            ["type"] = type,
        };
        if (payload is not null)
        {
            foreach (var pair in payload)
            {
                command[pair.Key] = pair.Value;
            }
        }

        try
        {
            var json = JsonSerializer.Serialize(command);
            lock (_writeLock)
            {
                if (_stdin is null)
                {
                    throw new PiRpcException("Pi 输入流不可用。");
                }
                _stdin.Write(json);
                _stdin.Write('\n');
                _stdin.Flush();
            }

            var limit = timeout ?? TimeSpan.FromSeconds(20);
            var response = await completion.Task.WaitAsync(limit, cancellationToken);
            var success = response.TryGetProperty("success", out var successEl) && successEl.ValueKind == JsonValueKind.True;
            if (success)
            {
                JsonElement? data = response.TryGetProperty("data", out var dataEl) ? dataEl.Clone() : null;
                return new PiCommandResult(true, data, null);
            }
            var error = response.TryGetProperty("error", out var errorEl) && errorEl.ValueKind == JsonValueKind.String
                ? errorEl.GetString()
                : "Pi 拒绝了命令。";
            return new PiCommandResult(false, null, error);
        }
        catch (TimeoutException)
        {
            throw new PiRpcException($"Pi 响应超时（{type}）。");
        }
        finally
        {
            lock (_pendingLock)
            {
                _pending.Remove(id);
            }
        }
    }

    public Task SendAsync(IReadOnlyDictionary<string, object?> record, CancellationToken cancellationToken = default)
    {
        cancellationToken.ThrowIfCancellationRequested();
        if (!IsRunning || _stdin is null)
        {
            throw new PiRpcException("Pi 会话尚未启动或已退出。");
        }
        var json = JsonSerializer.Serialize(record);
        lock (_writeLock)
        {
            if (_stdin is null)
            {
                throw new PiRpcException("Pi 输入流不可用。");
            }
            _stdin.Write(json);
            _stdin.Write('\n');
            _stdin.Flush();
        }
        return Task.CompletedTask;
    }

    private async Task ReadStdoutAsync(Process process)
    {
        var encoding = new UTF8Encoding(false);
        var reader = new StreamReader(process.StandardOutput.BaseStream, encoding, false, 8192, leaveOpen: true);
        var buffer = new char[8192];
        var line = new StringBuilder();
        try
        {
            while (true)
            {
                var count = await reader.ReadAsync(buffer.AsMemory(0, buffer.Length));
                if (count == 0)
                {
                    break;
                }
                for (var i = 0; i < count; i++)
                {
                    var ch = buffer[i];
                    if (ch == '\n')
                    {
                        DispatchLine(line.ToString());
                        line.Clear();
                    }
                    else
                    {
                        line.Append(ch);
                    }
                }
            }
            if (line.Length > 0)
            {
                DispatchLine(line.ToString());
            }
        }
        catch (Exception) when (_stopping)
        {
            // Expected during shutdown.
        }
        catch (Exception ex)
        {
            FailPending($"Pi 输出读取失败：{ex.Message}");
        }
    }

    private void DispatchLine(string raw)
    {
        if (raw.EndsWith('\r'))
        {
            raw = raw[..^1];
        }
        if (raw.Length == 0)
        {
            return;
        }
        JsonElement record;
        try
        {
            using var doc = JsonDocument.Parse(raw);
            record = doc.RootElement.Clone();
        }
        catch (JsonException)
        {
            return;
        }

        if (record.TryGetProperty("type", out var typeEl)
            && typeEl.ValueKind == JsonValueKind.String
            && typeEl.GetString() == "response"
            && record.TryGetProperty("id", out var idEl)
            && idEl.ValueKind == JsonValueKind.String)
        {
            var id = idEl.GetString()!;
            TaskCompletionSource<JsonElement>? completion = null;
            lock (_pendingLock)
            {
                if (_pending.TryGetValue(id, out var pending))
                {
                    completion = pending.Completion;
                }
            }
            completion?.TrySetResult(record);
            return;
        }

        try
        {
            RecordReceived?.Invoke(record);
        }
        catch (Exception)
        {
            // A UI handler must never kill the stdout pump.
        }
    }

    private async Task ReadStderrAsync(Process process)
    {
        try
        {
            var reader = new StreamReader(process.StandardError.BaseStream, new UTF8Encoding(false), false, 4096, leaveOpen: true);
            while (await reader.ReadLineAsync() is { } line)
            {
                lock (_stderrTail)
                {
                    _stderrTail.Enqueue(line);
                    while (_stderrTail.Count > 12)
                    {
                        _stderrTail.Dequeue();
                    }
                }
            }
        }
        catch (Exception)
        {
            // Diagnostics are best effort.
        }
    }

    public async ValueTask DisposeAsync()
    {
        var process = _process;
        if (process is null)
        {
            return;
        }
        _stopping = true;
        try
        {
            lock (_writeLock)
            {
                if (_stdin is not null)
                {
                    try
                    {
                        _stdin.Close();
                    }
                    catch (Exception)
                    {
                        // Already closed.
                    }
                    _stdin = null;
                }
            }
        }
        catch (Exception)
        {
            // Ignore shutdown races.
        }

        try
        {
            if (!process.HasExited)
            {
                using var cts = new CancellationTokenSource(TimeSpan.FromSeconds(3));
                await process.WaitForExitAsync(cts.Token).ConfigureAwait(false);
            }
        }
        catch (OperationCanceledException)
        {
            try
            {
                if (!process.HasExited)
                {
                    process.Kill(entireProcessTree: true);
                    await process.WaitForExitAsync().ConfigureAwait(false);
                }
            }
            catch (Exception)
            {
                // Process may have exited between checks.
            }
        }
        catch (InvalidOperationException)
        {
            // Already exited.
        }

        if (_stdoutPump is not null)
        {
            try { await _stdoutPump.WaitAsync(TimeSpan.FromSeconds(1)).ConfigureAwait(false); } catch (Exception) { }
        }
        if (_stderrPump is not null)
        {
            try { await _stderrPump.WaitAsync(TimeSpan.FromSeconds(1)).ConfigureAwait(false); } catch (Exception) { }
        }
        FailPending("Pi 会话已关闭。");
        process.Exited -= OnProcessExited;
        process.Dispose();
        _process = null;
        _stopping = false;
    }
}
