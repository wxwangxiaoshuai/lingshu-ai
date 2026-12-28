// 本页所有动作仅在本地预览，不读取附件内容，也不发起对话、授权或支付。
for(const el of document.querySelectorAll('[data-icon]'))el.insertAdjacentHTML('afterbegin',icon(el.dataset.icon))
const dialog = $('dialog')
const pop = $('#popover')
let timer
function announce(message){
  clearTimeout(timer)
  $('#toast').hidden=false
  $('#toast').textContent=message
  timer=setTimeout(()=>$('#toast').hidden=true,2800)
}
function createButton(label,handler,style=''){
  const el = document.createElement('button')
  el.textContent=label
  el.className=style
  el.onclick=handler
  return el
}
function modal(title,content,actions=[]){
  $('#dialog-title').textContent=title
  $('#body').innerHTML=content
  $('#buttons').replaceChildren(...actions.map(([label,handler],i)=>
    createButton(label,()=>{dialog.close();handler?.()},i===actions.length-1 && handler?'primary':'')))
  if(!dialog.open)dialog.showModal()
  $('#close').focus()
}
$('#close').onclick=()=>dialog.close()
function row(symbol,title,detail,select){
  const button = createButton('',()=>{dialog.close();select()},'row')
  button.innerHTML=icon(symbol,18)+`<span>${title}<small>${detail}</small></span>`
  $('#body').append(button)
}

