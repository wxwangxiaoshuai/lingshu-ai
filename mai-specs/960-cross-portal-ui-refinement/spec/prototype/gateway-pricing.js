// 原型沿用模型主类型与协议的计量约束。按次、页、张、秒和千字符展示按量表单。
const plans=['体验版','轻量获客组','全能增长小队','企业定制版']
const unitsByType=['百万词元','百万词元','百万词元','次','页','次','张','秒','秒','千字符']
const discoveryTypes=[[0,0,0],[2,3,4],[6,6,7],[8,9,9]]
const priceExamples={tokenOnly:2,dualPrice:3,unitPrice:7,absorbed:5,peak:0,margin:0}
const pricingKeys=['price',...Object.keys(priceExamples)]
let backTo='',routeDraft=null
function manageModels(){
let items=owned(pi)
let body=line(h(provider()),row(read?'':B('create','手动新增')+P('discover:'+pi,'发现模型')))+div('tools',search('搜索名称或标识')+sel('全部计价|待配价|已生效',0,'pricing')+grow(sub('已挂载 '+items.length+' 个模型')))
return [body+table('模型名称 / 标识|能力及规格|计价|状态|操作',items.map(i=>[models[i]+sub('M0'+i),types[kindOf(i)]+sub(spec[i]),pending(i)?tag('待配价','warn'):tag('已生效')+sub(priced.get(i)?.label||(kindOf(i)<2?'入 ¥2 / 出 ¥8':'按'+unitsByType[kindOf(i)])),stopped.has('m'+i)?tag('已停用','dim'):tag('启用'),read?'只读':row(b('play:'+i,'试跑')+b('edit:'+i,'编辑')+B('price:'+i,pending(i)?'去配价':'改价'))])),B('scope:'+pi,'在全部模型表查看 ↗'),'wide flowbox']
}
function mountSteps(done){
return div('mountSteps','<b>'+provider()+'</b><span> '+(done?'✓':'01')+'　发现与挂载</span><i></i><span class="'+(done?'':'muted')+'">02　快捷配价</span>')
}
function num(key,t,v='',attrs='min="0" step="0.000001" required'){
return field(t,v,'number','name="'+key+'" '+attrs)
}
function peakWindow(){
return div('window',line(row(Array.from('一二三四五六日',(d,i)=>check('周'+d,i<5)).join('')),b('removeWindow','移除'))+fields(field('开始时间','09:00','time','required')+field('结束时间','18:00','time','required')))
}
function showIf(cls,html){return '<div data-when="'+cls+'">'+html+'</div>'}
function tokenPrices(i,quick){
let empty=quick||pending(mi)
return fields(num('inCost',i<2?'百万未缓存输入（元）':'百万输入（元）',empty?'':2)+(![2,3].includes(i)?num('outCost','百万输出（元）',empty?'':8):''))+(quick&&i<2?cacheCosts(true):'')
}
function cacheCosts(quick){
return fields(num('hit','百万缓存命中输入（元）',quick?'':'0.2','min="0" step="0.000001" placeholder="选填，默认 0"')+num('write','百万缓存写入（元）',quick?'':'0','min="0" step="0.000001" placeholder="选填，默认 0"'))
}
function rateFields(i,quick){
let u=unitsByType[i],dual=i===3||i===4,token=i<3||i===3&&!quick
let mode=dual?pick('计费模式','按词元|按'+u,token?0:1).replace('<select','<select name="mode"'):'<span class="pill">'+(token?'按词元':'按'+u)+'计费</span>'
let markup=num('multiple','对外加价倍率（倍）','2.5','min="1" max="100" step="0.01" required')+div('tools',(quick?'':['1.5','2','2.5','3'].map(x=>B('mul:'+x,x+'×')).join(''))+'<small class="estimate"></small>')
let flat=fields((quick?'':field('计费单位名称',u,'text','name="unit" required'))+num('cost','进价成本（元 / 基数）',quick||pending(mi)?'':'0.05')+num('basis','计价基数（'+u+'）','1','min="1" max="10000000" step="1" required'))+'<small class="basis"></small>'
let strategy=pick('对外扣分策略',quick?'固定积分单价|平台承担':'成本加价|固定积分单价|平台承担',quick?0:s==='absorbed'?2:token?0:1).replace('<select','<select name="strategy"')
let fixed=showIf('token',num('fixedIn','百万输入固定扣分（点）',200,'min="1" step="1" required')+(![2,3].includes(i)?sub('百万输出扣分按输入的 4 倍计算') :''))+showIf('flat',num('points','单次固定扣分（点）',quick?10:1,'min="1" step="1" required'))
return line(h('采购成本'),mode)+showIf('token',tokenPrices(i,quick))+showIf('flat',flat)+div('charge',(quick?showIf('flat',strategy):strategy)+showIf('markup',markup)+showIf('fixed',fixed)+showIf('free',info('商家不扣能量点，采购成本仍计入租户。')))+(quick?'':showIf('paid',check('任务失败免扣能量点',true)))
}
function pricingAdvanced(i){
let peak=s==='peak'||s==='margin'
let schedule=check('启用峰谷时段计价',peak,'enablePeak')+showIf('peak',sub('高峰时段按原价，其余时段按谷时段折扣计价。')+'<div id="windows">'+peakWindow()+'</div>'+B('addWindow','＋ 添加高峰时段')+fields(num('fold','谷时段折扣（折）','8.5','min="0.001" max="10" step="0.001" required')+field('节假日（逗号分隔）','','text','name="holidays" placeholder="2027-01-01, 2027-05-01"')))
let cache=i<2?fold('缓存与峰谷时段',cacheCosts(false)+showIf('markup',pick('低谷 / 缓存红利归属','平台留存|让利商家').replace('<select','<select name="benefit"'))+schedule,peak):''
return cache+showIf('paid',fold('套餐折扣',sub('留空按原价，支持 0.1 至 10 折。')+fields(plans.map((p,j)=>num('plan'+j,p+'（折）','','min="0.1" max="10" step="0.01" placeholder="原价"')).join(''))))+field('变更备注','模型网关原位配价')
}
function simulator(i){
return div('sim',line(h('改价前毛利试算'),tag('示例'))+fields(pick('测试档位',plans.join('|'),2,'testPlan')+num('limit','毛利红线（%）',50,'min="0" max="100" step="0.01" required'))+showIf('token',fields(num('tin','输入 Tokens',10000,'min="1" step="1" required')+(![2,3].includes(i)?num('tout','输出 Tokens',2000,'min="0" step="1" required'):'')))+showIf('flat',num('qty','样本用量',1,'min="1" step="1" required'))+B('simulate','运行试算')+'<div class="report" aria-live="polite"></div>'+sub('本地试算按示例点值计算，不写入账本。'))
}
function priceView(){
let k=kindOf(mi)
let head=line(h(model()),tag(pending(mi)?'待配价':'已生效',pending(mi)?'warn':''))+fields(field('规则唯一标识','M0'+mi,'text','readonly')+field('规则名称',model(),'text','required'))
return ['<form class="meter pricingGrid" data-type="'+k+'">'+div('setup',head+rateFields(k,false)+pricingAdvanced(k))+simulator(k)+'</form>',P('saveRate','保存并立即生效'),'wide flowbox']
}
function batchView(){
let todo=[...chosen].filter(j=>!priced.has(models.indexOf(catalog[pi][j]))),active=s!=='noPrice'&&todo.length>0
let forms=active?todo.map(j=>{
let i=discoveryTypes[pi][j]
return '<form class="meter quick" data-row="'+j+'" data-type="'+i+'">'+line(h(catalog[pi][j]),'<span class="saveState">待配价</span>')+sub(domains[pi][j])+'<fieldset>'+rateFields(i,true)+'</fieldset></form>'
}).join(''):info(s==='noPrice'?'当前账号无定价权限，已登记为待配价。请联系定价管理员。':'本次挂载的模型均已配价或无需独立计价。')
return [mountSteps(true)+div('tools',tag('已挂载 '+chosen.size+' 个模型')+sub('可稍后在模型列表中配价。'))+div('quickList',forms)+well(line('推荐策略 · '+policies[[0,1,2,4][pi]],b('route:'+[0,1,2,4][pi],'前往配置 ↗'))),active?P('saveBatch','保存并生效配价'):'','wide flowbox']
}

