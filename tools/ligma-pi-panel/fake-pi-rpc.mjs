// Disposable fake Pi RPC endpoint for #96/#101/session-history automated tests (strict LF JSONL).
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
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

function emitToolStep(steps) {
  for (const step of steps) {
    writeRecord({
      type: 'message_update',
      assistantMessageEvent: {
        type: 'toolcall_end',
        toolCall: { id: step.id, name: step.name, arguments: step.args },
      },
    });
    writeRecord({
      type: 'tool_execution_start',
      toolCallId: step.id,
      toolName: step.name,
      args: step.args,
    });
    writeRecord({
      type: 'tool_execution_end',
      toolCallId: step.id,
      toolName: step.name,
      isError: false,
      result: { content: [{ type: 'text', text: step.executionText }] },
    });
  }
  writeRecord({
    type: 'message_end',
    message: { role: 'assistant', stopReason: 'toolUse', content: [] },
  });
  for (const step of steps) {
    writeRecord({
      type: 'message_end',
      message: {
        role: 'toolResult',
        toolCallId: step.id,
        toolName: step.name,
        isError: false,
        content: step.resultContent,
      },
    });
  }
}

function emitFinalReply(reply) {
  const msg = { role: 'assistant', stopReason: 'stop', content: [{ type: 'text', text: reply }] };
  recordSessionMessage(msg);
  writeRecord({ type: 'message_start', message: { role: 'assistant' } });
  writeRecord({
    type: 'message_update',
    assistantMessageEvent: { type: 'text_delta', delta: reply },
  });
  writeRecord({
    type: 'message_end',
    message: msg,
  });
  writeRecord({ type: 'agent_end', messages: [], willRetry: false });
  writeRecord({ type: 'agent_settled', aborted: false });
}

const argv = process.argv.slice(2);
function getArg(flag) {
  const idx = argv.indexOf(flag);
  return idx >= 0 && idx + 1 < argv.length ? argv[idx + 1] : '';
}
const sessionDir = getArg('--session-dir');
const initialSessionPath = getArg('--session');

log({
  event: 'startup',
  argv,
  cwd: process.cwd(),
});

const pendingUi = new Map();
let activeRun = null;
let messageCount = 0;
let cancelNextNewSession = false;
let cancelNextSwitchSession = false;
let ignoreEof = false;
let keepAliveTimer = null;
const commandHistory = [];
let buffer = '';
let sessionSeq = 1;
let currentSessionId = 'fake-sess-0099abcd';
let currentSessionName = '模拟会话';
let currentSessionFile = '';
let currentSessionCreated = false;
let sessionMessages = [];

function loadSessionFromDisk(filePath) {
  const raw = readFileSync(filePath, 'utf8');
  let id = '';
  let name = null;
  const loaded = [];
  for (const line of raw.split(/\r?\n/)) {
    if (!line.trim()) continue;
    let rec;
    try { rec = JSON.parse(line); } catch { continue; }
    if (rec.type === 'session' && typeof rec.id === 'string' && rec.id.trim()) {
      id = rec.id.trim();
    } else if (rec.type === 'session_info' && typeof rec.name === 'string' && rec.name.trim()) {
      name = rec.name.trim();
    } else if (rec.type === 'message' && rec.message) {
      loaded.push(rec.message);
    }
  }
  currentSessionFile = filePath;
  currentSessionCreated = true;
  currentSessionId = id || `fake-sess-loaded-${++sessionSeq}`;
  currentSessionName = name;
  sessionMessages = loaded;
  messageCount = loaded.length;
  fakeStats.sessionId = currentSessionId;
}

function ensureSessionFile() {
  if (!sessionDir) return;
  if (!currentSessionFile) {
    mkdirSync(sessionDir, { recursive: true });
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    currentSessionFile = join(sessionDir, `${stamp}_${currentSessionId}.jsonl`);
  }
  if (!currentSessionCreated) {
    mkdirSync(sessionDir, { recursive: true });
    writeFileSync(
      currentSessionFile,
      `${JSON.stringify({ type: 'session', version: 3, id: currentSessionId, timestamp: new Date().toISOString(), cwd: process.cwd() })}\n`,
      'utf8',
    );
    currentSessionCreated = true;
  }
}