function previewSettings(){
  const next = {...config}
  modal('设计预览','<small>切换示例身份和状态。所有操作仅在本页演示，不会修改真实账号或扣费。</small>',
    [['取消'],['查看效果',()=>applyPreview(next)]])
  const headings = {view:'首屏布局',stage:'使用场景',role:'角色',trade:'门店行业',scope:'门店范围'}
  for(const [key,items] of Object.entries(options)){
    const group = document.createElement('fieldset')
    group.innerHTML='<legend>'+headings[key]+'</legend>'
    for(const [value,label] of Object.entries(items)){
      const pick = createButton(label,()=>{
        next[key]=value
        for(const other of group.querySelectorAll('button'))other.setAttribute('aria-pressed',String(other===pick))
      })
      pick.setAttribute('aria-pressed',String(next[key]===value))
      group.append(pick)
    }
    $('#body').append(group)
  }
  $('#body').insertAdjacentHTML('beforeend','<small>本页使用 HarmonyOS Sans SC 字体 · <a href="fonts/LICENSE.txt" target="_blank" rel="noopener">字体许可</a></small>')
}
function applyPreview(next){
  const roleChanged = config.role!==next.role
  const stageChanged = config.stage!==next.stage
  const exampleChanged = config.trade!==next.trade||config.view!==next.view||roleChanged
  const sample = text.value===profile||text.value===checkCopy()
  Object.assign(config,next)
  if(roleChanged) state.goal=initialGoal()
  if(stageChanged){
    state.checkedCopy=false
    state.connected=false
    state.previous=''
    state.draftStep=undefined
  }
  if(stageChanged&&(!text.value||sample))prepareExample()
  else if(config.stage==='low'&&exampleChanged&&sample)prepareExample()
  state.expand=false
  state.reopened=false
  saveView()
  loadView()
}
$('#demo').onclick=previewSettings
function resume(message){
  config.stage=experienced()?'daily':'first'
  saveView()
  updateDraft()
  text.focus()
  announce(message)
}
function creditPreview(){
  modal('订阅与账本','<p>充值后，回来检查草稿，再按发送。</p><small>设计预览只展示积分恢复后的状态，不会创建订单或发起支付。</small>',
    [['返回编辑'],['模拟积分到账',()=>resume('积分已恢复，草稿未发送')]])
}
function reconnect(){resume('已恢复连接，请确认后发送')}
function connectTool(){
  if(state.connected){
    modal('电脑助手已连接','可以从视频评论中筛选有到店意向的顾客。',[['返回'],['填入示例',()=>fillDraft(questions().leads[1][3])]])
    return
  }
  if(config.role==='operator'){
    modal('连接工具','请联系老板或店长接入电脑助手。你可以先试试文案合规检查。',[['返回'],['填入文案示例',()=>fillDraft(checkCopy())]])
    return
  }
  modal('连接电脑助手','<p>在门店电脑上打开助手，完成绑定后，就能从视频评论里筛选有意向的顾客。</p><small>这里演示连接成功后的首页。正式入口在「设置」中的「电脑助手」。</small>',
    [['暂不连接'],['模拟已连接',()=>{state.connected=true;drawSteps();showGoal(state.goal);announce('已连接电脑助手（预览）')}]])
}
function showActivity(){
  modal('当前任务','<small>以下为演示数据</small><p>门店地图体检 · 正在核对门店信息</p>'+
    (config.role==='operator'?'':'<p>周末活动海报 · 待审批</p><p>老客回访消息 · 待审批</p>'))
}
function sendPreview(){
  if(blocked())return
  const message = text.value.trim()
  const preset = Object.values(questions()).flat().find(item=>item[3]===message)
  const needs = preset?.[4]
  if(needs==='需连电脑助手'){
    modal('需要电脑助手','筛选视频评论前，请先连接门店电脑。草稿已保留。',[['返回编辑'],['查看接入方式',connectTool]])
    return
  }
  if(needs==='需连企微'){
    modal('需要连接企微','<p>读取顾客记录或交给员工发送前，需要先连接企微。你也可以先用手头的信息起草内容。</p><small>当前为预览，未读取客户数据。</small>',[['返回编辑'],['先起草',()=>fillDraft('先根据我提供的信息写一份草稿，不读取顾客记录，也不要对外发送。需求是「'+message+'」')]])
    return
  }
  const response = message===profile?'先聊聊你的店。主要经营什么产品或服务？':
    message===checkCopy()?'先核对宣传语中的承诺和比较用词。可以补充具体的产品和服务范围吗？':
    '你最希望这次解决什么具体问题？可以再补充一点门店情况。'
  modal('对话预览','<small>以下是示例回复，没有调用 AI 或对外发送。</small><p class="bubble"></p><p></p>',
    [['返回编辑'],['新会话',()=>{
      // 只有体验过宣传语检查才点亮对应步骤，其他对话不计入。
      if(state.draftStep===1||message===checkCopy())state.checkedCopy=true
      state.last=message
      state.previous=''
      state.draftStep=undefined
      state.references=[]
      text.value=''
      drawReferences()
      text.focus()
    }]])
  $('.bubble').textContent=message||'已选择附件'
  $('#body p:last-child').textContent=response
}
$('#send').onclick=sendPreview
$('#voice').onclick=()=>modal('语音输入','<p>录音完成后可直接发送语音。</p><small>预览不申请麦克风权限，不会录音或发送。</small>')
$('#think').onclick=event=>{
  const el=event.currentTarget
  el.setAttribute('aria-pressed',String(el.getAttribute('aria-pressed')!=='true'))
}
$('#location').onclick=()=>{
  modal('切换门店','<small>以下为示例门店。切换后会开启新会话，并清空当前草稿。</small>')
  for(const store of ['湖滨店','滨江店']){
    if(store===state.store)continue
    row('Store',store,'切换至该门店',()=>{
      state.store=store
      state.references=[]
      state.previous=''
      state.draftStep=undefined
      state.last=''
      text.value=''
      loadView()
      drawReferences()
    })
  }
}
const panels = {
  history(){
    modal('历史会话','<p>本次预览还没有历史会话。</p>')
    if(state.last){
      $('#body').replaceChildren()
      row('History','上一次提问','重新填入，修改后发送',()=>fillDraft(state.last))
    }else if(experienced()){
      $('#body').replaceChildren()
      row('History','周末到店活动','示例会话 · 重新填入提问',()=>fillDraft(questions().content[2][3]))
    }
  },
  settings(){
    modal('管家设置','<small>当前仅演示与首屏相关的偏好设置。</small>')
    row('Store','经营画像','通过对话介绍门店，帮助管家了解产品和客群',()=>fillDraft(profile))
    if($('#guide').hidden)row('ListChecks','显示新手起步','重新查看三个起步步骤',()=>{
      state.reopened=true
      $('#guide').hidden=false
      $('#restore').hidden=true
      drawSteps()
    })
  },
  brief(){
    modal('管家播报',config.stage==='active'?'<p>有任务正在进行。</p>':'<p>暂无新播报。</p>')
    if(config.stage==='active')row('Activity','查看当前任务','查看进度与待办',showActivity)
  }
}
for(const b of document.querySelectorAll('[data-open]'))b.onclick=panels[b.dataset.open]

