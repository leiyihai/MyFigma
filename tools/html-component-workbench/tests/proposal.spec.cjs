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
async function saveFeedback(page,name){await fs.mkdir(evidence,{recursive:true});const pending=page.waitForEvent('download');await page.getByRole('button',{name:'导出反馈',exact:true}).click();const download=await pending;const file=path.join(evidence,name);await download.saveAs(file);return file;}
async function feedbackRecord(file){const html=await fs.readFile(file,'utf8');const match=html.match(/<script\b[^>]*id="workbench-proposal-feedback"[^>]*>([\s\S]*?)<\/script>/i);assert.ok(match,'反馈文件具有可发现的 machine-readable 反馈区块');return {html,block:match[1],data:JSON.parse(match[1])};}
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

// ---------- #38 逐条与整批接受、原子落地正式记录 ----------
async function loadProject(page,name){await page.getByLabel('载入项目 HTML').setInputFiles(path.join(fixtures,name));await status(page,'已载入项目');}

test('逐条接受组件建议：工作台生成组件稿 ID，复用提取 seam 一次性写入，模式恢复且其余候选不变',async t=>{
  const {page,prototype}=await openWorkbench(t);
  await page.getByLabel('载入项目 HTML').setInputFiles(projectFixture);await status(page,'已载入项目');
  await importProposal(page,'accept-mixed.html');await status(page,/已载入建议/);
  const before=await record(await save(page,'accept-component-before.html'));
  await rightPanel(page).getByRole('button',{name:'接受建议：组件稿：新卡片'}).click();
  await status(page,/已接受 1 条建议/);
  await rightPanel(page).locator('li').filter({hasText:'组件稿：新卡片'}).getByText('已接受',{exact:true}).waitFor();
  // 接受是显式操作，工作台据此写状态；预览模式恢复，画布业务仍可交互。
  assert.equal(await page.getByRole('button',{name:'预览',exact:true}).getAttribute('aria-pressed'),'true','接受后工作模式恢复为预览');
  await prototype.getByRole('button',{name:'原型业务按钮'}).click();
  await prototype.getByRole('button',{name:'业务已运行'}).waitFor();
  const after=await record(await save(page,'accept-component-after.html'));
  assert.equal(after.drafts.length,4,'接受组件建议创建组件稿');
  const added=after.drafts.find(d=>d.name==='新卡片');
  assert.ok(added);
  assert.match(added.id,/^draft-/,'新组件稿 ID 由工作台生成');
  assert.equal(added.source.prototypeId,'manual-kit');
  assert.equal(added.source.pageId,'home');assert.equal(added.source.stateId,'default');
  assert.deepEqual(added.source.nodeIds,['action']);
  assert.equal(added.revision,1);
  assert.match(added.content.html,/原型业务按钮/,'组件稿内容来自真实提取 seam');
  // 只接受一条：组、引用、映射与既有确认状态均不变。
  assert.deepEqual(after.groups,before.groups);
  assert.deepEqual(after.references,before.references);
  assert.deepEqual(after.mappings,before.mappings);
  assert.equal(after.mappings.filter(m=>m.status==='confirmed').length,1,'不接受其他建议不产生新 confirmed');
  assert.equal(await rightPanel(page).getByRole('button',{name:/^接受建议：/}).count(),4,'其余有效建议保持候选');
});

test('逐条接受归组建议：与既有组相交时按现有语义更新该组，不另建重复组',async t=>{
  const {page,prototype}=await openWorkbench(t);
  await loadManualProject(page,prototype);
  await importProposal(page,'accept-mixed.html');await status(page,/已载入建议/);
  await rightPanel(page).getByRole('button',{name:'接受建议：归组：新归组'}).click();
  await status(page,/已接受 1 条建议/);
  const saved=await record(await save(page,'accept-group-after.html'));
  assert.equal(saved.groups.length,1,'与既有组相交时更新而不是新建重复组');
  const group=saved.groups[0];
  assert.equal(group.id,'group-card','沿用既有组 ID');
  assert.equal(group.name,'新归组');
  assert.equal(group.primaryId,'draft-card');
  assert.deepEqual(group.memberIds,['draft-card','draft-shared']);
  assert.equal(saved.references.length,1,'归组不影响嵌套引用');
  assert.equal(saved.mappings.filter(m=>m.status==='confirmed').length,1,'归组不产生 confirmed');
});

