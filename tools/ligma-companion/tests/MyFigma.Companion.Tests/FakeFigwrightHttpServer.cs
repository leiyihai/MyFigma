using System.Net;
using System.Net.Sockets;
using System.Text;
using System.Text.Json;

namespace MyFigma.Companion.Tests;

public sealed class FakeFigwrightHttpServer : IDisposable
{
    public sealed class Session
    {
        public required string Id { get; init; }
        public required string FileName { get; set; }
        public required string PluginVersion { get; set; }
        public required Dictionary<string, string> Pages { get; init; }
        public required string CurrentPageId { get; set; }
    }

    public sealed record RpcCall(string Tool, string? SessionId, Dictionary<string, object?> Args);
    public sealed record ImageWrite(string SessionId, Dictionary<string, object?> Args);

    private readonly TcpListener _listener;
    private readonly CancellationTokenSource _cts = new();
    private readonly Task _loop;
    private int _nodeCounter;

    public string ServerVersion { get; set; } = "0.8.1";
    public List<Session> Sessions { get; } = [];
    public string? ActiveSessionId { get; set; }
    public List<RpcCall> RpcCalls { get; } = [];
    public List<ImageWrite> Writes { get; } = [];
    public string? ListFilesError { get; set; }
    public bool AbortImportConnection { get; set; }
    public Uri BaseUri { get; }

    public FakeFigwrightHttpServer()
    {
        _listener = new TcpListener(IPAddress.Loopback, 0);
        _listener.Start();
        var port = ((IPEndPoint)_listener.LocalEndpoint).Port;
        BaseUri = new Uri($"http://127.0.0.1:{port}");
        var pageA = new Dictionary<string, string> { ["page-a"] = "Page A", ["page-b"] = "Page B" };
        Sessions.Add(new Session
        {
            Id = "sess-a",
            FileName = "同名稿",
            PluginVersion = "0.7.0",
            Pages = pageA,
            CurrentPageId = "page-a",
        });
        ActiveSessionId = "sess-a";
        _loop = Task.Run(() => AcceptLoopAsync(_cts.Token));
    }

    public void SetCurrentPage(string sessionId, string pageId)
    {
        var session = Sessions.First(s => s.Id == sessionId);
        session.CurrentPageId = pageId;
    }

    public void SetTarget(string sessionId, string fileName, string pageId, string pageName, string pluginVersion = "0.7.0")
    {
        Sessions.Clear();
        Sessions.Add(new Session
        {
            Id = sessionId,
            FileName = fileName,
            PluginVersion = pluginVersion,
            Pages = new Dictionary<string, string> { [pageId] = pageName },
            CurrentPageId = pageId,
        });
        ActiveSessionId = sessionId;
    }

    private async Task AcceptLoopAsync(CancellationToken cancellationToken)
    {
        while (!cancellationToken.IsCancellationRequested)
        {
            TcpClient client;
            try
            {
                client = await _listener.AcceptTcpClientAsync(cancellationToken);
            }
            catch (Exception)
            {
                break;
            }
            _ = Task.Run(() => HandleClientAsync(client, cancellationToken), cancellationToken);
        }
    }

