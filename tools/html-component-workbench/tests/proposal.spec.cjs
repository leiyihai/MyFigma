const {test}=require('node:test');
const assert=require('node:assert/strict');
const path=require('node:path');
const fs=require('node:fs/promises');
const {root,openWorkbench}=require('./support.cjs');
const evidence=path.join(root,'test-results/proposal');
const fixtures=path.join(root,'tests/fixtures/proposal');
const projectFixture=path.join(root,'tests/fixtures/files/manual-project.html');
async function save(page,name){await fs.mkdir(evidence,{recursive:true});const pending=page.waitForEvent('download');await page.getByRole('button',{name:'保存项目 HTML',exact:true}).click();const download=await pending;const file=path.join(evidence,name);await download.saveAs(file);return file;}
async function record(file){const html=await fs.readFile(file,'utf8');const match=html.match(/<script\b[^>]*id="workbench-project"[^>]*>([\s\S]*?)<\/script>/i);assert.ok(match,'下载具有可发现的 machine-readable 项目区块');return JSON.parse(match[1]);}
async function status(page,text){await page.getByRole('status').filter({hasText:text}).waitFor();}
const panel=page=>page.locator('section[data-feature="proposal"]');
const rightPanel=page=>page.locator('.proposal-panel');
const overviewPanel=page=>page.locator('.proposal-overview');
const previewPanel=page=>page.locator('.proposal-preview');
const highlights=page=>page.locator('.proposal-highlight');
async function importProposal(page,name,buffer){
  if(buffer)await page.getByLabel('载入建议 HTML').setInputFiles({name,mimeType:'text/html',buffer});
  else await page.getByLabel('载入建议 HTML').setInputFiles(path.join(fixtures,name));
}
async function loadManualProject(page,prototype){await page.getByLabel('载入项目 HTML').setInputFiles(projectFixture);await status(page,'已载入项目');await prototype.getByRole('button',{name:'原型业务按钮'}).click();}

test('合法建议载入只解析 proposal 区块：候选列表呈现、惰性转义还原、项目与画布不变',async t=>{
  const {page,prototype}=await openWorkbench(t);
  await loadManualProject(page,prototype);
  const before=await record(await save(page,'proposal-before.html'));
  await importProposal(page,'valid-mixed.html');await status(page,/已载入建议/);
  await panel(page).getByRole('heading',{name:'AI 拆分建议'}).waitFor();
  await panel(page).getByText(/共 4 条/).waitFor();
  await panel(page).getByText(/有效 4/).waitFor();
  assert.equal(await panel(page).locator('li[data-status="valid"]').count(),4,'合法条目进入候选列表');
  assert.equal(await panel(page).locator('li[data-status="unavailable"]').count(),0);
  assert.equal(await panel(page).locator('li[data-status="invalid"]').count(),0);
  for(const text of ['组件稿：新卡片','归组：变体、卡片','嵌套引用：卡片 → 共享数值','来源复用：卡片'])await panel(page).getByText(text,{exact:false}).waitFor();
  // 惰性 JSON 转义：\u003c/script\u003e 还原为文本，不产生任何脚本执行。
  await panel(page).getByText(/含 <\/script> 的转义说明/).waitFor();
  assert.equal(await page.locator('body').getAttribute('data-escaped'),null,'还原的 </script> 文本不执行脚本');
  // 文件里的损坏 workbench-project 区块被忽略：只解析 workbench-proposal。
  assert.equal(await page.locator('body').getAttribute('data-project-load'),null);
  // 载入全程不改变现有项目：结构逐字段一致，不产生 confirmed 变化、不生成新组件稿 ID。
  const after=await record(await save(page,'proposal-after.html'));
  assert.deepEqual(after,before,'建议载入不写入 v1 项目结构');
  // 画布与当前页面/状态不受影响，原型业务仍可交互。
  assert.equal(await page.getByRole('button',{name:'主页 / 默认',exact:true}).getAttribute('aria-current'),'true');
  await prototype.getByRole('button',{name:'业务已运行'}).waitFor();
  await page.screenshot({path:path.join(evidence,'valid-import.png')});
  await page.getByRole('button',{name:'清除建议'}).click();
  assert.equal(await panel(page).locator('li').count(),0,'清除建议后候选列表消失');
});

