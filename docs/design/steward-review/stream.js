let run=null,queue=[],autoFollow=true,motion
const prompts={
  minutes:'从协作文档里找出本周例会纪要，整理待办。',
  analysis:starters[0][1], estimate:starters[1][1],approval:starters[2][1],
  compliance:'这条标题适合发给老客吗？「来试试全城最好的发尾护理」',
  references:'2026 年中秋节放几天？帮我结合门店规定安排烫染预约。',
  markdown:'上周哪些渠道带来的新客最多？给我两条跟进建议。'
}
const lead=['上周共到店 ','<b>126 人</b>，','比前一周多了 ','<b>21 人</b>。','周末两天有 50 人到店，','占全周的 39.7%。']
const advice=['本周末还可以接待 ','<b>18 人</b>。','建议先开放 ','<b>12 个预约名额</b>，','给临时到店的顾客留 6 个位置。']
const suggestions=()=>`<div class="row below">${btn('moreCalc',icon('Calculator',15)+'调整预约名额'+icon('ArrowRight',14),'next')}${btn('draftInvite',icon('PenTool',15)+'起草老客邀约','next')}</div>`
// 真实聊天流底部元信息：仅保留复制、来源统计与本轮权威积分消耗（无臆想的点赞/点踩与正常终态重新生成）
const feedback=(kind='')=>`<div class="turn-meta feedback">${tool('copy','Copy','复制回复','tiny',15)}${kind==='references'?'<span>共 2 处来源</span>':''}<span class="turn-cost">本轮消耗 ${kind==='compliance'?4:kind==='approval'?12:18} 积分</span></div>`
function fullAnswer(kind){
  if(kind==='minutes')return '<p>本周例会待办 · 已归档，无法在这里发起授权。</p>'
  if(kind==='analysis')return `<p>${lead.join('')}</p>${insight()}<p>${advice.join('')}</p>${suggestions()}`
  if(kind==='estimate')return estimate()
  if(kind==='compliance')return compliance()
  if(kind==='markdown')return markdown()
  if(kind==='references')return referenceChat()
  return approval()
}
function layoutChat(){
  return `<section id="thread" aria-label="对话内容"><div id="messages" class="page"></div></section>
   <div id="bottom" class="page">${btn('latest',icon('ArrowDown',15)+'最新回复','secondary','id="latest" hidden')}
    <div id="queued"></div>${dock()}<small>内容由 AI 生成，请核实重要信息</small></div>`
}
function bindFeed(){
  const list=$('#thread')
  autoFollow=true
  list.onscroll=()=>{
    // 位移动画会暂时扩大滚动范围，仅用内容的布局高度判断是否离开底部。
    autoFollow=$('#messages').offsetHeight-list.scrollTop-list.clientHeight<46
    $('#latest').hidden=autoFollow
  }
  list.onwheel=e=>{if(e.deltaY<0){autoFollow=false;motion?.cancel()}}
}
function follow(force=false){
  const list=$('#thread')
  if(!list||!$('#latest'))return
  if(force)autoFollow=true
  if(autoFollow){
    // 增量滚动通过反向位移平滑承接，阅读历史时不跟随新块。
    const column=$('#messages'),prior=list.scrollTop
    const offset=motion?.playState==='running'?new DOMMatrixReadOnly(getComputedStyle(column).transform).m42:0
    list.scrollTop=Math.max(0,column.offsetHeight-list.clientHeight)
    const delta=list.scrollTop-prior
    if(delta>3&&!reduce.matches){
      motion?.cancel()
      motion=column.animate([{transform:`translateY(${offset+delta}px)`},{transform:'translateY(0)'}],{
        duration:Math.min(290,150+delta/2),easing:'cubic-bezier(.22,.68,.22,1)'})
    }
  }
  $('#latest').hidden=autoFollow
}