    private async Task HandleClientAsync(TcpClient client, CancellationToken cancellationToken)
    {
        using (client)
        {
            try
            {
                client.NoDelay = true;
                var stream = client.GetStream();
                var headerBytes = new List<byte>();
                var one = new byte[1];
                while (headerBytes.Count < 65536)
                {
                    var read = await stream.ReadAsync(one.AsMemory(0, 1), cancellationToken);
                    if (read == 0) return;
                    headerBytes.Add(one[0]);
                    if (headerBytes.Count >= 4
                        && headerBytes[^4] == (byte)'\r' && headerBytes[^3] == (byte)'\n'
                        && headerBytes[^2] == (byte)'\r' && headerBytes[^1] == (byte)'\n')
                    {
                        break;
                    }
                }
                var headerText = Encoding.ASCII.GetString(headerBytes.ToArray());
                var lines = headerText.Split("\r\n", StringSplitOptions.RemoveEmptyEntries);
                if (lines.Length == 0) return;
                var requestLine = lines[0].Split(' ');
                if (requestLine.Length < 2) return;
                var method = requestLine[0];
                var path = requestLine[1];
                var headers = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase);
                foreach (var line in lines.Skip(1))
                {
                    var colon = line.IndexOf(':');
                    if (colon > 0)
                    {
                        headers[line[..colon].Trim()] = line[(colon + 1)..].Trim();
                    }
                }
                var contentLength = headers.TryGetValue("content-length", out var lengthText)
                    && int.TryParse(lengthText, out var parsed) ? parsed : 0;
                var body = new byte[contentLength];
                var offset = 0;
                while (offset < contentLength)
                {
                    var read = await stream.ReadAsync(body.AsMemory(offset, contentLength - offset), cancellationToken);
                    if (read == 0) break;
                    offset += read;
                }

                if (method == "GET" && path == "/ping")
                {
                    var ping = new Dictionary<string, object?>
                    {
                        ["ok"] = true,
                        ["serverVersion"] = ServerVersion,
                        ["buildId"] = 12345,
                        ["plugins"] = Sessions.Count,
                        ["activeSessionId"] = ActiveSessionId,
                        ["sessions"] = Sessions.Select(s => new Dictionary<string, object?>
                        {
                            ["id"] = s.Id,
                            ["fileName"] = s.FileName,
                            ["pageName"] = s.Pages.GetValueOrDefault(s.CurrentPageId),
                            ["lastActivityAt"] = 1000,
                            ["pluginVersion"] = s.PluginVersion,
                        }).ToList(),
                    };
                    await WriteResponseAsync(stream, 200, "application/json", Encoding.UTF8.GetBytes(JsonSerializer.Serialize(ping)), cancellationToken);
                    return;
                }
                if (method == "POST" && path == "/rpc")
                {
                    var decoded = MessagePackCodec.Decode(body) as Dictionary<string, object?>;
                    if (decoded is null)
                    {
                        return;
                    }
                    var requestId = decoded.GetValueOrDefault("requestId") as string ?? string.Empty;
                    var tool = decoded.GetValueOrDefault("toolName") as string ?? string.Empty;
                    var sessionId = decoded.GetValueOrDefault("sessionId") as string;
                    var args = decoded.GetValueOrDefault("args") as Dictionary<string, object?> ?? [];
                    RpcCalls.Add(new RpcCall(tool, sessionId, args));

                    if (tool == "list_files")
                    {
                        var files = Sessions.Select(s =>
                        {
                            var map = new Dictionary<string, object?>
                            {
                                ["sessionId"] = s.Id,
                                ["fileName"] = s.FileName,
                                ["pluginVersion"] = s.PluginVersion,
                                ["currentPage"] = new Dictionary<string, object?>
                                {
                                    ["id"] = s.CurrentPageId,
                                    ["name"] = s.Pages.GetValueOrDefault(s.CurrentPageId) ?? string.Empty,
                                },
                                ["routed"] = s.Id == ActiveSessionId,
                                ["bound"] = false,
                                ["fileKey"] = null,
                            };
                            // A read-only file's plugin probe can fail; the active session carries the error.
                            if (ListFilesError is not null && s.Id == ActiveSessionId)
                            {
                                map["error"] = ListFilesError;
                            }
                            return map;
                        }).ToList();
                        await WriteMsgpackAsync(stream, new Dictionary<string, object?>
                        {
                            ["kind"] = "ok",
                            ["requestId"] = requestId,
                            ["result"] = new Dictionary<string, object?> { ["files"] = files },
                        }, cancellationToken);
                        return;
                    }
                    if (tool == "get_selection")
                    {
                        var session = Sessions.FirstOrDefault(s => s.Id == sessionId);
                        if (session is null)
                        {
                            await WriteMsgpackAsync(stream, new Dictionary<string, object?>
                            {
                                ["kind"] = "err",
                                ["requestId"] = requestId,
                                ["code"] = "PLUGIN_DISCONNECTED",
                                ["message"] = "pinned session not connected",
                            }, cancellationToken);
                            return;
                        }
                        await WriteMsgpackAsync(stream, new Dictionary<string, object?>
                        {
                            ["kind"] = "ok",
                            ["requestId"] = requestId,
                            ["result"] = new Dictionary<string, object?>
                            {
                                ["pageId"] = session.CurrentPageId,
                                ["pageName"] = session.Pages.GetValueOrDefault(session.CurrentPageId) ?? string.Empty,
                                ["nodes"] = new List<object?>(),
                            },
                        }, cancellationToken);
                        return;
                    }
                    if (tool == "import_image")
                    {
                        if (AbortImportConnection)
                        {
                            client.Client.Close();
                            return;
                        }
                        var session = Sessions.FirstOrDefault(s => s.Id == sessionId);
                        var parentId = args.GetValueOrDefault("parentId") as string;
                        if (session is null || string.IsNullOrWhiteSpace(parentId) || !session.Pages.ContainsKey(parentId))
                        {
                            await WriteMsgpackAsync(stream, new Dictionary<string, object?>
                            {
                                ["kind"] = "err",
                                ["requestId"] = requestId,
                                ["code"] = "INVALID_PARAMS",
                                ["message"] = "parent page not found in pinned session",
                            }, cancellationToken);
                            return;
                        }
                        Writes.Add(new ImageWrite(sessionId!, args));
                        var nodeId = $"fake-node-{++_nodeCounter}";
                        await WriteMsgpackAsync(stream, new Dictionary<string, object?>
                        {
                            ["kind"] = "ok",
                            ["requestId"] = requestId,
                            ["result"] = new Dictionary<string, object?>
                            {
                                ["ok"] = true,
                                ["nodeId"] = nodeId,
                                ["name"] = args.GetValueOrDefault("name") as string ?? "Pi 生成图",
                                ["type"] = "RECTANGLE",
                            },
                        }, cancellationToken);
                        return;
                    }
                    await WriteMsgpackAsync(stream, new Dictionary<string, object?>
                    {
                        ["kind"] = "err",
                        ["requestId"] = requestId,
                        ["code"] = "METHOD_NOT_FOUND",
                        ["message"] = $"unknown tool {tool}",
                    }, cancellationToken);
                    return;
                }
                await WriteResponseAsync(stream, 404, "application/json", Encoding.UTF8.GetBytes("{\"error\":\"not found\"}"), cancellationToken);
            }
            catch (Exception)
            {
                // Connection closed by test.
            }
        }
    }

    private static Task WriteMsgpackAsync(Stream stream, Dictionary<string, object?> body, CancellationToken cancellationToken)
        => WriteResponseAsync(stream, 200, "application/msgpack", MessagePackCodec.Encode(body), cancellationToken);

    private static async Task WriteResponseAsync(Stream stream, int status, string contentType, byte[] body, CancellationToken cancellationToken)
    {
        var head = $"HTTP/1.1 {status} {(status == 200 ? "OK" : "Error")}\r\nContent-Type: {contentType}\r\nContent-Length: {body.Length}\r\nConnection: close\r\n\r\n";
        var headBytes = Encoding.ASCII.GetBytes(head);
        await stream.WriteAsync(headBytes, cancellationToken);
        await stream.WriteAsync(body, cancellationToken);
        await stream.FlushAsync(cancellationToken);
    }

    private bool _disposed;

    public void Dispose()
    {
        if (_disposed) return;
        _disposed = true;
        try { _cts.Cancel(); } catch (Exception) { }
        try { _listener.Stop(); } catch (Exception) { }
        try { _loop.Wait(TimeSpan.FromSeconds(1)); } catch (Exception) { }
        _cts.Dispose();
    }
}
