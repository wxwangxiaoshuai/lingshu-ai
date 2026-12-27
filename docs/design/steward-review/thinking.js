// 只呈现商家可核对的工作进度，不展示模型内的推理文本。
const plans={
  minutes:['核对协作文档使用范围','读取本周例会纪要','按负责人整理待办'],
  references:['核对中秋放假日期','查阅门店预约与护理手册','整理预约建议与提醒话术'],
  analysis:['汇总近两周的到店记录','核对周末预约和员工排班','测算两天还能接待多少人'],
  estimate:['核对门店接待上限','读取已有预约','为临时到店的顾客预留位置'],
  markdown:['按首次咨询渠道去重','比对各渠道的到店率','整理优先跟进的客户'],
  approval:['筛选近期没有预约的老客','核对发送范围','检查邀约文案'],
  compliance:['阅读待发布的文案','标记不恰当的用词','整理改写建议']
}
function thoughtMark(){
  return `<span class="pulse-mark" aria-hidden="true">${signature()}</span>`
}
function steps(kind,live=false){
  const state=live?'working':'done',label=live?'正在思考与规划':'已完成 3 步'
  const track=plans[kind].map(t=>`<p><span class="node">${icon('Check',12)}</span>${t}</p>`).join('')
  return `<section class="process" data-status="${state}">
   <div class="byline">${thoughtMark()}${bird(24)}
    ${btn('steps',`<span>${label}</span>`+icon('ChevronRight',14),'flow-title','aria-expanded="false"')}

   </div>
   <div class="rail-detail" hidden>${track}</div></section>`
}
function thoughtFrames(turn){
  const frames=[]
  ;[0,1,2,3].forEach(i=>frames.push([i?660:0,()=>{
    turn.dataset.step=i
    if(i===0&&turn.dataset.explicit!=='hide'){
      $('.rail-detail',turn).hidden=false
      $('.flow-title',turn).setAttribute('aria-expanded','true')
    }
    if(i===3&&turn.dataset.explicit!=='show'){
      $('.rail-detail',turn).hidden=true
      $('.flow-title',turn).setAttribute('aria-expanded','false')
    }
  }]))
  return frames
}
function finishThought(turn){
  const block=$('.process',turn)
  if(!block||block.dataset.status==='done'||block.dataset.status==='stopped')return
  const stopped=$('.flow-title',turn).textContent.includes('停止')
  block.dataset.status=stopped?'stopped':'done'
  $('.flow-title',turn).innerHTML=`<span>${stopped?'已停止':'已完成 3 步'}</span>${icon('ChevronRight',14)}`
  if(turn.dataset.explicit!=='show'){
    $('.rail-detail',turn).hidden=true
    $('.flow-title',turn).setAttribute('aria-expanded','false')
  }
  if(!stopped)$$('.rail-detail p',turn).forEach(el=>el.dataset.phase='done')
}
function dockControl(){
  const host=$('.dock .thought-controls')
  if(!host)return
  const status=!run?'idle':run.waiting?'waiting':run.paused?'paused':'working'
  if(host.dataset.status===status)return
  host.dataset.status=status
  const action=(key,n,t,cls)=>btn(key,icon(n,14)+`<span>${t}</span>`,cls,`aria-label="${t}" title="${t}"`)
  if(!run){host.replaceChildren();return}
  if(run.waiting){
    host.innerHTML=action('locate','Clock3',run.turn.dataset.kind==='minutes'?'待授权':'待确认','locate-run')+action('stop','X','取消本轮','cancel-run')
    return
  }
  host.innerHTML=(run.paused?action('pause','Play','继续','resume'):action('pause','Pause','暂停','hold-run'))+
    action('stop','Square','停止','stop-run')
}
function paintThought(){
  dockControl()
  const turn=run?.turn
  if(!turn){
    const tail=$('.turn:last-child')
    if(tail)finishThought(tail)
    return
  }
  const block=$('.process',turn),title=$('.flow-title',turn)
  if(block.dataset.status==='stopped')return
  const status=run.waiting?'waiting':run.paused?'paused':'working'
  const stage=+(turn.dataset.step??($('.answer',turn).childElementCount?2:0))
  const pending=run.notes.filter(x=>!x.applied).length
  const held=pending?` · 已暂存 ${pending} 条补充`:''
  let label=stage===3?'正在整理回复':stage===2?'正在测算周末空位':'正在思考与规划'
  if(stage===2&&turn.dataset.kind!=='analysis')label=plans[turn.dataset.kind][2]
  if(pending&&!run.paused&&!run.waiting)label='正在加入补充'
  if(run.paused)label='已暂停'+held
  if(run.waiting)label=(turn.dataset.kind==='minutes'?'等待授权':'等待确认')+held
  if(!$('.flow-title span',turn)||$('.flow-title span',turn).textContent!==label)
    title.innerHTML=`<span>${label}</span>${icon('ChevronRight',14)}`
  block.dataset.status=status
  $$('.rail-detail p',turn).forEach((p,j)=>{
    p.dataset.phase=(stage===3||(run.waiting&&turn.dataset.kind!=='minutes')||j<stage)?'done':j===stage?'live':'todo'
  })
}
// 独立的设计视图在核对排班时多停留一会儿，回放仍按正常节奏逐段呈现。
function showThinking(){
  const turn=newTurn('analysis',null,true)
  const frames=framesFor('analysis',turn)
  frames.splice(0,2)
  frames[0][0]=16000
  frames[0][2]='review'
  turn.dataset.step=1
  $('.rail-detail',turn).hidden=false
  $('.flow-title',turn).setAttribute('aria-expanded','true')
  run={turn,frames,paused:false,notes:[]}
  barStatus();advance()
}
