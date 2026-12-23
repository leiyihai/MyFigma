import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';

export const pigmaFixture = `
<div class="filename_view--title-abc"><span id="private-title">Home</span></div>
<span id="free-badge">Free</span>
<div id="left-headers"><span>Pages</span><span>Layers</span></div>
<div role="treeitem"><span id="private-tree">Fill</span></div>
<section class="right-panel">
  <div role="tablist"><button role="tab" id="tab-design">Design</button><button role="tab" id="tab-proto">Prototype</button></div>
  <div id="prop-pos">Position</div><div id="prop-align">Alignment</div>
  <div id="prop-layout">Layout</div><div id="prop-appear">Appearance</div>
  <div id="prop-fill">Fill</div><div id="prop-export">Export</div>
  <button data-testid="auto-layout-add">Auto layout</button>
  <div data-testid="layer-row"><button id="private-layer" aria-label="Export">Export</button></div>
</section>
<div id="image-bar">
  <button id="bar-crop">Crop</button><button id="bar-adj">Copy adjustments</button>
  <button id="bar-obj">Select object</button><button id="bar-bg">Remove background</button>
  <button id="bar-heal">Heal</button>
</div>
<div role="menu" id="ctx-menu">
  <div role="menuitem" id="ctx-paste">Paste here</div>
  <div role="menuitem" id="ctx-ui">Show/Hide UI</div>
  <div role="menuitem" id="ctx-group">Group selection</div>
  <div role="menuitem" id="ctx-rename-page">Rename page</div>
  <div role="menuitem" id="ctx-plugins">Plugins</div>
  <div role="menuitem" id="ctx-history">Show version history</div>
  <div role="menuitem" id="ctx-library">Library</div>
  <div role="menuitem" id="ctx-trash">Move to trash</div>
</div>
<div data-testid="assistant-thread-view">
  <div data-testid="chat-threads-header"><button id="new-native-chat">New chat</button></div>
  <button id="native-tidy">Tidy and polish</button><button id="native-design">Generate designs</button>
  <button id="unknown-control">Untranslated example</button>
  <div role="log"><p id="private-chat">Build with code</p></div>
  <textarea id="native-prompt" placeholder="Attach a Figma file as a reference"></textarea>
</div>`;

export async function checkPigmaLocale({ editor, wait }) {
  await wait(() => editor.ui(`document.querySelector('#agents').textContent === '智能助手'
    && document.querySelector('#native-tidy').textContent === '整理和润色'
    && document.querySelector('#new-native-chat').textContent === '新建对话'
    && document.querySelector('[data-testid="auto-layout-add"]').textContent === '自动布局'
    && document.querySelector('#prop-pos').textContent === '位置'
    && document.querySelector('#prop-align').textContent === '对齐'
    && document.querySelector('#prop-appear').textContent === '外观'
    && document.querySelector('#prop-export').textContent === '导出'
    && document.querySelector('#tab-design').textContent === '设计'
    && document.querySelector('#bar-crop').textContent === '裁剪'
    && document.querySelector('#bar-adj').textContent === '复制调整'
    && document.querySelector('#bar-bg').textContent === '移除背景'
    && document.querySelector('#bar-heal').textContent === '修复'
    && document.querySelector('#ctx-paste').textContent === '粘贴到此处'
    && document.querySelector('#ctx-ui').textContent === '显示/隐藏界面'
    && document.querySelector('#ctx-group').textContent === '编组所选内容'
    && document.querySelector('#ctx-rename-page').textContent === '重命名页面'
    && document.querySelector('#ctx-plugins').textContent === '插件'
    && document.querySelector('#ctx-history').textContent === '查看历史版本'
    && document.querySelector('#ctx-library').textContent === '组件库'
    && document.querySelector('#ctx-trash').textContent === '移到回收站'`), 'Figma 编辑器属性栏、图片条、右键菜单与原生 Agents 汉化');
  assert.deepEqual(
    await editor.ui(`['private-title','private-tree','private-layer','private-chat','unknown-control','free-badge'].map(id => document.getElementById(id).textContent)`),
    ['Home', 'Fill', 'Export', 'Build with code', 'Untranslated example', 'Free'],
    '不改文件名、图层树、聊天、未知控件与 Ligma Free 探测徽标',
  );
  assert.equal(await editor.ui('document.querySelector("#native-prompt").placeholder'), '附加 Figma 文件作为参考');
  console.log('PASS 0018: Figma Design 固定中文（属性栏/图片条/右键菜单/Agents）及用户内容边界');
}

export async function checkPigmaOriginal({ panel, wait, workspace, restart }) {
  const meta = p => p.ui(`document.querySelector('.pi-image-card-meta')?.textContent || ''`);
  await panel.click('textarea[aria-label="Pi 草稿"]');
  await panel.send('Input.insertText', { text: '交付 4K 壁纸 [pigma-original]' });
  await panel.click('button[aria-label="发送"]');
  await wait(async () => (await meta(panel)).includes('原图 3840 × 2160'), '聊天显示已验证的原图尺寸');
  assert.equal(await panel.ui(`document.querySelectorAll('.pi-image-card').length`), 1, '同轮 read 预览撤除且重复交付去重后只有一张原图卡片');
  assert.ok(await panel.ui(`document.querySelector('.pi-image-card-preview').naturalWidth < 3840`), '聊天预览不是原件副本');
  const view = async p => {
    await p.click('.pi-image-card-preview-btn');
    await wait(() => p.ui(`document.querySelector('.aui-image-lightbox-img').naturalWidth === 3840`), '放大查看读取原图');
    await p.click('.aui-image-lightbox-actions button:first-child');
    await wait(() => p.ui(`document.querySelector('.aui-image-lightbox-region').scrollWidth >= 3840`), '实际大小可滚动查看');
    await p.click('button[aria-label="关闭预览"]');
  };
  await view(panel);

  const resumed = await restart();
  await wait(async () => (await meta(resumed)).includes('原图 3840 × 2160'), '重启回放仍指向项目原件');
  assert.equal(await resumed.ui(`document.querySelectorAll('.pi-image-card').length`), 1, '重启回放时同轮 read 预览不重复显示');
  await view(resumed);
  // A replacement at the identical path must never become the historical original.
  writeFileSync(join(workspace, '4k-artifact.png'), 'A different file');
  await resumed.click('.pi-image-card-preview-btn');
  await wait(async () => (await meta(resumed)).includes('仅有预览'), '同路径替换后明确降级');
  assert.ok(await resumed.ui(`document.querySelector('.aui-image-lightbox-img').naturalWidth < 3840`));
  console.log('PASS 0018: 4K 原件、单卡去重（含同轮 read 抑制）、100% 查看、历史恢复与同路径替换检查');
}
