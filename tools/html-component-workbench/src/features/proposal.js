/*
 * ProposalFile Module (#36 导入 + #37 预览)：导入 AI 拆分建议并叠加在项目上只读预览。
 * AI readers: the unique script#workbench-proposal[type="application/json"] block holds
 * candidate intents {proposals:[...]}. Each proposal carries boundary + relations + reason;
 * kind ∈ component|group|reference|reuse, source uses stable data-wb-node IDs. AI never
 * fills new draft/group/reference/mapping IDs and never writes confirmed; import only
 * validates per item and shows a candidate list. Candidate state lives in this module's
 * memory (the proposal layer), never in the v1 project: import/preview never call
 * updateProject/replaceProject/runCommand/registerGuard and never register bridge commands.
 * #37 preview is read-only too: boundary highlights come from stable node IDs plus bounds
 * of the host inspect command (no coordinates are written into proposal files, no DOM
 * paths are used); component proposals are previewed through the existing extraction seam
 * (host.request('extract')) with temporary navigate/setMode and restored mode, and the
 * proposal relations overview renders suggested groups/references/reuse candidates from
 * the same candidate data. Unfaithful content raises a clear error, never a fallback
 * screenshot. Lazy JSON escaping follows the project-file rule (\u003c); file size limit
 * 4 MB; structural errors mark the item 非法, source/draft mismatches against the current
 * prototype/project mark it 不可用, everything else is 有效.
 */
