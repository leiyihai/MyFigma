// Real Chromium/Edge headless layout & UX test for #97 (narrow Agents sidebar reading experience).
// Verifies Ligma theme sync, narrow-width overflow invariants (308px & 200px), streaming Markdown,
// code copy host fallback, XSS inertness, tool folding, <details> scroll pause, and "回到最新".
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { extname, join, normalize, resolve } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';

const dist = resolve(process.argv[2]);
const edgeCandidates = [
  process.env.EDGE_PATH,
  join(process.env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)', 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
  join(process.env.ProgramFiles || 'C:\\Program Files', 'Google', 'Chrome', 'Application', 'chrome.exe'),
].filter(Boolean);
const browserPath = edgeCandidates.find(p => existsSync(p));
assert.ok(browserPath, '未找到 Edge 或 Chrome 可执行文件');

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8',
};

const PNG_TEST_B64 = 'iVBORw0KGgoAAAANSUhEUgAAABAAAAAQCAYAAAAf8/9hAAAAHklEQVR4nGPQCn/2Hx/+UGuBFzOMGjBqwKgBw8UAAMslhR/S6iDKAAAAAElFTkSuQmCC';

const server = createServer((req, res) => {
  const urlPath = (req.url || '/').split('?')[0];
  const rel = normalize(urlPath === '/' ? 'pi-draft.html' : urlPath.replace(/^\/+/, ''));
  const filePath = resolve(dist, rel);
  if (!filePath.startsWith(dist) || !existsSync(filePath)) {
    res.writeHead(404);
    res.end('Not found');
    return;
  }
  res.writeHead(200, { 'Content-Type': MIME[extname(filePath)] || 'application/octet-stream' });
  res.end(readFileSync(filePath));
});

await new Promise(ok => server.listen(0, '127.0.0.1', ok));
const { port: httpPort } = server.address();
const pageUrl = `http://127.0.0.1:${httpPort}/pi-draft.html`;

const temp = mkdtempSync(join(tmpdir(), 'myfigma-pi-reading-'));
const browser = spawn(
  browserPath,
  [
    '--headless=new',
    '--disable-gpu',
    '--no-first-run',
    '--no-proxy-server',
    '--disable-background-networking',
    '--disable-sync',
    '--remote-debugging-port=0',
    '--remote-debugging-address=127.0.0.1',
    `--user-data-dir=${temp}`,
    'about:blank',
  ],
  { stdio: 'ignore' },
);

