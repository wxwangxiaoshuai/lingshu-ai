let message='',creditOK=false,online=false
const inviteText=()=>`这周末想换个发型，还是给发尾做次护理？飞扬美发周六、周日还可以预约，共有 ${seats} 个名额。回复你方便的时间，我帮你看看哪位发型师有空。`
function approval(){
  const kind=state.scene
  const prior=topics.find(t=>t.id===state.active&&t.receipt)
  if(prior&&$('#messages')?.childElementCount===1){
    message=prior.receipt
    return `<section class="surface receipt row green">${icon('CircleCheck',18)}<span>${prior.submitted?'已提交店长审批 · 尚未发送':'已确认 · 已派发至门店电脑 · 36 位老客'}</span>${btn('receipt',prior.submitted?'查看审批':'查看交接单','link push')}</section>`
  }
  if(kind==='credits'&&!creditOK)return `<p>已保留文案草稿，当前积分不足，暂未发起审批。</p>
    <section class="surface"><div class="row">${tile('HandCoins','gold')}<h3>本次还差 8 点</h3></div>
    <p>预计需要 18 点，可用 10 点。补足后可以继续。</p>
    <div class="foot row">${btn('balance','查看积分明细','sub')}${btn('balanceCheck','重新检查余额','primary push')}</div></section>`
  const blocked=kind==='offline'&&!online
  const operator=kind==='role'
  const info=blocked?`<div class="alert row">${icon('MonitorOff')}门店电脑离线，恢复连接后才能派发。${btn('connectHelp','重连指引','link push')}</div>`:operator?`<div class="alert">当前为运营账号，需由店长或老板确认后才会发送。</div>`:''
  return `<p>建议只联系上个月到店、近期还没有预约的老客。筛选后有 <b>36 位</b>符合条件。</p>
   <section class="surface approval">
   <div class="row">${icon('SendHorizontal',17)}<h3>周末到店邀约</h3>${sf('amber push','待确认')}</div>
   <dl class="kv">
    <div><dt>${icon('Store',15)}发送账号</dt><dd>飞扬美发 · ${state.multi?state.store:'客户服务'}</dd></div>
    <div><dt>${icon('UsersRound',15)}接收对象</dt><dd>36 位老客，每人 1 条私信</dd></div>
    <div><dt>${icon('Clock3',15)}发送时间</dt><dd>确认后立即派发</dd></div>
   </dl>
   <div class="quote" id="copyText">${esc(message||inviteText())}</div>
   <div class="row checkline"><span class="green row">${icon('ShieldCheck')}文案合规检查通过</span><small class="push">L2 需确认 · 预计 18 点</small></div>
   ${info}<div class="foot row">${btn('edit',icon('Pencil',14)+'微调文案','secondary')}${btn(operator?'ask':'confirm',operator?'提交店长审批':'确认并派发','primary push',blocked?'disabled':'')}</div>
   </section>`
}
function setAnswer(html){
  $('.turn:last-child .answer').innerHTML=html
  follow(true)
}
function editCopy(){
  const card=$('.turn:last-child .approval')
  $('#copyText',card).outerHTML=`<label class="stack">邀约文案<textarea rows="4" name="invitation" autocomplete="off" id="editCopy">${esc(message||inviteText())}</textarea></label>`
  $('.checkline',card).innerHTML='<small>保存后重新检查文案</small>'
  $('.foot',card).innerHTML=btn('cancelEdit','取消','secondary')+btn('saveEdit','保存并检查','primary push')
  $('#editCopy').focus()
}
function endDecision(el,submit=false){
  const card=el.closest('.surface')
  $$('button',card).forEach(b=>b.disabled=true)
  el.textContent=submit?'提交中…':'派发中…'
  if(run?.waiting)$$('.thought-controls button').forEach(b=>b.disabled=true)
  setTimeout(()=>{
    if(!card.isConnected)return
    card.outerHTML=`<section class="surface receipt row green">${icon('CircleCheck',18)}<span>${submit?'已提交店长审批 · 尚未发送':'已确认 · 已派发至门店电脑 · 36 位老客'}</span>${btn('receipt',submit?'查看审批':'查看交接单','link push')}</section>`
    const t=topics.find(t=>t.id===state.active&&t.scene==='approval')
    if(t){t.status=submit?'待店长审批':'已派发';t.receipt=message||inviteText();t.submitted=submit}
    drawRail()
    if(run?.waiting)releaseApproval()
    $('#live').textContent=submit?'已提交店长审批':'已派发至门店电脑'
  },520)
}
function compliance(){
  const main=`<section class="surface review"><div class="row">${icon('ShieldAlert',19)}<h3>邀约文案自检</h3>${sf('amber push','1 处需要修改')}</div>
   <hr><div class="row"><b>标题</b><span class="amber small push">绝对化表述</span></div>
   <div class="quote">来试试<mark>全城最好</mark>的发尾护理</div>
   <p class="sub">“全城最好”缺少可核实的比较依据。建议改为“周末限定”，直接说明活动时间。</p>
   <details><summary>${icon('CircleCheck')}正文 · 通过</summary><p>周六、周日可预约发尾护理，欢迎回复你方便的时间。</p></details>
   <div class="foot row">${btn('manualRisk','手动修改','secondary')}${btn('fixRisk','采纳标题建议','link')}${btn('fixAll','改写全文并复检','primary push')}</div>
   </section>`
  return `<p>标题里有一处容易引起误解的用词。保留项目名称和预约时间，顾客就能看懂活动内容。</p>${main}`
}
function markDone(copy){
  const area=$('.turn:last-child .review')
  area.innerHTML=`<div class="row green">${icon('ShieldCheck')}文案复检通过</div><p>${esc(copy)}</p>
    <div class="foot row">${btn('copyResult',icon('Copy')+'复制文案','link')}</div>`
}
const quoteText='周末想换个发型吗？回复一个方便的时间，我帮你留意空档。'
function markdown(){
  const rows=[['老客推荐',22,16,'72.7%'],['短视频',48,18,'37.5%'],['附近搜索',20,8,'40.0%']]
  return `<p>上周有 <b>90 位</b>新客咨询，最终 <b>42 位</b>到店。短视频带来的新客最多，但<b>老客推荐的到店率最高</b>。${refPill('report')}</p>
  <h2>三个渠道，先跟进哪一个？</h2>
  <div class="table-wrap"><table class="sources"><thead><tr><th>来源</th><th>咨询人数</th><th>到店人数</th><th>到店率</th></tr></thead>
  <tbody>${rows.map(([name,asked,visited,rate])=>`<tr><td>${name}</td><td>${asked}</td><td>${visited}</td><td><span class="rate-line" aria-hidden="true"><i style="width:${rate}"></i></span>${rate}</td></tr>`).join('')}</tbody></table></div>
  <h3>这周可以先做两件事</h3>
  <ol><li><b>老客推荐</b>　优先回复 6 位还没到店的顾客，询问方便的时间。</li><li><b>短视频</b>　在置顶评论写清楚可预约时段和到店路线。</li></ol>
  <blockquote>${quoteText}</blockquote>
  <details><summary>查看统计口径与表格公式</summary>
  <p>按手机号去重，同一顾客只归入第一次咨询的渠道。以 <code>B2</code> 为咨询人数，<code>C2</code> 为到店人数。</p>
  <div class="formula"><div class="row small">表格公式${tool('copyFormula','Copy','复制公式','tiny push')}</div><pre><code>=IFERROR(C2/B2,0)</code></pre></div></details>`
}
async function copyTo(el,str){
  try{await navigator.clipboard.writeText(str)}
  catch{return openBox('复制内容',`<textarea rows="6" name="copy" aria-label="可复制的内容" readonly>${esc(str)}</textarea>`)}
  const before=el.innerHTML
  el.innerHTML=icon('Check')
  $('#live').textContent='已复制'
  setTimeout(()=>el.innerHTML=before,1500)
}
Object.assign(commands,{
  confirm:el=>endDecision(el),ask:el=>endDecision(el,true),edit:editCopy,
  saveEdit:()=>{
    const txt=$('#editCopy').value.trim()
    if(!txt||/最好|第一|百分百|100%/.test(txt)){
      $('.turn:last-child .checkline').innerHTML=`<span class="danger">${txt?'请调整绝对化用词后再检查':'请填写邀约文案'}</span>`
      return $('#editCopy').focus()
    }
    message=txt;setAnswer(approval())
  },
  cancelEdit:()=>setAnswer(approval()),
  receipt:()=>openBox('周末到店邀约',`<p>${state.scene==='role'||topics.find(t=>t.id===state.active)?.submitted?'等待店长确认，尚未发送。':'门店电脑已接收任务，送达结果待回传。'}</p><div class="quote">${esc(message||inviteText())}</div><small>设计稿仅模拟状态变化，无实际消息或积分变动。</small>`),
  balance:()=>openBox('可用积分明细','本轮预计消耗 18 点，当前可用 10 点。可由企业老板补充积分。'),
  balanceCheck:()=>{creditOK=true;setAnswer(approval());notify('已模拟余额恢复')},
  connectHelp:()=>openBox('恢复门店电脑连接','打开门店电脑上的灵枢客户端，检查网络，并确认当前登录账号属于飞扬美发。',btn('dismiss','取消','secondary')+btn('reconnect','重新检测','primary')),
  reconnect:()=>{closeBox();online=true;setAnswer(approval());notify('门店电脑已重新连接')},
  manualRisk:el=>{
    const card=el.closest('.review')
    $('.quote',card).innerHTML='<input aria-label="标题" name="headline" autocomplete="off" id="headline" value="来试试全城最好的发尾护理">'
    $('.foot',card).innerHTML=btn('undoRisk','取消','secondary')+btn('recheck','保存并复检','primary push')
    $('#headline').select()
  },
  undoRisk:()=>setAnswer(compliance()),
  recheck:()=>{
    const s=$('#headline').value.trim()
    if(!s||s.includes('最好'))return notify('请填写标题并去掉“最好”')
    markDone(s+'。周六、周日可预约发尾护理，欢迎回复你方便的时间。')
  },
  fixRisk:()=>markDone('来试试周末限定的发尾护理。周六、周日可预约发尾护理，欢迎回复你方便的时间。'),
  fixAll:()=>markDone('周末，给发尾一点呵护。周六和周日都能预约，告诉我你方便的时段吧。'),
  copyResult:el=>copyTo(el,$('p',el.closest('.surface')).textContent),
  copyFormula:el=>copyTo(el,'=IFERROR(C2/B2,0)')
})
