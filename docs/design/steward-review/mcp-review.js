// 图鉴中的授权请求与输入框快捷连接相互隔离，均不请求真实服务。
const mcCases={personal:'个人账号',team:'团队 · 老板或店长',member:'团队 · 运营',extra:'追加权限',key:'接口密钥',blocked:'弹窗被拦截',expired:'请求过期',credit:'积分不足',platform:'平台托管'}
let mcCase='personal',mcStep='start'
function mcReset(){
  mcCase='personal'
  mcStep='start'
}
function mcSwitches(){
  return `<div class="mc-cases" role="group" aria-label="预览授权场景">${Object.entries(mcCases).map(([k,label])=>
    btn('mcCase:'+k,label,'',`aria-pressed="${mcCase===k}"`)).join('')}</div>`
}
function mcIdentity(title,scope){
  return `<div class="mc-id"><span class="mc-mark">${icon('FileText',23)}</span>
    <div><h3>${title}</h3><small>MCP 连接器</small></div>
    <small class="mc-scope">${icon(scope==='团队共享'?'UsersRound':'UserRound',14)}${scope}</small></div>`
}
const mcScope=()=>['team','member'].includes(mcCase)?'团队共享':'个人账号'
function mcPermissions(extra){
  const permissions=extra?[['BookOpen','读取文档内容','已可搜索文档，本次还需要查看纪要正文。']]:
    [['FolderSearch','搜索文档','找到本周的例会纪要'],['BookOpen','读取文档内容','提取待办、负责人和截止时间']]
  return `<div class="mc-perms">${permissions.map(([n,t,d])=>`<div>${icon(n,17)}<b>${t}</b><span>${d}</span></div>`).join('')}</div>`
}
function mcRequest(type=mcCase){
  const member=type==='member',key=type==='key',extra=type==='extra'
  const title=key?'配置协作文档密钥':extra?'追加协作文档读取权限':'连接协作文档'
  const identity=mcIdentity(title,type==='personal'?'个人账号':mcScope())
  const cancel=btn('mc:denied','暂不授权','sub')
  if(member)return [identity+'<p>团队尚未连接协作文档。请老板或店长在「数字员工 → 连接器」中完成授权。</p>',
    cancel+btn('mcReminder',icon('Copy',15)+'复制提醒','secondary')]
  if(key)return [identity+`<p>使用协作文档的接口密钥来读取例会纪要。</p>
    <div class="mc-key">${icon('LockKeyhole',16)}${mcStep==='filled'?'••••••••••••　示例密钥':'预览不接收真实密钥'}
    ${btn('mc:'+(mcStep==='filled'?'start':'filled'),mcStep==='filled'?'清除':'填入示例','link push')}</div>`,
    cancel+btn('mc:done','保存并继续','primary',mcStep==='filled'?'':'disabled')]
  return [identity+mcPermissions(extra)+(type==='team'?'<p>将为当前团队建立共享连接，请核对授权账号。</p>':''),
    cancel+btn('mc:open','一键授权'+icon('ArrowUpRight',15),'primary')]
}
function mcWaiting(chat=false){
  const blocked=!chat&&(mcStep==='blocked'||(exMode===1&&mcCase==='blocked'))
  const message=blocked?'浏览器拦截了授权窗口。请通过下方链接继续。':'请在协作文档的授权页确认，完成后我会继续整理待办。'
  return [mcIdentity('等待协作文档授权',chat?'个人账号':mcScope())+`<p role="status">${message}</p>${blocked?btn('mc:reopen','打开协作文档授权页'+icon('ArrowUpRight',13),'link'):''}`,
    btn('mcPoll','已完成，刷新状态','sub')+(blocked?'':btn('mc:reopen','重新打开授权页'+icon('ArrowUpRight',14),'primary'))]
}
function mcContent(){
  if(mcCase==='platform')return ['<h3>协作文档 · 平台托管</h3><p>请联系平台运维完成配置后再试。</p>',btn('mc:denied','暂不授权','sub')].map((s,i)=>mcStep==='denied'?(i?'':'<p>已取消授权请求</p>'):s)
  if(exMode===1){
    if(mcCase==='credit')return ['<h3>未启动任务</h3><p>补足积分后可重试。</p>','']
    if(mcCase==='member')return ['<h3>等待团队授权</h3><p>提醒可复制后自行转发。</p>','']
    if(mcCase==='key')return ['<h3>已保存接口密钥</h3><p>正在继续整理待办。</p>','']
    if(mcCase==='expired')return ['<h3>已重新发起请求</h3><p>请在新的授权请求中确认权限。</p>','']
    return mcWaiting()
  }
  if(mcStep==='denied')return ['<h3>已取消授权</h3><p>未读取例会纪要，本次整理已取消。</p>','']
  if(mcStep==='done')return [
    `<div class="mc-done">${icon('CircleCheck',20)}协作文档已授权</div><p>正在继续整理本周例会的待办。</p>`,'']
  if(mcStep==='waiting'||mcStep==='blocked')return mcWaiting()
  if(mcCase==='expired')return [mcIdentity('协作文档授权请求已过期',mcScope())+'<p>重新发起请求后，可以继续刚才的任务。</p>',btn('mcCase:personal','重新发起授权','primary')]
  if(mcCase==='credit')return ['<h3>积分不足</h3><p>本次任务需要 30 积分，当前可用 18 积分。尚未发起授权。</p>',btn('mcBilling','前往充值','primary')]
  return mcRequest()
}
function mcCard(){
  const [content,actions]=mcContent()
  const footer=exMode>1?'<footer><small>当前会话只读</small></footer>':actions?`<footer>${actions}</footer>`:''
  return `<section class="exhibit mc-card" data-id="connector_auth" aria-label="协作文档授权">
    <div class="ex-body"${exMode>1?' inert':''}>${content}</div>${footer}</section>`
}
function mcLead(){
  if(mcCase==='platform')return ''
  if(mcStep==='done'||mcStep==='denied'||exMode===1||['credit','expired'].includes(mcCase))return ''
  return '<p>我需要访问协作文档，才能从本周例会纪要里整理待办。</p>'
}
// 用独立弹窗演示服务回调。关窗和刷新都不代表授权成功。
function mcProvider(quick,chat=false){
  const finish=quick?'mcQuick:':chat?'mcChat:':'mc:'
  const hint=quick?'重新连接后将刷新可用工具，不会发送草稿。':'授权后将回到这条会话，继续整理例会待办。'
  openBox('服务方授权页 · 离线预览',
    mcIdentity('允许灵枢访问协作文档？',quick?'个人账号':(chat?'个人账号':mcScope()))+
    mcPermissions(!quick&&!chat&&mcCase==='extra')+'<p class="mc-hint">'+hint+'</p>',
    btn(finish+'denied','拒绝','sub')+btn(finish+'done','模拟同意授权','primary'),504)
}
function mcTransition(el,k){
  if(modal.open)closeBox()
  const blocked=k==='open'&&mcCase==='blocked'
  const external=!blocked&&['open','reopen'].includes(k)
  mcStep=blocked?'blocked':external?'waiting':k
  exRender()
  if(external)return mcProvider(false)
  const card=$('.mc-card')
  card.tabIndex=-1
  card.focus({preventScroll:true})
  card.scrollIntoView({block:'nearest'})
  $('#live').textContent=card.innerText
}
function mcQuick(el,k){
  closeBox()
  if(k==='done'){
    // 自动模式纳入新增的可用连接。自选范围不因授权而扩大。
    mcConnected()
  }
  connectionMenu($('[data-do="connections"]'))
  notify(k==='done'?'协作文档已重新连接':'未重新连接')
}
function mcBilling(){
  openBox('算力与账单','<div class="rd-summary"><h3>可用积分　18</h3><p>本次需要 30 积分，还差 12 积分。离线预览不发起支付。</p></div>',btn('dismiss','返回会话','secondary'),440)
}
Object.assign(commands,{
  mc:mcTransition,mcQuick,mcBilling,
  mcCase:(el,k)=>{
    mcCase=k
    mcStep='start'
    exRender()
    $('[data-do="mcCase:'+k+'"]').focus({preventScroll:true})
  },
  mcReminder:el=>copyTo(el,'你好，团队共享连接器「协作文档」尚未完成授权，请前往灵枢 AI「数字员工 → 连接器」完成授权，以便团队继续使用相关能力。'),
  mcPoll:()=>notify('仍在等待协作文档返回授权结果'),
  mcManage:()=>openBox('数字员工 · 连接器',`<div class="rd-docs">${connectors.map(([glyph,title],i)=>
    `<div>${icon(glyph,18)}<div><b>${title}</b><small>${readyIds().includes(i)?'已连接':'授权已过期'}</small></div></div>`).join('')}</div>`,btn('dismiss','返回会话','secondary'))
})