(() => {
  'use strict';
  const MAX_FILE_BYTES=4*1024*1024;
  const KINDS=['component','group','reference','reuse'];
  const KIND_LABELS={component:'组件稿',group:'归组',reference:'嵌套引用',reuse:'来源复用',unknown:'未知'};
  const STATUS_LABELS={valid:'有效',unavailable:'不可用',invalid:'非法'};
  const PALETTE=['#d64545','#2e6fd8','#2f9e44','#b04fd8','#c9822e','#0f8a8a'];
  let ctx=null,loaded=null;
  let preview=null;                                  // {index,name,scale,snapshot,sourceLabel}
  let highlightBoxes=[];                              // [{index,kind,name,bounds}] 当前画面的边界数据
  let highlightSignature='';                          // 页面/状态/目标节点集合签名，避免重复 inspect
  let highlightToken=0;
  let highlightFailures=0;                            // inspect 连续失败计数（并行负载下超时重试）
  let incompleteHighlights=new Set();                 // 有效但当前画面无法定位边界的条目序号
  let styleObserver=null;
  const el=WorkbenchCommon.element;
  const fail=message=>{throw Error(message);};
  const isText=value=>typeof value==='string'&&value.trim()!=='';
  const requireText=(value,label,max=20000)=>{if(!isText(value)||value.length>max)fail(label+'无效');return value;};
  function safeKeys(value,depth=0){
    if(depth>70)fail('建议资料嵌套过深');
    if(value&&typeof value==='object')for(const key of Object.keys(value)){
      if(key==='__proto__'||key==='constructor')fail('建议包含不安全的资料键');
      safeKeys(value[key],depth+1);
    }
  }
  function readProposal(html){
    if(typeof html!=='string')fail('建议文件内容无效');
    const bytes=typeof Blob==='function'?new Blob([html]).size:html.length;
    if(bytes>MAX_FILE_BYTES)fail('建议文件过大（上限 4 MB）');
    const doc=new DOMParser().parseFromString(html,'text/html');
    const records=doc.querySelectorAll('script#workbench-proposal[type="application/json"]');
    if(records.length!==1)fail('建议文件必须包含唯一 workbench-proposal 资料区块');
    let data;try{data=JSON.parse(records[0].textContent);}catch{fail('建议 JSON 已损坏');}
    // 顶层不安全键检查；proposals 内的键由逐条校验负责，避免整批连坐。
    if(data&&typeof data==='object')for(const key of Object.keys(data))if(key==='__proto__'||key==='constructor')fail('建议包含不安全的资料键');
    if(!data||typeof data!=='object'||Array.isArray(data)||!Array.isArray(data.proposals))fail('建议文件格式未知：缺少 proposals 列表');
    if(!data.proposals.length)fail('建议文件缺少建议条目');
    if(data.proposals.length>10000)fail('建议条目过多');
    return data.proposals;
  }
  function nodeIds(html){
    const doc=new DOMParser().parseFromString(html,'text/html');
    const result=new Set();
    for(const node of doc.querySelectorAll('[data-wb-node]'))result.add(node.getAttribute('data-wb-node'));
    return result;
  }
  function structural(item){
    if(!item||typeof item!=='object'||Array.isArray(item))fail('建议条目必须是对象');
    safeKeys(item);
    if(!KINDS.includes(item.kind))fail('未知建议类型：'+(typeof item.kind==='string'?item.kind:JSON.stringify(item.kind)));
    if(!isText(item.reason)||item.reason.length>4000)fail('理由（reason）缺失或无效');
    if(item.kind==='component'){
      requireText(item.name,'组件稿名称');
      if(!item.source||typeof item.source!=='object')fail('来源（source）无效');
      requireText(item.source.prototypeId,'来源原型 ID');requireText(item.source.pageId,'来源页面');requireText(item.source.stateId,'来源状态');
      if(!Array.isArray(item.source.nodeIds)||!item.source.nodeIds.length||item.source.nodeIds.length>10000||new Set(item.source.nodeIds).size!==item.source.nodeIds.length)fail('来源稳定节点无效');
      for(const id of item.source.nodeIds)requireText(id,'来源节点 ID');
    }else if(item.kind==='group'){
      const group=item.group;
      if(!group||typeof group!=='object')fail('归组信息（group）无效');
      if(group.id!==undefined&&!isText(group.id))fail('归组 ID 无效');
      if(group.name!==undefined&&(typeof group.name!=='string'||!group.name.trim()||group.name.length>20000))fail('归组名称无效');
      if(!Array.isArray(group.memberIds)||!group.memberIds.length||group.memberIds.length>10000||new Set(group.memberIds).size!==group.memberIds.length)fail('归组成员无效');
      for(const id of group.memberIds)requireText(id,'归组成员 ID');
      if(group.primaryId!==undefined){requireText(group.primaryId,'归组主体 ID');if(!group.memberIds.includes(group.primaryId))fail('归组主体不在成员列表中');}
    }else if(item.kind==='reference'){
      const reference=item.reference;
      if(!reference||typeof reference!=='object')fail('引用信息（reference）无效');
      requireText(reference.ownerDraftId,'引用使用方组件稿');requireText(reference.targetDraftId,'引用目标组件稿');requireText(reference.slotNodeId,'引用位置');
      if(reference.ownerDraftId===reference.targetDraftId)fail('引用不能指向自身');
    }else{
      const reuse=item.reuse;
      if(!reuse||typeof reuse!=='object')fail('复用信息（reuse）无效');
      requireText(reuse.draftId,'复用组件稿');
      if(!reuse.source||typeof reuse.source!=='object')fail('复用来源（source）无效');
      requireText(reuse.source.prototypeId,'复用来源原型 ID');requireText(reuse.source.pageId,'复用来源页面');requireText(reuse.source.stateId,'复用来源状态');
      if(!Array.isArray(reuse.source.nodeIds)||!reuse.source.nodeIds.length||reuse.source.nodeIds.length>10000||new Set(reuse.source.nodeIds).size!==reuse.source.nodeIds.length)fail('复用来源稳定节点无效');
      for(const id of reuse.source.nodeIds)requireText(id,'复用来源节点 ID');
    }
  }
  // 结构合法后核对与当前原型/项目的适用性；失配返回原因（不可用），否则返回 null。
  function applicability(item,env){
    const {drafts,prototypeNodes,draftNodes}=env;
    const checkSource=source=>{
      if(!env.prototype)return '尚未载入原型，无法核对建议来源';
      if(env.prototype.manifest.id!==source.prototypeId)return '来源原型 ID 不匹配：当前原型为 '+env.prototype.manifest.id;
      const page=env.prototype.manifest.pages.find(item=>item.id===source.pageId);
      if(!page?.states.some(state=>state.id===source.stateId))return '来源页面或状态不存在：'+source.pageId+' / '+source.stateId;
      const missing=source.nodeIds.filter(id=>!prototypeNodes.has(id));
      if(missing.length)return '来源稳定节点缺失：'+missing.join('、');
      return null;
    };
    if(item.kind==='component')return checkSource(item.source);
    if(item.kind==='reuse'){
      if(!drafts.has(item.reuse.draftId))return '复用组件稿不存在：'+item.reuse.draftId;
      return checkSource(item.reuse.source);
    }
    if(item.kind==='group'){
      const missing=item.group.memberIds.filter(id=>!drafts.has(id));
      if(missing.length)return '归组成员组件稿不存在：'+missing.join('、');
      return null;
    }
    const reference=item.reference;
    if(!drafts.has(reference.ownerDraftId))return '引用使用方组件稿不存在：'+reference.ownerDraftId;
    if(!drafts.has(reference.targetDraftId))return '引用目标组件稿不存在：'+reference.targetDraftId;
    const owner=drafts.get(reference.ownerDraftId);
    if(!draftNodes.get(reference.ownerDraftId).has(reference.slotNodeId))return '引用位置不存在：组件稿「'+owner.name+'」中没有稳定节点 '+reference.slotNodeId;
    return null;
  }
  function summarize(item,drafts){
    const name=id=>id?drafts.get(id)?.name||id:'未知';
    if(item.kind==='component')return item.name;
    if(item.kind==='group')return item.group?.name||item.group?.memberIds?.map(name).join('、')||'归组';
    if(item.kind==='reference')return name(item.reference?.ownerDraftId)+' → '+name(item.reference?.targetDraftId);
    if(item.kind==='reuse')return name(item.reuse?.draftId);
    return '未知条目';
  }
  // 建议条目统一的来源（component.source / reuse.source）。
  const sourceOf=item=>item.kind==='component'?item.data?.source:item.kind==='reuse'?item.data?.reuse?.source:null;
  function importProposals(items,fileName){
    const project=ctx.getProject();
    const drafts=new Map(project.drafts.map(draft=>[draft.id,draft]));
    const draftNodes=new Map();for(const draft of project.drafts)draftNodes.set(draft.id,nodeIds(draft.content.html));
    const env={drafts,prototypeNodes:project.prototype?nodeIds(project.prototype.html):null,prototype:project.prototype,draftNodes};
    const proposals=items.map(item=>{
      try{structural(item);}catch(error){
        return {kind:KINDS.includes(item?.kind)?item.kind:'unknown',summary:summarize(item||{},drafts),reason:typeof item?.reason==='string'?item.reason:null,status:'invalid',issue:error.message,data:null};
      }
      const issue=applicability(item,env);
      // 结构合法（含失配项）保留原始资料供预览与概览读取；非法条目不保留不可信结构。
      return {kind:item.kind,name:item.name??null,summary:summarize(item,drafts),reason:item.reason,status:issue?'unavailable':'valid',issue,data:item};
    });
    return {fileName,projectId:project.id,proposals};
  }
  function button(text,action,disabled=false){
    const node=el('button',text);node.type='button';node.disabled=disabled;
    node.onclick=async()=>{try{await action();}catch(error){ctx.notify(error.message,true);}};
    return node;
  }
  function sourceLine(item){
    const source=sourceOf(item);
    if(!source)return null;
    return '来源：'+source.pageId+' / '+source.stateId+' · '+source.nodeIds.join('、');
  }
  // ---------- 候选列表（右侧） ----------
  function renderRight(){
    if(!ctx)return;const slot=ctx.slots.right;
    if(!loaded){slot.replaceChildren();slot.hidden=true;return;}
    slot.hidden=false;slot.replaceChildren();
    const ui=ctx.getUI();
    const counts={valid:0,unavailable:0,invalid:0};for(const item of loaded.proposals)counts[item.status]++;
    const panel=el('section',undefined,'proposal-panel');panel.setAttribute('aria-label','AI 拆分建议');
    panel.append(el('h2','AI 拆分建议'));
    panel.append(el('p',loaded.fileName+' · 共 '+loaded.proposals.length+' 条：有效 '+counts.valid+' · 不可用 '+counts.unavailable+' · 非法 '+counts.invalid,'proposal-help'));
    panel.append(el('p','候选只存在于建议层：导入与预览都不写入项目，也不产生 confirmed 或新组件稿 ID。','proposal-help'));
    const list=el('ul',undefined,'proposal-list');list.setAttribute('aria-label','建议候选列表');
    for(const item of loaded.proposals){
      const row=el('li');row.dataset.kind=item.kind;row.dataset.status=item.status;
      const head=el('div',undefined,'proposal-head');
      head.append(el('span',KIND_LABELS[item.kind]||item.kind,'proposal-kind'));
      const badge=el('span',STATUS_LABELS[item.status],'proposal-status');badge.dataset.status=item.status;head.append(badge);
      row.append(head,el('strong',KIND_LABELS[item.kind]+'：'+item.summary,'proposal-summary'));
      if(item.reason!==null)row.append(el('p',item.reason,'proposal-reason'));
      if(item.issue)row.append(el('p','原因：'+item.issue,'proposal-issue'));
      if(item.status==='valid'){
        const source=sourceLine(item);
        if(source)row.append(el('p',source,'proposal-row-meta'));
        if(incompleteHighlights.has(loaded.proposals.indexOf(item)))row.append(el('p','部分来源节点在当前画面不可见，边界未高亮。','proposal-row-note'));
        if(item.kind==='component'){
          const onScreen=item.data.source.pageId===ui.pageId&&item.data.source.stateId===ui.stateId;
          const actions=el('div',undefined,'proposal-row-actions');
          const locate=button('定位并预览组件稿',()=>previewProposal(loaded.proposals.indexOf(item)));
          locate.setAttribute('aria-label','定位并预览组件稿：'+item.name);
          actions.append(locate);
          if(!onScreen)actions.append(el('span','当前画面不是建议来源，定位后预览。','proposal-row-note'));
          row.append(actions);
        }else if(item.kind==='reuse'){
          const actions=el('div',undefined,'proposal-row-actions');
          const locate=button('定位来源',()=>locateSource(loaded.proposals.indexOf(item)));
          locate.setAttribute('aria-label','定位来源：'+item.summary);
          actions.append(locate);
          row.append(actions);
        }else{
          row.append(el('p','在组件 TAB 的「建议关系概览」中查看建议关系。','proposal-row-meta'));
        }
      }
      list.append(row);
    }
    panel.append(list);slot.append(panel);
  }
  // ---------- 边界高亮 ----------
  // 高亮只基于稳定节点 ID 与 inspect 得到的 bounds；不写坐标进建议文件、不依赖 DOM 路径。
  function overlayElement(){return ctx.slots.center.querySelector('.proposal-overlay');}
  function documentPoint(x,y){
    for(let node=ctx.host.element?.parentElement;node&&node!==document.documentElement;node=node.parentElement){x+=node.scrollLeft;y+=node.scrollTop;}
    x+=window.scrollX;y+=window.scrollY;
    return {x,y};
  }
  function positionOverlay(overlay){
    if(!overlay||!ctx)return;
    const frame=ctx.host.element;
    if(!frame||!overlay.childElementCount)return;
    const rect=frame.getBoundingClientRect();
    const nativeWidth=Number(frame.getAttribute('width'))||1;
    const scale=rect.width/nativeWidth;
    const anchor=documentPoint(rect.left,rect.top);
    for(const box of overlay.querySelectorAll('.proposal-highlight')){
      const data=highlightBoxes.find(item=>item.index===Number(box.dataset.proposalIndex));
      if(!data)continue;
      box.style.left=(anchor.x+data.bounds.x*scale)+'px';
      box.style.top=(anchor.y+data.bounds.y*scale)+'px';
      box.style.width=(data.bounds.width*scale)+'px';
      box.style.height=(data.bounds.height*scale)+'px';
    }
    // 适应窗口缩放/恢复不触发 app render，观察画布样式变化即时重排。
    if(styleObserver?.frame!==frame){
      styleObserver?.observer.disconnect();
      const observer=new MutationObserver(()=>positionOverlay(overlayElement()));
      observer.observe(frame,{attributes:true,attributeFilter:['style','class']});
      styleObserver={frame,observer};
    }
  }
  async function refreshHighlights(){
    if(!ctx)return;
    const ui=ctx.getUI(),project=ctx.getProject();
    const active=Boolean(loaded&&ui.view==='prototype'&&project.prototype&&!ui.blockedReason);
    if(!active){
      if(highlightBoxes.length||incompleteHighlights.size||highlightSignature!==''){highlightBoxes=[];incompleteHighlights=new Set();highlightSignature='';highlightFailures=0;render();}
      return;
    }
    const targets=loaded.proposals.map((item,index)=>({item,index})).filter(entry=>entry.item.status==='valid'&&(entry.item.kind==='component'||entry.item.kind==='reuse')&&sourceOf(entry.item)&&sourceOf(entry.item).pageId===ui.pageId&&sourceOf(entry.item).stateId===ui.stateId);
    if(!targets.length){
      if(highlightBoxes.length||incompleteHighlights.size||highlightSignature!==''){highlightBoxes=[];incompleteHighlights=new Set();highlightSignature='';highlightFailures=0;render();}
      return;
    }
    const signature=JSON.stringify([loaded.fileName,ui.pageId,ui.stateId,targets.map(entry=>[entry.item.kind,sourceOf(entry.item).nodeIds])]);
    if(signature===highlightSignature){positionOverlay(overlayElement());return;}
    const token=++highlightToken;
    let inspected;
    try{inspected=await ctx.host.request('inspect');}
    catch(error){
      if(token!==highlightToken)return;
      highlightFailures++;
      const incomplete=new Set(targets.map(entry=>entry.index));
      const changed=highlightBoxes.length>0||JSON.stringify([...incompleteHighlights].sort())!==JSON.stringify([...incomplete].sort());
      highlightBoxes=[];incompleteHighlights=incomplete;
      if(changed)render();
      // 并行负载下 inspect 偶发超时：限次重试；连续失败后暂停，直到画面/目标变化再刷新。
      if(highlightFailures<3)setTimeout(()=>{refreshHighlights();},600);
      else highlightSignature=signature;
      return;
    }
    highlightFailures=0;
    if(token!==highlightToken)return;
    const byId=new Map(inspected.map(node=>[node.id,node]));
    const boxes=[],incomplete=new Set();
    for(const {item,index} of targets){
      const rects=sourceOf(item).nodeIds.map(id=>byId.get(id)?.bounds).filter(bounds=>bounds&&bounds.width>0.5&&bounds.height>0.5);
      if(rects.length!==sourceOf(item).nodeIds.length){incomplete.add(index);continue;}
      const x=Math.min(...rects.map(bounds=>bounds.x)),y=Math.min(...rects.map(bounds=>bounds.y));
      boxes.push({index,kind:item.kind,name:item.kind==='component'?item.name:item.summary,bounds:{x,y,width:Math.max(...rects.map(bounds=>bounds.x+bounds.width))-x,height:Math.max(...rects.map(bounds=>bounds.y+bounds.height))-y}});
    }
    highlightSignature=signature;highlightBoxes=boxes;incompleteHighlights=incomplete;
    render();
    positionOverlay(overlayElement());
  }
  // ---------- 组件稿独立预览（复用提取 seam） ----------
  async function previewProposal(index){
    const item=loaded?.proposals[index];
    if(!item||item.status!=='valid')throw Error('该建议不可预览');
    if(item.kind!=='component'||!item.data)throw Error('仅组件稿建议支持独立预览');
    const project=ctx.getProject();
    if(!project.prototype)throw Error('尚未载入原型，无法生成建议预览');
    if(project.prototype.manifest.id!==item.data.source.prototypeId)throw Error('来源原型已变化，无法生成建议预览');
    const previousMode=ctx.getUI().mode;
    let snapshot=null,error=null;
    try{
      const ui=ctx.getUI();
      if(ui.pageId!==item.data.source.pageId||ui.stateId!==item.data.source.stateId)await ctx.navigate(item.data.source.pageId,item.data.source.stateId);
      if(ctx.getUI().mode!=='edit')await ctx.setMode('edit');
      // 复用现有保真提取 seam：不支持的内容在此明确报错，绝不降级成截图。
      snapshot=await ctx.host.request('extract',{nodeIds:item.data.source.nodeIds,excludedNodeIds:[]});
    }catch(caught){error=caught;}
    if(previousMode!=='edit'){try{await ctx.setMode(previousMode);}catch(caught){if(!error)error=caught;}}
    if(error){
      preview=null;
      render();
      throw Error('无法保真预览「'+item.name+'」：'+error.message+'（未写入项目）');
    }
    preview={index,name:item.name,scale:1,snapshot,sourceLabel:item.data.source.pageId+' / '+item.data.source.stateId+' · '+item.data.source.nodeIds.join('、')};
    render();
    ctx.notify('已生成建议组件稿预览：'+item.name+'（只读，未写入项目）');
  }
  async function locateSource(index){
    const item=loaded?.proposals[index];
    if(!item||item.status!=='valid'||!sourceOf(item))throw Error('该建议无法定位来源');
    const project=ctx.getProject();
    if(!project.prototype)throw Error('尚未载入原型，无法定位建议来源');
    if(project.prototype.manifest.id!==sourceOf(item).prototypeId)throw Error('来源原型已变化，无法定位建议来源');
    await ctx.navigate(sourceOf(item).pageId,sourceOf(item).stateId);
    ctx.notify('已定位建议来源：'+sourceOf(item).nodeIds.join('、'));
  }
  // ---------- 中间区域 ----------
  function renderPreviewPanel(){
    const panel=el('div',undefined,'proposal-preview');panel.setAttribute('aria-label','建议组件稿预览');
    const head=el('header',undefined,'proposal-preview-head');
    const actions=el('div',undefined,'proposal-preview-actions');
    actions.append(WorkbenchCommon.createZoomToolbar(preview.scale,scale=>{preview.scale=scale;render();}));
    actions.append(button('关闭预览',()=>{preview=null;render();}));
    head.append(el('h2','建议组件稿预览：'+preview.name),actions);
    panel.append(head);
    panel.append(el('p','来源：'+preview.sourceLabel+' · '+preview.snapshot.content.width+' × '+preview.snapshot.content.height+' · 提取自真实原型内容（只读，未写入项目）','proposal-help'));
    panel.append(WorkbenchCommon.createScaledDraftFrame({name:preview.name,content:preview.snapshot.content},preview.scale).viewport);
    return panel;
  }
  function renderOverviewPanel(){
    const project=ctx.getProject();
    const drafts=new Map(project.drafts.map(draft=>[draft.id,draft]));
    const name=id=>id?drafts.get(id)?.name||id:'未知';
    const valid=loaded.proposals.filter(item=>item.status==='valid');
    const wrapper=el('div',undefined,'proposal-overview');
    wrapper.append(el('h2','建议关系概览'));
    wrapper.append(el('p','来自建议文件 '+loaded.fileName+'；与右侧候选列表同一份数据，只读呈现，不写入项目。','proposal-help'));
    const section=(id,title)=>{
      const sec=el('section',undefined,'proposal-overview-section');sec.dataset.proposalSection=id;
      sec.append(el('h3',title));
      return sec;
    };
    const empty=sec=>sec.append(el('p','暂无有效建议。','proposal-help'));
    const components=valid.filter(item=>item.kind==='component');
    const componentSection=section('component','建议组件稿（'+components.length+'）');
    for(const item of components){
      const row=el('div',undefined,'proposal-overview-row');
      row.append(el('span',KIND_LABELS.component,'proposal-kind'));
      row.append(el('strong',item.name));
      row.append(el('span','来源：'+item.data.source.pageId+' / '+item.data.source.stateId+' · '+item.data.source.nodeIds.join('、'),'proposal-overview-meta'));
      const locate=button('定位并预览组件稿',()=>previewProposal(loaded.proposals.indexOf(item)));
      locate.setAttribute('aria-label','定位并预览组件稿：'+item.name);
      row.append(locate);
      componentSection.append(row);
    }
    if(!components.length)empty(componentSection);
    wrapper.append(componentSection);
    const groups=valid.filter(item=>item.kind==='group');
    const groupSection=section('group','建议组件组（'+groups.length+'）');
    for(const item of groups){
      const group=item.data.group;
      const members=(group.memberIds||[]).filter(id=>id!==group.primaryId);
      const row=el('div',undefined,'proposal-overview-row');
      row.append(el('span',KIND_LABELS.group,'proposal-kind'));
      row.append(el('strong',group.name||(group.memberIds||[]).map(name).join('、')));
      if(group.primaryId)row.append(el('span','主体：'+name(group.primaryId),'proposal-overview-meta proposal-role-primary'));
      if(members.length)row.append(el('span','变体：'+members.map(name).join('、'),'proposal-overview-meta'));
      groupSection.append(row);
    }
    if(!groups.length)empty(groupSection);
    wrapper.append(groupSection);
    const references=valid.filter(item=>item.kind==='reference');
    const referenceSection=section('reference','建议嵌套引用（'+references.length+'）');
    for(const item of references){
      const reference=item.data.reference;
      const row=el('div',undefined,'proposal-overview-row');
      row.append(el('span',KIND_LABELS.reference,'proposal-kind'));
      row.append(el('strong',name(reference.ownerDraftId)+' → '+name(reference.targetDraftId)));
      row.append(el('span','位置 '+reference.slotNodeId,'proposal-overview-meta'));
      referenceSection.append(row);
    }
    if(!references.length)empty(referenceSection);
    wrapper.append(referenceSection);
    const reuses=valid.filter(item=>item.kind==='reuse');
    const reuseSection=section('reuse','建议来源复用（'+reuses.length+'）');
    for(const item of reuses){
      const reuse=item.data.reuse;
      const row=el('div',undefined,'proposal-overview-row');
      row.append(el('span',KIND_LABELS.reuse,'proposal-kind'));
      row.append(el('strong',name(reuse.draftId)));
      row.append(el('span','来源：'+reuse.source.pageId+' / '+reuse.source.stateId+' · '+reuse.source.nodeIds.join('、'),'proposal-overview-meta'));
      const badge=el('span','候选','proposal-status');badge.dataset.status='candidate';row.append(badge);
      reuseSection.append(row);
    }
    if(!reuses.length)empty(reuseSection);
    wrapper.append(reuseSection);
    return wrapper;
  }
  function renderCenter(){
    const center=ctx.slots.center,ui=ctx.getUI(),project=ctx.getProject();
    const showOverlay=Boolean(loaded&&ui.view==='prototype'&&project.prototype&&!ui.blockedReason);
    const showPreview=Boolean(preview&&showOverlay);
    const showOverview=Boolean(loaded&&ui.tab==='components'&&ui.view==='relations');
    center.hidden=!(showOverlay||showOverview);
    if(center.hidden){center.replaceChildren();return;}
    center.replaceChildren();
    if(showOverlay){
      const overlay=el('div',undefined,'proposal-overlay');overlay.setAttribute('aria-hidden','true');
      for(const box of highlightBoxes){
        const node=el('div',undefined,'proposal-highlight');
        node.dataset.proposalIndex=String(box.index);node.dataset.kind=box.kind;
        const tone=PALETTE[box.index%PALETTE.length];
        node.style.borderColor=tone;
        const label=el('span',(box.index+1)+' · '+KIND_LABELS[box.kind]+' · '+box.name,'proposal-highlight-label');
        label.style.background=tone;
        node.append(label);
        overlay.append(node);
      }
      center.append(overlay);
    }
    if(showPreview)center.append(renderPreviewPanel());
    if(showOverview)center.append(renderOverviewPanel());
  }
  function render(){
    if(!ctx)return;
    const project=ctx.getProject();
    if(loaded&&project.id!==loaded.projectId){
      // 项目已更换：旧建议按新项目失配，整批清除，避免高亮/预览残留到无关项目。
      loaded=null;preview=null;highlightBoxes=[];incompleteHighlights=new Set();highlightSignature='';
      ctx.notify('项目已更换，旧建议已清除');
    }
    renderRight();
    renderCenter();
    refreshHighlights();
  }
  Workbench.registerFeature({id:'proposal',mount(context){
    ctx=context;
    const toolbar=ctx.slots.toolbar;
    const input=document.createElement('input');input.type='file';input.accept='.html,.htm,text/html';input.setAttribute('aria-label','载入建议 HTML');
    const label=document.createElement('label');label.className='file-button';label.append('载入建议',input);
    const clear=document.createElement('button');clear.type='button';clear.textContent='清除建议';clear.setAttribute('aria-label','清除建议');clear.disabled=true;
    toolbar.append(label,clear);
    let busy=false;
    const run=async task=>{if(busy)return;busy=true;input.disabled=clear.disabled=true;try{await task();}catch(error){ctx.notify(error.message,true);}finally{busy=false;input.disabled=false;clear.disabled=!loaded;input.value='';}};
    input.onchange=()=>{const file=input.files[0];if(!file)return;run(async()=>{
      const proposals=readProposal(await file.text());
      loaded=importProposals(proposals,file.name);preview=null;highlightBoxes=[];incompleteHighlights=new Set();highlightSignature='';
      render();
      const counts={valid:0,unavailable:0,invalid:0};for(const item of loaded.proposals)counts[item.status]++;
      ctx.notify('已载入建议：'+loaded.fileName+' · 共 '+loaded.proposals.length+' 条（有效 '+counts.valid+' · 不可用 '+counts.unavailable+' · 非法 '+counts.invalid+'）');
    });};
    clear.onclick=()=>{loaded=null;preview=null;highlightBoxes=[];incompleteHighlights=new Set();highlightSignature='';render();ctx.notify('已清除建议');};
    window.addEventListener('resize',()=>positionOverlay(overlayElement()));
    window.addEventListener('scroll',()=>positionOverlay(overlayElement()),{capture:true,passive:true});
  },render});
})();