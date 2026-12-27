// 真实首页新会话（对齐 WorkbenchEmptyCanvas.tsx & workbench-rules.ts）：
// 1. 居中欢迎区（你好，{userName} + 今天想先推进哪件事？）
// 2. PulseStrip 软脉搏带：仅存在待审批或后台运行中会话时浮现，无事零噪音（移除臆想的「经营建议切换条」）
// 3. 按角色（老板 / 店长 / 运营）动态展示 3 张真实快捷意图卡，点击仅回填文案，不自动挂载技能、不直接发送
const roleStarters={
  OWNER:[
    ['AI 搜店实测','帮我测一下顾客在豆包、DeepSeek 搜「华阳细软发烫发」能不能找到我们店。','references','Search'],
    ['周末老客邀约','帮我写一条自然一点的周末老客邀约，发之前先给我确认。','approval','SendHorizontal'],
    ['文案合规自检','帮我检查这段宣传语能不能发：「保证烫后完全不伤发，全城最好口碑」。','compliance','ShieldCheck']
  ],
  MANAGER:[
    ['周末老客邀约','帮我给上月烫发没回来的老客拟一条自然回访话术，我确认后再下发。','approval','SendHorizontal'],
    ['评论区挖线索','扫一下我们最近那条细软发视频的评论区，把有到店意向的挑出来。','markdown','MessageSquarePlus'],
    ['更新营业时间','把总店营业时间更新为 09:00–21:00，并同步到公开名片。','references','Store']
  ],
  OPERATOR:[
    ['文案合规自检','帮我看看这篇小红书草稿里有没有违禁词或绝对化表述。','compliance','ShieldCheck'],
    ['爆款拆解起草','帮我找最近热门的细软发烫发作品，拆解开头钩子并起草门店版脚本。','markdown','Scissors'],
    ['整理例会待办','从协作文档里找出本周例会纪要，帮我整理待办清单。','minutes','FileText']
  ]
}
// 保留 starters 兼容其他脚本引用
const starters=roleStarters.OWNER

function pulseStrip(){
  if(!state.showPulse)return ''
  const pending=topics.filter(t=>t.dot==='pending').length
  const running=topics.filter(t=>t.dot==='running').length
  if(!pending&&!running)return ''
  return `<div class="pulse-strip" role="region" aria-label="待办脉搏">
    ${pending?btn('scene:approval',`<i class="sdot pending"></i><span><b>${pending}</b> 项待审批操作</span>`+icon('ChevronRight',14),'pulse-pill'):''}
    ${running?btn('scene:thinking',`<i class="sdot running"></i><span><b>${running}</b> 个后台任务进行中</span>`+icon('ChevronRight',14),'pulse-pill'):''}
    ${btn('togglePulse','无事态预览','link pulse-mute','title="切换查看无待办时的零噪音空态"')}
  </div>`
}
function serviceSuggestions(){
  const list=roleStarters[state.role]||roleStarters.OWNER
  return list.map(([title,question,,ic],i)=>btn('starter:'+i,
    `${tile(ic)}<span class="fill"><b>${esc(title)}</b><small class="ellipsis">${esc(question)}</small></span>`,
    'service intent-card',`aria-label="${esc(title)}，填入提问：${esc(question)}"`
  )).join('')
}
function startPage(){
  const roleLabel=state.role==='OWNER'?'老板视角':state.role==='MANAGER'?'店长视角':'运营视角'
  return `<div class="home"><div class="welcome">
    <div class="sky">${horizon()}${signature()}</div>
    <h2>你好，汪小帅</h2>
    <p class="welcome-sub">今天想先推进哪件事？<span class="role-hint">· ${roleLabel}</span></p>
    ${pulseStrip()}
    ${dock()}
    <div class="services intent-grid" role="group" aria-label="快捷意图（点击回填草稿，可修改后发送）">
      ${serviceSuggestions()}
    </div>
  </div></div>`
}
commands.togglePulse=()=>{
  state.showPulse=!state.showPulse
  if(state.scene==='home')navigate('home',{rail:state.rail})
}
commands.starter=(el,i)=>{
  const list=roleStarters[state.role]||roleStarters.OWNER
  const [,text,route]=list[+i]||list[0]
  const field=$('#prompt')
  if(!field)return
  // 真实行为：点击仅回填草稿，不自动挂载技能、不直接发送
  field.value=text
  draft.route=route
  resizePrompt()
  field.focus()
  field.setSelectionRange(text.length,text.length)
  $('#live').textContent='已回填提问草稿，可修改后发送'
}