function appendSessionLine(obj) {
  if (!sessionDir) return;
  ensureSessionFile();
  appendFileSync(currentSessionFile, `${JSON.stringify(obj)}\n`, 'utf8');
}

function recordSessionMessage(message) {
  sessionMessages.push(message);
  appendSessionLine({ type: 'message', timestamp: new Date().toISOString(), message });
}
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
  sessionId: currentSessionId,
  tokens: { input: 1000, output: 250, cacheRead: 750, cacheWrite: 0, total: 2000 },
  cost: 0.0085,
  contextUsage: { tokens: 120000, contextWindow: 1000000, percent: 12 },
};
if (initialSessionPath && existsSync(initialSessionPath)) {
  loadSessionFromDisk(initialSessionPath);
}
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
        sessionId: currentSessionId,
        sessionFile: currentSessionFile || null,
        sessionName: currentSessionName,
        isStreaming: Boolean(activeRun),
        messageCount,
        pendingMessageCount: 0,
        commandHistory: commandHistory.slice(),
      },
    });
    return;
  }
  if (record.type === 'get_commands') {
    const skill = existsSync(join(process.cwd(), 'fixture-workspace-b')) ? 'skill:local-b' : 'skill:local-default';
    writeRecord({
      id, type: 'response', command: 'get_commands', success: true,
      data: { commands: [
        { name: 'skill:grill-with-docs', source: 'skill', sourceInfo: { scope: 'user' } },
        { name: 'draft-design', source: 'prompt', sourceInfo: { scope: 'user' } },
        { name: skill, source: 'skill', sourceInfo: { scope: 'project', path: 'must-not-leak' } },
        { name: 'terminal-test', description: 'Terminal dialog', source: 'extension' },
      ] },
    });
    return;
  }
  if (record.type === 'compact') {
    await new Promise(resolve => setTimeout(resolve, 400));
    writeRecord({ id, type: 'response', command: 'compact', success: true, data: { result: {} } });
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
    sessionSeq += 1;
    currentSessionId = `fake-sess-${String(sessionSeq).padStart(4, '0')}`;
    currentSessionName = null;
    currentSessionFile = '';
    currentSessionCreated = false;
    sessionMessages = [];
    fakeStats.sessionId = currentSessionId;
    writeRecord({
      id,
      type: 'response',
      command: 'new_session',
      success: true,
      data: { cancelled: false },
    });
    return;
  }
  if (record.type === 'set_session_name') {
    const nextName = String(record.name ?? '').trim();
    if (!nextName) {
      writeRecord({
        id,
        type: 'response',
        command: 'set_session_name',
        success: false,
        error: 'Session name cannot be empty',
      });
      return;
    }
    currentSessionName = nextName;
    appendSessionLine({ type: 'session_info', name: nextName, timestamp: new Date().toISOString() });
    writeRecord({
      id,
      type: 'response',
      command: 'set_session_name',
      success: true,
    });
    return;
  }
  if (record.type === 'switch_session') {
    const targetPath = String(record.sessionPath ?? '');
    if (cancelNextSwitchSession || targetPath.includes('cancel')) {
      cancelNextSwitchSession = false;
      writeRecord({
        id,
        type: 'response',
        command: 'switch_session',
        success: true,
        data: { cancelled: true },
      });
      return;
    }
    if (!targetPath || !existsSync(targetPath)) {
      writeRecord({
        id,
        type: 'response',
        command: 'switch_session',
        success: false,
        error: `Session not found: ${targetPath}`,
      });
      return;
    }
    loadSessionFromDisk(targetPath);
    writeRecord({
      id,
      type: 'response',
      command: 'switch_session',
      success: true,
      data: { cancelled: false },
    });
    return;
  }
  if (record.type === 'get_messages') {
    writeRecord({
      id,
      type: 'response',
      command: 'get_messages',
      success: true,
      data: { messages: sessionMessages },
    });
    return;
  }
  if (record.type === 'prompt') {
    const message = String(record.message ?? '');
    const images = Array.isArray(record.images) ? record.images : [];
    if (message.includes('[pigma-original]')) {
      recordSessionMessage({ role: 'user', content: [{ type: 'text', text: message }] });
      writeRecord({ id, type: 'response', command: 'prompt', success: true, data: { disposition: 'started' } });
      const path = '4k-artifact.png';
      writeFileSync(join(process.cwd(), path), Buffer.from(makeSolidPngBase64(3840, 2160, [30, 100, 160, 255]), 'base64'));
      // Simulate real Pi flow: bash renders -> read self-checks (1152x648 preview) -> publish_generated_image delivers 4K original twice.
      const bashCall = { role: 'assistant', content: [{ type: 'toolCall', id: `bash-${id}`, name: 'bash', arguments: { command: 'render 4k-artifact.png' } }] };
      const bashRes = { role: 'toolResult', toolCallId: `bash-${id}`, toolName: 'bash', isError: false, content: [{ type: 'text', text: 'ok' }] };
      const readCall = { role: 'assistant', content: [{ type: 'toolCall', id: `read-${id}`, name: 'read', arguments: { path } }] };
      const readRes = { role: 'toolResult', toolCallId: `read-${id}`, toolName: 'read', isError: false, content: [{ type: 'image', mimeType: 'image/png', data: makeSolidPngBase64(1152, 648, [30, 100, 160, 255]) }] };
      for (const msg of [bashCall, bashRes, readCall, readRes]) {
        recordSessionMessage(msg);
        if (msg.role === 'assistant') {
          const call = msg.content[0];
          writeRecord({ type: 'tool_execution_start', toolCallId: call.id, toolName: call.name, args: call.arguments });
        } else {
          writeRecord({ type: 'message_end', message: msg });
        }
      }
      for (let i = 0; i < 2; i++) {
        const uiId = `publish-${id}-${i}`;
        const pending = new Promise(resolve => pendingUi.set(uiId, resolve));
        writeRecord({ type: 'extension_ui_request', id: uiId, method: 'input', title: 'pigma:image:1', placeholder: path });
        const response = await pending;
        const value = JSON.parse(response.value || '{}');
        const result = {
          role: 'toolResult', toolCallId: uiId, toolName: 'publish_generated_image', isError: !value.ok,
          details: value.ok ? { pigmaOriginal: value.token } : {},
          content: [{ type: 'text', text: value.ok ? '已交付原件' : (value.error || '无法交付') }],
        };
        recordSessionMessage(result);
        writeRecord({ type: 'message_end', message: result });
      }
      emitFinalReply('4K 图已生成');
      return;
    }
    if (/\[canvas-(read|write|hold|update|partial)\]/.test(message)) {
      writeRecord({ id, type: 'response', command: 'prompt', success: true, data: { disposition: 'started' } });
      let callSeq = 0;
      const canvas = async input => {
        const uiId = `canvas-${id}-${++callSeq}`;
        const pending = new Promise(resolve => pendingUi.set(uiId, resolve));
        writeRecord({ type: 'extension_ui_request', id: uiId, method: 'input',
          title: 'myfigma:canvas:1', placeholder: JSON.stringify(input) });
        const result = await pending;
        return JSON.parse(result.value || '{}');
      };
      const snapshot = await canvas({ operation: 'inspect' });
      if (message.includes('[canvas-read]')) {
        emitFinalReply(snapshot.currentPage?.name ? '已读取当前页面：' + snapshot.currentPage.name : '原生画布未接入');
        return;
      }
      if (message.includes('[canvas-hold]')) {
        writeRecord({ type: 'message_start', message: { role: 'assistant' } });
        writeRecord({ type: 'message_update', assistantMessageEvent: { type: 'text_delta', delta: '画布目标已记录' } });
        await new Promise(resolve => setTimeout(resolve, 1600));
      }
      const operations = message.includes('[canvas-update]')
        ? [{ kind: 'update', nodeId: '1:2', text: '修改后的标题' }]
        : [
          { kind: 'frame', ref: 'layout', name: '最小测试界面', width: 360, height: 200 },
          { kind: 'text', parentRef: 'layout', name: '测试标题', text: '测试标题', fontSize: 20 },
        ];
      const write = await canvas({ operation: 'apply', operations });
      if (message.includes('[canvas-partial]')) {
        // Even a model that requests a retry after an uncertain result must be refused
        const retry = await canvas({ operation: 'apply', operations });
        const confirmed = (write.confirmed || []).map(item => item.name).join('、');
        emitFinalReply(`已确认：${confirmed}；${write.unknown ? '结果未知' : '明确结果'}；${retry.ok ? '重试成功' : '拒绝重试'}`);
      } else if (write.ok) {
        const result = await canvas({ operation: 'read' });
        const page = result.ok ? result.page.name : '无法读回';
        emitFinalReply(`写入页面：${page}（${write.confirmed.length} 项）`);
      } else {
        emitFinalReply(write.error || '原生画布未接入');
      }
      return;
    }
    if (message.trim() === '/terminal-test') {
      const uiId = 'terminal-test-confirm';
      const answer = new Promise(resolve => pendingUi.set(uiId, resolve));
      writeRecord({ type: 'extension_ui_request', id: uiId, method: 'confirm', title: 'Terminal only' });
      await answer;
      writeRecord({ type: 'extension_ui_request', method: 'notify', message: 'Extension cancellation detail' });
      writeRecord({ id, type: 'response', command: 'prompt', success: true, data: { disposition: 'handled' } });
      return;
    }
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
    const userBlocks = [];
    if (message) userBlocks.push({ type: 'text', text: message });
    for (const img of images) {
      userBlocks.push({ type: 'image', mimeType: img.mimeType || 'image/png', data: img.data });
    }
    recordSessionMessage({ role: 'user', content: userBlocks });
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
      emitToolStep([
        {
          id: 'tc-read-only',
          name: 'read',
          args: { path: 'existing.png' },
          executionText: 'Read existing.png',
          resultContent: [
            { type: 'text', text: 'Read image existing.png' },
            { type: 'image', mimeType: 'image/png', data: FAKE_ORDINARY_READ_PNG_B64 },
          ],
        },
      ]);
      emitFinalReply('已读取现有图片 existing.png（未生成新图）。');
      return;
    }

    if (message.includes('[code-render-image]')) {
      emitToolStep([
        {
          id: 'tc-write',
          name: 'write',
          args: { path: 'out.svg' },
          executionText: 'Wrote out.svg',
          resultContent: [{ type: 'text', text: 'Wrote out.svg' }],
        },
        {
          id: 'tc-bash',
          name: 'bash',
          args: { command: 'render out.svg out.png' },
          executionText: 'Rendered out.png (24x18)',
          resultContent: [{ type: 'text', text: 'Rendered out.png (24x18)' }],
        },
      ]);
      writeRecord({ type: 'message_start', message: { role: 'assistant' } });
      emitToolStep([
        {
          id: 'tc-read-out',
          name: 'read',
          args: { path: 'out.png' },
          executionText: 'Read out.png',
          resultContent: [
            { type: 'text', text: 'Read image out.png' },
            { type: 'image', mimeType: 'image/png', data: FAKE_CODE_RENDER_PNG_B64 },
          ],
        },
      ]);
      emitFinalReply('已完成代码绘制并转为 PNG：\n\n![preview](out.png)');
      return;
    }

    if (message.includes('[gen-image]')) {
      emitToolStep([
        {
          id: 'tc-gen',
          name: 'generate_image',
          args: { prompt: message },
          executionText: 'Generated 24x18 PNG',
          resultContent: [
            { type: 'text', text: 'Generated image' },
            { type: 'image', mimeType: 'image/png', data: FAKE_GEN_TOOL_PNG_B64 },
          ],
        },
      ]);
      emitFinalReply('已通过生图工具生成结果。');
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

    const assistantMsg = {
      role: 'assistant',
      stopReason: 'stop',
      content: [
        { type: 'thinking', thinking: '分析请求内容…' },
        { type: 'text', text: fullText },
      ],
    };
    recordSessionMessage(assistantMsg);
    writeRecord({
      type: 'message_end',
      message: assistantMsg,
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
