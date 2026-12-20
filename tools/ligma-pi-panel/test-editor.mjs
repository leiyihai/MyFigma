// Windows WebView2; substitute only the Figma network response and (by default) clipboard input.
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { readFileSync, statSync } from 'node:fs';
import { basename, join, resolve } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';

const exe = resolve(process.argv[2]);
const useWindowsClipboard = process.argv.includes('--windows-clipboard');
assert.equal(basename(exe), 'myfigma-ligma-pi-test.exe', '只允许使用 test-config.json 的一次性构建');
assert.ok(statSync(exe).isFile(), '未找到测试构建');
assert.doesNotMatch(execFileSync('tasklist.exe', ['/FI', `IMAGENAME eq ${basename(exe)}`, '/NH'], { encoding: 'utf8' }),
  /myfigma-ligma-pi-test\.exe/i, '先退出正在运行的一次性测试构建');
const profile = join(process.env.LOCALAPPDATA, 'io.github.leiyihai.myfigma.ligma-pi-test');
const started = Date.now();
const fixture = `<!doctype html><title>Disposable editor #94</title>
<style>
  body { margin:0; display:flex; height:100vh; font:14px system-ui }
  #sidebar { display:flex; flex-direction:column }
  #sidebar header { height:56px }
  #sidebar-row { display:flex; flex:1; position:relative }
  #editor { display:flex; width:100% }
  #editor.collapsed #left { display:none }
  #competing-panel { display:none; position:absolute; left:48px; top:96px; bottom:0; width:310px }
  #editor.ambiguous #competing-panel { display:block }
  #editor.agents #sidebar { width:48px }
  #editor.agents #sidebar-row { flex-direction:column }
  #editor.agents #sidebar-row nav { flex:1 }
  #agents-heading { display:none; position:absolute; left:48px; top:0; height:56px; width:310px }
  #native-agents-heading { display:none; position:absolute; left:48px; top:56px; height:40px; width:310px }
  #resize-agents { display:none; position:absolute; left:354px; top:96px; bottom:0; width:5px; z-index:2 }
  #editor.agents :is(#agents-heading,#native-agents-heading,#resize-agents) { display:block }
  #agents-slot { display:flex; margin-top:96px; position:relative; z-index:1 }
  #agents-inner { display:flex; padding-right:1px }
  #left.agents { border-right:1px solid #ccd; box-sizing:border-box; background:#eef }
  [data-testid="navigation-bar"] { width:48px; display:flex; flex-direction:column; justify-content:space-between; background:#eee }
  #left { width:260px }
  #left.agents { width:310px }
  #canvas { flex:1; background:#cce; position:relative }
  #canvas button { position:absolute; left:0; top:50%; width:48px }
  #properties { width:240px; background:#dde }
</style>
<div id="editor"><aside id="sidebar"><header>Editor sidebar</header><div id="sidebar-row">
  <nav data-testid="navigation-bar">
    <div data-testid="navigation-bar-top-section"><button type="button" onclick="switchPanel(false)">File</button></div>
    <div data-testid="navigation-bar-bottom-section"><button id="agents" type="button" onclick="switchPanel(true)">Agents</button></div>
  </nav>
</div></aside>
<button id="agents-heading" onclick="this.textContent='Heading clicked'">File / plan heading</button>
<div id="native-agents-heading" data-testid="canvas-action-panel-header">Native Agents heading</div>
<div id="resize-agents" data-testid="leftPanelContainer.resizablePanel"></div>
<div id="agents-slot"><div id="agents-inner"></div></div>
<main id="canvas"><button onclick="this.textContent='Canvas ' + (++this.value)">Canvas</button></main>
<aside id="properties">
  <button id="props" onclick="this.textContent='Properties ' + (++this.value)">Properties</button>
  <button id="collapse" onclick="document.getElementById('editor').classList.toggle('collapsed')">Toggle sidebar</button>
  <button id="ambiguity" onclick="document.getElementById('editor').classList.toggle('ambiguous')">Toggle competing region</button>
</aside>
<div id="competing-panel">A competing left region</div></div>
<script>
  function switchPanel(agents) {
    const region = document.createElement('section');
    region.id = 'left';
    region.className = agents ? 'agents' : '';
    if (agents) region.setAttribute('data-testid', 'assistant-thread-view');
    region.innerHTML = agents ? '<button>New chat</button>' :
      '<div data-testid="left-panel-body" style="height:100%">Layers content</div>';
    region.querySelector('button')?.addEventListener('click', event => { event.target.textContent = 'New chat clicked'; });
    document.getElementById('editor').classList.toggle('agents', agents);
    document.getElementById('left')?.remove();
    document.getElementById(agents ? 'agents-inner' : 'sidebar-row').append(region);
  }
  switchPanel(false);
</script>`;
const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/X2sAAAAASUVORK5CYII=';
const key = file => `MyFigmaPi94${file}${started}`;
const design = file => `design/${key(file)}/Disposable-${file}`;
const app = spawn(exe, [`figma://${design('A')}`], {
  env: { ...process.env, WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: '--remote-debugging-port=0 --remote-debugging-address=127.0.0.1 --no-proxy-server "--host-resolver-rules=MAP figma.com ~NOTFOUND,MAP *.figma.com ~NOTFOUND"' },
  stdio: 'ignore',
});
const sockets = new Set();

