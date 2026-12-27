// 完整计划只展示执行步骤，查看不会更改任务。
function inspectPlan(){
  const summary=`<div class="rd-summary"><div>${icon('ListChecks',20)}<h3>搜索获客推广</h3><small class="push">1 / 4 已完成</small></div>
    <p>飞扬美发 · 总店</p></div>`
  openBox('完整计划',summary+stageLine(),btn('dismiss','返回会话','secondary'),588)
}
function inspectTransfer(){
  const docs=[['Store','门店档案','飞扬美发总店 · 地址、营业时间和预约入口'],['ChartNoAxesCombined','搜索首诊报告','门店名称、区域词与顾客常用的搜索词']]
  openBox('交接详情',`<div class="rv-recipient"><span class="rv-agent">${icon('RadioTower',22)}</span><div><h3>搜索获客专员</h3><small>已接收经营总管家转交的 2 份资料</small></div></div>
    <div class="rd-docs">${docs.map(([n,s,t])=>`<div>${icon(n,18)}<div><b>${s}</b><small>${t}</small></div></div>`).join('')}</div>
    <p class="rd-note">${icon('FilePenLine',17)}下一步会生成名片草稿。你确认后才会发布。</p>`,btn('dismiss','知道了','primary'))
}
function inspectTeam(){
  openBox('加入申请',`<div class="rd-path">门店设置 ${icon('ChevronRight',13)} 团队管理 ${icon('ChevronRight',13)} 飞扬美发 · 总店</div>
    <div class="rd-request"><div class="rv-recipient"><span class="rv-agent">林</span><div><h3>林悦</h3><small>申请成为门店运营</small></div><span class="push amber">待审核</span></div>
    <details><summary>查看申请信息${icon('ChevronDown',15)}</summary>
    ${cxFacts([['申请门店','飞扬美发 · 总店'],['申请角色','门店运营'],['申请来源','团队邀请链接'],['审核人','门店负责人']])}</details></div>`,
    '<small>示例申请，未变更团队成员</small>'+btn('dismiss','返回会话','primary push'))
}
function inspectObject(c,title){
  const text=esc(c.detail)
  const heading=`<div class="rd-object">${tile(c.glyph)}<div><small>${esc(c.group)}</small><h3>${esc(c.title)}</h3></div></div>`
  const image=c.id==='content_preview'?gxPhoto(4):''
  const content=`${heading}<div class="rd-description">${image}<p>${text}</p></div>`
  const facts=c.rows
  const rows=facts.length?`<section class="rd-facts">${cxFacts(facts)}</section>`:''
  openBox(title,content+rows,btn('dismiss','返回会话','secondary'),536)
}
function inspectAssets(){
  openBox('素材库',`<div class="rd-path">飞扬美发 · 造型与环境</div><div class="rd-assets">${gxLabels.map((t,i)=>`<figure>${gxPhoto(i)}<figcaption>${t}</figcaption></figure>`).join('')}</div>`,
    btn('dismiss','返回选图','primary'),586)
}
function inspectEdit(c,label){
  const shots=c.id==='viral_draft_card'?`<div class="rd-shots">${[0,2,3,1].map(i=>gxPhoto(i)).join('')}</div>`:''
  openBox(label,`<label class="rd-edit" for="exText">${esc(c.title)}</label>${shots}
    <textarea name="refine" aria-label="微调内容" rows="6" id="exText">${esc(c.detail)}</textarea>
    <small>修改仅保留在预览中，不会发布。</small>`,btn('dismiss','取消','sub')+btn('exSave','保存预览','primary'),548)
  $('#exText').focus()
}

// 只有明确选择放弃时才再次确认。保留可选说明，不把查阅详情当成提交结果。
function reconcileNote(){
  return `<details class="reconcile-note"><summary>补充说明或外部单号（可选）</summary>
    <label>外部单号或链接<input autocomplete="off" maxlength="120" name="externalRef"></label>
    <label>核实说明<textarea autocomplete="off" maxlength="500" rows="2" name="note"></textarea></label>
  </details>`
}
commands.dropTask=()=>openBox('确认放弃本次任务？','<p>当前步骤将终止。如有冻结积分，会退还到原账户。放弃后无法撤销。</p>',
  btn('dismiss','取消','secondary')+btn('dropConfirmed','确认放弃任务','danger-btn'),440)
commands.dropConfirmed=()=>{
  closeBox()
  exFinish('已放弃本次任务')
}
