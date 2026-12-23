// 离线案例只展示识别、授权与规则合并的结果，不发送客户对话。
const groups=[
 ['客户意向','高意向','中意向','低意向'],
 ['服务需求','开荒保洁','日常保洁','玻璃清洁'],
 ['客户特征','价格敏感','时间紧急','品质优先'],
 ['跟进安排','优先跟进','待预约','重点人工跟进']
]
const samples=[
 ['刚装修完，周六能做开荒保洁吗？价格合适今天就订。',[1,4,7]],
 ['想了解日常保洁和玻璃清洁，更看重服务质量。',[2,5,6,9]],
 ['先随便看看，暂时不需要。',[3]],
 ['请转人工，我想跟店长沟通。',[]],
 ['您好，在吗？',[]]
]
let allowed=new Set([0,1,2]),fixed={},sampleIndex=0,pending,editing
const scope=()=>mode===11||mode===10?1:store
const tagName=id=>groups[Math.floor((id-1)/3)][(id-1)%3+1]
const available=id=>allowed.has(Math.floor((id-1)/3))
const ruleIds=(i,s=scope())=>fixed[s]?.[i]??fixed[0]?.[i]??[]
const validIds=i=>ruleIds(i).filter(available)
const pauseReason=()=>mode===6?'请先恢复微信客服权限。':!allowed.size?'未授权标签组，自动打标已暂停。':[3,4,12].includes(mode)?'积分不足，自动打标已暂停。':''
let exclusive=0,chosenGroup
const inGroup=(id,g)=>Math.floor((id-1)/3)===g
function resetTags(){allowed.clear();exclusive=-1;fixed={}}
function tagResults(){
 if(!allowed.size)return '<small>开启后，AI 会从你选的标签里挑出合适的标签。</small>'
 const manual=sampleIndex<triggers.length?validIds(sampleIndex):[]
 const auto=[]
 for(const id of samples[sampleIndex][1]){
 if(!available(id)||manual.includes(id))continue
 if(inGroup(id,exclusive)&&[...manual,...auto].some(m=>inGroup(m,exclusive)))continue
 auto.push(id)
 }
 return [...manual,...auto].map(id=>`<span class="tag ${manual.includes(id)?'good':''}">${tagName(id)}${manual.includes(id)?' · 指定':''}</span>`).join('')||'<small>这次没有合适的标签，客户资料保持不变。</small>'
}
function tagPanel(){
 const active=triggers.filter((_,i)=>validIds(i).length).length
 const pause=pauseReason()
 const action=mode===11?'查看可用标签':allowed.size?'选择可用标签':'选择标签并开启'
 const status=!allowed.size?'未开启':pause?'已暂停':'已开启'
 return `<section class="box smart">
 <header><h2 class="push">${symbol('M10 3Q10 12 2 12Q10 12 10 21Q10 12 19 12Q10 12 10 3M19 2v6m-3-3h6')}AI 自动给客户打标签</h2><em class="${pause?'':'good'}">${status}</em></header>
 <p>AI 根据微信客服对话判断客户需求。客户加企微好友后，员工就能在客户资料里看到标签，方便筛选和跟进。</p>
 ${allowed.size?`<div class="example"><header><small class="push">客户这样问 · 示例</small>${btn('换个例子','cycleSample()','link')}</header>
 <div id="match" aria-live="polite">${matchPreview()}</div></div>`:''}
 ${pause&&allowed.size?`<div class="note warn">${pause}${mode===6?btn('检查连接','checkAccess()','link'):btn('立即充值','recharge()','link')}</div>`:''}
 <div class="tagScope"><div><b>${allowed.size?'AI 可以使用的标签组':'先选哪些标签可以交给 AI'}</b>
 <small>${allowed.size?[...allowed].map(g=>groups[g][0]).join('、'):mode===11?'请联系老板选择企业标签组。':'勾选企微已有的标签组，保存后自动生效。'}</small></div>
 ${btn(action,'openTags(-1)',allowed.size?'':'primary')}</div>
 ${allowed.size?extraRules(active):''}</section>`
}
function extraRules(active){
 const labels=['客户很想下单','客户还在比较','客户暂时没打算买','对话转给人工']
 return `<details class="extra"><summary>遇到特定情况，固定加哪些标签？ <small>${active?active+' 条已设置':'可选'}</small></summary>
 <p>${scope()?stores[scope()]:'所有门店默认使用'} · 不设置也能自动打标。比如客户很想下单时，固定加上「优先跟进」，AI 再补充其他标签。</p>
 ${triggers.map((t,i)=>`<div class="ruleLine"><span>${labels[i]}</span><button onclick="openTags(${i})" aria-label="${labels[i]}，选择固定标签">${validIds(i).map(tagName).join('、')||'选择标签'}　›</button></div>`).join('')}</details>`
}
function matchPreview(){
 return `<div>“${samples[sampleIndex][0]}”</div><small>加好友后，企微客户资料会显示</small><div class="row">${tagResults()}</div>`
}
function cycleSample(){
 sampleIndex=(sampleIndex+1)%samples.length
 $('#match').innerHTML=matchPreview()
}
function refreshTags(b){
 if(mode===6){$('#tagError').textContent='请先在接入与规则页恢复微信客服权限。';return}
 b.textContent='已更新'
 $('#tagError').textContent='已从企微更新 4 组、12 个标签，当前选择不变。'
}
function openTags(i){
 editing=i;chosenGroup=exclusive
 const auth=i<0,locked=auth&&mode===11
 pending=new Set(auth?allowed:validIds(i))
 const title=auth?'AI 可以使用哪些标签？':triggers[i]+'时，固定加上…'
 const desc=auth?'勾选后，AI 可以使用整组标签，包括以后新增的标签。不会使用员工个人标签，也不会删除客户已有的标签。':'可以多选。这里选的标签优先添加，AI 会根据对话补充其他标签。'
 modal.innerHTML=`<section class="setup tagEditor">
 <header><h2 id="title" class="push">${title}</h2><button class="close" aria-label="关闭" onclick="modal.close()">${symbol('M5 5l14 14M5 19 19 5')}</button></header>
 <div class="tagIntro"><p>${desc}</p>${auth&&!locked?`<div class="row"><small class="push">在企微新建了标签？</small>${btn("从企微更新标签","refreshTags(this)","link")}</div>`:""}<input type="search" aria-label="搜索标签组或标签" placeholder="搜索标签组或标签…" oninput="optionsForTags(this.value)" autocomplete="off"></div>
 <div class="setupBody"><div id="choices"></div><div id="single"></div><small role="alert" id="tagError"></small></div>
 <div class="setupFoot">${locked?'<small>由企业老板统一管理</small>':`<button class="link push" onclick="clearTags()">清空选择</button>`}
 ${btn(locked?'关闭':'取消','modal.close()')}${locked?'':btn('保存','saveTags()','primary')}</div></section>`
 optionsForTags('');modal.showModal()
}
function lockedGroup(g){return mode===11&&!allowed.has(g)}
function optionsForTags(term){
 const q=term.trim(),auth=editing<0
 $('#choices').innerHTML=groups.map(([name,...items],g)=>{
 if(!auth&&!allowed.has(g))return ''
 if(![name,...items].some(x=>x.includes(q)))return ''
 if(lockedGroup(g))return ''
 if(auth)return `<label class="groupOption">${tick(g,mode===11)}<span>${name}<small>${items.join('、')}</small></span></label>`
 return `<fieldset><legend>${name}${exclusive===g?' · 单选':''}</legend>${items.map((t,j)=>name.includes(q)||t.includes(q)?`<label>${tick(g*3+j+1)}${t}</label>`:'').join('')}</fieldset>`
 }).join('')||`<p>${!auth&&!allowed.size?'请先由企业授权标签组。':'没有匹配的标签，请更换关键词。'}</p>`
 countTags()
}
function tick(id,locked=false){
 return `<input type="checkbox" value="${id}" ${pending.has(id)?'checked':''} ${locked?'disabled':''} onchange="chooseTag(this)">`
}
function chooseTag(input){
 const id=Number(input.value)
 if(editing>=0&&inGroup(id,exclusive)&&input.checked){
 for(const n of pending)if(inGroup(n,exclusive))pending.delete(n)
 document.querySelectorAll('#choices input').forEach(el=>{if(inGroup(Number(el.value),exclusive)&&el!==input)el.checked=false})
 }
 if(input.checked)pending.add(id);else pending.delete(id)
 countTags()
}
function countTags(){
 if(editing<0){
 if(!pending.has(chosenGroup))chosenGroup=-1
 const names=['不指定',...[...pending].map(i=>groups[i][0])]
 $('#single').innerHTML=mode===11?'':`<label>哪个组每位客户只能选一个标签？${pick('每人只能选一个标签的组','exclusive',names,groups[chosenGroup]?.[0]||names[0],'chosenGroup=groups.findIndex(g=>g[0]===this.value)')}</label>`
 $('#tagError').textContent=[...allowed].some(x=>!pending.has(x))?'撤销授权会移除相关固定规则中的标签。':''
 }
 const save=$('.tagEditor .primary')
 if(save)save.textContent=editing<0&&!pending.size?'暂停自动打标':`保存${editing<0?'选择':'规则'}（${pending.size}）`
}
function clearTags(){
 pending.clear();optionsForTags($('.tagIntro input').value)
}
function saveTags(){
 if(editing<0){
 if(mode===11)return
 if(Object.values(fixed).some(rules=>Object.values(rules).some(ids=>ids.filter(id=>inGroup(id,chosenGroup)).length>1))){
 $('#tagError').textContent='该组已有多选规则，请先将相关规则调整为单选。';return
 }
 exclusive=chosenGroup
 allowed=new Set(pending)
 for(const rules of Object.values(fixed))for(const k in rules)rules[k]=rules[k].filter(available)
 }else{
 fixed[scope()]??={}
 fixed[scope()][editing]=[...pending].filter(available)
 sampleIndex=editing
 }
 modal.close()
 $('.smart').outerHTML=tagPanel()
 if($('.extra'))$('.extra').open=editing>=0
 $(editing<0?'.tagScope button':'.extra summary').focus({preventScroll:true})
 toast(!allowed.size?'自动打标已暂停':editing<0?'AI 可用标签已更新':'固定规则已保存')
}
function sessionTagStatus(i){
 if(debt()||mode===12)return '积分不足 · 已暂停意向提取'
 if(!allowed.size)return '已同步线索中心 · 自动打标已暂停'
 if(mode===6)return '企微同步失败 · 请恢复客服权限'
 if(i!==0)return '已更新线索 · 待添加企微好友'
 return allowed.has(0)||allowed.has(2)?'已同步线索中心与企微标签':'已更新线索 · 未匹配标签'
}
