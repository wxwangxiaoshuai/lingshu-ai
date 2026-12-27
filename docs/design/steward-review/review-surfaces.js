// 确认、回执、导航和引用分别表达不同的意图。只在需要做决定时显示确认按钮。
const focusIds=['connector_auth','plan_board','handoff_receipt','temp_hire_confirm','system_op_confirm','deep_link_nav','kb_citations','web_sources']
const inlineSource=c=>c.id==='web_sources'||c.id==='kb_citations'
const reviewCases=()=>focusIds.map(id=>exBusiness.find(c=>c.id===id))
const workStages=[
 ['补齐门店地址','已核对飞扬美发总店的商圈与营业地址。','已完成'],
 ['核对搜索结果','检查顾客搜索“华阳烫发”时能否找到总店。','进行中'],
 ['同步门店名片','核对营业时间与预约入口，再提交同步。','待开始'],
 ['实测推荐结果','对比更新前后的推荐结果，记录变化。','待开始']
]
function stageLine(){
  return `<ol class="rv-stages">${workStages.map(([name,desc,status],i)=>`<li>
    <span>${i?i+1:icon('Check',14)}</span><div><b>${name}</b><p>${desc}</p></div><small>${status}</small></li>`).join('')}</ol>`
}
let planExpanded=false
function togglePlan(){
  planExpanded=!planExpanded
  exRender()
  $('[data-do="exSecondary"]').focus()
}
function rvPlan(c){
  return `<div class="rv-lead">${icon('ListChecks',20)}<h3>${c.title}</h3><small class="push">已完成 1 / 4 步</small></div>
    <div class="rv-bars" aria-hidden="true"><i></i><i></i><i></i><i></i></div>
    <div class="rv-current">${icon('CircleDot',15)}正在核对搜索结果</div>${planExpanded?stageLine():''}`
}
function rvHandoff(){
  return `<div class="rv-recipient"><span class="rv-agent">${icon('RadioTower',23)}<i>${icon('Check',10)}</i></span>
    <div><h3>搜索获客专员</h3><small>经营总管家转交 · 门店名片优化</small></div>
    <span class="rv-ok">已接收</span></div>
    <div class="rv-transfer">
     <div>${icon('FolderOpen')}<span>已交接</span><b>门店档案、首诊报告</b></div>
     <div>${icon('FilePenLine')}<span>待交付</span><b>名片草稿</b></div>
    </div>`
}
function rvHire(){
  return `<div class="rv-job">
    <div><small class="rv-kicker">${icon('PenTool',15)}设计专员<span>单次协作</span></small>
      <h3>春季活动封面</h3><p>为飞扬美发制作 1 张活动封面</p></div>
    <div class="rv-art">${gxPhoto(4,'春季活动封面构图参考')}<small>参考图</small></div>
    </div>`
}
function inviteArt(){
  return `<svg aria-hidden="true" class="rv-mail" width="96" height="82" viewBox="0 0 100 88">
    <g transform="rotate(8 50 45)">
      <path d="M10 34L46 9Q50 6 54 9L90 34V71H10Z" fill="var(--action)"/>
      <rect x="18" y="12" width="64" height="59" rx="5" fill="var(--paper)" stroke="var(--edge)"/>
      <use href="#logo1" x="37" y="15" height="26" width="26"/>
      <path d="M30 42H70M37 48H63" stroke="var(--ref-wb-line-paper)" stroke-width="2.5" stroke-linecap="round"/>
      <path d="M10 34L50 56L90 34V72Q90 78 84 78H16Q10 78 10 72Z" fill="var(--ref-wb-cobalt-1)"/>
      <path d="M11 75L45 54Q50 50 55 54L89 75Q88 78 83 78H16Q12 78 11 75" fill="var(--brand)"/>
    </g>
    <path d="M84 7V19M78 13H90" stroke="var(--ref-wb-sun)" stroke-linecap="round" stroke-width="3"/>
    <circle cx="9" cy="24" r="2.4" fill="var(--accent)"/>
  </svg>`
}
function rvInvite(){
  return `<div class="rv-job"><div><small class="rv-kicker">${icon('UserRoundPlus')}邀请新成员</small>
      <h3>门店运营</h3><p>飞扬美发 · 总店</p></div>${inviteArt()}</div>
    <div class="rv-rules"><span>${icon('Clock3',15)}链接 7 天内有效</span><span>${icon('ShieldCheck',16)}负责人审核后加入</span></div>`
}
function rvNav(){
  return `<span class="rv-link-content"><span class="rv-agent">${icon('UsersRound',22)}</span>
      <span><b>加入申请</b><small>飞扬美发 · 总店　/　团队管理</small></span>${icon('ArrowUpRight',20)}</span>`
}
const rvBodies={plan_board:rvPlan,handoff_receipt:rvHandoff,temp_hire_confirm:rvHire,system_op_confirm:rvInvite,deep_link_nav:rvNav}
function rvFooter(c){
  if(exMode)return exFooter(c)
  if(c.id==='deep_link_nav')return ''
  if(c.id==='handoff_receipt')return `<footer><small>发布前需你确认</small>${btn('exAction','交接详情'+icon('ChevronRight',14),'link push')}</footer>`
  if(c.id==='plan_board')return `<footer>${btn('exSecondary',(planExpanded?'收起步骤':'展开步骤')+icon(planExpanded?'ChevronUp':'ChevronDown',14),'link',`aria-expanded="${planExpanded}"`)}${btn('exAction','查看完整计划','secondary push')}</footer>`
  const cost=c.id==='temp_hire_confirm'?'<span class="rv-cost">预计消耗 <b>20</b> 积分</span>':''
  return `<footer>${cost}${btn('exSecondary','取消','sub push')}${btn('exAction',c.action,'primary')}</footer>`
}
function rvPanel(c){
  const isNav=c.id==='deep_link_nav'
  const content=rvBodies[c.id](c)
  const body=isNav&&!exMode?btn('exAction',content,'rv-link','aria-label="打开飞扬美发总店的加入申请"'):content
  return `<section class="exhibit rv-panel" data-id="${c.id}" aria-label="${c.title}">
    <div class="ex-body">${body}</div>${rvFooter(c)}</section>`
}
function rvResult(c,message){
  const canceled=message.startsWith('已取消')
  const result={
    system_op_confirm:['邀请链接已生成','飞扬美发 · 门店运营 · 7 天内有效。申请后由负责人审核。'],
    temp_hire_confirm:['已确认本次协作','等待执行结果，尚未收到设计稿。'],
    handoff_receipt:['交接资料已核对','搜索获客专员已收到门店档案和首诊报告。'],
    plan_board:['已完成 1 / 4 步','正在核对搜索结果。'],
    deep_link_nav:['已查看加入申请','未更改成员权限。']
  }
  const [title,detail]=canceled?['已取消',c.id==='system_op_confirm'?'未生成链接，也未邀请成员。':'未开始设计，未消耗积分。']:result[c.id]
  return `<div class="ex-receipt rv-result ${canceled?'is-canceled':''}" role="status">
   ${icon(canceled?'X':'CircleCheck',22)}<div><b>${title}</b><small>${detail}</small></div>${btn('exState:0','重新查看','link push')}</div>`
}
