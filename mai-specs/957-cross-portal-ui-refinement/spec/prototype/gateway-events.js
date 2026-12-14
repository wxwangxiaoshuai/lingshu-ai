const pickScene=()=>groups.map((o,i)=>'<optgroup label="'+['大盘','渠道与模型','路由策略','在线试跑','调用明细','异步任务'][i]+'">'+Object.entries(o).map(([k,t])=>'<option value="'+k+'">'+t+'</option>').join('')+'</optgroup>').join('')
let manageFilters=null,accountTrigger=''
function render(){
let wasOpen=dlg.open,prev=s
let keepRoute=wasOpen&&$('#routeType')&&['#tier','#chain','#contract'].includes(location.hash)
let draft=keepRoute?all('dialog .inside input,dialog .inside select').filter(el=>el.id||el.closest('.fields')===all('dialog .fields')[0]).map(el=>[el.id,el.value]):[]
if(!wasOpen&&prev){origin=prev;filterState=Object.fromEntries(all('#page select,#page input').filter(e=>e.id).map(e=>[e.id,e.value]))}

s=location.hash.slice(1)||'home'
if(!Object.hasOwn(scenes,s))s='home'
if(['batch','unitBatch','mixBatch','noPrice'].includes(s))mountChosen()
if(s in priceExamples)mi=priceExamples[s]
if(s==='unitBatch'||s==='mixBatch'){pi=s==='unitBatch'?2:1;chosen=new Set([0,1,2])}
group=groups.findIndex(o=>s in o)
if(s==='home')read=false
if(s==='read')read=true
if(s==='voice')mi=9
if(s==='vector'){ri=1;chain=[2]}
if(s==='advanced'&&ri===0){ri=2;chain=[6]}
if(s==='newRoute'){if(prev!=='newRoute'){draftType=0;chain=[]}creating=true}
else if(!['tier','contract','chain'].includes(s))creating=false
if(['chain','tier','contract','newRoute'].includes(s)&&ri!==5)ri=0
if(s==='cancelled')statuses[ji]='已取消'
if(s==='retry'&&!launched){launched=true;jobNames.push('视频生成');statuses.push('排队中')}
tab=['home','providers','routes',flow?'routes':'providers','calls','jobs'][group]
if(s==='trip'&&prev!=='trip')restored=false
mainTabs.jobs='异步任务 ('+inflight()+')'
let message=s==='ready'?'':read?info('当前为只读预览 · 无网关管理与定价权限'):div('healthbar','<b>配置待完善</b>'+b('route:4','1 条策略未绑定')+(dueCount()?b('unpriced',dueCount()+' 个模型待配价'):'')+(unhealthy(3)?b('bad','1 个渠道异常'):'')+(restored?'':b('trip','1 条策略熔断')))
$('#page').innerHTML=seg(mainTabs,tab,'tabs')+message+(s==='failure'?panel(div('zero','大盘加载失败'+B('home','重新加载'))):tab==='home'?dashboard():tab==='providers'?assets():tab==='routes'?routes():logs(tab==='jobs'))
$('footer select').innerHTML=pickScene();$('footer select').value=s
if(origin===s&&wasOpen)for(let [key,val] of Object.entries(filterState)){let f=$('#page #'+key);if(f)f.value=val}
all('.pager button').forEach(el=>el.disabled=true)
if(['home','ready','noData','failure','read','providers','first','bad','models','unpriced','routes','trip','custom','missing','calls','jobs','active'].includes(s)){dlg.close();backTo='';filterRows()
if(wasOpen&&accountTrigger)$('#page [data-go="'+accountTrigger+'"]')?.focus({preventScroll:true})
accountTrigger=''
return}

let [body,actions,style]=[null,assetsDialog,routeDialog,playground,callDetail,jobDetail][group]()
dlg.className=style||(group===1||backTo==='manage'?'wide flowbox':'drawer')
dlg.innerHTML=div('dock',h(['discover','probe','degraded','batch','noPrice','unitBatch','mixBatch'].includes(s)?'发现与挂载模型':pricingKeys.includes(s)?'配置模型单价':scenes[s])+grow(b('close','关闭 ×','btn')))+div('inside',body)+div('bottom','<select aria-label="预览场景">'+pickScene()+'</select>'+B('close',backTo?'返回':s==='manage'?'完成':['batch','noPrice','unitBatch','mixBatch'].includes(s)?'完成并返回':'取消')+actions)
$('dialog select[aria-label="预览场景"]').value=s
if($('#routeType'))$('#routeType').disabled=!creating
if(s==='manage'){
dlg.classList.add('manageBox')
if(manageFilters){
$('dialog #search').value=manageFilters.keyword
$('dialog #pricing').selectedIndex=manageFilters.pricing
}
}
if(s==='edit')$('#modelType').disabled=true
if(!dlg.open)dlg.showModal()
all('dialog .meter').forEach(initRate)
if(s==='margin'&&$('dialog .meter')?.elements)simulate($('dialog .meter'))
if(keepRoute){let fields=Array.from(all('dialog .fields')[0].querySelectorAll('input,select'));draft.forEach(([id,val],i)=>{let f=id?$('#'+id):fields[i];if(f){f.value=val;if(id.startsWith('mod'))f.dispatchEvent(new Event('change',{bubbles:true}))}})}
if(group===2&&routeDraft){all('dialog .inside input,dialog .inside select,dialog .inside details').forEach((e,j)=>{let a=routeDraft[j];if(a){e.value=a[0];if(e.type==='checkbox')e.checked=a[1];if(e.tagName==='DETAILS')e.open=a[2]}});routeDraft=null}
$('.inside').scrollTop=0;filterRows()
}
function filterRows(){
let scope=dlg.open?dlg:$('#page'),tables=scope.querySelectorAll('table')
for(let table of tables){
let count=0
for(let tr of table.tBodies[0].rows){
let txt=tr.textContent,ok=true
for(let id of ['vendor','kind','pricing','billing','jobStatus','tenant','search']){
let f=scope.querySelector('#'+id)
if(!f||!f.value||f.selectedIndex===0)continue
ok=ok&&(f.value==='仅看在途任务'?/运行中|排队中|转存中/.test(txt):tab==='calls'&&id==='search'?tr.querySelector('small').textContent===f.value:txt.toLowerCase().includes(f.value.toLowerCase()))
}
if(tab==='calls'&&!dlg.open&&source)ok=ok&&(source===2?txt.includes('平台内部'):!txt.includes('平台内部'))
tr.hidden=!ok;if(ok)count++
}
table.parentElement.nextElementSibling.hidden=!!count;if(!dlg.open&&$('.pager small'))$('.pager small').textContent='共 '+count+' 条'
}
}
function go(k){if(k===s)render();else location.hash=k}
function toast(t){let el=document.createElement('div');el.className='toast';el.setAttribute('role','status');el.textContent=t;(dlg.open?dlg:document.body).append(el);setTimeout(()=>el.remove(),2200)}
function closeView(){if(backTo){let k=backTo;backTo='';return go(k)}if(origin&&['models','unpriced','providers','bad','active','jobs','routes','custom','calls','trip'].includes(origin)&&((group===3&&['models','unpriced','providers','routes','custom','trip'].includes(origin))||groups[group][origin]))return go(origin);go(group===1&&['edit','voice','price','peak','remove','create','detach'].includes(s)?'models':tab)}
function nav(g){
if(g==='dict'){go('discover');return toast('开放字典已刷新')}
if(g==='系统概览')return location.assign('admin.html')
if(g==='模型网关')return go('home')
if(g==='menu')return document.body.classList.toggle(innerWidth<=960?'expanded':'compact')
if(g==='next')return go(keys[keys.indexOf(s)+1]||'home')
if((g==='calls'||g==='jobs')&&dlg.open&&((g==='calls'&&group===4)||(g==='jobs'&&group===5)))return closeView()
if(g==='close')return closeView()
if(g==='done'){closeView();return toast('模拟保存完成 · 未写入线上配置')}
if(g==='refresh')return toast('已刷新示例数据')
if(['sync','unlock','ping'].includes(g))return toast({sync:'已模拟同步非锁定字段',unlock:'模拟解除锁定',ping:pi===3?'探活异常，请检查凭证':'模拟探活成功 · 92 ms'}[g])
if(g==='cost'||g==='volume'){cost=g==='cost';return render()}
if(g==='restore'){restored=true;return go('routes')}
if(g==='models'||g==='providers'||g==='unpriced'||g==='bad'){filterProvider=-1;flow=''}
if(g==='addVoice')return $('.voices').insertAdjacentHTML('beforeend',voiceRow('',''))
if(g==='commit'){stopped.add('m'+mi);return go('models')}
if(g==='delete'){
if(s==='deleteR'){deleted.add('r5');return go('custom')}
if(s==='removeP'&&pi===0||s==='remove'&&mi===0)return go('impact')
if(s==='removeP'){deleted.add('p'+pi);owner.forEach((o,i)=>{if(o===pi)deleted.add('m'+i)})}else deleted.add('m'+mi)
return closeView()
}
if(g==='clear'){$('#response').textContent='等待试跑';$('dialog textarea').value='';return}
if(g==='stop'){if($('#response'))$('#response').textContent='已停止本次预览';return}
if(g==='running')ji=s===tests[7]?5:0
if(g==='run'){let tpl=document.createElement('template');tpl.innerHTML=playground()[0];$('#response').innerHTML=tpl.content.querySelector('#response').innerHTML;return toast('已展示试跑示例，未调用真实模型')}
if(g==='attach'||g==='videoLink'){$('#attach').innerHTML=g==='attach'?field('本地预览 · 不上传','','file'):field('视频链接 · 示例');return}
if(g==='join'){let i=models.indexOf($('#candidate').value);if(i<0||chain.includes(i))return toast('请选择尚未加入的模型');chain.push(i);$('#nodes').innerHTML=nodes();return}
if(g==='batch'&&!chosen.size)return toast('请先选择待挂载模型')
if(Object.hasOwn(scenes,g))return go(g)
toast('当前为模型网关预览 · '+g)
}
// 复测只更新当前列表，避免后台完成时打断已打开的编辑弹窗。
function probeAccount(i){
const item=checks[i]
if(item.busy||read||stopped.has('p'+i))return
item.busy=true
render()
setTimeout(()=>{
item.busy=false
item.time=new Date().toTimeString().slice(0,5)
if(item.ms===null&&!item.reason)item.reason='请求超时，请核对接口地址'
else {item.ms=92;item.reason=''}
if(dlg.open||!['bad','providers'].includes(s))return
render()
const trigger=$('[data-go="ping:'+i+'"]')||$('#page .notice [data-go="providers"]')
trigger?.focus({preventScroll:true})
toast(providers[i]+(item.ms===null?' · 探活超时':' · 连接正常，92 ms'))
},650)
}
document.onclick=e=>{
let target=e.target.closest('[data-go]');if(!target){$('.popmenu')?.remove();return}
let [g,index]=target.dataset.go.split(':'),i=Number(index)
$('.popmenu')?.remove()
if(g==='moreP'||g==='moreM'){
let p=g==='moreP',off=stopped.has((p?'p':'m')+i)
let el=document.createElement('div');el.className='popmenu'
el.innerHTML=(p?b('account:'+i,'编辑配置'):'')+b((p?'toggleP:':'toggleM:')+i,off?'启用':'停用')+b((p?'removeP:':'remove:')+i,'删除','link bad')
let r=target.getBoundingClientRect();el.style.right=Math.max(8,innerWidth-r.right)+'px';el.style.top=Math.min(innerHeight-130,r.bottom+5)+'px';document.body.append(el);el.querySelector('button').focus();return}
if(['saveRate','saveBatch','mul','addWindow','removeWindow','simulate'].includes(g))return meterAction(g,i,target)
if(g==='ping'&&index!==undefined)return probeAccount(i)
if(!dlg.open&&['account','expand','discover'].includes(g))accountTrigger=target.closest('.popmenu')?'moreP:'+i:target.dataset.go
if(g==='expand'){manageFilters=null;pi=i;backTo='';return go('manage')}
if(s==='manage'&&['edit','play','price','create','discover'].includes(g)){
manageFilters={keyword:$('dialog #search').value,pricing:$('dialog #pricing').selectedIndex}
backTo='manage'
}
if(g==='price'&&group===2){backTo=s;routeDraft=Array.from(dlg.querySelectorAll('.inside input,.inside select,.inside details'),e=>[e.value,e.checked,e.open])}
if(g==='discover'){chosen=new Set([0,1].filter(j=>!models.includes(catalog[i][j])));measured=-1}
if(g==='route'||g==='scope')backTo=''
if(g==='manual'){pi=i;return go('create')}
if(g==='due'){filterProvider=i;return go('unpriced')}
if(g==='measure'){if(pi!==0)return toast('所选模型无需对话能力实测');measured=i;return go('probe')}
if(g==='dropVoice')return target.parentElement.remove()
if(index===undefined)return nav(g)
if(['account','discover','scope','removeP','ping','toggleP'].includes(g))pi=i
if(['edit','price','remove','play','toggleM'].includes(g))mi=i
if(g==='scope'){filterProvider=i;return go('models')}
if(g==='toggleM'||g==='toggleP'){
let k=(g==='toggleM'?'m':'p')+i
if(stopped.has(k))stopped.delete(k)
else if(!i)return go('impact')
else if(i===1&&g==='toggleM')return go('detach')
else stopped.add(k)
return render()}
if(g==='play'){activeModel=i;flow='';return go(tests[kindOf(i)])}
if(g==='testRoute'&&creating){flow='route';activeModel=draftType;return go(tests[draftType])}
if(g==='testRoute'){activeModel=0;flow='route';ri=i;return go(tests[[0,2,6,4,9,0][i]])}
if(g==='route'){creating=false;ri=i;chain=[[0,1],[2],[6],[4],[],[1,0]][i];return go(['tier','vector','advanced','advanced','advanced','tier'][i])}
if(['up','down','drop'].includes(g)){let x=chain.splice(i,1)[0];if(g!=='drop')chain.splice(i+(g==='up'?-1:1),0,x);$('#nodes').innerHTML=nodes();return}
if(g==='traceDetail')return go(Object.keys(groups[4])[i+1])
if(g==='release'){ji=i;return go('release')}
if(g==='jobDetail'){ji=i;return go(statuses[i]==='已取消'?'cancelled':['job','product','transcript','timeout','job','job','retry'][i])}
nav(g)
}
document.oninput=e=>{
if(e.target.matches('header input'))all('.nav').forEach(n=>n.style.display=n.textContent.includes(e.target.value.trim())?'':'none')
if(['tenant','search'].includes(e.target.id))filterRows()
}
document.onchange=e=>{
let el=e.target,k=el.id,v=el.selectedIndex
if(el.matches('footer select,dialog select[aria-label="预览场景"]'))return go(el.value)
if(k.startsWith('mod')||k==='thought'){
let names=['图片','音频','视频','文档'],summary=[]
names.forEach((name,i)=>{let mode=$('#mod'+i).value;if(mode!=='关闭')summary.push(name+mode)
if(k==='mod'+i&&i!==2)$('#aux'+i).innerHTML=mode==='桥接'?sel(['视觉解析','语音转写','','文档提取'][i]):'—'})
$('#capSummary').textContent=' · '+[...summary,$('#thought').value].join(' / ')}
if(k==='period'||k==='source'){if(k==='period')period=v;else source=v;return render()}
if(k==='testKind')return go(tests[v])
if(k==='modelType')$('#spec').innerHTML=specForm(v)

if(k==='ack')$('#commit').disabled=!el.checked
if(k==='routeType'){
let head=all('dialog .fields')[0],values=Array.from(head.querySelectorAll('input,select'),f=>f.value)
draftType=v;chain=[];let html=routeDialog()[0];$('.inside').innerHTML=html;Array.from(all('dialog .fields')[0].querySelectorAll('input,select')).forEach((f,i)=>f.value=values[i]);return}
if(k.startsWith('choose')){let j=Number(k.slice(6));if(el.checked)chosen.add(j);else chosen.delete(j)}
filterRows()
}
document.onkeydown=e=>{if(e.key==='Escape')$('.popmenu')?.remove()}
dlg.oncancel=e=>{e.preventDefault();closeView()}
window.onhashchange=render;render()

