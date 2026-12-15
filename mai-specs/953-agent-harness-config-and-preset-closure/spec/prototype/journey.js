
function diffHere(){
 leave(()=>{tab=2;to=v;from=live&&live!==v?live:ids().find(n=>n!==v);draw()})
}
function changes(a,b){
 const left=versions[a]?.data||{},right=versions[b].data
 const show=x=>typeof x==='boolean'?x?'开启':'关闭':Array.isArray(x)?x.join('、')||'不限':String(x??'—')
 return Object.keys(right).flatMap(k=>{
 if(k==='审批')return [...new Set([...Object.keys(left.审批||{}),...Object.keys(right.审批)])].map(key=>['审批',key,left.审批?.[key]||'默认',right.审批[key]||'默认'])
 const group=k in defaults?'护栏':k==='外部连接器'?'连接器':tools.includes(k)?'工具':k.endsWith('目标')?'协同':k.includes('技能')?'技能':k==='系统指令'?'指令':k
 return [[group,k,show(left[k]),show(right[k])]]
 })
}
function summary(a,b){
 if(!a)return '<p>首次上线正式版</p>'
 const counts={}
 for(const [g,,x,y] of changes(a,b))if(x!==y)counts[g]=(counts[g]||0)+1
 return `<div class="row gap">${Object.entries(counts).map(([k,n])=>pill(k+' '+n,'info')).join('')||'配置相同'}</div>`
}
function lines(x,y,tag){
 const other=y.split('\n')
 return x.split('\n').map((line,i)=>line===other[i]?esc(line):`<${tag}>${tag==='ins'?'+':'−'} ${esc(line)}</${tag}>`).join('\n')
}
function pick(label,n,fn){
 return select(label,ids().map(x=>'v'+x+' · '+status(x)),'v'+n+' · '+status(n),'const n=parseInt(this.value.slice(1));'+fn)
}
function compare(){
 if(ids().length<2)return '<section class="card">只有一个版本，出现第二个版本后即可对比。</section>'
 const rows=changes(from,to).filter(([,,x,y])=>!only||x!==y)
 return `<article class="card"><div class="bar row">基准 ${pick('基准版本',from,'if(n===to)to=from;from=n;draw()')}
 ${btn('对调','[from,to]=[to,from];draw()','btn ghost','arrow-left-right')}目标 ${pick('目标版本',to,'if(n===from)from=to;to=n;draw()')}
 ${check('仅看差异',only,'only=this.checked;draw()')}
 ${btn('查看 v'+to,'tab=0;choose(to)','btn push')}</div>
 <section>${summary(from,to)}<table><thead><tr><th>配置项</th><th>v${from} · ${status(from)}</th><th>v${to} · ${status(to)}</th></tr></thead>
 <tbody>${rows.map(([g,k,x,y])=>`<tr><td><small>${g===k?'':g+'　'}</small>${esc(k)}</td><td>${g==='指令'?lines(x,y,'del'):esc(x)}</td><td class="${x!==y?'blue':''}">${g==='指令'?lines(y,x,'ins'):esc(y)}</td></tr>`).join('')}</tbody></table></section></article>`
}
function publishMenu(){
 leave(()=>ask('发布版本 v'+v,`<p>先选择生效范围，再确认本次变更。</p>${live?btn('灰度发布','modal.close();canary()','btn','users'):'首次上线请先发布正式版。'}`,'发布正式版',release))
}
function review(){
 const route=versions[v].data.路由
 return `<p>${live?'相对正式版 v'+live+' 的变更':'上线范围'}</p>${summary(live,v)}
 <p>${route}　${pill(freshness(v),versions[v].tested==='已发起试跑'?'info':'warn')}</p>
 ${route===names[3]?'<p class="banner warn">尚未绑定可用模型，继续上线可能导致商家无法对话。</p>':''}`
}
function blocked(){
 if(versions[v].data.路由!==names[4])return false
 ask('路由已停用','请先更换路由。历史版本可复制为新草稿后修改。','返回配置',draw);return true
}
function release(){
 if(read)return
 if(blocked())return
 const rollback=status(v)==='历史版'
 ask((rollback?'回滚至':'发布正式版 ')+'v'+v+'？',review()+`<p>${live?'当前正式版将归档。':''}${gray?(gray===v?'本版灰度将结束。':'灰度 v'+gray+' 仍对命中租户生效。'):''}${profile.on?'新会话使用新正式版，仍命中其他灰度的租户除外。已开始的会话不受影响。':'员工仍处于停用状态。'}</p>`,rollback?'确认回滚':'确认发布',()=>{
 if(live)versions[live].state='历史版'
 if(gray===v){gray=0;rate=0;tenants=[]}
 versions[v].state='正式版';live=v;choose(v);toast('正式版已更新为 v'+v)
 })
}
function canary(){
 if(!live)return toast('首次上线请先发布正式版')
 if(gray&&gray!==v)return ask('已有灰度版本 v'+gray,'请先关闭现有灰度，再开启新的灰度版本。','查看灰度版本',()=>choose(gray))
 if(!gray&&blocked())return
 const active=v===gray
 ask('灰度发布 v'+v,review()+`<label class="field">放量比例（%）<input class="input" id="rate" type="number" required min="0" max="100" value="${active?rate:10}"></label>
 <p>测试租户白名单</p>${['青禾咖啡','松间花店'].map(t=>check(t,active&&tenants.includes(t),'')).join('')}
 <p class="hint">白名单额外生效，即使比例为 0% 也会命中。灰度期间版本锁定，不能编辑或删除。</p>`,d.路由===names[4]?'':'确认灰度',()=>{
 rate=Number($('#rate').value);tenants=[...modal.querySelectorAll(':checked')].map(el=>el.parentElement.textContent.trim());gray=v;versions[v].state='灰度';choose(v)
 },active?btn('关闭灰度','closeGray()','bad'):'')
}
function closeGray(){
 const archived=gray
 function archive(clone){
   modal.close();gray=0;rate=0;tenants=[];versions[archived].state='历史版'
   if(!clone){choose(archived);return toast('灰度已关闭，v'+archived+' 已归档')}
   const target=createDraft(versions[archived].data)
   choose(target)
 }
 ask('关闭灰度 v'+v+'？','停止比例放量并清空白名单，新会话回到正式版 v'+live+'。当前版本将归档，已开始的会话不受影响。','确认关闭',()=>archive(false),'<button type="button" class="btn" id="archiveClone">' + (draftId()?'关闭并继续草稿 v'+draftId():'关闭并新建草稿') + '</button>')
 $('#archiveClone').onclick=()=>archive(true)
}
function sessions(){return logs[v]??=[{rows:[],rev:versions[v].rev||0,data:structuredClone(d)}]}
function fresh(){
 if(timer)return toast('请先停止生成')
 sessions().unshift({rows:[],rev:versions[v].rev||0,data:structuredClone(d)});session=0;draw()
}
function chat(){
 if(read)return '<section class="card">当前账号暂无对话试跑权限，请联系平台管理员开通数字员工管理权限。</section>'
 const list=sessions(),s=list[session],config=s.data,old=s.rev!==(versions[v].rev||0)
 const pending=s.rows.at(-1)?.pending
 const titles=list.map((item,i)=>'会话 '+(list.length-i)+' · '+(item.rows[0]?.q.slice(0,8)||'新对话'))
 return `<div class="split chat"><article class="card"><div class="bar row">${pick('试跑版本',v,'if(timer){draw();return}choose(n)')}
 ${select('历史会话',titles,titles[session],'if(!timer)session=this.selectedIndex;draw()')}
 ${btn('新会话','fresh()','btn push','plus')}${old?'':btn('删除','dropSession()','bad')}</div>
 ${freshness(v)==='修改后未重测'?'<div class="banner warn">该草稿在最近一次试跑后有新修改，建议重新试跑验证。</div>':''}
 <section class="stream" id="stream">${s.rows.map(r=>`<div class="msg">${esc(r.q)}</div><b class="row"><img src="${portrait(profile.avatar)}" width="32" height="32" alt=""> ${esc(profile.name)}</b>
 <div class="track"><small>${r.mode}　›　分析需求　›　${r.pending?'等待审批':r.result?'已结束':'生成中…'}</small>
 ${r.source?'<p class="hint">命中「'+esc(r.source)+'」 · '+r.level+'</p>':''}
 ${r.pending&&!old?`<div class="route"><h3>${r.action} ${pill(r.level,'warn')}</h3><p class="gap">${esc(r.payload)}</p>
 <div class="row">${btn('批准并继续',"decide('批准')",'btn primary')}${btn('修改','modify()')}${btn('拒绝',"decide('拒绝')",'bad')}</div></div>`:r.pending?'配置已更新，旧审批已失效':`<p>${esc(r.result||'正在分析任务…')}</p>${r.result?`<small>${r.end||'正常完成'} · ${r.steps||2} 步 · ${r.tier} · 1.8 秒</small>`:''}`}</div>`).join('')||'<h2 class="gap">发送第一条试跑消息</h2><p class="gap muted">验证指令、路由和工具的配合。示例不会真实写入外部系统。</p>'+btn('试试「为青禾咖啡创建跟进记录」',"send('为青禾咖啡创建跟进记录')",'btn ghost')}</section>
 <section>${old?'<div class="banner warn">此会话使用旧配置，仅供查看。请新建会话重测。</div>':pending?'<small>请先处理上方审批，再发送下一条消息。</small>':`<textarea class="input gap" id="message" aria-label="试跑消息" placeholder="试试创建跟进、更新客户、添加标签、创建日程、修改日程或移交…" onkeydown="if(event.key==='Enter'&&!event.shiftKey&&!event.isComposing){event.preventDefault();send(this.value)}"></textarea>
 <div class="row">${select('本轮思考模式',limits.思考模式,s.mode||config.思考模式,'sessions()[session].mode=this.value')}${timer?btn('停止生成','stopRun()','btn push'):btn('发送试跑',"send($('#message').value)",'btn primary push','send')}</div>`}</section></article>
 <aside class="card"><section><h3>${icon('sliders-horizontal')}会话配置 · v${v}</h3>${pill(old?'旧配置 · 只读':freshness(v),'info')}
 ${[['模型路由',config.路由],['执行上限',config.最大推理步数+' 步 / '+config.单轮积分上限+' 积分'],['启用工具',tools.filter(k=>config[k]).length+' 项'],['审批规则',Object.keys(config.审批).length+' 条'],['运行身份','平台账号 · 不扣商家积分']].map(([k,val])=>`<p style="margin-top:16px"><small>${k}</small><br>${val}</p>`).join('')}</section><section>${btn('返回编排','go(0)','btn ghost')}${btn('版本对比','go(2)','btn')}</section></aside></div>`
}
function send(q,instant=false){
 if(sessions()[session].rows.at(-1)?.pending||timer||!q.trim()||sessions()[session].rev!==(versions[v].rev||0))return
 if(names.indexOf(d.路由)>2)return toast(routes[d.路由])
 const s=sessions()[session]
 const r={q,mode:s.mode||d.思考模式,tier:d.路由===names[0]?'智能分级':'常规档',payload:'青禾咖啡 · 明天下午回访，确认活动意向'}
 s.rows.push(r);versions[v].tested='已发起试跑';rememberDemo()
 function finish(){
 timer=null
 const action=catalogue.find(row=>row[3]&&q.includes(row[3]))||(/回访/.test(q)?catalogue[1]:null)
 if(d.最大推理步数===1){r.end='达到步数上限';r.steps=1;r.result='任务未完成，请调整执行上限后重试。'}
 else if(action){
 const [group,key,label]=action
 const handoff=key==='agent.handoff'
 if(handoff&&!d.跨会话业务移交)r.result='未开启跨会话业务移交。'
 else if(!handoff&&!d.外部连接器)r.result='外部连接器未开启，无法执行该动作。'
 else{
 const range=catalogue.find(row=>row[1]===key.split('.').slice(0,2).join('.')+'.*')
 const match=(handoff?[label]:[label,range[2],actions[3]]).find(k=>d.审批[k])
 r.level=match?d.审批[match]:levels[1]
 r.source=match||'工具默认等级'
 r.action=label;r.group=group
 r.payload=({'agent.handoff':'将客户需求移交给合规专员','connector.crm.update_customer':'青禾咖啡 · 更新客户意向','connector.crm.add_tag':'青禾咖啡 · 添加高意向标签','connector.calendar.create_event':'明天 14:00 · 客户回访','connector.calendar.update_event':'客户回访 · 改至明天 15:00'})[key]||r.payload
 if(r.level===levels[0])r.result='已自动执行（模拟） · '+r.payload
 else r.pending=true
 }
 }else r.result='建议先查看近 7 天的新客来源和到店转化，再为高意向客户安排一次回访。'
 draw()
 }
 if(instant)return finish()
 timer=setTimeout(finish,1800);draw()
}
function stopRun(){
 clearTimeout(timer);timer=null
 Object.assign(sessions()[session].rows.at(-1),{end:'已停止',result:'本轮已停止生成。',steps:1});draw()
}
function decide(action,confirmed=false){
 if(sessions()[session].rev!==(versions[v].rev||0))return toast('配置已更新，本轮审批已失效')
 if(!confirmed&&action==='批准'&&sessions()[session].rows.at(-1).level===levels[2])
 return ask('确认执行「'+sessions()[session].rows.at(-1).action+'」？',esc(sessions()[session].rows.at(-1).payload),'确认批准',()=>decide(action,true))
 const r=sessions()[session].rows.at(-1)
 r.pending=false;r.result=action==='批准'?'已批准并执行（模拟） · '+r.payload:'已拒绝，未执行该动作。'
 if(action==='拒绝')r.end='审批拒绝'
 draw()
}
function modify(){
 const r=sessions()[session].rows.at(-1)
 ask('修改操作内容',`<input class="input" required id="payload" aria-label="操作内容" value="${esc(r.payload)}">`,'更新并返回审批',()=>{r.payload=$('#payload').value;draw()})
}
function dropSession(){
 if(timer)return toast('请先停止生成')
 ask('删除本次试跑会话？','删除后无法恢复，不影响版本配置。','确认删除',()=>{sessions().splice(session,1);if(!sessions().length)delete logs[v];session=0;draw()})
}
$('#fold').innerHTML=icon('panel-left')
$('#fold').onclick=()=>document.body.classList.toggle('fold')
$('#side').innerHTML=['平台运营','系统概览','数字员工','模型网关','技能与连接器','平台知识库','治理与观测','运行观测','订阅与计价','成员与权限'].map((s,i)=>{
 const n=['','layout-dashboard','bot','cpu','cable','book-open','','activity','wallet','users'][i]
 return !n?`<label>${s}</label>`:i===2?btn('<span>数字员工</span>','directory()','',n):`<div>${icon(n)}<span>${s}</span></div>`
}).join('')
$('#search').insertAdjacentHTML('afterbegin',icon('search'))
$('#search').onclick=()=>ask('快速前往',tabs.map((s,i)=>btn(s,`modal.close();go(${i})`,'btn ghost')).join(''))
document.onkeydown=e=>{if((e.metaKey||e.ctrlKey)&&e.key==='k'){e.preventDefault();$('#search').click()}}
$('#scene').onchange=e=>init(e.target.selectedIndex)
$('#reset').onclick=()=>{$('#scene').selectedIndex=0;init()}
window.onbeforeunload=e=>{if(dirty&&!flushDraft())e.preventDefault()}
resumeDemo()

