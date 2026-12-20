// Windows WebView2; substitute the Figma endpoint, Pi RPC and (by default) clipboard input.
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join, resolve } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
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
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(Buffer.concat([typeBytes, data])), 0);
  return Buffer.concat([len, typeBytes, data, crc]);
}

function makeSolidPngBase64(width, height, rgba) {
  const sig = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;
  ihdr[9] = 6;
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
  return Buffer.concat([
    sig,
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', deflateSync(raw)),
    pngChunk('IEND', Buffer.alloc(0)),
  ]).toString('base64');
}

const CODE_RENDER_PNG_B64 = makeSolidPngBase64(24, 18, [220, 110, 45, 255]);

const exe = resolve(process.argv[2]);
const useWindowsClipboard = process.argv.includes('--windows-clipboard');
const testInsert = process.argv.includes('--insert');
const noInsert = process.argv.includes('--insert-disabled');
const testTheme = process.argv.includes('--theme');
const testGeneratedInsert = process.argv.includes('--generated-insert');
assert.ok([testInsert, noInsert, testTheme, testGeneratedInsert].filter(Boolean).length <= 1, '一次只选择一种测试模式');
const fixtureName = noInsert ? 'myfigma-ligma-pi-insert-disabled' :
  testInsert ? 'myfigma-ligma-pi-insert-fixture' : 'myfigma-ligma-pi-test';
assert.equal(basename(exe), `${fixtureName}.exe`, '只允许使用一次性构建');
assert.ok(!(testInsert || noInsert || testGeneratedInsert) || !useWindowsClipboard, '回贴测试不得覆盖系统剪贴板');
assert.ok(statSync(exe).isFile(), '未找到测试构建');
assert.doesNotMatch(execFileSync('tasklist.exe', ['/FI', `IMAGENAME eq ${basename(exe)}`, '/NH'], { encoding: 'utf8' }),
  new RegExp(fixtureName, 'i'), '先退出正在运行的一次性测试构建');
const profile = join(process.env.LOCALAPPDATA, `io.github.leiyihai.myfigma.${noInsert ? 'ligma-pi-insert-fixture' : fixtureName.slice('myfigma-'.length)}`);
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
  ${(testInsert || testGeneratedInsert) ? `
    const fileKey = location.pathname.split('/')[2];
    function makePage(id, name) {
      return { id, name, selection: [{ id: 'keep' }], children: [{ id: 'keep', name: 'Original' }] };
    }
    const pages = [makePage('1:1', 'Page One'), makePage('1:2', 'Page Two')];
    let page = pages[0];
    let images = 0;
    let writes = 0;
    let writable = true;
    let fail = false;
    let ambiguous = false;
    function renderLayers() {
      const { dataset } = document.getElementById('canvas');
      dataset.pages = JSON.stringify(pages.map(p => ({ layers: p.children, selection: p.selection })));
      dataset.images = images;
      dataset.writes = writes;
    }
    const api = window.figma = {
      editorType: 'figma', mode: 'default', fileKey, root: { name: 'Same Name' }, currentPage: page,
      viewport: { center: { x: 10, y: 20 } },
      createImage(bytes) {
        images++;
        renderLayers();
        if (!writable) throw new Error('permission denied');
        return { hash: btoa(String.fromCharCode(...bytes)) };
      },
      createRectangle() {
        writes++;
        renderLayers();
        if (fail) throw new Error('simulated write response failure');
        const id = 'new:' + page.children.length;
        const layer = { get id() { return ambiguous && this.png ? undefined : id; }, parent: page, resize(w, h) { this.w = w; this.h = h; }, remove() {
          page.children.splice(page.children.indexOf(this), 1);
          renderLayers();
        }, set fills(value) {
          this.png = value[0].imageHash;
          renderLayers();
        }, toJSON() { return { id, name: this.name, w: this.w, h: this.h, x: this.x, y: this.y, png: this.png }; } };
        page.children.push(layer);
        renderLayers();
        return layer;
      },
    };
    function control(id, text, fn) {
      const button = document.createElement('button');
      button.id = id;
      button.textContent = text;
      button.onclick = fn;
      document.getElementById('properties').append(button);
    }
    control('page-one', 'Page One', () => { api.currentPage = page = pages[0]; });
    control('page-two', 'Page Two', () => { api.currentPage = page = pages[1]; });
    control('readonly-mode', 'Read only mode', () => { api.mode = 'inspect'; });
    control('readonly-throw', 'Read only default mode', () => { api.mode = 'default'; writable = false; });
    control('edit', 'Edit', () => { window.figma = api; api.mode = 'default'; api.fileKey = fileKey; writable = true; fail = false; ambiguous = false; });
    control('disconnect', 'Disconnect', () => { delete window.figma; });
    control('no-key', 'No document identity', () => { delete api.fileKey; });
    control('wrong-key', 'Mismatching document identity', () => { api.fileKey = 'Mismatch'; });
    control('fail', 'Fail write', () => { fail = true; });
    control('ambiguous', 'Ambiguous response', () => { fail = false; ambiguous = true; });
    function block(ms) {
      setTimeout(() => {
        console.log('Fixture renderer blocked');
        const until = performance.now() + ms;
        while (performance.now() < until) { /* hold queued evaluation */ }
        console.log('Fixture renderer released');
      }, 25);
    }
    control('hold', 'Hold editor briefly', () => block(1450));
    control('block', 'Hold editor past timeout', () => block(3600));
    renderLayers();
  ` : ''}
