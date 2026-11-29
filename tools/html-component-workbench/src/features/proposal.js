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
 * #38 接受与排除：设计者逐条勾选或整批接受；只有被接受的建议才落地为正式
 * drafts/groups/references/mappings。新组件稿复用提取 seam 生成 content、ID 由工作台
 * 生成并一次性 updateProject 写入；嵌套引用必须走 runCommand('reference:create')，其
 * guard 负责影响预览/循环/重叠/覆盖保护；组件组、来源映射按 v1 语义写入；接受的复用
 * 映射由工作台写 confirmed（人已接受），排除项只标记建议层 excluded，未处理保持候选。
 * 接受只对有效且未处理的条目开放，不可用/非法条目不可接受。
 * 整批原子：批次开始前深拷贝整份项目快照；先逐条预检（含组件稿提取与公开冲突/循环/重叠
 * 判定，不写任何项目字段），确认预检期间项目未变化后一次性提交非引用变更并逐条经 guard
 * 提交引用；任一项失败（含 guard 拒绝/用户取消影响确认/提取失败/冲突）整批不落地并整份
 * 恢复批次开始前的项目快照（含项目身份/名称/原型/workspace 等全部字段，不再假设 guard
 * 只改五数组），先前批次成果不变。影响确认对话框期间并发改动项目时，依赖 runCommand 的
 * 「项目已变化」拒绝让本批失败，随后整份回滚。已有 confirmed 且无未解决复核的有效映射
 * 不被建议覆盖，冲突时明确拒绝。
 * #39 反馈导出：未接受的建议（排除/未处理）与不可用/非法条目均可导出为反馈文件，供 AI
 * 重拆。反馈文件沿用建议文件同类约定但格式严格分离：自包含 HTML + 唯一
 * script#workbench-proposal-feedback 区块，惰性转义 < 为 \u003c，大小上限同建议文件
 * （4 MB）；每条尽量保留原始建议字段 kind/name/source/group/reference/reuse/reason，
 * 并附工作台判定 status（valid/unavailable/invalid）、disposition（有效条目
 * excluded/pending，不可用/非法条目为其 status）与 issue 原因，外加项目/原型身份与内容
 * 版本等定位信息，不含原型或项目资料。导出是纯只读快照：不调用 updateProject/
 * replaceProject/runCommand/registerGuard，不改变项目、候选列表、高亮或预览状态；反馈
 * 文件不作为建议文件重新导入，导入与导出互不污染。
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
  let acceptSelection=new Set();                      // #38 勾选接受/排除的建议序号
  let acceptPending=false;                            // #38 接受流程防重入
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
  // 建议 source 与当前原型的核对（导入失配标注与接受前再核对共用）；失配返回原因，匹配返回 null。
  function sourceIssue(project,source,prototypeNodes){
    if(!project.prototype)return '尚未载入原型，无法核对建议来源';
    if(project.prototype.manifest.id!==source.prototypeId)return '来源原型 ID 不匹配：当前原型为 '+project.prototype.manifest.id;
    const page=project.prototype.manifest.pages.find(entry=>entry.id===source.pageId);
    if(!page?.states.some(state=>state.id===source.stateId))return '来源页面或状态不存在：'+source.pageId+' / '+source.stateId;
    const missing=source.nodeIds.filter(id=>!prototypeNodes.has(id));
    if(missing.length)return '来源稳定节点缺失：'+missing.join('、');
    return null;
  }
  // 结构合法后核对与当前原型/项目的适用性；失配返回原因（不可用），否则返回 null。
  function applicability(item,env){
    const {drafts,prototypeNodes,draftNodes}=env;
    if(item.kind==='component')return sourceIssue(env,item.source,prototypeNodes);
    if(item.kind==='reuse'){
      if(!drafts.has(item.reuse.draftId))return '复用组件稿不存在：'+item.reuse.draftId;
      return sourceIssue(env,item.reuse.source,prototypeNodes);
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
  // 既有组件稿显示名：缺失退回 ID，ID 为空退回「未知」。
  function draftName(drafts,id){
    if(!id)return '未知';
    const draft=Array.isArray(drafts)?drafts.find(entry=>entry.id===id):drafts.get(id);
    return draft?.name||id;
  }
  // kind → 汇总文案（组件稿名/归组名/引用方向/复用组件稿名）；未知类型退回「未知条目」。
  const KIND_SUMMARIES={
    component:(item,drafts)=>item.name,
    group:(item,drafts)=>item.group?.name||item.group?.memberIds?.map(id=>draftName(drafts,id)).join('、')||'归组',
    reference:(item,drafts)=>draftName(drafts,item.reference?.ownerDraftId)+' → '+draftName(drafts,item.reference?.targetDraftId),
    reuse:(item,drafts)=>draftName(drafts,item.reuse?.draftId)
  };
  function summarize(item,drafts){
    const build=KIND_SUMMARIES[item?.kind];
    return build?build(item,drafts):'未知条目';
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
        // 非法条目保留原始资料仅用于只读反馈导出（供 AI 重拆，含各自原因与尽力保留的字段），
        // 不参与预览/概览渲染，也不可接受。
        return {kind:KINDS.includes(item?.kind)?item.kind:'unknown',summary:summarize(item||{},drafts),reason:typeof item?.reason==='string'?item.reason:null,status:'invalid',issue:error.message,data:item&&typeof item==='object'&&!Array.isArray(item)?item:null};
      }
      const issue=applicability(item,env);
      // 结构合法（含失配项）保留原始资料供预览与概览读取；非法条目仅保留原始资料供只读反馈导出。
      return {kind:item.kind,name:item.name??null,summary:summarize(item,drafts),reason:item.reason,status:issue?'unavailable':'valid',issue,data:item};
    });
    return {fileName,projectId:project.id,proposals};
  }
  function button(text,action,disabled=false,label){
    const node=el('button',text);node.type='button';node.disabled=disabled;
    if(label)node.setAttribute('aria-label',label);
    node.onclick=async()=>{try{await action();}catch(error){ctx.notify(error.message,true);}};
    return node;
  }
  function sourceLine(item){
    const source=sourceOf(item);
    if(!source)return null;
    return '来源：'+source.pageId+' / '+source.stateId+' · '+source.nodeIds.join('、');
  }
  // 候选层瞬时状态清空（预览/高亮/勾选）；loaded 的新值由调用方决定。
  function resetTransientState(){
    preview=null;highlightBoxes=[];incompleteHighlights=new Set();highlightSignature='';highlightFailures=0;acceptSelection=new Set();
  }
  // 高亮状态清空；原本就为空时返回 false，调用方据此决定是否重渲染。
  function clearHighlightState(){
    if(!highlightBoxes.length&&!incompleteHighlights.size&&highlightSignature==='')return false;
    highlightBoxes=[];incompleteHighlights=new Set();highlightSignature='';highlightFailures=0;
    return true;
  }
  // 三态计数（valid/unavailable/invalid），候选面板与载入提示共用。
  function statusCounts(items){
    const counts={valid:0,unavailable:0,invalid:0};
    for(const item of items)counts[item.status]++;
    return counts;
  }
  // ---------- #38 接受与排除 ----------
  function pendingIndices(){
    if(!loaded)return[];
    return loaded.proposals.map((item,index)=>item.status==='valid'&&item.disposition===undefined?index:-1).filter(index=>index>=0);
  }
  // 定位到来源画面、必要时进入编辑模式，经提取 seam 提取后恢复原模式；提取失败不降级、不留预览帧。
  async function extractFromSource(source,failPrefix){
    const previousMode=ctx.getUI().mode;
    let snapshot=null,error=null;
    try{
      const ui=ctx.getUI();
      if(ui.pageId!==source.pageId||ui.stateId!==source.stateId)await ctx.navigate(source.pageId,source.stateId);
      if(ctx.getUI().mode!=='edit')await ctx.setMode('edit');
      snapshot=await ctx.host.request('extract',{nodeIds:source.nodeIds,excludedNodeIds:[]});
    }catch(caught){error=caught;}
    if(previousMode!=='edit'){try{await ctx.setMode(previousMode);}catch(caught){if(!error)error=caught;}}
    if(error)throw Error(failPrefix+error.message);
    return snapshot;
  }
  // 组件稿建议：复用现有保真提取 seam 生成 content，工作台生成 draftId；只读预检。
  async function precheckComponent(item,project,prototypeNodes){
    const source=item.data.source;
    const issue=sourceIssue(project,source,prototypeNodes);
    if(issue)throw Error('组件稿来源无法接受：'+issue);
    const snapshot=await extractFromSource(source,'组件稿提取失败：');
    return {id:'draft-'+crypto.randomUUID(),name:item.data.name,...snapshot,revision:1};
  }
  // 归组建议：按 defineGroup 的现有语义——与既有组相交则更新该组，否则新建并让成员离开其他组。
  function planGroup(item,project){
    const data=item.data.group;
    const members=[...data.memberIds];
    const missing=members.filter(id=>!project.drafts.some(draft=>draft.id===id));
    if(missing.length)throw Error('归组成员组件稿不存在：'+missing.join('、'));
    const primaryId=data.primaryId||members[0];
    const intersecting=project.groups.filter(group=>group.memberIds.some(id=>members.includes(id)));
    const name=(typeof data.name==='string'&&data.name.trim())?data.name.trim():(intersecting.length===1?intersecting[0].name:draftName(project.drafts,primaryId)+' 组');
    const createId='group-'+crypto.randomUUID();
    return {members,primaryId,name,createId,apply(next){
      if(members.some(id=>!next.drafts.some(draft=>draft.id===id)))throw Error('归组成员组件稿已变化');
      const current=next.groups.filter(group=>group.memberIds.some(id=>members.includes(id)));
      if(current.length===1){
        const group=next.groups.find(entry=>entry.id===current[0].id);
        group.primaryId=primaryId;group.memberIds=[...members];group.name=name;
      }else{
        const group={id:createId,name,primaryId,memberIds:[...members]};
        next.groups.push(group);
        for(const existing of next.groups){
          if(existing===group)continue;
          existing.memberIds=existing.memberIds.filter(id=>!members.includes(id));
          if(existing.memberIds.length&&!existing.memberIds.includes(existing.primaryId))existing.primaryId=existing.memberIds[0];
        }
        next.groups=next.groups.filter(entry=>entry.memberIds.length);
      }
    }};
  }
  // 复用建议：同来源映射更新为 confirmed（工作台写），无冲突则新建 confirmed 映射；
  // 已有 confirmed 且无未解决复核的有效映射不被建议覆盖。
  function planReuse(item,project,prototypeNodes){
    const reuse=item.data.reuse;
    const draft=project.drafts.find(entry=>entry.id===reuse.draftId);
    if(!draft)throw Error('复用组件稿不存在：'+reuse.draftId);
    const issue=sourceIssue(project,reuse.source,prototypeNodes);
    if(issue)throw Error('复用来源无法接受：'+issue);
    const source={prototypeId:reuse.source.prototypeId,pageId:reuse.source.pageId,stateId:reuse.source.stateId,nodeIds:[...reuse.source.nodeIds]};
    const sameSource=project.mappings.find(mapping=>mapping.draftId===reuse.draftId&&mapping.source.prototypeId===source.prototypeId&&mapping.source.pageId===source.pageId&&mapping.source.stateId===source.stateId&&JSON.stringify(mapping.source.nodeIds)===JSON.stringify(source.nodeIds));
    if(sameSource){
      const updateId=sameSource.id;
      return {updateId,apply(next){
        const mapping=next.mappings.find(entry=>entry.id===updateId);
        if(!mapping)throw Error('复用映射已变化，请重新接受');
        mapping.status='confirmed';
      }};
    }
    const conflicting=project.mappings.find(mapping=>mapping.draftId===reuse.draftId&&WorkbenchCommon.isEffectiveMapping(project,mapping));
    if(conflicting)throw Error('组件稿「'+draft.name+'」已有有效确认映射（来源 '+conflicting.source.nodeIds.join('、')+'），与建议冲突；有效约束不被建议覆盖，请先复核或解除该映射');
    const id='mapping-'+crypto.randomUUID();
    return {id,source,apply(next){
      if(next.mappings.some(mapping=>mapping.id===id))throw Error('复用映射 ID 冲突');
      next.mappings.push({id,draftId:reuse.draftId,source:structuredClone(source),status:'confirmed',reviewId:null});
    }};
  }
  // 引用建议：预检只做公开判定（存在/自引用/位置/重叠/循环/可共享结构），
  // 实际落地必须经 runCommand('reference:create') 的 guard，不得绕过。
  function planReference(item,project){
    const data=item.data.reference;
    const owner=project.drafts.find(draft=>draft.id===data.ownerDraftId);
    if(!owner)throw Error('引用使用方组件稿不存在：'+data.ownerDraftId);
    const target=project.drafts.find(draft=>draft.id===data.targetDraftId);
    if(!target)throw Error('引用目标组件稿不存在：'+data.targetDraftId);
    if(owner.id===target.id)throw Error('引用不能指向自身');
    const root=WorkbenchCommon.fragment(owner.content.html);
    if(!root.querySelector('[data-wb-node="'+CSS.escape(data.slotNodeId)+'"]'))throw Error('引用位置「'+data.slotNodeId+'」在组件稿「'+owner.name+'」中不存在');
    const existing=project.references.filter(ref=>ref.ownerDraftId===owner.id).map(ref=>ref.slotNodeId);
    const overlapping=WorkbenchCommon.overlappingSlot(WorkbenchCommon.slotParentMap(root),data.slotNodeId,existing);
    if(overlapping)throw Error('引用位置「'+data.slotNodeId+'」与既有引用位置「'+overlapping+'」重叠（互为祖先或后代）');
    if(WorkbenchCommon.wouldCreateCycle(project.references,owner.id,target.id))throw Error('该引用会形成循环（'+owner.name+' ↔ '+target.name+'）');
    if(!target.content?.html||!WorkbenchCommon.fragment(target.content.html).childNodes.length)throw Error('被引用组件没有可共享结构');
    const ref={id:'ref-'+crypto.randomUUID(),ownerDraftId:owner.id,targetDraftId:target.id,slotNodeId:data.slotNodeId,overrides:[],targetRevision:target.revision};
    project.references.push(structuredClone(ref));
    return ref;
  }
  async function acceptProposals(indices){
    if(acceptPending)return;
    if(!loaded)throw Error('尚未载入建议');
    const chosen=[...new Set(indices)].map(index=>loaded.proposals[index]).filter(item=>item&&item.status==='valid'&&item.disposition===undefined);
    if(!chosen.length)throw Error('没有可接受的有效建议');
    acceptPending=true;
    try{
      const project=ctx.getProject();
      if(!project.prototype)throw Error('尚未载入原型，无法接受建议');
      const drafts=new Map(project.drafts.map(draft=>[draft.id,draft]));
      const prototypeNodes=nodeIds(project.prototype.html);
      const plan={components:[],groups:[],mappings:[],references:[]};
      const simulated=structuredClone(project);
      // 预检：逐条校验并在副本上演练全部变更（组件稿走提取 seam），不写任何项目字段。
      for(const item of chosen){
        try{
          if(item.kind==='component'){
            const draft=await precheckComponent(item,simulated,prototypeNodes);
            plan.components.push(draft);simulated.drafts.push(structuredClone(draft));
          }else if(item.kind==='group'){
            const group=planGroup(item,simulated);
            group.apply(simulated);plan.groups.push(group);
          }else if(item.kind==='reuse'){
            const mapping=planReuse(item,simulated,prototypeNodes);
            mapping.apply(simulated);plan.mappings.push(mapping);
          }else{
            plan.references.push(planReference(item,simulated));
          }
        }catch(error){
          throw Error('整批接受失败：'+KIND_LABELS[item.kind]+'：'+summarize(item,drafts)+'：'+error.message+'；本批未落地，已落地内容不变');
        }
      }
      // 预检期间项目不得变化（含提取导航期间）。
      if(JSON.stringify(ctx.getProject())!==JSON.stringify(project))throw Error('整批接受失败：预检期间项目已变化；本批未落地，已落地内容不变');
      let committed=false;
      try{
        // 非引用变更一次性原子写入；嵌套引用必须逐条走 reference:create guard。
        ctx.updateProject(next=>{
          for(const draft of plan.components){
            if(next.drafts.some(entry=>entry.id===draft.id))throw Error('组件稿 ID 冲突');
            next.drafts.push(structuredClone(draft));
          }
          for(const group of plan.groups)group.apply(next);
          for(const mapping of plan.mappings)mapping.apply(next);
        });
        committed=true;
        for(const ref of plan.references){
          const done=await ctx.runCommand('reference:create',{ref:structuredClone(ref)},()=>{});
          if(!done)throw Error('建立引用被取消或拒绝');
        }
      }catch(error){
        if(committed){
          // guard 拒绝、用户取消影响确认或任何失败：整批不落地，整份恢复批次开始前的项目快照
          // （含项目身份/名称/原型/workspace 等全部字段，不再假设 guard 只改五数组）。
          // 影响确认对话框期间并发改动项目时，依赖 runCommand 的「项目已变化」拒绝让本批失败，
          // 随后此处整份回滚。
          ctx.replaceProject(project);
        }
        throw Error('整批接受失败：'+error.message+'；本批未落地，已落地内容不变');
      }
      for(const item of chosen)item.disposition='accepted';
      acceptSelection=new Set([...acceptSelection].filter(index=>!indices.includes(index)));
      render();
      ctx.notify('已接受 '+chosen.length+' 条建议：'+chosen.map(item=>KIND_LABELS[item.kind]+'：'+summarize(item,drafts)).join('、')+'（已写入正式记录）');
    }finally{acceptPending=false;}
  }
  function excludeProposals(indices){
    if(!loaded)throw Error('尚未载入建议');
    const chosen=[...new Set(indices)].map(index=>loaded.proposals[index]).filter(item=>item&&item.status==='valid'&&item.disposition===undefined);
    if(!chosen.length)throw Error('没有可排除的有效建议');
    const drafts=new Map(ctx.getProject().drafts.map(draft=>[draft.id,draft]));
    for(const item of chosen)item.disposition='excluded';
    acceptSelection=new Set([...acceptSelection].filter(index=>!indices.includes(index)));
    render();
    ctx.notify('已排除 '+chosen.length+' 条建议：'+chosen.map(item=>KIND_LABELS[item.kind]+'：'+summarize(item,drafts)).join('、')+'（仅标记建议层，不写入项目）');
  }
  // ---------- #39 排除/未接受建议的反馈导出 ----------
  // 反馈范围：所有未被接受的条目——有效但排除/未处理的，以及不可用/非法条目（附各自原因）；
  // 已接受的不再反馈。不可用/非法条目不可接受，但可导出供 AI 重拆。
  function feedbackEntries(){
    if(!loaded)return[];
    return loaded.proposals.map((item,index)=>({item,index})).filter(entry=>entry.item.disposition!=='accepted');
  }
  function exportFeedback(){
    if(!loaded)throw Error('尚未载入建议');
    const entries=feedbackEntries();
    if(!entries.length)throw Error('没有可导出的反馈条目：建议已全部接受');
    const project=ctx.getProject();
    const data={
      format:'workbench-proposal-feedback',
      version:1,
      project:{id:loaded.projectId,name:project.name},
      prototype:project.prototype?{id:project.prototype.manifest.id,contentVersion:project.prototype.manifest.contentVersion}:null,
      sourceFileName:loaded.fileName,
      // 尽量保留原始建议字段（非法条目字段可能缺失或不完整）；status/disposition/issue 是
      // 工作台判定，必须压过原始资料中的同名字段。
      items:entries.map(entry=>{
        const item=entry.item;
        const base=item.data&&typeof item.data==='object'?structuredClone(item.data):{};
        return {...base,status:item.status,disposition:item.disposition||(item.status==='valid'?'pending':item.status),issue:item.issue||null};
      })
    };
    const payload=JSON.stringify(data).replace(/</g,'\\u003c').replace(/\u2028/g,'\\u2028').replace(/\u2029/g,'\\u2029');
    if(new Blob([payload]).size>MAX_FILE_BYTES)throw Error('反馈文件过大（上限 4 MB）');
    // 用 DOM 序列化组装反馈文件：源码中不出现带双引号 id 的 <script> 字面量，避免保存的
    // 工作台壳层被误判为夹带反馈区块（与项目保存的 record 构造同法）。
    const doc=document.implementation.createHTMLDocument('');
    doc.title='AI 拆分建议反馈';
    const record=doc.createElement('script');
    record.id='workbench-proposal-feedback';record.type='application/json';record.textContent=payload;
    const note=doc.createElement('p');
    note.textContent='本反馈文件由工作台导出，供 AI 重拆参考；不含原型或项目资料。请只解析上述 JSON 区块，不要执行任何脚本。';
    doc.body.append(record,note);
    const html='<!doctype html>\n'+doc.documentElement.outerHTML;
    const url=URL.createObjectURL(new Blob([html],{type:'text/html;charset=utf-8'}));
    const anchor=document.createElement('a');anchor.href=url;anchor.download='workbench-proposal-feedback.html';anchor.click();
    setTimeout(()=>URL.revokeObjectURL(url),30000);
    const counts={excluded:0,pending:0,unavailable:0,invalid:0};
    for(const entry of entries){
      const item=entry.item;
      if(item.status!=='valid')counts[item.status]++;
      else counts[item.disposition==='excluded'?'excluded':'pending']++;
    }
    let summary='已导出反馈：排除 '+counts.excluded+' 条 · 未接受 '+counts.pending+' 条';
    if(counts.unavailable)summary+=' · 不可用 '+counts.unavailable+' 条';
    if(counts.invalid)summary+=' · 非法 '+counts.invalid+' 条';
    ctx.notify(summary+'（只读导出，不改变项目与建议层）');
  }
  // ---------- 候选列表（右侧） ----------
  function renderRight(){
    if(!ctx)return;const slot=ctx.slots.right;
    if(!loaded){slot.replaceChildren();slot.hidden=true;return;}
    slot.hidden=false;slot.replaceChildren();
    const ui=ctx.getUI();
    const counts=statusCounts(loaded.proposals);
    const panel=el('section',undefined,'proposal-panel');panel.setAttribute('aria-label','AI 拆分建议');
    panel.append(el('h2','AI 拆分建议'));
    panel.append(el('p',loaded.fileName+' · 共 '+loaded.proposals.length+' 条：有效 '+counts.valid+' · 不可用 '+counts.unavailable+' · 非法 '+counts.invalid,'proposal-help'));
    panel.append(el('p','只有被接受的建议才落地为正式记录；接受由设计者显式操作，confirmed 只由工作台在接受时写入。','proposal-help'));
    const pending=pendingIndices();
    const batch=el('div',undefined,'proposal-batch-actions');
    batch.append(button('整批接受',()=>acceptProposals(pendingIndices()),!pending.length,'整批接受'));
    batch.append(button('接受所选',()=>acceptProposals([...acceptSelection]),!acceptSelection.size,'接受所选'));
    batch.append(button('排除所选',()=>excludeProposals([...acceptSelection]),!acceptSelection.size,'排除所选'));
    const feedback=button('导出反馈',()=>exportFeedback(),!feedbackEntries().length,'导出反馈');
    feedback.className='proposal-export';
    batch.append(feedback);
    panel.append(batch);
    const list=el('ul',undefined,'proposal-list');list.setAttribute('aria-label','建议候选列表');
    for(let index=0;index<loaded.proposals.length;index++){
      const item=loaded.proposals[index];
      const row=el('li');row.dataset.kind=item.kind;row.dataset.status=item.status;row.dataset.disposition=item.disposition||'pending';
      if(item.status==='valid'&&!item.disposition){
        const check=document.createElement('input');check.type='checkbox';
        check.checked=acceptSelection.has(index);
        check.setAttribute('aria-label','选择建议：'+KIND_LABELS[item.kind]+'：'+item.summary);
        check.onchange=()=>{if(check.checked)acceptSelection.add(index);else acceptSelection.delete(index);render();};
        row.append(check);
      }
      const head=el('div',undefined,'proposal-head');
      head.append(el('span',KIND_LABELS[item.kind]||item.kind,'proposal-kind'));
      const badge=el('span',STATUS_LABELS[item.status],'proposal-status');badge.dataset.status=item.status;head.append(badge);
      if(item.disposition){const done=el('span',item.disposition==='accepted'?'已接受':'已排除','proposal-status');done.dataset.status=item.disposition;head.append(done);}
      row.append(head,el('strong',KIND_LABELS[item.kind]+'：'+item.summary,'proposal-summary'));
      if(item.reason!==null)row.append(el('p',item.reason,'proposal-reason'));
      if(item.issue)row.append(el('p','原因：'+item.issue,'proposal-issue'));
      if(item.status==='valid'){
        const source=sourceLine(item);
        if(source)row.append(el('p',source,'proposal-row-meta'));
        if(incompleteHighlights.has(index))row.append(el('p','部分来源节点在当前画面不可见，边界未高亮。','proposal-row-note'));
        if(item.kind==='component'){
          const onScreen=item.data.source.pageId===ui.pageId&&item.data.source.stateId===ui.stateId;
          const actions=el('div',undefined,'proposal-row-actions');
          const locate=button('定位并预览组件稿',()=>previewProposal(index));
          locate.setAttribute('aria-label','定位并预览组件稿：'+item.name);
          actions.append(locate);
          if(!onScreen)actions.append(el('span','当前画面不是建议来源，定位后预览。','proposal-row-note'));
          row.append(actions);
        }else if(item.kind==='reuse'){
          const actions=el('div',undefined,'proposal-row-actions');
          const locate=button('定位来源',()=>locateSource(index));
          locate.setAttribute('aria-label','定位来源：'+item.summary);
          actions.append(locate);
          row.append(actions);
        }else{
          row.append(el('p','在组件 TAB 的「建议关系概览」中查看建议关系。','proposal-row-meta'));
        }
        if(!item.disposition){
          const actions=el('div',undefined,'proposal-row-actions');
          const accept=button('接受',()=>acceptProposals([index]));
          accept.setAttribute('aria-label','接受建议：'+KIND_LABELS[item.kind]+'：'+item.summary);
          const exclude=button('排除',()=>excludeProposals([index]));
          exclude.setAttribute('aria-label','排除建议：'+KIND_LABELS[item.kind]+'：'+item.summary);
          actions.append(accept,exclude);
          row.append(actions);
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
      if(clearHighlightState())render();
      return;
    }
    const targets=loaded.proposals.map((item,index)=>({item,index})).filter(entry=>entry.item.status==='valid'&&entry.item.disposition!=='excluded'&&(entry.item.kind==='component'||entry.item.kind==='reuse')&&sourceOf(entry.item)&&sourceOf(entry.item).pageId===ui.pageId&&sourceOf(entry.item).stateId===ui.stateId);
    if(!targets.length){
      if(clearHighlightState())render();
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
    const issue=sourceIssue(project,item.data.source,project.prototype?nodeIds(project.prototype.html):null);
    if(issue)throw Error(issue+'；无法生成建议预览');
    let snapshot;
    try{
      // 复用现有保真提取 seam：不支持的内容在此明确报错，绝不降级成截图。
      snapshot=await extractFromSource(item.data.source,'无法保真预览「'+item.name+'」：');
    }catch(error){
      preview=null;
      render();
      throw Error(error.message+'（未写入项目）');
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
    const name=id=>draftName(drafts,id);
    const valid=loaded.proposals.filter(item=>item.status==='valid');
    const dispositionBadge=item=>{
      const disposition=item.disposition||'pending';
      const badge=el('span',disposition==='accepted'?'已接受':disposition==='excluded'?'已排除':'候选','proposal-status');
      badge.dataset.status=disposition;
      return badge;
    };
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
      row.append(locate,dispositionBadge(item));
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
      row.append(dispositionBadge(item));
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
      row.append(dispositionBadge(item));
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
      row.append(dispositionBadge(item));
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
      loaded=null;resetTransientState();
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
      loaded=importProposals(proposals,file.name);resetTransientState();
      render();
      const counts=statusCounts(loaded.proposals);
      ctx.notify('已载入建议：'+loaded.fileName+' · 共 '+loaded.proposals.length+' 条（有效 '+counts.valid+' · 不可用 '+counts.unavailable+' · 非法 '+counts.invalid+'）');
    });};
    clear.onclick=()=>{loaded=null;resetTransientState();render();ctx.notify('已清除建议');};
    window.addEventListener('resize',()=>positionOverlay(overlayElement()));
    window.addEventListener('scroll',()=>positionOverlay(overlayElement()),{capture:true,passive:true});
  },render});
})();