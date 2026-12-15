
const $=s=>document.querySelector(s), main=$('main'), modal=$('dialog')
const esc=v=>String(v).replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('"','&quot;')
const icon=(n,w=17)=>`<svg aria-hidden="true" width="${w}" height="${w}" viewBox="0 0 24 24" stroke="currentColor" fill="none" stroke-width="1.8" stroke-linejoin="round" stroke-linecap="round">${icons[n]}</svg>`
const btn=(label,fn,style='btn',i='')=>`<button type="button" class="${style}" onclick="${fn}">${i?icon(i):''}${label}</button>`
const pill=(s,c='mute')=>`<span class="pill ${c}">${s}</span>`
const options=(arr,v)=>arr.map(s=>`<option ${v===s?'selected':''}>${esc(s)}</option>`).join('')
const select=(label,arr,v,fn)=>`<select class="input" style="width:auto;max-width:100%" aria-label="${label}" onchange="${fn}">${options(arr,v)}</select>`
const check=(label,v,fn)=>`<label><input type="checkbox" ${v?'checked':''} onchange="${fn}"> ${label}</label>`
const tabs=['版本与能力编排','对话试跑','版本对比']
const routes={
 '总控编排智能分级路由':'复杂任务自动切换至强推理模型，日常对话优先响应速度。',
 '通用对话默认路由':'均衡响应速度与生成质量，适合日常经营问答。',
 '营销文案创意路由':'结合图片内容生成适配社交平台的营销文案。',
 '私域客服低延迟路由':'当前所选路由策略尚未绑定可用模型，试跑或上线前请先前往模型网关完成绑定。',
 '旧版经营分析路由':'已停用，请更换路由后再发布。'}
const names=Object.keys(routes)
const tools=['知识库检索','读取附件','按需加载技能','合规检测','合规改写','多员工协同委派','跨会话业务移交','外部连接器']
const tips=['检索企业、门店和行业资料','解析文档、图片及音视频','按任务加载业务规范','识别广告法与平台风险','改写风险文案并复检','拆分任务，由其他员工协助处理','交接脱敏信息并开启新会话','按需展开已授权的外部工具']
const limits={
 最大推理步数:[12,1,30],单轮积分上限:[500,1,5000],'最长耗时（秒）':[300,10,600],连续失败上限:[3,1,5],重复调用阈值:[3,2,5],
 偏好记忆:['开启','关闭'],压缩保留消息数:[6,2,30],输出合规:['流式输出后标注','先检后发'],思考模式:['自动平衡','深度思考'],并发策略:['排队合并','防抖合并','拒绝并发'],'防抖窗口（毫秒）':[0,0,10000]}