test('逐条接受复用建议：接受的复用映射由工作台写 confirmed，未处理项保持候选',async t=>{
  const {page,prototype}=await openWorkbench(t);
  await loadManualProject(page,prototype);
  await importProposal(page,'accept-mixed.html');await status(page,/已载入建议/);
  const before=await record(await save(page,'accept-reuse-before.html'));
  assert.equal(before.mappings.find(m=>m.id==='mapping-candidate').status,'candidate');
  await rightPanel(page).getByRole('button',{name:'接受建议：来源复用：共享数值'}).click();
  await status(page,/已接受 1 条建议/);
  const after=await record(await save(page,'accept-reuse-after.html'));
  assert.equal(after.mappings.length,3,'逐条接受不新增其他映射');
  const confirmed=after.mappings.find(m=>m.id==='mapping-candidate');
  assert.equal(confirmed.status,'confirmed','接受的复用映射由工作台写 confirmed');
  assert.equal(confirmed.reviewId,null);
  assert.equal(after.mappings.find(m=>m.id==='mapping-excluded').status,'excluded','未处理的排除项不受影响');
  assert.equal(after.mappings.find(m=>m.id==='mapping-confirmed').status,'confirmed');
  assert.equal(await rightPanel(page).getByRole('button',{name:/^接受建议：/}).count(),4,'未处理项保持候选，可继续接受');
});

test('逐条接受嵌套引用建议：经 reference:create guard 落地共享结构，不绕过保护',async t=>{
  const {page,prototype}=await openWorkbench(t);
  await loadManualProject(page,prototype);
  await importProposal(page,'accept-mixed.html');await status(page,/已载入建议/);
  await rightPanel(page).getByRole('button',{name:'接受建议：嵌套引用：卡片 → 共享数值'}).click();
  await status(page,/已接受 1 条建议/);
  const saved=await record(await save(page,'accept-reference-after.html'));
  assert.equal(saved.references.length,2);
  const ref=saved.references.find(r=>r.id!=='ref-amount');
  assert.match(ref.id,/^ref-/,'引用 ID 由工作台生成');
  assert.equal(ref.ownerDraftId,'draft-card');
  assert.equal(ref.targetDraftId,'draft-shared');
  assert.equal(ref.slotNodeId,'own');
  assert.deepEqual(ref.overrides,[]);
  assert.equal(ref.targetRevision,1);
  const card=saved.drafts.find(d=>d.id==='draft-card');
  assert.equal((card.content.html.match(/data-wb-ref-root/g)||[]).length,2,'共享结构真实嵌入使用方');
  assert.equal(card.revision,2,'嵌入后使用方修订推进');
  assert.equal(saved.references.find(r=>r.id==='ref-amount').targetRevision,1,'既有引用保持原修订');
});