async function wait(check, description) {
  for (let i = 0; i < 80; i++) {
    const result = await check();
    if (result) return result;
    await sleep(150);
  }
  throw new Error(`等待超时：${description}`);
}
async function targets(dir = profile) {
  try {
    const file = join(dir, 'EBWebView', 'DevToolsActivePort');
    if (statSync(file).mtimeMs < started) return [];
    const port = Number(readFileSync(file, 'utf8').split(/\r?\n/)[0]);
    return await (await fetch(`http://127.0.0.1:${port}/json/list`, { signal: AbortSignal.timeout(1000) })).json();
  } catch { return []; }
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
      const timer = setTimeout(() => { pending.delete(id); fail(new Error(`CDP timeout: ${method}`)); }, 5000);
      pending.set(id, message => {
        clearTimeout(timer);
        pending.delete(id);
        if (message.error) fail(new Error(`${method}: ${message.error.message}`));
        else ok(message.result);
      });
      ws.send(JSON.stringify({ id, method, params }));
    });
  }
  async function ui(expression) {
    const result = await send('Runtime.evaluate', { expression, returnByValue: true });
    return result.result.value;
  }
  async function click(selector) {
    const point = await ui(`(() => {
      const r = document.querySelector(${JSON.stringify(selector)})?.getBoundingClientRect();
      return r && {x: r.x + r.width / 2, y: r.y + r.height / 2};
    })()`);
    assert.ok(point, `未找到 ${selector}`);
    for (const type of ['mousePressed', 'mouseReleased']) {
      await send('Input.dispatchMouseEvent', { type, ...point, button: 'left', clickCount: 1 });
    }
  }
  return { events, send, ui, click };
}

async function openFixture(file) {
  const target = await wait(async () => (await targets()).find(t => t.url.includes(key(file))), `一次性 Design 页签 ${file}`);
  const editor = await connect(target);
  editor.events.set('Fetch.requestPaused', ({ requestId }) => {
    void editor.send('Fetch.fulfillRequest', { requestId, responseCode: 200,
      responseHeaders: [{ name: 'Content-Type', value: 'text/html; charset=utf-8' }],
      body: Buffer.from(fixture.replace('Disposable editor #94', `Disposable ${file} #94`)).toString('base64') });
  });
  await editor.send('Fetch.enable', { patterns: [{ urlPattern: `https://www.figma.com/${design(file)}`, resourceType: 'Document' }] });
  await editor.send('Page.navigate', { url: `https://www.figma.com/${design(file)}` });
  await wait(() => editor.ui(`document.title === 'Disposable ${file} #94'`), `合成编辑器 ${file}`);
  return editor;
}

