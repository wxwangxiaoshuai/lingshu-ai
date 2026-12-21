
const activeTerms=()=>terms.filter(z=>!z.off),own=()=>activeTerms().filter(z=>z.i===si)
const tracked=()=>leads.filter(l=>l.i===si&&l.age<=[7,30,90][period]&&(deep()||!l.soft))
const assigned=l=>model&&l.last?l.last:l.word
const won=a=>a.reduce((m,l)=>m+l.money,0)
function metrics(){
 let x=current(),a=tracked(),rate=own().length?Math.round(own().filter(z=>z.ranks.some(Boolean)).length/own().length*1000)/10:0
 return '<div class="score">'+[
 row(ring(rate)+'<div>AI 推荐提及率<div class="value blue">'+rate+'%</div><small>较上周 '+(rate-50).toFixed(1)+' 个百分点</small></div>'),
 '名片 AI 读取<div class="value">'+(paid()?x.hits:'—')+'</div><small>近 30 天　·　'+stateOf(x)+'</small>',
 '归因线索<div class="value">'+(paid()?a.length:'—')+'</div>'+link('查看线索中心 ↗','crm()'),
 '归因成交金额<div class="value">'+(deep()?amount(won(a)):'—')+'</div>'+link(deep()?'查看词级漏斗 ↗':'解锁完整归因','roi()')].map(x=>'<div>'+x+'</div>').join('')+'</div>'
}
function crm(){
 if(!paid())return billing()
 if(!deep())return pop('名片预约 · 基础归因','近 30 天强归因线索 '+leads.filter(l=>l.i===si&&!l.soft&&l.age<=30).length+' 条。完整漏斗与成交金额需全能增长小队。','查看套餐',billing)
 wide('线索中心 · AI 搜索获客',sub(esc(current().name)+'　/　近 '+[7,30,90][period]+' 天')+row('仅展示名片与内容渠道'+push+(deep()?btn('模拟口令匹配','softLead()'):''))+tracked().map(l=>section(esc(l.who)+'　'+['新线索','高意向','已成交'][l.stage],row('<div>'+esc(assigned(l))+'<p>'+esc(l.source)+' · '+(l.soft?'内容口令 · 软归因':'名片预约 · 强归因')+'　'+esc(l.gift||'')+' '+esc(l.slot||'')+' '+esc(l.memo||'')+'</p></div>'+push+(l.stage<2?btn(l.stage?'登记成交':'标记高意向','advance('+leads.indexOf(l)+')'):amount(l.money))))).join('')+(!tracked().length?'暂无符合条件的线索。':''))
}
function advance(i){let l=leads[i];if(!l.stage){l.stage=1;draw();crm();return}
 pop('登记模拟成交',input('成交金额（整数元）','money','1200'),'确认登记',()=>{if(!/^[1-9]\d{0,7}$/.test(val('money')))return fail('请输入正整数金额。');l.money=Number(val('money'));l.stage=2;draw();crm()})}
