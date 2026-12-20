import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';

export const pigmaFixture = `
<section data-testid="properties-panel">
  <button data-testid="auto-layout-add">Auto layout</button>
  <div data-testid="layer-row"><button id="private-layer" aria-label="Export">Export</button></div>
</section>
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
    && document.querySelector('[data-testid="auto-layout-add"]').textContent === '自动布局'`), 'Figma 编辑器常用控件与原生 Agents 汉化');
  assert.deepEqual(await editor.ui(`['private-layer','private-chat','unknown-control'].map(id => document.getElementById(id).textContent)`),
    ['Export', 'Build with code', 'Untranslated example'], '不改图层名、聊天、未知控件');
  assert.equal(await editor.ui('document.querySelector("#native-prompt").placeholder'), '附加 Figma 文件作为参考');
  console.log('PASS 0018: Figma Design 固定中文，Agents、用户内容和未覆盖控件边界');
}

export async function checkPigmaOriginal({ panel, wait, workspace, restart }) {
  const meta = p => p.ui(`document.querySelector('.pi-image-card-meta')?.textContent || ''`);
  await panel.click('textarea[aria-label="Pi 草稿"]');
  await panel.send('Input.insertText', { text: '交付 4K 壁纸 [pigma-original]' });
  await panel.click('button[aria-label="发送"]');
  await wait(async () => (await meta(panel)).includes('原图 3840 × 2160'), '聊天显示已验证的原图尺寸');
  assert.equal(await panel.ui(`document.querySelectorAll('.pi-image-card').length`), 1, '同一明确交付重复返回时只有一张卡片');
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
  await view(resumed);
  // A replacement at the identical path must never become the historical original.
  writeFileSync(join(workspace, '4k-artifact.png'), 'A different file');
  await resumed.click('.pi-image-card-preview-btn');
  await wait(async () => (await meta(resumed)).includes('仅有预览'), '同路径替换后明确降级');
  assert.ok(await resumed.ui(`document.querySelector('.aui-image-lightbox-img').naturalWidth < 3840`));
  console.log('PASS 0018: 4K 原件、预览去重、100% 查看、历史恢复与同路径替换检查');
}
