const surfaceExamples=[
 ['steps','执行步骤','帮我把周六到店活动从策划做到发布前检查。','我把任务分给获客官和 AI 法务官。你可以展开每一步查看进度。'],
 ['handoff','线索交接','把咨询过户型改造的客户交给客服跟进。','已把 12 条咨询和对应的户型需求一起交给企微基础客服。'],
 ['preview','内容预览','周末活动的笔记写好了吗？','初稿已完成。我把预约方式放在结尾，方便顾客直接回复。'],
 ['rewrite','合规改写','帮我把活动文案里的风险用语改掉。','标题和正文各有一处需要调整。你可以直接修改建议稿，再一起复检。'],
 ['approve','发布确认','帮我把刚才的活动通知发到客户群。','请核对发送范围。确认前，客户不会收到消息。'],
 ['hire','临时雇佣','请 AI 法务官再帮我审一次合作合同。','当前套餐未包含 AI 法务官。要请它帮你审这份合同吗？'],
 ['credit','积分不足','把这周所有门店的回访录音整理成一份报告。','积分不足，录音分析还没开始。充值后可以回到这里继续。'],
 ['connect','连接授权','帮我看一下企微上有哪些客户还没回复。','连接企业微信后，我就能帮你整理待回复的客户。'],
 ['timeout','授权超时','帮我看一下企微上有哪些客户还没回复。','授权已超时。对话内容已保留，你可以重新连接。'],
 ['compare','数据对比','两家店周末的到店转化怎么样？','滨江店每 4 条有效线索就有 1 人到店，转化率比城西店高 5 个百分点。'],
 ['brief','补充信息','帮我准备一份活动邀请。','先确认活动安排，我会按你填写的信息起草邀请。']
]
function mountSurface(id,host,copy){
 const box=document.createElement('div')
 box.className='surfaceDemo';box.dataset.scene=id
 host.after(box)
 const bot=i=>'<canvas data-bot="'+i+'"></canvas>'
 const btn=(key,label,primary=false)=>'<button type="button" data-do="'+key+'" class="'+(primary?'solid':'')+'">'+label+'</button>'
 const row=(...items)=>'<div class="sfActions">'+items.join('')+'</div>'
 const glyphs={
 steps:'M5 5h.1M5 12h.1M5 19h.1M10 5h10M10 12h7M10 19h10',
 handoff:'M3 8h17l-4-4M21 16H4l4 4',
 preview:'M12 4H5a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2h13a2 2 0 0 0 2-2v-7M9 15l1-4 9-9 3 3-9 9z',
 rewrite:'M12 2l9 4v6q0 6-9 10-9-4-9-10V6zM8 12l3 3 5-6',
 approve:'M3 11L21 3l-7 18-3-7zM11 14L21 3',
 credit:'M13 2L4 14h7l-1 8 10-13h-8z',
 connect:'M5 17Q2 15 2 11a9 8 0 1 1 9 8l-3-.4L4 21zM8 11h.2M12 11h.2M16 11h.2',
 compare:'M4 20V10h3v10zM11 20V4h3v16zM18 20V7h3v13z',
 brief:'M5 4h14a2 2 0 0 1 2 2v14H3V6a2 2 0 0 1 2-2M3 9h18M8 2v4M16 2v4M7 14h4'
 }
 const icon=key=>'<svg class="sfIcon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" stroke-width="1.8" aria-hidden="true"><path d="'+glyphs[key]+'"/></svg>'
 const identity=(art,name,sub,extra='')=>'<div class="sfIdentity">'+art+'<div><b>'+name+'</b><small>'+sub+'</small></div>'+extra+'</div>'
 const connectView=failed=>identity('<div class="sfBridge">'+bot(0)+'<i></i>'+icon('connect')+'</div>','企业微信',failed?'授权超时 · 尚未连接':'授权范围 · 读取客户跟进记录')+row(btn('auth',failed?'重新授权':'前往授权',true))
 const top=(label,status)=>'<div class="sfTop">'+icon(label==='小红书笔记'?'preview':id)+'<b>'+label+'</b><span role="status">'+status+'</span></div>'
 const link=(url,label)=>'<a target="_blank" rel="noopener" href="'+url+'">'+label+' ↗</a>'
 const done=t=>{box.innerHTML='<div role="status" class="sfDone">✓　'+t+'</div>'}
 const note='周六带上户型图，和设计师一起规划新家。私信「户型」预约时段，到店出示预约消息即可。'
 const tasks=[[0,'确认活动范围','周六 · 滨江店 · 户型咨询'],[1,'起草推广笔记','整理到店流程，补充预约方式'],[2,'检查推广用语','检查标题、正文和活动条件']]
 let step=1
 function steps(){
 return top('团队协作',step+' / 3 已完成')+'<div class="sfTrack">'+tasks.map(([i,t,d])=>'<details '+(step===i?'open':'')+'><summary>'+bot(i)+'<b>'+people[i][0]+'</b><span>'+t+'</span><em>'+['已完成','执行中','等待中'][Math.sign(i-step)+1]+'</em></summary><p>'+d+'</p></details>').join('')+'</div>'+row(step<3?btn('advance','演示下一步 →'):btn('restart','重新演示'))+(step===3?views.preview():'')
 }
 const channel=()=>'<div class="sfRoute">'+bot(1)+'获客官 <i>→</i>'+bot(3)+'企微基础客服</div>'
 const fields=['标题','正文'].map((n,i)=>'<label>'+n+'　<del>'+['全城最低价','保证让家大一倍'][i]+'</del><input required value="'+['周末到店，聊聊你的户型','一起找出家里可以多做收纳的地方'][i]+'"></label>').join('')
 const views={
 steps,
 handoff:()=>top('跨员工协作','已交接')+channel()+'<p>12 条线索 · 滨江店 · 周末户型咨询</p><small>交接内容包括咨询记录、户型需求和意向时段。</small>',
 preview:()=>top('小红书笔记','合规通过')+'<h3>多一间房，还是留个大客厅？</h3><p>'+note+'</p>'+row(copy('多一间房，还是留个大客厅？\n'+note,'全文')),
 rewrite:()=>top('修改推广用语','2 处待复检')+fields+'<small role="alert"></small>'+row(btn('review','复检修改稿',true)),
 approve:()=>top('企微群通知','待确认')+'<small>滨江店 · 周末户型咨询群 · 36 人</small><p class="sfDraft">'+note+'</p>'+row(btn('edit','修改文案'),btn('reject','拒绝'),btn('publish','确认发送',true)),
 hire:()=>identity(bot(2),'AI 法务官','临时雇佣 · 仅本次会话有效','<div class="sfPrice"><b>120</b> 积分 / 次</div>')+row(link('billing.html','查看套餐'),btn('reject','拒绝'),btn('accept','确认雇佣',true)),
 credit:()=>'<div class="sfBalance">'+icon('credit')+'<b>还差 <strong>80</strong> 积分</b></div><div class="sfMeter" role="img" aria-label="积分已满足 75%"></div><div class="sfNumbers"><span>可用 <b>240</b></span><span>预计消耗 <b>320</b></span></div>'+row(link('billing.html','前往充值')),
 connect:()=>connectView(false),
 timeout:()=>connectView(true),
 compare:()=>top('周末到店表现','周六至周日')+row(btn('rate','到店率',true),btn('count','到店人数'))+'<div class="sfChart" aria-live="polite"></div><small>到店率 = 到店人数 ÷ 有效线索数</small>',
 brief:()=>top('活动信息','草稿')+'<label>活动主题<input required value="周末户型咨询"></label><label>门店<select><option>滨江店</option><option>城西店</option></select></label><label><input type="checkbox" checked> 提醒顾客携带户型图</label>'+row(btn('write','生成邀请稿',true))
 }
 function chart(key){
 const rate=key==='rate'
 box.querySelectorAll('button').forEach(b=>{b.classList.toggle('solid',b.dataset.do===key);b.setAttribute('aria-pressed',b.dataset.do===key)})
 box.querySelector('.sfChart').innerHTML=['滨江店','城西店'].map((n,i)=>'<div>'+n+'<i style="--size:'+(rate?[100,80]:[100,50])[i]+'%"></i><b>'+(rate?['25%','20%']:['24 人','12 人'])[i]+'</b></div>').join('')
 }
 function draw(){
 box.innerHTML=views[id]()
 box.querySelectorAll('canvas').forEach(c=>paint(c,+c.dataset.bot))
 if(id==='compare')chart('rate')
 }
 draw()
 box.onclick=e=>{
 const key=e.target.closest('[data-do]')?.dataset.do
 if(!key)return
 if(key==='advance'||key==='restart'){step=key==='advance'?step+1:0;draw()}
 if(key==='rate'||key==='count')chart(key)
 if(key==='reject')done('已拒绝，操作未执行')
 if(key==='accept')done('已确认临时雇佣 · 演示未扣费')
 if(key==='edit'){
 const field=document.createElement('textarea');field.value=note;field.rows=3;field.setAttribute('aria-label','通知文案')
 box.querySelector('.sfDraft').replaceWith(field);e.target.remove();field.focus()
 }
 if(key==='publish'){
 const field=box.querySelector('textarea')
 if(field&&!field.value.trim()){field.focus();return}
 done('已确认发送 · 演示未触达客户')
 }
 if(key==='review'){
 const values=[...box.querySelectorAll('input')].map(el=>el.value.trim())
 if(values.some(t=>!t||/最低价|保证/.test(t))){box.querySelector('[role=alert]').textContent='请补全文案并移除「最低价」「保证」后再试。';return}
 done('模拟复检通过 · 未发布')
 box.append(document.createElement('p'));box.lastChild.textContent=values.join('。')
 }
 if(key==='auth')done('企业微信已连接 · 模拟授权')
 if(key==='write'){
 const t=box.querySelector('input').value.trim()
 if(!t){box.querySelector('input').focus();return}
 const text='周六，欢迎来'+box.querySelector('select').value+'参加「'+t+'」！'+(box.querySelector('[type=checkbox]').checked?'记得带上户型图，':'')+'回复此消息即可预约。'
 box.innerHTML=top('活动邀请','草稿')+'<p></p>'+row(copy(text,'邀请稿'));box.querySelector('p').textContent=text
 }
 }
}