</script>`;
const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/X2sAAAAASUVORK5CYII=';
const key = file => `MyFigmaPi94${file}${started}`;
const design = file => `design/${key(file)}/Disposable-${file}`;
const temp = mkdtempSync(join(tmpdir(), 'myfigma-pi-editor-'));
const env = {
  ...process.env,
  WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: '--remote-debugging-port=0 --remote-debugging-address=127.0.0.1 --no-proxy-server --disable-background-networking "--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE localhost"',
  MYFIGMA_WORKSPACE: resolve(import.meta.dirname, '..', '..'),
  MYFIGMA_PI_COMMAND: join(import.meta.dirname, 'fake-pi-rpc.mjs'),
  MYFIGMA_PI_SESSION_DIR: join(temp, 'sessions'),
  FAKE_PI_LOG: join(temp, 'fake-pi.jsonl'),
};
const app = spawn(exe, [`figma://${design('A')}`], { env, stdio: 'ignore' });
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
  async function click(selector, button = 'left') {
    const point = await ui(`(() => {
      const r = document.querySelector(${JSON.stringify(selector)})?.getBoundingClientRect();
      return r && {x: r.x + r.width / 2, y: r.y + r.height / 2};
    })()`);
    assert.ok(point, `未找到 ${selector}`);
    for (const type of ['mousePressed', 'mouseReleased']) {
      await send('Input.dispatchMouseEvent', { type, ...point, button, clickCount: 1 });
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
  await wait(() => editor.ui(`document.title === 'Disposable ${file} #94' && !!document.querySelector('button[aria-label="Pi"]')`),
    `合成编辑器 ${file} 的 Pi 入口`);
  return editor;
}

try {
  const editor = await openFixture('A');
  await editor.click('button[aria-label="Pi"]');
  const panelTarget = await wait(async () => (await targets(join(profile, 'PiDraftWebView'))).find(t => t.url.endsWith('/pi-draft.html')), '本地 Pi WebView');
  const panel = await connect(panelTarget);
  await wait(() => panel.ui('Math.abs(innerWidth - 260) <= 2 && !document.hidden'), 'Pi 在 260px 左侧内容区可见');
  if (testInsert) {
    const pages = view => view.ui('JSON.parse(document.getElementById("canvas").dataset.pages)');
    const images = view => view.ui('Number(document.getElementById("canvas").dataset.images)');
    const writes = view => view.ui('Number(document.getElementById("canvas").dataset.writes)');
    const original = { layers: [{ id: 'keep', name: 'Original' }], selection: [{ id: 'keep' }] };
    const inserted = { ...original, layers: [...original.layers, { id: 'new:1', name: 'Pi 测试图', w: 16, h: 16, x: 2, y: 12,
      png: 'iVBORw0KGgoAAAANSUhEUgAAABAAAAAQCAYAAAAf8/9hAAAAHklEQVR4nGPQCn/2Hx/+UGuBFzOMGjBqwKgBw8UAAMslhR/S6iDKAAAAAElFTkSuQmCC' }] };
    const action = text => `button[aria-label="${text}"]`;
    const panelText = text => panel.ui(`document.body.innerText.includes(${JSON.stringify(text)})`);
    const statusText = () => panel.ui('document.querySelector(".pi-insert [role=status]").textContent');
    const insertPreviewWidth = () => panel.ui('document.querySelector(".pi-insert img")?.naturalWidth');
    const propose = async (page, id, file) => {
      await panel.click(action('插入当前页面'));
      await wait(async () => await panelText('Same Name') && await panelText(page) &&
        await panelText(`页面 ID ${id}`) && await panelText(`文件键 ${key(file)}`), '显示可区分的回贴目标');
    };
    const confirm = async text => {
      await panel.click(action('确认插入'));
      await wait(() => panelText(text), text);
      assert.equal(await insertPreviewWidth(), 16);
      assert.equal(await panel.ui(`!document.querySelector(${JSON.stringify(action('复制图片'))}).disabled`), true);
    };

    await wait(() => panel.ui('!!document.querySelector(\'button[aria-label="打开测试结果"]\')'), '验收构建的测试结果入口');
    await panel.click('button[aria-label="打开测试结果"]');
    await wait(async () => await insertPreviewWidth() === 16, '内置 PNG 预览');
    assert.deepEqual(await pages(editor), [original, original], '打开结果不写画布');
    assert.equal(await images(editor), 0);
    assert.equal(await writes(editor), 0);

    await propose('Page One', '1:1', 'A');
    await panel.ui(`document.querySelector(${JSON.stringify(action('确认插入'))}).click()`);
    await editor.ui(`window.chrome.webview.postMessage(JSON.stringify({action:'confirm',ticket:1}))`);
    assert.deepEqual(await pages(editor), [original, original], '展示目标、非用户点击或远程页面提交回贴消息均不写入');
    assert.equal(await images(editor), 0);
    assert.equal(await writes(editor), 0);

    await panel.click(action('取消'));
    await wait(() => panelText('已取消'), '取消确认');
    assert.deepEqual(await pages(editor), [original, original], '取消不写画布');

    await propose('Page One', '1:1', 'A');
    await editor.click('#page-two');
    await confirm('回贴目标已变化');
    assert.deepEqual(await pages(editor), [original, original], '切页后不写旧页或新页');
    assert.equal(await images(editor), 0);
    assert.equal(await writes(editor), 0);

    await propose('Page Two', '1:2', 'A');
    await confirm('已插入');
    assert.deepEqual(await pages(editor), [original, inserted]);
    assert.equal(await images(editor), 1);
    assert.equal(await writes(editor), 1);

    await editor.click('#page-one');
    await propose('Page One', '1:1', 'A');
    execFileSync(exe, [`figma://${design('B')}`], { env, timeout: 10000 });
    const other = await openFixture('B');
    await wait(() => panel.ui('document.hidden'), '切同名文件隐藏 Pi');
    await other.click('button[aria-label="Pi"]');
    await wait(() => panel.ui('!document.hidden'), '在同名文件 B 重新打开 Pi');
    await confirm('回贴目标已变化');
    assert.deepEqual(await pages(editor), [original, inserted]);
    assert.deepEqual(await pages(other), [original, original]);
    assert.equal(await images(other), 0);
    assert.equal(await writes(other), 0);

    await propose('Page One', '1:1', 'B');
    await confirm('已插入');
    assert.deepEqual(await pages(editor), [original, inserted]);
    assert.deepEqual(await pages(other), [inserted, original]);
    assert.equal(await images(other), 1);
    assert.equal(await writes(other), 1);

    // Blocked-renderer away-and-back tab switch race:
    // SharedBuffer token must be zeroed immediately on tab switch, so when the
    // blocked renderer releases it performs ZERO createImage and ZERO createRectangle calls.
    const chromeTarget = await wait(async () => (await targets()).find(t => /^https?:\/\/tauri\.localhost\/(index\.html)?$/.test(t.url)), '本地页签栏');
    const chrome = await connect(chromeTarget);
    await propose('Page One', '1:1', 'B');
    const imagesBeforeHold = await images(other);
    const writesBeforeHold = await writes(other);
    await other.send('Runtime.enable');
    let blocked = false, released = false;
    other.events.set('Runtime.consoleAPICalled', ({ args }) => {
      if (args[0]?.value === 'Fixture renderer blocked') blocked = true;
      if (args[0]?.value === 'Fixture renderer released') released = true;
    });
    await other.click('#hold');
    await wait(() => blocked && !released, '源编辑器任务正在阻塞');
    await panel.click(action('确认插入'));
    await wait(() => panelText('正在插入'), '确认已提交，源编辑器仍暂停');
    await sleep(100);
    await chrome.click('.tab[title="Disposable A #94"]');
    await wait(() => panel.ui('document.hidden'), '派发等待时切离 B');
    await chrome.click('.tab[title="Disposable B #94"]');
    await wait(() => editor.ui('document.hidden'), '派发等待时已切回 B');
    assert.equal(released, false, '切回时源编辑器仍未执行排队的写入');
    await wait(() => released, '源编辑器恢复处理排队任务');
    await other.click('button[aria-label="Pi"]');
    await wait(() => panel.ui('!document.hidden'), '切回 B 后重新打开 Pi');
    await wait(async () => (await statusText()) !== '正在插入…', '确认结果已返回');
    assert.match(await statusText(), /回贴目标已变化/, '离开并切回后共享内存令牌已清零，拒绝写入');
    assert.equal(await images(other), imagesBeforeHold, '阻塞切走再切回不得调用 createImage');
    assert.equal(await writes(other), writesBeforeHold, '阻塞切走再切回不得调用 createRectangle');
    assert.deepEqual(await pages(other), [inserted, original]);
    assert.equal(await insertPreviewWidth(), 16);
    assert.equal(await panel.ui(`!document.querySelector(${JSON.stringify(action('复制图片'))}).disabled`), true);

    // Read-only (inspect mode AND default-mode createImage throw), disconnect, missing/wrong fileKey
    for (const endpoint of ['#readonly-mode', '#disconnect', '#no-key', '#wrong-key']) {
      await other.click(endpoint);
      const imagesBefore = await images(other);
      const writesBefore = await writes(other);
      await panel.click(action('插入当前页面'));
      await wait(() => panelText('无法确认可写'), `${endpoint} 提议阶段拒绝`);
      assert.equal(await images(other), imagesBefore, `${endpoint} 提议不得调用 createImage`);
      assert.equal(await writes(other), writesBefore, `${endpoint} 提议不得调用 createRectangle`);
      await other.click('#edit');
    }
    for (const endpoint of ['#readonly-mode', '#readonly-throw', '#disconnect', '#no-key', '#wrong-key']) {
      await propose('Page One', '1:1', 'B');
      await other.click(endpoint);
      if (endpoint === '#readonly-throw') {
        assert.equal(await other.ui("figma.mode === 'default' && typeof figma.createImage === 'function' && typeof figma.createRectangle === 'function'"), true);
      }
      const writesBefore = await writes(other);
      await confirm('无法确认可写');
      assert.deepEqual(await pages(other), [inserted, original]);
      assert.equal(await writes(other), writesBefore, `${endpoint} 不得调用 createRectangle`);
      await other.click('#edit');
    }

    // Timeout past dispatch: reports unknown, zeroes SharedBuffer before returning,
    // so late-waking renderer makes ZERO createImage and ZERO createRectangle calls and NO retry.
    await propose('Page One', '1:1', 'B');
    const imagesBeforeTimeout = await images(other);
    const writesBeforeTimeout = await writes(other);
    blocked = released = false;
    await other.click('#block');
    await wait(() => blocked, '源编辑器任务阻塞至超时');
    await confirm('结果未知');
    await wait(() => released, '模拟超时结束');
    await sleep(2500);
    assert.deepEqual(await pages(other), [inserted, original], '超时后过期的请求不能迟到写入');
    assert.equal(await images(other), imagesBeforeTimeout, '超时清零共享内存后不得迟到调用 createImage');
    assert.equal(await writes(other), writesBeforeTimeout, '超时清零共享内存后不得迟到调用 createRectangle');

    // Failure after createRectangle starts -> unknown (with best-effort rollback), NO automatic retry
    await propose('Page One', '1:1', 'B');
    const writesBeforeFail = await writes(other);
    await other.click('#fail');
    await confirm('结果未知');
    await sleep(2500);
    assert.equal(await writes(other), writesBeforeFail + 1, '结果未知后不自动重试');
    assert.deepEqual(await pages(other), [inserted, original]);

    // Ambiguous/incomplete acknowledgement after write -> unknown, canvas kept, NO automatic retry
    await other.click('#page-two');
    await other.click('#ambiguous');
    const writesBeforeAmbiguous = await writes(other);
    await propose('Page Two', '1:2', 'B');
    await confirm('结果未知');
    assert.deepEqual(await pages(other), [inserted, inserted], '响应不完整时不能假定没写入');
    await sleep(2500);
    assert.equal(await writes(other), writesBeforeAmbiguous + 1, '响应不完整时不自动重试');
    assert.deepEqual(await pages(editor), [original, inserted]);

    for (const file of ['B', 'A']) {
      const selector = `.tab[title="Disposable ${file} #94"]`;
      await chrome.ui(`document.querySelector(${JSON.stringify(selector + ' .close')})?.click()`);
      await wait(() => chrome.ui(`!document.querySelector(${JSON.stringify(selector)})`), `关闭合成页签 ${file}`);
    }
    console.log('PASS #95: Windows WebView2 + SharedBuffer 同步门 + 合成 Figma 文档与编辑器 API');
  } else if (testGeneratedInsert) {
    const pages = view => view.ui('JSON.parse(document.getElementById("canvas").dataset.pages)');
    const images = view => view.ui('Number(document.getElementById("canvas").dataset.images)');
    const writes = view => view.ui('Number(document.getElementById("canvas").dataset.writes)');
    const original = { layers: [{ id: 'keep', name: 'Original' }], selection: [{ id: 'keep' }] };
    const insertedGenerated = {
      ...original,
      layers: [
        ...original.layers,
        { id: 'new:1', name: 'Pi 生成图', w: 24, h: 18, x: -2, y: 11, png: CODE_RENDER_PNG_B64 },
      ],
    };
    const cardAction = text => `.pi-image-card button[aria-label="${text}"]`;
    const menuAction = text => `.pi-context-menu button[role="menuitem"][aria-label="${text}"]`;
    const cardStatus = () => panel.ui('document.querySelector(".pi-image-card-status")?.textContent ?? ""');
    const cardTargetText = () => panel.ui('document.querySelector(".pi-image-card-target")?.textContent ?? ""');
    const cardPreviewSize = () => panel.ui(`(() => {
      const img = document.querySelector(".pi-image-card img");
      return img && img.complete ? [img.naturalWidth, img.naturalHeight] : null;
    })()`);
    const sendPrompt = async (text, expectReply) => {
      await panel.click('textarea[aria-label="Pi 草稿"]');
      await panel.send('Input.insertText', { text });
      await wait(() => panel.ui('!document.querySelector(\'button.pi-send[data-mode="send"]\')?.disabled'), '发送按钮启用');
      await panel.click('button.pi-send[data-mode="send"]');
      await wait(
        () => panel.ui(`(() => {
          const vp = document.querySelector(".aui-thread-viewport");
          const actionBtn = document.querySelector("button.pi-send");
          const streaming = document.querySelectorAll('.aui-assistant-message[data-streaming="true"]').length;
          return !!vp && vp.innerText.includes(${JSON.stringify(expectReply)}) && actionBtn?.dataset.mode === "send" && streaming === 0;
        })()`),
        `等待回复完成：${expectReply}`,
      );
    };
    const openCardMenu = async () => {
      await panel.ui('document.querySelector(".pi-image-card")?.scrollIntoView({ block: "nearest" })');
      await panel.click('.pi-image-card-preview-btn', 'right');
      await wait(() => panel.ui('!document.querySelector(".pi-context-menu")?.hidden'), '右键打开生成图上下文菜单');
    };
    let proposeSeq = 0;
    const proposeGenerated = async (page, id, file) => {
      // Right-click menu intentionally hides 「插入当前页面」; keep 「复制图片」 & 「查看大图」 verified
      // while exercising the underlying propose_generated_insert + trusted inline confirmation + SharedBuffer gate.
      await panel.ui(`(() => {
        const card = document.querySelector(".pi-image-card");
        const imageId = Number(card?.dataset?.imageId || 0);
        window.chrome.webview.postMessage(JSON.stringify({
          channel: "pi-chat",
          cmd: "propose_generated_insert",
          requestId: "e2e-prop-${++proposeSeq}",
          imageId,
        }));
      })()`);
      await wait(async () => {
        const label = await cardTargetText();
        const visible = await panel.ui('!document.querySelector(".pi-image-card-confirm")?.hidden');
        return visible && label.includes('Same Name') && label.includes(page) &&
          label.includes(`页面 ID ${id}`) && label.includes(`文件键 ${key(file)}`);
      }, `显示可区分的生成图回贴目标（${file} ${page}）`);
    };
    const confirmGenerated = async expectedStatus => {
      await panel.ui('document.querySelector(".pi-image-card-confirm")?.scrollIntoView({ block: "nearest" })');
      await panel.click(cardAction('确认插入'));
      await wait(async () => (await cardStatus()).includes(expectedStatus), `等待回贴状态：${expectedStatus}`);
      assert.deepEqual(await cardPreviewSize(), [24, 18], '回贴后必须保留 24x18 预览');
      await openCardMenu();
      assert.equal(await panel.ui(`!document.querySelector(${JSON.stringify(menuAction('复制图片'))})?.disabled`), true, '回贴后右键菜单「复制图片」必须保持可用');
      await panel.ui('document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }))');
    };

    await wait(() => panel.ui('!!document.querySelector(\'textarea[aria-label="Pi 草稿"]\') && !!document.querySelector(".aui-thread-viewport")'), '默认构建 Pi 对话界面可见');
    // 1. Default build has ZERO #95 acceptance UI
    assert.equal(await panel.ui('!document.querySelector(".pi-insert") && !document.querySelector(\'button[aria-label="打开测试结果"]\')'), true, '默认构建不得包含 #95 测试结果入口');

    // 2. [ordinary-read-image] -> zero image cards, zero canvas writes
    await sendPrompt('[ordinary-read-image]', '已读取现有图片 existing.png');
    assert.equal(await panel.ui('document.querySelectorAll(".pi-image-card").length'), 0, '普通 read 图片不得显示生成图卡片');
    assert.deepEqual(await pages(editor), [original, original]);
    assert.equal(await images(editor), 0);
    assert.equal(await writes(editor), 0);

    // 3. [code-render-image] -> 1 project-owned 24x18 PNG card under final assistant reply (NOT inside <details>), zero auto-writes
    await sendPrompt('[code-render-image]', '已完成代码绘制');
    await wait(async () => (await cardPreviewSize())?.[0] === 24 && (await cardPreviewSize())?.[1] === 18, '生成图卡片渲染 24x18 PNG 预览');
    assert.equal(await panel.ui('document.querySelectorAll(".pi-image-card").length'), 1, '应仅渲染 1 张生成图卡片');
    assert.equal(await panel.ui('!document.querySelector(".pi-image-card-actions") && !document.querySelector(".pi-image-card button[aria-label=\\"插入当前页面\\"]") && !document.querySelector(".pi-image-card button[aria-label=\\"复制图片\\"]")'), true, '生成图卡片正文不得常驻插入/复制按钮');
    await openCardMenu();
    assert.deepEqual(
      await panel.ui('[...document.querySelectorAll(".pi-context-menu button[role=\\"menuitem\\"]")].map(b => b.getAttribute("aria-label"))'),
      ['复制图片', '查看大图'],
      '生成图右键菜单必须隐藏「插入当前页面」，仅保留「复制图片」与「查看大图」',
    );
    await panel.ui('document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }))');
    assert.equal(await panel.ui(`(() => {
      const card = document.querySelector(".pi-image-card");
      const msgs = [...document.querySelectorAll(".aui-assistant-message")];
      const last = msgs.at(-1);
      return !!card && !card.closest("details") && !!last && last.contains(card) && last.innerText.includes("已完成代码绘制");
    })()`), true, '生成图卡片必须位于最终助手回复正文下方且不在折叠 <details> 中');
    assert.deepEqual(await pages(editor), [original, original], '收到生成图绝不得自动写画布');
    assert.equal(await images(editor), 0);
    assert.equal(await writes(editor), 0);

    // 4. Propose on File A Page One -> untrusted click & remote postMessage ignored -> Cancel
    await proposeGenerated('Page One', '1:1', 'A');
    await panel.ui(`document.querySelector(${JSON.stringify(cardAction('确认插入'))}).click()`);
    await editor.ui(`window.chrome.webview.postMessage(JSON.stringify({channel:'pi-chat',cmd:'confirm_generated_insert',imageId:1,ticket:1}))`);
    assert.deepEqual(await pages(editor), [original, original], '非用户点击或远程页面消息不得写入');
    assert.equal(await images(editor), 0);
    assert.equal(await writes(editor), 0);
    await panel.click(cardAction('取消'));
    await wait(async () => (await cardStatus()).includes('已取消'), '取消确认');
    assert.deepEqual(await pages(editor), [original, original]);
    assert.equal(await writes(editor), 0);

    // 5. Same-file page switch (Page One -> Page Two) -> rejected, zero writes
    await proposeGenerated('Page One', '1:1', 'A');
    await editor.click('#page-two');
    await confirmGenerated('回贴目标已变化');
    assert.deepEqual(await pages(editor), [original, original]);
    assert.equal(await images(editor), 0);
    assert.equal(await writes(editor), 0);

    // 6. Same-name cross-file switch (File A Page Two -> File B) -> rejected, zero writes on A & B
    await proposeGenerated('Page Two', '1:2', 'A');
    execFileSync(exe, [`figma://${design('B')}`], { env, timeout: 10000 });
    const other = await openFixture('B');
    await wait(() => panel.ui('document.hidden'), '切同名文件 B 隐藏 Pi');
    await other.click('button[aria-label="Pi"]');
    await wait(() => panel.ui('!document.hidden'), '在同名文件 B 重新打开 Pi');
    await confirmGenerated('回贴目标已变化');
    assert.deepEqual(await pages(editor), [original, original]);
    assert.deepEqual(await pages(other), [original, original]);
    assert.equal(await images(editor), 0);
    assert.equal(await writes(editor), 0);
    assert.equal(await images(other), 0);
    assert.equal(await writes(other), 0);

    // 7. Re-propose on File B Page One -> Confirm SUCCEEDS (24x18 Pi 生成图, exact PNG bytes, File A untouched)
    await proposeGenerated('Page One', '1:1', 'B');
    await confirmGenerated('已插入当前页面');
    assert.deepEqual(await pages(other), [insertedGenerated, original], '文件 B Page One 应新增 1 个 24x18 的 Pi 生成图且保留原图层与选区');
    assert.equal(await images(other), 1);
    assert.equal(await writes(other), 1);
    assert.deepEqual(await pages(editor), [original, original], '文件 A 必须完全不受影响');
    assert.equal(await images(editor), 0);
    assert.equal(await writes(editor), 0);

    // 8. Blocked-renderer away/back race (#hold) -> SharedBuffer zeroed, zero late writes
    const chromeTarget = await wait(async () => (await targets()).find(t => /^https?:\/\/tauri\.localhost\/(index\.html)?$/.test(t.url)), '本地页签栏');
    const chrome = await connect(chromeTarget);
    await proposeGenerated('Page One', '1:1', 'B');
    const imagesBeforeHold = await images(other);
    const writesBeforeHold = await writes(other);
    await other.send('Runtime.enable');
    let blocked = false, released = false;
    other.events.set('Runtime.consoleAPICalled', ({ args }) => {
      if (args[0]?.value === 'Fixture renderer blocked') blocked = true;
      if (args[0]?.value === 'Fixture renderer released') released = true;
    });
    await other.click('#hold');
    await wait(() => blocked && !released, '源编辑器任务正在阻塞');
    await panel.click(cardAction('确认插入'));
    await wait(async () => (await cardStatus()).includes('正在插入'), '确认已提交，源编辑器仍阻塞');
    await sleep(100);
    await chrome.click('.tab[title="Disposable A #94"]');
    await wait(() => panel.ui('document.hidden'), '派发等待时切离 B');
    await chrome.click('.tab[title="Disposable B #94"]');
    await wait(() => editor.ui('document.hidden'), '派发等待时已切回 B');
    assert.equal(released, false, '切回时源编辑器仍未释放');
    await wait(() => released, '源编辑器恢复处理排队任务');
    await other.click('button[aria-label="Pi"]');
    await wait(() => panel.ui('!document.hidden'), '切回 B 后重新打开 Pi');
    await wait(async () => (await cardStatus()) !== '正在插入当前页面…', '确认结果已返回');
    assert.match(await cardStatus(), /回贴目标已变化/, '离开并切回后共享内存令牌已清零，拒绝写入');
    assert.equal(await images(other), imagesBeforeHold, '阻塞切走再切回不得调用 createImage');
    assert.equal(await writes(other), writesBeforeHold, '阻塞切走再切回不得调用 createRectangle');
    assert.deepEqual(await pages(other), [insertedGenerated, original]);
    assert.deepEqual(await cardPreviewSize(), [24, 18]);
    await openCardMenu();
    assert.equal(await panel.ui(`!document.querySelector(${JSON.stringify(menuAction('复制图片'))})?.disabled`), true);
    await panel.ui('document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }))');

    // 9. Read-only (createImage throw in default mode) & disconnect -> rejected cleanly, preview & copy preserved
    for (const endpoint of ['#readonly-throw', '#disconnect']) {
      await proposeGenerated('Page One', '1:1', 'B');
      await other.click(endpoint);
      const writesBefore = await writes(other);
      await confirmGenerated('无法确认可写');
      assert.deepEqual(await pages(other), [insertedGenerated, original]);
      assert.equal(await writes(other), writesBefore, `${endpoint} 不得调用 createRectangle`);
      await other.click('#edit');
    }

    // 10. Timeout (#block) -> unknown, zero late writes / zero retry, preview & copy preserved
    await proposeGenerated('Page One', '1:1', 'B');
    const imagesBeforeTimeout = await images(other);
    const writesBeforeTimeout = await writes(other);
    blocked = released = false;
    await other.click('#block');
    await wait(() => blocked, '源编辑器阻塞至超时');
    await confirmGenerated('结果未知');
    await wait(() => released, '模拟超时释放');
    await sleep(2500);
    assert.deepEqual(await pages(other), [insertedGenerated, original], '超时后不得迟到写入');
    assert.equal(await images(other), imagesBeforeTimeout, '超时清零共享内存后不得迟到调用 createImage');
    assert.equal(await writes(other), writesBeforeTimeout, '超时清零共享内存后不得迟到调用 createRectangle');

    // 11. Click 「新建会话」 -> clears card and closes lightbox
    await panel.click('button[aria-label="新建会话"]');
    await wait(() => panel.ui('document.querySelectorAll(".pi-image-card").length === 0'), '新建会话清空生成图卡片');
    assert.equal(await panel.ui('document.querySelector(".aui-image-lightbox")?.hidden === true'), true, '新建会话后灯箱保持关闭');

    for (const file of ['B', 'A']) {
      const selector = `.tab[title="Disposable ${file} #94"]`;
      await chrome.ui(`document.querySelector(${JSON.stringify(selector + ' .close')})?.click()`);
      await wait(() => chrome.ui(`!document.querySelector(${JSON.stringify(selector)})`), `关闭合成页签 ${file}`);
    }
    console.log('PASS #101: 默认构建 Windows WebView2 + Fake Pi 生成图卡片 + SharedBuffer 同步门全流程');
  } else {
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
  const draftPreview = 'img[alt="参考 PNG 预览"]';
  const draftPreviewSize = () => panel.ui(`(() => {
    const img = document.querySelector(${JSON.stringify(draftPreview)});
    return img ? [img.naturalWidth, img.naturalHeight] : null;
  })()`);
  await wait(async () => (await draftPreviewSize())?.[0] === (useWindowsClipboard ? 8 : 1), '已解码参考图');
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
  if (testTheme) {
    // Only the synthetic Figma endpoint supplies colors; Ligma and the Pi sibling
    // must carry them across the real native theme notification path
    for (const [mode, color] of [['dark', '#21252b'], ['light', '#edf2f8']]) {
      await editor.ui(`(() => {
        document.body.setAttribute('data-preferred-theme', ${JSON.stringify(mode)});
        document.body.style.setProperty('--color-bg', ${JSON.stringify(color)});
      })()`);
      await wait(() => panel.ui(`document.documentElement.classList.contains(${JSON.stringify(mode)}) &&
        getComputedStyle(document.documentElement).getPropertyValue('--bg').trim() === ${JSON.stringify(color)}`),
      `Pi 面板跟随 Ligma ${mode} 主题`);
    }
  }
  assert.equal(await panel.ui('document.querySelector("textarea").value'), 'Disposable draft #94');
  assert.deepEqual(await draftPreviewSize(), useWindowsClipboard ? [8, 6] : [1, 1]);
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

  execFileSync(exe, [`figma://${design('B')}`], { env, timeout: 10000 });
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
  assert.deepEqual(await draftPreviewSize(), useWindowsClipboard ? [8, 6] : [1, 1]);
  await panel.click('button[aria-label="移除参考 PNG"]');
  assert.equal(await draftPreviewSize(), null);
  if (noInsert) {
    assert.equal(await panel.ui('!document.querySelector(".pi-insert")'), true, '不带验收特性即使使用夹具身份也不能显示回贴入口');
    console.log('PASS #95: 默认构建未显示测试结果入口');
  }
  for (const file of ['B', 'A']) {
    const selector = `.tab[title="Disposable ${file} #94"]`;
    await chrome.ui(`document.querySelector(${JSON.stringify(selector + ' .close')})?.click()`);
    await wait(() => chrome.ui(`!document.querySelector(${JSON.stringify(selector)})`), `关闭合成页签 ${file}`);
  }
  console.log(`PASS: Windows 自用构建 + 合成 Figma 响应 + ${useWindowsClipboard ? '真实 Windows 剪贴板' : '合成粘贴事件'}`);
  }
} finally {
  for (const ws of sockets) ws.close();
  try {
    if (app.pid && app.exitCode === null) {
      execFileSync('taskkill.exe', ['/PID', String(app.pid), '/T', '/F']);
    }
  } finally {
    rmSync(temp, { recursive: true, force: true, maxRetries: 3 });
  }
}
