(()=>{
const gallery=new URLSearchParams(location.search).has('gallery')
const examples=gallery?surfaceExamples:[["report","经营复盘","这周三个门店，哪家最值得加投？帮我把原因讲清楚。","优先给**滨江店**加投。它的线索量排第二，但每 4 条线索就带来 1 次到店，单次到店成本最低。\n\n## 本周到店表现\n\n| 门店 | 有效线索 | 到店人数 | 到店率 | 单次到店成本 |\n| --- | --- | --- | --- | --- |\n| **滨江店** | 96 | 24 | **25.0%** | ¥85 |\n| 城西店 | 120 | 18 | 15.0% | ¥130 |\n| 湖畔店 | 80 | 12 | 15.0% | ¥145 |\n\n> 到店率按本周到店人数除以有效线索数计算，跨周预约未计入。\n\n### 下周先做两件事\n1. 给滨江店增加 **¥500** 试投预算，先跑三天。\n2. 城西店先回访 12 位已预约未到店的顾客，再决定是否加投。"],["turns","多轮追问","顾客问「你们量房收费吗」，怎么回自然一点？","可以先说清费用，再问一个容易回答的问题。\n\n> 市区内上门量房免费。您家在哪个小区？我帮您看看最近哪天能安排。"],["long","长消息与附件","帮我把周六的活动整理成一份店员能直接照着执行的清单。附件里是上次的到店记录和这次的排班表。\n\n**活动范围**\n仅滨江店，上午十点开始，下午五点结束。\n每次接待预留 45 分钟，中间留 15 分钟整理资料。\n\n请注意下面这些细节：\n1. 不在群里收集详细住址。\n2. 已预约的客户先确认时间，暂时不方便的可以改约。\n3. 下午两点到四点有两位设计师同时在场。\n4. 结束后按实际到店人数复盘。\n请保留我的原始编号。","按你的四条要求整理好了。**下午两点到四点可以并行接待**，排班时给两位设计师分别留出整理时间。\n\n### 周六执行清单\n1. **09:30** 核对预约名单，单独确认来店时间。\n2. **10:00** 开始接待，每场 45 分钟，留 15 分钟整理。\n3. **14:00** 开启第二组接待，分别登记到店。\n4. **17:00** 汇总实际到店人数及改约名单。"],["writing","长文与引用","这段活动文案有点硬，帮我改得像店长自己写的。","# 周末，来店里聊聊你家的客厅\n\n你家的客厅，平时最常用来做什么？\n\n有人想留出一块陪孩子搭积木的地方，也有人想把电视墙换成一整排书架。户型图一样，生活习惯不同，答案就会很不一样。\n\n## 来之前，想一件事就够了\n\n> 每天下班回到家，哪个地方最让你觉得不顺手？\n\n带着这个问题和户型图来，设计师会和你一起试两种摆法。\n\n- **时间**　周六 10:00–17:00\n- **地点**　云栖装饰滨江店\n- **预约**　私信「客厅」，告诉我们你方便的时间\n\n---\n\n### 这次改了哪里\n把 ~~全城最低价~~ 换成了具体服务，把 *限时抢购* 改成了预约邀请。"],["wide","宽表格","把每天的线索转化拆开，给我完整数据。","**周六到店人数最多，周日预约转化最好。** 横向滚动可查看成本和备注。\n\n| 日期 | 曝光 | 咨询 | 有效线索 | 已预约 | 已到店 | 到店率 | 投放金额 | 单次到店成本 | 主要来源 |\n|---|---|---|---|---|---|---|---|---|---|\n|周一|2,460|31|20|6|2|10%|¥220|¥110|门店笔记|\n|周二|2,780|34|20|7|3|15%|¥300|¥100|门店笔记|\n|周三|3,100|37|20|8|4|20%|¥400|¥100|门店笔记|\n|周四|3,420|40|20|9|5|25%|¥450|¥90|门店笔记|\n|周五|3,740|43|20|10|6|30%|¥540|¥90|门店笔记|\n|周六|4,060|46|20|14|10|50%|¥850|¥85|直播预约|\n|周日|4,380|49|20|15|9|45%|¥900|¥100|直播预约|"],["code","代码与链接","给我一份门店日报的 JSON 样例，解释字段和到店率公式。","以下是滨江店的示例数据。`visit_rate` 保存小数，展示时转换为百分比。\n\n```json\n{\n  \"store\": \"滨江店\",\n  \"leads\": 96,\n  \"visits\": 24,\n  \"visit_rate\": 0.25\n}\n```\n\n### 计算到店率\n```javascript\nconst rate = leads > 0 ? visits / leads : null;\nconst label = rate === null ? \"暂无数据\" : (rate * 100).toFixed(1) + \"%\";\n```\n\n当线索数为零时，显示「暂无数据」。字段格式可参考 [JSON 语法说明](https://www.json.org/json-zh.html)。"],["stream","流式回复","下周只有两位店员，帮我排一下回访顺序。","**先联系已预约但还没确认时间的顾客。** 这批人只差最后一次确认，可以先由一位店员集中处理。\n\n### 回访分工\n\n| 负责人 | 回访对象 | 建议时间 |\n|---|---|---|\n| 小林 | 待确认预约 | 上午 10 点 |\n| 小陈 | 已到店未定方案 | 下午 3 点 |\n\n> 顾客已经明确拒绝的，本轮不再联系。"],["card","协作与确认","准备一篇周末到店的推广笔记，发布前让我确认。","建议围绕**户型图现场咨询**来写，重点告诉顾客能解决什么问题、需要带什么，以及如何预约。"],["error","中断与恢复","上周门店回访情况怎么样？","已整理滨江店的回访记录，城西店的数据还没加载完。"],["editor","自定义 Markdown","预览下方输入框中的 Markdown，内容只在本机显示。","## 现场咨询安排\n\n**周六** 开放预约，带上户型图即可。\n\n> 如果时间有变，请提前联系店员。\n\n- 上午 10 点\n- 下午 2 点"]]
const raw=new Map(),card=$('#result'),team=$('details')
let current,serial=0,stop=null
const esc=t=>String(t).replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;').replaceAll('"','&quot;')
const copyIcon='<svg viewBox="0 0 24 24" stroke="currentColor" fill="none"><rect x="8" y="8" width="13" height="13" rx="3"/><path d="M15 5V4H5a1 1 0 0 0-1 1v10h1"/></svg>'
function copy(t,label=''){let id=serial++;raw.set(id,t);return '<button class="clip" data-copy="'+id+'" aria-label="复制'+(label||'消息')+'" title="复制">'+copyIcon+(label?'复制'+label:'')+'</button>'}
function inline(t){
return esc(t).replace(/\*\*[^*]+\*\*|~~[^~]+~~|`[^`]+`|\[[^\]]+\]\(https?:\/\/[^)\s]+\)|\*[^*\s][^*]*\*/g,x=>{
if(x[0]==='['){let j=x.indexOf('](');return '<a target="_blank" rel="noopener noreferrer" href="'+x.slice(j+2,-1)+'">'+x.slice(1,j)+' ↗</a>'}
let two=x.startsWith('**')||x.startsWith('~~'),k=two?2:1,tag=two?(x[0]==='*'?'strong':'del'):x[0]==='*'?'em':'code'
return '<'+tag+'>'+x.slice(k,-k)+'</'+tag+'>'
})
}
function markdown(t){
return parseMarkdownBlocks(t).map(b=>{
let k=b.type
if(k==='hr')return '<hr>'
if(k==='heading')return '<h'+b.level+'>'+inline(b.content)+'</h'+b.level+'>'
if(k==='blockquote')return '<blockquote>'+inline(b.lines.join('\n'))+'</blockquote>'
if(k==='code')return '<div class="snippet"><div>'+esc(b.lang)+copy(b.content,'代码')+'</div><pre tabindex="0"><code>'+esc(b.content)+'</code></pre></div>'
if(k==='table'){
let row=(arr,tag)=>'<tr>'+arr.map((v,j)=>'<'+tag+(j&&b.rows.every(r=>/^[¥\d]/.test((r[j]||'').replaceAll('*','')))?' class="numeric"':'')+'>'+inline(v)+'</'+tag+'>').join('')+'</tr>'
return '<div class="sheet" tabindex="0" role="region" aria-label="数据表格"><table><thead>'+row(b.headers,'th')+'</thead><tbody>'+b.rows.map(r=>row(r,'td')).join('')+'</tbody></table></div>'
}
if(b.items)return '<'+k+'>'+b.items.map(v=>'<li>'+inline(v)+'</li>').join('')+'</'+k+'>'
return '<p>'+inline(b.content)+'</p>'
}).join('')
}
function user(t,files=false){
let rich=files?'<div class="files">'+['滨江到店记录.csv','周六排班表.xlsx'].map((f,i)=>'<button data-file="'+i+'"><b>'+(i?'XLS':'CSV')+'</b>'+f+'</button>').join('')+'</div>':''
return '<div class="ask">'+rich+'<div class="mine">'+senderAvatar()+'<div class="'+(t.length>160?'cut':'')+'">'+esc(t)+'</div>'+(t.length>160?'<button data-expand aria-expanded="false">展开全文 ↓</button>':'')+'</div>'+copy(t)+'</div>'
}
function answer(t,thinking=''){
return '<div class="by"><canvas></canvas>AI 经营总管家</div>'+thinking+'<div class="md">'+markdown(t)+'</div><div class="responseTools">'+copy(t,'回答')+'</div>'
}
function avatars(){all('.by canvas').forEach(c=>paint(c,0))}
function render(){
clearTimeout(timer);stop=null;raw.clear();resetRail();menu.hidden=true
current=examples.find(x=>x[0]===location.hash.slice(1))||examples[0]
let [id,title,q,a]=current
sel.value=id;draft.value=id==='editor'?a:'';draft.rows=id==='editor'?5:2
draft.placeholder=id==='editor'?'在此输入 Markdown…':'继续追问或补充要求…'
$('.composer').classList.toggle('editing',id==='editor')
$('#send').setAttribute('aria-label',id==='editor'?'更新预览':'发送')
let thought=id==='stream'?'<details class="reason" open><summary>正在整理回访顺序…</summary>按预约状态和上次到店时间分组，再安排两位店员的回访时段。</details>':''
feed.innerHTML=user(q,id==='long')+answer(id==='stream'?'':a,thought)
if(gallery)mountSurface(id,$('.md'),copy)
if(id==='turns')feed.insertAdjacentHTML('beforeend',user('再短一点，像微信里随手发的。')+answer('市区内免费量房，您家在哪个小区呀？'))
if(id==='card'){
team.open=false;team.querySelector('summary span').textContent='3 / 3 · 已完成';card.hidden=false;card.querySelector('#approval').hidden=false
card.querySelector('#decision').hidden=true;card.querySelector('#approval .line').hidden=false
$('.md').after(team,card)
}
if(id==='error')feed.insertAdjacentHTML('beforeend','<div class="resume" role="status">连接中断，已保留上文。<button data-retry>继续生成</button></div>')
avatars();feed.scrollTop=0;historyList()
if(id==='stream')stream(a)
}
function stream(t){
let body=$('.md'),reason=$('.reason'),actions=$('.responseTools'),n=0
actions.innerHTML='<button data-stop>■　停止生成</button>'
function finish(paused){
clearTimeout(timer);stop=null;body.classList.remove('typing');reason.open=false;reason.querySelector('summary').textContent=paused?'已停止':'已完成思考'
actions.innerHTML=copy(t.slice(0,n),'回答')+(paused?'<button data-resume>继续生成</button>':'')
}
function tick(){
if(!n){reason.open=false;reason.querySelector('summary').textContent='已完成思考'}
let follow=feed.scrollHeight-feed.scrollTop-feed.clientHeight<60
n=Math.min(n+3,t.length);body.innerHTML=markdown(t.slice(0,n));body.classList.add('typing')
if(follow)feed.scrollTop=feed.scrollHeight
if(n===t.length)return finish(false)
timer=setTimeout(tick,85)
}
stop=()=>finish(true);timer=setTimeout(tick,950)
actions.onclick=e=>{if(e.target.hasAttribute('data-resume')){actions.innerHTML='<button data-stop>■　停止生成</button>';stop=()=>finish(true);tick()}}
}
feed.onclick=async e=>{
let b=e.target.closest('button');if(!b)return
if(b.hasAttribute('data-copy')){
let t=raw.get(+b.dataset.copy),old=b.innerHTML
try{await navigator.clipboard.writeText(t);b.textContent='已复制';setTimeout(()=>b.innerHTML=old,1300)}catch{info('请手动复制',t)}
}
if(b.hasAttribute('data-expand')){let cut=b.previousElementSibling.classList.toggle('cut');b.textContent=cut?'展开全文 ↓':'收起 ↑';b.setAttribute('aria-expanded',!cut)}
if(b.hasAttribute('data-file'))info(b.textContent,b.dataset.file==='0'?'附件预览 · 有效线索 96 条，到店 24 人。':'附件预览 · 周六 14:00–16:00 有两位设计师在岗。')
if(b.hasAttribute('data-stop'))stop?.()
if(b.hasAttribute('data-retry')){let t=current[3]+'\n\n**已恢复连接。** 滨江店已回访 32 人，城西店已回访 26 人。';$('.md').innerHTML=markdown(t);$('.responseTools').innerHTML=copy(t,'回答');b.parentElement.remove()}
}
function historyList(){
let list=$('.sessions');list.replaceChildren()
filters.forEach((b,i)=>b.setAttribute('aria-pressed',filter===i))
for(let [id,t] of examples){
if(!t.includes($('.find input').value)||filter===2)continue
let btn=document.createElement('button');btn.textContent=t;btn.setAttribute('aria-pressed',id===current[0]);btn.onclick=()=>go(id);list.append(btn)
}
if(!list.children.length)list.textContent='暂无匹配的示例'
}
function go(id){if(location.hash==='#'+id)render();else location.hash=id}
$('.home').hidden=true;feed.hidden=false;$('section').classList.add('chat')
rail.hidden=innerWidth<1000
$('.review>div').hidden=true;$('.review b').textContent=gallery?'A2UI · 仅演示':'聊天预览'
$('.review').insertAdjacentHTML('beforeend',gallery?'<a href="?chat#report">聊天预览</a>':'<a href="?chat&gallery#steps">A2UI 画廊</a>')
sel.replaceChildren(...examples.map(([id,t])=>new Option(t,id)))
sel.onchange=()=>go(sel.value)
$('#demo').textContent='下一场景 →';$('#demo').onclick=()=>go(examples[(sel.selectedIndex+1)%examples.length][0])
$('.new').onclick=()=>location.assign('workbench.html')
filters.forEach((b,i)=>b.onclick=()=>{filter=i;historyList()})
$('.find input').oninput=historyList
draft.oninput=()=>{if(current[0]==='editor'){$('.md').innerHTML=markdown(draft.value);$('.responseTools').innerHTML=copy(draft.value,'回答')}else if(draft.value.endsWith('/'))popup(true)}
$('#send').onclick=()=>{
if(current[0]==='editor'){draft.oninput();return}
if(!draft.value.trim())return draft.focus()
stop?.();feed.insertAdjacentHTML('beforeend',user(draft.value)+answer('这是本地展示示例，未调用模型。可在下方切换到「自定义 Markdown」实时预览排版。'));draft.value='';avatars();feed.scrollTop=feed.scrollHeight
}
draft.onkeydown=e=>{if(current[0]!=='editor'&&e.key==='Enter'&&!e.shiftKey&&!e.isComposing){e.preventDefault();$('#send').click()}}
window.onhashchange=render;render()
})()