function showRates(form){
let i=+form.dataset.type,q=form.classList.contains('quick'),f=form.elements
let token=f.mode?f.mode.selectedIndex===0:i<3
let strategy=q&&token?'成本加价':f.strategy.value
let flags={token,flat:!token,markup:strategy==='成本加价',fixed:strategy==='固定积分单价',paid:strategy!=='平台承担',free:strategy==='平台承担',peak:!!f.enablePeak?.checked}
form.querySelectorAll('[data-when]').forEach(el=>el.hidden=!flags[el.dataset.when])
form.querySelectorAll('input,select').forEach(el=>el.disabled=!!el.closest('[hidden]'))
let m=Number(f.multiple.value)
form.querySelector('.estimate').textContent=m>=1&&m<=100?'毛利率约 '+((1-1/m)*100).toFixed(1)+'%':'倍率范围 1 至 100'
form.querySelector('.basis').textContent=f.cost.value&&+f.basis.value>0?'每'+(f.unit?.value||unitsByType[i])+'约 ¥'+(+f.cost.value/+f.basis.value).toFixed(8).replace(/0+$/,'').replace(/\.$/,''):'支持包价，例如 10 元 / 150000 次'
let report=form.querySelector('.report')
if(report)report.textContent='参数调整后，请重新试算。'
return flags
}
function validateRate(form,focus=true){
let f=form.elements,flags=showRates(form)
for(let el of form.querySelectorAll('input'))el.setCustomValidity('')
if(flags.peak){
let windows=form.querySelectorAll('.window')
if(!windows.length)f.enablePeak.setCustomValidity('请添加高峰时段')
for(let w of windows){
let [a,b]=w.querySelectorAll('[type=time]')
if(!w.querySelector(':checked'))a.setCustomValidity('至少选择一天')
else if(a.value>=b.value)b.setCustomValidity('结束时间须晚于开始时间')
}
if(f.holidays.value.split(/[,，]/).some(x=>x.trim()&&!/^\d{4}-\d\d-\d\d$/.test(x.trim())))f.holidays.setCustomValidity('请填写 YYYY-MM-DD 格式的日期')
}
let invalid=form.querySelector('input:invalid')
if(!invalid)return true
if(focus){let d=invalid.closest('details');if(d)d.open=true;invalid.reportValidity()}
return false
}
// 仅演示界面反馈，用微元和整数点计算，生产结算以前端原有接口返回为准。
function simulate(form){
let f=form.elements,flags=showRates(form)
if(!validateRate(form))return
let read=(key,def='0')=>f[key]?.value||def
let scale=(v,n=6)=>{let [a,b='']=(/e/i.test(v)?Number(v).toFixed(n):v).split('.');return BigInt((a||'0')+b.padEnd(n,'0').slice(0,n))}
let ceil=(a,b)=>(a+b-1n)/b
let base=flags.token?ceil(scale(read('inCost'))*BigInt(Number(read('tin')))+scale(read('outCost'))*BigInt(Number(read('tout'))),1000000n):ceil(scale(read('cost'))*BigInt(Number(read('qty'))),BigInt(Number(read('basis'))))
let discount=scale(read('plan'+f.testPlan.selectedIndex,'10'),2)
let money=x=>'¥'+x/1000000n+'.'+String(x%1000000n).padStart(6,'0')
function result(low){
let cost=low?ceil(base*scale(read('fold'),3),10000n):base
let gross=f.benefit?.selectedIndex===1?cost:base
let points=flags.markup?ceil(gross*scale(read('multiple'),2),1000000n):flags.token?ceil((BigInt(Number(read('tin')))+4n*BigInt(Number(read('tout'))))*BigInt(Number(read('fixedIn'))),1000000n):BigInt(Number(read('qty')))*BigInt(Number(read('points')))
points=flags.free?0n:ceil(points*discount,1000n)
let revenue=points*10000n,rate=revenue?Number((revenue-cost)*10000n/revenue)/100:null
let alert=rate!==null&&rate<+read('limit')
return well(line(low?'低谷时段':'高峰时段',flags.free?tag('平台承担'):alert?tag('低于红线','warn'):tag('健康'))+line('采购成本',money(cost))+line('扣减能量点',points+' 点')+line('预估收入',money(revenue))+line('毛利率',rate===null?'—':rate.toFixed(2)+'%')+(alert?sub('建议核对采购成本与加价倍率。'):''))
}
form.querySelector('.report').innerHTML=result(false)+(flags.peak?result(true):'')
}
function meterAction(g,i,target){
let form=target.closest('form')||$('dialog form')
if(g==='mul')form.elements.multiple.value=i
if(g==='addWindow')$('#windows').insertAdjacentHTML('beforeend',peakWindow())
if(g==='removeWindow')target.closest('.window').remove()
if(g==='simulate')return simulate(form)
if(g==='saveBatch'){
let fail=[]
for(let item of all('dialog .quick:not(.saved)')){
let ok=validateRate(item,false)
item.querySelector('.saveState').innerHTML=ok?tag('已生效'):tag('待修正','warn')
if(ok){saveExample(item,models.indexOf(catalog[pi][+item.dataset.row]));item.classList.add('saved');item.querySelector('fieldset').disabled=true}
else fail.push(item)
}
if(fail.length){validateRate(fail[0]);target.textContent='重试未生效项';return}
target.disabled=true;target.textContent='全部已生效';return toast('模拟配价完成')
}
if(g==='saveRate'){if(validateRate(form)){saveExample(form,mi);closeView();toast('模拟保存成功，未写入真实规则')}return}
showRates(form)
}
document.addEventListener('input',e=>{
let form=e.target.closest('.meter')
if(form){if(e.target.setCustomValidity)e.target.setCustomValidity('');showRates(form)}
})
document.addEventListener('submit',e=>e.preventDefault())

function saveExample(form,id){
let f=form.elements,flags=showRates(form)
let label=flags.free?'平台承担':flags.token?'入 ¥'+f.inCost.value+(f.outCost?' / 出 ¥'+f.outCost.value:''):'¥'+f.cost.value+' / '+f.basis.value+(f.unit?.value||unitsByType[kindOf(id)])
let vals=Object.fromEntries(Array.from(f).filter(el=>el.name&&!el.disabled).map(el=>[el.name,el.value]))
vals.strategy=flags.markup?'成本加价':flags.free?'平台承担':'固定积分单价'
priced.set(id,{label,vals,copy:form.classList.contains('quick')?null:form.cloneNode(true)})
}
function initRate(form){
let saved=priced.get(mi)
if(!form.classList.contains('quick')&&saved&&s==='price'){
if(saved.copy){let copy=saved.copy.cloneNode(true);form.replaceWith(copy);form=copy}
for(let [key,value] of Object.entries(saved.vals))if(form.elements[key])form.elements[key].value=value
}
showRates(form)
}