function newTurn(kind,text,live=false,meta=[]){
  const turn=document.createElement('article')
  turn.className='turn'
  turn.dataset.kind=kind
  const attachments=meta.length?`<div class="row small">${icon('Paperclip',14)}${meta.map(esc).join(' · ')}</div>`:''
  turn.innerHTML=`<div class="bubble">${attachments}${esc(text||(meta.length?'':prompts[kind]||prompts.approval))}</div>${steps(kind,live)}<div class="answer"></div>`
  $('#messages').append(turn)
  if(!live){
    $('.answer',turn).innerHTML=fullAnswer(kind)
    turn.insertAdjacentHTML('beforeend',feedback(kind))
    setupCalc()
  }
  return turn
}
// 分块填充同一张卡，图表按最终高度预留空间。读者向上滚动后保留阅读位置。
function analysisFrames(answer){
  const frames=[]
  function line(parts){
    let p
    parts.forEach((s,i)=>frames.push([130,()=>{
      if(i===0){p=document.createElement('p');answer.append(p)}
      p.insertAdjacentHTML('beforeend',`<span class="part">${s}</span>`)
    }]))
  }
  let block
  line(lead)
  frames.push([210,()=>{
    answer.insertAdjacentHTML('beforeend',insight())
    block=$('.insight',answer)
    block.inert=true
    block.classList.add('skeleton','arrive')
    block.setAttribute('aria-busy','true')
  }],[480,()=>{
    block.classList.remove('skeleton')
    block.classList.add('loading','arrive')
  }],[260,()=>{
    block.classList.remove('loading')
    block.classList.add('flowing')
  }],[930,()=>{
    block.classList.remove('flowing')
    block.inert=false
    block.removeAttribute('aria-busy')
  }])
  line(advice)
  frames.push([210,()=>answer.insertAdjacentHTML('beforeend',suggestions().replace('below','below arrive'))])
  return frames
}
function framesFor(kind,turn){
  const answer=$('.answer',turn)
  if(kind==='minutes')return mcFrames(turn)
  const frames=thoughtFrames(turn)
  if(kind==='analysis')return frames.concat(analysisFrames(answer))
  const tmp=document.createElement('div')
  tmp.innerHTML=fullAnswer(kind)
  for(const child of tmp.children)frames.push([350,()=>{
    child.classList.add('arrive')
    answer.append(child)
    if(kind==='estimate')setupCalc()
  }])
  return frames
}
function cancelFlow(){
  clearTimeout(run?.timeout)
  run=null;queue=[];motion?.cancel();motion=null
}
function advance(){
  if(!run||run.paused||run.waiting||run.preview)return
  applyNotes()
  const step=run.frames.shift()
  if(!step){
    if(run.turn.dataset.kind==='minutes'&&$('.mc-card',run.turn))return mcHold()
    run.turn.insertAdjacentHTML('beforeend',feedback(run.turn.dataset.kind))
    // 对话到达审批卡时，保留当前任务，队列须等本轮确认或取消。
    if($('.approval',run.turn)){
      run.waiting=true
      barStatus();follow()
      return
    }
    const connected=$('.mc-done',run.turn)
    if(connected)connected.innerHTML=icon('CircleCheck',17)+'协作文档已授权'
    finishThought(run.turn)
    run=null
    $('#live').textContent='回复已完成'

    barStatus();follow()
    drainQueue()
    return
  }
  const current=run
  run.executing=true
  run.timeout=setTimeout(()=>{
    if(current!==run)return
    run.executing=false
    if(run.paused){run.frames.unshift(step);return}
    step[1]();paintThought();follow();advance()
  },reduce.matches&&step[2]!=='review'?0:step[0])
}
function stream(kind,text,meta=[],blocked=false){
  if(run)return

  const previous=$('.turn:last-child')
  if(previous){
    // 已结束的测算保留所选数值，后续回合不再改写它。
    $$('input,textarea,.foot button,.below button',previous).forEach(n=>n.disabled=true)
    const suffix='-'+$$('.turn').length
    $$('label[for]',previous).forEach(n=>n.htmlFor+=suffix)
    $$('[aria-describedby]',previous).forEach(n=>n.setAttribute('aria-describedby',n.getAttribute('aria-describedby')+suffix))
    $$('[id]:not(linearGradient)',previous).forEach(n=>n.id+=suffix)
    const grad=$('linearGradient',previous)
    if(grad){
      grad.id='plot-'+$$('.turn').length
      $('.plot-data path',previous).setAttribute('fill','url(#'+grad.id+')')
    }
    if(kind==='analysis')$$('.insight button',previous).forEach(n=>n.disabled=true)
  }
  const turn=newTurn(kind,text,true,meta)
  if(blocked)turn.dataset.blocked='true'
  run={turn,frames:framesFor(kind,turn),paused:false,notes:[]}
  autoFollow=true
  barStatus();follow();advance()
}
function infer(s,context=draft){
  if(/协作文档|例会纪要/.test(s))return 'minutes'
  if(context.skills.length)return skills[context.skills[0]][3]
  if(context.route)return context.route
  if(s===starters[0][1])return 'analysis'
  if(/中秋|假期/.test(s))return 'references'
  if(/风险|合规|违规/.test(s))return 'compliance'
  if(/渠道|来源|复盘/.test(s))return 'markdown'
  if(/邀约|文案|邀请/.test(s))return 'approval'
  if(/测算|名额|排班|周六|空位/.test(s))return 'estimate'
  return context.route||'analysis'
}
function nextTurn(el,text,kind){
  if(run)return
  el.closest('.below,.foot').innerHTML=`<small class="green row">${icon('Check',14)}已发起 · ${esc(text)}</small>`
  stream(kind,text)
}
Object.assign(commands,{
  send:()=>{
    if($('#submit')?.disabled)return
    if(delivery.editing)return commands.savePending()
    if(run||queue.length)return sendAgain()
    const text=$('#prompt').value.trim(),kind=infer(text)
    if($('.disconnected'))return notify('恢复连接后再发送')
    const meta=draft.files.map(f=>f.name).concat(draft.skills.map(i=>skills[i][1]))
    const blocked=mcExcluded(draft)
    if(!$('#thread'))return navigate(kind,{text,meta,blocked,live:true,rail:state.rail})
    draft=emptyDraft();$('#prompt').value='';refreshTools();drawFiles()
    stream(kind,text,meta,blocked)
  },
  steps:el=>{
    const detail=$('.rail-detail',el.closest('.turn'))
    detail.hidden=!detail.hidden;el.setAttribute('aria-expanded',!detail.hidden)
    if(run&&run.turn===el.closest('.turn'))run.turn.dataset.explicit=detail.hidden?'hide':'show'
  },
  latest:()=>follow(true),
  copy:el=>{
    const content=$('.answer',el.closest('.turn'))
    const pills=$$('.ref-pill',content)
    pills.forEach(p=>p.hidden=true)
    const text=content.innerText
    pills.forEach(p=>p.hidden=false)
    return copyTo(el,text)
  },
  vote:el=>{
    const on=el.getAttribute('aria-pressed')==='true'
    $$('[data-do=vote]',el.closest('.turn')).forEach(b=>b.setAttribute('aria-pressed','false'))
    el.setAttribute('aria-pressed',!on)
  },
  again:el=>{
    const item=el.closest('.turn')
    if(run||item!==$('.turn:last-child')||$('.receipt',item))return notify('请在下方输入框继续追问')
    const text=$('.bubble',item).innerText
    item.remove();stream(item.dataset.kind,text,[],item.dataset.blocked==='true')
  },
  moreCalc:el=>nextTurn(el,'帮我算算这周末再放几个名额合适。','estimate'),
  draftInvite:el=>nextTurn(el,'帮我给老客写一条邀约。','approval')
})
