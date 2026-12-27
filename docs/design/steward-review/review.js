const scenes=[
 ['home','新会话','Sparkles','欢迎区、脉搏带与角色意图卡'],['history','会话记录','History','扁平倒序、三态圆点与搜索'],['news','管家播报','Bell','待办事项与经营动态播报'],
 ['approval','邀约审批','SendHorizontal','编辑、派发与回执'],['compliance','合规改写','ShieldCheck','多字段标注、改写与复检'],['markdown','长文与表格','TextQuote','结构化分析与引用'],
 ['references','行内引用','BookOpen','正文展开摘录与完整切片'],
 ['skills','技能选择','Zap','搜索或输入 /'],['connections','连接器','Plug','本轮范围与快捷重连'],['upload','附件上传','Paperclip','能力校验、上传中与失败重试'],
 ['thinking','思考与规划','Activity','进度、暂停和停止'],['decision','双发裁决','ListRestart','发送后排队，可改为补充'],['queued','队列管理','ListChecks','编辑、撤回、补充到当前任务'],['waiting','等待审批','Clock3','暂存补充，等待确认'],
 ['offline','桌面离线','MonitorOff','离线提示与重连指引'],['credits','积分不足','HandCoins','最前置拦截与充值恢复'],
 ['role','无权审批','UsersRound','运营视角只读提示'],['network','网络中断','WifiOff','重连同步与只读核对'],['minutes','MCP 授权','FileText','授权后继续原任务']
]
const reviewGrid=(list)=>`<div class="review-grid">${list.map(([k,t,n,d])=>btn('scene:'+k,`${tile(n)}<span class="stack"><b>${t}</b><small>${d}</small></span>`,'entry',`aria-pressed="${k===state.scene}"`)).join('')}</div>`
function views(){
  openBox('设计视图',`<div class="view-section"><h3>新会话、会话栏与播报</h3>${reviewGrid(scenes.slice(0,7))}</div>
    <div class="view-section"><h3>输入、技能与连接器</h3>${reviewGrid([...scenes.slice(7,10),scenes.at(-1)])}</div>
    <div class="view-section"><h3>思考、排队与补充</h3>${reviewGrid(scenes.slice(10,14))}</div>
    <div class="view-section"><h3>异常、权限与降级</h3>${reviewGrid(scenes.slice(14,-1))}</div>`,
    `<small>离线预览 · 对照真实业务实现</small>${btn("exOpen","A2UI 图鉴（48+16）","secondary")}${btn("policy","附件策略","secondary")}${btn('replay',icon('Play',14)+'流式回放','primary push')}`,760)
}
function news(){
  state.broadcastUnread=0
  $('.newsDot')?.remove()
  $('.briefing')?.setAttribute('aria-label','管家播报')
  const stories=[
    ['approval','周末老客邀约','36 位老客符合条件，等你核对文案。','SendHorizontal','10:20','去确认'],
    ['compliance','新客体验文案','标题里有一处绝对化表述。','ShieldCheck','09:15','去修改'],
    ['analysis','上周经营周报','到店 126 人，比前一周增加 21 人。','ChartSpline','08:30','看分析']
  ]
  const row=([k,t,d,n,time,action])=>btn('scene:'+k,`${tile(n,k==='compliance'?'gold':'')}<span class="fill"><b>${t} <small>${time}</small></b><small>${d}</small></span><span class="blue">${action}</span>${icon('ChevronRight',14)}`,'entry bulletin')
  openBox('管家播报',`<div class="brief-list"><h3>待处理 · 2</h3>${stories.slice(0,2).map(row).join('')}<h3>经营动态</h3>${row(stories[2])}</div>`,btn('openRoutines','管理托管','secondary')+btn('dismiss','关闭','primary push'),600)
}
function example(k){
  const field=$('#prompt')
  if(!field)return
  if(['skills','connections','upload','network'].includes(k)){
    field.value=k==='connections'?prompts.minutes:k==='network'?'把刚才的邀约写得更自然一点。':starters[0][1]
    if(k==='upload'){
      draft.skills=[0];draft.pins=[0];refreshTools()
      attachmentExample()
    }else if(k==='network'){
      $('#trouble').innerHTML=`<div class="row">${icon('WifiOff')}连接已中断，已保留草稿，不会重复提交写操作。${btn('restore','查看进度并重连','link push')}</div>`
      $('.dock').classList.add('disconnected')
    }else requestAnimationFrame(()=>{if(k===state.scene)commands[k]($('[data-do="'+k+'"]'))})
    resizePrompt()
  }
}
function navigate(scene,options={}){
  closeRef()
  if(scene.startsWith('focus/'))return openGallery(scene.split('/')[1],true)
  if(scene==='cards'||scene.startsWith('cards/'))return openGallery(scene.split('/')[1])
  document.body.classList.remove('gallery-open','gallery-index')
  $('#gallery').hidden=true
  $('#history').setAttribute('aria-label','会话记录')
  if(!scenes.some(([k])=>scene===k)&&scene!=='analysis'&&scene!=='estimate')scene='home'
  cancelFlow();hidePop()
  if(modal.open)closeBox()
  const dual=['thinking','decision','queued','waiting'].includes(scene)
  const kind=dual?(scene==='waiting'?'approval':'analysis'):['offline','role','credits'].includes(scene)?'approval':scene
  const isChat=Object.hasOwn(prompts,kind)
  state.scene=scene
  state.active=scene==='news'?'':(options.active||topics.find(t=>t.scene===kind)?.id||'')
  if(scene==='news')state.broadcastUnread=0
  if(!options.active&&kind==='approval'){
    const invite=topics.find(t=>t.id===state.active)
    if(invite){invite.dot='pending';delete invite.receipt;delete invite.submitted}
  }
  state.rail=options.rail??(scene==='history'||!narrow.matches)
  if(!options.active){state.query='';state.filter=0}
  week=0;metric=0;message='';seats=12;creditOK=false;online=false
  draft=emptyDraft()
  resetDelivery()
  history.replaceState(null,'','#'+scene)
  renderShell()
  if(scene==='news'){navigate('home');return news()}
  $('#stage').innerHTML=isChat?layoutChat():startPage()
  bindDock()
  if(!isChat)return example(scene)
  bindFeed()
  if(scene==='thinking')return showThinking()
  if(dual){
    showDecision(scene)
    if(scene==='decision'&&!narrow.matches)$('#prompt').focus({preventScroll:true})
    return
  }
  const activeTopic=topics.find(t=>t.id===state.active)
  const archived=activeTopic?.archived
  const readonly=activeTopic&&!activeTopic.canWrite
  if(!archived&&!readonly&&(options.live||kind==='minutes'))return stream(kind,options.text,options.meta,options.blocked)
  const turn=newTurn(kind,options.text)
  if(!archived&&!readonly&&$('.approval',turn)){
    run={turn,notes:[],waiting:true}
    barStatus()
  }
  if(archived){
    if(kind==='minutes')mcEndEarly(turn,'仅查看记录')
    $$('.turn .below,.turn .feedback,.turn .foot').forEach(n=>n.remove())
    $('#bottom').innerHTML=`<div class="row sub">此会话已归档，恢复后可继续对话${btn('archive:'+activeTopic.id,'恢复会话','secondary push')}</div>`
  }else if(readonly){
    $$('.turn .below,.turn .foot').forEach(n=>n.remove())
    $('#bottom').innerHTML=`<div class="row sub">${icon('LockKeyhole',15)}当前为团队共享只读会话，仅创建人可继续发送消息</div>`
  }
}
Object.assign(commands,{
  views,scene:(el,k)=>k==='news'?news():navigate(k),new:()=>navigate('home',{rail:state.rail&&!narrow.matches}),
  replay:()=>navigate(['references','minutes'].includes(state.scene)?state.scene:'markdown',{live:true}),
  news,
  restore:()=>{$('#trouble').innerHTML='';$('.dock').classList.remove('disconnected');refreshSend();notify('已恢复连接并同步最新进展')},
  settings:()=>openAiPreferenceModal(0),
  comingSoon:el=>pop(el,'coming',`<header><b>即将上线</b>${tool('hide','X','关闭','tiny',15)}</header><p class="mc-picker">经营驾驶舱模块正在建设中，敬请期待。</p>`,230,'left'),
  module:(el,i)=>{
    const map={0:'home',4:'approval'}
    if(map[i])return navigate(map[i])
    openBox(appItems[i][1],'<p>此设计稿聚焦 AI 经营总管家与 48+16 个 A2UI 组件。其他业务模块通过站内白名单路由衔接。</p>',btn('dismiss','留在当前页','secondary')+btn('views','切换设计视图','primary'))
  },
  search:()=>{
    openBox('搜索工作台',search('globalQuery','搜索任务、技能、功能')+`<div class="results">${scenes.map(([k,t,n,d])=>entry('scene:'+k,n,t,d)).join('')}</div><p class="zero" hidden>没有匹配项</p>`)
    $('#globalQuery').oninput=e=>{
      $$('.results button').forEach(b=>b.hidden=!b.textContent.includes(e.target.value.trim()))
      $('.zero',modal).hidden=!!$('.results button:not([hidden])')
    }
    $('#globalQuery').focus()
  }
})
const openers=['attach','connections','skills','web','more','period','filterMenu','notifPop','helpPop','storeMenu','userMenu','comingSoon']
document.addEventListener('click',e=>{
  const el=e.target.closest('button[data-do]')
  if(!el){
    if(!popBox.contains(e.target)&&e.target!==opener)hidePop()
    if(e.target===modal){
      const r=modal.getBoundingClientRect()
      if(e.clientX<r.left||e.clientX>r.right||e.clientY<r.top||e.clientY>r.bottom)closeBox()
    }
    return
  }
  const [name,arg]=el.dataset.do.split(':')
  if(!openers.includes(name)&&name!=='pin'&&name!=='hide')hidePop()
  commands[name]?.(el,arg)
})
document.addEventListener('keydown',e=>{
  if(e.isComposing||modal.open||!$('#gallery').hidden)return
  const key=e.key
  if((e.metaKey||e.ctrlKey)&&key.toLowerCase()==='k'){
    e.preventDefault()
    if(state.rail&&$('#findSession')){$('#findSession').focus();return}
    commands.search();return
  }
  if(!popName)return
  if(key==='Escape'){
    e.preventDefault()
    if(popName==='slash'){$('#prompt').value=$('#prompt').value.replace(/\/[^\s/]*$/,'');resizePrompt()}
    return hidePop(true)
  }
  if(['skills','slash'].includes(popName)&&['ArrowDown','ArrowUp','Enter'].includes(key)){
    e.preventDefault()
    if(key==='Enter'&&e.target.matches('button'))return e.target.click()
    if(key==='Enter')return ($('.hot',popBox)||$('.choices .entry:not([hidden])',popBox))?.click()
    return moveCursor(key==='ArrowDown'?1:-1)
  }
  if(key==='Tab'&&popName==='slash')hidePop()
})
document.addEventListener('focusin',e=>{
  if(popName&&!popBox.contains(e.target)&&e.target!==opener&&!modal.open)hidePop()
})
$('.skip').onclick=e=>{e.preventDefault();$('#prompt')?.focus()}
window.addEventListener('hashchange',()=>navigate(location.hash.slice(1)))
narrow.addEventListener('change',event=>{
  if(event.matches&&state.rail&&state.scene!=='history')showRail(false)
})
window.addEventListener('resize',()=>{drawMast();if(popName)place()})
navigate(location.hash.slice(1))
