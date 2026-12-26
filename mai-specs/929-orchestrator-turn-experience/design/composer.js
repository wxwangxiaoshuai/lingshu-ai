// 929 设计演示：所有文件仅显示名称，不读取内容，不录音或连接外部服务。
const toolbar=k=>document.querySelector('.bar [data-do="'+k+'"]')
const draft=$('draft'),picker=$('picker')
const tools=[
 ['门店经营诊断','分析客流、复购与经营机会','chart-no-axes-combined','官方'],
 ['老客回访话术','按上次服务项目和到店时间写私信','message-circle','企业'],
 ['推广文章创作','从门店优势出发，起草搜索推广文章','pen-line','官方'],
 ['预约安排','整理今日空档与待确认预约','calendar-days','企业'],
 ['门店知识问答','查阅价目表、护理说明与服务流程','book-open','企业'],
 ['活动策划','规划档期、活动内容和邀约节奏','gift','官方']]
const apps=[['企业微信','飞扬美发 · 客户运营','messages-square'],['知乎','飞扬美发 · 品牌号','file-text'],['门店日历','总店 · 预约排班','calendar-days']]
const local={},current=()=>local[scene]??={skills:[],files:[],scope:null,queue:[]}
let panelName='',filter='全部',typingSlash=false,thinking=true,web=0,condition='',timer,seconds=0
const live=()=>scene===2&&running!=='stop'
const pick=(k,t,cl='')=>'<button type="button" class="'+cl+'" data-pick="'+k+'">'+t+'</button>'
const tile=(i,k)=>'<span class="tile t'+i%4+'">'+icon(k)+'</span>'
const entry=(key,i,[name,desc,glyph],tail='',attrs='')=>'<button type="button" class="entry" data-pick="'+key+'" '+attrs+'>'+tile(i,glyph)+'<span class="grow"><strong>'+name+'</strong><small>'+desc+'</small></span>'+tail+'</button>'
const closePanel=(focus=false)=>{clearInterval(timer);panelName='';typingSlash=false;picker.hidden=true;picker.innerHTML='';document.querySelectorAll('.bar [aria-expanded]').forEach(b=>b.setAttribute('aria-expanded','false'));if(focus)draft.focus()}
window.resetPicker=()=>{closePanel();condition=''}
function sizePanel(){
 const space=document.querySelector('.box').getBoundingClientRect().top-22
 picker.style.setProperty('--room',Math.max(140,space)+'px')
}
function syncComposer(){
 const s=current(),pure=live()&&steer,bad=s.files.some(f=>f.error)
 $('chips').innerHTML=s.skills.map(i=>pick('skill:'+i,icon(tools[i][2])+tools[i][0]+icon('x'))).join('')+(s.scope?pick('auto',icon('plug')+(s.scope.length?'本轮限定 '+s.scope.length+' 个连接器':'本轮不使用连接器')+icon('x')):'')
 $('chips').querySelectorAll('button').forEach(b=>b.title='移除'+b.textContent)
 $('filelist').hidden=!s.files.length
 $('filelist').innerHTML=s.files.map((f,i)=>'<div class="asset flex">'+tile(i,f.audio?'play':'file')+'<div class="grow"><b class="clip">'+esc(f.name)+'</b><small class="'+(f.error?'amber':'')+'">'+(f.error?'当前不支持':f.pending?'上传中…':f.note)+'</small></div><button class="remove" aria-label="移除附件 '+(i+1)+'" data-pick="remove:'+i+'">'+icon('x')+'</button></div>').join('')
 $('waitingList').innerHTML=s.queue.map((q,i)=>'<div class="flex">'+icon('clock')+'<small>排队 '+(i+1)+'</small><span class="grow clip">'+esc(q.text||q.files[0]?.name||'技能任务')+'</span>'+pick('edit:'+i,'编辑')+pick('drop:'+i,'撤回')+'</div>').join('')
 const warning=condition==='offline'?'连接已断开，草稿已保留。'+pick('retry','重新连接','blue'):bad?'当前能力不支持部分附件。'+pick('clear','移除不兼容附件','blue'):pure&&(s.files.length||s.skills.length||s.scope)?'补充任务仅支持文字。'+pick('queue','切回下一条执行','blue'):''
 const tip=pure?(running==='paused'?'任务已暂停，补充内容将在继续执行后生效。':'这条要求会补充到正在处理的任务中。'):condition==='locked'?'当前模式固定使用深度思考，暂不支持联网。':''
 $('alertline').innerHTML=warning||tip?'<div class="hint flex '+(warning?'warn':'')+'">'+(warning||tip)+'</div>':''
 toolbar('send').disabled=!!warning||s.files.some(f=>f.pending)||(!draft.value.trim()&&!s.files.length&&!s.skills.length)
 toolbar('send').title=live()?(pure?'补充当前任务':'排入下一条'):'发送 · Enter'
 toolbar('send').setAttribute('aria-label',toolbar('send').title)
 toolbar('think').setAttribute('aria-pressed',thinking||condition==='locked')
 toolbar('think').innerHTML=icon(condition==='locked'?'lock-keyhole':'brain')+'<span>深度思考</span>'
 toolbar('think').disabled=toolbar('web').disabled=condition==='locked'
 toolbar('web').setAttribute('aria-pressed',web===1&&condition!=='locked')
 toolbar('web').innerHTML=icon('globe')+'<span>'+['联网搜索','已开启联网','已关闭联网'][condition==='locked'?0:web]+'</span>'
 toolbar('web').title=['按需联网','始终联网','不联网'][web]
 toolbar('attach').disabled=document.querySelector('[data-pick=voice]').disabled=pure
 draft.placeholder=pure?(running==='paused'?'继续执行后补充要求…':'补充当前任务的要求…'):live()?'排入下一条消息…':s.skills.length===1?'使用「'+tools[s.skills[0]][0]+'」，补充你的要求…':'继续提问，或输入 / 使用技能…'
 draft.style.height='';if(draft.scrollHeight>draft.clientHeight)draft.style.height=draft.scrollHeight+'px'
 sizePanel()
}
function skillList(query=''){
 const s=current()
 $('results').innerHTML=condition==='failed'?'<p class="hint warn">暂时无法获取技能列表。</p>'+pick('retry','重新加载','border'):tools.map((t,i)=>{
 if((filter!=='全部'&&t[3]!==filter)||!t.join('').includes(query.trim()))return ''
 return entry('skill:'+i,i,t,s.skills.includes(i)?'<span class="blue">'+icon('circle-check')+'</span>':'<small>'+t[3]+'</small>','aria-pressed="'+s.skills.includes(i)+'"')
 }).join('')||'<p class="sub">没有匹配的技能，试试「回访」或「门店」。</p>'
}
function connections(){
 const s=current(),ids=s.scope??apps.map((_,i)=>i)
 $('results').innerHTML='<p class="sub">'+(!s.scope?'自动发现 · 管家会按需调用已连接系统':ids.length?'仅本轮生效 · 已选择 '+ids.length+' 个系统':'本轮已屏蔽全部连接器')+'</p>'+apps.map((a,i)=>entry('app:'+i,i,a,'<span class="switch"></span>','role="switch" aria-checked="'+ids.includes(i)+'"')).join('')+'<p class="sub">推荐连接</p>'+entry('auth',3,['内容平台','同步门店作品与互动数据','globe'],'<span class="blue">去连接</span>')+'<div class="footnote flex">'+pick('auto','恢复自动发现','blue')+pick('manage','管理连接器 →','push')+'</div>'
}
function openPicker(name,slash=false){
 closePanel();panelName=name;typingSlash=slash;picker.dataset.name=name;picker.hidden=false
 const trigger=toolbar(name)||document.querySelector('[data-pick=voice]')
 trigger.setAttribute('aria-expanded','true');trigger.setAttribute('aria-controls','picker')
 const title={skills:'选择技能',connect:'本轮连接器',attach:'添加附件',web:'联网搜索',voice:'语音附件'}[name]
 picker.innerHTML='<div class="ph flex"><h3>'+title+'</h3><button aria-label="关闭选择器" class="push icon" data-pick="close">'+icon('x')+'</button></div><div id="results"></div>'
 if(name==='skills'){
 filter='全部'
 $('results').insertAdjacentHTML('beforebegin',(slash?'':'<label class="finder">'+icon('search')+'<input id="lookup" aria-label="搜索技能" placeholder="搜索技能名称或用途"></label>')+'<div class="filters flex">'+['全部','企业','官方'].map(t=>pick('filter:'+t,t)).join('')+'</div>')
 picker.querySelector('.filters button').setAttribute('aria-pressed','true')
 skillList(slash?draft.value.slice(draft.value.lastIndexOf('/')+1):'')
 if(!slash){$('lookup').oninput=()=>skillList($('lookup').value);$('lookup').focus()}
 picker.insertAdjacentHTML('beforeend','<div class="footnote flex">↑ ↓ 选择　Enter 使用　Esc 关闭'+pick('close','完成','push blue')+'</div>')
 }
 if(name==='connect')connections()
 if(name==='web')$('results').innerHTML=[['自动判断','需要最新信息时联网','brain'],['开启联网','回答时搜索公开资料','globe'],['关闭联网','仅使用已有信息及已授权资料','lock-keyhole']].map((t,i)=>entry('net:'+i,i,t,web===i?icon('circle-check'):'','aria-pressed="'+(web===i)+'"')).join('')
 if(name==='attach')$('results').innerHTML=entry('file',0,['从设备选择','图片、文档、音频或视频','paperclip'])+entry('sample',1,['试用示例附件','春季服务价目表.pdf · 326 KB','file-text'])+'<div class="footnote">设计演示只展示文件名，不读取或上传文件。</div>'
 if(name==='voice'){
 seconds=0
 $('results').innerHTML='<div class="wave flex">'+Array.from({length:40},(_,i)=>'<i style="height:'+(6+Math.round(30*Math.sin(i*2.3)**2))+'px"></i>').join('')+'</div><div class="flex">'+pick('close','取消')+'<b class="push" id="seconds">00:00</b>'+pick('save','添加语音','primary push')+'</div><p class="sub">模拟录制 · 未使用麦克风</p>'
 timer=setInterval(()=>{$('seconds').textContent=new Date(++seconds*1000).toISOString().slice(14,19)},1000)
 }
 sizePanel()
}
function addFiles(items){
 const s=current();s.files.push(...items);closePanel(true);syncComposer()
 setTimeout(()=>{items.forEach(f=>f.pending=false);syncComposer()},1000)
}
function composeSend(){
 syncComposer();if(toolbar('send').disabled)return
 const s=current(),text=draft.value.trim()
 if(window.askAssistant&&!live()&&askAssistant(text,s))return
 if(live()&&!steer)s.queue.push({text,files:s.files,skills:s.skills,scope:s.scope})
 else chats[scene]=(chats[scene]||'')+speech([...s.skills.map(i=>tools[i][0]),text,...s.files.map(f=>f.name)].filter(Boolean).join(' · '))+'<p class="note thought">'+(live()?(running==='paused'?'已记录，继续执行后生效':'已补充到当前任务'):'设计演示 · 未实际发送')+'</p>'
 Object.assign(s,{files:[],scope:null,skills:[]});draft.value='';closePanel(true);render();syncComposer();$('thread').scrollTop=$('thread').scrollHeight
}
Object.assign(actions,{attach:()=>openPicker('attach'),skills:()=>openPicker('skills'),connect:()=>openPicker('connect'),web:()=>openPicker('web'),think:()=>{thinking=!thinking;syncComposer()},send:composeSend})
for(const name of ['pause','queue','steer','end','new','edit']){
 const run=actions[name]
 actions[name]=()=>{run();if(name==='end'){steer=false}syncComposer()}
}
$('file').onchange=()=>{addFiles([...$('file').files].map(f=>({name:f.name,note:Math.ceil(f.size/1024)+' KB',pending:true})));$('file').value=''}
draft.oninput=()=>{
 const match=draft.value.match(/(?:^|\s)\/([^/\s]*)$/)
 if(match){if(!typingSlash)openPicker('skills',true);else skillList(match[1])}
 else if(typingSlash)closePanel()
 syncComposer()
}
document.addEventListener('click',e=>{
 const b=e.target.closest('[data-pick]');if(!b)return
 const [key,val]=b.dataset.pick.split(':'),i=Number(val),s=current()
 if(key==='close')closePanel(true)
 if(key==='review')actions.confirm()
 if(key==='filter'){filter=val;picker.querySelectorAll('.filters button').forEach(el=>el.setAttribute('aria-pressed',el===b));skillList($('lookup')?.value??draft.value.split('/').pop())}
 if(key==='skill'){
 s.skills=s.skills.includes(i)?s.skills.filter(x=>x!==i):[...s.skills,i]
 if(typingSlash)draft.value=draft.value.slice(0,draft.value.lastIndexOf('/'))
 closePanel(true)
 }
 if(key==='app'){
 const ids=s.scope??apps.map((_,n)=>n);s.scope=ids.includes(i)?ids.filter(n=>n!==i):[...ids,i]
 connections();picker.querySelector('[data-pick="app:'+i+'"]').focus()
 }
 if(key==='auto'){s.scope=null;if(panelName==='connect')connections()}
 if(key==='auth'||key==='manage'){closePanel();show(key==='auth'?'授权前核对':'已连接的系统',(key==='auth'?'<p>请确认使用飞扬美发的企业账号，授权读取作品与互动数据。</p>':apps.map(a=>'<p>'+a[0]+' · '+a[1]+'</p>').join(''))+'<p class="muted">设计演示不会访问外部系统。</p>'+btn('close','返回','primary push'))}
 if(key==='net'){web=i;closePanel(true)}
 if(key==='voice')openPicker('voice')
 if(key==='save')addFiles([{name:'语音消息',note:Math.max(seconds,1)+' 秒 · 模拟录音',audio:true}])
 if(key==='file')$('file').click()
 if(key==='sample')addFiles([{name:'春季服务价目表.pdf',note:'326 KB · 已准备好',pending:true}])
 if(key==='remove')s.files.splice(i,1)
 if(key==='clear')s.files=s.files.filter(f=>!f.error)
 if(key==='retry'){condition='';if(panelName==='skills')openPicker('skills');else toast('已恢复连接，草稿仍在')}
 if(key==='queue')actions.queue()
 if(key==='drop')s.queue.splice(i,1)
 if(key==='edit'){
 if(draft.value||s.files.length||s.skills.length||s.scope)return toast('请先处理输入框中的草稿')
 const q=s.queue.splice(i,1)[0];draft.value=q.text;Object.assign(s,{skills:q.skills,files:q.files,scope:q.scope});actions.queue();draft.focus()
 }
 syncComposer()
})
document.addEventListener('pointerdown',e=>{if(!picker.contains(e.target)&&!(e.target===draft&&typingSlash))closePanel()})
document.addEventListener('keydown',e=>{
 if(!panelName||e.isComposing)return
 if(e.key==='Escape'){e.preventDefault();closePanel(true);return}
 const items=[...picker.querySelectorAll('.entry')],at=items.indexOf(e.target)
 if(!items.length){if(typingSlash&&e.key==='Enter')e.preventDefault();return}
 if(['ArrowDown','ArrowUp'].includes(e.key)){e.preventDefault();items[at<0?(e.key==='ArrowDown'?0:items.length-1):(at+(e.key==='ArrowDown'?1:-1)+items.length)%items.length].focus()}
 if(e.key==='Enter'&&(e.target===draft||e.target===$('lookup'))){e.preventDefault();items[0].click()}
},true)
window.addEventListener('resize',sizePanel)
$('content').onchange=e=>{if(e.target.name==='think')thinking=e.target.checked;else if(e.target.name==='web')web=e.target.checked?1:2;syncComposer()}
const cases={idle:'输入',skills:'技能',connect:'连接器',attach:'附件',voice:'语音',web:'联网',running:'执行中',queue:'排队',paused:'暂停',waiting:'待审批',locked:'能力限制',error:'附件异常',failed:'技能异常',offline:'断线'}
function demo(k){
 closePanel()
 const index=['running','queue','paused'].includes(k)?2:k==='waiting'?1:0
 if(index!==scene)jump(index)
 condition=k;running=k==='paused'?'paused':'active';steer=k==='paused'
 const s=current()
 s.files=s.files.filter(f=>!f.error)
 if(k==='error')s.files.push({name:'造型样片.mov',error:true})
 if(k==='queue'&&!s.queue.length)s.queue.push({text:'再整理一份回访名单',files:[],skills:[],scope:null})
 if(k==='waiting')invite='wait'
 render();syncComposer()
 if(k==='waiting'){
  $('run').hidden=false
  $('run').innerHTML=icon('clock')+'<span class="grow">等待你确认邀请</span>'+pick('review','核对邀请','blue')
 }
 document.querySelectorAll('[data-case]').forEach(b=>b.setAttribute('aria-pressed',b.dataset.case===k))
 if(['skills','connect','attach','voice','web','failed'].includes(k))openPicker(k==='failed'?'skills':k)
 else draft.focus()
 $('thread').scrollTop=$('thread').scrollHeight
}
syncComposer()
function startDemo(){
 if(!location.hash.startsWith('#composer'))return
 if(document.querySelector('.demo'))return demo(location.hash.split('-')[1]||'skills')
 const bar=document.createElement('div');bar.className='demo flex'
 bar.innerHTML='<small>输入区预览</small>'+Object.entries(cases).map(([k,v])=>'<button data-case="'+k+'">'+v+'</button>').join('')
 document.querySelector('main').prepend(bar)
 bar.onclick=e=>{const k=e.target.dataset.case;if(k){demo(k)}}
 demo(location.hash.split('-')[1]||'skills')
}

startDemo()
window.addEventListener('hashchange',startDemo)
