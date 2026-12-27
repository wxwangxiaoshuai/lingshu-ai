// 图鉴独立于当前会话：覆盖 48 张业务卡 + 16 个基础原语，每张卡均按真实状态机切换，告别虚构的全局断线态。
const bxNames=['纵向布局','横向布局','卡片容器','分隔线','选项卡','正文','标题','状态标签','指标','数据表格','列表','提示','操作按钮','文本输入','单项选择','复选框']
const bxTitles=['纵向容器（Column）','横向容器（Row）','白底卡片（Card）','分隔线（Divider）','选项卡（Tabs）','正文语义（Text）','标题层级（Heading）','五色状态标签（Badge）','纯数值指标（Metric）','纯文本表格（Table）','有序 / 无序列表（List）','四色提示条（Callout）','受控按钮（Button）','文本输入（TextField）','单项选择（Select）','单个复选框（Checkbox）']
const exBasic=exBasicIds.map((id,i)=>({
  id,name:bxNames[i],title:bxTitles[i],group:i<5?'布局':i<12?'信息展示':'输入与操作',
  basic:true,kinds:id==='Button'?['AGENT_CONTINUE']:['LOCAL_UI'],
  states:[['default','真实变体与交互']],
  glyph:['ListOrdered','PanelsTopLeft','PanelTop','PanelTop','Layers2','TextQuote','BookOpen','BadgeCheck','ChartSpline','TableProperties','ListChecks','CircleAlert','MousePointerClick','Pencil','ChevronDown','CircleCheck'][i]
}))
const exAll=exBusiness.concat(exBasic)
const kindLabels={LOCAL_UI:'LOCAL_UI · 本地',INSPECT_NAV:'INSPECT_NAV · 检视/路由',AGENT_CONTINUE:'AGENT_CONTINUE · 续聊',DIRECT_API:'DIRECT_API · 白名单直调',HITL_DECISION:'HITL_DECISION · 审批裁决'}
let exItem,exMode=0,exType=0,exQuery='',exMatches='',exMessage=''
const exChapter=()=>[exBusiness,exBasic,exBusiness.filter(x=>x.fresh),reviewCases()][exType]

