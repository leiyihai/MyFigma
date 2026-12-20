// Disposable fake Pi RPC endpoint for #96/#101 automated tests (strict LF JSONL).
import { appendFileSync } from 'node:fs';
import { deflateSync } from 'node:zlib';

function crc32(bytes) {
  let c = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) {
    c ^= bytes[i];
    for (let k = 0; k < 8; k++) {
      c = (c >>> 1) ^ (c & 1 ? 0xedb88320 : 0);
    }
  }
  return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type, data) {
  const typeBytes = Buffer.from(type, 'ascii');
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const crcInput = Buffer.concat([typeBytes, data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(crcInput), 0);
  return Buffer.concat([len, typeBytes, data, crc]);
}

function makeSolidPngBase64(width, height, rgba) {
  const sig = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  const rowSize = 1 + width * 4;
  const raw = Buffer.alloc(rowSize * height);
  for (let y = 0; y < height; y++) {
    const row = y * rowSize;
    raw[row] = 0;
    for (let x = 0; x < width; x++) {
      const off = row + 1 + x * 4;
      raw[off] = rgba[0];
      raw[off + 1] = rgba[1];
      raw[off + 2] = rgba[2];
      raw[off + 3] = rgba[3];
    }
  }
  const idat = deflateSync(raw);
  return Buffer.concat([
    sig,
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', idat),
    pngChunk('IEND', Buffer.alloc(0)),
  ]).toString('base64');
}

const FAKE_ORDINARY_READ_PNG_B64 = makeSolidPngBase64(20, 14, [60, 110, 170, 255]);
const FAKE_CODE_RENDER_PNG_B64 = makeSolidPngBase64(24, 18, [220, 110, 45, 255]);
const FAKE_GEN_TOOL_PNG_B64 = makeSolidPngBase64(24, 18, [45, 175, 120, 255]);

const logPath = process.env.FAKE_PI_LOG || '';
const log = entry => {
  if (logPath) appendFileSync(logPath, `${JSON.stringify(entry)}\n`, 'utf8');
};
const writeRecord = obj => {
  process.stdout.write(`${JSON.stringify(obj)}\n`);
};

log({
  event: 'startup',
  argv: process.argv.slice(2),
  cwd: process.cwd(),
});

const pendingUi = new Map();
let activeRun = null;
let messageCount = 0;
let cancelNextNewSession = false;
let ignoreEof = false;
let keepAliveTimer = null;
const commandHistory = [];
let buffer = '';
let currentModel = {
  provider: 'opencode-go',
  id: 'deepseek-v4.1-flash',
  name: 'DeepSeek V4.1 Flash',
  contextWindow: 1000000,
};
let currentThinking = 'high';
const fakeModels = [
  {
    provider: 'opencode-go',
    id: 'deepseek-v4.1-flash',
    name: 'DeepSeek V4.1 Flash',
    contextWindow: 1000000,
    levels: ['low', 'high', 'max'],
  },
  {
    provider: 'opencode-go',
    id: 'deepseek-v4.1-lite',
    name: 'DeepSeek V4.1 Lite',
    contextWindow: 500000,
    levels: ['low', 'high', 'max'],
  },
  {
    provider: 'openai-codex',
    id: 'gpt-5.4',
    name: 'GPT-5.4',
    contextWindow: 200000,
    levels: ['off', 'minimal', 'low', 'medium', 'high', 'xhigh'],
  },
];
let fakeStats = {
  sessionId: 'fake-sess-0099abcd',
  tokens: { input: 1000, output: 250, cacheRead: 750, cacheWrite: 0, total: 2000 },
  cost: 0.0085,
  contextUsage: { tokens: 120000, contextWindow: 1000000, percent: 12 },
};
const fakeUsageByModel = {
  'opencode-go/deepseek-v4.1-flash': {
    short: 84,
    weekly: 37,
    monthly: 80,
  },
  'opencode-go/deepseek-v4.1-lite': {
    short: 55,
    weekly: 22,
    monthly: 70,
  },
  'openai-codex/gpt-5.4': {
    short: 42,
    weekly: 28,
    monthly: 60,
  },
};
let usageSeq = 0;
let initialUsageSent = false;
function buildFakeUsage(model, capturedAt, overrides = {}) {
  const usage = fakeUsageByModel[`${model.provider}/${model.id}`] || { short: 50, weekly: 25, monthly: 40 };
  const short = overrides.short ?? usage.short;
  const weekly = overrides.weekly ?? usage.weekly;
  const monthly = overrides.monthly ?? usage.monthly;
  const nowSeconds = Math.floor(Date.now() / 1000);
  return {
    v: 1,
    status: 'ready',
    providerId: model.provider,
    capturedAt,
    publishedAtMs: overrides.publishedAtMs ?? Date.now(),
    model: `${model.provider}/${model.id}`,
    accountEmail: 'private@example.com',
    accessToken: 'must-not-leak',
    windows: [
      {
        kind: 'hourly',
        label: '5h',
        remainingPercent: short,
        usedPercent: 100 - short,
        displayPercent: short,
        windowMinutes: 300,
        resetsAt: nowSeconds + 3 * 3600,
        resetCountdown: '3h',
      },
      {
        kind: 'weekly',
        label: '1w',
        remainingPercent: weekly,
        usedPercent: 100 - weekly,
        displayPercent: weekly,
        windowMinutes: 10080,
        resetsAt: nowSeconds + 2 * 86400,
        resetCountdown: '2d',
      },
      {
        kind: 'monthly',
        label: '1m',
        remainingPercent: monthly,
        usedPercent: 100 - monthly,
        displayPercent: monthly,
        windowMinutes: 43200,
      },
    ],
  };
}
function emitUsageStatus(statusText) {
  writeRecord({
    type: 'extension_ui_request',
    id: `usage-${++usageSeq}`,
    method: 'setStatus',
    statusKey: 'ligma-companion-usage',
    statusText: typeof statusText === 'string' ? statusText : JSON.stringify(statusText),
  });
}
function emitReadyUsage(model, capturedAt, overrides = {}) {
  emitUsageStatus(buildFakeUsage(model, capturedAt, overrides));
}
function emitUnavailableUsage() {
  emitUsageStatus({ v: 1, status: 'unavailable' });
}

process.stdin.setEncoding('utf8');
process.stdin.on('data', chunk => {
  buffer += chunk;
  while (true) {
    const idx = buffer.indexOf('\n');
    if (idx === -1) break;
    let line = buffer.slice(0, idx);
    buffer = buffer.slice(idx + 1);
    if (line.endsWith('\r')) line = line.slice(0, -1);
    if (!line.length) continue;
    let record;
    try {
      record = JSON.parse(line);
    } catch {
      continue;
    }
    void handleRecord(record);
  }
});

process.stdin.on('end', () => {
  log({ event: 'stdin_eof', ignoreEof });
  if (!ignoreEof) process.exit(0);
});

async function handleRecord(record) {
  log({ event: 'received', record });
  if (record.type === 'extension_ui_response' && typeof record.id === 'string') {
    const resolve = pendingUi.get(record.id);
    if (resolve) {
      pendingUi.delete(record.id);
      resolve(record);
    }
    return;
  }
  const id = String(record.id ?? '');
  if (record.type) commandHistory.push(record.type);
  if (record.type === 'get_state') {
    writeRecord({
      id,
      type: 'response',
      command: 'get_state',
      success: true,
      data: {
        model: currentModel,
        thinkingLevel: currentThinking,
        sessionId: fakeStats.sessionId,
        sessionName: '模拟会话',
        isStreaming: Boolean(activeRun),
        messageCount,
        pendingMessageCount: 0,
        commandHistory: commandHistory.slice(),
      },
    });
    return;
  }
  if (record.type === 'get_available_models') {
    writeRecord({
      id,
      type: 'response',
      command: 'get_available_models',
      success: true,
      data: {
        models: fakeModels.map(({ provider, id: modelId, name, contextWindow }) => ({
          provider,
          id: modelId,
          name,
          contextWindow,
        })),
      },
    });
    return;
  }
  if (record.type === 'get_available_thinking_levels') {
    const found = fakeModels.find(m => m.provider === currentModel.provider && m.id === currentModel.id);
    writeRecord({
      id,
      type: 'response',
      command: 'get_available_thinking_levels',
      success: true,
      data: { levels: found ? found.levels : ['off'] },
    });
    return;
  }
  if (record.type === 'get_session_stats') {
    writeRecord({
      id,
      type: 'response',
      command: 'get_session_stats',
      success: true,
      data: fakeStats,
    });
    if (!initialUsageSent) {
      initialUsageSent = true;
      emitReadyUsage(currentModel, Date.now() - 1000);
    }
    return;
  }
  if (record.type === 'set_model') {
    const found = fakeModels.find(m => m.provider === record.provider && m.id === record.modelId);
    if (!found) {
      writeRecord({
        id,
        type: 'response',
        command: 'set_model',
        success: false,
        error: `未知模型：${record.provider}/${record.modelId}`,
      });
      return;
    }
    const receivedAt = Date.now();
    const previousModel = currentModel;
    currentModel = {
      provider: found.provider,
      id: found.id,
      name: found.name,
      contextWindow: found.contextWindow,
    };
    if (!found.levels.includes(currentThinking)) currentThinking = found.levels[0] || 'off';
    fakeStats = {
      ...fakeStats,
      contextUsage: {
        tokens: 24000,
        contextWindow: found.contextWindow,
        percent: Math.round((24000 / found.contextWindow) * 100),
      },
    };
    writeRecord({
      id,
      type: 'response',
      command: 'set_model',
      success: true,
      data: currentModel,
    });
    // Emulate pi-subscription-usage model_select: clear first, then republished cached
    // account quota for the targeted model (old capturedAt, fresh publication time),
    // then a late event from the previous same-provider model with a newer publication
    // time that the panel must reject by actual Pi context model identity.
    emitUnavailableUsage();
    emitReadyUsage(currentModel, Math.max(Date.now(), receivedAt) - 5000, {
      publishedAtMs: Date.now(),
    });
    emitReadyUsage(previousModel, receivedAt - 1000, {
      short: 99,
      weekly: 98,
      monthly: 97,
      publishedAtMs: Date.now(),
    });
    return;
  }
  if (record.type === 'set_thinking_level') {
    const found = fakeModels.find(m => m.provider === currentModel.provider && m.id === currentModel.id);
    if (!found || !found.levels.includes(record.level)) {
      writeRecord({
        id,
        type: 'response',
        command: 'set_thinking_level',
        success: false,
        error: `不支持的推理档位：${record.level}`,
      });
      return;
    }
    currentThinking = record.level;
    writeRecord({
      id,
      type: 'response',
      command: 'set_thinking_level',
      success: true,
    });
    return;
  }
  if (record.type === 'clear_queue') {
    writeRecord({
      id,
      type: 'response',
      command: 'clear_queue',
      success: true,
      data: { steering: [], followUp: [] },
    });
    return;
  }
  if (record.type === 'abort') {
    if (activeRun) {
      const run = activeRun;
      activeRun = null;
      run.abort();
    }
    writeRecord({
      id,
      type: 'response',
      command: 'abort',
      success: true,
    });
    return;
  }
  if (record.type === 'new_session') {
    if (cancelNextNewSession) {
      cancelNextNewSession = false;
      writeRecord({
        id,
        type: 'response',
        command: 'new_session',
        success: true,
        data: { cancelled: true },
      });
      return;
    }
    messageCount = 0;
    writeRecord({
      id,
      type: 'response',
      command: 'new_session',
      success: true,
      data: { cancelled: false },
    });
    return;
  }
  if (record.type === 'prompt') {
    const message = String(record.message ?? '');
    const images = Array.isArray(record.images) ? record.images : [];
    if (message.includes('[cancel-new-session]')) cancelNextNewSession = true;
    if (message.includes('[ignore-eof]')) {
      ignoreEof = true;
      if (!keepAliveTimer) keepAliveTimer = setInterval(() => {}, 1000);
    }
    if (message.includes('[reject]')) {
      writeRecord({
        id,
        type: 'response',
        command: 'prompt',
        success: false,
        error: '模拟拒绝：当前无法接收该请求',
      });
      return;
    }
    if (message.includes('[crash]')) {
      process.stderr.write('fake-pi simulated fatal stderr line\n');
      process.exit(42);
      return;
    }
    messageCount += 1;
    writeRecord({
      id,
      type: 'response',
      command: 'prompt',
      success: true,
      data: { disposition: 'started' },
    });
    if (message.includes('[usage-unavailable]')) {
      emitUnavailableUsage();
    }
    writeRecord({ type: 'message_start', message: { role: 'assistant' } });

    if (message.includes('[slow]')) {
      const d1 = `慢速首段：${message}`;
      writeRecord({
        type: 'message_update',
        assistantMessageEvent: { type: 'text_delta', delta: d1 },
      });
      await new Promise(resolve => {
        let done = false;
        const finish = aborted => {
          if (done) return;
          done = true;
          clearTimeout(timer);
          activeRun = null;
          if (aborted) {
            writeRecord({
              type: 'message_end',
              message: {
                role: 'assistant',
                stopReason: 'aborted',
                content: [{ type: 'text', text: d1 }],
              },
            });
            writeRecord({ type: 'agent_end', messages: [], willRetry: false });
            writeRecord({ type: 'agent_settled', aborted: true });
          } else {
            const d2 = ' · 慢速完成';
            writeRecord({
              type: 'message_update',
              assistantMessageEvent: { type: 'text_delta', delta: d2 },
            });
            writeRecord({
              type: 'message_end',
              message: {
                role: 'assistant',
                stopReason: 'stop',
                content: [{ type: 'text', text: d1 + d2 }],
              },
            });
            writeRecord({ type: 'agent_end', messages: [], willRetry: false });
            writeRecord({ type: 'agent_settled', aborted: false });
          }
          resolve();
        };
        const timer = setTimeout(() => finish(false), 15000);
        activeRun = { abort: () => finish(true) };
      });
      return;
    }

    if (message.includes('[ordinary-read-image]')) {
      writeRecord({
        type: 'message_update',
        assistantMessageEvent: {
          type: 'toolcall_end',
          toolCall: { id: 'tc-read-only', name: 'read', arguments: { path: 'existing.png' } },
        },
      });
      writeRecord({ type: 'tool_execution_start', toolCallId: 'tc-read-only', toolName: 'read' });
      writeRecord({
        type: 'tool_execution_end',
        toolCallId: 'tc-read-only',
        toolName: 'read',
        isError: false,
        result: { content: [{ type: 'text', text: 'Read existing.png' }] },
      });
      writeRecord({
        type: 'message_end',
        message: { role: 'assistant', stopReason: 'toolUse', content: [] },
      });
      writeRecord({
        type: 'message_end',
        message: {
          role: 'toolResult',
          toolCallId: 'tc-read-only',
          toolName: 'read',
          isError: false,
          content: [
            { type: 'text', text: 'Read image existing.png' },
            { type: 'image', mimeType: 'image/png', data: FAKE_ORDINARY_READ_PNG_B64 },
          ],
        },
      });
      writeRecord({ type: 'message_start', message: { role: 'assistant' } });
      const reply = '已读取现有图片 existing.png（未生成新图）。';
      writeRecord({ type: 'message_update', assistantMessageEvent: { type: 'text_delta', delta: reply } });
      writeRecord({
        type: 'message_end',
        message: { role: 'assistant', stopReason: 'stop', content: [{ type: 'text', text: reply }] },
      });
      writeRecord({ type: 'agent_end', messages: [], willRetry: false });
      writeRecord({ type: 'agent_settled', aborted: false });
      return;
    }

    if (message.includes('[code-render-image]')) {
      writeRecord({
        type: 'message_update',
        assistantMessageEvent: {
          type: 'toolcall_end',
          toolCall: { id: 'tc-write', name: 'write', arguments: { path: 'out.svg' } },
        },
      });
      writeRecord({ type: 'tool_execution_start', toolCallId: 'tc-write', toolName: 'write' });
      writeRecord({
        type: 'tool_execution_end',
        toolCallId: 'tc-write',
        toolName: 'write',
        isError: false,
        result: { content: [{ type: 'text', text: 'Wrote out.svg' }] },
      });
      writeRecord({
        type: 'message_update',
        assistantMessageEvent: {
          type: 'toolcall_end',
          toolCall: { id: 'tc-bash', name: 'bash', arguments: { command: 'render out.svg out.png' } },
        },
      });
      writeRecord({ type: 'tool_execution_start', toolCallId: 'tc-bash', toolName: 'bash' });
      writeRecord({
        type: 'tool_execution_end',
        toolCallId: 'tc-bash',
        toolName: 'bash',
        isError: false,
        result: { content: [{ type: 'text', text: 'Rendered out.png (24x18)' }] },
      });
      writeRecord({
        type: 'message_end',
        message: { role: 'assistant', stopReason: 'toolUse', content: [] },
      });
      writeRecord({
        type: 'message_end',
        message: {
          role: 'toolResult',
          toolCallId: 'tc-write',
          toolName: 'write',
          isError: false,
          content: [{ type: 'text', text: 'Wrote out.svg' }],
        },
      });
      writeRecord({
        type: 'message_end',
        message: {
          role: 'toolResult',
          toolCallId: 'tc-bash',
          toolName: 'bash',
          isError: false,
          content: [{ type: 'text', text: 'Rendered out.png (24x18)' }],
        },
      });

      writeRecord({ type: 'message_start', message: { role: 'assistant' } });
      writeRecord({
        type: 'message_update',
        assistantMessageEvent: {
          type: 'toolcall_end',
          toolCall: { id: 'tc-read-out', name: 'read', arguments: { path: 'out.png' } },
        },
      });
      writeRecord({ type: 'tool_execution_start', toolCallId: 'tc-read-out', toolName: 'read' });
      writeRecord({
        type: 'tool_execution_end',
        toolCallId: 'tc-read-out',
        toolName: 'read',
        isError: false,
        result: { content: [{ type: 'text', text: 'Read out.png' }] },
      });
      writeRecord({
        type: 'message_end',
        message: { role: 'assistant', stopReason: 'toolUse', content: [] },
      });
      writeRecord({
        type: 'message_end',
        message: {
          role: 'toolResult',
          toolCallId: 'tc-read-out',
          toolName: 'read',
          isError: false,
          content: [
            { type: 'text', text: 'Read image out.png' },
            { type: 'image', mimeType: 'image/png', data: FAKE_CODE_RENDER_PNG_B64 },
          ],
        },
      });

      writeRecord({ type: 'message_start', message: { role: 'assistant' } });
      const reply = '已完成代码绘制并转为 PNG：\n\n![preview](out.png)';
      writeRecord({ type: 'message_update', assistantMessageEvent: { type: 'text_delta', delta: reply } });
      writeRecord({
        type: 'message_end',
        message: { role: 'assistant', stopReason: 'stop', content: [{ type: 'text', text: reply }] },
      });
      writeRecord({ type: 'agent_end', messages: [], willRetry: false });
      writeRecord({ type: 'agent_settled', aborted: false });
      return;
    }

    if (message.includes('[gen-image]')) {
      writeRecord({
        type: 'message_update',
        assistantMessageEvent: {
          type: 'toolcall_end',
          toolCall: { id: 'tc-gen', name: 'generate_image', arguments: { prompt: message } },
        },
      });
      writeRecord({ type: 'tool_execution_start', toolCallId: 'tc-gen', toolName: 'generate_image' });
      writeRecord({
        type: 'tool_execution_end',
        toolCallId: 'tc-gen',
        toolName: 'generate_image',
        isError: false,
        result: { content: [{ type: 'text', text: 'Generated 24x18 PNG' }] },
      });
      writeRecord({
        type: 'message_end',
        message: { role: 'assistant', stopReason: 'toolUse', content: [] },
      });
      writeRecord({
        type: 'message_end',
        message: {
          role: 'toolResult',
          toolCallId: 'tc-gen',
          toolName: 'generate_image',
          isError: false,
          content: [
            { type: 'text', text: 'Generated image' },
            { type: 'image', mimeType: 'image/png', data: FAKE_GEN_TOOL_PNG_B64 },
          ],
        },
      });
      writeRecord({ type: 'message_start', message: { role: 'assistant' } });
      const reply = '已通过生图工具生成结果。';
      writeRecord({ type: 'message_update', assistantMessageEvent: { type: 'text_delta', delta: reply } });
      writeRecord({
        type: 'message_end',
        message: { role: 'assistant', stopReason: 'stop', content: [{ type: 'text', text: reply }] },
      });
      writeRecord({ type: 'agent_end', messages: [], willRetry: false });
      writeRecord({ type: 'agent_settled', aborted: false });
      return;
    }

    let uiCancelled = false;
    if (message.includes('[ui-confirm]')) {
      const uiId = `ui-${id}`;
      const waited = new Promise(resolve => {
        const timer = setTimeout(() => {
          pendingUi.delete(uiId);
          resolve(null);
        }, 5000);
        pendingUi.set(uiId, resp => {
          clearTimeout(timer);
          resolve(resp);
        });
      });
      writeRecord({
        type: 'extension_ui_request',
        id: uiId,
        method: 'confirm',
        title: 'Fake Confirm',
        message: 'Should auto cancel',
      });
      const resp = await waited;
      uiCancelled = Boolean(resp && resp.cancelled === true);
    }

    writeRecord({
      type: 'message_update',
      assistantMessageEvent: { type: 'thinking_delta', delta: '分析请求内容…' },
    });
    writeRecord({
      type: 'message_update',
      assistantMessageEvent: {
        type: 'toolcall_end',
        toolCall: { id: 'tc-1', name: 'inspect_png', arguments: { count: images.length } },
      },
    });
    writeRecord({
      type: 'tool_execution_start',
      toolCallId: 'tc-1',
      toolName: 'inspect_png',
    });
    writeRecord({
      type: 'tool_execution_end',
      toolCallId: 'tc-1',
      toolName: 'inspect_png',
      isError: false,
      result: { content: [{ type: 'text', text: `已检查 ${images.length} 张 PNG` }] },
    });

    const imgSummary = images.length > 0
      ? `图片 ${images.length} 张 (${images[0].mimeType}, ${String(images[0].data ?? '').length} b64)`
      : '无图片';
    const chunks = [
      `流式首段：${message}\u2028`,
      `次段：${imgSummary}`,
      uiCancelled ? ' · 已自动取消弹窗' : '',
      '\n<img src=x onerror="window.__xss=1">',
    ].filter(Boolean);

    let fullText = '';
    for (const delta of chunks) {
      await new Promise(r => setTimeout(r, 40));
      fullText += delta;
      writeRecord({
        type: 'message_update',
        assistantMessageEvent: { type: 'text_delta', delta },
      });
    }

    writeRecord({
      type: 'message_end',
      message: {
        role: 'assistant',
        stopReason: 'stop',
        content: [
          { type: 'thinking', thinking: '分析请求内容…' },
          { type: 'text', text: fullText },
        ],
      },
    });
    writeRecord({ type: 'agent_end', messages: [], willRetry: false });
    writeRecord({ type: 'agent_settled', aborted: false });
    return;
  }

  writeRecord({
    id,
    type: 'response',
    command: String(record.type ?? 'unknown'),
    success: false,
    error: `Unsupported fake command: ${record.type}`,
  });
}
