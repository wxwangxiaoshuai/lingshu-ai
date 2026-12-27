// 生成中仍然使用普通输入框。发送只排队，用户再决定是否把某一条并入本轮。
let delivery={}
function resetDelivery(){
  if(delivery.saved){
    Object.assign(settings,delivery.saved.settings)
    Object.assign(draft,settings)
  }
  delivery={editing:null,expanded:false,serial:0,held:false}
}
// 队列保留可编辑的上下文，编辑时复制数组和附件状态，取消不会污染原消息。
function copyDraft(source){
  const files=source.files.map(f=>({...f,timer:undefined}))
  return {...source,files,skills:[...source.skills],pins:[...source.pins]}
}
function pendingMessage(text,id=++delivery.serial){
  const meta=draft.files.map(f=>f.name).concat(draft.skills.map(i=>skills[i][1]))
  return {id,text,meta,route:infer(text),context:copyDraft(draft),hasFiles:!!draft.files.length}
}
function steerLimit(item){
  if(item.meta.length)return '仅文字可补充，含附件或技能的消息将保留在队列中'
  if(item.text.length>4000)return '请将补充内容精简到 4,000 字以内，或保留在队列中'
  return ''
}
function queueLine(item,index){
  const {id,text,meta}=item
  const detail=meta.join('、')
  const note=detail&&text?`<small class="ellipsis" title="${esc(detail)}">${icon(item.hasFiles?'Paperclip':'Zap',13)}${esc(detail)}</small>`:''
  if(delivery.editing===id)return `<li class="queue-line edit-line" data-pending="${id}" aria-current="true">
    <span class="queue-index">${index+1}</span>
    <div class="queue-text"><span class="ellipsis">${esc(text||detail)}</span></div>
    <span class="editing-label">${icon('Pencil',14)}正在编辑</span></li>`
  const reason=steerLimit(item)
  const steer=run?btn('steer:'+id,icon('CornerUpRight',15)+'补充到当前任务','to-current',reason?`aria-disabled="true" title="${reason}"`:''):''
  return `<li class="queue-line" data-pending="${id}">
    <span class="queue-index" aria-hidden="true">${index+1}</span>
    <div class="queue-text"><span class="ellipsis" title="${esc(text||detail)}">${esc(text||detail)}</span>${note}</div>
    <div class="queue-actions">${btn('editPending:'+id,icon('Pencil',14)+'编辑','sub',delivery.editing?'disabled':'')}
     ${btn('withdraw:'+id,'撤回','withdraw')}${steer}</div></li>`
}
function queueHeader(){
  const more=queue.length>2&&!delivery.editing
  const stateLabel=run?'排队中':delivery.editing?'等待编辑完成':'队列已暂停'
  const action=!run&&!delivery.editing?btn('drain',icon('Play',13)+'继续发送','link push'):''
  const toggle=more?btn('queueExpand',(delivery.expanded?'收起':'展开全部')+icon(delivery.expanded?'ChevronUp':'ChevronDown',13),'sub',`aria-expanded="${delivery.expanded}"`):''
  return `<div class="queue-header">${icon('ListOrdered',16)}<b>${stateLabel} · ${queue.length} 条</b><span class="push"></span>${toggle}${action}</div>`
}
function drawQueue(){
  const slot=$('#queued')
  if(!slot)return
  const notice=$('#editingNotice')
  if(delivery.editing){
    const position=queue.findIndex(item=>item.id===delivery.editing)+1
    notice.innerHTML=icon('Pencil',15)+'编辑第 '+position+' 条排队消息'+btn('cancelPending','取消','push sub','aria-label="取消编辑"')
  }else notice?.replaceChildren()
  if(!queue.length){slot.replaceChildren();delivery.expanded=false;return}
  const list=delivery.expanded?queue:queue.slice(0,2)
  const offset=$('.queue-list')?.scrollTop||0
  slot.innerHTML=queueHeader()+`<ol class="queue-list" aria-label="待发送消息">${list.map(queueLine).join('')}</ol>`
  $('.queue-list').scrollTop=offset
  $('.edit-line')?.scrollIntoView({block:'nearest'})
}
function barStatus(){
  paintThought()
  drawQueue()
  refreshSend()
}
function splitDays(){
  return `<div class="split-days arrive">
   <div>${icon('CalendarDays',16)}<b>周六</b><span>还可接待 8 人</span><strong>建议开放 5 人</strong></div>
   <div>${icon('CalendarDays',16)}<b>周日</b><span>还可接待 10 人</span><strong>建议开放 7 人</strong></div></div>`
}
function applyNotes(){
  for(const item of run.notes){
    if(item.applied)continue
    item.applied=true
    item.label.textContent='已加入本轮'
    if(run.turn.dataset.kind!=='analysis'||run.split||!/周六|周日|分开/.test(item.text))continue
    const answer=$('.answer',run.turn)
    const extra=()=>answer.insertAdjacentHTML('beforeend',splitDays())
    run.frames.splice(Math.max(0,run.frames.length-1),0,[260,extra])
    run.split=true
  }
}
function insertNote(text){
  const tag=document.createElement('div')
  const label=run.waiting?'确认后生效':run.paused?'继续后生效':'已加入本轮'
  tag.className='steer-note arrive'
  tag.innerHTML=`${icon('CornerUpRight',15)}<span>${esc(text)}</span><small>${label}</small>`
  const answer=$('.answer',run.turn)
  if(run.waiting)answer.before(tag)
  else answer.append(tag)
  run.notes.push({text,label:$('small',tag)})
  $('#live').textContent=label
  if(!run.paused&&!run.waiting)applyNotes()
}
function steerPending(id){
  if(!run||delivery.editing===id)return
  const item=queue.find(x=>x.id===id)
  if(!item)return
  const reason=steerLimit(item)
  if(reason)return notify(reason)
  queue=queue.filter(x=>x.id!==id)
  if(run.preview)run.previewLeft=0
  insertNote(item.text)
  barStatus()
  if(run.preview&&!run.paused&&!run.waiting)finishPreview()
  if(!autoFollow)notify('已补充到当前任务')
  $('#prompt').focus({preventScroll:true})
  follow()
}
// 专用评审场景在首次发送后保留 12 秒，用于试按补充、编辑和撤回。暂停时冻结这段时间。
function finishPreview(){
  clearTimeout(run.timeout)
  run.previewDue=0
  run.preview=false
  advance()
}
function freezePreview(){
  if(!run?.previewDue)return
  clearTimeout(run.timeout)
  run.previewLeft=Math.max(0,run.previewDue-performance.now())
  run.previewDue=0
}
function schedulePreview(){
  if(!run?.preview||run.waiting||run.paused||delivery.editing||run.previewDue)return
  if(!run.previewLeft)return finishPreview()
  const current=run
  run.previewDue=performance.now()+run.previewLeft
  run.timeout=setTimeout(()=>{if(current===run&&run.preview)finishPreview()},run.previewLeft)
}
function sendAgain(){
  const field=$('#prompt'),text=field.value.trim()
  if(!$('#submit')||$('#submit').disabled)return
  queue.push(pendingMessage(text))
  draft=emptyDraft()
  field.value=''
  if(queue.length>2)delivery.expanded=true
  refreshTools();drawFiles();resizePrompt();barStatus()
  $('#live').textContent=`已排队，第 ${queue.length} 条`
  field.focus({preventScroll:true})
  const list=$('.queue-list')
  if(!delivery.editing&&list)list.scrollTop=list.scrollHeight
  follow()
  schedulePreview()
}
function drainQueue(){
  if(run||!queue.length||delivery.editing!==null||delivery.held)return
  const next=queue.shift()
  stream(next.route,next.text,next.meta,mcExcluded(next.context))
}
function releaseApproval(){
  run.waiting=false
  applyNotes()
  run=null
  barStatus();drainQueue()
}
function showDecision(scene){
  const waiting=scene==='waiting',paused=scene==='queued'
  const turn=newTurn(waiting?'approval':'analysis',null,!waiting)
  const answer=$('.answer',turn)
  if(!waiting)answer.innerHTML=`<p>${lead.join('')}</p>${insight()}`
  const frames=[
    [450,()=>answer.insertAdjacentHTML('beforeend',`<p class="arrive">${advice.join('')}</p>`)],
    [380,()=>answer.insertAdjacentHTML('beforeend',suggestions())]
  ]
  run={turn,frames,notes:[],paused,waiting,preview:true,previewLeft:paused?0:12000}
  if(paused)queue=['把周六和周日的可约人数分开列出来。','写一条周末老客邀约。','复盘上周的新客渠道。'].map(text=>pendingMessage(text))
  $('#prompt').value=paused?'':waiting?'派发结束后再整理一份渠道复盘。':'把周六和周日的可约人数分开列出来。'
  barStatus();resizePrompt()
  if(waiting)follow(true)
}
function showComposerDraft(context,text,selection=[text.length,text.length],scrollTop=0){
  const field=$('#prompt')
  draft.files.forEach(f=>clearInterval(f.timer))
  draft=copyDraft(context)
  field.value=text
  field.setAttribute('aria-label',delivery.editing?'编辑排队消息':'消息')
  drawQueue()
  refreshTools()
  recheckFiles()
  draft.files.filter(f=>f.status==='loading'&&!f.timer).forEach(progress)
  resizePrompt()
  field.focus({preventScroll:true})
  field.setSelectionRange(...selection)
  field.scrollTop=scrollTop
  follow()
}
function startQueueEdit(id){
  const item=queue.find(x=>x.id===id)
  if(!item||delivery.editing)return
  freezePreview()
  const field=$('#prompt')
  delivery.editing=id
  delivery.saved={context:copyDraft(draft),text:field.value,settings:{...settings},
    selection:[field.selectionStart,field.selectionEnd],scrollTop:field.scrollTop}
  showComposerDraft(item.context,item.text)
}
function endQueueEdit(){
  if(!delivery.editing)return
  const saved=delivery.saved
  delivery.editing=null
  delivery.saved=null
  Object.assign(settings,saved.settings)
  showComposerDraft(saved.context,saved.text,saved.selection,saved.scrollTop)
  schedulePreview()
  drainQueue()
}
Object.assign(commands,{
  locate:()=>{
    const card=run&&$('.approval,.mc-card',run.turn)
    if(!card)return
    card.scrollIntoView({block:'end',behavior:reduce.matches?'instant':'smooth'})
    if(!reduce.matches)card.animate([{opacity:.65},{opacity:1}],{duration:220})
    $('.foot button:last-child, footer button:last-child',card)?.focus({preventScroll:true})
  },
  pause:()=>{
    if(!run||run.waiting)return
    if(!run.paused)freezePreview()
    run.paused=!run.paused
    if(!run.paused)applyNotes()
    barStatus()
    if(delivery.editing)$('#prompt').focus({preventScroll:true})
    if(run.paused)return
    if(run.preview)return schedulePreview()
    if(!run.executing)advance()
  },
  stop:()=>{
    if(!run)return
    const turn=run.turn
    const status=run.waiting?'已取消本轮，未派发':$('.answer',turn).textContent.trim()?'已保留生成内容':'本轮已停止'
    $('.approval,.mc-card',turn)?.remove()
    $('.feedback',turn)?.remove()
    run.notes.filter(x=>!x.applied).forEach(x=>x.label.textContent='未生效')
    delivery.held=!!queue.length
    clearTimeout(run.timeout)
    run=null
    $('.byline button',turn).innerHTML='已停止'+icon('ChevronRight',13)
    $('[aria-busy]',turn)?.remove()
    turn.insertAdjacentHTML('beforeend',`<div class="row small">${status}${btn('again','重试发送','link')}</div>`)
    barStatus()
    if(delivery.editing)$('#prompt').focus({preventScroll:true})
  },
  withdraw:(el,id)=>{
    if(+id===delivery.editing)return
    queue=queue.filter(item=>item.id!==+id)
    if(!queue.length)delivery.held=false
    drawQueue()
    refreshSend()
    $('#prompt').focus({preventScroll:true})
    notify('已撤回排队消息')
  },
  steer:(el,id)=>steerPending(+id),
  editPending:(el,id)=>startQueueEdit(+id),
  cancelPending:endQueueEdit,
  savePending:()=>{
    const item=queue.find(x=>x.id===delivery.editing)
    if(!item||$('#submit').disabled)return
    const text=$('#prompt').value.trim()
    if(!text&&!draft.files.length)return $('#prompt').focus()
    Object.assign(item,pendingMessage(text,item.id))
    endQueueEdit()
    $('#live').textContent='已保存排队消息'
  },
  queueExpand:()=>{
    delivery.expanded=!delivery.expanded
    drawQueue()
    $('[data-do="queueExpand"]').focus({preventScroll:true})
    follow()
  },
  drain:()=>{delivery.held=false;drainQueue()}
})
