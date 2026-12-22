// Windows WebView2 E2E test for #96 (Pi RPC chat: fake Pi by default, --real-pi for live Pi 1.8.0 smoke).
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { checkWorkspaceSlash } from './workspace-slash-check.mjs';
import { canvasFixture, checkNativeCanvas } from './native-canvas-check.mjs';
import { pigmaFixture, checkPigmaLocale, checkPigmaOriginal } from './pigma-check.mjs';
import { imageToolsFixture, checkImageTools } from './pigma-image-tools-check.mjs';

const __dirname = dirname(fileURLToPath(import.meta.url));
const exe = resolve(process.argv[2]);
const realPi = process.argv.includes('--real-pi');
const workspaceSlash = process.argv.includes('--workspace-slash');
const nativeCanvas = process.argv.includes('--native-canvas');
const pigma = process.argv.includes('--pigma');
const imageTools = process.argv.includes('--image-tools');
assert.ok(Number(realPi) + Number(workspaceSlash) + Number(nativeCanvas) + Number(pigma) + Number(imageTools) <= 1, '一次只选择一种测试模式');
const fixtureName = 'myfigma-ligma-pi-test';
assert.equal(basename(exe), `${fixtureName}.exe`, '只允许使用一次性构建 myfigma-ligma-pi-test.exe');
assert.ok(statSync(exe).isFile(), '未找到测试构建');
assert.doesNotMatch(
  execFileSync('tasklist.exe', ['/FI', `IMAGENAME eq ${basename(exe)}`, '/NH'], { encoding: 'utf8' }),
  new RegExp(fixtureName, 'i'),
  '先退出正在运行的一次性测试构建',
);

// Valid 16x16 RGBA PNG (verified against WebView2 + Pi 1.8.0 Photon WASM image processor)
const PNG_TEST_B64 = 'iVBORw0KGgoAAAANSUhEUgAAABAAAAAQCAYAAAAf8/9hAAAAHklEQVR4nGPQCn/2Hx/+UGuBFzOMGjBqwKgBw8UAAMslhR/S6iDKAAAAAElFTkSuQmCC';

const profile = join(process.env.LOCALAPPDATA, 'io.github.leiyihai.myfigma.ligma-pi-test');
const temp = mkdtempSync(join(tmpdir(), 'myfigma-pi-chat-'));
const sessionDir = join(temp, 'sessions');
const fakeLog = join(temp, 'fake-pi.jsonl');
const fakeScript = join(__dirname, 'fake-pi-rpc.mjs');
const workspace = workspaceSlash ? join(temp, 'Fixture Default') : pigma ? join(temp, 'Fixture Pigma') : resolve(__dirname, '..', '..');
if (pigma) mkdirSync(workspace);
const secondWorkspace = join(temp, '工作区 B');
const missingWorkspace = join(temp, '失效工作区');
if (workspaceSlash) {
  for (const dir of [workspace, secondWorkspace, sessionDir]) mkdirSync(dir);
  writeFileSync(join(secondWorkspace, 'fixture-workspace-b'), '');
  writeFileSync(join(sessionDir, 'workspaces.json'), JSON.stringify({
    default: workspace, recent: [workspace, secondWorkspace, missingWorkspace],
  }));
}

function snapshotCliState() {
  const agentDir = join(homedir(), '.pi', 'agent');
  const settingsPath = join(agentDir, 'settings.json');
  const sessionsPath = join(agentDir, 'sessions');
  const settingsHash = existsSync(settingsPath)
    ? createHash('sha256').update(readFileSync(settingsPath)).digest('hex')
    : null;
  const sessionEntries = existsSync(sessionsPath)
    ? readdirSync(sessionsPath, { recursive: true }).map(String).sort()
    : [];
  return { settingsHash, sessionEntries };
}