test('整批接受四类建议：一次操作落地组件稿、组件组、嵌套引用与确认映射',async t=>{
  const {page}=await openWorkbench(t);
  await loadProject(page,'accept-fresh-project.html');
  await importProposal(page,'accept-fresh.html');await status(page,/已载入建议/);
  await rightPanel(page).getByRole('button',{name:'整批接受',exact:true}).click();
  await status(page,/已接受 4 条建议/);
  const saved=await record(await save(page,'accept-batch-fresh.html'));
  // 组件稿：工作台生成 ID，内容来自提取 seam。
  assert.equal(saved.drafts.length,3);
  const added=saved.drafts.find(d=>d.name==='新卡片');
  assert.match(added.id,/^draft-/);
  assert.match(added.content.html,/原型业务按钮/);
  // 组件组：新建正式记录，ID 由工作台生成。
  assert.equal(saved.groups.length,1);
  const group=saved.groups[0];
  assert.match(group.id,/^group-/,'组件组 ID 由工作台生成');
  assert.equal(group.name,'新组');assert.equal(group.primaryId,'draft-alpha');
  assert.deepEqual(group.memberIds,['draft-alpha','draft-beta']);
  // 嵌套引用：共享结构嵌入。
  assert.equal(saved.references.length,1);
  const ref=saved.references[0];
  assert.equal(ref.ownerDraftId,'draft-alpha');assert.equal(ref.targetDraftId,'draft-beta');
  assert.equal(ref.slotNodeId,'alpha-slot');
  const alpha=saved.drafts.find(d=>d.id==='draft-alpha');
  assert.equal((alpha.content.html.match(/data-wb-ref-root/g)||[]).length,1);
  // 复用映射：confirmed 由工作台在接受时写入。
  assert.equal(saved.mappings.length,1);
  const mapping=saved.mappings[0];
  assert.match(mapping.id,/^mapping-/);
  assert.equal(mapping.draftId,'draft-alpha');
  assert.deepEqual(mapping.source.nodeIds,['card']);
  assert.equal(mapping.status,'confirmed');
  assert.equal(mapping.reviewId,null);
  // 列表全部标已接受。
  assert.equal(await rightPanel(page).locator('li[data-disposition="accepted"]').count(),4);
});

test('任一项失败整批不落地：循环引用被 guard 拒绝，先前批次成果保持不变',async t=>{
  const {page,prototype}=await openWorkbench(t);
  await loadManualProject(page,prototype);
  await importProposal(page,'accept-mixed.html');await status(page,/已载入建议/);
  // 先落地一个批次，作为“已落地的先前批次”。
  await rightPanel(page).getByRole('button',{name:'接受建议：组件稿：新卡片'}).click();
  await status(page,/已接受 1 条建议/);
  const first=await record(await save(page,'accept-failed-batch-first.html'));
  assert.equal(first.drafts.length,4);
  // 载入含循环引用的建议并整批接受：guard 拒绝 → 整批不落地。
  await importProposal(page,'accept-cycle.html');await status(page,/已载入建议/);
  await rightPanel(page).getByRole('button',{name:'整批接受',exact:true}).click();
  await status(page,/整批接受失败/);
  await status(page,/循环/);
  const after=await record(await save(page,'accept-failed-batch-after.html'));
  assert.deepEqual(after,first,'失败批次整批不落地，先前批次成果不变');
  assert.equal(await rightPanel(page).locator('li[data-status="valid"]').count(),3,'失败条目保持候选');
});

