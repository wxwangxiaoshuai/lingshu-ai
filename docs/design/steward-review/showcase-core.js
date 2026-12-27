// 工作流卡使用同一组轻量排版元素，按任务分别组织证据、动作与影响范围。
const cxStack=(...sections)=>`<div class="gx-stack">${sections.join('')}</div>`
// 用语义键值对保持标签和值的阅读顺序，样式未载入时也能独立分行。
function cxFacts(rows,icons=[],privacy=false){
  const scope=`<small class="cx-privacy">${icon('LockKeyhole',13)}仅自己可见</small>`
  return `<dl class="cx-facts">${rows.map(([key,value],i)=>`<div>
    <dt>${icon(icons[i],16)}${esc(key)}</dt>
    <dd>${esc(value)}${privacy&&i===rows.length-1?scope:''}</dd>
  </div>`).join('')}</dl>`
}
function cxDawn(){
  const ripples=Array.from({length:13},(_,i)=>{
    const y=i*.91
    return `<path d="M0 88C54 ${88+y*.35} 88 ${60+y*1.2} 135 ${76+y}S203 ${104-y*3} 271 ${58+y*2}" />`
  }).join('')
  return `<svg class="cx-dawn" aria-hidden="true" viewBox="0 0 265 116" fill="none">
    <circle cx="162" cy="70" r="59" fill="var(--ref-wb-sun)" opacity=".055"/>
    <circle cx="162" cy="70" r="42" fill="var(--ref-wb-sun)" opacity=".11"/>
    <circle cx="162" cy="70" r="26" fill="var(--ref-wb-sun)"/>
    <path d="M2 87Q40 85 79 70T143 71Q161 77 186 65T231 59T273 46V99H2Z" fill="var(--ref-wb-wash-sky)"/>
    <path d="M4 85Q26 87 64 79T126 82Q164 90 202 69T276 59V105H4Z" fill="var(--ref-wb-line-mist)"/>
    <path d="M0 89C60 86 78 70 119 74S168 104 213 82S247 63 269 61V112H0Z" fill="var(--ref-wb-line-sky)"/>
    <path d="M0 88C54 88 88 60 135 76S203 104 271 58V116H0Z" fill="var(--ref-wb-cobalt-1)" fill-opacity=".37"/>
    <g stroke="var(--paper)" stroke-width=".55" opacity=".87">${ripples}</g>
    <path d="M52 93C120 77 154 108 221 79Q244 69 266 74V116H52Z" fill="var(--brand)" opacity=".44"/>
    <path d="M0 87C60 99 94 81 139 90S206 88 271 82V117H0Z" fill="var(--paper)"/>
    <g stroke="var(--action)" stroke-linecap="round" stroke-width="1.3">
      <path d="M88 46q5-1 9 3 2-5 8-6M105 35q4 0 6 3 2-4 6-4M77 37q3 0 5 2 1-3 4-3"/>
    </g>
    <path d="M132 95h17m5 0h22m-33 5h25m6 0h8m-27 5h10" stroke="var(--ref-wb-sun)" stroke-linecap="round" stroke-width="1.6"/>
  </svg>`
}
function cxRoutine(c){
  const {time,repeat}=c.schedule
  return cxStack(`<div class="cx-time"><time datetime="${time}">${time}</time><span>${repeat}</span></div>`,
    cxFacts(c.rows,['ListChecks','Store','MessagesSquare'],true))
}
const cxNote=(n,s)=>`<div class="gx-muted">${icon(n,16)}${s}</div>`
const cxPerson=(n,title,sub)=>`<div class="cx-person"><span>${icon(n,21)}</span><div><b>${title}</b><small>${sub}</small></div></div>`
const cxTrack=(items,current)=>`<ol class="cx-track">${items.map(([k,v],i)=>`<li class="${i===current?'current':i<current?'done':''}"><span>${i<current?icon('Check',13):i+1}</span><b>${k}</b><small>${v}</small></li>`).join('')}</ol>`
const cxMeter=(pct,copy)=>`<div class="cx-meter"><div><b>${copy}</b><small>${pct}%</small></div><i><span style="width:${pct}%"></span></i></div>`
function cxChange(from,to,oldText='原内容',newText='调整后'){
  return `<div class="cx-change"><div><small>${oldText}</small><del>${esc(from)}</del></div>${icon('ArrowRight',18)}<div><small>${newText}</small><b>${esc(to)}</b></div></div>`
}
function cxBrief(c){
  return cxStack(gxStats(c.rows),`<div class="cx-agenda">${[9,10,11,12,13,14,15,16,17,18].map((h,i)=>`<div class="${i===5||i===7?'open':''}"><i></i>${i===7?'16:30':h+':00'}</div>`).join('')}</div>`,cxNote('CalendarClock',c.detail))
}
function cxDiff(c){
  return cxStack(cxNote('FileText',c.detail),cxChange(c.rows[0][1],c.rows[1][1],'修订前','修订后'),cxNote('BookOpen','仅替换这段文字，其他章节保持不变。'))
}
function cxArticle(c){
  const [title,copy]=c.detail.split('\n')
  return `<div class="gx-side">${gxZoom(4,'封面','gx-cover')}${cxStack(gxMeta('门店主页','图文草稿'),`<h3>${title}</h3>`,gxWords(copy),gxCheck())}</div>`
}
function cxGraph(){
  return `<div class="cx-graph">${cxPerson('Sparkles','经营总管家','已确认推广目标')}
    <div>${cxPerson('FilePenLine','内容专员','正在准备文案')}${cxPerson('Image','设计专员','正在筛选授权素材')}</div>
    ${cxPerson('ShieldCheck','合并审稿','等待两项准备完成')}</div>`
}
function cxRoute(){
  const points=[[50,109],[165,46],[300,96],[470,35]]
  return `<div class="cx-route"><svg viewBox="0 0 530 150" role="img" aria-label="路线示意，从门店经花屿和拾光到白露">
  <rect width="530" height="150" fill="var(--wash)"/>
  <path d="M-10 39L154 65 242 -20 M-8 109L120 84 174 173 M25 168L60 -5 M181 -12L142 165 M235 178L267 -8 M374 -7L395 160 M471 -8L492 163 M550 95L235 126 M551 38L297 78" stroke="white" stroke-width="13" fill="none"/>
  <path d="M303 -12Q271 72 353 160" fill="none" stroke="#c6ecff" stroke-width="14"/>
  <path d="M50 109L122 89 165 46 215 47 300 96 385 75 470 35" stroke="var(--brand)" stroke-linecap="round" stroke-width="4" stroke-linejoin="round" fill="none"/>
  ${points.map(([x,y],i)=>`<g transform="translate(${x},${y})"><circle r="14" stroke="white" stroke-width="3" fill="${i?'var(--brand)':'var(--green)'}"/><text fill="white" y="5" font-size="14" text-anchor="middle">${i||'起'}</text></g>`).join('')}
  </svg><small>步行路线示意 · 1.6 公里</small></div>`
}
function cxLeads(map=false){
  const items=map?[['花屿花艺','步行 5 分钟 · 380 米','节日花束与造型联名'],['拾光摄影','步行 11 分钟 · 820 米','形象照与妆发合作'],['白露礼服','步行 21 分钟 · 1.6 公里','婚礼造型合作']]:
    [['小林','同城 · 询价','齐肩发做这种卷大概多少钱？'],['夏天','同城 · 预约','周六下午三点还有位置吗？'],['木木','咨询地址','华阳地铁站出来怎么走？']]
  return cxStack(map?cxRoute():cxNote('ShieldCheck','安全只读 · 不会自动回复顾客'),
    `<div class="cx-leads">${items.map(([name,sub,quote],i)=>`<label><input type="checkbox" class="cx-choice" name="lead${i}" checked><span><b>${name}</b><small>${sub}</small><span>${quote}</span></span></label>`).join('')}</div>`)
}
function cxCompetitors(){
  return cxStack(`<div class="cx-score"><strong>75<small> / 100</small></strong><div><b>门店信息健康分</b><small>3 项一致，1 项需修正</small></div></div>`,
    cxFacts([['高德地图','营业时间有偏差'],['百度地图、腾讯地图、大众点评','与门店档案一致']]),
    gxMore('查看营业时间修复指引',gxWords('进入商户管理页，将营业时间修正为 09:00–21:00，提交后等待平台审核。')),
    gxStats([['周边 3 公里','8 家同行'],['常见反馈','等位时间长'],['选题方向','预约与价格']]))
}
const cxLayouts={
  step_rail:c=>cxStack(cxTrack(c.rows,2)),
  hitl_approval:c=>cxStack(gxMeta('飞扬美发 · 总店','门店主页 · 公开可见'),`<div class="gx-letter">${gxWords(c.detail)}</div>`,gxCheck('文案合规检查通过 · 需负责人审批')),
  compliance_rewrite:c=>cxStack(cxNote('ShieldAlert','标题含有绝对化的效果承诺'),cxChange(c.rows[0][1],c.rows[1][1],'风险表达','建议改为'),gxWords(c.detail)),
  credit_insufficient:c=>cxStack(cxMeter(60,'可用 18 / 30 积分'),cxNote('HandCoins','补足 12 积分后可重新检查，尚未开始生成。')),
  lead_handoff:c=>cxStack(cxPerson('UserRound','咨询顾客 · 细软发烫发','来自门店名片 · 周末有空'),`<div class="gx-letter">${c.detail}</div>`,cxNote('CornerUpRight','交给总店店长跟进')),
  content_preview:cxArticle,
  manual_reconcile:c=>cxStack(cxFacts(c.rows),`<div class="cx-warning">${c.detail}</div>`,exMode?'':reconcileNote()),
  delegation_task_graph:cxGraph,
  kb_ingest_summary:c=>cxStack(cxMeter(67,'已入库 2 / 3 份'),cxTrack(c.rows,2)),
  kb_chunk_edit_confirm:cxDiff,
  business_profile_update:c=>cxStack(cxChange(c.rows[0][1],c.rows[1][1],'原营业时间','新营业时间'),cxNote('Store',c.detail)),
  personal_memory_notice:c=>cxStack(`<div class="gx-letter">${c.detail}</div>`,gxMeta('回访话术','仅自己可见')),
  routine_config_confirm:cxRoutine,
  proactive_brief:cxBrief,
  comment_lead_radar:()=>cxLeads(),map_lead_radar:()=>cxLeads(true),map_poi_competitor_radar:cxCompetitors
}
function coreBody(c){return cxLayouts[c.id](c)}
document.addEventListener('change',e=>{
  if(!e.target.matches('.cx-choice'))return
  const n=$$('.cx-choice:checked').length
  const button=$('[data-do=exAction]')
  button.disabled=!n;button.textContent=n?`加入线索池（${n}）`:'请选择线索'
})