const cliBefore = realPi ? snapshotCliState() : null;
const started = Date.now();
const fixture = `<!doctype html><title>Disposable editor #96</title>
<style>
  body { margin:0; display:flex; height:100vh; font:14px system-ui }
  #sidebar { display:flex; flex-direction:column }
  #sidebar header { height:56px }
  #sidebar-row { display:flex; flex:1; position:relative }
  #editor { display:flex; width:100% }
  [data-testid="navigation-bar"] { width:48px; display:flex; flex-direction:column; justify-content:space-between; background:#eee }
  #left { width:300px }
  #canvas { flex:1; background:#cce; position:relative }
  #canvas button { position:absolute; left:0; top:50%; width:48px }
  #properties { width:240px; background:#dde }
</style>
<div id="editor"><aside id="sidebar"><header>Editor sidebar</header><div id="sidebar-row">
  <nav data-testid="navigation-bar">
    <div data-testid="navigation-bar-top-section"><button type="button">File</button></div>
    <div data-testid="navigation-bar-bottom-section"><button id="agents" type="button">Agents</button></div>
  </nav>
  <section id="left"><div data-testid="left-panel-body" style="height:100%">Layers content</div></section>
</div></aside>
<main id="canvas"><button value="0" onclick="this.textContent='Canvas ' + (++this.value)">Canvas</button></main>
<aside id="properties"><button id="props" value="0" onclick="this.textContent='Properties ' + (++this.value)">Properties</button></aside>
</div>${nativeCanvas ? canvasFixture : ''}${pigma ? pigmaFixture : ''}${imageTools ? imageToolsFixture : ''}`;

const key = `MyFigmaPi96A${started}`;
const design = `design/${key}/Disposable-96`;
const env = {
  ...process.env,
  WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS:
    '--remote-debugging-port=0 --remote-debugging-address=127.0.0.1 --no-proxy-server --disable-background-networking "--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE localhost"',
  MYFIGMA_WORKSPACE: workspace,
  MYFIGMA_PI_SESSION_DIR: sessionDir,
};
if (realPi) {
  delete env.MYFIGMA_PI_COMMAND;
  delete env.FAKE_PI_LOG;
} else {
  env.MYFIGMA_PI_COMMAND = fakeScript;
  env.FAKE_PI_LOG = fakeLog;
}

let app = spawn(exe, [`figma://${design}`], { env, stdio: 'ignore' });
let targetSince = started;
const sockets = new Set();

function readFakeLog() {
  if (!existsSync(fakeLog)) return [];
  return readFileSync(fakeLog, 'utf8')
    .split('\n')
    .filter(Boolean)
    .map(line => JSON.parse(line));
}

async function wait(check, description, maxTries = 80) {
  for (let i = 0; i < maxTries; i++) {
    const result = await check();
    if (result) return result;
    await sleep(150);
  }
  throw new Error(`等待超时：${description}`);
}

async function targets(dir = profile) {
  try {
    const file = join(dir, 'EBWebView', 'DevToolsActivePort');
    if (statSync(file).mtimeMs < targetSince) return [];
    const port = Number(readFileSync(file, 'utf8').split(/\r?\n/)[0]);
    return await (await fetch(`http://127.0.0.1:${port}/json/list`, { signal: AbortSignal.timeout(1000) })).json();
  } catch {
    return [];
  }
}

async function connect(target) {
  const ws = new WebSocket(target.webSocketDebuggerUrl);
  sockets.add(ws);
  await new Promise((ok, fail) => { ws.onopen = ok; ws.onerror = fail; });
  const pending = new Map();
  const events = new Map();
  let nextId = 0;
  ws.onmessage = ({ data }) => {
    const message = JSON.parse(data);
    if (message.id) pending.get(message.id)?.(message);
    else events.get(message.method)?.(message.params);
  };
  function send(method, params) {
    const id = ++nextId;
    return new Promise((ok, fail) => {
      const timer = setTimeout(() => { pending.delete(id); fail(new Error(`CDP timeout: ${method}`)); }, 8000);
      pending.set(id, message => {
        clearTimeout(timer);
        pending.delete(id);
        if (message.error) fail(new Error(`${method}: ${message.error.message}`));
        else ok(message.result);
      });
      ws.send(JSON.stringify({ id, method, params }));
    });
  }
  async function ui(expression, awaitPromise = false) {
    const result = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise });
    if (result.exceptionDetails) {
      throw new Error(`Eval error: ${result.exceptionDetails.text}`);
    }
    return result.result.value;
  }
  async function click(selector) {
    const point = await ui(`(() => {
      const r = document.querySelector(${JSON.stringify(selector)})?.getBoundingClientRect();
      return r && { x: r.x + r.width / 2, y: r.y + r.height / 2 };
    })()`);
    assert.ok(point, `未找到 ${selector}`);
    for (const type of ['mousePressed', 'mouseReleased']) {
      await send('Input.dispatchMouseEvent', { type, ...point, button: 'left', clickCount: 1 });
    }
  }
  return { events, send, ui, click };
}