const defaults=Object.fromEntries(Object.entries(limits).map(([k,a])=>[k,a[0]]))
const actions=['业务移交','客户管理 · 创建跟进','客户管理 · 全部写操作','全部外部连接器写操作']
const levels=['自动执行','操作前确认','强审批']
const promptText='你是灵枢 AI 经营总管家，负责拆解商家经营目标，按需调用知识库与合规工具。'
const base={路由:names[1],变更说明:'建立经营问答与知识检索能力',系统指令:promptText,技能:'按需自动加载',指定技能:[],委派目标:[],移交目标:[],审批:{},...defaults,...Object.fromEntries(tools.map((t,i)=>[t,i<4]))}
let versions,v,live,gray,rate,tenants,d,dirty,tab,read,openGov,serial,profile,logs,session,from,to,only,fail,timer
const ids=()=>Object.keys(versions).map(Number).sort((a,b)=>b-a)
const status=n=>n===live?'正式版':n===gray?'灰度 '+rate+'%':versions[n].state
const badge=n=>pill(status(n),n===live?'ok':n===gray?'info':'mute')
const freshness=n=>versions[n].tested||'尚未试跑'
function init(i=0){
 resetSave();$('output').hidden=true
 clearTimeout(timer);timer=null;modal.close()
 const b={...base,路由:names[0],合规改写:true,变更说明:'升级智能分级路由，增加合规改写',系统指令:promptText+'\n所有营销建议必须先经合规检查。'}
 const c={...b,外部连接器:true,审批:{[actions[3]]:levels[2]},变更说明:'外部写操作增加强审批'}
 const e={...c,多员工协同委派:true,跨会话业务移交:true,委派目标:['文案策划师','数据分析师'],移交目标:['合规专员'],最大推理步数:15,单轮积分上限:350,压缩保留消息数:8,变更说明:'限定协同员工，收紧单轮积分上限',系统指令:b.系统指令+'\n复杂任务可委派给文案策划师或数据分析师。'}
 versions={}
 ;[base,b,c,e].forEach((data,j)=>versions[j+1]={data,state:j?'草稿':'历史版',time:['12-02 09:30','12-10 16:15','12-12 19:20','12-14 22:40'][j]})
 live=2;gray=3;rate=20;tenants=['青禾咖啡'];serial=4;read=i===8;fail=i===10
 profile={name:'AI 经营总管家',code:'orchestrator',domain:'总控编排',on:true,avatar:'orchestrator',description:'拆解经营目标，协调数字员工完成获客、转化与复盘，帮助商家安排每天的经营任务。'}
 logs={};only=true;tab=0;session=0
 if(i===2){delete versions[4];serial=3}
 if(i===9){versions={1:{data:e,state:'草稿',time:'刚刚'}};serial=1;live=gray=0}
 if(i===4||i===5)e.路由=names[i-1]
 choose(i===1?3:i===2?2:serial)
 if(i===3){openGov=true;d.最大推理步数=99;dirty=true;draw();flushDraft(true)}
 if(i===6){tab=1;draw();send('请为青禾咖啡创建一条明天下午的客户跟进记录。',true)}
 if(i===7)release()
 if(i===11){openGov=true;$('details').open=true;$('#rules').scrollIntoView({block:'center'})}
 if(i===10){d.变更说明+='，验证保存';dirty=true;draw();flushDraft()}
}
function choose(n){
 resetSave();v=n;openGov=false;d=structuredClone(versions[v]?.data||base);session=0
 from=live||ids()[1];to=ids().find(x=>x!==from&&status(x)==='草稿')||ids().find(x=>x!==from)
 draw();main.scrollTop=0;rememberDemo()
}
function go(t){
 if(timer)return toast('请先停止生成')
 if(t===tab)return
 leave(()=>{tab=t;draw();main.scrollTop=0})
}
function draw(){
 const focused=document.activeElement
 const key=focused?.getAttribute('aria-label')||focused?.closest('label')?.textContent.trim()

 main.innerHTML=`<div class="wrap"><div class="row hint">${btn('数字员工','directory()','hint')} ${icon('chevron-right',13)} ${esc(profile.name)}</div>
 <div class="hero row"><img class="heroAvatar" width="88" height="88" src="${portrait(profile.avatar)}" alt=""><div class="bio">
 <div class="row"><h1>${esc(profile.name)}</h1>${pill(esc(profile.domain),'info')}
 ${read?pill('只读审计'):btn(profile.on?'● 已启用':'已停用','toggleProfile()',profile.on?'pill ok':'pill mute')}</div>
 <p class="intro">${esc(profile.description)}</p><small>${esc(profile.code)}　 ·　 ${live?'正式版 v'+live:'暂无正式版'} ${gray?'　 ·　 灰度 v'+gray+'（'+rate+'%）':''}　 ${pill(profile.code==='orchestrator'?'已关联 4 个套餐':'暂无关联套餐')}</small></div>
 ${read?'':`<div class="actions"><button class="btn" id="editIdentity" onclick="editProfile()">${icon('pencil')}编辑基础档案</button>${draftLink()}</div>`}</div>
 <div class="row tabs">${tabs.map((t,i)=>btn(t,`go(${i})`,tab===i?'active':'',['sliders-horizontal','messages-square','git-compare-arrows'][i])).join('')}</div>
 ${!v?'<section>暂无版本，请创建首版草稿。</section>':tab===0?editor():tab===1?chat():compare()}</div>`
 if(tab===0&&saveProblem&&dirty)showIssue(saveProblem,issue()?.[0])
 if(key)Array.from(main.querySelectorAll('select,input,button')).find(el=>(el.getAttribute('aria-label')||el.closest('label')?.textContent.trim())===key)?.focus({preventScroll:true})
 if(d.路由===names[4]&&$('[aria-label=模型路由]'))$('[aria-label=模型路由]').lastElementChild.disabled=true
 if($('#stream'))$('#stream').scrollTop=$('#stream').scrollHeight
}
function editor(){
 const edit=editable(), locked=v===gray
 return `<div class="split"><aside class="versions card"><h3>${icon('history')}版本记录 <small class="push">${ids().length} 个版本</small></h3>
 ${ids().map(n=>`<button class="version ${n===v?'active':''}" aria-pressed="${n===v}" onclick="leave(()=>choose(${n}))"><span class="row"><b>v${n}</b><span class="push">${badge(n)}</span></span><p>${esc(versions[n].data.变更说明||'未填写变更说明')}</p><small>${versions[n].time}</small></button>`).join('')}</aside>
 <article class="card"><div class="bar row"><h2>v${v} ${badge(v)}</h2><small>${edit?(v===live?'修改将生成草稿':''):'只读'}</small>
 <div class="actions">${read?'':btn('试跑此版本','go(1)','btn primary','play')}
 ${!read&&status(v)==='历史版'?btn('灰度发布','canary()','btn'):''}
 ${!read&&locked?btn('发布正式版','release()','btn'):''}
 ${!read&&v!==live?btn(locked?'调整灰度':edit?'发布版本':'回滚至此版',locked?'canary()':edit?'publishMenu()':'release()','btn'):''}
 ${ids().length>1?btn('对比','diffHere()','btn ghost'):''}</div></div>
 ${locked?'<div class="banner warn">灰度期间已锁定，关闭后将归档。配置变更请在草稿中进行。</div>':''}
 <fieldset ${edit?'':'disabled'} oninput="mark(event)" oncompositionend="mark(event)">
 <section><h3>${icon('network')}模型路由与指令</h3>${routeBox(d)}
 <div class="grid gap">${field('变更说明')}<label class="field">技能绑定${select('技能绑定',['按需自动加载','指定技能'],d.技能,'d.技能=this.value;draw()')}</label></div>
 ${d.技能==='指定技能'?targets('指定技能',['经营分析','活动策划','内容创作']):''}
 ${field('系统指令',true)}</section>
 <section><h3>${icon('boxes')}工具与协同 ${pill('已启用 '+tools.filter(k=>d[k]).length+' / 8','info')}</h3>${toolGrid(d)}</section>
 <section><details ${openGov?'open':''} ontoggle="openGov=this.open"><summary>高级运行治理　${pill(Object.keys(defaults).every(k=>defaults[k]===d[k])?'全部默认':'已自定义 '+Object.keys(defaults).filter(k=>defaults[k]!==d[k]).length+' 项')} <small>审批规则 <span id="ruleTotal">${Object.keys(d.审批).length}</span> 条</small></summary>${governance()}</details></section></fieldset>
 <div id="draftDelete">${edit&&v===draftId()?`<section>${btn('删除草稿','removeDraft()','bad','trash-2')}</section>`:''}</div></article></div>`
}
function routeBox(data){
 return `<div class="route row">${icon('cpu',22)}<div style="flex:1;min-width:0">${select('模型路由',names.slice(0,data.路由===names[4]?5:4),data.路由,data===d?'d.路由=this.value;draw()':'temp.路由=this.value;this.nextElementSibling.textContent=routes[this.value]')}
 <small>${routes[data.路由]}</small></div>${data===d?pill(['智能分级 · 识图','通用对话','多模态','未绑定模型','已停用'][names.indexOf(data.路由)],names.indexOf(data.路由)>2?'warn':'info'):''}</div>`
}
function field(k,multi=false){
 const attr=`class="input" id="${k}" oninput="d['${k}']=this.value"`
 return `<label class="field">${k}${multi?`<textarea ${attr}>${esc(d[k])}</textarea>`:`<input ${attr} value="${esc(d[k])}">`}</label>`
}
function toolGrid(data){
 return `<div class="grid">${tools.map((k,i)=>`<label class="tile"><input type="checkbox" ${data[k]?'checked':''} onchange="${data===d?'d':'temp'}['${k}']=this.checked;${data===d?'draw()':''}"><span>${k}<small>${tips[i]}</small></span></label>`).join('')}</div>`+(data===d?['委派目标','移交目标'].map((k,i)=>d[tools[i+5]]?targets(k,['文案策划师','数据分析师','合规专员','选品助手（停用）','直播助手（未发布）']):'').join(''):'')
}
function targets(k,arr){
 return `<p style="margin:16px 0 6px">${k} <small>${k==='指定技能'?'至少选择一项':'留空不限，停用或未发布的员工无法接收任务'}</small></p><div class="row gap">${arr.map(a=>check(a,d[k].includes(a),`d['${k}']=this.checked?[...d['${k}'],'${a}']:d['${k}'].filter(x=>x!=='${a}')`)).join('')}</div>`
}


