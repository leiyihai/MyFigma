import assert from 'node:assert/strict';

export const imageToolsFixture = `
<div id="it-secondary" data-secondary-toolbelt="true" style="position:fixed;left:50%;bottom:72px;transform:translateX(-50%);display:flex">
  <div id="it-bar" style="display:flex;align-items:center;gap:6px;padding:6px 10px;background:#2c2c2c;border-radius:12px">
    <button id="it-crop-btn" type="button" class="native-bar-btn" style="display:inline-flex;align-items:center;gap:4px">
      <svg width="24" height="24" viewBox="0 0 24 24"><path d="M8.5 5v3.5H5v1h3.5.5V15h6V9.5h3.5v-1H15V5h-1v3.5H9.5V5h-1z"></path></svg>
      <span>Crop</span>
    </button>
  </div>
</div>
<div data-testid="design-toolbelt-wrapper" style="position:fixed;left:50%;bottom:12px;width:420px;height:48px;transform:translateX(-50%)"></div>
`;

export async function checkImageTools({ editor, wait }) {
  // 1. Install a rich mock window.figma (editable Design, non-Free) with real PNG images via canvas.
  const setupOk = await editor.ui(`(async () => {
    const makePng = async (w, h, draw) => {
      const c = document.createElement('canvas');
      c.width = w; c.height = h;
      const ctx = c.getContext('2d');
      draw(ctx, w, h);
      const blob = await new Promise(r => c.toBlob(r, 'image/png'));
      return new Uint8Array(await blob.arrayBuffer());
    };
    const whiteIconBytes = await makePng(64, 64, (ctx) => {
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(0, 0, 64, 64);
      ctx.fillStyle = '#e53935';
      ctx.fillRect(14, 14, 36, 36);
    });
    const blackFxBytes = await makePng(64, 64, (ctx) => {
      ctx.fillStyle = '#000000';
      ctx.fillRect(0, 0, 64, 64);
      ctx.fillStyle = '#00e5ff';
      ctx.fillRect(16, 16, 32, 32);
    });
    const montageBytes = await makePng(180, 90, (ctx) => {
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(0, 0, 180, 90);
      ctx.fillStyle = '#1e88e5';
      ctx.fillRect(12, 15, 50, 50);
      ctx.fillStyle = '#43a047';
      ctx.fillRect(112, 15, 50, 50);
    });
    const nonWhiteBytes = await makePng(120, 80, (ctx) => {
      const g = ctx.createLinearGradient(0, 0, 120, 80);
      g.addColorStop(0, '#1e3c72');
      g.addColorStop(1, '#2a5298');
      ctx.fillStyle = g;
      ctx.fillRect(0, 0, 120, 80);
    });

    const images = new Map();
    const registerImage = (hash, bytes, width, height) => {
      images.set(hash, {
        hash,
        async getBytesAsync() { return bytes; },
        async getSizeAsync() { return { width, height }; },
      });
    };
    registerImage('h-white', whiteIconBytes, 64, 64);
    registerImage('h-black', blackFxBytes, 64, 64);
    registerImage('h-montage', montageBytes, 180, 90);
    registerImage('h-nonwhite', nonWhiteBytes, 120, 80);

    let nextId = 1;
    const makeRect = ({ id, name, x, y, width, height, hash }) => {
      const shared = {};
      return {
        type: 'RECTANGLE',
        id: id || ('node-' + (nextId++)),
        name,
        x, y, width, height,
        visible: true,
        removed: false,
        fills: hash ? [{ type: 'IMAGE', imageHash: hash, scaleMode: 'FILL', visible: true }] : [],
        parent: null,
        get absoluteBoundingBox() { return { x: this.x, y: this.y, width: this.width, height: this.height }; },
        get absoluteTransform() { return [[1, 0, this.x], [0, 1, this.y]]; },
        resize(w, h) { this.width = w; this.height = h; },
        remove() {
          this.removed = true;
          if (this.parent && Array.isArray(this.parent.children)) {
            this.parent.children = this.parent.children.filter(c => c !== this);
          }
        },
        // Simulate Figma console API without pluginId (getPluginData/setPluginData throw)
        getPluginData() { throw new Error('Can only be called from a plugin with an id'); },
        setPluginData() { throw new Error('Can only be called from a plugin with an id'); },
        getSharedPluginData(ns, key) { return shared[ns + ':' + key] || ''; },
        setSharedPluginData(ns, key, val) { shared[ns + ':' + key] = String(val); },
      };
    };

    const page = {
      type: 'PAGE',
      id: 'page-1',
      children: [],
      selection: [],
      async loadAsync() {},
      appendChild(node) { node.parent = this; this.children.push(node); },
    };

    const whiteNode = makeRect({ id: 'src-white', name: '白底图标', x: 100, y: 100, width: 64, height: 64, hash: 'h-white' });
    const blackNode = makeRect({ id: 'src-black', name: '黑底特效', x: 100, y: 220, width: 64, height: 64, hash: 'h-black' });
    const montageNode = makeRect({ id: 'src-montage', name: '双图标合图', x: 100, y: 400, width: 180, height: 90, hash: 'h-montage' });
    const nonWhiteNode = makeRect({ id: 'src-nonwhite', name: '蓝底合图', x: 100, y: 600, width: 120, height: 80, hash: 'h-nonwhite' });
    for (const n of [whiteNode, blackNode, montageNode, nonWhiteNode]) page.appendChild(n);
    page.selection = [whiteNode];

    const listeners = { selectionchange: new Set(), currentpagechange: new Set() };
    const notices = [];
    const showUiCalls = [];
    const uiResizes = [];
    let uiOnMessage = null;
    const postedToUi = [];

    window.__pigmaTest = { page, whiteNode, blackNode, montageNode, nonWhiteNode, notices, showUiCalls, uiResizes, postedToUi,
      emit(type) { for (const fn of [...(listeners[type] || [])]) fn(); },
      sendFromUi(msg) { return uiOnMessage?.(msg); },
    };

    window.figma = {
      editorType: 'figma',
      mode: 'default',
      root: { type: 'DOCUMENT' },
      currentPage: page,
      viewport: { scrollAndZoomIntoView() {} },
      on(type, fn) { (listeners[type] ||= new Set()).add(fn); },
      once(type, fn) {
        const wrap = (...a) => { listeners[type]?.delete(wrap); fn(...a); };
        (listeners[type] ||= new Set()).add(wrap);
      },
      off(type, fn) { listeners[type]?.delete(fn); },
      notify(msg, opts) {
        notices.push({ msg: String(msg), error: !!opts?.error });
        return { cancel() {} };
      },
      getImageByHash(hash) { return images.get(hash) || null; },
      createImage(bytes) {
        const hash = 'gen-' + (nextId++);
        registerImage(hash, bytes, 1, 1);
        return { hash };
      },
      createRectangle() { return makeRect({ name: 'Rect', x: 0, y: 0, width: 10, height: 10 }); },
      createComponent() { return makeRect({ name: 'Comp', x: 0, y: 0, width: 10, height: 10 }); },
      showUI(html, options) {
        showUiCalls.push({ title: options?.title || '', width: options?.width, height: options?.height, htmlLen: String(html || '').length });
      },
      ui: {
        get onmessage() { return uiOnMessage; },
        set onmessage(fn) { uiOnMessage = fn; },
        postMessage(msg) { postedToUi.push(msg); },
        resize(w, h) { uiResizes.push({ w, h }); },
        close() {},
      },
    };
    window.__pigmaImageTools?.sync();
    return Boolean(window.PigmaImageMatting && window.__pigmaImageTools);
  })()`, true);
  assert.equal(setupOk, true, 'PigmaImageMatting 与图片工具栏脚本应完成注入');

  // 2. Verify trigger button on native image bar (non-Free file!) and open 7-tool strip.
  await wait(() => editor.ui(`(() => {
    const btn = document.querySelector('[data-pigma-image-tools-trigger]');
    return !!btn && btn.textContent.trim() === '工具箱';
  })()`), '图片工具栏应挂载「工具箱」按钮且不被汉化篡改');

  await editor.click('[data-pigma-image-tools-trigger]');
  const stripInfo = await editor.ui(`(() => {
    const row = document.querySelector('[data-pigma-image-tools="panel"] .pigma-it-row');
    const btns = [...document.querySelectorAll('[data-pigma-image-tools="panel"] button[data-pigma-tool]')];
    return {
      labels: btns.map(b => b.textContent),
      iconCount: btns.filter(b => b.querySelector('svg')).length,
      bg: row ? getComputedStyle(row).backgroundColor : '',
    };
  })()`);
  assert.deepEqual(stripInfo.labels, ['白底抠图', '特效抠图', '图标拆分', '反相', '描边', '镂空', '九宫格'], '展开条应按顺序包含全部 7 项入口');
  assert.equal(stripInfo.iconCount, 7, '7 项工具入口均应带有 SVG 小图标');
  assert.equal(stripInfo.bg, 'rgb(255, 255, 255)', '浅色主题下展开条背景应使用 --color-bg 白底而非深色 --color-bg-toolbar');

  // 3. One-click 白底抠图
  await editor.click('button[data-pigma-tool="white-bg"]');
  await wait(() => editor.ui(`window.__pigmaTest.page.children.some(c => c.name === '白底图标 白底抠图')`), '白底抠图生成右侧新图层');
  const whiteResult = await editor.ui(`(() => {
    const r = window.__pigmaTest.page.children.find(c => c.name === '白底图标 白底抠图');
    return {
      x: r.x, y: r.y, w: r.width, h: r.height,
      role: r.getSharedPluginData('myfigma_matting', 'role'),
      selId: window.__pigmaTest.page.selection[0]?.id,
      origHash: window.__pigmaTest.whiteNode.fills[0].imageHash,
    };
  })()`);
  assert.equal(whiteResult.role, 'result', '结果图层应写入共享标记 myfigma_matting:role=result');
  assert.ok(whiteResult.x >= 100 + 64 + 40, '白底抠图结果应位于原图右侧 +40px');
  assert.ok(whiteResult.w < 64 && whiteResult.h < 64, '白底抠图默认自动裁边');
  assert.equal(whiteResult.selId, 'src-white', '不得改动当前画布选区');
  assert.equal(whiteResult.origHash, 'h-white', '不得修改原图填充');

  // 4. One-click 反相 (appended below white-bg result in the same column!)
  await editor.click('button[data-pigma-tool="invert"]');
  await wait(() => editor.ui(`window.__pigmaTest.page.children.some(c => c.name === '白底图标 反相')`), '反相生成右侧新图层');
  const invertResult = await editor.ui(`(() => {
    const r = window.__pigmaTest.page.children.find(c => c.name === '白底图标 反相');
    const prev = window.__pigmaTest.page.children.find(c => c.name === '白底图标 白底抠图');
    return { x: r.x, y: r.y, w: r.width, h: r.height, prevBottom: prev.y + prev.height };
  })()`);
  assert.deepEqual([invertResult.w, invertResult.h], [64, 64], '反相保留源图全尺寸');
  assert.ok(invertResult.y >= invertResult.prevBottom, '同列重试结果应向下避让不覆盖旧结果');

  // 5. 特效抠图 inline bar (black mode + session memory)
  await editor.ui(`window.__pigmaTest.page.selection = [window.__pigmaTest.blackNode]; window.__pigmaTest.emit('selectionchange');`);
  await editor.click('button[data-pigma-tool="effect"]');
  await wait(() => editor.ui(`!!document.querySelector('[data-pigma-subbar="effect"]')`), '点击特效抠图展开行内参数条');
  await editor.click('button[data-effect-mode="black"]');
  await editor.click('button[data-pigma-tool="apply-effect"]');
  await wait(() => editor.ui(`window.__pigmaTest.page.children.some(c => c.name === '黑底特效 特效抠图（黑底）')`), '特效抠图生成黑底结果');
  assert.equal(await editor.ui(`window.__pigmaImageTools.getState().sessionState.effect.mode`), 'black', '特效抠图参数在会话内记住');

  // 6. 描边 inline bar (4px)
  await editor.click('button[data-pigma-tool="outline"]');
  await wait(() => editor.ui(`!!document.querySelector('[data-pigma-subbar="outline"]')`), '点击描边展开行内参数条');
  await editor.ui(`(() => {
    const input = document.querySelector('input[data-outline-thickness]');
    input.value = '4';
    input.dispatchEvent(new Event('input', { bubbles: true }));
  })()`);
  await editor.click('button[data-pigma-tool="apply-outline"]');
  await wait(() => editor.ui(`window.__pigmaTest.page.children.some(c => c.name === '黑底特效 描边')`), '描边生成新图层');
  const outlineDims = await editor.ui(`(() => {
    const r = window.__pigmaTest.page.children.find(c => c.name === '黑底特效 描边');
    return [r.width, r.height];
  })()`);
  assert.deepEqual(outlineDims, [72, 72], '全不透明 64×64 图加 4px 描边应扩边到 72×72');

  // 7. 图标拆分: white montage with normalize 128px tiles + non-white opaque prompt
  await editor.ui(`window.__pigmaTest.page.selection = [window.__pigmaTest.montageNode]; window.__pigmaTest.emit('selectionchange');`);
  await editor.click('button[data-pigma-tool="split"]');
  await wait(() => editor.ui(`!!document.querySelector('[data-pigma-subbar="split"]')`), '点击图标拆分展开行内参数条');
  await editor.click('button[data-split-mode="normalize"]');
  await editor.click('button[data-pigma-tool="apply-split"]');
  await wait(() => editor.ui(`window.__pigmaTest.page.children.filter(c => c.getSharedPluginData('myfigma_matting', 'role') === 'icon').length === 2`), '白底双图标合图拆出 2 个散图');
  const tileCount = await editor.ui(`window.__pigmaTest.page.children.filter(c => c.getSharedPluginData('myfigma_matting', 'role') === 'icon-tile' && c.width === 128 && c.height === 128).length`);
  assert.equal(tileCount, 2, '视觉对齐模式同步输出 2 个 128×128 副本');

  // Non-white opaque montage must refuse and suggest 「移除背景」
  await editor.ui(`window.__pigmaTest.notices.length = 0; window.__pigmaTest.page.selection = [window.__pigmaTest.nonWhiteNode]; window.__pigmaTest.emit('selectionchange');`);
  await editor.click('button[data-pigma-tool="split"]');
  await wait(() => editor.ui(`!!document.querySelector('[data-pigma-subbar="split"]')`), '非白底合图打开图标拆分条');
  await editor.click('button[data-pigma-tool="apply-split"]');
  await wait(() => editor.ui(`window.__pigmaTest.notices.some(n => n.error && n.msg.includes('移除背景'))`), '非白底不透明合图明确提示先点击移除背景');

  // 8. Multi-select fallback bar when native image bar is hidden
  await editor.ui(`(() => {
    document.getElementById('it-secondary').remove();
    window.__pigmaTest.page.selection = [window.__pigmaTest.whiteNode, window.__pigmaTest.blackNode];
    window.__pigmaTest.emit('selectionchange');
    window.__pigmaImageTools.sync();
  })()`);
  await wait(() => editor.ui(`document.querySelector('[data-pigma-image-tools="panel"]')?.dataset.pigmaMode === 'fallback'`), '多选纯图片且隐藏原生栏时自动显示兜底条');
  const hollowDisabled = await editor.ui(`(() => {
    const b = document.querySelector('button[data-pigma-tool="hollow"]');
    return { disabled: b.disabled, title: b.title };
  })()`);
  assert.equal(hollowDisabled.disabled, true, '多选时镂空入口应置灰不可点');
  assert.match(hollowDisabled.title, /单张图片/, '多选镂空悬停提示应说明只支持单张');

  // 9. Built-in plugin launch round-trip through Rust (`plugins::run_builtin`) for both hollow & nine-slice
  await editor.ui(`(() => {
    const sec = document.createElement('div');
    sec.id = 'it-secondary';
    sec.setAttribute('data-secondary-toolbelt', 'true');
    sec.style.cssText = 'position:fixed;left:50%;bottom:72px;transform:translateX(-50%);display:flex';
    sec.innerHTML = '<div id="it-bar" style="display:flex;align-items:center;gap:6px;padding:6px 10px;background:#2c2c2c;border-radius:12px"><button id="it-crop-btn" type="button"><svg width="24" height="24" viewBox="0 0 24 24"><path d="M8.5 5v3.5H5v1h3.5.5V15h6V9.5h3.5v-1H15V5h-1v3.5H9.5V5h-1z"></path></svg><span>Crop</span></button></div>';
    document.body.append(sec);
    window.__pigmaTest.page.selection = [window.__pigmaTest.whiteNode];
    window.__pigmaTest.emit('selectionchange');
    window.__pigmaImageTools.sync();
  })()`);
  await wait(() => editor.ui(`!!document.querySelector('[data-pigma-image-tools-trigger]')`), '单选恢复后重新挂载工具箱按钮');
  await editor.click('[data-pigma-image-tools-trigger]');
  await wait(() => editor.ui(`document.querySelector('[data-pigma-image-tools="panel"]')?.hidden === false`), '点击工具箱展开 7 项工具条');
  await editor.click('button[data-pigma-tool="hollow"]');
  await wait(() => editor.ui(`window.__pigmaTest.showUiCalls.some(c => c.title === '图片工具箱' && c.htmlLen > 1000)`), '点击镂空经宿主信号启动内置图片工具箱插件');
  await editor.ui(`window.__pigmaTest.sendFromUi({ type: 'ui-ready' });`);
  await wait(() => editor.ui(`window.__pigmaTest.uiResizes.some(s => s.w === 720 && s.h === 720) && window.__pigmaTest.postedToUi.some(m => m.type === 'editor-ready')`), '镂空入口应携带 command=hollow 直达 720×720 镂空编辑器');

  // Launch nine-slice built-in plugin
  await editor.click('[data-pigma-image-tools-trigger]');
  await editor.click('button[data-pigma-tool="nine-slice"]');
  await wait(() => editor.ui(`window.__pigmaTest.showUiCalls.some(c => c.title === 'Power-Slice' && c.htmlLen > 1000)`), '点击九宫格经宿主信号启动内置 Power-Slice 插件');

  // 10. Non-Design / view-only hides trigger and panel
  await editor.ui(`window.figma.editorType = 'figjam'; window.__pigmaImageTools.sync();`);
  await wait(() => editor.ui(`!document.querySelector('[data-pigma-image-tools-trigger]') && document.querySelector('[data-pigma-image-tools="panel"]')?.hidden === true`), '非 Design 文件隐藏图片工具入口与面板');

  console.log('PASS 0021: Pigma 图片工具栏原生 5 项、多选兜底条、内置镂空直达与 Power-Slice 闭环验证通过');
}
