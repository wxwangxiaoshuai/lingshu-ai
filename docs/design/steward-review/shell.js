'use strict'
const $ = (q, root=document) => root.querySelector(q)
const $$ = (q, root=document) => [...root.querySelectorAll(q)]
const esc = s => String(s).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]))
const icon=(n,size=16)=>n?`<svg width="${size}" height="${size}" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><use href="#i${n}"/></svg>`:''
const bird=size=>`<svg width="${size}" height="${size}" aria-hidden="true"><use href="#logo1"/></svg>`
const btn=(key,label,cls='',extra='')=>`<button type="button" data-do="${key}" class="${cls}" ${extra}>${label}</button>`
const tool=(key,n,title,cls='',size=16)=>btn(key,icon(n,size),'ico '+cls,`title="${esc(title)}" aria-label="${esc(title)}"`)
const tile=(n,tone='')=>`<span class="square ${tone}">${icon(n,17)}</span>`
const entry=(key,n,title,desc='',tail='',cls='')=>btn(key,`${n?icon(n):''}<span class="fill"><b>${title}</b>${desc?`<small>${desc}</small>`:''}</span>${tail?`<span class="tail">${tail}</span>`:''}`,'entry '+cls)
const search=(id,txt,key='')=>`<label class="search">${icon('Search')}<input type="search" name="${id}" id="${id}" placeholder="${txt}…" aria-label="${txt}" autocomplete="off">${key?`<kbd>${key}</kbd>`:''}</label>`
const sf=(a,b)=>`<span class="badge ${a}">${b}</span>`
const commands={}
const narrow=matchMedia('(max-width: 760px)')
const reduce=matchMedia('(prefers-reduced-motion: reduce)')
const popBox=$('#pop'),modal=$('dialog')
const state={
  scene:'home',rail:!narrow.matches,slim:false,filter:0,query:'',active:'',
  multi:false,store:'总店',role:'OWNER',
  broadcastUnread:2,pendingApprovals:3,pausedRoutines:1,
  prefTab:0,hasMoreSessions:true,loadingMore:false,showPulse:true
}
const appItems=[
  ['Sparkles','AI 经营总管家'],
  ['Bot','数字员工'],
  ['Images','素材库'],
  ['BookOpen','知识库'],
  ['CircleCheck','审批中心'],
  ['Radio','直播与外呼'],
  ['PenTool','追爆中心'],
  ['Compass','AI 搜索获客'],
  ['UsersRound','线索中心'],
  ['MessagesSquare','私域中心']
]
// 扁平倒序列表（真实代码无日期分组标题，副标题展示相对时间 + 多店门店名，左侧三态圆点：running / pending / unread）
const topics=[
  {id:'invite',title:'周末空档 · 老客邀约',time:'刚刚',store:'总店',scene:'approval',dot:'pending',scope:'仅自己可见',canWrite:true,archived:false},
  {id:'insight',title:'上周到店与周末预约分析',time:'10 分钟前',store:'总店',scene:'analysis',dot:'running',scope:'团队共享',canWrite:true,archived:false},
  {id:'minutes',title:'本周例会待办整理',time:'32 分钟前',store:'总店',scene:'minutes',dot:'unread',scope:'仅自己可见',canWrite:true,archived:false},
  {id:'audit',title:'新客体验文案合规自检',time:'2 小时前',store:'总店',scene:'compliance',dot:'',scope:'仅自己可见',canWrite:true,archived:false},
  {id:'calendar',title:'中秋假期烫染预约安排',time:'昨天',store:'滨江店',scene:'references',dot:'',scope:'本店共享',canWrite:true,archived:false},
  {id:'doc',title:'门店获客渠道复盘',time:'2 天前',store:'总店',scene:'markdown',dot:'',scope:'团队共享',canWrite:false,archived:false},
  {id:'growth',title:'细软发搜索获客方案',time:'4 天前',store:'总店',scene:'approval',dot:'',scope:'团队共享',canWrite:true,archived:false},
  {id:'old',title:'上月老客回访记录',time:'12 天前',store:'总店',scene:'markdown',dot:'',scope:'仅自己可见',canWrite:true,archived:true}
]
const broadcasts=[
  {id:'br_1',kind:'MORNING_DIGEST',badge:'晨间简报',tone:'blue',time:'今日 08:30',routine:'每日经营晨报',title:'今日预约 18 位，下午有 2 段空档',summary:'14:00 和 16:30 各有一位发型师空闲，建议优先回访上周咨询过烫发的 6 位意向老客。',metrics:[['今日预约','18 位','+3'],['待回访','6 位',''],['空档时段','2 个','']],allowPause:true,paused:false,navPath:'/crm',navLabel:'前往线索中心'},
  {id:'br_2',kind:'THRESHOLD_ALERT',badge:'阈值预警',tone:'amber',time:'昨日 19:40',routine:'AI 搜店曝光巡检',title:'「华阳细软发烫发」连续 2 次未被豆包提及',summary:'周边 2 家竞品在知乎补充了发质评估文章，建议起草一篇门店问答纠偏。',alerts:[['华阳细软发烫发','首次触发 昨日 19:40 · 豆包未提及'],['双流烫发推荐','首次触发 3 天前 · 提及排名第 4']],allowPause:true,paused:false,navPath:'/geo',navLabel:'查看曝光诊断'},
  {id:'br_3',kind:'AUTO_PAUSED',badge:'已自动暂停',tone:'amber',time:'2 天前 09:00',routine:'每周爆款线索巡检',title:'连续 2 次因桌面端离线未能采集，已自动暂停',summary:'恢复桌面端在线后可在此一键恢复巡检，无需重新配置。',allowResume:true,paused:true,navPath:'/settings/desktop',navLabel:'检查桌面端'}
]
let noteId,opener=null,popName='',backTarget
function notify(txt){
  clearTimeout(noteId)
  $('#notice').textContent=txt
  noteId=setTimeout(()=>$('#notice').textContent='',2500)
}
function hidePop(restore=false){
  popBox.hidden=true
  opener?.setAttribute('aria-expanded','false')
  if(restore) opener?.focus({preventScroll:true})
  popBox.replaceChildren()
  opener=null
  popName=''
}
function place(){
  if(!opener?.isConnected)return hidePop()
  const r=opener.getBoundingClientRect(),w=popBox.offsetWidth
  const bottom=innerHeight-r.bottom-14,top=r.top-14
  const up=top>bottom && bottom<popBox.scrollHeight+20
  const x=popBox.dataset.align==='right'?r.right-w:r.left
  Object.assign(popBox.style,{left:Math.max(10,Math.min(innerWidth-w-10,x))+'px',top:up?'auto':r.bottom+7+'px',
    bottom:up?(innerHeight-r.top+7)+'px':'auto',maxHeight:Math.min(480,up?top:bottom)+'px'})
}
function pop(anchor,name,html,width=248,align='left',focus=true){
  if(opener===anchor&&popName===name)return hidePop(true)
  hidePop()
  opener=anchor
  popName=name
  opener.setAttribute('aria-expanded','true')
  popBox.dataset.align=align
  popBox.dataset.kind=name
  popBox.hidden=false
  popBox.style.width=width+'px'
  popBox.innerHTML=html
  place()
  if(focus&&!narrow.matches)($('input',popBox)||$('button',popBox))?.focus({preventScroll:true})
}
function openBox(title,body,footer='',width=510){
  closeRef()
  if(!modal.open) backTarget=opener||document.activeElement
  hidePop()
  modal.style.width=width+'px'
  modal.innerHTML=`<header><h2 id="caption">${title}</h2>${tool('dismiss','X','关闭','push',18)}</header><div class="modal-body">${body}</div>${footer?`<footer>${footer}</footer>`:''}`
  if(!modal.open) modal.showModal()
  else $('header button',modal).focus({preventScroll:true})
  modal.scrollTop=0
}
function closeBox(){
  modal.close()
  backTarget?.focus?.({preventScroll:true})
}
function drawMast(){
  const narrowNav=state.slim||innerWidth<1090
  document.body.classList.toggle('slim',narrowNav)
  const activeTopic=topics.find(t=>t.id===state.active)
  const scopeTag=activeTopic?`<span class="badge neutral scope-pill">${esc(activeTopic.scope||'仅自己可见')}</span>`:''
  const pausedTag=state.pausedRoutines?`<span class="nav-count amber" aria-label="${state.pausedRoutines} 项托管需关注">${state.pausedRoutines}</span>`:''
  // 真实顶栏：单店折叠下拉只读展示门店名，多店才可下拉切换；右侧保留消息通知、帮助与账号账本菜单（管家播报固定在左侧会话栏顶部）
  const storeEl=state.multi
    ? btn('storeMenu',icon('Store',16)+`<span class="ellipsis">飞扬美发 · ${esc(state.store)}</span>`+icon('ChevronDown',14),'shop','aria-haspopup="true"')
    : `<span class="shop readonly-shop" title="单店模式默认隐藏门店切换">${icon('Store',16)}<span class="ellipsis">飞扬美发</span></span>`
  $('#mast').innerHTML=`<div class="brand">${bird(31)}<b translate="no">灵枢 <em>AI</em></b>${tool('slim','PanelLeftClose','收起业务导航','push')}</div>
   ${narrowNav?tool('slim','PanelLeftOpen','展开业务导航','expand-nav'):''}
   <h1>AI 经营总管家</h1>${scopeTag}<span class="sep mastline"></span>
   ${btn('settings',icon('SlidersHorizontal',15)+'<span>管家设置</span>'+pausedTag,'sub preferences','aria-label="管家设置" title="管家设置（经营画像、团队规范、个人偏好、主动托管）"')}
   ${btn('news',icon('Bell',15)+'<span>管家播报</span>'+(state.broadcastUnread?'<i class="newsDot"></i>':''),'sub briefing',`aria-label="管家播报${state.broadcastUnread?'，有未读消息':''}" title="管家播报"`)}
   ${btn('search',icon('Search')+'搜索任务、员工、功能…<kbd class="push">⌘ K</kbd>','global')}
   ${tool('helpPop','BookOpen','使用帮助','',16)}
   ${storeEl}
   ${btn('userMenu','汪','ico avatar','aria-label="账号与套餐余额" aria-haspopup="true"')}`
  const pendingBadge=state.pendingApprovals?`<span class="nav-count amber push">${state.pendingApprovals>99?'99+':state.pendingApprovals}</span>`:''
  $('#apps').innerHTML=appItems.map(([ic,label],i)=>{
    const tail=i===4?pendingBadge:i===5?`<span class="nav-lock push" title="旗舰版权益">${icon('LockKeyhole',13)}</span>`:''
    return `${i===0?'<div class="apphead">工作台</div>':i===5?'<div class="apphead">经营工具</div>':''}${btn('module:'+i,icon(ic,18)+`<span class="navlabel">${label}</span>`+tail,'appnav',`aria-label="${label}" title="${label}" ${i===0?'aria-current="page"':''}`)}`
  }).join('')+
   `<div class="fill"></div>${btn('comingSoon',icon('LayoutGrid',17)+'<span class="navlabel">即将上线</span>','appnav muted-nav','aria-haspopup="true"')}${btn('settings',icon('Settings',18)+'<span class="navlabel">设置</span>','appnav','aria-label="设置" title="设置"')}`
}
function drawRail(){
  const rail=$('#history')
  rail.hidden=!state.rail
  if(!state.rail)return rail.replaceChildren()
  rail.innerHTML=`<div class="row">${btn('new',icon('Sparkles',17)+'新会话','primary create')}${tool('rail','PanelLeftClose','收起会话栏','',18)}</div>
  ${search('findSession','搜索会话','⌘ K')}
  <div class="seg-filters" role="tablist" aria-label="会话状态筛选">${['全部','进行中','已归档'].map((label,i)=>btn('filter:'+i,label,'seg-btn',`role="tab" aria-selected="${state.filter===i}"`)).join('')}</div>
  <div id="sessions"></div>`
  $('#findSession').value=state.query
  $('#findSession').oninput=e=>{state.query=e.target.value;drawTopics()}
  drawTopics()
}
function drawTopics(){
  const items=topics.filter(t=>t.title.toLowerCase().includes(state.query.toLowerCase())&&(state.filter===0||(state.filter===2?t.archived:!t.archived)))
  const dotMap={running:['running','运行中'],pending:['pending','待审批'],unread:['unread','有新结果']}
  const rows=items.map(t=>{
    const d=dotMap[t.dot]
    const dot=d?`<i class="sdot ${d[0]}" title="${d[1]}" aria-label="${d[1]}"></i>`:''
    const sub=[t.archived?'已归档':t.time,state.multi?t.store:'',t.canWrite?'':'只读'].filter(Boolean).join(' · ')
    const moreBtn=t.canWrite?tool('more:'+t.id,'Ellipsis','管理「'+t.title+'」','more tiny'):''
    return `<div class="topic" ${state.active===t.id&&state.scene!=='news'?'aria-current="true"':''}>${btn('topic:'+t.id,`${dot}<span class="tstack fill"><span class="ellipsis">${esc(t.title)}</span><small class="ellipsis">${esc(sub)}</small></span>`,'subject',`title="${esc(t.title)}"`)}${moreBtn}</div>`
  }).join('')
  const loadMore=state.hasMoreSessions&&!state.query&&items.length?btn('moreSessions',state.loadingMore?'加载中…':'加载更多历史会话','link load-more',state.loadingMore?'disabled':''):''
  $('#sessions').innerHTML=(rows+loadMore)||`<div class="zero">${icon('FolderSearch',24)}没有匹配的会话${btn('filter:0','查看全部','link')}</div>`
}
function drawBar(){
  const t=topics.find(t=>t.id===state.active)
  const historyBtn=btn('rail',icon('History',16)+'<span>会话栏</span>','past','aria-label="展开会话栏"')
  const label=state.scene==='news'?'<div class="label ellipsis">管家播报 · 主动巡检时间线</div>':t?`<div class="label ellipsis">${esc(t.title)}</div>${t.canWrite?tool('more:'+t.id,'Ellipsis','会话选项','tiny'):'<span class="badge neutral">只读</span>'}`:''
  $('#bar').innerHTML=`${state.rail?'':historyBtn}
   ${!state.rail&&t?btn('new',icon('Plus',16)+'<span>新会话</span>','quick-new','aria-label="新会话" title="新会话"')+'<span class="sep"></span>':''}${label}
   <div class="push"></div>${btn('exOpen',icon('LayoutGrid',15)+'<span>A2UI 图鉴 · 48+16</span>','catalog-key','title="A2UI 组件图鉴（48 业务卡 + 16 基础原语）" aria-label="A2UI 图鉴"')}${btn('scene:thinking',icon('Activity',15)+'思考与规划','thinking-link',`aria-pressed="${state.scene==='thinking'}"`)}${btn('scene:decision',icon('ListRestart',15)+'双发裁决','decision-link',`aria-pressed="${state.scene==='decision'}"`)}
   ${btn('replay',icon('Play',14)+'<span>流式回放</span>','replay','aria-label="流式回放" title="回放回复"')}
   ${btn('views',icon('Layers2',15)+'设计视图'+icon('ChevronDown',13),'view')}`
}
function renderShell(){
  document.body.classList.toggle('with-history',state.rail)
  drawMast()
  drawRail()
  drawBar()
}
function showRail(flag){
  state.rail=flag
  // 真实桌面端展开会话栏不强制收起左侧业务导航
  renderShell()
}
// 真实 SessionActions：可见范围在浮层内原位单选切换，运行中会话禁用删除
function topicMenu(el,id){
  const t=topics.find(t=>t.id===id)
  const running=t.dot==='running'
  const groups=state.multi?['仅自己可见','本店共享','全企共享']:['仅自己可见','团队共享']
  const scopeRadios=`<div class="pop-group"><small class="pop-label">可见范围</small>${groups.map(v=>btn('visibility:'+id+','+v,`<span class="fill">${v}</span>`+((t.scope||groups[0])===v?icon('Check',14):''),'entry compact-entry',`role="menuitemradio" aria-checked="${(t.scope||groups[0])===v}"`)).join('')}</div>`
  pop(el,'topic',entry('rename:'+id,'Pencil','重命名')+'<hr>'+scopeRadios+'<hr>'+entry('archive:'+id,'Archive',t.archived?'恢复会话':'归档会话')+btn('delete:'+id,icon('Trash2',15)+`<span class="fill"><b>${running?'运行中不可删除':'删除会话'}</b></span>`,'entry danger',running?'disabled':''),214)
}
// 真实 ProactiveBroadcastView：纯净只读时间线，无底部输入框
function broadcastView(){
  const runningCount=broadcasts.filter(b=>!b.paused).length
  const pausedCount=broadcasts.filter(b=>b.paused).length
  const cards=broadcasts.map(b=>{
    const metrics=b.metrics?`<div class="gx-stats">${b.metrics.map(([k,v,d])=>`<div><small>${k}</small><b>${v}${d?`<em class="green"> ${d}</em>`:''}</b></div>`).join('')}</div>`:''
    const alerts=b.alerts?`<ul class="br-alerts">${b.alerts.map(([k,v])=>`<li><b>${k}</b><small>${v}</small></li>`).join('')}</ul>`:''
    const toggleBtn=b.paused?btn('brToggle:'+b.id,'恢复任务','secondary'):btn('brToggle:'+b.id,'暂停此任务','sub')
    return `<article class="exhibit br-card">
      <div class="ex-title">${tile(b.paused?'Clock3':b.kind==='THRESHOLD_ALERT'?'ShieldAlert':'SunMedium',b.tone==='amber'?'gold':'')}<div><h2>${esc(b.title)}</h2><small class="br-sub">${esc(b.routine)} · ${esc(b.time)}</small></div>${sf(b.tone,b.badge)}</div>
      <div class="ex-body"><p class="br-copy">${esc(b.summary)}</p>${metrics}${alerts}</div>
      <footer>${toggleBtn}${btn('brNav:'+b.id,esc(b.navLabel),'secondary')}${btn('brChat:'+b.id,icon('MessagesSquare',14)+'围绕简报深聊','primary push')}</footer>
    </article>`
  }).join('')
  return `<div class="br-stage"><div class="page">
    <div class="br-header"><div><h2>管家播报</h2><p>运行中托管 ${runningCount} 项 · 触达时段 08:00–21:00（东八区）${pausedCount?` · <span class="amber-text">${pausedCount} 项需关注</span>`:''}</p></div>
    ${btn('openRoutines',icon('SlidersHorizontal',15)+'管理托管','secondary')}</div>
    <div class="br-list">${cards}</div>
    <div class="br-more">${btn('brMore','加载更早播报','link')}</div>
  </div></div>`
}
// 真实 AiPreferenceModal 四 Tab 居中大弹窗（经营画像 / 团队规范 / 个人偏好 / 主动托管）
function openAiPreferenceModal(tab=state.prefTab){
  state.prefTab=tab
  const tabs=['经营画像','团队规范','个人偏好','主动托管']
  const tabBar=`<div class="pref-tabs" role="tablist">${tabs.map((t,i)=>btn('prefTab:'+i,t+(i===3&&state.pausedRoutines?` <span class="nav-count amber">${state.pausedRoutines}</span>`:''),'pref-tab',`role="tab" aria-selected="${i===tab}"`)).join('')}</div>`
  const meter=`<div class="pref-meter"><div class="row"><b>上下文记忆预算</b><small class="push">已用 680 / 2,000 字（34%）</small></div><div class="pref-bar"><i class="b1" style="width:18%" title="经营画像"></i><i class="b2" style="width:10%" title="团队规范"></i><i class="b3" style="width:6%" title="个人偏好"></i></div><small>经营画像 360 · 团队规范 200 · 个人偏好 120</small></div>`
  let panel=''
  if(tab===0){
    panel=`${meter}<div class="pref-form">
      <div class="row"><b>${state.multi?'当前作用域：'+state.store+'（可覆写品牌默认）':'飞扬美发 · 门店经营画像'}</b>${state.multi?btn('notifyPref','恢复继承品牌默认','link push'):''}</div>
      <label class="stack">主营服务与特色<textarea rows="2">专注细软发自然蓬松烫发、发质评估与发尾修护，强调先做发束测试再定卷度。</textarea></label>
      <label class="stack">营业时间与地址<input value="09:00–21:00 · 成都市双流区华阳街道佳兆业君汇上品"></label>
      <label class="stack">目标客群<input value="周边 3 公里 25–42 岁女性白领与宝妈，偏好自然好打理发型"></label>
    </div>`
  }else if(tab===1){
    panel=`${meter}<div class="pref-form">
      <label class="stack">品牌统一口吻（全店共享，仅老板/店长可编辑）<textarea rows="3">语气自然真诚、像熟客朋友聊天，禁止使用“全城第一”“保证不伤发”等绝对化承诺，不堆砌促销感叹号。</textarea></label>
      <label class="stack">价格与预约规范<input value="烫染项目须提醒提前一天预约，到店免费做 15 分钟发质评估"></label>
    </div>`
  }else if(tab===2){
    panel=`<div class="pref-list">
      <p class="muted">个人偏好仅对你自己生效，总管家在为你起草文案或汇报时自动遵循。</p>
      <div class="pref-item"><div><b>写老客回访话术时语气自然、不加表情</b><small>对话自动记住 · 2 天前</small></div>${btn('notifyPref','删除','link')}</div>
      <div class="pref-item"><div><b>经营周报先给结论和 2 条可执行动作，再附明细</b><small>手动添加 · 上周</small></div>${btn('notifyPref','删除','link')}</div>
    </div>`
  }else{
    panel=`<div class="pref-list">
      <div class="pref-item"><div><b>每日经营晨报 <span class="badge blue">运行中</span></b><small>每个营业日 08:30 · 仅自己可见 · 下次执行 明日 08:30</small></div>${btn('notifyPref','暂停','sub')}</div>
      <div class="pref-item"><div><b>AI 搜店曝光巡检 <span class="badge blue">运行中</span></b><small>每周一 09:30 · 豆包/DeepSeek/元宝 · 预计 6 积分/次</small></div>${btn('notifyPref','暂停','sub')}</div>
      <div class="pref-item"><div><b>每周爆款线索巡检 <span class="badge amber">需关注</span></b><small>因桌面端连续离线已自动暂停 · 可重新启用</small></div>${btn('notifyPref','恢复','primary')}</div>
    </div>`
  }
  openBox('管家设置',tabBar+panel,tab<2?`<small>修改仅在点击保存后生效</small>${btn('dismiss','取消','secondary push')}${btn('savePref','保存设置','primary')}`:btn('dismiss','完成','primary push'),660)
}
Object.assign(commands,{
  rail:()=>showRail(!state.rail),
  slim:()=>{state.slim=!state.slim;drawMast()},
  filter:(el,i)=>{state.filter=+i;drawRail();$$('.seg-btn')[+i]?.focus()},
  more:topicMenu,
  broadcast:()=>navigate('news'),
  openRoutines:()=>openAiPreferenceModal(3),
  prefTab:(el,i)=>openAiPreferenceModal(+i),
  savePref:()=>{closeBox();notify('管家设置已保存')},
  notifyPref:()=>notify('离线设计预览 · 操作已模拟'),
  brToggle:(el,id)=>{
    const item=broadcasts.find(b=>b.id===id)
    if(!item)return
    item.paused=!item.paused
    item.badge=item.paused?'已暂停':(item.kind==='THRESHOLD_ALERT'?'阈值预警':'晨间简报')
    item.tone=item.paused?'amber':'blue'
    state.pausedRoutines=broadcasts.filter(b=>b.paused).length
    renderShell()
    $('#stage').innerHTML=broadcastView()
    notify(item.paused?'已暂停该托管任务':'已恢复该托管任务')
  },
  brNav:(el,id)=>{
    const item=broadcasts.find(b=>b.id===id)
    notify(`站内白名单路由：${item?.navPath||'/workbench'}`)
  },
  brChat:(el,id)=>{
    const item=broadcasts.find(b=>b.id===id)
    navigate('home',{rail:state.rail})
    const field=$('#prompt')
    if(field&&item){
      field.value=`围绕这条简报帮我继续推进：「${item.title}」`
      resizePrompt();field.focus()
      notify('已预填简报上下文，可修改后发送')
    }
  },
  brMore:()=>notify('已显示全部近 7 天播报'),
  moreSessions:()=>{
    state.loadingMore=true;drawTopics()
    setTimeout(()=>{state.loadingMore=false;state.hasMoreSessions=false;drawTopics();notify('已加载全部历史会话')},450)
  },
  notifPop:el=>pop(el,'notif',`<header><b>消息通知</b>${tool('hide','X','关闭','tiny',15)}</header><p class="mc-picker">当前有 ${state.pendingApprovals} 条待审批事项等待处理。</p><div class="row menu-note">${btn('module:4','前往审批中心'+icon('ArrowUpRight',13),'link')}</div>`,260,'right'),
  helpPop:el=>pop(el,'help',`<header><b>使用帮助</b>${tool('hide','X','关闭','tiny',15)}</header>${entry('views','Layers2','设计视图与场景切换','快速核对所有真实交互状态')}${entry('exOpen','LayoutGrid','A2UI 组件图鉴（48+16）','逐项查看 48 张业务卡与 16 原语')}`,276,'right'),
  storeMenu:el=>pop(el,'store',`<header><b>切换门店</b>${tool('hide','X','关闭','tiny',15)}</header>${['总店','滨江店'].map(n=>entry('pickStore:'+n,'Store','飞扬美发 · '+n,'',state.store===n?icon('Check',14):'')).join('')}<hr>${entry('notifyPref','Settings','门店管理','前往门店管理页')}`,240,'right'),
  pickStore:(el,name)=>{state.store=name;hidePop();renderShell();notify('已切换至 飞扬美发 · '+name)},
  userMenu:el=>pop(el,'user',`<div class="ledger-card"><div class="row"><b>汪小帅</b><span class="badge blue push">成长版</span></div><small>${state.role==='OWNER'?'老板':state.role==='MANAGER'?'店长':'运营'} · 飞扬美发</small><div class="ledger-nums"><div><small>剩余积分</small><b>1,280</b></div><div><small>通讯余额</small><b>¥86.40</b></div></div></div><hr><div class="pop-group"><small class="pop-label">预览环境切换</small>${entry('toggleMulti','Store',state.multi?'当前：多店模式':'当前：单店模式',state.multi?'点击切回单店折叠':'点击切换多店下拉')}${entry('cycleRole','UsersRound','当前角色：'+(state.role==='OWNER'?'老板':state.role==='MANAGER'?'店长':'运营'),'点击切换以核对首页意图卡与权限')}</div><hr>${entry('aboutBox','Sparkles','关于灵枢 AI')}${entry('notifyPref','ArrowRightToLine','退出登录','','','danger')}`,268,'right'),
  toggleMulti:()=>{state.multi=!state.multi;hidePop();renderShell();notify(state.multi?'已切换为多店模式':'已切换为单店模式（门店下拉已折叠）')},
  cycleRole:()=>{
    const order=['OWNER','MANAGER','OPERATOR']
    state.role=order[(order.indexOf(state.role)+1)%order.length]
    hidePop()
    if(state.scene==='home')navigate('home',{rail:state.rail})
    else renderShell()
    notify('已切换预览角色：'+(state.role==='OWNER'?'老板':state.role==='MANAGER'?'店长':'运营'))
  },
  aboutBox:()=>openBox('关于灵枢 AI','<p>灵枢 AI 经营总管家交互设计稿，100% 对照真实业务逻辑、A2UI Catalog（48 业务卡 + 16 基础原语）与 5 类动作契约构建。</p><p class="muted"><a href="fonts/LICENSE.txt" target="_blank" rel="noopener">HarmonyOS Sans SC 字体许可</a></p>',btn('dismiss','关闭','primary')),
  topic:(el,id)=>{
    const t=topics.find(t=>t.id===id)
    if(t.dot==='unread')t.dot=''
    navigate(t.scene,{active:id,rail:!narrow.matches})
  },
  archive:(el,id)=>{
    const t=topics.find(t=>t.id===id)
    t.archived=!t.archived
    if(state.active===id)navigate('home')
    else drawRail()
    notify(t.archived?'会话已归档':'会话已恢复')
  },
  rename:(el,id)=>{
    const t=topics.find(t=>t.id===id)
    openBox('重命名会话',`<label class="stack">会话名称<input id="rename" name="title" autocomplete="off" maxlength="64" value="${esc(t.title)}"></label>`,btn('dismiss','取消','secondary')+btn('saveTitle:'+id,'保存名称','primary'))
    $('#rename').select()
    $('#rename').onkeydown=e=>{if(e.key==='Enter'&&!e.isComposing)commands.saveTitle(null,id)}
  },
  saveTitle:(el,id)=>{
    const title=$('#rename').value.trim()
    if(!title)return $('#rename').focus()
    topics.find(t=>t.id===id).title=title
    closeBox();renderShell()
  },
  visibility:(el,arg)=>{
    const [id,v]=arg.split(',')
    topics.find(t=>t.id===id).scope=v
    hidePop();renderShell();notify('会话可见范围已设为：'+v)
  },
  delete:(el,id)=>openBox('删除会话？',`「${esc(topics.find(t=>t.id===id).title)}」的对话记录将从当前列表中移除。`,btn('dismiss','取消','secondary')+btn('removeTopic:'+id,'删除会话','danger-btn')),
  removeTopic:(el,id)=>{
    topics.splice(topics.findIndex(t=>t.id===id),1)
    closeBox()
    if(id===state.active)navigate('home')
    else renderShell()
  },
  dismiss:closeBox,
  hide:()=>hidePop(true)
})