function softLead(){
 let a=current().public
 pop('模拟私域口令匹配',input('收到的福利口令','token',a.gift)+'<p>匹配当前门店已生效的专属口令，按内容渠道计入。</p>','匹配入池',()=>{
 if(!visible(current())||!a.gift||val('token')!==a.gift)return fail('未匹配已上线的门店口令。')
 leads.unshift({i:si,word:own()[0]?.text||'品牌咨询',last:own()[1]?.text,who:'新访客',soft:true,source:'微信公众号',gift:a.gift,stage:0,money:0,age:0});draw();crm()
 })
}
function roi(){
 if(!deep())return billing()
 let a=tracked()
 wide('从曝光到成交',row(sel('periodSelect',['近 7 天','近 30 天','近 90 天'],period,'period=this.selectedIndex;draw();roi()','统计周期')+sel('modelSelect',['首次触达','末次触达'],model,'model=this.selectedIndex;draw();roi()','归因模型')+push+link('查看线索','crm()'))+
 '<p>按问题查看曝光、线索、高意向及成交。名片读取仅按门店统计，近 30 天 '+current().hits+' 次。</p>'+terms.filter(z=>z.i===si).map(z=>{
 let ls=a.filter(l=>assigned(l)===z.text)
 return section(esc(z.text)+(z.off?' · 已归档':''),row('曝光 '+Math.round(z.views*[.25,1,3][period])+'　→　线索 '+ls.length+'　→　高意向 '+ls.filter(l=>l.stage).length+'　→　成交 '+ls.filter(l=>l.stage===2).length+'　'+amount(won(ls))+push+(!z.off&&waste(z)?link('建议淘汰','retire('+terms.indexOf(z)+')'):'')))
 }).join('')+(plan===3?section('跨门店成交对比',shops.map((x,i)=>row(esc(x.name)+push+amount(won(leads.filter(l=>l.i===i&&l.age<=[7,30,90][period]))))).join('')):''))
}
function waste(z){return deep()&&z.views>=100&&!leads.some(l=>l.i===si&&l.age<=30&&assigned(l)===z.text)}
function retire(i){
 pop('淘汰这个搜索词？','<b>'+esc(terms[i].text)+'</b><p>释放一个词位，后续巡检跳过此词，历史归因保留。</p>','确认淘汰',()=>{terms[i].off=true;update('已释放词位');pop('已归档',esc(terms[i].text),'补充新词',()=>keyword())})
}
function keyword(i=-1,ai=false){
 if(i<0&&activeTerms().length>=cap())return pop('搜索词位已满','已启用 '+activeTerms().length+' / '+cap()+' 词。可先归档旧词或调整套餐。','查看套餐',billing)
 if(ai&&!funds())return
 let z=terms[i]||{text:ai?current().city+'周末可以带宠物拍全家福吗？':'',type:0,rival:''}
 pop(i<0?'新增意图词':'编辑搜索词',input('顾客会怎样提问？','term',z.text)+'<label>分类　'+sel('cat',categories,z.type)+'</label>'+input('对标竞品（选填）','rival',z.rival)+(i<0?link('根据经营画像生成','keyword(-1,true)'):(deep()?link('淘汰此词','retire('+i+')'):'')),i<0?'加入监测':'保存修改',()=>{
 let text=val('term')
 if(text.length<2||own().some(a=>a!==z&&a.text===text))return fail('请填写不少于两字且不重复的问题。')
 if(i<0)terms.unshift({...z,i:si,text,type:idx('cat'),rival:val('rival'),ranks:[0,0,0],views:0})
 else{leads.forEach(l=>{if(l.i===si&&l.word===z.text)l.word=text});Object.assign(z,{text,type:idx('cat'),rival:val('rival')})}
 filter='';scope=0;update('已更新监测词库')
 })
}
function keywords(){
 let extra=queued?note(row('任务已进入 24 小时待领队列。'+push+btn('模拟重连执行','queued=false;sc=0;runProbe(false)'))):''
 return extra+row('<h2>顾客在问什么？</h2>'+push+link('周期巡检','schedule()')+btn('新增意图词','keyword()')+primary('发起探测','probe()'))+
 '<div class="row tools"><input type="search" aria-label="搜索问题" value="'+esc(filter)+'" placeholder="搜索问题或竞品" oninput="filter=this.value;termRows()">'+sel('type',['全部分类',...categories,'已归档'],scope,'scope=this.selectedIndex;termRows()','问题分类')+push+'<small>词位 '+activeTerms().length+' / '+cap()+'　·　桌面探测 '+used+' / '+limit()+' 词次</small></div><div id="termList"></div>'
}
function termRows(){
 let list=terms.filter(z=>z.i===si&&(scope===5?z.off:!z.off&&(!scope||z.type===scope-1))&&(z.text+z.rival).includes(filter))
 $('#termList').innerHTML=list.length?'<div class="kw keys"><span>搜索问题 / 意图</span><span>豆包　DeepSeek　元宝</span><span>线索 / 成交</span><span>操作</span></div>'+list.map(z=>{
 let i=terms.indexOf(z),a=tracked().filter(l=>assigned(l)===z.text)
 return '<div class="kw"><div><b>'+esc(z.text)+'</b><p>'+categories[z.type]+'　'+(waste(z)?link('高曝光零线索 · 换词','retire('+i+')'):!z.views?'待探测':z.ranks.some(Boolean)?tag('已提及') :tag('待纠偏','amber'))+'</p></div><div class="ranks">'+z.ranks.map((r,j)=>'<span title="'+engines[j]+'" class="'+(r?'rank':'')+'">'+(r?'第 '+r:'—')+'</span>').join('')+'</div><div>'+ (deep()?link(a.length+' / '+amount(won(a)),'roi()'):'—')+'</div><div>'+row((z.views?link('存证','evidence('+i+')'):'')+(z.off?'已归档':link('纠偏稿','createDraft('+i+')')+btn('编辑','keyword('+i+')')))+'</div></div>'
 }).join(''):empty('没有匹配的问题','可修改筛选条件。',btn('清除筛选','scope=0;filter=\'\';draw()'))
}
function cold(){
 if(!plan&&trialSpent)return pop('免费首诊已使用','升级后可继续诊断。','查看套餐',billing)
 if(!funds())return
 if(sc===1)return pop('补充三项基础资料',input('店名','name')+input('主营业务','biz')+input('所在城市','city'),'开始首诊',()=>{
 if(['name','biz','city'].some(k=>!val(k)))return fail('请补全三项信息。')
 let x=current();Object.assign(x,{name:val('name'),biz:val('biz'),city:val('city'),addr:'',price:'',team:'',review:'',faq:'',trust:false,cert:false,code:'',phone:'',template:2,benefit:'',gift:'',hours:''})
 ;['同城推荐','价格怎么选','口碑怎么样','有哪些服务','哪家适合家庭'].forEach((q,j)=>terms.push({i:si,text:x.city+x.biz+q,type:j%4,rival:'同城商家',ranks:[0,0,0],views:0}));sc=2;runProbe(true,true)
 })
 runProbe(true,true)
}
let tested=[],partial=false
function probe(){
 if(!paid())return billing()
 let list=own().filter(z=>activeTerms().indexOf(z)<cap())
 if(!list.length)return pop('暂无可探测的词','当前门店不在启用范围，请切换至主力店或调整套餐。','查看套餐',billing)
 wide('选择探测问题','<p>每个问题在三个引擎探测一轮，计 1 词次，桌面探测 0 积分。云端快检按模型积分计费。</p>'+list.map((z,i)=>check(esc(z.text),'question'+i,i===0)).join('')+foot(btn('云端轻探针','runProbe(true)')),'桌面端真实探测',()=>runProbe(false))
}
function runProbe(light,first=false){
 if((light||sc===8)&&!funds())return
 if(!first&&!paid())return billing()
 let list=own().filter(z=>activeTerms().indexOf(z)<cap())
 if(first)tested=list.slice(0,5)
 else if($('#question0'))tested=list.filter((_,i)=>checked('question'+i))
 else if(!tested.length||tested[0].i!==si)tested=list.slice(0,1)
 if(!tested.length)return $('dialog').open?fail('请至少选择一个问题。'):pop('暂无启用词','请先补充意图词。')
 if(!light&&used+tested.length>limit())return pop('词次不足',(used>=limit()?'本月桌面端真探针词次已用完（'+used+'/'+limit()+'）。可升级套餐扩容，或改用云端轻探针继续诊断。':'剩余词次不足，请减少问题数量。')+foot(btn('查看套餐','billing()')),'改用云端快检',()=>runProbe(true))
 if(!light&&sc===11)return pop('设备离线','桌面端「前台电脑」当前离线，可先切换云端探针，或转入 24 小时待领队列待重连后自动执行。'+foot(btn('加入待领队列','queued=true;update()')),'切换云端',()=>runProbe(true))
 if(!light&&sc===13)return pop('本轮未发出','任务全部未发出，已退还 '+tested.length+' 词次。','重新探测',()=>{sc=0;runProbe(false)})
 if(!light)used+=tested.length
 cloud=light;partial=!light&&sc===12;trialSpent=true;selected=terms.indexOf(tested[0]);tested.forEach((z,i)=>{z.views++;z.cloud=light;if(light)z.mentioned=sc===26||i>=2;else if(!light)z.ranks=[1,2,partial?0:2]})
 Object.assign(current(),{tested,cloud,partial});jump(3)
}
function schedule(){
 if(!deep())return pop('自动桌面巡检已暂停','全能增长小队支持定时巡检。轻量获客组可使用每周云端巡检。',plan===1?'查看云端周报':'查看套餐',()=>plan===1?runProbe(true):billing())
 pop('周期巡检',check('每周一 09:00 探测启用词并推送播报','schedule',scheduled)+'<p>每轮预计 '+own().length+' 词次。配额不足时先暂停。</p>'+foot(btn('模拟本期播报','tested=own();runProbe(false)')),'保存设置',()=>{scheduled=checked('schedule');update(scheduled?'已开启巡检':'已暂停巡检')})
}
function evidence(i,j=0,light=!!terms[i]?.cloud){
 let z=terms[i],r=light?z.mentioned:z.ranks[j],rival=esc(z.rival||'同城商家')
 wide(light?'云端检索摘要':'真实搜店存证 · 示例',(!light?row(engines.map((x,k)=>btn(x,'evidence('+i+','+k+',false)',k===j?'primary':'')).join('')):'')+
 section(esc(z.text),row((r?tag(light?'已提及':'第 '+r+' 位 · 较上次升 1 位'):tag('未提及','amber'))+'　情感倾向 · '+(r?'正向':'中性')+'　竞品 '+rival))+
 '<div class="paper capture"><small>'+(light?'联网摘要 · 无桌面截图':engines[j]+' / 回答截图示意　10:32')+'</small><h2>'+esc(z.text)+'</h2><p>可以了解'+(r?esc(current().name)+'和':'')+rival+'的拍摄方案，建议预约前核实服装、精修和选片费用。</p></div>'+row('引用信源　zhihu.com · 问答　｜　mp.weixin.qq.com · 图文'+push+(deep()?link('反查竞品信源','reverseSource('+i+')'):'')),'生成纠偏稿',()=>createDraft(i))
}
function reverseSource(i){wide('竞品信源反查','<h2>'+esc(terms[i].rival)+'</h2><p>知乎 · 问答型内容　引用 18 次<br>微信公众号 · 体验案例　引用 9 次</p>仅借鉴问题结构，用本店事实独立成稿。','按问答结构起草',()=>createDraft(i,1))}
function report(){
 let a=tested.length&&tested[0].i===si?tested:own().slice(0,5),lost=a.filter(z=>sc!==26&&!(cloud?(z.mentioned??z.ranks.some(Boolean)):z.ranks.some(Boolean))),rate=a.length?Math.round(100*(a.length-lost.length)/a.length):0
 return row(sub(cloud?'云端快检 · 联网汇总':'桌面探测 · 三引擎')+push+esc(current().name))+'<h1>AI 搜店体检报告</h1><div class="summary">'+ring(rate)+'<div><div class="value">'+rate+'%　品牌提及率</div><p>'+a.length+' 个问题，'+lost.length+' 个未提及。'+(lost.length?'优先补足服务范围和价格信息。':'本轮均有提及。')+'</p></div></div>'+
 (partial?note('腾讯元宝需要登录。已计词次，恢复后不会重复扣减。'+btn('接管并补完','resumeProbe()')):'')+
 a.map(z=>section(esc(z.text),(!cloud?'<p>'+engines.map((e,i)=>e+' '+(partial&&i===2?'待接管':z.ranks[i]?'第 '+z.ranks[i]+' 位':'未提及')).join('　')+'</p>':'')+row((lost.includes(z)?tag('未提及','amber'):tag('已提及'))+'　对标 '+esc(z.rival||'暂无')+push+link('查看存证','evidence('+terms.indexOf(z)+',0,'+cloud+')')))).join('')+
 (!plan?note(trialCopy+link('升级开启收录','billing()')):'')+foot(btn('预览名片','preview()')+push+(lost.length&&sc!==34?primary('起草首篇纠偏稿','createDraft('+terms.indexOf(lost[0])+')'):'' ))
}
function resumeProbe(){pop('恢复设备验证','请在前台电脑完成登录或验证码校验。','模拟验证通过',()=>{partial=false;current().partial=false;tested.forEach(z=>z.ranks[2]=2);update('已补完，未重复扣减')})}
