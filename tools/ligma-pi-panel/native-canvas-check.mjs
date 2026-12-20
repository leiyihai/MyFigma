import assert from 'node:assert/strict';

export const canvasFixture = `
<canvas hidden></canvas>
<script>
(() => {
  let seq = 0;
  const all = new Map();
  const node = (type, id, name, parent) => {
    const children = [];
    const self = {
      type, id, name, parent, children, selection: [], x: 0, y: 0, width: 100, height: 100,
      fontName: { family: 'Inter', style: 'Regular' }, characters: '',
      get removed() { return !all.has(id); },
      appendChild(child) {
        const previous = child.parent?.children;
        if (previous?.includes(child)) previous.splice(previous.indexOf(child), 1);
        child.parent = self;
        children.push(child);
      },
      resize(w, h) { this.width = w; this.height = h; },
      remove() {
        const siblings = this.parent?.children;
        if (siblings?.includes(this)) siblings.splice(siblings.indexOf(this), 1);
        all.delete(id);
      },
      async loadAsync() {},
    };
    all.set(id, self);
    parent?.appendChild(self);
    return self;
  };
  const root = node('DOCUMENT', '0:0', 'Fixture document');
  const pageMain = node('PAGE', '0:1', '当前页面', root);
  const pageA = node('PAGE', '0:2', 'A', root);
  const pageB = node('PAGE', '0:3', 'B', root);
  let active = pageMain;
  let failText = false;
  window.canvasFixture = {
    snapshot: () => ({ active: active.name, pages: root.children.map(page => ({
      name: page.name, nodes: page.children.map(n => ({ name: n.name, id: n.id, children: n.children.map(c => c.name) })),
    })) }),
    switchPage: name => { active = root.children.find(p => p.name === name); },
    addDuplicate: () => { node('PAGE', '0:4', 'A', root); },
    removeDuplicate: () => all.get('0:4')?.remove(),
    removePageA: () => pageA.remove(),
    characters: id => all.get(id)?.characters,
    setFileIdentity: key => { window.figma.fileKey = key || location.pathname.split('/')[2]; },
    setReadOnly: enabled => { window.figma.mode = enabled ? 'inspect' : 'default'; },
    failNextText: () => { failText = true; },
  };
  window.figma = {
    editorType: 'figma', mode: 'default', root,
    fileKey: location.pathname.split('/')[2],
    get currentPage() { return active; },
    setCurrentPageAsync: () => { throw Error('native canvas must not switch the active page'); },
    getNodeByIdAsync: async id => all.get(id) ?? null,
    loadFontAsync: async () => {},
    createFrame: () => node('FRAME', '1:' + ++seq, 'Frame', active),
    createRectangle: () => node('RECTANGLE', '1:' + ++seq, 'Rectangle', active),
    createText: () => {
      if (failText) { failText = false; throw Error('fixture text write failed'); }
      return node('TEXT', '1:' + ++seq, 'Text', active);
    },
    createSection: () => node('SECTION', '1:' + ++seq, 'Section', active),
  };
})();
</script>`;