async function pastePng(panel, b64 = PNG_TEST_B64) {
  await panel.click('textarea[aria-label="Pi 草稿"]');
  await panel.ui(`(() => {
    const data = new DataTransfer();
    data.items.add(new File([Uint8Array.from(atob('${b64}'), c => c.charCodeAt(0))], 'ref.png', { type: 'image/png' }));
    const ta = document.querySelector('textarea[aria-label="Pi 草稿"]');
    ta.focus();
    ta.dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }));
  })()`);
  await wait(() => panel.ui(`(() => {
    const img = document.querySelector('ul[aria-label="参考图附件"] img[alt="参考 PNG 预览"]');
    return img && img.complete && img.naturalWidth === 16 && img.naturalHeight === 16;
  })()`), '粘贴参考 PNG 解码预览');
}

async function openDesign(testKey, designPath, documentTitle) {
  const editorTarget = await wait(async () => (await targets()).find(t => t.url.includes(testKey)), '一次性 Design 页签');
  const editor = await connect(editorTarget);
  editor.events.set('Fetch.requestPaused', ({ requestId }) => {
    void editor.send('Fetch.fulfillRequest', {
      requestId,
      responseCode: 200,
      responseHeaders: [{ name: 'Content-Type', value: 'text/html; charset=utf-8' }],
      body: Buffer.from(fixture.replace('<title>Disposable editor #96</title>', `<title>${documentTitle}</title>`)).toString('base64'),
    });
  });
  await editor.send('Fetch.enable', { patterns: [{ urlPattern: `https://www.figma.com/${designPath}`, resourceType: 'Document' }] });
  await editor.send('Page.navigate', { url: `https://www.figma.com/${designPath}` });
  await wait(() => editor.ui(`document.title === ${JSON.stringify(documentTitle)}`), '合成编辑器加载');
  await wait(() => editor.ui(`!!document.querySelector('button[aria-label="Pi"]')`), 'Pi 入口可用');
  return editor;
}