function openGallery(key,focusGroup=false){
  closeRef()
  if(modal.open)closeBox()
  hidePop()
  exQuery=''
  exItem=exAll.find(c=>c.id===key)||exBusiness.find(c=>c.id==='hitl_approval')
  exType=focusGroup&&focusIds.includes(exItem.id)?3:exItem.basic?1:0
  document.body.classList.add('gallery-open')
  $('#gallery').hidden=false
  $('#gallery').innerHTML=`<aside class="ex-index">
   <div class="ex-brand row">${bird(30)}<h1>A2UI 图鉴</h1>${tool('exIndex','X','关闭目录','ex-mobile push')}</div>
   ${search('exQuery','查找组件、功能或标识')}
   <div class="ex-segments" id="exTypes"></div>
   <div id="exList"></div>
   </aside><main class="ex-stage">
   <div class="ex-toolbar row">${btn('exIndex',icon('ListFilter')+'目录','ex-mobile')}
   ${btn('exBack',icon('ArrowLeft',15)+'返回工作台','sub')}
   <div class="push row">${tool('exMove:-1','ChevronLeft','上一个组件')}<span id="exNum"></span>${tool('exMove:1','ChevronRight','下一个组件')}</div></div>
   <div class="ex-scroll"><article id="exCanvas"></article></div></main>`
  $('#exQuery').oninput=e=>{exQuery=e.target.value.trim().toLowerCase();exList()}
  exList();exSelect(exItem.id)
}
function exList(){
  $('#exQuery').placeholder=['搜索 48 张业务卡片或标识…','搜索 16 个基础原语或标识…','搜索新增卡片或标识…','搜索核心精修…'][exType]
  $('#exTypes').innerHTML=['业务 '+exBusiness.length,'基础 '+exBasic.length,'新增 '+exBusiness.filter(c=>c.fresh).length,'精修'].map((s,i)=>btn('exType:'+i,s,'',`aria-pressed="${exType===i}"`)).join('')
  const groups=new Map()
  const source=exChapter()
  source.filter(c=>[c.name,c.id,c.group,c.title,c.question||''].join(' ').toLowerCase().includes(exQuery)).forEach(c=>{
    const name=exType===3?'核心精修':c.group
    if(!groups.has(name))groups.set(name,[])
    groups.get(name).push(c)
  })
  exMatches=[...groups.values()].flat()
  $('#exList').innerHTML=[...groups].map(([g,list])=>`<h3>${g} <small>${list.length}</small></h3>`+list.map(c=>
    btn('exSelect:'+c.id,icon(c.glyph,16)+c.name+(c.fresh?'<span class="ex-new">新增</span>':''),'',`title="${c.id}" aria-current="${c===exItem}"`)).join('')).join('')||'<p class="zero">没有匹配组件</p>'
  exCount()
}
function exCount(){
  const i=exMatches.indexOf(exItem)
  $('#exNum').textContent=i<0?'共 '+exMatches.length+' 项':String(i+1).padStart(2,'0')+' / '+exMatches.length
  $$('[data-do^="exMove:"]').forEach(b=>b.disabled=!exMatches.length)
}
function exSelect(id){
  mcReset()
  planExpanded=false
  exItem=exAll.find(c=>c.id===id)||exBusiness[0]
  if(!exChapter().includes(exItem)){
    exType=exItem.basic?1:0
    exQuery='';if($('#exQuery'))$('#exQuery').value='';exList()
  }
  document.body.classList.remove('gallery-index')
  history.replaceState(null,'',(exType===3?'#focus/':'#cards/')+id)
  $$('#exList button').forEach(b=>b.setAttribute('aria-current',b.dataset.do==='exSelect:'+id))
  $('#exList [aria-current=true]')?.scrollIntoView({block:'nearest'})
  exCount()
  exRender(0)
}
function exPanel(c){
  const list=c.states||[['default','默认']]
  const st=(list[exMode]||list[0])[0]
  if(c.basic){
    return `<section class="exhibit" data-id="${c.id}">
      <div class="ex-title">${tile(c.glyph)}<h2>${esc(c.title)}</h2>${sf('blue','lingshu.basic')}</div>
      <div class="ex-body">${basicBody(c.id)}</div>
    </section>`
  }
  if(c.id==='connector_auth'){
    if(st==='skeleton')return stSkeleton(c)
    exMode=st==='waiting'?1:st==='readonly'?2:0
    return mcCard()
  }
  return renderBusinessCard(c,st)
}
function exRender(mode=0){
  closeRef()
  const c=exItem
  const list=c.states||[['default','默认']]
  exMode=Math.max(0,Math.min(+mode,list.length-1))
  const states=list.map(([,label],i)=>btn('exState:'+i,label,'',`aria-pressed="${exMode===i}"`)).join('')
  const kinds=(c.kinds||[]).map(k=>`<span class="kind-chip">${esc(kindLabels[k]||k)}</span>`).join('')
  $('#exCanvas').innerHTML=`<div class="ex-meta">
   <div><small>${c.basic?'lingshu.basic 基础原语':'lingshu.business 业务卡片'}　/　${c.group}</small><h2>${c.name}</h2><code>${c.id}</code>
   <div class="kind-row">${kinds}</div></div>
   </div>
   <div class="ex-state-strip" role="group" aria-label="真实状态切换">${states}</div>
   ${c.id==='connector_auth'&&exMode<2?mcSwitches():''}
   <div class="ex-conversation">${c.question?`<div class="bubble">${esc(c.question)}</div>`:''}
    <div class="ex-reply row">${bird(25)}<b>灵枢</b>${btn('exReplay',icon('Play',13)+'流式回放','link push')}</div>
    ${c.id==='connector_auth'?mcLead():c.subtitle?`<p>${esc(c.subtitle)}</p>`:''}
    ${exPanel(c)}
   </div><div class="ex-note">100% 对照 packages/shared/src/a2ui-catalog.ts 与 packages/ui/src/ai/ 真实实现 · 离线预览不触发真实扣费或派发</div>`
  $('.ex-scroll').scrollTop=0
  exMessage=''
}
function exFinish(text){
  notify(text)
}
function exAction(){
  const c=exItem
  if(c.id==='plan_board')return inspectPlan()
  if(c.id==='credit_insufficient')return mcBilling()
  if(c.id==='handoff_receipt')return inspectTransfer()
  if(c.id==='deep_link_nav')return inspectTeam()
  notify('动作预览：'+c.name)
}
function exSecondary(){
  const c=exItem
  if(c.id==='map_lead_radar')return openBox('扫街路线规划与外勤作战单',cxRoute()+'<p>从飞扬美发（总店）出发，依次拜访花屿花艺（380m）、拾光摄影（820m）、白露礼服（1.6km），支持一键拉起高德 / 百度导航。</p>',btn('dismiss','关闭','primary'),620)
  notify('次操作预览：'+c.name)
}
Object.assign(commands,{
  exOpen:()=>openGallery(),
  exBack:()=>{
    closeRef()
    document.body.classList.remove('gallery-open','gallery-index')
    $('#gallery').hidden=true
    $('#gallery').replaceChildren()
    if(!$('#stage').childElementCount)return navigate('home')
    history.replaceState(null,'','#'+state.scene)
    $('.catalog-key')?.focus({preventScroll:true})
  },
  exIndex:()=>document.body.classList.toggle('gallery-index'),
  exType:(el,k)=>{
    exType=+k;exQuery='';$('#exQuery').value=''
    exList();if(exMatches[0])exSelect(exMatches[0].id)
    if(innerWidth<=760)document.body.classList.add('gallery-index')
  },
  exSelect:(el,k)=>exSelect(k),
  exMove:(el,d)=>{
    const i=exMatches.indexOf(exItem)
    if(exMatches.length)exSelect(exMatches[(Math.max(i,0)+Number(d)+exMatches.length)%exMatches.length].id)
  },
  exState:(el,k)=>{mcStep='start';exRender(+k)},
  exAction,exSecondary,
  exReplay:()=>{
    mcStep='start'
    exRender(exMode)
    if(reduce.matches)return
    const card=$('.exhibit,.st-capsule,.ex-receipt')
    card?.animate([{opacity:0,transform:'translateY(8px)'},{opacity:1,transform:'none'}],{duration:260,easing:'ease-out'})
  }
})
document.addEventListener('keydown',e=>{
  if($('#gallery').hidden||modal.open||e.isComposing||e.defaultPrevented)return
  if(e.key==='Escape'&&e.target.id==='exQuery'){e.target.blur();return}
  if(e.key==='Escape')return document.body.classList.contains('gallery-index')?commands.exIndex():commands.exBack()
  if(e.target.closest('input,textarea,button,summary,select'))return
  if(['ArrowLeft','ArrowRight'].includes(e.key))commands.exMove(null,e.key==='ArrowLeft'?-1:1)
})