export async function checkNativeCanvas({ panel, editor, wait, switchAway, back, other }) {
  const textarea = 'textarea[aria-label="Pi 草稿"]';
  const send = async (text, beforeApply) => {
    const count = await panel.ui(`document.querySelectorAll('.aui-assistant-message').length`);
    await panel.click(textarea);
    await panel.send('Input.insertText', { text });
    await panel.click('button[aria-label="发送"]');
    if (beforeApply) {
      await wait(() => panel.ui(`(() => {
        const messages = document.querySelectorAll('.aui-assistant-message');
        return messages.length > ${count} && messages[messages.length - 1].textContent.includes('画布目标已记录');
      })()`), '确认 Pi 已记录目标');
      await beforeApply();
    }
    await wait(() => panel.ui(`(() => {
      const messages = document.querySelectorAll('.aui-assistant-message');
      return messages.length > ${count} && messages[messages.length - 1].dataset.streaming === 'false'
        && document.querySelector('.pi-send').dataset.mode === 'send';
    })()`), 'Pi 处理完成');
    return panel.ui(`Array.from(document.querySelectorAll('.aui-assistant-message')).at(-1)?.textContent || ''`);
  };
  const snapshot = () => editor.ui('window.canvasFixture.snapshot()');

  const reply = await send('只读当前 Figma 画布 [canvas-read]');
  assert.match(reply, /已读取当前页面：当前页面/, '无需启动插件即可读到当前文件');
  assert.deepEqual((await snapshot()).pages.map(page => page.nodes.length), [0, 0, 0]);
  const result = await send('/skill:ui-design-figma 在 A 页面随便搭建个简单的界面 [canvas-write]');
  assert.match(result, /写入页面：A（2 项）/);
  let current = await snapshot();
  assert.equal(current.active, '当前页面', '写非当前页不得切走用户正在看的页');
  assert.deepEqual(current.pages.map(page => page.nodes.length), [0, 1, 0]);
  assert.deepEqual(current.pages[1].nodes[0].children, ['测试标题']);
  const changed = await send('在 A 页修改标题 [canvas-update]');
  assert.match(changed, /写入页面：A（1 项）/);
  assert.equal(await editor.ui(`window.canvasFixture.characters('1:2')`), '修改后的标题');

  const frozen = await snapshot();
  assert.match(await send('只读当前画布，不要修改 [canvas-write]'), /没有明确授权/);
  assert.match(await send('在另一个文件的 A 页搭建界面 [canvas-write]'), /没有明确授权/);
  assert.match(await send('在「不存在」页搭建界面 [canvas-write]'), /无法唯一定位/);
  assert.match(await send('创建一个界面放在 A 页 [canvas-write]'), /没有明确授权/);
  assert.match(await send('在 A 页搭建界面，再在 B 页新增标题 [canvas-write]'), /无法唯一定位/);
  await editor.ui('window.canvasFixture.addDuplicate()');
  assert.match(await send('在 A 页搭建界面 [canvas-write]'), /无法唯一定位/);
  await editor.ui('window.canvasFixture.removeDuplicate()');
  await editor.ui('window.canvasFixture.setReadOnly(true)');
  assert.match(await send('在 A 页搭建界面 [canvas-write]'), /文件不可写/);
  await editor.ui('window.canvasFixture.setReadOnly(false)');
  assert.deepEqual(await snapshot(), frozen, '歧义、只读和未授权一律零写入');

  const switched = await send('在当前页创建一个界面 [canvas-hold]', () => editor.ui(`window.canvasFixture.switchPage('B')`));
  assert.match(switched, /写入页面：当前页面（2 项）/);
  current = await snapshot();
  assert.equal(current.active, 'B');
  assert.deepEqual(current.pages.map(page => page.nodes.length), [1, 1, 0], '切页不得改投新页面');

  const afterTabSwitch = await send('在 A 页搭建界面 [canvas-hold]', switchAway);
  assert.match(afterTabSwitch, /写入页面：A（2 项）/);
  assert.deepEqual((await other.ui('window.canvasFixture.snapshot()')).pages.map(page => page.nodes.length), [0, 0, 0], '另一份同名页的文件不得被编辑');
  await back();
  current = await snapshot();
  assert.deepEqual(current.pages.map(page => page.nodes.length), [1, 2, 0], '原文件仍可核对时继续写到原目标');

  const changedFile = await send('在 A 页搭建界面 [canvas-hold]', () => editor.ui(`window.canvasFixture.setFileIdentity('AnotherFile')`));
  assert.match(changedFile, /原文件已关闭、重新加载或不可用/);
  await editor.ui('window.canvasFixture.setFileIdentity()');
  assert.deepEqual(await snapshot(), current, '文件身份变化后不得写入任何页面');

  await editor.ui('window.canvasFixture.failNextText()');
  const partial = await send('在 A 页搭建界面 [canvas-partial]');
  assert.match(partial, /已确认：最小测试界面；结果未知；拒绝重试/);
  assert.deepEqual((await snapshot()).pages.map(page => page.nodes.length), [1, 3, 0], '部分失败后不重试或新增其他节点');

  const removed = await send('在 A 页搭建界面 [canvas-hold]', () => editor.ui('window.canvasFixture.removePageA()'));
  assert.match(removed, /原目标页面已失效/);
  assert.deepEqual((await snapshot()).pages.map(page => page.nodes.length), [1, 0]);
  console.log('PASS 0017: 原生读写不启动插件；同页编辑、切页/切文件不改投、只读、同名歧义、身份变化、目标失效与部分失败保护');
}
