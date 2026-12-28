// 离线评审仅演示呈现和草稿，不请求接口。预设对应真实角色、行业及会话状态。
const options = {
  view:{shop:'A · 门店版',focus:'B · 对话版'},
  stage:{low:'积分不足',first:'首次使用',daily:'日常使用',active:'有待办',offline:'网络断开'},
  role:{owner:'老板',manager:'店长',operator:'运营'},
  trade:{general:'未设置',food:'餐饮',beauty:'美业',edu:'教育',care:'医疗'},
  scope:{one:'单店',many:'多店'}
}
const query = new URLSearchParams(location.search)
const config = Object.fromEntries(Object.entries(options).map(([key,values])=>{
  const value = query.get(key)
  return [key,Object.hasOwn(values,value) ? value : Object.keys(values)[0]]
}))
const labels = {leads:'找新客',content:'写内容',retention:'管老客',audit:'做体检'}
const initialGoal = ()=>({owner:'audit',manager:'retention',operator:'content'})[config.role]
const examples = {
  general:['附近口碑好的门店','全城最好口碑、绝对 100% 满意保证','门店招牌服务体验','同城潜在客户'],
  food:['附近口碑好的聚餐餐厅','全城最好吃、绝对零差评的招牌菜','招牌菜探店','写字楼和企业团餐客户'],
  beauty:['附近口碑好的美业护理门店','保证一次见效、全城最好口碑','到店护理前后对比','周边社区和商圈的潜在客群'],
  edu:['附近靠谱的体验课程机构','包过保提分、全城第一名师','真实学员课堂体验','周边学校与社区家长'],
  care:['附近服务规范的口腔门诊','根治不复发、100% 无痛保证','日常护理解答','周边社区居民']
}
const profile = '帮我梳理门店的经营画像，包括行业、主打产品、客单价和目标客群。请一步步问我。'
const checkCopy = ()=>`帮我检查这段宣传语能不能发：「${examples[config.trade][1]}」。请标出风险词，并给出修改建议。`
function questions(){
  const [topic,,subject,customers] = examples[config.trade]
  const assistant = state.connected ? '已连电脑助手' : '需连电脑助手'
  return {
    audit:[
      [4,'文案合规检查','找出风险词，给出改写建议',checkCopy()],
      ['search','AI 搜店体检','看看 AI 会不会推荐你的店',`帮我做一次 AI 搜店体检，看看顾客搜「${topic}」时，AI 会不会推荐我们店。`],
      ['map','门店地图体检','核对地图信息，对比同行口碑','帮我核对地图上的门店信息，再分析周边 3 公里内同行的差评主要集中在哪些方面。']
    ],
    leads:[
      ['search','AI 搜店实测','看看顾客能否搜到你的店',`帮我测一下顾客问 AI「${topic}」时能不能找到我们店。`],
      ['talk','从评论找客户','筛出问价、想来店里的顾客','帮我查看最近一条热门视频的评论，挑出问价和有到店意向的顾客。',assistant],
      ['map','地图找客户','找周边潜客，规划拜访路线',`帮我找出门店 3 公里内的${customers}，再规划一条拜访路线。`]
    ],
    content:[
      [0,'拆解热门视频','分析开头，改写成门店脚本',`找出近期热门的「${subject}」视频，拆解开场为什么能吸引人，再为我们店起草一版脚本。`],
      ['pen','写门店推荐文章','提炼特色，起草多平台文案','结合我们店的特色，写一篇适合多个平台的推荐文章，发布前先让我确认。'],
      [1,'做活动海报','搭配一条周末活动朋友圈','帮我做一张周末到店福利海报，再配一段自然、不像硬广的朋友圈文案。']
    ],
    retention:[
      [2,'回访老客','给半个月没来的顾客写条问候','帮我给超过 15 天没来的老客拟一条自然亲切的回访消息，发之前先给我确认。','需连企微'],
      ['pen','起草门店朋友圈','搭配实拍图，写一段日常分享','结合门店实拍素材，起草一条接地气的朋友圈，确认后再交给员工发表。','需连企微'],
      ['talk','整理常见问题','复盘近 7 天咨询，补齐回答','把过去 7 天顾客经常问、我们没答好的问题整理出来，生成标准话术补充到店铺资料库。','需连企微']
    ]
  }
}
const state = {
  goal:Object.hasOwn(labels,query.get('goal')) ? query.get('goal') : initialGoal(),
  mode:0, references:[], previous:'', store:'湖滨店', checkedCopy:false, connected:false
}
const text = $('#question')
const blocked = ()=>['low','offline'].includes(config.stage)
const owner = ()=>config.role==='owner'
const experienced = ()=>['daily','active'].includes(config.stage)