function governance(){

 return `${btn('恢复护栏默认值','Object.assign(d,defaults);draw();mark()','btn ghost')}
 ${[0,5,7].map((start,i)=>`<h3 style="margin-top:16px">${['执行上限与防循环','上下文与记忆','合规、思考与排队'][i]}</h3><div class="grid">${Object.entries(limits).slice(start,[5,7,11][i]).map(([k,a])=>{
 const num=typeof a[0]==='number'
 return `<label class="field">${k}${num?`<input class="input" id="${k}" type="number" ${k.startsWith('防抖')&&d.并发策略!=='防抖合并'?'disabled':''} value="${d[k]}" oninput="d['${k}']=this.value===''?'':Number(this.value)">`:select(k,a,d[k],`d['${k}']=this.value;draw()`)}<small>默认 ${a[0]} ${num?' · '+a[1]+'–'+a[2]:''}</small></label>`
 }).join('')}</div>`).join('')}
 ${rulePanel()}`
}
let confirmAction,notice,temp
function toast(s){
 clearTimeout(notice);$('output').textContent=s;$('output').hidden=false
 notice=setTimeout(()=>$('output').hidden=true,3000)
}
function ask(title,body,label,fn,extra=''){
 modal.className=''
 modal.innerHTML=`<h2 class="gap" id="title">${esc(title)}<button class="push" onclick="modal.close()" aria-label="关闭">${icon('x')}</button></h2><form><div>${body}</div><div class="actions">${extra}${btn('取消','modal.close()')} ${label?`<button class="btn ${label.includes('删除')?'danger':'primary'}">${label}</button>`:''}</div></form>`
 confirmAction=fn
 $('dialog form').onsubmit=e=>{e.preventDefault();if(!$('dialog form').reportValidity())return;modal.close();confirmAction()}
 modal.showModal()
}
function removeDraft(){
 if(read||v!==draftId()||!flushDraft(true))return
 ask('删除草稿 v'+v+'？','删除后无法恢复。其他版本不受影响。','确认删除',()=>{delete versions[v];delete logs[v];choose(ids()[0])})
}
function toggleProfile(){
 ask(profile.on?'停用数字员工？':'启用数字员工？','将影响商家端的调用，平台试跑仍可使用。','确认',()=>{profile.on=!profile.on;draw();rememberDemo()})
}
function directory(){
 if(read)return go(0)
 leave(()=>ask('数字员工',`<p class="hint">本次演示仅保留当前员工，创建后可通过重置返回初始示例。</p>${btn(esc(profile.name)+'　能力编排','modal.close();go(0)','btn ghost')}`,read?'':'新建数字员工',()=>editProfile(true)))
}

