// 场景设计稿，操作和回执只在当前页面中模拟，不发起业务请求。
if(location.hash==='#assistant') setupAssistant()
function setupAssistant(){
 const all={...window.core,...window.growth}
 const keys=['plan_board','system_op_confirm',null,'kb_citations',null,'wecom_wakeup_confirm','business_profile_update','viral_publish_card','geo_multi_syndicate',null]
 labels.splice(0,labels.length,'搜索推广与稿件审批','邀请门店运营','春节老客回访话术','周末烫发预约须知','本月经营情况复盘','老客回访安排','调整营业时间','吹整教程发布进度','一稿多平台分发','门店搜索可见度诊断')
 for(const k of Object.keys(all))if(!keys.includes(k)){keys.push(k);labels.push(all[k].title)}
 const sessions={},state=()=>sessions[scene]??={role:'门店运营',days:7,choice:'',text:'',edit:false,result:'',failure:['error','error','error'],last:false}
 const key=()=>keys[scene]
 const example=['门店资料补好了，帮我把推广继续做下去。','邀请同事加入总店，负责运营。','','周末能直接到店烫发吗？','','帮我安排老顾客回访。','总店以后早上九点开门，帮我更新。','刚才那条教程都发出去了吗？','把这篇指南同步到其他平台。']
 const shortcuts=['继续做推广','邀请运营同事','起草回访话术','查预约规则','复盘经营','安排老客回访']
 const trigger=(a,t,c='',i='')=>'<button data-turn="'+a+'" class="'+c+'">'+(i?icon(i):'')+t+'</button>'
 const edit=(a,t)=>trigger(a,t+icon('chevron-down'),'inlineEdit')
 const options=(arr,k)=>'<div class="options">'+arr.map((t,i)=>trigger(k+i,t)).join('')+'</div>'
 const receipt=t=>'<div class="receipt">'+icon('circle-check')+esc(t)+'</div>'
 const details=(a,b)=>'<details><summary>'+a+'</summary>'+b+'</details>'
 const showRows=rows=>'<div class="data">'+rows.map(([a,b])=>'<div class="row"><span class="grow">'+a+'</span><b>'+b+'</b></div>').join('')+'</div>'
 const act=(t,other='')=>'<div class="turnTools flex" id="intent">'+trigger('go',t,'primary')+other+'</div>'
 const traces=['已核对总店地址 · 首诊、名片和探测分别记录结果 · 已检查稿件','已匹配当前门店与角色，只有你确认后才会生成链接。','','已检索预约须知、护理手册。']
 const inputContext=document.createElement('div')
 $('waitingList').before(inputContext)
 let watch
 window.releaseTurn=()=>{if($('progress'))state().open=$('progress').open;watch?.disconnect();inputContext.innerHTML='';}
 window.assistantList=()=>{
  const query=$('query').value.trim()
  const names=['今天','昨天','更早','其他业务示例']
  let group=-1,html=''
  labels.forEach((name,i)=>{
   if(![name,keys[i],all[keys[i]]?.subtitle].join(' ').includes(query))return
   const n=i<4?0:i<7?1:i<10?2:3
   if(n!==group){group=n;html+='<h3>'+names[n]+'</h3>'}
   let status=sessions[i]?.result?'':({0:'待审阅',1:'待确认',5:'待确认',7:'需处理'})[i]
   if(i===0&&sessions[0]?.result&&sessions[0].failure.includes('error'))status='需处理'
   html+='<button class="session" data-do="open'+i+'" aria-current="'+(i===scene)+'">'+icon(['layers','user-round-plus','message-circle','book-open','chart-no-axes-combined','users-round','store','route','file-text','search'][i]||'message-circle')+'<span class="clip grow">'+name+'</span>'+(status?'<span class="attention">'+status+'</span>':'')+'</button>'
  })
  $('sessions').innerHTML=html||'<p class="muted">没有找到会话</p>'
 }
 function inviteView(s){
  if(s.result==='取消')return '<p>已取消邀请，没有生成链接。</p>'+trigger('again','重新准备邀请','blue')
  if(s.result)return '<p>已生成总店的<strong>'+s.role+'</strong>邀请链接，'+s.days+' 天内有效。</p><div class="receipt" id="intent">'+icon('circle-check')+'同事申请后，仍需负责人审核。'+trigger('copy','复制邀请链接','push primary','copy')+'</div>'
  return '<p>我会邀请同事加入<strong>飞扬美发（总店）</strong>，角色为'+edit('role',s.role)+'，链接在'+edit('days',s.days+' 天')+'内有效。</p>'+
   (s.choice==='role'?options(['门店运营','店长'],'role'):s.choice==='days'?options(['1 天','3 天','7 天','14 天','30 天'],'days'):'')+
   '<p class="noteLine">持有链接的人可以提交申请。审批通过后，对方才会获得'+s.role+'权限。</p>'+act('生成邀请链接',trigger('cancel','取消'))
 }
 function promo(s){
  const n=s.failure.filter(x=>x==='error').length
  const issues=s.failure.map((v,i)=>'<div class="row"><div class="grow">'+steps[i+1]+'<small>'+(v==='error'?detail[i+1]:v==='run'?'正在重试…':v==='skip'?'已跳过':'已完成')+'</small></div>'+(v==='error'?trigger('try'+i,'重试','blue','rotate-ccw')+trigger('omit'+i,'跳过'):'')+'</div>').join('')
  const progress='<details id="progress" '+(s.open?'open':'')+'><summary>'+ (n?n+' 项未完成，查看原因与处理方式':s.failure.includes('run')?'正在重试':'查看处理记录')+'</summary>'+issues+'</details>'
  const copy=s.pending??(s.text||'发根早上吹蓬松，下午又塌了？先看发根的支撑力，再看发尾的弹性。\n\n来华阳店后，我们会先做发束测试，再一起挑选适合的卷度。如果平时打理时间有限，也可以先试试逆向吹干发根。')
  return '<p>总店地址已更新。'+(n?'首诊、名片和意向词探测还有未完成的步骤，不影响你先审阅稿件。':'')+'</p>'+progress+
   (s.result?receipt(s.result)+details('查看送审稿件',esc(copy)):'<div class="writing"><h3>'+articleTitle+'</h3>'+(s.edit?'<textarea id="manuscript" aria-label="编辑稿件" rows="6">'+esc(copy)+'</textarea>':esc(copy))+'</div><p class="noteLine">知乎 · 飞扬美发　／　审批通过后才可发布</p>'+act(s.edit?'保存修改':'提交发布审批',trigger('modify',s.edit?'放弃修改':'修改稿件','quiet','pen-line')))
 }
 function sources(s){
  return '<p>周末烫染建议<strong>提前一天预约</strong>'+trigger('ref0','预约须知 2','source')+'。首次到店还要预留 15 分钟评估发质'+trigger('ref1','护理手册 4','source')+'。</p>'+
  (s.choice.startsWith('ref')?'<div class="writing">'+all.kb_citations.detail.split('\n\n')[Number(s.choice.at(-1))]+'</div>':'')+
  (s.result?'<p class="emerge">可以这样发给顾客：</p><div class="writing">周末烫发建议提前一天约时间。第一次来店的话，麻烦您预留 15 分钟，我们先帮您看看发质再定方案。</div>':act('整理成给顾客的回复'))
 }
 function generic(c,s){
  if(s.result)return receipt(s.result)+details('查看本次内容',showRows(c.rows)+esc(s.text||c.detail))
  const v=c.visual
  let data=showRows(c.rows)
  if(v==='bars'||key()==='wecom_wakeup_confirm')data='<div class="numbers">'+c.rows.map(([a,b])=>'<div><small>'+a+'</small><b>'+b+'</b></div>').join('')+'</div>'
  if(v==='diff'&&c.rows.length===2&&!c.rows[1][1].includes('→'))data='<div class="writing"><del class="before">'+c.rows[0][1]+'</del>　→　<b class="afterText">'+c.rows[1][1]+'</b></div>'
  const note=s.pending??(s.text||c.detail)
  const body=s.edit?'<textarea id="manuscript" aria-label="修改内容" rows="5">'+esc(note)+'</textarea>':'<div class="writing">'+esc(note)+'</div>'
  const inspect=/^(查看|展开|阅读)/.test(c.action)
  const secondary=/取消|拒绝|忽略|保留草稿/.test(c.secondary)?trigger('cancel',c.secondary):c.secondary?trigger('detail',c.secondary):''
  return '<p>'+c.subtitle+'</p>'+data+(inspect?(s.choice==='detail'?body:''):body)+
   (s.choice==='extra'?'<p class="noteLine">'+c.status+'　·　'+c.rows.map(r=>r.join(' ')).join('，')+'</p>':'')+
   act(s.edit?'保存修改':s.choice==='detail'?'收起详情':c.action,s.edit?trigger('modify','放弃修改'):secondary)
 }
 function answer(s){
  if(scene===0)return promo(s)
  if(scene===1)return inviteView(s)
  if(scene===3)return sources(s)
  return generic(all[key()],s)
 }
 function dock(){
  watch?.disconnect();$('dock').hidden=true
  const node=$('intent')
  if(!node||!window.IntersectionObserver||state().last)return
  const action=node.querySelector('button')
  $('dock').innerHTML='<span class="clip grow">'+esc(labels[scene])+'</span>'+trigger('locate',action.textContent+' · 定位','blue','chevron-up')
  watch=new IntersectionObserver(([e])=>{if(node.isConnected)$('dock').hidden=e.isIntersecting},{root:$('thread')})
  watch.observe(node)
 }
 function swap(){
  const s=state(),el=$('reply')
  if(!el)return
  if($('progress'))s.open=$('progress').open
  el.innerHTML=answer(s)
  list();dock()
  if(s.edit)$('manuscript')?.focus({preventScroll:true})
 }
 window.assistantRender=()=>{
  const s=state()
  list();controls();$('title').textContent=labels[scene]||'新对话'
  const enter=scene>=0&&!s.seen; s.seen=true
  const intro=scene<0?'<div class="dialogue"><p><strong>今天想先推进哪件事？</strong></p>'+options(shortcuts,'jump')+'</div>':
  speech(example[scene]||labels[scene])+actor+'<div id="logs" class="logs" hidden>'+(traces[scene]||'当前为设计演示，未访问外部系统。')+'</div><div id="reply" class="dialogue">'+answer(s)+'</div>'
  $('flow').innerHTML=intro+(chats[scene]||'')
  dock();syncComposer()
  // 首次进入时逐段显现；暂停、切换和局部操作都不重播已有段落。
  if(enter&&!matchMedia('(prefers-reduced-motion: reduce)').matches){
   Array.from($('reply').children).forEach((el,i)=>{
    el.classList.add('emerge');el.style.animationDelay=(i*170)+'ms'
   })
  }
 }
 const sendPrompt=(t,s)=>{
  if(!t||s.files.length||s.skills.length||s.scope)return false
  const idx=[/推广|发稿/,/邀请/,/回访话术/,/预约/,/经营|复盘/,/回访/,/营业时间/].findIndex(r=>r.test(t))
  if(scene===1&&!state().result&&/店长|运营|\d+\s*天/.test(t)){
   const days=Number(t.match(/(\d+)\s*天/)?.[1])
   if(t.includes('天')&&!(days>=1&&days<=30)){toast('有效期请填写 1 至 30 天');return true}
   if(days)state().days=days
   if(/店长|运营/.test(t))state().role=t.includes('店长')?'店长':'门店运营'
   draft.value='';state().choice='';swap();syncComposer();return true
  }
  if(scene<0&&idx>=0){draft.value='';example[idx]=t;jump(idx);return true}
  if(scene===1&&state().result)state().last=true
  return false
 }
 window.askAssistant=sendPrompt
 document.addEventListener('input',e=>{if(e.target.id==='manuscript')state().pending=e.target.value})
 document.addEventListener('click',e=>{
  const a=e.target.closest('[data-turn]')?.dataset.turn
  if(!a)return
  const s=state(),c=all[key()],i=Number(a.at(-1))
  if(a.startsWith('jump'))return jump(i)
  if(a==='locate'){const el=$('intent');el.scrollIntoView({block:'center'});el.querySelector('button').focus({preventScroll:true});return}
  if(a==='copy')return toast('演示链接，未写入剪贴板')
  if(a==='role'||a==='days'||a.startsWith('ref'))s.choice=s.choice===a?'':a
  else if(a.startsWith('role')){s.role=['门店运营','店长'][i];s.choice=''}
  else if(a.startsWith('days')){s.days=[1,3,7,14,30][i];s.choice=''}
  else if(a.startsWith('try')){
   s.failure[i]='run'
   setTimeout(()=>{s.failure[i]='ok';if(state()===s&&!s.edit)swap()},850)
  }else if(a.startsWith('omit'))s.failure[i]='skip'
  else if(a==='cancel')s.result=scene===1?'取消':'已取消本次操作'
  else if(a==='again')s.result=''
  else if(a==='modify'){s.edit=!s.edit;s.pending=null}
  else if(a==='detail'){
   if(/微调/.test(c.secondary))s.edit=true
   else s.choice=s.choice==='extra'?'':'extra'
  }else if(a==='go'){
   if(s.edit){if(!$('manuscript').value.trim())return toast('请填写正文');s.text=$('manuscript').value;s.edit=false;s.pending=null}
   else if(scene===0)s.result='稿件已提交审批，尚未公开发布。'
   else if(scene===1||scene===3)s.result='完成'
   else if(/^(查看|展开|阅读)/.test(c.action))s.choice=s.choice==='detail'?'':'detail'
   else s.result=c.success
  }
  swap()
 })
 actions.kb=()=>jump(3)
 actions.approvals=()=>show('待处理事项',[0,1,5].filter(i=>!sessions[i]?.result).map(i=>btn('open'+i,labels[i],'session','clock')).join('')||'暂无待处理事项')
 actions.notify=actions.approvals
 jump(0)
}