validation: try {
  const editor = await openDesign(key, design, 'Disposable editor #96');
  await editor.click('button[aria-label="Pi"]');
  const panelTarget = await wait(async () => (await targets(join(profile, 'PiDraftWebView'))).find(t => t.url.endsWith('/pi-draft.html')), '本地 Pi WebView');
  const panel = await connect(panelTarget);
  await wait(() => panel.ui('!document.hidden && !!document.querySelector(\'button[aria-label="发送"]\') && !!document.querySelector(".aui-thread-viewport")'), 'Pi 聊天界面与发送按钮可见');

  if (imageTools) {
    await checkImageTools({ editor, wait });
    break validation;
  }
  if (pigma) {
    await checkPigmaLocale({ editor, wait });
    await checkPigmaOriginal({ panel, wait, workspace, restart: async () => {
      for (const ws of sockets) ws.close();
      sockets.clear();
      const old = app;
      const closed = new Promise(resolve => old.once('exit', resolve));
      execFileSync('taskkill.exe', ['/PID', String(old.pid), '/T', '/F'], { stdio: 'ignore' });
      await closed;
      await sleep(400);
      targetSince = Date.now();
      app = spawn(exe, [`figma://${design}`], { env, stdio: 'ignore' });
      const restartedEditor = await openDesign(key, design, 'Disposable editor #96');
      await restartedEditor.click('button[aria-label="Pi"]');
      return connect(await wait(async () => (await targets(join(profile, 'PiDraftWebView')))
        .find(t => t.url.endsWith('/pi-draft.html')), '重启后 Pi 面板'));
    } });
    break validation;
  }
  if (nativeCanvas) {
    const otherKey = key + 'NativeB';
    const otherPath = `design/${otherKey}/Disposable-96-B`;
    execFileSync(exe, [`figma://${otherPath}`], { env, timeout: 10000, stdio: 'ignore' });
    const other = await openDesign(otherKey, otherPath, 'Disposable native canvas B');
    const chrome = await connect(await wait(async () => (await targets()).find(t => /^https?:\/\/tauri\.localhost\/(index\.html)?$/.test(t.url)), '本地页签栏'));
    const activate = async (title, tab) => {
      await chrome.click(`.tab[title="${title}"]`);
      await wait(() => panel.ui('document.hidden'), '切换文件后原 Pi 面板已隐藏');
      await tab.click('button[aria-label="Pi"]');
      await wait(() => panel.ui('!document.hidden'), '切换文件后打开 Pi');
    };
    const back = () => activate('Disposable editor #96', editor);
    await back();
    await checkNativeCanvas({
      panel, editor, wait, back, other,
      switchAway: () => activate('Disposable native canvas B', other),
    });
    break validation;
  }
  if (workspaceSlash) {
    await checkWorkspaceSlash({ panel, pastePng, readFakeLog, wait, workspace, secondWorkspace, missingWorkspace });
    break validation;
  }

  if (!realPi) {
    // 0. Subscription usage renders via structured Pi event as glanceable SVG icons + summary aria-label,
    //    thinking trigger has no "推理" prefix, and details popover shows all windows.
    await wait(() => panel.ui(`(() => {
      const el = document.querySelector('[data-role="usage-summary"]');
      return el?.getAttribute('aria-label') === '5 小时剩 84% · 7 天剩 37%'
        && el.querySelectorAll('svg').length === 2
        && el.textContent === '84%37%';
    })()`), '底部图标简显订阅额度短/周窗口');
    assert.equal(await panel.ui(`document.querySelector('[data-role="usage-summary"]').getAttribute('aria-label').includes('30 天')`), false, '底部摘要只简显实际短/周窗口');
    assert.equal(await panel.ui(`!document.querySelector('[data-role="thinking-trigger"]')?.textContent.includes('推理')`), true, '推理档位按钮不得含「推理」前缀');
    assert.equal(await panel.ui(`!document.querySelector('.pi-stop') && document.querySelector('.pi-send')?.dataset.mode === 'send'`), true, '发送/停止应共用单一纯图标按钮');
    await panel.click('button[data-role="details-toggle"]');
    await wait(() => panel.ui(`(() => {
      const d = document.querySelector('[data-role="usage-details"]');
      return !!d && d.textContent.includes('订阅额度：opencode-go')
        && d.textContent.includes('5 小时：剩 84%（已用 16%）')
        && d.textContent.includes('7 天：剩 37%（已用 63%）')
        && d.textContent.includes('30 天：剩 80%（已用 20%）')
        && d.textContent.includes('重置 ');
    })()`), '详情显示实际可用窗口及重置时间');
    assert.equal(await panel.ui(`(() => {
      const t = document.querySelector('[data-role="usage-details"]').textContent;
      return t.includes('private@example.com') || t.includes('must-not-leak');
    })()`), false, '凭据与邮箱等非展示字段不得进入面板');
    await panel.click('button[data-role="details-toggle"]');

    // Switch to another model served by the same provider; stale late event is ignored.
    await panel.click('button[data-role="model-trigger"]');
    await wait(() => panel.ui(`!!document.querySelector('button[data-role="model-option"][data-model-id="deepseek-v4.1-lite"]')`), '模型选择器显示同供应商模型');
    await panel.click('button[data-role="model-option"][data-model-id="deepseek-v4.1-lite"]');
    await wait(() => panel.ui(`(() => {
      const el = document.querySelector('[data-role="usage-summary"]');
      return el?.getAttribute('aria-label') === '5 小时剩 55% · 7 天剩 22%' && el.textContent === '55%22%';
    })()`), '切模型后显示新额度并忽略同供应商迟到事件');
    await panel.click('button[data-role="details-toggle"]');
    await wait(() => panel.ui(`(() => {
      const t = document.querySelector('[data-role="usage-details"]').textContent;
      return t.includes('5 小时：剩 55%（已用 45%）') && t.includes('额度更新时间：') && !t.includes('99%') && !t.includes('84%');
    })()`), '详情清除旧额度且不显示迟到事件');
    await panel.click('button[data-role="details-toggle"]');
  }

  // 1. Paste PNG -> preview only, zero prompts sent
  await pastePng(panel);
  await sleep(300);
  if (!realPi) {
    assert.equal(readFakeLog().filter(e => e.event === 'received' && e.record?.type === 'prompt').length, 0, '粘贴 PNG 不得自动发送');
  }

  if (realPi) {
    // Real Pi 1.8.0 live smoke test
    await panel.click('textarea[aria-label="Pi 草稿"]');
    await panel.send('Input.insertText', { text: '请仅用不超过20个中文字回答：你看到了一张什么颜色的图片？' });
    await panel.click('button[aria-label="发送"]');

    await wait(() => panel.ui('document.querySelectorAll(".aui-user-message").length === 1'), '用户消息已入对话区', 100);
    await wait(() => panel.ui('document.querySelector("textarea[aria-label=\\"Pi 草稿\\"]").value === ""'), '发送成功后清空草稿', 100);
    await wait(() => panel.ui('document.querySelectorAll("ul[aria-label=\\"参考图附件\\"] li").length === 0'), '发送成功后清空待发附件', 100);
    const reply = await wait(() => panel.ui(`(() => {
      const last = [...document.querySelectorAll('.aui-assistant-message')].at(-1);
      if (last?.dataset.streaming !== 'false') return '';
      return last.querySelector('.aui-assistant-content')?.textContent.trim() ?? '';
    })()`), '真实 Pi 返回流式回复并结束', 350);

    // Verify isolated session file recorded non-empty image/png block
    const sessionFiles = readdirSync(sessionDir, { recursive: true })
      .map(String)
      .filter(f => f.endsWith('.jsonl'));
    assert.ok(sessionFiles.length > 0, '应在独立 session-dir 生成会话记录');
    const sessionContent = sessionFiles.map(f => readFileSync(join(sessionDir, f), 'utf8')).join('\n');
    assert.ok(sessionContent.includes('image/png') && sessionContent.includes(PNG_TEST_B64), '真实 Pi 会话记录应包含非空 image/png 块');

    // Verify CLI settings and sessions were untouched
    const cliAfter = snapshotCliState();
    assert.equal(cliAfter.settingsHash, cliBefore.settingsHash, '不得修改 Pi CLI settings.json');
    assert.deepEqual(cliAfter.sessionEntries, cliBefore.sessionEntries, '不得写入或接管 Pi CLI 默认 sessions 目录');

    console.log(`PASS #96 (Real Pi 1.8.0): 真实 Pi 收到非空 image/png 并流式回复 -> ${JSON.stringify(reply)}`);
  } else {
    // 2. Explicit send with text + PNG + extension_ui_request confirm auto-cancel + U+2028 + XSS payload
    const promptText = '请检查参考图 [ui-confirm]';
    await panel.click('textarea[aria-label="Pi 草稿"]');
    await panel.send('Input.insertText', { text: promptText });
    await panel.click('button[aria-label="发送"]');

    await wait(() => panel.ui(`(() => {
      const msgs = document.querySelectorAll('.aui-assistant-message');
      if (!msgs.length) return false;
      const last = msgs[msgs.length - 1];
      return last.dataset.streaming === 'false' && last.textContent.includes('已自动取消弹窗');
    })()`), 'Pi 流式回复完成且自动取消扩展弹窗', 120);

    assert.equal(await panel.ui('document.querySelector("textarea[aria-label=\\"Pi 草稿\\"]").value'), '', '发送成功后清空文字草稿');
    assert.equal(await panel.ui('document.querySelectorAll("ul[aria-label=\\"参考图附件\\"] li").length'), 0, '发送成功后清空附件');
    assert.equal(await panel.ui('document.querySelectorAll(".aui-user-message").length'), 1, '显示一条用户消息');
    assert.equal(await panel.ui('document.querySelector(".aui-user-message img")?.naturalWidth'), 16, '用户消息展示参考图预览');
    const assistantText = await panel.ui('document.querySelector(".aui-assistant-message .aui-assistant-content").textContent');
    assert.ok(assistantText.includes('流式首段：请检查参考图 [ui-confirm]'), '包含首段流式文本');
    assert.ok(assistantText.includes(`图片 1 张 (image/png, ${PNG_TEST_B64.length} b64)`), '包含图片长度确认');
    assert.ok(assistantText.includes('<img src=x onerror="window.__xss=1">'), '原始 HTML 标签应作为纯文本展示');
    assert.equal(await panel.ui('typeof window.__xss === "undefined" && !document.querySelector(".aui-assistant-message img[src=\\"x\\"]")'), true, '不得执行消息中的 HTML 或脚本');
    assert.equal(await panel.ui('document.querySelectorAll(".aui-tool-group details").length >= 1'), true, '工具过程默认折叠显示');

    // Verify fake Pi log recorded exact startup args, non-empty image/png, and cancelled UI dialog
    const entries = readFakeLog();
    const startup = entries.find(e => e.event === 'startup');
    assert.ok(startup, 'fake Pi 应记录启动参数');
    assert.ok(startup.argv.includes('--mode') && startup.argv.includes('rpc'), '应使用 --mode rpc');
    assert.ok(startup.argv.includes('--approve') && startup.argv.includes('--no-mcp'), '应使用 --approve --no-mcp');
    const sessionIdx = startup.argv.indexOf('--session-dir');
    assert.ok(sessionIdx >= 0 && resolve(startup.argv[sessionIdx + 1]) === resolve(sessionDir), '应使用隔离 session-dir');

    const prompts = entries.filter(e => e.event === 'received' && e.record?.type === 'prompt');
    assert.equal(prompts.length, 1);
    assert.equal(prompts[0].record.message, promptText);
    assert.equal(prompts[0].record.images.length, 1);
    assert.equal(prompts[0].record.images[0].type, 'image');
    assert.equal(prompts[0].record.images[0].mimeType, 'image/png');
    assert.equal(prompts[0].record.images[0].data, PNG_TEST_B64);

    const uiResp = entries.find(e => e.event === 'received' && e.record?.type === 'extension_ui_response');
    assert.ok(uiResp && uiResp.record.cancelled === true, '应自动取消 extension_ui_request 弹窗');

    // 2b. Usage unavailable clears quota display but chat continues normally.
    await panel.click('textarea[aria-label="Pi 草稿"]');
    await panel.send('Input.insertText', { text: '无额度也能聊天 [usage-unavailable]' });
    await panel.click('button[aria-label="发送"]');
    await wait(() => panel.ui(`(() => {
      const el = document.querySelector('[data-role="usage-summary"]');
      return el?.getAttribute('aria-label') === '额度不可用' && el.textContent === '—' && !!el.querySelector('svg');
    })()`), '额度不可用时底部显示不可用图标与 —');
    await wait(() => panel.ui('document.querySelectorAll(".aui-user-message").length === 2'), '额度不可用仍可发送消息');
    await wait(() => panel.ui(`(() => {
      const msgs = document.querySelectorAll('.aui-assistant-message');
      const last = msgs[msgs.length - 1];
      return !!last && last.dataset.streaming === 'false' && last.textContent.includes('无额度也能聊天');
    })()`), '额度不可用仍可收到流式回复');

    // 2c. Top header inline rename + new session + switch back via history popover
    await panel.click('[data-role="session-title"]');
    await wait(() => panel.ui('!document.querySelector("[data-role=\\"session-rename-input\\"]")?.hidden'), '进入顶栏内联重命名');
    await panel.ui(`(() => {
      const inp = document.querySelector('[data-role="session-rename-input"]');
      inp.value = 'HUD 界面讨论';
      inp.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    })()`);
    await wait(() => panel.ui('document.querySelector("[data-role=\\"session-title\\"]")?.textContent === "HUD 界面讨论"'), '顶栏标题更新为重命名结果');

    await panel.click('button[aria-label="新建会话"]');
    await wait(() => panel.ui('document.querySelectorAll(".aui-user-message").length === 0'), '新建会话清空对话');
    await panel.click('textarea[aria-label="Pi 草稿"]');
    await panel.send('Input.insertText', { text: '第二会话消息' });
    await panel.click('button[aria-label="发送"]');
    await wait(() => panel.ui(`(() => {
      const msgs = document.querySelectorAll('.aui-assistant-message');
      const last = msgs[msgs.length - 1];
      return !!last && last.dataset.streaming === 'false' && last.textContent.includes('第二会话消息');
    })()`), '第二会话回复完成');

    await panel.click('[data-role="history-btn"]');
    await wait(() => panel.ui('!document.querySelector("[data-role=\\"session-popover\\"]")?.hidden && document.querySelectorAll(".pi-session-item").length >= 2'), '打开历史会话列表');
    await panel.ui(`(() => {
      const target = [...document.querySelectorAll('.pi-session-item')].find(el => el.textContent.includes('HUD 界面讨论'));
      if (!target) throw new Error('missing HUD 界面讨论');
      target.click();
    })()`);
    await wait(() => panel.ui('document.querySelector("[data-role=\\"session-title\\"]")?.textContent === "HUD 界面讨论" && document.querySelectorAll(".aui-user-message").length === 2'), '切回历史会话并恢复 2 条用户消息');

    // 3. Rejected prompt preserves draft text AND pasted PNG attachment + readable error
    await pastePng(panel);
    await panel.click('textarea[aria-label="Pi 草稿"]');
    await panel.send('Input.insertText', { text: '保留草稿测试 [reject]' });
    await panel.click('button[aria-label="发送"]');

    await wait(() => panel.ui('document.querySelector("[role=status]").textContent.includes("模拟拒绝：当前无法接收该请求")'), '显示可读的发送拒绝错误');
    assert.equal(await panel.ui('document.querySelector("textarea[aria-label=\\"Pi 草稿\\"]").value'), '保留草稿测试 [reject]', '发送被拒必须保留草稿');
    assert.equal(await panel.ui('document.querySelector("ul[aria-label=\\"参考图附件\\"] img[alt=\\"参考 PNG 预览\\"]")?.naturalWidth'), 16, '发送被拒必须保留附件');
    assert.equal(await panel.ui('document.querySelectorAll(".aui-user-message").length'), 2, '发送被拒不得新增用户消息');

    // 4. Remote Figma tab isolation & Tauri IPC guard
    await editor.ui(`window.chrome?.webview?.postMessage(JSON.stringify({ channel: 'pi-chat', cmd: 'send', requestId: 'evil-1', text: 'hijack', images: [] }))`);
    await sleep(300);
    assert.equal(readFakeLog().filter(e => e.event === 'received' && e.record?.message === 'hijack').length, 0, '远程编辑器页面不可调用 Pi RPC');
    assert.equal(await editor.ui('document.body.innerText.includes("流式首段") || document.body.innerText.includes("保留草稿测试")'), false, '远程编辑器页面不可读取私有消息');
    const ipcRejected = await panel.ui(`(async () => {
      if (!window.__TAURI_INTERNALS__?.invoke) return 'no-internals';
      try {
        await window.__TAURI_INTERNALS__.invoke('get_settings');
        return 'allowed';
      } catch (e) {
        return String(e);
      }
    })()`, true);
    assert.ok(ipcRejected === 'no-internals' || ipcRejected.includes('The Pi draft has no IPC'), `Pi 面板 Tauri IPC 必须保持禁用，实际: ${ipcRejected}`);

    // 5. Pi crash reports readable error without affecting Figma editor
    await panel.click('button[aria-label="移除参考 PNG"]');
    await panel.ui(`(() => { const ta = document.querySelector('textarea[aria-label="Pi 草稿"]'); ta.value = ''; })()`);
    await panel.click('textarea[aria-label="Pi 草稿"]');
    await panel.send('Input.insertText', { text: '触发退出 [crash]' });
    await panel.click('button[aria-label="发送"]');
    await wait(() => panel.ui('document.querySelector("[role=status]").textContent.includes("fake-pi simulated fatal stderr line") || document.querySelector("[role=status]").textContent.includes("退出")'), 'Pi 异常退出应显示可读错误');

    await editor.click('#canvas button');
    assert.equal(await editor.ui('document.querySelector("#canvas button").textContent'), 'Canvas 1', 'Pi 异常不得影响画布');
    await editor.click('#props');
    assert.equal(await editor.ui('document.getElementById("props").textContent'), 'Properties 1', 'Pi 异常不得影响属性栏');

    // Close first instance, then restart Ligma on the SAME isolated sessionDir to verify auto-resume!
    const chromeTarget1 = await wait(async () => (await targets()).find(t => /^https?:\/\/tauri\.localhost\/(index\.html)?$/.test(t.url)), '本地页签栏');
    const chrome1 = await connect(chromeTarget1);
    await chrome1.ui('document.querySelector(".tab[title=\\"Disposable editor #96\\"] .close")?.click()');
    for (const ws of sockets) ws.close();
    sockets.clear();
    if (app.pid && app.exitCode === null) {
      try { execFileSync('taskkill.exe', ['/PID', String(app.pid), '/T', '/F'], { stdio: 'ignore' }); } catch {}
    }
    await sleep(400);

    const restartedAt = Date.now();
    const targetsAfterRestart = async (dir = profile) => {
      try {
        const file = join(dir, 'EBWebView', 'DevToolsActivePort');
        if (statSync(file).mtimeMs < restartedAt) return [];
        const port = Number(readFileSync(file, 'utf8').split(/\r?\n/)[0]);
        return await (await fetch(`http://127.0.0.1:${port}/json/list`, { signal: AbortSignal.timeout(1000) })).json();
      } catch {
        return [];
      }
    };
    const app2 = spawn(exe, [`figma://${design}`], { env, stdio: 'ignore' });
    try {
      const editorTarget2 = await wait(async () => (await targetsAfterRestart()).find(t => t.url.includes(key)), '重启后合成编辑器页签');
      const editor2 = await connect(editorTarget2);
      editor2.events.set('Fetch.requestPaused', ({ requestId }) => {
        void editor2.send('Fetch.fulfillRequest', {
          requestId,
          responseCode: 200,
          responseHeaders: [{ name: 'Content-Type', value: 'text/html; charset=utf-8' }],
          body: Buffer.from(fixture).toString('base64'),
        });
      });
      await editor2.send('Fetch.enable', { patterns: [{ urlPattern: `https://www.figma.com/${design}`, resourceType: 'Document' }] });
      await editor2.send('Page.navigate', { url: `https://www.figma.com/${design}` });
      await wait(() => editor2.ui(`document.title === 'Disposable editor #96'`), '重启后合成编辑器加载');
      await wait(() => editor2.ui('!!document.querySelector(\'button[aria-label="Pi"]\')'), '重启后 Pi 按钮注入');
      await editor2.click('button[aria-label="Pi"]');
      const panelTarget2 = await wait(async () => (await targetsAfterRestart(join(profile, 'PiDraftWebView'))).find(t => t.url.endsWith('/pi-draft.html')), '重启后本地 Pi WebView');
      const panel2 = await connect(panelTarget2);
      await wait(
        () => panel2.ui('!document.hidden && document.querySelector("[data-role=\\"session-title\\"]")?.textContent === "HUD 界面讨论" && document.querySelectorAll(".aui-user-message").length === 2'),
        '重启 Ligma 后自动恢复最近历史会话名称与消息',
        120,
      );
      const chromeTarget2 = await wait(async () => (await targetsAfterRestart()).find(t => /^https?:\/\/tauri\.localhost\/(index\.html)?$/.test(t.url)), '重启后本地页签栏');
      const chrome2 = await connect(chromeTarget2);
      await chrome2.ui('document.querySelector(".tab[title=\\"Disposable editor #96\\"] .close")?.click()');
    } finally {
      for (const ws of sockets) ws.close();
      sockets.clear();
      if (app2.pid && app2.exitCode === null) {
        try { execFileSync('taskkill.exe', ['/PID', String(app2.pid), '/T', '/F'], { stdio: 'ignore' }); } catch {}
      }
    }

    console.log('PASS #96 + 会话历史 (Fake Pi): 图文发送、流式回复、顶栏重命名、历史切换、重启自动恢复、拒绝保草稿、安全隔离全部通过');
  }

  if (realPi) {
    // Close synthetic tab cleanly
    const chromeTarget = await wait(async () => (await targets()).find(t => /^https?:\/\/tauri\.localhost\/(index\.html)?$/.test(t.url)), '本地页签栏');
    const chrome = await connect(chromeTarget);
    await chrome.ui('document.querySelector(".tab[title=\\"Disposable editor #96\\"] .close")?.click()');
  }
} finally {
  for (const ws of sockets) ws.close();
  if (app.pid && app.exitCode === null) {
    try {
      execFileSync('taskkill.exe', ['/PID', String(app.pid), '/T', '/F'], { stdio: 'ignore' });
    } catch {
      // Already exited
    }
  }
  // WebView2 and its Fake Pi child may release the test workspace after taskkill returns.
  for (let attempt = 0; ; attempt++) {
    try {
      await rm(temp, { recursive: true, force: true });
      break;
    } catch (error) {
      if (attempt >= 20 || !['EPERM', 'EBUSY', 'ENOTEMPTY'].includes(error.code)) throw error;
      await sleep(250);
    }
  }
}