// 评审首屏直接展示“做体检”对应的宣传语示例，不需要先点击步骤或聚焦输入框。
function prepareExample(task){
  const low=config.stage==='low'
  const audit=config.view==='shop'&&state.goal==='audit'
  const review=low&&(task==='copy'||(task!=='profile'&&audit))
  text.value=review?checkCopy():low?profile:''
  state.draftStep=review?1:low?0:undefined
  state.previous=review?profile:''
  state.previousStep=review?0:undefined
  state.seeded=review
}
function saveView(){
  const params = new URLSearchParams({...config,goal:state.goal})
  // 链接只记录预置任务的标识，不写入用户输入的内容。
  if(config.stage==='low'){
    if(text.value===profile)params.set('task','profile')
    if(text.value===checkCopy())params.set('task','copy')
  }
  history.replaceState(null,'','?'+params)
}
function loadView(){
  document.body.dataset.view = config.view
  const hour=new Date().getHours()
  $('#time-greeting').textContent=hour<12?'上午好':hour<18?'下午好':'晚上好'
  $('.art').innerHTML = horizon() + (config.view==='shop' ? street() : signature())
  $('#role').textContent = options.role[config.role]+'视角'
  $('#location').hidden = config.scope==='one'
  $('#location').innerHTML = icon('Store')+state.store+icon('ChevronDown',13)
  $('#demo').innerHTML = icon('SlidersVertical',14)+'设计预览'+icon('ChevronUp',13)
  $('#goals').innerHTML = Object.entries(labels).map(([key,label])=>
    `<button role="tab" id="goal-${key}" aria-controls="ideas" data-goal="${key}">${label}</button>`).join('')
  // 顺序与实际键盘导航一致，门店版先选择步骤再编辑草稿。
  const guide = $('#guide')
  if(config.view==='shop'){
    $('.editor').before(guide)
    $('.salute').append($('#restore'))
  }else $('.suggestions').after(guide,$('#restore'))
  guide.hidden = experienced()
  $('#restore').hidden = true
  showGoal(state.goal)
  updateDraft()
}
function showGoal(id){
  state.goal = id
  const panel = $('#ideas')
  panel.setAttribute('aria-labelledby','goal-'+id)
  for(const tab of $('#goals').children){
    const current = id===tab.dataset.goal
    tab.setAttribute('aria-selected',String(current))
    tab.tabIndex = current ? 0 : -1
  }
  panel.innerHTML = questions()[id].map(([art,title,detail,,need],index)=>`
    <button class="idea" data-index="${index}" aria-label="${title}，${detail}。${need||''} 点击填入提问">
      ${vignette(art)}${icon('ArrowUpRight')}
      <span class="copy"><strong>${title}</strong><small>${detail}</small>${need?`<em>${need}</em>`:''}</span>
    </button>`).join('')
}
$('#goals').onclick = event=>{
  const tab = event.target.closest('[data-goal]')
  if(!tab)return
  showGoal(tab.dataset.goal)
  saveView()
}
$('#goals').onkeydown = event=>{
  const keys = Object.keys(labels)
  const i = keys.indexOf(state.goal)
  const next = {ArrowRight:(i+1)%4,ArrowLeft:(i+3)%4,Home:0,End:3}[event.key]
  if(next===undefined)return
  event.preventDefault()
  showGoal(keys[next])
  $('#goal-'+state.goal).focus()
  saveView()
}
$('#ideas').onclick = event=>{
  const button = event.target.closest('.idea')
  if(button) fillDraft(questions()[state.goal][button.dataset.index][3])
}

// 选卡只改文字。原稿可以撤回，附件、选中技能与联网模式都不受影响。
function fillDraft(value){
  const step=[profile,checkCopy()].indexOf(value)
  if(value!==text.value){
    // 连续浏览多个示例时，始终可以回到点选第一张卡前的草稿。
    if(!state.previous||state.seeded){
      state.previous = text.value
      state.previousStep=state.draftStep
      state.seeded=false
    }
    if(value===state.previous)state.previous=''
    text.value = value
  }
  state.draftStep=step
  if(config.stage==='low')saveView()
  updateDraft()
  text.focus()
  text.setSelectionRange(value.length,value.length)
}
function feedback(){
  if(config.stage==='low')return ['HandCoins',owner()?'积分不足，充值后可发送':'积分不足，请联系老板充值',owner()?'去充值':'',creditPreview]
  if(config.stage==='offline')return ['WifiOff','网络已断开，可继续编辑','重新连接',reconnect]
  if(state.previous)return ['Undo2','已填入示例，发送前可以修改。','恢复原稿',undoDraft]
  if(config.stage==='active')return config.role==='operator'
    ? ['Activity','1 个后台任务进行中','查看进度',showActivity]
    : ['Clock3','2 项操作待审批 · 1 个后台任务进行中','查看待办',showActivity]
  return null
}
function updateDraft(){
  const content = Boolean(text.value.trim()||state.references.some(r=>r.kind==='file'))
  $('#send').disabled = blocked()||!content
  $('#voice').disabled = blocked()
  const info = feedback()
  $('.feedback').hidden = !info
  const undo = state.previous && blocked()
  $('#help').innerHTML = undo ? '<button id="undo" aria-label="恢复原稿" title="恢复原稿">'+icon('Undo2',13)+'恢复原稿</button>'
    : content&&!blocked()?'回车发送':''
  if(undo)$('#undo').onclick=undoDraft
  if(info){
    const [symbol,label,action,handle] = info
    const tip = blocked()&&content?'。草稿已保留':''
    $('.feedback').dataset.state = blocked()?config.stage:'active'
    $('#notice').innerHTML=icon(symbol,17)+'<span>'+label+tip+'</span>'
    $('#resolve').hidden=!action
    $('#resolve').innerHTML=action+icon('ChevronRight',14)
    $('#resolve').onclick=handle
  }
  if(!info)$('#notice').replaceChildren()
  if(!$('#guide').hidden)drawSteps()
}
function undoDraft(){
  text.value=state.previous
  state.draftStep=state.previousStep
  state.previous=''
  state.seeded=false
  if(config.stage==='low')saveView()
  updateDraft()
  text.focus()
}
text.oninput=()=>{
  if(!text.value.trim())state.draftStep=undefined
  state.previous=''
  state.seeded=false
  updateDraft()
  if(text.value==='/')openMenu($('[data-pop=skill]'),true)
}
text.onkeydown=event=>{
  if(event.key!=='Enter'||event.shiftKey||event.isComposing||event.keyCode===229)return
  event.preventDefault()
  if(!$('#send').disabled)sendPreview()
}
