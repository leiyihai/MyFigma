using System.Text.Json;

namespace MyFigma.Companion.Tests;

public static class Tickets89Tests
{
    [Test]
    public static async Task ExplicitSendSubmitsImageAndStreamsReplyUntilAgentSettled()
    {
        using var host = await TestUiHost.CreateAsync();
        var window = host.Window;
        SystemClipboard.WritePng(ImageAttachment.FromPng(TestFixtures.Png, "参考图"));
        Assert.True(await window.PasteFromClipboardAsync());
        window.DraftText = "请参考这张图制作按钮";
        Assert.Equal(0, host.Pi.PromptCount, "点击发送前不应提交 prompt。");

        var sent = await window.SendAsync();

        Assert.True(sent);
        Assert.Equal(1, host.Pi.PromptCount);
        Assert.Equal("请参考这张图制作按钮", host.Pi.LastPromptText);
        var payload = host.Pi.PromptPayloads.Single();
        var images = payload?["images"] as List<Dictionary<string, object?>>;
        Assert.True(images is { Count: 1 }, "prompt 应包含一个图片附件。");
        Assert.Equal(TestFixtures.PngBase64, images![0]["data"]);
        Assert.Equal("image/png", images[0]["mimeType"]);
        Assert.Equal(1, window.Messages.Count, "发送后先显示用户消息。");
        Assert.Equal("user", window.Messages[0].Role);
        Assert.Equal(1, window.Messages[0].Images.Count);
        Assert.Equal(string.Empty, window.DraftText, "已提交的草稿应清空。");
        Assert.Equal(0, window.PendingAttachments.Count, "已提交的附件应清空。");
        Assert.True(window.IsBusy, "prompt 已接受但任务尚未结束时应保持忙碌。");

        host.Pi.Emit(new Dictionary<string, object?>
        {
            ["type"] = "message_start",
            ["message"] = new Dictionary<string, object?> { ["role"] = "assistant", ["content"] = Array.Empty<object>() },
        });
        host.Pi.Emit(new Dictionary<string, object?>
        {
            ["type"] = "message_update",
            ["assistantMessageEvent"] = new Dictionary<string, object?> { ["type"] = "text_delta", ["contentIndex"] = 0, ["delta"] = "第一段" },
        });
        await Wait.UntilAsync(() => window.Messages.Any(m => m.Role == "assistant" && m.Text.Contains("第一段") && m.IsStreaming), "流式文本应逐步显示");
        Assert.True(window.IsBusy, "流式输出中仍应为忙碌。");

        host.Pi.Emit(new Dictionary<string, object?>
        {
            ["type"] = "message_end",
            ["message"] = new Dictionary<string, object?>
            {
                ["role"] = "assistant",
                ["content"] = new object[] { new Dictionary<string, object?> { ["type"] = "text", ["text"] = "完整回复" } },
                ["stopReason"] = "stop",
            },
        });
        await Wait.UntilAsync(() => window.Messages.Any(m => m.Role == "assistant" && m.Text == "完整回复" && !m.IsStreaming), "最终消息应替换为权威内容");
        Assert.True(window.IsBusy, "收到 message_end 后仍需等待 agent_settled。");

        host.Pi.Emit(new Dictionary<string, object?> { ["type"] = "agent_settled", ["aborted"] = false });
        await Wait.UntilAsync(() => !window.IsBusy, "agent_settled 后应结束忙碌状态");
        Assert.Equal(2, window.Messages.Count);
    }

    [Test]
    public static async Task StopSendsAbortAndEndsBusyState()
    {
        using var host = await TestUiHost.CreateAsync();
        var window = host.Window;
        window.DraftText = "慢任务";
        Assert.True(await window.SendAsync());
        host.Pi.Emit(new Dictionary<string, object?>
        {
            ["type"] = "message_start",
            ["message"] = new Dictionary<string, object?> { ["role"] = "assistant", ["content"] = Array.Empty<object>() },
        });
        host.Pi.Emit(new Dictionary<string, object?>
        {
            ["type"] = "message_update",
            ["assistantMessageEvent"] = new Dictionary<string, object?> { ["type"] = "text_delta", ["delta"] = "正在生成" },
        });
        await Wait.UntilAsync(() => window.Messages.Any(m => m.IsStreaming && m.Text.Contains("正在生成")), "任务应仍在流式输出");
        Assert.True(window.IsBusy);

        await window.StopAsync();

        Assert.Equal(1, host.Pi.RequestsOf("abort").Count(), "停止应发送正式 abort 命令。");
        Assert.False(window.IsBusy, "停止后应能继续输入和发送。");
        Assert.False(window.IsStopping);
        Assert.Contains("已停止", window.NotificationText);
        Assert.True(window.Messages.All(m => !m.IsStreaming), "停止后不应保留流式光标。");

        await window.StopAsync();
        Assert.Equal(1, host.Pi.RequestsOf("abort").Count(), "空闲时再次停止不应重复发送 abort。");
    }

