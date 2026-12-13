const qs=s=>document.querySelector(s)
const escOps=v=>String(v).replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('"','&quot;')
const op=(label,style='',cmd=label)=>'<button class="'+style+'" data-op="'+cmd+'">'+label+'</button>'
const options=items=>items.map(t=>'<option>'+t+'</option>').join('')
const badge=t=>'<span class="state '+(/异常|失败|已冻结|冲突|双付/.test(t)?'bad':/待|试用|暂停|维护|解析中/.test(t)?'wait':/停用|草稿|到期/.test(t)?'dim':'')+'">'+t+'</span>'
const tabs=(items,n,prefix)=>'<div class="opsTabs">'+items.map((t,i)=>op(t,i===n?'selected':'',prefix+i)).join('')+'</div>'
const pair=(label,val)=>'<div class="kv"><small>'+label+'</small><b>'+val+'</b></div>'
const stats=items=>'<div class="opStats">'+items.map(s=>pair(...s.split('='))).join('')+'</div>'
const box=(t,body)=>'<section class="opBlock"><h2>'+t+'</h2>'+body+'</section>'
const callout=t=>'<div class="opNote">'+t+'</div>'
const opsDialog=document.createElement('dialog')
opsDialog.className='ops';opsDialog.setAttribute('aria-labelledby','opTitle');document.body.append(opsDialog)
let moduleKey,tabNo,config,cols,records,record,focusRow=0,selectedDict='全部词库',viewMode=''
const shortcuts={tenants:'商家名称或主理人手机号',kyb:'企业名称或信用代码',orders:'订单号、租户 ID 或交易号',billing:'编码或名称',jobs:'任务类型或编号',kb:'知识库、文档或租户',connectors:'名称或标识',compliance:'敏感词、候选词或租户'}
function renderOps(){
 const [key,index,detail]=location.hash.slice(1).split('/')
 if(key==='soon'){
  const label=decodeURIComponent(index||'功能模块')
  document.querySelectorAll('aside .nav').forEach(b=>{if(b.dataset.go===label)b.setAttribute('aria-current','page');else b.removeAttribute('aria-current')})
  document.body.classList.remove('expanded');document.title='灵枢 AI · '+label;qs('h1').textContent=label;qs('#stamp').textContent='能力规划中';qs('footer').hidden=true;qs('#page').className='ops'
  const desc=(typeof comingSoonMap!=='undefined'&&comingSoonMap[label])||'该平台运维模块正在接入真实数据源，即将上线。'
  qs('#page').innerHTML='<div class="soonCard"><span class="soonBadge">即将上线</span><h2>'+escOps(label)+'即将上线</h2><p>'+escOps(desc)+' 可以先回系统概览处理已上线的工作，或按 Ctrl+K 跳到其他功能。</p><div class="endOps" style="margin-top:8px">'+op('返回系统概览','mainAct','goHome')+'</div></div>'
  return true
 }
 const module=catalog[key]
 document.querySelectorAll('aside .nav').forEach(b=>{if(b.dataset.go===(module?.[0]||'系统概览'))b.setAttribute('aria-current','page');else b.removeAttribute('aria-current')})
 document.body.classList.remove('expanded');document.title='灵枢 AI · '+(module?.[0]||'系统概览');qs('main').scrollTop=0
 opsDialog.close();opsDialog.classList.remove('wide')
 qs('footer').hidden=!!module
 qs('h1').textContent=module?.[0]||'系统概览'
 qs('#stamp').textContent=''
 if(module){
 const switcher=document.createElement('select')
 switcher.setAttribute('aria-label','切换管理端设计预览')
 switcher.add(new Option('系统概览','home'))
 Object.entries(catalog).forEach(([value,[label]])=>switcher.add(new Option(label,value)))
 switcher.value=key;switcher.onchange=()=>location.hash=switcher.value
 qs('#stamp').append('设计预览　',switcher)
 }
 qs('#page').className=module?'ops':'';qs('#page').dataset.module=key
 if(!module)return false
 record=null;moduleKey=key;tabNo=Number(index)||0;viewMode=['empty','loading','error','readonly'].includes(detail)?detail:''
 const [name,desc,sections]=module
 config=sections[tabNo]||sections[0];cols=config[1].split('|')
 records=config[4].trim().split('\n').map(r=>r.split('|'))
 if(key==='kyb'&&detail&&/^\d+$/.test(detail)&&records[+detail]){record=records[+detail];review(0);return true}
 const acts=viewMode==='readonly'?[]:[config[3]]
 if(key==='compliance'&&!tabNo&&viewMode!=='readonly')acts.unshift('新建词库','批量导入')
 const nav=sections.length>1?tabs(sections.map(s=>s[0]),tabNo,'tab'):''
 const selectors=config[5].map(i=>'<select aria-label="'+cols[i]+'" data-col="'+i+'">'+options(['全部'+cols[i],...new Set(records.map(r=>r[i]))])+'</select>').join('')
 const listPanel='<div class="panel opList"><div class="row between"><h2>'+config[0]+' <small id="total"></small></h2><div class="row">'+acts.filter(Boolean).map(a=>op(a,a===config[3]?'mainAct':'outline')).join('')+'</div></div>'+
 (viewMode==='readonly'?callout('当前为只读权限视图（仅查看），新建、编辑与高危变更操作已收起。'):'')+
 '<form class="query"><input type="search" placeholder="'+shortcuts[key]+'" aria-label="'+shortcuts[key]+'">'+selectors+'<button class="outline">查询</button><button type="reset">重置</button></form><div id="opTable"></div></div>'
 const bodyHtml=key==='compliance'&&tabNo===0?renderComplianceMasterDetail(listPanel):listPanel
 qs('#page').innerHTML='<div class="opIntro">'+desc+'</div>'+nav+overview()+bodyHtml+
 '<div class="opFoot">示例操作不写入数据　<a href="admin-ops-gallery.html">管理端运营页总览</a>　·　<a href="admin-login.html">管理员登录</a></div>'
 const form=qs('.query');form.onsubmit=e=>{e.preventDefault();showRows()};form.onreset=()=>setTimeout(()=>{selectedDict='全部词库';showRows()})
 form.onchange=e=>{if(e.target.tagName==='SELECT')showRows()}
 showRows()
 if(detail==='detail'){focusRow=0;record=records[0];openAdminAction(key==='orders'?'订单详情':'详情')}
 if(detail==='diff'){focusRow=0;record=records[0];openAdminAction('版本')}
 if(detail==='sandbox'){focusRow=0;record=records[0];openAdminAction('沙箱试跑')}
 if(detail==='calibrate'){focusRow=0;record=records[0];openAdminAction('手动账务校准')}
 return true
}
function renderComplianceMasterDetail(listPanel){
 const dicts=[['全部词库',records.length],['广告法通用',1],['行业资质',1],['平台规范',1]]
 return '<div class="masterDetail"><div class="dictRail"><h3>平台三层词库</h3>'+dicts.map(([d,c])=>'<button type="button" class="dictBtn '+(selectedDict===d?'selected':'')+'" data-op="dict:'+d+'"><span>'+d+'</span><small>'+c+'</small></button>').join('')+'</div>'+listPanel+'</div>'
}
function overview(){
 if(moduleKey==='jobs'&&tabNo===0)return '<div class="row between"><small>示例快照 · 10:53:00</small><select aria-label="自动轮询频率">'+options(['暂停轮询','每 5 秒','每 15 秒','每 30 秒'])+'</select></div><div class="queues">'+['知识库','订单'].map((n,i)=>'<div class="panel"><div class="row between"><b>'+n+'队列</b>'+op('暂停队列','textAct','pause'+i)+'</div>'+stats(i?['等待=0','执行中=1','失败=0','死信=1']:['等待=1','执行中=0','失败=1','死信=1'])+'</div>').join('')+'</div>'
 if(moduleKey==='kb'&&tabNo)return stats(['知识库=3','文档总数=3','解析中=1','失败待处理=1'])
 if(moduleKey==='orders')return '<div class="quick">'+['全部','履约失败','状态冲突','极端双付'].map((s,i)=>op(s+'　'+(i?1:5),i?'':'selected','quick'+i)).join('')+'</div>'
 if(moduleKey==='kyb')return callout('待复审 2 家　'+op('只看待复审','textAct','pending'))
 return ''
}
function showRows(){
 if(viewMode==='loading'){qs('#total').textContent='· 加载中';qs('#opTable').innerHTML='<div aria-label="加载中" class="skeleton"></div>'.repeat(2);return}
 if(viewMode==='error'){qs('#total').textContent='· 加载失败';qs('#opTable').innerHTML='<div class="zero">数据加载失败，请检查网络连接后重试。'+op('重新加载','outline','reloadView')+'</div>';return}
 if(viewMode==='empty'){qs('#total').textContent='· 0';qs('#opTable').innerHTML='<div class="zero">当前暂无'+config[0]+'记录。</div>';return}
 const list=[...document.querySelectorAll('.query select')]
 if(moduleKey==='orders'){
 const status=list.at(-1)
 const current=status.selectedIndex?status.value:'全部'
 document.querySelectorAll('.quick button').forEach(el=>el.classList.toggle('selected',el.textContent.startsWith(current)))
 }
 const term=qs('.query input').value.trim().toLowerCase()
 const ids=records.map((r,i)=>i).filter(i=>(moduleKey!=='compliance'||tabNo!==0||selectedDict==='全部词库'||records[i][1]===selectedDict)&&records[i].join(' ').toLowerCase().includes(term)&&list.every(s=>!s.selectedIndex||s.value===records[i][s.dataset.col]))
 qs('#total').textContent='· '+ids.length
 if(moduleKey==='compliance'&&tabNo===2){
  qs('#opTable').innerHTML=ids.length?'<div class="evoCards">'+ids.map(i=>{
   const r=records[i],pct=Math.round(parseFloat(r[3])*100)
   return '<article class="evoCard" data-index="'+i+'"><div class="row between"><b>原文 → 候选表达对照</b>'+badge(r[5])+'</div><div class="evoPair"><del>'+escOps(r[0])+'</del><span>→</span><ins>'+escOps(r[1])+'</ins></div><div><div class="evoMeta"><span>商家采纳率：<b>'+r[2]+'</b></span><span>Wilson 置信分：<b>'+r[3]+'</b></span><span>覆盖：<b>'+r[4]+'</b></span></div><div class="evoMeter" aria-label="置信度 '+pct+'%"><i style="width:'+pct+'%"></i></div></div>'+(viewMode==='readonly'?'':'<div class="endOps" style="margin-top:4px">'+op('驳回','outline')+op('采纳晋升','mainAct')+'</div>')+'</article>'
  }).join('')+'</div>':'<div class="zero">暂无待审批的改写进化候选。</div>'
  return
 }
 const dlq=moduleKey==='jobs'&&tabNo===2
 const tr=ids.map(i=>{
 const r=records[i],a=viewMode==='readonly'?['详情']:config[2].split(' ')
 if(viewMode!=='readonly'){
  if(moduleKey==='orders'&&r[3]==='待支付')a.push('改价')
  if(moduleKey==='kyb'&&r[2]!=='待复审')a[0]='查看详情'
  if(moduleKey==='jobs'&&r[2]==='失败')a.push('重试')
  if(moduleKey==='kb'&&r[4]==='解析失败')a.unshift('重试解析')
  if(moduleKey==='connectors'&&r[4]!=='已启用'&&!tabNo)a.pop()
 }
 const cells=r.map((v,j)=>{
 const idx=compactColumns()[j],merged=idx<r.length?idx:undefined
 const sub=merged!==undefined?'<small class="narrowInfo">'+(moduleKey==="tenants"&&j===2?"门店 / 成员　":"")+cell(r[merged],merged,i)+'</small>':''
 return '<td'+omit(j)+'>'+cell(v,j,i)+sub+'</td>'
 }).join('')
 return '<tr data-index="'+i+'">'+(dlq?'<td><input type="checkbox" aria-label="选择'+r[0]+'"></td>':'')+cells+'<td><div class="row">'+a.map(t=>op(t,'textAct')).join('')+'</div></td></tr>'
 }).join('')
 qs('#opTable').innerHTML=ids.length?'<div class="scroll"><table><thead><tr>'+(dlq?'<th>选择</th>':'')+cols.concat('操作').map((t,j)=>'<th'+omit(j)+'>'+t+'</th>').join('')+'</tr></thead><tbody>'+tr+'</tbody></table></div>':'<div class="zero">未找到匹配结果，请调整筛选条件。</div>'
}
function compactColumns(){
 return ({tenants:{0:1,3:4,2:5},kyb:{0:1},orders:{0:1,3:4,2:5},billing:{0:1,2:3,5:6},kb:{0:1,2:3},connectors:{0:1},jobs:{0:1},compliance:{0:1,2:3}})[moduleKey]||{}
}
function omit(j){return j<cols.length&&Object.values(compactColumns()).includes(j)?' class="wideOnly"':''}
function cell(v,j,i){
 if(!j){const [n,id]=v.split('~');return '<div class="row">'+(moduleKey==='tenants'?'<span class="logo">'+n[0]+'</span>':'')+'<div><b>'+n+'</b>'+(id?'<small>'+id+'</small>':'')+'</div></div>'}
 if(/状态|风控/.test(cols[j]))return badge(v)
 return v
}
function review(i){
 const [n,id]=record[0].split('~')
 qs('h1').textContent='企业认证详情'
 qs('#page').innerHTML='<div class="opIntro">'+op('← 返回认证队列','textAct','tab0')+'　'+id+'</div><div class="panel"><div class="row between"><h2>'+n+'</h2>'+badge(record[2])+'</div>'+tabs(['认证档案信息','认证流水'],i,'review')+
 (i?'<div class="trail">提交认证 · '+record[4]+'<hr>实名核验记录 · '+record[1]+'<hr>当前进度 · '+record[2]+'</div>':'<div class="compare"><div class="paper"><small>证照预览 · 虚构样本</small><h2>营业执照</h2>'+n+'<br>'+record[1]+'<br>'+op('查看原图','outline')+'</div>'+box('企业申报资料',pair('企业名称',n)+pair('信用代码',record[1])+pair('法定代表人','李**')+pair('剩余免费核验',record[3]))+'</div>')+
 '<div class="endOps">'+(record[2]==='待复审'?op('驳回','outline')+op('审核通过','mainAct'):record[2]==='已通过'?op('撤销认证','outline'):'')+'</div></div>'
}
document.addEventListener('click',e=>{
 const b=e.target.closest('[data-op]');if(!b)return
 const cmd=b.dataset.op,row=b.closest('tr[data-index],article[data-index]')
 if(row){focusRow=Number(row.dataset.index);record=records[focusRow]}
 if(cmd==='goHome'){location.hash='home';return}
 if(cmd==='reloadView'){location.hash=moduleKey+'/'+tabNo;return}
 if(cmd.startsWith('dict:')){selectedDict=cmd.slice(5);document.querySelectorAll('.dictBtn').forEach(x=>x.classList.toggle('selected',x.dataset.op===cmd));showRows();return}
 if(cmd.startsWith('tab')){location.hash=moduleKey+'/'+cmd.slice(3);return}
 if(cmd.startsWith('review'))return review(+cmd.slice(-1))
 if(cmd.startsWith('quick')||cmd==='pending'){
 const s=qs(cmd==='pending'?'[data-col="2"]':'[data-col="5"]')
 if(cmd==='pending')s.value='待复审';else if(cmd==='quick0')s.selectedIndex=0;else s.value=b.textContent.split('　')[0]
 document.querySelectorAll('.quick button').forEach(el=>el.classList.toggle('selected',el===b));showRows();return
 }
 if(['审核处理','查看详情'].includes(cmd)){location.hash='kyb/0/'+focusRow;return}
 if(cmd==='close')return opsDialog.close()
 if(cmd==='finish'&&b.textContent==='预览退款'){
 const amount=opsDialog.querySelector('input').value
 const limit=opsDialog.querySelector('[data-refundable]').dataset.refundable
 const cents=v=>BigInt((v.split('.')[0]||'0')+(v.split('.')[1]||'').padEnd(2,'0'))
 let area=opsDialog.querySelector('.opNote')
 if(!/^\d+(\.\d{1,2})?$/.test(amount)||cents(amount)<=0n||cents(amount)>cents(limit)){area.textContent='请填写大于 0 且不超过 ¥'+limit+' 的金额，最多两位小数。';return}
 area.textContent='模拟退款 ¥'+amount+' · '+(opsDialog.querySelector('select')?.value||'原路退回，不回滚权益')
 opsDialog.querySelectorAll('input,select,textarea').forEach(el=>el.disabled=true)
 b.textContent='确认退款演示';return
 }
 if(cmd==='finish'){opsDialog.innerHTML='<h2 id="opTitle">演示完成</h2><p>未提交数据，也未执行真实操作。</p>'+op('关闭','outline','close');opsDialog.querySelector('button').focus();return}
 openAdminAction(cmd)
})
