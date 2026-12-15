
// 静态动作目录。精确动作和通配范围分组，避免组内全选意外扩大权限。
const catalogue=[
 ['内置动作','agent.handoff',actions[0],'移交'],
 ['客户管理','connector.crm.create_followup',actions[1],'跟进'],
 ['客户管理','connector.crm.update_customer','客户管理 · 更新客户资料','更新客户'],
 ['客户管理','connector.crm.add_tag','客户管理 · 添加标签','标签'],
 ['日程管理','connector.calendar.create_event','日程管理 · 创建日程','创建日程'],
 ['日程管理','connector.calendar.update_event','日程管理 · 修改日程','修改日程'],
 ['范围规则','connector.crm.*',actions[2]],
 ['范围规则','connector.calendar.*','日程管理 · 全部写操作'],
 ['范围规则','connector.write.*',actions[3]]
]
function rulePanel(){
 const keys=Object.keys(d.审批),edit=editable()
 return `<div id="rules" oninput="event.stopPropagation()">
 <div class="row"><h3>${icon('shield-check')}人工审批规则 ${pill(keys.length+' 条','info')}</h3>
 ${edit?'<button class="btn primary push" id="addRules" onclick="pickRules()">'+icon('plus')+'添加规则</button>':''}</div>
 <p class="hint">优先匹配具体动作，其次是单个连接器，再到全部写操作。未命中时沿用工具默认等级，系统强制审批始终有效。</p>
 ${keys.length?`<div class="ruleList">
 ${edit?`<div class="ruleTools row"><label><input id="allRules" type="checkbox" onchange="selectRules(this.checked)"> 全选</label>
 <small id="selectedCount" role="status">请选择需要批量调整的规则</small>
 <div class="actions" hidden id="batch">${btn('批量调整','adjustRules()','btn')}${btn('批量移除','removeRules()','bad')}</div></div>`:''}
 ${keys.map((k,i)=>`<div class="ruleLine">
 <label>${edit?`<input class="ruleCheck" type="checkbox" onchange="syncSelection()">`:''}<span>${esc(k)}</span></label>
 ${edit?`<select class="input" aria-label="${esc(k)}审批等级" onchange="changeLevel(${i},this.value)">${options(levels,d.审批[k])}</select>
 ${btn('移除',`removeRules(${i})`,'bad')}`:pill(d.审批[k],'info')}</div>`).join('')}</div>`:'<p class="route">暂无自定义规则，沿用工具默认审批等级。</p>'}</div>`
}
function selectRules(on){
 document.querySelectorAll('.ruleCheck').forEach(el=>el.checked=on)
 syncSelection()
}
function chosenRules(){
 const keys=Object.keys(d.审批)
 return keys.filter((_,i)=>document.querySelectorAll('.ruleCheck')[i].checked)
}
function syncSelection(){
 const n=chosenRules().length,total=Object.keys(d.审批).length
 $('#allRules').checked=n===total
 $('#allRules').indeterminate=n>0&&n<total
 $('#selectedCount').textContent=n?'已选 '+n+' 条':'请选择需要批量调整的规则'
 $('#batch').hidden=!n
}
function updateRules(keys,level){
 if(!editable()||!keys.length)return
 for(const k of keys){
 if(level)d.审批[k]=level
 else delete d.审批[k]
 }
 mark()
 $('#rules').outerHTML=rulePanel()
 $('#ruleTotal').textContent=Object.keys(d.审批).length
 $('#addRules').focus({preventScroll:true})
}
function changeLevel(i,value){
 if(!editable())return
 d.审批[Object.keys(d.审批)[i]]=value
 mark()
}
function ruleNames(keys){
 return `<div class="reviewRules">${keys.map(k=>`<div class="row">${esc(k)}<small class="push">${d.审批[k]}</small></div>`).join('')}</div>`
}
function removeRules(i){
 const keys=i===undefined?chosenRules():[Object.keys(d.审批)[i]]
 ask('移除 '+keys.length+' 条审批规则？',ruleNames(keys)+'移除后，将继续匹配范围规则或使用工具默认等级。','确认移除',()=>updateRules(keys))
}
function adjustRules(){
 const keys=chosenRules()
 ask('批量调整 '+keys.length+' 条规则',ruleNames(keys)+`<label class="field">统一审批等级<select class="input" id="bulkLevel" required><option value="">请选择等级</option>${options(levels)}</select></label>`,'应用调整',()=>updateRules(keys,$('#bulkLevel').value))
}
function pickRules(){
 if(!editable())return
 const selected=new Set()
 ask('添加审批规则',`<p class="muted">可多选动作，为本次选中的动作统一设置审批等级。</p>
 <input id="ruleQuery" class="input" type="search" placeholder="搜索动作或连接器…" aria-label="搜索动作或连接器" autocomplete="off">
 <div id="choices"></div>
 <details id="extra"><summary>自定义动作</summary><div class="row"><input class="input" id="rawKey" aria-label="自定义动作键" placeholder="输入动作键，如 agent.handoff">${btn('加入选择','', 'btn')}</div><small class="error" role="alert" id="keyError"></small></details>
 <div class="row" id="selectionBox"><b id="ruleCount" role="status"></b>${btn('清空选择','','btn ghost')}</div>
 <div id="chips" class="row"></div>
 <div class="row levelBar"><b>审批等级</b>${levels.map((level,i)=>`<label><input type="radio" name="approval" value="${level}" ${i===1?'checked':''}>${level}</label>`).join('')}</div>
 <small>具体动作可以覆盖范围规则，但不能降低系统强制审批等级。</small>`,'添加 0 条规则',
 ()=>updateRules([...selected],$('dialog :checked[type=radio]').value))
 modal.className='ruleDialog'
 const submit=$('dialog button.primary')
 function render(){
 const query=$('#ruleQuery').value.trim().toLowerCase()
 const groups=Object.groupBy(catalogue.filter(row=>row.join(' ').toLowerCase().includes(query)),row=>row[0])
 const scroll=$('#choices').scrollTop
 $('#choices').innerHTML=Object.entries(groups).map(([group,rows],idx)=>{
 const count=rows.filter(([, ,k])=>!Object.hasOwn(d.审批,k)).length
 return `<div class="choiceGroup"><div class="row"><b>${group}</b>${count?`<button type="button" class="push blue" data-group="${idx}">${rows.every(([, ,k])=>selected.has(k)||Object.hasOwn(d.审批,k))?'取消全选':'全选'}${query?'匹配项':''}</button>`:'<small class="push">均已配置</small>'}</div>
 ${rows.map(row=>{
 const [, ,k]=row,used=Object.hasOwn(d.审批,k)
 return `<label class="row"><input type="checkbox" data-key="${k}" ${used?'disabled':selected.has(k)?'checked':''}>${k.replace(group+' · ','')}${used?`<small class="push">已配置 · ${d.审批[k]}</small>`:''}</label>`
 }).join('')}</div>`
 }).join('')||'<p class="muted">没有匹配的动作，请更换关键词或添加自定义动作。</p>'
 $('#choices').scrollTop=scroll
 $('#choices').querySelectorAll('button').forEach(el=>el.onclick=()=>{
 const keys=Object.values(groups)[el.dataset.group].map(row=>row[2]).filter(k=>!Object.hasOwn(d.审批,k))
 const all=keys.every(k=>selected.has(k))
 keys.forEach(k=>all?selected.delete(k):selected.add(k))
 render();$('#choices').querySelector('[data-group="'+el.dataset.group+'"]').focus({preventScroll:true})
 })
 $('#ruleCount').textContent='已选 '+selected.size+' 个动作'
 $('#selectionBox button').disabled=!selected.size
 $('#chips').innerHTML=[...selected].map(k=>`<button type="button" aria-label="取消选择${esc(k)}">${esc(k)} ${icon('x',13)}</button>`).join('')
 $('#chips').querySelectorAll('button').forEach((el,i)=>el.onclick=()=>{selected.delete([...selected][i]);render();$('#ruleQuery').focus()})
 submit.disabled=!selected.size
 submit.textContent='添加 '+selected.size+' 条规则'
 }
 $('#choices').onchange=e=>{
 const k=e.target.dataset.key
 e.target.checked?selected.add(k):selected.delete(k)
 render();$('#choices').querySelector('[data-key="'+k+'"]').focus({preventScroll:true})
 }
 $('#selectionBox button').onclick=()=>{selected.clear();render()}
 $('#ruleQuery').oninput=render
 $('#extra button').onclick=()=>{
 const raw=$('#rawKey').value.trim()
 const k=catalogue.find(row=>row[1]===raw)?.[2]||raw
 const valid=/^[a-z][a-z0-9._-]{1,127}$/.test(raw)||/^connector\.[a-z0-9_-]{1,115}\.\*$/.test(raw)
 const error=!valid?'请用小写字母开头，通配符仅支持连接器末尾的 .*':Object.hasOwn(d.审批,k)?'已配置，请在原规则上修改等级。':selected.has(k)?'该动作已选中。':''
 $('#keyError').textContent=error
 if(error)return $('#rawKey').focus()
 selected.add(k);$('#rawKey').value='';render()
 }
 $('dialog form').onkeydown=e=>{
 if(e.key!=='Enter'||e.isComposing||!['ruleQuery','rawKey'].includes(e.target.id))return
 e.preventDefault();if(e.target.id==='rawKey')$('#extra button').click()
 }
 render();$('#ruleQuery').focus()
}