test('建立引用先展示影响：取消影响确认则整批不落地，确认后整批落地并同步既有使用方',async t=>{
  const {page}=await openWorkbench(t);
  await loadProject(page,'accept-chain-project.html');
  await importProposal(page,'accept-chain-proposals.html');await status(page,/已载入建议/);
  const before=await record(await save(page,'accept-chain-before.html'));
  // 取消影响确认：整批（含组件稿建议）不落地。
  await rightPanel(page).getByRole('button',{name:'整批接受',exact:true}).click();
  await page.getByRole('heading',{name:'建立引用影响'}).waitFor();
  await page.getByText(/1 个使用方的共享结构将同步/).waitFor();
  await page.getByText('外层 · 位置 outer-slot · 覆盖：无',{exact:true}).waitFor();
  await page.getByRole('button',{name:'取消建立',exact:true}).click();
  await status(page,/整批接受失败/);
  const cancelled=await record(await save(page,'accept-chain-cancelled.html'));
  assert.deepEqual(cancelled,before,'取消影响确认后整批不落地，组件稿与引用均未写入');
  // 再次接受并确认影响：整批落地，既有使用方同步。
  await rightPanel(page).getByRole('button',{name:'整批接受',exact:true}).click();
  await page.getByRole('heading',{name:'建立引用影响'}).waitFor();
  await page.getByRole('button',{name:'确认建立并同步',exact:true}).click();
  await status(page,/已接受 2 条建议/);
  const saved=await record(await save(page,'accept-chain-committed.html'));
  assert.equal(saved.drafts.length,4);
  assert.equal(saved.references.length,2);
  const newRef=saved.references.find(r=>r.ownerDraftId==='draft-shell'&&r.targetDraftId==='draft-inner');
  assert.ok(newRef);assert.match(newRef.id,/^ref-/);
  const outer=saved.drafts.find(d=>d.id==='draft-outer');
  assert.equal((outer.content.html.match(/data-wb-ref-root/g)||[]).length,2,'既有使用方同步间接引用结构');
  assert.equal(outer.revision,2,'既有使用方修订推进');
  const shell=saved.drafts.find(d=>d.id==='draft-shell');
  const shellRef=saved.references.find(r=>r.id==='ref-outer-shell');
  assert.equal(shellRef.targetRevision,shell.revision,'同步后引用目标修订更新');
});

test('已有有效确认映射不被建议覆盖：冲突建议明确拒绝且整批不落地',async t=>{
  const {page,prototype}=await openWorkbench(t);
  await loadManualProject(page,prototype);
  await importProposal(page,'accept-conflict.html');await status(page,/已载入建议/);
  const before=await record(await save(page,'accept-conflict-before.html'));
  await rightPanel(page).getByRole('button',{name:'整批接受',exact:true}).click();
  await status(page,/整批接受失败/);
  await status(page,/有效确认映射/);
  await status(page,/不被建议覆盖/);
  const after=await record(await save(page,'accept-conflict-after.html'));
  assert.deepEqual(after,before,'冲突建议整批不落地');
  const mapping=after.mappings.find(m=>m.id==='mapping-confirmed');
  assert.equal(mapping.status,'confirmed','有效映射保持确认状态');
  assert.deepEqual(mapping.source.nodeIds,['card'],'有效映射来源不被改写');
  // 冲突项保持候选，仍可排除纠偏。
  assert.equal(await rightPanel(page).getByRole('button',{name:'排除建议：来源复用：卡片'}).count(),1);
});

test('勾选批量接受与排除：排除项标 excluded，未处理保持候选，confirmed 不在接受前写入',async t=>{
  const {page,prototype}=await openWorkbench(t);
  await loadManualProject(page,prototype);
  await importProposal(page,'accept-mixed.html');await status(page,/已载入建议/);
  const before=await record(await save(page,'accept-select-before.html'));
  // 勾选复用与组件两条 → 排除所选：只标记建议层。
  await rightPanel(page).getByLabel('选择建议：来源复用：共享数值').check();
  await rightPanel(page).getByLabel('选择建议：组件稿：新卡片').check();
  await rightPanel(page).getByRole('button',{name:'排除所选',exact:true}).click();
  await status(page,/已排除 2 条建议/);
  const excluded=await record(await save(page,'accept-select-excluded.html'));
  assert.deepEqual(excluded,before,'排除只标记建议层，不写入项目');
  assert.equal(excluded.mappings.find(m=>m.id==='mapping-candidate').status,'candidate','排除不写 confirmed');
  // 勾选引用与归组 → 接受所选：只落地这两条。
  await rightPanel(page).getByLabel('选择建议：嵌套引用：卡片 → 共享数值').check();
  await rightPanel(page).getByLabel('选择建议：归组：新归组').check();
  await rightPanel(page).getByRole('button',{name:'接受所选',exact:true}).click();
  await status(page,/已接受 2 条建议/);
  const accepted=await record(await save(page,'accept-select-accepted.html'));
  assert.equal(accepted.references.length,2,'接受所选落地嵌套引用');
  assert.equal(accepted.groups[0].name,'新归组','接受所选落地归组');
  assert.equal(accepted.mappings.filter(m=>m.status==='confirmed').length,1,'排除与未处理的复用不产生 confirmed');
  assert.equal(accepted.mappings.find(m=>m.id==='mapping-candidate').status,'candidate','未接受项保持候选');
  assert.equal(accepted.mappings.find(m=>m.id==='mapping-excluded').status,'excluded');
  assert.equal(await rightPanel(page).locator('li[data-disposition="excluded"]').count(),2);
  assert.equal(await rightPanel(page).locator('li[data-disposition="accepted"]').count(),2);
  assert.equal(await rightPanel(page).locator('li[data-disposition="pending"]').count(),1,'未处理项保持候选');
});

