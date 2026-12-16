(()=>{
const root=document.querySelector('#day-team'),head=root.querySelector('header'),nav=root.querySelector('aside')
const path=location.pathname.split('/').pop(),chat=path==='workbench.html'
const icons=[...nav.querySelectorAll('div')].map(el=>el.firstElementChild?.outerHTML||'')
const svg=d=>'<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-linejoin="round" stroke-linecap="round" aria-hidden="true"><path d="'+d+'"/></svg>'
const more=svg('M4 12h1m6 0h1m6 0h1'),chev=svg('m9 6 6 6-6 6'),panel=svg('M3 5h18M3 12h13M3 19h18')
const search=svg('M17 10a7 7 0 1 1-14 0 7 7 0 1 1 14 0Zm-2 5 6 6'),bell=svg('M6 9a6 6 0 0 1 12 0q0 6 2 8H4q2-2 2-8Zm4 11q2 2 4 0')
const shop=svg('M3 9l2-6h14l2 6q-2 5-6 1-3 4-6 0-4 4-6-1Zm2 3v9h14v-9m-9 9v-6h4v6')
const gear=icons[9],help=svg('M22 12a10 10 0 1 1-20 0 10 10 0 1 1 20 0ZM9 9a3 3 0 1 1 5 2l-2 2v1m0 3v.1')
const pages=[
['AI 经营总管家','workbench.html',0,'总管家'],['数字员工','digital-team.html',6,'员工'],['知识库','knowledge.html',8],['审批中心','approvals.html',7,'审批'],
['直播与外呼','reach.html',4,'外呼']]
const settings=[['门店管理','organization.html#stores'],['团队成员','organization.html#team'],['企业认证','verification.html'],['订阅与账本','billing.html'],['订单与账单','orders.html'],['合规与词库','compliance.html'],['桌面执行端','desktop.html']]
const later=[['经营驾驶舱','每日简报、转化漏斗与异常预警',1],['内容增长','图文笔记与短视频脚本',2],['全域获客','多渠道线索追踪',3],['私域客户','客户档案与跟进记录',5]]
const page=pages.find(a=>a[1]===path)||settings.find(a=>a[1].split('#')[0]===path)
const action=(key,label,body)=>'<button type="button" data-shell="'+key+'" title="'+label+'" aria-label="'+label+'">'+body+'</button>'
const item=(name,href,icon,short)=>'<a href="'+href+'" title="'+name+'" aria-label="'+name+'" '+(path===href?'aria-current="page"':'')+'>'+icon+'<span>'+name+'</span></a>'
const brand=head.querySelector('strong').outerHTML
const avatar=head.querySelector('.user')?.textContent.trim()||'李'
head.classList.add('portalTop');nav.classList.add('portalNav');nav.setAttribute('aria-label','商家主导航')
head.innerHTML='<div class="identity"><a href="workbench.html">'+brand+'</a>'+action('nav','展开或收起主菜单',panel)+'</div><div class="where"></div>'+action('find','全局搜索',search+'<span>搜索员工、技能、功能</span><kbd>Ctrl K</kbd>')+'<div class="accountArea">'+action('store','切换门店',shop+'<span>云栖装饰 · <b>总店</b></span>'+svg('m6 9 6 6 6-6'))+action('notice','消息通知',bell)+action('help','使用帮助',help)+action('me','账号菜单','<span class="user"></span>')+'</div>'
head.querySelector('.user').textContent=avatar
let where=head.querySelector('.where')
if(chat){
 const bar=root.querySelector('.bar')
 where.append(bar.querySelector('#history'),bar.querySelector('b'),bar.querySelector('#prefs'))
 where.querySelector('#history').innerHTML=svg('M3 11a9 9 0 1 1 2 7M3 5v6h6M12 7v5l3 2')
 where.querySelector('#history').title='历史会话'
 where.querySelector('#prefs').title='AI 偏好'
 bar.hidden=true
}else where.textContent=settings.includes(page)?'企业设置':'商家工作台'
const navAction=(key,name,short,icon)=>action(key,name,icon+'<span>'+name+'</span>'+chev)
nav.innerHTML='<small>工作台</small>'+pages.slice(0,4).map(([n,h,i,l])=>item(n,h,icons[i],l)).join('')+'<small>经营工具</small>'+item('直播与外呼','reach.html',icons[4])+navAction('later','即将上线','预告',more)+'<div class="navEnd">'+item('设置','organization.html#stores',gear)+'</div>'
if(settings.includes(page)){
 nav.querySelector('.navEnd a').setAttribute('aria-current','page')
 const main=root.querySelector('main'),title=main.querySelector('h1')
 main.classList.add('settingsPage')
 const tips=['管理门店信息、负责人和营业状态','管理成员权限，邀请同事或处理加入申请','查看认证状态与提交记录','查看套餐权益、积分余额和使用明细','查询订单、支付状态和账单','管理企业词库与 AI 触达规范','连接电脑并查看设备状态']
 title.insertAdjacentHTML('beforebegin','<div class="settingsLinks" role="navigation" aria-label="企业设置">'+settings.map(([n,url])=>'<a href="'+url+'">'+n+'</a>').join('')+'</div>')
 function sync(){
  const i=path==='organization.html'?Number(main.querySelector('nav button:nth-child(2)').getAttribute('aria-pressed')==='true'):settings.indexOf(page)
  main.querySelectorAll('.settingsLinks a').forEach((a,j)=>j===i?a.setAttribute('aria-current','page'):a.removeAttribute('aria-current'))
  title.innerHTML=settings[i][0]+'<small>'+tips[i]+'</small>'
 }
 sync();window.addEventListener('hashchange',sync)
}
const tip=document.createElement('div')
tip.className='menuHint';tip.hidden=true;tip.setAttribute('aria-hidden','true');document.body.append(tip)
const hideTip=()=>{tip.hidden=true}
nav.querySelectorAll('a,button').forEach(el=>{
 el.removeAttribute('title')
 function show(){
  if(!root.matches('.slim:not(.navOpen)')||el.matches('[aria-expanded=true]'))return
  const r=el.getBoundingClientRect()
  tip.textContent=el.getAttribute('aria-label')
  tip.style.left=r.right+10+'px';tip.style.top=r.top+r.height/2+'px';tip.hidden=false
 }
 el.onpointerenter=show;el.onfocus=show;el.onpointerleave=hideTip;el.onblur=hideTip
})
nav.onscroll=hideTip
document.addEventListener('click',hideTip,true)
document.addEventListener('keydown',e=>{if(e.key==='Escape')hideTip()})
window.addEventListener('resize',hideTip)
const pop=document.createElement('div')
pop.className='shellPop';pop.hidden=true;pop.setAttribute('role','dialog');root.append(pop)
let trigger=null
const compact=matchMedia('(max-width:1080px)'),mobile=matchMedia('(max-width:600px)')
function size(){
 const saved=sessionStorage.getItem('merchantSlim'+compact.matches)
 root.classList.toggle('slim',mobile.matches||(saved===null?compact.matches:saved==='true'))
 root.classList.remove('navOpen')
 if(chat&&innerWidth<1140)root.querySelector('.rail').hidden=true
}
size();compact.onchange=size;mobile.onchange=size
const close=()=>{pop.hidden=true;trigger?.setAttribute('aria-expanded','false');trigger=null}
const links=items=>items.map(([t,url,i])=>'<a href="'+url+'">'+(icons[i]||'')+t+chev+'</a>').join('')
const stores=['总店','滨江店','城西店']
const storeLabel=head.querySelector('[data-shell=store] b')
const savedStore=sessionStorage.getItem('demoStore')
if(stores.includes(savedStore))storeLabel.textContent=savedStore
const check=svg('m4 12 5 5L20 6'),exit=svg('M10 4H4v16h6m-1-8h12m-5-5 5 5-5 5')
const tools=[pages[1],['技能库','digital-team.html#skills',2],['连接器','digital-team.html#connectors',4]]
const groups=[['数字员工与能力',tools],['工作台',[pages[0],pages[2],pages[3],pages[4]]],['企业设置',settings.map(([n,u])=>[n,u,9])]]
const aliases={'数字员工':'专家 agents','技能库':'skills','连接器':'授权 connectors','订阅与账本':'积分 套餐','团队成员':'邀请','订单与账单':'支付'}
let cursor=0
function highlight(index){
 const rows=pop.querySelectorAll('.matches a,.matches button')
 if(!rows.length)return
 cursor=(index+rows.length)%rows.length
 rows.forEach((row,i)=>{row.classList.toggle('chosen',i===cursor);row.id='match-'+i})
 pop.querySelector('input').setAttribute('aria-activedescendant',rows[cursor].id)
 rows[cursor].scrollIntoView({block:'nearest'})
}
function results(){
 const q=pop.querySelector('input').value.trim().toLowerCase()
 const list=pop.querySelector('.matches')
 list.innerHTML=groups.map(([label,items])=>{
 const found=items.filter(([n])=>(n+' '+(aliases[n]||'')).toLowerCase().includes(q))
 return found.length?'<small>'+label+'</small>'+links(found):''
 }).join('')||'<p role="status">没有匹配的功能，试试「技能」或「积分」。</p>'
 list.scrollTop=0
 pop.querySelector('input').removeAttribute('aria-activedescendant')
 highlight(0)
}
function storeMenu(){
 return '<small>云栖装饰 · 仅预览切换效果</small>'+stores.map(t=>action('selectStore',t,shop+t+(t===storeLabel.textContent?check:''))).join('')+'<hr>'+links([settings[0]])
}
const account='<div class="profileHead"><b>李</b><div>李总<small>云栖装饰 · 企业老板</small></div></div><a class="planLink" href="billing.html"><div>轻量获客组<small>剩余积分 <b>11,600</b> 点</small></div>'+chev+'</a>'+action('about','关于灵枢',help+'关于灵枢')+action('logout','退出登录',exit+'退出登录')
function open(btn){
 let k=btn.dataset.shell
 if(k==='about'||k==='logout'){
 pop.innerHTML=k==='about'?'<strong>关于灵枢 AI</strong><p>灵枢 AI 商家工作台 · 设计预览版</p>':'<strong>退出登录？</strong><p>仅返回登录预览，实际账号不会退出。</p><a href="auth.html#login">确认退出预览'+chev+'</a>'
 pop.innerHTML+=action('back','返回账号菜单','返回账号菜单')
 pop.setAttribute('aria-label',btn.getAttribute('aria-label'))
 pop.querySelector('button').focus();return
 }
 if(k==='back'){close();return open(head.querySelector('[data-shell=me]'))}
 if(k==='nav'){
 close()
 root.classList.toggle(mobile.matches?'navOpen':'slim')
 if(!mobile.matches)sessionStorage.setItem('merchantSlim'+compact.matches,root.classList.contains('slim'))
 if(chat&&innerWidth<940&&!root.classList.contains('slim'))root.querySelector('.rail').hidden=true
 return
 }
 if(k==='selectStore'){storeLabel.textContent=btn.getAttribute('aria-label');sessionStorage.setItem('demoStore',storeLabel.textContent);trigger.focus();close();return}
 if(trigger===btn)return close()
 close();trigger=btn;btn.setAttribute('aria-expanded','true')
 const title=btn.getAttribute('aria-label')
 const content={
 find:'<div class="queryLine">'+search+'<input type="search" autocomplete="off" placeholder="搜索员工、技能、连接器或功能页…" aria-label="搜索功能" aria-controls="matchList"><kbd>Esc</kbd></div><div class="matches" id="matchList"></div><div class="keyGuide">↑ ↓ 选择　↵ 打开　Esc 关闭</div>',
 store:storeMenu(),
 later:later.map(([t,desc,i])=>'<div class="coming">'+icons[i]+'<div>'+t+'<small>'+desc+'</small></div></div>').join(''),

 notice:'<div class="quiet">'+bell+'<b>暂无新消息</b><small>待确认的经营操作可在审批中心查看</small></div>'+links([pages[3]]),
 help:'<p>按 Ctrl K 搜索功能，或在总管家里说出经营目标。点击标题旁的历史图标可找回对话。</p>'+links([pages[0]]),
 me:account
 }
 pop.dataset.view=k
 pop.innerHTML=(['me','find'].includes(k)?'':'<strong>'+title+'</strong>')+content[k];pop.setAttribute('aria-label',title)
 pop.hidden=false;pop.classList.toggle('finder',k==='find')
 if(k==='find'){results();pop.querySelector('input').oninput=results}
 const r=btn.getBoundingClientRect(),side=nav.contains(btn)
 pop.style.left=Math.max(8,Math.min(innerWidth-pop.offsetWidth-8,side?r.right+10:k==='find'?innerWidth/2-pop.offsetWidth/2:r.right-pop.offsetWidth))+'px'
 pop.style.top=Math.max(8,Math.min(innerHeight-pop.offsetHeight-8,side?r.top:r.bottom+9))+'px'
 pop.querySelector('input,a,button')?.focus()
}
document.addEventListener('click',e=>{
 let btn=e.target.closest('[data-shell]')
 if(btn)return open(btn)
 if(!pop.contains(e.target)||e.target.closest('a'))close()
 if(!nav.contains(e.target))root.classList.remove('navOpen')
})
document.addEventListener('keydown',e=>{
 if(e.key==='Escape'){trigger?.focus();close();root.classList.remove('navOpen')}
 if(e.isComposing)return
 if(!pop.hidden&&e.target===pop.querySelector('input')){
 if(['ArrowUp','ArrowDown'].includes(e.key)){e.preventDefault();highlight(cursor+(e.key==='ArrowDown'?1:-1))}
 if(e.key==='Enter'){e.preventDefault();pop.querySelector('.matches .chosen')?.click()}
 }
 if((e.ctrlKey||e.metaKey)&&e.key.toLowerCase()==='k'&&!document.querySelector('dialog[open]')){e.preventDefault();open(head.querySelector('[data-shell=find]'))}
})
document.addEventListener('focusin',e=>{if(!pop.hidden&&!pop.contains(e.target)&&!e.target.closest('[data-shell]'))close()})
window.addEventListener('resize',close)
})()