test('逐条校验：非法条目单独标出原因，不整批连坐',async t=>{
  const {page,prototype}=await openWorkbench(t);
  await loadManualProject(page,prototype);
  await importProposal(page,'invalid-mixed.html');await status(page,/已载入建议/);
  await panel(page).getByText(/共 14 条/).waitFor();
  await panel(page).getByText(/有效 1/).waitFor();
  await panel(page).getByText(/非法 13/).waitFor();
  assert.equal(await panel(page).locator('li[data-status="valid"]').count(),1,'合法条目不受非法条目牵连');
  assert.equal(await panel(page).locator('li[data-status="invalid"]').count(),13);
  for(const reason of ['未知建议类型：section','组件稿名称无效','理由（reason）缺失或无效','引用信息（reference）无效','引用不能指向自身','归组信息（group）无效','归组成员无效','归组主体不在成员列表中','复用来源（source）无效','建议包含不安全的资料键','建议条目必须是对象'])
    await panel(page).getByText(reason,{exact:false}).waitFor();
  assert.equal(await panel(page).getByText(/来源稳定节点无效/).count(),2,'空节点与重复节点分别单独标出');
  const saved=await record(await save(page,'invalid-import-project.html'));
  assert.deepEqual(saved.drafts.map(d=>d.id),['draft-card','draft-shared','draft-variant'],'非法导入不生成任何新组件稿 ID');
});

test('source 与当前原型/项目失配的条目单独标不可用，绝不静默套用',async t=>{
  const {page,prototype}=await openWorkbench(t);
  await loadManualProject(page,prototype);
  const before=await record(await save(page,'mismatch-before.html'));
  await importProposal(page,'mismatch.html');await status(page,/已载入建议/);
  await panel(page).getByText(/共 10 条/).waitFor();
  await panel(page).getByText(/有效 1/).waitFor();
  await panel(page).getByText(/不可用 9/).waitFor();
  assert.equal(await panel(page).locator('li[data-status="valid"]').count(),1);
  assert.equal(await panel(page).locator('li[data-status="unavailable"]').count(),9);
  assert.equal(await panel(page).locator('li[data-status="invalid"]').count(),0,'失配是可用性问题而非非法条目');
  for(const reason of ['来源原型 ID 不匹配：当前原型为 manual-kit','来源页面或状态不存在：missing-page / default','来源页面或状态不存在：home / missing-state','来源稳定节点缺失：ghost-node','复用组件稿不存在：draft-ghost','引用使用方组件稿不存在：draft-ghost','引用位置不存在：组件稿「卡片」中没有稳定节点 ghost-slot','归组成员组件稿不存在：draft-ghost'])
    await panel(page).getByText(reason,{exact:false}).first().waitFor();
  assert.equal(await panel(page).getByText(/来源页面或状态不存在/).count(),3,'页面/状态失配的复用来源同样标不可用');
  await page.screenshot({path:path.join(evidence,'mismatch-import.png')});
  const after=await record(await save(page,'mismatch-after.html'));
  assert.deepEqual(after,before,'失配导入不修改项目');
  await prototype.getByRole('button',{name:'业务已运行'}).waitFor();
});

test('坏文件、未知格式与超限文件明确拒绝，已载入成果与画布保留',async t=>{
  const {page,prototype}=await openWorkbench(t);
  await loadManualProject(page,prototype);
  await importProposal(page,'valid-mixed.html');await status(page,/已载入建议/);
  await panel(page).getByText(/共 4 条/).waitFor();
  const before=await record(await save(page,'badfile-before.html'));
  const block=json=>'<script id="workbench-proposal" type="application/json">'+json+'</script>';
  const bads=[
    ['no-block.html','<html><body><p>没有任何建议区块</p></body></html>',/建议文件必须包含唯一 workbench-proposal 资料区块/],
    ['two-blocks.html',block('{"proposals":[]}')+block('{"proposals":[]}'),/建议文件必须包含唯一 workbench-proposal 资料区块/],
    ['broken.html',block('{bad json'),/建议 JSON 已损坏/],
    ['unknown-format.html',block('{"format":"workbench-proposal","items":[]}'),/建议文件格式未知：缺少 proposals 列表/],
    ['empty.html',block('{"proposals":[]}'),/建议文件缺少建议条目/],
    ['oversized.html','<!--'+'x'.repeat(4*1024*1024)+'-->',/建议文件过大/]
  ];
  for(const [name,html,message] of bads){
    await importProposal(page,name,Buffer.from(html));await status(page,message);
    await panel(page).getByText(/共 4 条/).waitFor();
    assert.equal(await panel(page).locator('li[data-status="valid"]').count(),4,'坏文件拒绝后旧候选列表保留：'+name);
    await prototype.getByRole('button',{name:'业务已运行'}).waitFor();
  }
  const after=await record(await save(page,'badfile-after.html'));
  assert.deepEqual(after,before,'坏文件拒绝不修改项目');
});