function addRef(kind,label){
  if(!state.references.some(r=>r.label===label))state.references.push({kind,label})
  drawReferences()
  text.focus()
}
function drawReferences(){
  const symbols={skill:'Zap',file:'FileText',connector:'Plug'}
  $('.references').hidden=!state.references.length
  $('.references').replaceChildren(...state.references.map(ref=>{
    const button=createButton('',()=>{
      state.references=state.references.filter(item=>item!==ref)
      drawReferences()
      text.focus()
    })
    button.innerHTML=icon(symbols[ref.kind],14)+'<span></span>'+icon('X',13)
    button.querySelector('span').textContent=ref.label
    button.setAttribute('aria-label','移除'+ref.label)
    return button
  }))
  updateDraft()
}
$('#files').onchange=event=>{
  for(const file of event.target.files)addRef('file',file.name)
  event.target.value=''
  announce('仅展示文件名，没有上传文件')
}
function chooseAsset(){
  modal('从素材库挑选','<small>选择一份示例素材添加到当前草稿。</small>')
  row('Image','门店外观照片','图片 · 示例素材',()=>addRef('file','门店外观照片.jpg'))
  row('FileText','周末活动方案','文档 · 示例素材',()=>addRef('file','周末活动方案.pdf'))
}
const modes=[['Globe','关闭联网','仅使用当前可用资料'],['Sparkles','自动判断','需要最新信息时联网搜索'],['Globe','开启联网','允许检索公开资料']]
function drawWeb(){
  const el=$('[data-pop=web]')
  const label=state.mode?modes[state.mode][1]:'联网已关'
  el.innerHTML=icon(modes[state.mode][0])+'<span>'+label+'</span>'+icon('ChevronDown')
  el.setAttribute('aria-label','联网设置，'+label)
  el.title=label
  el.setAttribute('aria-pressed',String(state.mode!==0))
}
function menuItems(type,slash){
  if(type==='web')return modes.map(([symbol,title,detail],index)=>
    [symbol,title,detail,()=>{state.mode=index;drawWeb()},index===state.mode])
  if(type==='attach')return [['FileUp','上传本地文件','预览仅展示文件名',()=>$('#files').click()],
    ['Images','从素材库挑选','选择已有图片或文档',chooseAsset]]
  if(type==='connector')return [['Sparkles','自动选择','由管家按需使用可用连接器',()=>{
    state.references=state.references.filter(ref=>ref.kind!=='connector')
    drawReferences()
  },!state.references.some(ref=>ref.kind==='connector')],
  ['Plug','不使用连接器','仅对本轮提问生效',()=>addRef('connector','本轮不使用连接器'),state.references.some(ref=>ref.kind==='connector')],
  ['Monitor','电脑助手',state.connected?'已连接':'查看接入方式',connectTool]]
  return [['ShieldCheck','文案合规检查'],['Search','AI 搜店体检'],['PenTool','门店文案起草']].map(([symbol,name])=>
    [symbol,name,'示例技能',()=>{if(slash&&text.value==='/')text.value='';addRef('skill',name)}])
}
let anchor
function placeMenu(){
  const bounds=anchor.getBoundingClientRect()
  const {width,height}=pop.getBoundingClientRect()
  pop.style.left=Math.max(10,Math.min(bounds.left,innerWidth-width-10))+'px'
  pop.style.top=(bounds.bottom+height+12<innerHeight?bounds.bottom+6:Math.max(6,bounds.top-height-6))+'px'
}
function openMenu(trigger,slash=false){
  if(pop.matches(':popover-open'))pop.hidePopover()
  anchor=trigger
  pop.setAttribute('aria-label',trigger.getAttribute('aria-label'))
  const buttons=menuItems(trigger.dataset.pop,slash).map(([symbol,label,desc,action,chosen])=>{
    const item=createButton('',()=>{pop.hidePopover();trigger.focus();action()})
    item.innerHTML=icon(symbol)+`<span>${label}<small>${desc}</small></span>`+(chosen?icon('Check',14):'')
    if(chosen!==undefined)item.setAttribute('aria-pressed',String(chosen))
    return item
  })
  pop.replaceChildren(...buttons)
  pop.showPopover()
  placeMenu()
  trigger.setAttribute('aria-expanded','true')
  buttons[0].focus({preventScroll:true})
}
for(const trigger of document.querySelectorAll('[data-pop]')){
  trigger.title=trigger.getAttribute('aria-label')
  trigger.setAttribute('aria-controls','popover')
  trigger.setAttribute('aria-expanded','false')
  trigger.onclick=()=>openMenu(trigger)
}
pop.onbeforetoggle=event=>{
  if(event.newState==='closed')anchor.setAttribute('aria-expanded','false')
}
pop.onkeydown=event=>{
  const buttons=Array.from(pop.children)
  const index=buttons.indexOf(document.activeElement)
  if(['ArrowDown','ArrowUp'].includes(event.key)){
    event.preventDefault()
    buttons[(index+(event.key==='ArrowDown'?1:-1)+buttons.length)%buttons.length].focus()
  }else if(['Escape','Tab'].includes(event.key)){
    if(event.key==='Escape')event.preventDefault()
    pop.hidePopover()
    anchor.focus()
  }
}
window.addEventListener('resize',()=>{if(pop.matches(':popover-open'))placeMenu()})
prepareExample(query.get('task'))
drawWeb()
loadView()
