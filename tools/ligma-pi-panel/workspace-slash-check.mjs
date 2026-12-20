import assert from 'node:assert/strict';

export async function checkWorkspaceSlash({ panel, pastePng, readFakeLog, wait, workspace, secondWorkspace, missingWorkspace }) {
  const button = '[data-role="workspace-btn"]';
  const draft = 'textarea[aria-label="Pi 草稿"]';
  const draftExpr = `document.querySelector(${JSON.stringify(draft)})`;
  const draftValue = () => panel.ui(`${draftExpr}.value`);
  const status = text => panel.ui(`document.querySelector('[role=status]').textContent.includes(${JSON.stringify(text)})`);
  const title = text => panel.ui(`document.querySelector('[data-role="workspace-label"]').textContent === ${JSON.stringify(text)}`);
  const messages = () => panel.ui('document.querySelector(".aui-thread-viewport").textContent');
  const countAttachments = () => panel.ui('document.querySelectorAll(\'ul[aria-label="参考图附件"] img\').length');
  const options = () => panel.ui(`[...document.querySelectorAll('[data-role="slash-menu"]:not([hidden]) button')].map(b => b.textContent)`);
  const records = () => readFakeLog().filter(e => e.event === 'received').map(e => e.record);
  const key = async name => {
    for (const type of ['keyDown', 'keyUp']) await panel.send('Input.dispatchKeyEvent', { type, key: name });
  };
  const replaceDraft = async text => {
    await panel.click(draft);
    await panel.ui(`${draftExpr}.select()`);
    await panel.send('Input.insertText', { text });
  };
  const openWorkspace = async path => {
    await wait(() => panel.ui(`!document.querySelector('${button}').disabled`), '工作区入口可用');
    await panel.click(button);
    await wait(() => panel.ui('!document.querySelector("#pi-workspaces").hidden'), '打开最近工作区');
    const index = await panel.ui(`[...document.querySelectorAll('#pi-workspaces .pi-session-list button')].findIndex(b => b.title === ${JSON.stringify(path)})`);
    assert.ok(index >= 0, '工作区必须按真实路径标记');
    await panel.click(`#pi-workspaces .pi-session-list button:nth-child(${index + 1})`);
  };
  const send = () => panel.click('button[aria-label="发送"]');

  await wait(() => title('MyFigma'), '默认工作区');
  await replaceDraft('默认工作区历史');
  await send();
  await wait(async () => (await messages()).includes('默认工作区历史') && await status('就绪'), '默认工作区已写历史');
  await pastePng(panel);
  await replaceDraft('跨工作区保留这份草稿');
  await openWorkspace(missingWorkspace);
  await wait(() => status('不存在或无法访问'), '失效目录提示');
  assert.ok(await title('MyFigma'));
  assert.match(await messages(), /默认工作区历史/);

  await openWorkspace(secondWorkspace);
  await wait(() => title('工作区 B'), '切换工作区');
  await wait(() => status('项目工作区已就绪'), '完成工作区切换');
  assert.equal(await messages(), '', '新工作区从空会话开始');
  assert.equal(await draftValue(), '跨工作区保留这份草稿');
  assert.equal(await countAttachments(), 1);
  assert.equal(readFakeLog().filter(e => e.event === 'startup').at(-1).cwd.toLowerCase(), secondWorkspace.toLowerCase());

  await replaceDraft('/');
  await wait(async () => (await options()).length === 8, '加载项目和全局指令');
  assert.deepEqual(await options(), [
    '/skill:local-b项目', '/compact内置', '/new内置', '/clear内置', '/name内置',
    '/skill:grill-with-docs全局', '/draft-design全局', '/terminal-test全局',
  ]);
  await key('ArrowDown');
  await key('ArrowUp');
  await key('Tab');
  assert.equal(await draftValue(), '/skill:local-b ');
  await replaceDraft('/grill');
  assert.deepEqual(await options(), ['/skill:grill-with-docs全局']);
  await key('Escape');
  assert.deepEqual(await options(), []);
  assert.equal(await draftValue(), '/grill');

  await replaceDraft('/compact 聚焦布局');
  await send();
  await wait(() => status('已压缩会话上下文'), '/compact 正式 RPC');
  assert.equal(records().find(r => r.type === 'compact')?.customInstructions, '聚焦布局');
  assert.equal(await countAttachments(), 1);
  await replaceDraft('/name B 的会话');
  await send();
  await wait(() => status('已重命名会话'), '/name 正式 RPC');
  assert.equal(await countAttachments(), 1);
  assert.ok(records().some(r => r.type === 'set_session_name' && r.name === 'B 的会话'));

  await replaceDraft('B 的独立历史 [slow]');
  await send();
  await wait(() => panel.ui(`document.querySelector('${button}').disabled && document.querySelector('.pi-send').dataset.mode === 'stop'`), '忙碌锁定工作区切换');
  await wait(async () => (await messages()).includes('慢速首段'), '慢任务已开始流式回复');
  await panel.click('.pi-send');
  await wait(() => status('已停止当前任务'), '停任务后可切换工作区');
  await openWorkspace(workspace);
  await wait(() => status('项目工作区已就绪'), '完成切回默认工作区');
  assert.match(await messages(), /默认工作区历史/);
  assert.doesNotMatch(await messages(), /B 的独立历史/);
  await replaceDraft('/local');
  await wait(async () => (await options()).includes('/skill:local-default项目'), '重载当前工作区的项目指令');
  assert.ok(!(await options()).includes('/skill:local-b项目'));

  await replaceDraft('/terminal-test ');
  await send();
  await wait(() => status('扩展指令需要在终端中使用'), '终端弹窗被自动取消并给出可读提示');
  assert.ok(records().some(r => r.type === 'extension_ui_response' && r.id === 'terminal-test-confirm' && r.cancelled));
  await pastePng(panel);
  await replaceDraft('/cle');
  await wait(async () => (await options())[0] === '/clear内置', '查找 /clear 别名');
  await key('Enter');
  await wait(async () => (await messages()) === '', '选中 /clear 立即开启新会话');
  assert.equal(await countAttachments(), 1);
  assert.ok(!records().some(r => r.type === 'prompt' && /^\/(compact|name|new|clear)\b/.test(r.message)));

  await openWorkspace(secondWorkspace);
  await wait(() => status('项目工作区已就绪'), '切回 B 工作区');
  assert.match(await messages(), /B 的独立历史/);
  assert.equal(await countAttachments(), 1, '连续切换和新会话都不移除待发送附件');
  console.log('PASS 0016 (WebView2 / Fake Pi): 工作区历史隔离、草稿与附件保留、斜杠补全和 RPC 行为');
}