    [Test]
    public static async Task NewSessionClearsConversationAndKeepsIndependentSession()
    {
        using var host = await TestUiHost.CreateAsync();
        var window = host.Window;
        window.DraftText = "第一轮";
        Assert.True(await window.SendAsync());
        host.Pi.Emit(new Dictionary<string, object?>
        {
            ["type"] = "message_end",
            ["message"] = new Dictionary<string, object?>
            {
                ["role"] = "assistant",
                ["content"] = new object[] { new Dictionary<string, object?> { ["type"] = "text", ["text"] = "回复" } },
                ["stopReason"] = "stop",
            },
        });
        host.Pi.Emit(new Dictionary<string, object?> { ["type"] = "agent_settled", ["aborted"] = false });
        await Wait.UntilAsync(() => !window.IsBusy, "第一轮应先结束");
        window.DraftText = "保留的草稿";
        var oldSession = host.Pi.SessionId;

        var created = await window.NewSessionAsync();

        Assert.True(created);
        Assert.Equal(1, host.Pi.RequestsOf("new_session").Count());
        Assert.True(host.Pi.SessionId != oldSession, "应新建独立会话。");
        Assert.Equal(0, window.Messages.Count, "新会话应清空旧对话。");
        Assert.Equal("保留的草稿", window.DraftText, "新会话不应清掉未发送草稿。");
        Assert.Equal(0, host.Pi.RequestsOf("set_model").Count(), "新会话不应改动 CLI 的模型设置。");
        Assert.Contains("已新建会话", window.NotificationText);
    }

    [Test]
    public static async Task PromptRejectionKeepsDraftAndPendingAttachment()
    {
        using var host = await TestUiHost.CreateAsync();
        var window = host.Window;
        SystemClipboard.WritePng(ImageAttachment.FromPng(TestFixtures.Png));
        Assert.True(await window.PasteFromClipboardAsync());
        window.DraftText = "不应丢失";
        host.Pi.FailPrompt = true;
        host.Pi.PromptError = "模型不可用：离线";

        var sent = await window.SendAsync();

        Assert.False(sent);
        Assert.Equal("不应丢失", window.DraftText, "失败时草稿应保留。");
        Assert.Equal(1, window.PendingAttachments.Count, "失败时附件应保留。");
        Assert.Equal(0, window.Messages.Count, "未被接受的提示词不应显示为已发送。");
        Assert.False(window.IsBusy);
        Assert.Contains("发送失败", window.NotificationText);
        Assert.Contains("模型不可用：离线", window.NotificationText);
    }

    [Test]
    public static async Task ExtensionDialogRequestsAreCancelledSoPiDoesNotHang()
    {
        using var host = await TestUiHost.CreateAsync();
        host.Pi.Emit(new Dictionary<string, object?>
        {
            ["type"] = "extension_ui_request",
            ["id"] = "dialog-1",
            ["method"] = "select",
            ["title"] = "选择",
            ["options"] = new[] { "A", "B" },
        });
        await Wait.UntilAsync(() => host.Pi.RawSent.Count == 1, "伴随窗口应回应扩展弹窗");
        Assert.Equal("extension_ui_response", host.Pi.RawSent[0]["type"]);
        Assert.Equal("dialog-1", host.Pi.RawSent[0]["id"]);
        Assert.Equal(true, host.Pi.RawSent[0]["cancelled"]);
    }

    [Test]
    public static async Task PiRpcClientFramesJsonlStrictlyAndCorrelatesResponses()
    {
        var node = CompanionOptions.FindOnPath("node.exe") ?? CompanionOptions.FindOnPath("node")
            ?? throw new Exception("测试需要 node 可执行文件。");
        var workspace = new TestWorkspace();
        try
        {
            var script = Path.Combine(workspace.Root, "fake-rpc.mjs");
            File.WriteAllText(script, """
import process from "node:process";
let buffer = "";
process.stdin.setEncoding("utf8");
process.stdin.on("data", (chunk) => {
  buffer += chunk;
  let index;
  while ((index = buffer.indexOf("\n")) >= 0) {
    const raw = buffer.slice(0, index).replace(/\r$/, "");
    buffer = buffer.slice(index + 1);
    if (!raw) continue;
    const record = JSON.parse(raw);
    if (record.type === "get_state") {
      process.stdout.write(JSON.stringify({ type: "response", id: record.id, command: "get_state", success: true, data: { marker: "left\u2028right", sessionId: "s1" } }) + "\n");
    } else if (record.type === "prompt") {
      process.stdout.write(JSON.stringify({ type: "response", id: record.id, command: "prompt", success: true, data: { disposition: "started" } }) + "\n");
      process.stdout.write(JSON.stringify({ type: "message_start", message: { role: "assistant", content: [] } }) + "\n");
      process.stdout.write(JSON.stringify({ type: "message_update", assistantMessageEvent: { type: "text_delta", delta: "事件里的\u2029文本" } }) + "\n");
      process.stdout.write(JSON.stringify({ type: "agent_settled", aborted: false }) + "\n");
    } else if (record.type === "abort") {
      process.stdout.write(JSON.stringify({ type: "response", id: record.id, command: "abort", success: true }) + "\n");
    }
  }
});
""");
            await using var client = new PiRpcClient(new PiLaunch(node, [script], workspace.Root));
            var events = new List<JsonElement>();
            client.RecordReceived += record => events.Add(record);
            await client.StartAsync();
            var state = await client.RequestAsync("get_state");
            Assert.True(state.Success);
            Assert.Equal("left\u2028right", state.Data?.GetProperty("marker").GetString(), "JSON 字符串中的 U+2028 不应切断记录。");
            var prompt = await client.RequestAsync("prompt", new Dictionary<string, object?> { ["message"] = "hi" });
            Assert.True(prompt.Success);
            await Wait.UntilAsync(() => events.Count >= 3, "应收到流式事件");
            Assert.Equal("message_start", events[0].GetProperty("type").GetString());
            Assert.Equal("事件里的\u2029文本", events[1].GetProperty("assistantMessageEvent").GetProperty("delta").GetString());
            await client.DisposeAsync();
            Assert.False(client.IsRunning);
        }
        finally
        {
            workspace.Dispose();
        }
    }
}