let ws;
try {
  // Wait for DevToolsActivePort
  const portFile = join(temp, 'DevToolsActivePort');
  let cdpPort = 0;
  for (let i = 0; i < 80; i++) {
    if (existsSync(portFile)) {
      const line = readFileSync(portFile, 'utf8').split(/\r?\n/)[0];
      if (Number(line) > 0) {
        cdpPort = Number(line);
        break;
      }
    }
    await sleep(100);
  }
  assert.ok(cdpPort > 0, '等待无头浏览器 CDP 端口超时');

  let pageTarget = null;
  for (let i = 0; i < 40; i++) {
    const list = await (await fetch(`http://127.0.0.1:${cdpPort}/json/list`, { signal: AbortSignal.timeout(1000) })).json();
    pageTarget = list.find(t => t.type === 'page');
    if (pageTarget) break;
    await sleep(100);
  }
  assert.ok(pageTarget, '未找到浏览器页面目标');

  ws = new WebSocket(pageTarget.webSocketDebuggerUrl);
  await new Promise((ok, fail) => { ws.onopen = ok; ws.onerror = fail; });

  const pending = new Map();
  const cspViolations = [];
  let nextId = 0;
  ws.onmessage = ({ data }) => {
    const msg = JSON.parse(data);
    if (msg.id) pending.get(msg.id)?.(msg);
    else if (msg.method === 'Runtime.consoleAPICalled' || msg.method === 'Log.entryAdded') {
      const text = msg.params?.entry?.text || msg.params?.args?.map(a => a.value).join(' ') || '';
      if (/Content Security Policy/i.test(text)) cspViolations.push(text);
    }
  };

  function send(method, params = {}) {
    const id = ++nextId;
    return new Promise((ok, fail) => {
      const timer = setTimeout(() => { pending.delete(id); fail(new Error(`CDP timeout: ${method}`)); }, 8000);
      pending.set(id, msg => {
        clearTimeout(timer);
        pending.delete(id);
        if (msg.error) fail(new Error(`${method}: ${msg.error.message}`));
        else ok(msg.result);
      });
      ws.send(JSON.stringify({ id, method, params }));
    });
  }

  async function ui(expression, awaitPromise = false) {
    const res = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise });
    if (res.exceptionDetails) {
      throw new Error(`Eval error: ${res.exceptionDetails.exception?.description || res.exceptionDetails.text}`);
    }
    return res.result.value;
  }

  await send('Page.enable');
  await send('Runtime.enable');
  await send('Log.enable');
  // Realistic Ligma Agents sidebar width: 308px
  await send('Emulation.setDeviceMetricsOverride', {
    width: 308,
    height: 640,
    deviceScaleFactor: 1,
    mobile: false,
  });

  // Inject mock WebView2 host bridge BEFORE pi-draft.html scripts execute (pure public boundary!)
  await send('Page.addScriptToEvaluateOnNewDocument', {
    source: `(() => {
      const listeners = new Set();
      const outgoing = [];
      const emit = data => {
        for (const fn of listeners) fn({ data });
      };
      window.__mockHost = { outgoing, emit };
      window.chrome = {
        webview: {
          addEventListener: (type, fn) => { if (type === 'message') listeners.add(fn); },
          postMessage: raw => {
            const msg = JSON.parse(raw);
            outgoing.push(msg);
            if (msg.cmd === 'ready') {
              queueMicrotask(() => {
                emit({ channel: 'pi-chat', event: 'state', busy: false, sending: false });
                emit({
                  channel: 'pi-chat',
                  event: 'theme',
                  theme: {
                    bg: '#2c2c2c',
                    bgSecondary: '#383838',
                    bgTertiary: '#444444',
                    border: '#444444',
                    text: '#ffffff',
                    textSecondary: 'rgba(255, 255, 255, 0.72)',
                    brand: '#0d99ff',
                    font: { family: 'Segoe UI' },
                  },
                });
              });
            } else if (msg.cmd === 'send') {
              queueMicrotask(() => {
                emit({ channel: 'pi-chat', event: 'send_result', requestId: msg.requestId, ok: true, disposition: 'started' });
              });
            } else if (msg.cmd === 'copy_text') {
              queueMicrotask(() => {
                emit({ channel: 'pi-chat', event: 'copy_result', requestId: msg.requestId, ok: true });
              });
            }
          },
        },
      };
      // Force host clipboard fallback path by rejecting navigator.clipboard.writeText
      Object.defineProperty(navigator, 'clipboard', {
        configurable: true,
        value: { writeText: async () => { throw new Error('blocked in test'); } },
      });
    })()`,
  });

  await send('Page.navigate', { url: pageUrl });
  await sleep(300);

  // Wait for app init + initial dark theme sync
  const darkThemeCheck = await ui(`(() => ({
    dark: document.documentElement.classList.contains('dark'),
    light: document.documentElement.classList.contains('light'),
    bg: getComputedStyle(document.body).backgroundColor,
    readySent: window.__mockHost.outgoing.some(m => m.cmd === 'ready'),
  }))()`);
  assert.equal(darkThemeCheck.readySent, true, '面板加载后应发送 ready');
  assert.equal(darkThemeCheck.dark, true, '应同步 Ligma 深色主题 :root.dark');
  assert.equal(darkThemeCheck.light, false);
  assert.equal(darkThemeCheck.bg, 'rgb(44, 44, 44)', '深色背景色应与 Ligma 主题一致');

  // Switch to light Ligma theme
  await ui(`window.__mockHost.emit({
    channel: 'pi-chat',
    event: 'theme',
    theme: {
      bg: '#ffffff',
      bgSecondary: '#f5f5f5',
      border: '#e6e6e6',
      text: 'rgba(0, 0, 0, 0.9)',
      textSecondary: 'rgba(0, 0, 0, 0.55)',
      brand: '#0d99ff',
      font: null,
    },
  })`);
  const lightThemeCheck = await ui(`(() => ({
    dark: document.documentElement.classList.contains('dark'),
    light: document.documentElement.classList.contains('light'),
    bg: getComputedStyle(document.body).backgroundColor,
  }))()`);
  assert.equal(lightThemeCheck.light, true, '应同步 Ligma 浅色主题 :root.light');
  assert.equal(lightThemeCheck.dark, false);
  assert.equal(lightThemeCheck.bg, 'rgb(255, 255, 255)', '浅色背景色应与 Ligma 主题一致');

  // Paste reference PNG + send user message
  await ui(`(async () => {
    const data = new DataTransfer();
    data.items.add(new File([Uint8Array.from(atob('${PNG_TEST_B64}'), c => c.charCodeAt(0))], 'ref.png', { type: 'image/png' }));
    const ta = document.querySelector('textarea[aria-label="Pi 草稿"]');
    ta.value = '请帮我评估这张参考图的窄栏阅读排版，包含长中文、宽代码和表格';
    ta.dispatchEvent(new Event('input', { bubbles: true }));
    ta.dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }));
    document.querySelector('button[aria-label="发送"]').click();
  })()`, true);
  await sleep(150);

  // Verify user message alignment, low-contrast rounded bubble, and reference image zoom preview
  const userLayout = await ui(`(() => {
    const vp = document.querySelector('.aui-thread-viewport').getBoundingClientRect();
    const bubble = document.querySelector('.aui-user-message-content');
    const br = bubble.getBoundingClientRect();
    const style = getComputedStyle(bubble);
    const img = document.querySelector('.aui-user-message img');
    return {
      vpLeft: vp.left,
      vpRight: vp.right,
      bubbleLeft: br.left,
      bubbleRight: br.right,
      bg: style.backgroundColor,
      radius: parseFloat(style.borderRadius),
      imgLoaded: Boolean(img && img.complete && img.naturalWidth === 16),
    };
  })()`);
  assert.equal(userLayout.imgLoaded, true, '用户参考图应完整解码渲染');
  assert.ok(userLayout.bubbleLeft > userLayout.vpLeft + 10, '用户消息应靠右对齐');
  assert.ok(userLayout.bg !== 'rgba(0, 0, 0, 0)', '用户消息应有低对比度气泡背景');
  assert.ok(userLayout.radius >= 8, '用户消息气泡应有圆角');

  // Click reference image -> lightbox opens; Escape -> lightbox closes
  await ui(`document.querySelector('.aui-user-message .aui-message-image-btn').click()`);
  assert.equal(await ui(`!document.querySelector('.aui-image-lightbox').hidden`), true, '点击参考图应打开放大预览');
  await ui(`document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))`);
  assert.equal(await ui(`document.querySelector('.aui-image-lightbox').hidden`), true, 'Esc 应关闭图片预览');

  // Stream rich Chinese/English Markdown + tool calls + wide code + wide table + unclosed streaming fence + XSS
  const mdChunks = [
    '# 窄栏阅读检查报告\n\n',
    '这是一段较长的中文连续阅读测试内容，用来验证在 Ligma 原生 Agents 约 308px 的侧栏宽度下，行高、字号与自动换行都保持清晰舒适，同时包含超长不可断令牌：',
    'https://example.com/very/long/path/without/spaces/myfigma_narrow_sidebar_overflow_verification_token_1234567890。\n\n',
    '支持 **加粗**、*斜体*、~~删除线~~、`inline_code` 与 [设计规范](https://example.com/spec)，以及危险输入 <script>window.__xss=1</script><img src=x onerror="window.__xss=1">[点我](javascript:alert(1))。\n\n',
    '---\n\n',
    '## 要点清单\n\n1. 首项要点\n2. 次项要点\n\n- 无序条目一\n- 无序条目二\n\n> 引用区块在窄栏中应自然换行且不撑宽容器。\n\n',
    '| 字段名称 | 默认宽度 | 最小宽度 | 溢出策略 | 备注说明 | 校验状态 |\n',
    '| :--- | :---: | :---: | :--- | :--- | ---: |\n',
    '| 侧栏主区域 | 308px | 180px | 块内横滚 | 不得撑宽侧栏 | 通过 |\n',
    '| 代码块与表格 | 100% | 0px | overflow-x: auto | 保持窄栏稳定 | 通过 |\n\n',
    '```typescript\n',
    'export const veryWideCodeLineForNarrowSidebarHorizontalScrollCheck = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";\n',
    'console.log("streaming unclosed fence works");',
  ];
  await ui(`(() => {
    const emit = window.__mockHost.emit;
    emit({ channel: 'pi-chat', event: 'assistant_start', messageId: 1 });
    emit({ channel: 'pi-chat', event: 'thinking_delta', messageId: 1, delta: '分析窄栏排版与溢出边界。' });
    emit({
      channel: 'pi-chat',
      event: 'tool_start',
      messageId: 1,
      id: 'tool-1',
      name: 'inspect_layout',
      args: '{"node":"<img src=x onerror=window.__xss=2>","width":308}',
    });
    emit({
      channel: 'pi-chat',
      event: 'tool_end',
      messageId: 1,
      id: 'tool-1',
      name: 'inspect_layout',
      isError: false,
      durationMs: 185,
      text: 'RAW_TOOL_STDOUT_SECRET_LINE ' + '<script>window.__xss=3</script>' + 'Z'.repeat(2500),
    });

    for (const delta of ${JSON.stringify(mdChunks)}) {
      emit({ channel: 'pi-chat', event: 'text_delta', messageId: 1, delta });
    }
  })()`);
  await sleep(100);

  // Check layout metrics at 308px width!
  const metrics308 = await ui(`(() => {
    const doc = document.documentElement;
    const vp = document.querySelector('.aui-thread-viewport');
    const msg = document.querySelector('.aui-assistant-message');
    const content = document.querySelector('.aui-assistant-content');
    const msgStyle = getComputedStyle(msg);
    const pre = document.querySelector('.aui-md-pre');
    const tableWrap = document.querySelector('.aui-md-table-wrapper');
    const toolDetails = document.querySelector('.aui-tool-group details');
    const toolSummary = document.querySelector('.aui-tool-group summary');
    return {
      docOverflow: doc.scrollWidth > doc.clientWidth,
      docScrollWidth: doc.scrollWidth,
      docClientWidth: doc.clientWidth,
      vpOverflow: vp.scrollWidth > vp.clientWidth,
      contentOverflow: content.scrollWidth > content.clientWidth,
      assistantBg: msgStyle.backgroundColor,
      assistantBorder: msgStyle.borderTopWidth,
      preScrollsInternally: pre.scrollWidth > pre.clientWidth,
      tableScrollsInternally: tableWrap.scrollWidth > tableWrap.clientWidth,
      toolDefaultClosed: toolDetails.open === false,
      toolSummaryText: toolSummary.textContent,
      toolSummaryHeight: toolSummary.getBoundingClientRect().height,
      rawToolInBody: content.textContent.includes('RAW_TOOL_STDOUT_SECRET_LINE'),
      xssClean: typeof window.__xss === 'undefined'
        && content.querySelectorAll('script, img, a, iframe').length === 0,
    };
  })()`);

  assert.equal(metrics308.docOverflow, false, `308px 下文档不得横向溢出: ${metrics308.docScrollWidth} > ${metrics308.docClientWidth}`);
  assert.equal(metrics308.vpOverflow, false, '308px 下消息视口不得横向溢出');
  assert.equal(metrics308.contentOverflow, false, '308px 下助手正文不得横向溢出');
  assert.equal(metrics308.assistantBg, 'rgba(0, 0, 0, 0)', 'Pi 回复不得有外层气泡背景');
  assert.equal(metrics308.assistantBorder, '0px', 'Pi 回复不得有外层气泡边框');
  assert.equal(metrics308.preScrollsInternally, true, '宽代码块应在块内横向滚动');
  assert.equal(metrics308.tableScrollsInternally, true, '宽表格应在 .aui-md-table-wrapper 内横向滚动');
  assert.equal(metrics308.toolDefaultClosed, true, '工具过程默认应折叠');
  assert.ok(metrics308.toolSummaryText.includes('inspect_layout') && metrics308.toolSummaryText.includes('185ms'), `工具摘要应含名称和耗时，实际：${metrics308.toolSummaryText}`);
  assert.ok(metrics308.toolSummaryHeight < 36, `工具摘要应为紧凑单行，实际高度：${metrics308.toolSummaryHeight}`);
  assert.equal(metrics308.rawToolInBody, false, '工具原始日志不得堆入正文');
  assert.equal(metrics308.xssClean, true, '消息区不得执行或创建 script/img/a/iframe');

  // Test code copy button via host fallback
  await ui(`document.querySelector('.aui-code-copy').click()`);
  await sleep(80);
  const copyCheck = await ui(`(() => ({
    label: document.querySelector('.aui-code-copy').textContent,
    sentCopy: window.__mockHost.outgoing.find(m => m.cmd === 'copy_text'),
  }))()`);
  assert.equal(copyCheck.label, '已复制', '点击复制后应显示「已复制」');
  assert.ok(copyCheck.sentCopy?.text.includes('streaming unclosed fence works'), '主机剪贴板回退应收到完整代码文本');

  // Test expanding <details> via real <summary> click pauses auto-scroll even when pinned at bottom
  const afterDetailsDelta = '\n```\n\n' + '新增流式段落用于验证展开工具详情后滚动位置保持稳定。\n\n'.repeat(12);
  const afterDetailsPause = await ui(`(() => {
    const vp = document.querySelector('.aui-thread-viewport');
    const summary = document.querySelector('.aui-tool-group summary');
    const details = document.querySelector('.aui-tool-group details');
    const btn = document.querySelector('.aui-thread-scroll-to-bottom');
    const beforeTop = vp.scrollTop;
    summary.click();
    window.__mockHost.emit({
      channel: 'pi-chat',
      event: 'text_delta',
      messageId: 1,
      delta: ${JSON.stringify(afterDetailsDelta)},
    });
    return {
      opened: details.open,
      beforeTop,
      afterTop: vp.scrollTop,
      scrollHeight: vp.scrollHeight,
      clientHeight: vp.clientHeight,
      btnHidden: btn.hidden,
    };
  })()`);
  assert.equal(afterDetailsPause.opened, true, '点击摘要应展开工具详情');
  assert.equal(afterDetailsPause.afterTop, afterDetailsPause.beforeTop, '展开 <details> 后新流式内容不得拉回底部');
  assert.equal(afterDetailsPause.btnHidden, false, '暂停跟随且有溢出时应显示「回到最新」');

  // Click 「回到最新」 -> scrolls to bottom & hides button
  await ui(`document.querySelector('.aui-thread-scroll-to-bottom').click()`);
  const afterJump = await ui(`(() => {
    const vp = document.querySelector('.aui-thread-viewport');
    return {
      distance: vp.scrollHeight - vp.scrollTop - vp.clientHeight,
      btnHidden: document.querySelector('.aui-thread-scroll-to-bottom').hidden,
    };
  })()`);
  assert.ok(afterJump.distance <= 2, '点击「回到最新」应滚到底部');
  assert.equal(afterJump.btnHidden, true, '回到最新后应隐藏按钮');

  // Scroll up to read history -> streaming chunk MUST NOT pull scrollTop back down
  const afterScrollUp = await ui(`(() => {
    const vp = document.querySelector('.aui-thread-viewport');
    vp.scrollTop = 40;
    vp.dispatchEvent(new Event('scroll'));
    window.__mockHost.emit({
      channel: 'pi-chat',
      event: 'text_delta',
      messageId: 1,
      delta: '\\n再来一段流式输出，上滚阅读历史时不得抢位置。\\n'.repeat(6),
    });
    return {
      scrollTop: vp.scrollTop,
      btnHidden: document.querySelector('.aui-thread-scroll-to-bottom').hidden,
    };
  })()`);
  assert.equal(afterScrollUp.scrollTop, 40, '上滚阅读历史时流式输出不得拉回底部');
  assert.equal(afterScrollUp.btnHidden, false, '上滚阅读历史时应显示「回到最新」');

  // Also verify ultra-narrow 200px sidebar width still has ZERO horizontal overflow!
  await send('Emulation.setDeviceMetricsOverride', {
    width: 200,
    height: 640,
    deviceScaleFactor: 1,
    mobile: false,
  });
  await sleep(80);
  const metrics200 = await ui(`(() => {
    const doc = document.documentElement;
    const vp = document.querySelector('.aui-thread-viewport');
    return {
      docOverflow: doc.scrollWidth > doc.clientWidth,
      vpOverflow: vp.scrollWidth > vp.clientWidth,
      docScrollWidth: doc.scrollWidth,
      docClientWidth: doc.clientWidth,
    };
  })()`);
  assert.equal(metrics200.docOverflow, false, `200px 极窄宽度下不得横向溢出: ${metrics200.docScrollWidth} > ${metrics200.docClientWidth}`);
  assert.equal(metrics200.vpOverflow, false, '200px 极窄宽度下视口不得横向溢出');
  assert.equal(cspViolations.length, 0, `不得触发 CSP 违规：${cspViolations.join('; ')}`);

  console.log('PASS #97 (Real Chromium/Edge 308px & 200px): 主题同步、窄栏无溢出、流式 Markdown、代码复制、工具折叠、滚动稳定与零 XSS 全部通过');
} finally {
  try {
    if (ws && ws.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify({ id: 999999, method: 'Browser.close', params: {} }));
    }
  } catch {}
  ws?.close();
  server.close();
  await sleep(300);
  if (browser.pid && browser.exitCode === null) {
    try {
      execFileSync('taskkill.exe', ['/PID', String(browser.pid), '/T', '/F'], { stdio: 'ignore' });
    } catch {
      // Already exited
    }
  }
  try {
    rmSync(temp, { recursive: true, force: true, maxRetries: 10, retryDelay: 250 });
  } catch {
    // Best-effort cleanup of Edge profile locks on Windows
  }
}