test('尚未载入原型的空白会话中导入建议：来源类条目全部标不可用，工作台保持空白',async t=>{
  const {page}=await openWorkbench(t);
  await importProposal(page,'valid-mixed.html');await status(page,/已载入建议/);
  await panel(page).getByText(/共 4 条/).waitFor();
  await panel(page).getByText(/有效 0/).waitFor();
  assert.equal(await panel(page).locator('li[data-status="unavailable"]').count(),4);
  await panel(page).getByText(/尚未载入原型，无法核对建议来源/).waitFor();
  await panel(page).getByText(/归组成员组件稿不存在/).waitFor();
  await page.getByText('从一个完整原型开始').waitFor();
  assert.equal(await page.getByRole('button',{name:'打开受控示例'}).isVisible(),true);
});

test('画布边界高亮：有效建议按稳定节点集合高亮，失配不高亮，切换页面/状态与 TAB 不残留',async t=>{
  const {page,prototype}=await openWorkbench(t);
  await page.getByRole('button',{name:'打开受控示例'}).click();await status(page,'已载入：受控组件样例');
  await importProposal(page,'controlled-proposals.html');await status(page,/已载入建议/);
  await rightPanel(page).getByText(/共 5 条/).waitFor();
  await rightPanel(page).getByText(/有效 4/).waitFor();
  // cards/default 画面：只有该画面的两条有效组件建议高亮；不可用的复用候选与失配状态不高亮。
  await highlights(page).first().waitFor();
  assert.equal(await highlights(page).count(),2,'cards/default 只高亮当前画面的两条有效建议');
  assert.equal(await page.locator('.proposal-highlight[data-kind="reuse"]').count(),0,'不可用条目不高亮误导');
  // 边界框与稳定节点的包围盒一致（inspect bounds，无缩放无滚动）。
  const box=await page.locator('.proposal-highlight[data-kind="component"]').first().boundingBox();
  const node=await prototype.locator('[data-wb-node="card-a"]').boundingBox();
  for(const key of ['x','y','width','height'])assert.ok(Math.abs(box[key]-node[key])<1.5,'边界框 '+key+' 与节点包围盒一致');
  await page.locator('.proposal-highlight-label').filter({hasText:'小屋卡片'}).waitFor();
  await page.locator('.proposal-highlight-label').filter({hasText:'第二卡片'}).waitFor();
  await page.screenshot({path:path.join(evidence,'highlight-cards.png')});
  // 切换页面：高亮换成统计面板，不残留卡片页边界。
  await page.getByRole('button',{name:'统计 / 默认'}).click();
  await page.locator('.proposal-highlight-label').filter({hasText:'统计面板'}).waitFor();
  assert.equal(await highlights(page).count(),1,'dashboard 只高亮统计面板');
  // 切换状态：卡片详情只高亮详情弹窗。
  await page.getByRole('button',{name:'卡片 / 详情'}).click();
  await page.locator('.proposal-highlight-label').filter({hasText:'详情弹窗'}).waitFor();
  assert.equal(await highlights(page).count(),1,'详情状态只高亮详情弹窗');
  // 组件 TAB 的关系概览画面不残留高亮；回到界面 TAB 高亮恢复。
  await page.getByRole('tab',{name:'组件',exact:true}).click();
  await overviewPanel(page).getByRole('heading',{name:'建议关系概览'}).waitFor();
  assert.equal(await page.locator('.proposal-overlay').count(),0,'关系概览画面不高亮');
  await page.getByRole('tab',{name:'界面',exact:true}).click();
  await page.locator('.proposal-highlight-label').filter({hasText:'详情弹窗'}).waitFor();
  // 跨页面定位预览：统计面板建议把画布定位到 dashboard，复用提取 seam 生成只读预览，模式恢复。
  await rightPanel(page).getByRole('button',{name:'定位并预览组件稿：统计面板'}).click();
  await page.locator('.proposal-preview iframe[title="组件稿：统计面板"]').waitFor();
  await page.frameLocator('.proposal-preview iframe[title="组件稿：统计面板"]').getByText('营地生产').waitFor();
  assert.equal(await page.getByRole('button',{name:'统计 / 默认'}).getAttribute('aria-current'),'true','预览把画布定位到建议来源');
  assert.equal(await page.getByRole('button',{name:'预览',exact:true}).getAttribute('aria-pressed'),'true','预览后模式恢复');
  await page.locator('.proposal-highlight-label').filter({hasText:'统计面板'}).waitFor();
  // 切换到组件 TAB：预览帧不残留到关系概览画面；返回后恢复，可关闭。
  await page.getByRole('tab',{name:'组件',exact:true}).click();
  assert.equal(await page.locator('.proposal-preview').count(),0,'关系概览画面不残留预览帧');
  await page.getByRole('tab',{name:'界面',exact:true}).click();
  await previewPanel(page).getByRole('heading',{name:'建议组件稿预览：统计面板'}).waitFor();
  await previewPanel(page).getByRole('button',{name:'关闭预览'}).click();
  // 清除建议：高亮与候选列表一并清除。
  await page.getByRole('button',{name:'清除建议'}).click();
  assert.equal(await highlights(page).count(),0,'清除建议后高亮消失');
  assert.equal(await rightPanel(page).locator('li').count(),0,'清除建议后候选列表消失');
});

