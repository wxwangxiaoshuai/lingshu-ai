const stepNames=['介绍我的店','检查宣传语','连接电脑助手']

// 圆环只按已完成项目累计，用户跳着试用时不会把选中项误当成完成进度。
function progressLabel(done,shop){
  const count=done.filter(Boolean).length
  const ring=repeat(3,i=>`<circle cx="17" cy="17" r="15" pathLength="120" stroke-dasharray="35 85"
    transform="rotate(${i*120-83} 17 17)" class="${i<count?'filled':'pending'}"/>`)
  const gauge=shop?`<svg aria-hidden="true" class="gauge" viewBox="0 0 34 34" width="34" height="34" fill="none">${ring}</svg>`:icon('ListChecks',18)
  return `<div class="progress">${gauge}<b>新手起步</b>
    <span role="status" aria-label="已完成 ${count} 步，共 3 步">${count}/3</span>
  </div>`
}

function stepButton(i,done,active,simple,shop){
  const hints=['填入门店介绍问题','填入示例文案，检查用词风险','查看电脑助手连接方式']
  const label=simple&&i===0?'用 1 分钟让管家认识你的店':stepNames[i]
  const symbol=done?'CircleCheck':['Store','ShieldCheck','Monitor'][i]
  const badge=shop?icon(symbol,17):`<i aria-hidden="true">${done?icon('Check',15):i+1}</i>`
  const tone=[done?'done':'',active?'next':''].filter(Boolean).join(' ')
  const announce=done?'已完成，':`第 ${i+1} 步，`
  return `<button class="${tone}" data-step="${i}" ${active?'aria-current="step"':''}
    title="${hints[i]}" aria-label="${announce}${label}，${hints[i]}">${badge}${label}</button>`
}

function drawSteps(){
  const done=[config.trade!=='general',state.checkedCopy,state.connected]
  const active=state.draftStep??[profile,checkCopy()].indexOf(text.value)
  const shop=config.view==='shop'
  // 门店版即使重试已完成的项目，也应高亮当前草稿，同时保留完成标记。
  const next=active===-1||(!shop&&done[active])?done.indexOf(false):active
  const simple=!shop&&!state.expand&&next!==-1
  const guide=$('#guide')
  if(done[0]&&done[1]&&!state.reopened)guide.hidden=true
  // 中文输入和逐字编辑期间保留原节点，只在完成状态或正在操作的步骤变化时更新。
  const key=[...done,next,shop,simple].join('/')
  if(guide.dataset.key===key)return
  const previous=guide.querySelector(':focus')?.dataset.step
  guide.dataset.key=key
  const items=stepNames.map((_,i)=>{
    if(simple && i!==next)return ''
    return stepButton(i,done[i],next===i,simple,shop)
  })
  const link=shop?'<span class="wire" aria-hidden="true"></span>':icon('ChevronRight',14)
  guide.innerHTML=`${progressLabel(done,shop)}
    <span class="divider"></span><div class="steps">${items.filter(Boolean).join(link)}</div>
    ${simple?'<button id="allSteps">全部步骤'+icon('ChevronDown',14)+'</button>':''}
    <button id="dismiss" aria-label="收起新手起步" title="收起新手起步">${icon('X')}</button>`
  if(previous!==undefined)guide.querySelector(`[data-step="${previous}"]`)?.focus({preventScroll:true})
}
$('#guide').onclick=event=>{
  const button=event.target.closest('button')
  if(!button)return
  if(button.id==='allSteps'){
    state.expand=true
    drawSteps()
    $('.steps button').focus()
  }else if(button.id==='dismiss'){
    $('#guide').hidden=true
    $('#restore').hidden=false
    text.focus({preventScroll:true})
  }else if(button.dataset.step==='2'){
    connectTool()
  }else fillDraft(button.dataset.step==='0'?profile:checkCopy())
}
$('#restore button').onclick=()=>{
  state.reopened=true
  $('#guide').hidden=false
  $('#restore').hidden=true
  drawSteps()
  const target=($('.steps .next')||$('.steps button'))
  target?.focus()
}