test('无法保真的组件建议接受明确失败，整批不落地、不留下半提交',async t=>{
  const {page}=await openWorkbench(t);
  await loadProject(page,'canvas-project.html');
  await importProposal(page,'preview-mixed.html');await status(page,/已载入建议/);
  const before=await record(await save(page,'accept-canvas-before.html'));
  await rightPanel(page).getByRole('button',{name:'接受建议：组件稿：画布组件'}).click();
  await status(page,/整批接受失败/);
  await status(page,/不支持 canvas/);
  const after=await record(await save(page,'accept-canvas-after.html'));
  assert.deepEqual(after,before,'无法保真的接受不落地');
  assert.equal(await rightPanel(page).getByRole('button',{name:'接受建议：组件稿：纯文本组件'}).count(),1,'可保真条目不受失败条目连坐，保持候选');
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

// ---------- #39 排除/未接受建议的反馈导出 ----------

test('反馈导出：排除与未接受建议的组件/来源/理由与定位信息齐全，导出不改变项目与建议层',async t=>{
  const {page,prototype}=await openWorkbench(t);
  await loadManualProject(page,prototype);
  await importProposal(page,'accept-mixed.html');await status(page,/已载入建议/);
  await rightPanel(page).getByText(/共 5 条/).waitFor();
  const before=await record(await save(page,'feedback-before.html'));
  // 逐条排除两条建议。
  await rightPanel(page).getByRole('button',{name:'排除建议：组件稿：新卡片'}).click();
  await status(page,/已排除 1 条建议/);
  await rightPanel(page).getByRole('button',{name:'排除建议：归组：新归组'}).click();
  await status(page,/已排除 1 条建议/);
  await rightPanel(page).locator('li[data-disposition="excluded"]').nth(1).waitFor();
  // 排除后仍可定位：组件稿可定位并预览，复用可定位来源。
  assert.equal(await rightPanel(page).getByRole('button',{name:'定位并预览组件稿：新卡片'}).count(),1,'被排除的组件建议仍可定位');
  await rightPanel(page).getByRole('button',{name:'定位来源：共享数值'}).click();
  await status(page,/已定位建议来源/);
  // 导出反馈：排除 2 条 + 未接受 3 条全部导出。
  const file=await saveFeedback(page,'feedback-mixed.html');
  await status(page,/已导出反馈：排除 2 条 · 未接受 3 条/);
  const {html,data}=await feedbackRecord(file);
  assert.equal(data.format,'workbench-proposal-feedback');
  assert.equal(data.version,1);
  assert.deepEqual(data.project,{id:'manual-project',name:'人工关系样例 </ScRiPt-not-a-tag> & 引号 "'});
  assert.deepEqual(data.prototype,{id:'manual-kit',contentVersion:'1'},'反馈含原型身份与内容版本的定位信息');
  assert.equal(data.sourceFileName,'accept-mixed.html');
  assert.equal(data.items.length,5,'排除 2 条 + 未接受 3 条全部导出');
  const keyOf=item=>item.kind+'|'+(item.name||item.group?.name||item.reference?.ownerDraftId||item.reuse?.draftId);
  const items=new Map(data.items.map(item=>[keyOf(item),item]));
  const component=items.get('component|新卡片');
  assert.equal(component.disposition,'excluded');
  assert.deepEqual(component.source,{prototypeId:'manual-kit',pageId:'home',stateId:'default',nodeIds:['action']},'组件建议含来源定位信息');
  assert.equal(component.reason,'营地操作入口，适合独立换皮');
  const group=items.get('group|新归组');
  assert.equal(group.disposition,'excluded');
  assert.deepEqual(group.group,{name:'新归组',primaryId:'draft-card',memberIds:['draft-card','draft-shared']});
  assert.equal(group.reason,'卡片与共享数值归为一组');
  const reference=items.get('reference|draft-card');
  assert.equal(reference.disposition,'pending');
  assert.deepEqual(reference.reference,{ownerDraftId:'draft-card',targetDraftId:'draft-shared',slotNodeId:'own'});
  assert.equal(reference.reason,'卡片内嵌共享数值，复用显式结构');
  const reuse=items.get('reuse|draft-shared');
  assert.equal(reuse.disposition,'pending');
  assert.deepEqual(reuse.reuse,{draftId:'draft-shared',source:{prototypeId:'manual-kit',pageId:'home',stateId:'default',nodeIds:['amount']}});
  // 反馈文件与项目/建议文件格式分离：只有反馈区块。
  assert.equal((html.match(/<script\b[^>]*id="workbench-project"[^>]*>/gi)||[]).length,0,'反馈文件不含项目区块');
  assert.equal((html.match(/<script\b[^>]*id="workbench-proposal"[^>]*>/gi)||[]).length,0,'反馈文件不含建议区块');
  // 导出不改变项目与建议层：项目逐字段一致，候选列表与处置状态不变。
  const after=await record(await save(page,'feedback-after.html'));
  assert.deepEqual(after,before,'导出反馈不写入 v1 项目结构');
  assert.equal(await rightPanel(page).locator('li').count(),5);
  assert.equal(await rightPanel(page).locator('li[data-disposition="excluded"]').count(),2);
  assert.equal(await rightPanel(page).locator('li[data-disposition="pending"]').count(),3);
  // 再次导出内容一致（只读快照，无时间戳等漂移字段）。
  const again=await feedbackRecord(await saveFeedback(page,'feedback-mixed-again.html'));
  assert.deepEqual(again.data,data,'再次导出内容一致');
  await prototype.getByRole('button',{name:'业务已运行'}).waitFor();
});

test('反馈导出：惰性转义 <、格式与项目/建议严格分离，互不污染',async t=>{
  const {page,prototype}=await openWorkbench(t);
  await loadManualProject(page,prototype);
  await importProposal(page,'valid-mixed.html');await status(page,/已载入建议/);
  await rightPanel(page).getByText(/共 4 条/).waitFor();
  const {html,block,data}=await feedbackRecord(await saveFeedback(page,'feedback-escaped.html'));
  // 惰性转义：反馈 JSON 区块内不出现裸 <，解析后还原为原文。
  assert.equal(block.includes('<'),false,'反馈 JSON 区块内的 < 全部转义为 \\u003c');
  assert.ok(block.includes('\\u003c'),'反馈 JSON 区块存在惰性转义序列');
  assert.equal(data.items[0].reason,'营地操作入口，适合独立换皮。含 </script> 的转义说明','惰性转义解析后还原原文');
  assert.equal(data.items.length,4,'未排除时全部候选以未接受导出');
  assert.equal(data.items.every(item=>item.disposition==='pending'),true);
  // 格式分离：反馈文件不含项目/建议区块。
  assert.equal((html.match(/<script\b[^>]*id="workbench-project"[^>]*>/gi)||[]).length,0);
  assert.equal((html.match(/<script\b[^>]*id="workbench-proposal"[^>]*>/gi)||[]).length,0);
  // 把反馈文件当作建议导入被明确拒绝，已载入候选列表保留（导入与导出互不污染）。
  await importProposal(page,'feedback-escaped.html',Buffer.from(html));
  await status(page,'建议文件必须包含唯一 workbench-proposal 资料区块');
  await rightPanel(page).getByText(/共 4 条/).waitFor();
  // 保存的项目仍是合法 v1：不夹带建议/反馈区块，重新载入通过既有完整校验。
  const savedFile=await save(page,'feedback-project-clean.html');
  const savedHtml=await fs.readFile(savedFile,'utf8');
  assert.equal((savedHtml.match(/<script\b[^>]*id="workbench-proposal"[^>]*>/gi)||[]).length,0,'保存的项目不夹带建议区块');
  assert.equal((savedHtml.match(/<script\b[^>]*id="workbench-proposal-feedback"[^>]*>/gi)||[]).length,0,'保存的项目不夹带反馈区块');
  assert.equal((savedHtml.match(/<script\b[^>]*id="workbench-project"[^>]*>/gi)||[]).length,1,'保存的项目只有一个项目区块');
  await page.getByLabel('载入项目 HTML').setInputFiles(savedFile);await status(page,'已载入项目');
});

test('反馈导出按钮状态：未载入建议无导出入口，全部接受后禁用，清除建议后入口消失',async t=>{
  const {page}=await openWorkbench(t);
  assert.equal(await page.getByRole('button',{name:'导出反馈'}).count(),0,'未载入建议时不显示导出反馈入口');
  await page.getByLabel('载入项目 HTML').setInputFiles(path.join(fixtures,'accept-fresh-project.html'));await status(page,'已载入项目');
  await importProposal(page,'accept-fresh.html');await status(page,/已载入建议/);
  assert.equal(await rightPanel(page).getByRole('button',{name:'导出反馈'}).isEnabled(),true,'有未接受建议时可导出反馈');
  await rightPanel(page).getByRole('button',{name:'整批接受',exact:true}).click();
  await status(page,/已接受 4 条建议/);
  assert.equal(await rightPanel(page).getByRole('button',{name:'导出反馈'}).isDisabled(),true,'全部接受后没有可导出的排除/未接受条目');
  assert.equal(await rightPanel(page).locator('li[data-disposition="pending"]').count(),0);
  await page.getByRole('button',{name:'清除建议'}).click();
  assert.equal(await page.getByRole('button',{name:'导出反馈'}).count(),0,'清除建议后导出入口消失');
});

test('反馈导出包含不可用与非法条目及各自原因与定位信息，但这些条目仍不能接受',async t=>{
  const {page,prototype}=await openWorkbench(t);
  await loadManualProject(page,prototype);
  // 失配建议：1 条有效 + 9 条不可用。
  await importProposal(page,'mismatch.html');await status(page,/已载入建议/);
  await rightPanel(page).getByText(/共 10 条/).waitFor();
  // 接受只对有效条目开放：不可用条目没有接受入口。
  assert.equal(await rightPanel(page).getByRole('button',{name:/^接受建议：/}).count(),1,'只有有效条目可接受');
  const mismatch=await feedbackRecord(await saveFeedback(page,'feedback-mismatch.html'));
  await status(page,/已导出反馈：排除 0 条 · 未接受 1 条 · 不可用 9 条/);
  assert.equal(mismatch.data.items.length,10,'不可用条目与有效条目一并导出');
  const unavailable=mismatch.data.items.filter(item=>item.status==='unavailable');
  assert.equal(unavailable.length,9);
  assert.equal(unavailable.every(item=>item.disposition==='unavailable'),true,'不可用条目 disposition 标注为 unavailable');
  for(const reason of ['来源原型 ID 不匹配：当前原型为 manual-kit','来源页面或状态不存在：missing-page / default','来源页面或状态不存在：home / missing-state','来源稳定节点缺失：ghost-node','复用组件稿不存在：draft-ghost','引用使用方组件稿不存在：draft-ghost','引用位置不存在：组件稿「卡片」中没有稳定节点 ghost-slot','归组成员组件稿不存在：draft-ghost'])
    assert.ok(unavailable.some(item=>item.issue===reason),'不可用原因进入反馈：'+reason);
  // 定位信息：失配条目原始 source 原样带出，供 AI 重拆。
  const wrongProto=unavailable.find(item=>item.name==='错误原型');
  assert.deepEqual(wrongProto.source,{prototypeId:'other-kit',pageId:'home',stateId:'default',nodeIds:['card']},'不可用条目含来源定位信息');
  const pending=mismatch.data.items.filter(item=>item.status==='valid');
  assert.equal(pending.length,1,'有效未接受条目以 pending 导出');
  assert.equal(pending[0].disposition,'pending');
  // 非法建议：1 条有效 + 13 条非法。
  await importProposal(page,'invalid-mixed.html');await status(page,/已载入建议/);
  await rightPanel(page).getByText(/共 14 条/).waitFor();
  assert.equal(await rightPanel(page).getByRole('button',{name:/^接受建议：/}).count(),1,'非法条目同样不可接受');
  const invalid=await feedbackRecord(await saveFeedback(page,'feedback-invalid.html'));
  await status(page,/已导出反馈：排除 0 条 · 未接受 1 条 · 非法 13 条/);
  assert.equal(invalid.data.items.length,14,'非法条目与有效条目一并导出');
  const invalidItems=invalid.data.items.filter(item=>item.status==='invalid');
  assert.equal(invalidItems.length,13);
  assert.equal(invalidItems.every(item=>item.disposition==='invalid'),true,'非法条目 disposition 标注为 invalid');
  for(const reason of ['未知建议类型：section','组件稿名称无效','理由（reason）缺失或无效','引用信息（reference）无效','引用不能指向自身','归组信息（group）无效','建议包含不安全的资料键','建议条目必须是对象'])
    assert.ok(invalidItems.some(item=>item.issue===reason),'非法原因进入反馈：'+reason);
  // 导出只读：不改变项目与画布，业务仍可交互。
  await prototype.getByRole('button',{name:'业务已运行'}).waitFor();
});

test('整项目快照回滚：影响确认期间并发载入项目后取消，恢复批次前整份项目快照',async t=>{
  const {page}=await openWorkbench(t);
  await loadProject(page,'accept-chain-project.html');
  await importProposal(page,'accept-chain-proposals.html');await status(page,/已载入建议/);
  const before=await record(await save(page,'accept-rollback-before.html'));
  // 整批接受：引用落地需先确认影响；对话框打开期间并发载入另一项目。
  await rightPanel(page).getByRole('button',{name:'整批接受',exact:true}).click();
  await page.getByRole('heading',{name:'建立引用影响'}).waitFor();
  await page.getByLabel('载入项目 HTML').setInputFiles(path.join(fixtures,'accept-fresh-project.html'));
  await status(page,/已载入项目：接受落地空项目/);
  // 取消影响确认：本批失败并整份恢复批次前快照，不残留并发载入的项目身份/名称/原型/workspace。
  await page.getByRole('button',{name:'取消建立',exact:true}).click();
  await status(page,/整批接受失败/);
  const after=await record(await save(page,'accept-rollback-after.html'));
  assert.deepEqual(after,before,'失败批次恢复批次前整份项目快照（含五数组之外的字段）');
  assert.equal(after.id,'accept-chain-project','回滚不残留并发载入的项目身份');
  assert.equal(after.name,'接受引用链项目','回滚不残留并发载入的项目名称');
  assert.equal(after.drafts.length,before.drafts.length,'非引用变更（新组件稿）同样被回滚');
});