test('组件稿建议复用提取 seam 独立预览：核对内容、缩放、恢复模式、项目不变',async t=>{
  const {page,prototype}=await openWorkbench(t);
  await page.getByLabel('载入项目 HTML').setInputFiles(projectFixture);await status(page,'已载入项目');
  await importProposal(page,'valid-mixed.html');await status(page,/已载入建议/);
  const before=await record(await save(page,'preview-before.html'));
  await rightPanel(page).getByRole('button',{name:'定位并预览组件稿：新卡片'}).click();
  const frame=page.locator('.proposal-preview iframe[title="组件稿：新卡片"]');
  await frame.waitFor();
  // 复用现有提取 seam：预览帧包含原型稳定节点的真实文字，来源与只读提示可见。
  await page.frameLocator('.proposal-preview iframe[title="组件稿：新卡片"]').getByText('原型业务按钮').waitFor();
  await previewPanel(page).getByText(/home \/ default · action/).waitFor();
  await previewPanel(page).getByText(/只读/).waitFor();
  // 预览后工作模式恢复为预览，画布业务仍可交互。
  assert.equal(await page.getByRole('button',{name:'预览',exact:true}).getAttribute('aria-pressed'),'true');
  await prototype.getByRole('button',{name:'原型业务按钮'}).click();
  await prototype.getByRole('button',{name:'业务已运行'}).waitFor();
  // 缩放是查看辅助，不改变组件稿保存内容。
  await previewPanel(page).getByRole('button',{name:'放大组件稿'}).click();
  await previewPanel(page).getByRole('status').filter({hasText:'预览比例 125%'}).waitFor();
  await page.screenshot({path:path.join(evidence,'preview-component.png')});
  // 切换到组件 TAB：预览帧不残留到关系概览画面；返回后恢复并可关闭。
  await page.getByRole('tab',{name:'组件',exact:true}).click();
  assert.equal(await page.locator('.proposal-preview').count(),0,'关系概览画面不残留预览帧');
  await page.getByRole('tab',{name:'界面',exact:true}).click();
  await frame.waitFor();
  await previewPanel(page).getByRole('button',{name:'关闭预览'}).click();
  assert.equal(await previewPanel(page).count(),0,'关闭后预览面板消失');
  // 预览全程不写入项目：保存前后逐字段一致，不产生 confirmed 变化、不生成新组件稿 ID。
  const after=await record(await save(page,'preview-after.html'));
  assert.deepEqual(after,before,'组件稿预览不写入 v1 项目结构');
  assert.equal(after.drafts.length,3,'不生成新组件稿 ID');
  assert.equal(after.mappings.filter(mapping=>mapping.status==='confirmed').length,1,'不产生 confirmed 变化');
});