try {
  const editor = await openFixture('A');
  await editor.click('button[aria-label="Pi"]');
  const panelTarget = await wait(async () => (await targets(join(profile, 'PiDraftWebView'))).find(t => t.url.endsWith('/pi-draft.html')), '本地 Pi WebView');
  const panel = await connect(panelTarget);
  await wait(() => panel.ui('Math.abs(innerWidth - 260) <= 2 && !document.hidden'), 'Pi 在 260px 左侧内容区可见');
  await panel.click('textarea');
  await panel.send('Input.insertText', { text: 'Disposable draft #94' });
  if (useWindowsClipboard) {
    execFileSync('powershell.exe', ['-NoProfile', '-STA', '-Command', `
      Add-Type -AssemblyName System.Windows.Forms,System.Drawing
      $image = [Drawing.Bitmap]::new(8, 6)
      $g = [Drawing.Graphics]::FromImage($image)
      $g.Clear([Drawing.Color]::DeepSkyBlue)
      $g.Dispose()
      [Windows.Forms.Clipboard]::SetImage($image)
      $image.Dispose()
    `]);
    for (const type of ['rawKeyDown', 'keyUp']) {
      await panel.send('Input.dispatchKeyEvent', { type, modifiers: 2, key: 'v', code: 'KeyV', windowsVirtualKeyCode: 86 });
    }
  } else {
    await panel.ui(`(() => {
      const data = new DataTransfer();
      data.items.add(new File([Uint8Array.from(atob('${png}'), c => c.charCodeAt(0))], 'synthetic.png', {type:'image/png'}));
      document.activeElement.dispatchEvent(new ClipboardEvent('paste', {clipboardData:data, bubbles:true, cancelable:true}));
    })()`);
  }
  await wait(() => panel.ui(`document.querySelector('img')?.naturalWidth === ${useWindowsClipboard ? 8 : 1}`), '已解码参考图');
  assert.equal(await editor.ui(`document.body.innerText.includes('Disposable draft #94') || !!document.querySelector('img[src^="blob:"]')`), false);
  await editor.click('#canvas button');
  assert.equal(await editor.ui('document.querySelector("#canvas button").textContent'), 'Canvas 1');
  await editor.click('#props');
  assert.equal(await editor.ui('document.getElementById("props").textContent'), 'Properties 1');
  await editor.click('#agents');
  await wait(() => panel.ui('document.hidden'), 'Agents 页签隐藏 Pi');
  await editor.click('#left button');
  assert.equal(await editor.ui('document.querySelector("#left button").textContent'), 'New chat clicked');
  await editor.click('button[aria-label="Pi"]');
  const agentsHeight = await editor.ui('innerHeight - document.querySelector("#native-agents-heading").getBoundingClientRect().top');
  const agentsOpen = () => panel.ui(`Math.abs(innerWidth - 306) <= 2 && Math.abs(innerHeight - ${agentsHeight}) <= 2 && !document.hidden`);
  await wait(agentsOpen, 'Pi 在 Agents 内容区可见并为原生调整宽度保留边缘');
  assert.equal(await panel.ui('document.querySelector("textarea").value'), 'Disposable draft #94');
  assert.equal(await panel.ui('!!document.querySelector("img")'), true);
  await editor.click('#agents-heading');
  assert.equal(await editor.ui('document.querySelector("#agents-heading").textContent'), 'Heading clicked');
  await editor.click('#canvas button');
  assert.equal(await editor.ui('document.querySelector("#canvas button").textContent'), 'Canvas 2');
  await editor.click('#props');
  assert.equal(await editor.ui('document.getElementById("props").textContent'), 'Properties 2');

  for (const [toggle, description] of [['#collapse', '左栏折叠'], ['#ambiguity', '左栏有重叠候选区']]) {
    await editor.click(toggle);
    await wait(() => panel.ui('document.hidden'), `${description}时隐藏 Pi`);
    await editor.click('button[aria-label="Pi"]');
    assert.equal(await editor.ui(`document.querySelector('button[aria-label="Pi"]').getAttribute('aria-pressed')`), 'false');
    assert.equal(await panel.ui('document.hidden'), true);
    await editor.click(toggle);
    await editor.click('button[aria-label="Pi"]');
    await wait(agentsOpen, `${description}恢复后可重新打开 Pi`);
  }
  await editor.click('[data-testid="navigation-bar-top-section"] button');
  await wait(() => panel.ui('document.hidden'), '返回 File 时隐藏 Pi');
  await editor.click('button[aria-label="Pi"]');
  await wait(() => panel.ui('Math.abs(innerWidth - 260) <= 2 && !document.hidden'), 'Pi 回到 260px File 内容区');

  execFileSync(exe, [`figma://${design('B')}`], { timeout: 10000 });
  const other = await openFixture('B');
  await wait(() => panel.ui('document.hidden'), '切文件时 Pi 隐藏');
  await other.click('button[aria-label="Pi"]');
  await wait(() => panel.ui('!document.hidden'), '文件 B 中打开 Pi');
  assert.equal(await panel.ui('document.querySelector("textarea").value'), 'Disposable draft #94');
  const chromeTarget = await wait(async () => (await targets()).find(t => /^https?:\/\/tauri\.localhost\/(index\.html)?$/.test(t.url)), '本地页签栏');
  const chrome = await connect(chromeTarget);
  await chrome.click('.tab[title="Disposable A #94"]');
  await wait(() => panel.ui('document.hidden'), '切回文件 A 时 Pi 隐藏');
  await editor.click('button[aria-label="Pi"]');
  await wait(() => panel.ui('!document.hidden'), '文件 A 中重新打开 Pi');
  assert.equal(await panel.ui('document.querySelector("textarea").value'), 'Disposable draft #94');
  assert.equal(await panel.ui('document.querySelector("img").naturalHeight'), useWindowsClipboard ? 6 : 1);
  await panel.click('button[aria-label="移除参考 PNG"]');
  assert.equal(await panel.ui('!!document.querySelector("img")'), false);
  for (const file of ['B', 'A']) {
    const selector = `.tab[title="Disposable ${file} #94"]`;
    await chrome.ui(`document.querySelector(${JSON.stringify(selector + ' .close')})?.click()`);
    await wait(() => chrome.ui(`!document.querySelector(${JSON.stringify(selector)})`), `关闭合成页签 ${file}`);
  }
  console.log(`PASS: Windows 自用构建 + 合成 Figma 响应 + ${useWindowsClipboard ? '真实 Windows 剪贴板' : '合成粘贴事件'}`);
} finally {
  for (const ws of sockets) ws.close();
  if (app.pid && app.exitCode === null) {
    execFileSync('taskkill.exe', ['/PID', String(app.pid), '/T', '/F']);
  }
}
