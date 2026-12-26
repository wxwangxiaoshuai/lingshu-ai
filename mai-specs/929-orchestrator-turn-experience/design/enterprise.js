// 离线设计样例，不调用真实工具。诊断数据仅用于演示回答证据和建议的对应关系。
let editing=false
const edits={}
const metrics=(rows,large=false)=>'<div class="records '+(large?'large':'')+'">'+rows.map(([a,b])=>'<div><small>'+a+'</small><b>'+b+'</b></div>').join('')+'</div>'
const lines=rows=>rows.map(([a,b])=>'<div class="record"><span>'+a+'</span><b>'+b+'</b></div>').join('')
const changes=(a,b)=>'<div class="redline"><div><small>调整前</small><del>'+a+'</del></div><div><small>调整后</small><ins>'+b+'</ins></div></div>'
const info=(title,body,open=false)=>'<details '+(open?'open':'')+'><summary>'+title+'</summary><p>'+body+'</p></details>'
function content(c){
 const {rows,visual:v}=c,detail=edits[id]||c.detail
 if(id==='geo_diagnosis_card')return diagnosis()
 if(id==='plan_board')return '<div class="instrument">'+metrics([['已完成','1 / 5'],['需处理','3 项'],['待审阅','1 篇']],true)+info('查看 5 个步骤','门店地址已补齐。搜店首诊、名片生成和意向词探测未完成。推广稿待审阅。')+'</div><p><strong>可先审阅推广稿</strong>　'+detail.split('\n')[0]+'</p>'
 if(id==='kb_citations')return '<div class="instrument">'+rows.map(([a,b],i)=>info('['+(i+1)+']　'+a+'　·　'+b,detail.split('\n\n')[i].split('\n')[1],i===0)).join('')+'</div>'
 if(id==='system_op_confirm')return '<div class="instrument">'+metrics(rows)+'</div><p>持有链接的人可以申请加入总店。负责人通过申请后，对方才会获得门店运营权限。</p>'
 if(id==='credit_insufficient')return '<div class="instrument">'+metrics(rows,true)+'</div><p>当前余额可覆盖所需积分的 60%。本次未扣费。</p>'
 if(v==='diff'){
 const changed=rows.filter(r=>r[1].includes(' → '))
 return '<div class="instrument">'+(changed.length?rows.map(r=>r[1].includes(' → ')?'<h3>'+r[0]+'</h3>'+changes(...r[1].split(' → ')):lines([r])).join(''):changes(rows[0][1],rows[1][1]))+'</div>'
 }
 if(v==='timeline'||v==='channels'||v==='sources')return '<div class="instrument">'+lines(rows)+'</div><p>'+detail+'</p>'
 if(v==='art'||v==='gallery')return '<div class="instrument">'+lines(rows)+'</div><div class="paper">'+detail+'</div>'
 if(v==='bars')return '<div class="instrument">'+metrics(rows,true)+'</div><p>'+detail+'</p>'
 return '<div class="instrument">'+metrics(rows,id==='wecom_wakeup_confirm')+'</div><blockquote>'+detail+'</blockquote>'
}
const titles={geo_diagnosis_card:'8 条回答中，只有 2 条提到了飞扬美发',wecom_wakeup_confirm:'回访 32 位老顾客',kb_citations:'周末烫染建议提前一天预约',system_op_confirm:'邀请同事加入总店',plan_board:'推广稿可以先审，另有 3 项需要处理'}
const intros={geo_diagnosis_card:'两次提及都来自常规门店咨询。顾客问到细软发烫发和造型时，回答中还没出现你的门店。',kb_citations:'首次到店还需要预留 15 分钟做发质评估。以下是我用到的两段门店资料。',wecom_wakeup_confirm:'这次只下发任务给员工，由员工核对后发送。6 位顾客已排除。',system_op_confirm:'你提到的是运营岗位，我选了门店运营。请核对以下三项。'}
function panel(c){
 const header='<h2>'+(titles[id]||c.title)+'</h2>'
 if(mode===1)return header+'<div class="outcome">'+icon('circle-check')+'<div>'+(receipt||c.success)+'<small>飞扬美发（总店）　·　16:49</small></div></div>'+(id==='system_op_confirm'&&!receipt?button('copy','复制邀请链接','primary'):'')+info('查看原始内容',c.rows.map(r=>r.join('　')).join('\n'))
 const body=header+'<p>'+(intros[id]||c.subtitle)+'</p>'+content(c)
 if(mode===2)return body+'<div class="meta flex">'+icon('lock-keyhole')+'仅可查看　·　请由具备权限的成员处理</div>'
 if(mode===3)return body+'<div class="alert">连接已中断。正在展示上次记录，请先核对最新状态。</div>'+button('reset','重新同步','border')
 if(editing)return body+'<textarea aria-label="编辑草稿" rows="5" id="edit"></textarea><div class="decision">'+button('save','保存草稿','primary')+button('cancel','取消')+'</div>'
 const hint=id==='geo_diagnosis_card'?'只生成草稿，不会发布':c.status
 const more=expanded?'<div class="more detail">'+(id==='geo_diagnosis_card'?lines(samples.map((q,n)=>['0'+(n+1)+' · '+(hit(n)?'已提及':'未提及'),q])):id==='wecom_wakeup_confirm'?'筛选范围　38 人\n可回访　32 人\n本次排除　6 人\n尚未向顾客发送消息。':c.detail)+'</div>':''
 return body+more+'<div class="decision"><small>'+hint+'</small>'+(c.secondary?button('secondary',expanded?'收起详情':c.secondary,'border'):'')+button('primary',id==='geo_diagnosis_card'?'起草烫发指南':c.action,'primary')+'</div>'
}
function render(){
 const c=cards[id],i=keys.indexOf(id)
 $('category').textContent=group(id)
 $('number').textContent=String(i+1).padStart(2,'0')+' / '+keys.length
 $('modes').innerHTML=['对话中','操作反馈','只读','断线'].map((s,n)=>'<button data-mode="'+n+'" aria-pressed="'+(mode===n)+'">'+s+'</button>').join('')
 $('stage').innerHTML='<div class="actor flex"><img src="../../953-agent-harness-config-and-preset-closure/spec/prototype/avatars/orchestrator.webp" width="38" height="38" alt=""><h3>AI 经营总管家</h3><time>16:48</time></div><div class="response">'+panel(c)+'</div>'
 if($('edit'))$('edit').value=edits[id]||c.detail
 menu()
}
function select(k){
 id=k;mode=0;editing=false;expanded=false;receipt='';location.hash=k;document.body.classList.remove('catalog')
 render();document.querySelector('article').scrollTop=0
 $('list').querySelector('[aria-current=true]')?.scrollIntoView({block:'nearest'})
}
$('query').oninput=menu
$('menu').onclick=()=>document.body.classList.add('catalog')
$('prev').onclick=()=>select(keys[(keys.indexOf(id)+keys.length-1)%keys.length])
$('next').onclick=()=>select(keys[(keys.indexOf(id)+1)%keys.length])
window.onhashchange=()=>{const key=location.hash.slice(1);if(keys.includes(key)&&key!==id)select(key)}
document.addEventListener('click',e=>{
 const b=e.target.closest('button');if(!b)return
 const {card,op,mode:m}=b.dataset
 if(card)return select(card)
 if(b.dataset.sample){sample=Number(b.dataset.sample);render();document.querySelector('[data-sample="'+sample+'"]').focus();return}
 if(m){editing=false;mode=+m;expanded=false;receipt='';render();return}
 if(!op)return
 const c=cards[id]
 if(op==='reset')return select(id)
 if(op==='copy'){b.textContent='仅演示 · 未写入剪贴板';return}
 if(op==='save'){const box=$('edit');if(!box.value.trim())return box.focus();edits[id]=box.value.replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;');editing=false}
 if(op==='cancel')editing=false
 if(op==='secondary'){
 if(/取消|拒绝|忽略|保留草稿|全部存草稿/.test(c.secondary)){mode=1;receipt='已'+c.secondary}
 else if(/微调/.test(c.secondary))editing=true
 else if(id==='plan_board')return location.href='workbench-director.html'
 else expanded=!expanded
 }
 if(op==='primary'){
 if(id==='plan_board')return location.href='workbench-director.html#review'
 if(id==='kb_citations')document.querySelectorAll('.response details').forEach(d=>d.open=true)
 else if(/^(查看|展开|阅读)/.test(c.action))expanded=!expanded
 else mode=1
 }
 if(id!=='kb_citations'||op!=='primary')render()
})
$('total').textContent=keys.length+' 种'
$('searchIcon').innerHTML=icon('search')
render()
$('list').querySelector('[aria-current=true]')?.scrollIntoView({block:'nearest'})