test('无法保真的组件建议预览明确报错，不降级、不留预览帧、不落盘',async t=>{
  const {page}=await openWorkbench(t);
  await page.getByLabel('载入项目 HTML').setInputFiles(path.join(fixtures,'canvas-project.html'));await status(page,'已载入项目');
  await importProposal(page,'preview-mixed.html');await status(page,/已载入建议/);
  await rightPanel(page).getByText(/共 2 条/).waitFor();
  await rightPanel(page).getByText(/有效 2/).waitFor();
  // 边界高亮与可提取性无关：两条有效建议都按节点集合高亮。
  assert.equal(await highlights(page).count(),2);
  const before=await record(await save(page,'canvas-before.html'));
  // 纯文本节点可保真预览。
  await rightPanel(page).getByRole('button',{name:'定位并预览组件稿：纯文本组件'}).click();
  await page.frameLocator('.proposal-preview iframe[title="组件稿：纯文本组件"]').getByText('纯文本内容').waitFor();
  await previewPanel(page).getByRole('button',{name:'关闭预览'}).click();
  // canvas 节点无法保真：明确报错，不降级成截图，不出现预览帧，模式恢复。
  await rightPanel(page).getByRole('button',{name:'定位并预览组件稿：画布组件'}).click();
  await status(page,/无法保真预览「画布组件」/);
  await status(page,/不支持 canvas/);
  assert.equal(await page.locator('.proposal-preview').count(),0,'失败不留下预览帧');
  assert.equal(await page.getByRole('button',{name:'预览',exact:true}).getAttribute('aria-pressed'),'true','失败后模式恢复');
  const after=await record(await save(page,'canvas-after.html'));
  assert.deepEqual(after,before,'无法保真的预览不写入项目');
});

test('关系概览呈现建议的同组（主体/变体）、嵌套引用方向与复用候选，且与候选列表一致',async t=>{
  const {page}=await openWorkbench(t);
  await page.getByLabel('载入项目 HTML').setInputFiles(projectFixture);await status(page,'已载入项目');
  await importProposal(page,'valid-mixed.html');await status(page,/已载入建议/);
  await page.getByRole('tab',{name:'组件',exact:true}).click();
  await overviewPanel(page).getByRole('heading',{name:'建议关系概览'}).waitFor();
  // 建议组件稿与来源。
  await overviewPanel(page).locator('[data-proposal-section="component"]').getByText('新卡片',{exact:false}).waitFor();
  // 同组：主体/变体角色正确（primaryId 为主体，其余为变体）。
  const group=overviewPanel(page).locator('[data-proposal-section="group"]');
  await group.getByText(/主体：变体/).waitFor();
  await group.getByText(/变体：卡片/).waitFor();
  // 嵌套引用方向正确：使用方 → 被引用组件，不得反转。
  const refs=overviewPanel(page).locator('[data-proposal-section="reference"]');
  await refs.getByText('卡片 → 共享数值',{exact:false}).waitFor();
  await refs.getByText(/位置 own/).waitFor();
  assert.equal(await refs.getByText('共享数值 → 卡片',{exact:false}).count(),0,'嵌套引用方向不得反转');
  // 来源复用以候选呈现。
  const reuse=overviewPanel(page).locator('[data-proposal-section="reuse"]');
  await reuse.getByText('卡片',{exact:false}).waitFor();
  await reuse.getByText(/候选/).waitFor();
  await reuse.getByText(/home \/ default · card/).waitFor();
  // 概览与候选列表同一份数据：右侧列表同步呈现同组/引用/复用。
  await rightPanel(page).getByText('归组：变体、卡片',{exact:false}).waitFor();
  await rightPanel(page).getByText('嵌套引用：卡片 → 共享数值',{exact:false}).waitFor();
  await rightPanel(page).getByText('来源复用：卡片',{exact:false}).waitFor();
  await page.screenshot({path:path.join(evidence,'overview-proposal.png')});
  // 回到界面 TAB：概览隐藏，边界高亮恢复。
  await page.getByRole('tab',{name:'界面',exact:true}).click();
  assert.equal(await overviewPanel(page).count(),0,'界面 TAB 不显示建议关系概览');
  await highlights(page).first().waitFor();
});
