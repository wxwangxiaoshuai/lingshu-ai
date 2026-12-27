const skills=[
 ['ChartNoAxesCombined','经营分析','从到店、收入与新客数据中找变化','analysis',''],
 ['CalendarDays','预约测算','结合排班和已有预约计算余量','estimate','mint'],
 ['PenTool','营销文案','生成适合老客的活动邀请','approval','gold'],
 ['ShieldCheck','文案合规自检','标出风险用词并给出替代表达','compliance','mint'],
 ['ChartPie','获客渠道复盘','整理来源、转化与行动建议','markdown','']
]
const connectors=[
 ['CalendarDays','门店预约','查询排班与到店记录',''],
 ['FileSpreadsheet','在线表格','读取已授权的经营报表','mint'],
 ['FileText','协作文档','个人账号 · 授权已过期','gold']
]
const networks=[['Sparkles','自动判断','需要最新信息时搜索'],['Globe','开启联网','本轮可检索公开资料'],['LockKeyhole','关闭联网','仅使用当前可用资料']]
const settings={deep:true,web:0}
let previewConnected=false,recording=false,recordTimer=null,recordSeconds=0
const emptyDraft=()=>({skills:[],files:[],pins:readyIds(),...settings,route:''})
let draft=emptyDraft(),cursor=-1
const pill=(k,n,text,active=false,chev=false)=>btn(k,icon(n,16)+`<span>${text}</span>`+(chev?icon('ChevronDown',13):''),'pill',`title="${k==='web'?'联网搜索 · ':''}${text}" aria-label="${text}" ${k==='deep'?`aria-pressed="${active}"`:`aria-expanded="false" data-active="${active}"`}`)
function dock(){
  return `<div id="trouble" role="status"></div><div class="dock">
   <div id="editingNotice" role="status"></div><div class="files"></div><div class="tags"></div>
   <div id="voiceSlot" hidden></div>
   <textarea rows="1" name="message" autocomplete="off" id="prompt" aria-label="消息" placeholder="${state.active?'继续追问，或输入 / 选择技能…':'想先聊点什么？输入 / 选择技能'}"></textarea>
   <div class="tools row"></div></div>`
}
function readyIds(){return previewConnected?[0,1,2]:[0,1]}
function refreshTools(){
  const fixed=draft.pins.length!==readyIds().length
  const tags=draft.skills.map(i=>`<span class="tag skill">${icon(skills[i][0],14)}${skills[i][1]}${tool('unskill:'+i,'X','移除'+skills[i][1],'',13)}</span>`)
  if(fixed)tags.push(`<span class="tag">${icon('Link2',14)}${draft.pins.length?'仅使用'+draft.pins.map(i=>connectors[i][1]).join('、'):'本轮不使用连接器'}${tool('autoConnect','X','恢复自动选择','',13)}</span>`)
  $('.tags').innerHTML=tags.join('')
  $('.tools').innerHTML=tool('attach','Plus','添加附件','attach',20)+pill('connections','Plug','连接器',fixed)+pill('skills','Zap','技能',draft.skills.length>0)+
   '<i class="sep"></i>'+pill('deep','Brain','深度思考',draft.deep)+pill('web',draft.web===2?'LockKeyhole':'Globe',networks[draft.web][1],draft.web===1,true)+
   '<div class="thought-controls push" role="group" aria-label="当前任务"></div>'+tool('record','Mic','语音输入','voice-key',18)+'<button id="submit" data-do="send" class="ico" type="button"></button>'
  dockControl()
  syncCapabilities()
  refreshSend()
}
function refreshSend(){
  const b=$('#submit')
  if(!b)return
  const typing=Boolean($('#prompt').value.trim()||draft.files.length)
  $('.home')?.classList.toggle('writing',typing||draft.skills.length>0)
  const blocked=draft.files.some(f=>f.status!=='ok')||$('.dock').classList.contains('disconnected')
  const live=!!run||queue.length>0
  b.disabled=!typing||blocked
  const editing=!!delivery.editing
  const label=editing?'保存修改':live?'发送并排队':'发送消息'
  b.setAttribute('aria-label',label)
  b.title=label
  b.dataset.do='send'
  b.classList.toggle('save-queued',editing)
  b.innerHTML=editing?icon('Check',16)+'<span>保存修改</span>':icon('ArrowUp',20)
  const inp=$('#prompt')
  if(state.active)inp.placeholder=editing?'编辑排队消息…':live?'继续输入，发送后排队…':'继续追问，或输入 / 选择技能…'
}
function resizePrompt(){
  const inp=$('#prompt')
  if(!CSS.supports('field-sizing','content')){
    inp.style.height='auto'
    inp.style.height=inp.scrollHeight+'px'
  }
  refreshSend()
}
const head=title=>`<header><b>${title}</b>${tool('hide','X','关闭面板','tiny',15)}</header>`
const choice=(action,rec,tail='',a='')=>btn(action,`${tile(rec[0],rec[3])}<span class="fill"><b>${rec[1]}</b><small>${rec[2]}</small></span>${tail}`,'entry',a)
function popSkills(el,filter=null){
  const slash=filter!==null
  const list=skills.map(([n,t,desc,route,c],i)=>choice('use:'+i,[n,t,desc,c],draft.skills.includes(i)?icon('Check'):'')).join('')
  const body=head('选择技能')+(slash?'':search('skillQuery','搜索技能'))+`<div class="choices">${list}</div><div class="zero" hidden>没找到技能，请换个关键词</div><div class="menu-note">↑ ↓ 选择　↵ 使用　Esc 关闭</div>`
  if(popName!=='slash'||!slash)pop(el,slash?'slash':'skills',body,330,'left',!slash)
  if(!popName)return
  const apply=v=>{
    $$('.choices .entry').forEach((b,i)=>b.hidden=!skills[i][1].includes(v))
    $('.zero',popBox).hidden=!!$('.choices .entry:not([hidden])')
    cursor=-1
    if(slash)moveCursor(1)
    place()
  }
  if(slash)apply(filter)
  else $('#skillQuery').oninput=e=>apply(e.target.value)
}
function moveCursor(by){
  const list=$$('.choices .entry:not([hidden])',popBox)
  $$('.hot',popBox).forEach(b=>b.classList.remove('hot'))
  if(!list.length)return
  cursor=(cursor===-1&&by<0)?list.length-1:(cursor+by+list.length)%list.length
  list[cursor].classList.add('hot')
  list[cursor].scrollIntoView({block:'nearest'})
  $('#live').textContent=list[cursor].textContent
}
function bindDock(){
  const inp=$('#prompt')
  refreshTools();drawFiles()
  inp.oninput=()=>{
    if(!inp.value.trim())draft.route=''
    resizePrompt()
    const hit=inp.value.match(/(?:^|\s)\/([^\s/]*)$/)
    if(hit)popSkills(inp,hit[1])
    else if(popName==='slash')hidePop()
  }
  inp.onkeydown=e=>{
    if(e.isComposing||e.keyCode===229)return
    if(popName==='slash'&&['Enter','ArrowUp','ArrowDown','Escape'].includes(e.key))return
    if(e.key==='Escape'&&delivery.editing&&!popName){
      e.preventDefault();commands.cancelPending();return
    }
    if(e.key==='Enter'&&!e.shiftKey){
      e.preventDefault()
      if(!$('#submit').disabled)commands.send()
    }
  }
  const box=$('.dock')
  box.ondragover=e=>{e.preventDefault();box.classList.add('drag')}
  box.ondragleave=e=>{if(!box.contains(e.relatedTarget))box.classList.remove('drag')}
  box.ondrop=e=>{e.preventDefault();box.classList.remove('drag');loadFiles(e.dataTransfer.files)}
  inp.onpaste=e=>{if(e.clipboardData.files.length)loadFiles(e.clipboardData.files)}
}
function connectionList(){
  return connectors.map(([n,t,desc,c],i)=>{
    const status=readyIds().includes(i)
    const on=draft.pins.includes(i)
    const tail=status?`<i class="toggle ${on?'on':''}"></i>`:i===2?'<span class="blue small">重新连接</span>':icon('LockKeyhole',14)
    return choice('pin:'+i,[n,t,status&&i===2?'搜索和读取文档':desc,c],tail,status?`aria-pressed="${on}"`:'')
  }).join('')
}
function connectionMenu(el){
  pop(el,'connections',head('本轮连接器')+'<p class="mc-picker">开启后，管家可按需使用。关闭不会解除授权。</p>'+search('conQuery','搜索连接器')+`<div class="con-list">${connectionList()}</div><div class="zero" hidden>没有匹配的连接器</div><hr><div class="row menu-note">${btn('mcManage','管理连接器'+icon('ArrowUpRight',13),'link')}<span class="fill"></span>${btn('mcBlock','本轮全关','link')}${btn('autoConnect','恢复自动选择','link')}</div>`,326)
  if(popName)$('#conQuery').oninput=filterConnections
}
function filterConnections(){
  const v=$('#conQuery').value.trim()
  $$('.con-list .entry').forEach((b,i)=>b.hidden=!connectors[i][1].includes(v))
  $('.zero',popBox).hidden=!!$('.con-list .entry:not([hidden])')
  place()
}
Object.assign(commands,{
  skills:el=>{cursor=-1;popSkills(el)},
  use:(el,i)=>{
    if(!draft.skills.includes(+i))draft.skills.push(+i)
    $('#prompt').value=$('#prompt').value.replace(/\/[^\s/]*$/,'')
    hidePop();refreshTools();$('#prompt').focus()
  },
  unskill:(el,i)=>{draft.skills=draft.skills.filter(x=>x!==+i);refreshTools();$('#prompt').focus()},
  deep:()=>{settings.deep=draft.deep=!draft.deep;refreshTools();$('[data-do="deep"]').focus()},
  web:el=>pop(el,'web',head('联网搜索')+networks.map(([n,t,d],i)=>choice('net:'+i,[n,t,d,draft.web===i?'':'gray'],draft.web===i?icon('Check'):'',`aria-pressed="${draft.web===i}"`)).join(''),278,'right'),
  net:(el,i)=>{settings.web=draft.web=+i;refreshTools();$('#prompt').focus()},
  connections:connectionMenu,
  pin:(el,i)=>{
    if(i==='2'&&!previewConnected)return mcProvider(true)
    draft.pins=draft.pins.includes(+i)?draft.pins.filter(x=>x!==+i):draft.pins.concat(+i)
    refreshTools()
    opener=$('[data-do="connections"]')
    opener.setAttribute('aria-expanded','true')
    $('.con-list').innerHTML=connectionList()
    filterConnections()
    $('[data-do="pin:'+i+'"]').focus({preventScroll:true})
  },
  mcBlock:()=>{draft.pins=[];hidePop();refreshTools();$('#prompt').focus()},
  autoConnect:()=>{draft.pins=readyIds();refreshTools();$('#prompt').focus()},
  attach:el=>openFiles(el),
  pick:()=>{syncCapabilities();if(!$('#picker').disabled)$('#picker').click()},
  retry:(el,i)=>progress(draft.files[i]),
  discard:(el,i)=>{draft.files.splice(i,1);drawFiles();$('#prompt').focus()},
  // 真实 AudioRecorderBar：点击麦克风原位替换输入区，支持取消 / 挂入草稿 / 一步发送语音
  record:()=>{
    recording=true;recordSeconds=8
    clearInterval(recordTimer)
    const drawVoice=()=>{
      const slot=$('#voiceSlot')
      if(!slot)return
      slot.hidden=false
      $('#prompt').hidden=true
      $('.tools').hidden=true
      const warn=recordSeconds>=50
      const mm=String(Math.floor(recordSeconds/60)).padStart(2,'0')
      const ss=String(recordSeconds%60).padStart(2,'0')
      slot.innerHTML=`<div class="voice-bar"><span class="pip danger"></span><span class="voice-time ${warn?'warn':''}">${mm}:${ss} / 01:00</span><div class="voices row fill">${silk(34,t=>`<i style="height:${6+20*Math.abs(Math.sin(t*12+recordSeconds)*Math.cos(t*44))}px"></i>`)}</div>${btn('voiceCancel','取消','sub')}${btn('voiceDraft','挂入草稿','secondary')}${btn('voiceSend','发送语音','primary')}</div>`
    }
    drawVoice()
    recordTimer=setInterval(()=>{
      if(!recording)return clearInterval(recordTimer)
      recordSeconds=Math.min(60,recordSeconds+1)
      drawVoice()
    },1000)
  },
  voiceCancel:()=>{
    recording=false;clearInterval(recordTimer)
    if($('#voiceSlot'))$('#voiceSlot').hidden=true
    if($('#prompt'))$('#prompt').hidden=false
    if($('.tools'))$('.tools').hidden=false
    $('#prompt')?.focus()
  },
  voiceDraft:()=>{
    commands.voiceCancel()
    loadFiles([{name:`语音消息-${recordSeconds}s.m4a`,size:136100}],true)
    notify('已挂入草稿，可在胶囊内试听后发送')
  },
  voiceSend:()=>{
    commands.voiceCancel()
    if(!$('#thread'))return navigate('approval',{text:'[语音消息 00:08] 帮我写一条周末老客邀约，发之前先给我确认。',live:true,rail:state.rail})
    stream('approval','[语音消息 00:08] 帮我写一条周末老客邀约，发之前先给我确认。')
  }
})