// 同一张授权卡放回实际的聊天版式。等待服务回调时留在本轮，避免用审批动作代替授权。
const mcExcluded=d=>d.pins.length!==readyIds().length&&!d.pins.includes(2)
function mcConnected(){
  const auto=draft.pins.length===readyIds().length
  previewConnected=true
  if(auto)draft.pins=readyIds()
  refreshTools()
}
function mcInline(waiting=false){
  const [body,buttons]=waiting?mcWaiting(true):mcRequest('personal')
  return `<section class="exhibit mc-card arrive" aria-label="协作文档授权">
    <div class="ex-body">${body}</div><footer>${buttons.replaceAll('data-do="mc:','data-do="mcChat:')}</footer></section>`
}
function mcRead(turn){
  const answer=$('.answer',turn)
  const result=[
    '<p>从《本周门店例会纪要》整理出 <b>2 项待办</b>。</p>',
    '<p><b>周三前 · 林瑜</b>　确认周末值班表，标出可加约时段。</p>',
    '<p><b>周五前 · 汪小帅</b>　核对回访名单，去掉已经预约的顾客。</p>'
  ]
  return thoughtFrames(turn).slice(1).concat(result.map(line=>[340,()=>answer.insertAdjacentHTML('beforeend',line)]))
}
function mcFrames(turn){
  const answer=$('.answer',turn)
  const start=thoughtFrames(turn).slice(0,1)
  if(turn.dataset.blocked)return start.concat([[300,()=>{
    answer.innerHTML='<p>本轮没有启用协作文档，我无法读取纪要。可以直接粘贴正文，或在输入框的连接器中恢复自动选择后重新发送。</p>'
    mcEndEarly(turn,'未访问协作文档')
  }]])
  if(previewConnected)return start.concat(mcRead(turn))
  return start.concat([[440,()=>{
    turn.dataset.step=1
    $('.rail-detail',turn).hidden=true
    $('.flow-title',turn).setAttribute('aria-expanded','false')
    answer.innerHTML='<p>我需要访问协作文档，才能从本周例会纪要里整理待办。</p>'+mcInline()
  }]])
}
function mcHold(){
  run.waiting=true
  barStatus()
  follow()
}
function mcEndEarly(turn,label){
  $('.process',turn).dataset.status='stopped'
  $('.flow-title span',turn).textContent=label
  $('.rail-detail',turn).hidden=true
  $('.flow-title',turn).setAttribute('aria-expanded','false')
}
commands.mcChat=(el,k)=>{
  if(modal.open)closeBox()
  const turn=run?.turn
  if(!run?.waiting||turn.dataset.kind!=='minutes')return
  if(k==='open'||k==='reopen'){
    $('.mc-card',turn).outerHTML=mcInline(true)
    follow()
    return mcProvider(false,true)
  }
  run.waiting=false
  const answer=$('.answer',turn)
  if(k==='denied'){
    answer.innerHTML='<p>已取消授权，未读取例会纪要。</p>'
    mcEndEarly(turn,'未授权')
    run.notes.filter(item=>!item.applied).forEach(item=>{item.label.textContent='未生效';item.applied=true})
  }else{
    mcConnected()
    answer.innerHTML=`<div class="mc-done" role="status">${icon('CircleCheck',17)}协作文档已授权，继续整理待办</div>`
    run.frames=mcRead(turn)
  }
  if(k==='denied'){
    run=null
    barStatus()
    follow()
    return drainQueue()
  }
  barStatus()
  follow()
  advance()
}
