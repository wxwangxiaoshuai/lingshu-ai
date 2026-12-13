(()=>{
const mode=new URLSearchParams(location.search).get('feedback')
if(!mode)return
const scenes={freeze:'冻结门店',remove:'删除门店',saved:'保存成功',warn:'提醒',failed:'保存失败',loading:'列表加载中',retry:'局部加载失败',empty:'首次使用',none:'筛选无结果',offline:'网络断开',service:'服务异常',denied:'403 权限不足',missing:'404 页面不存在',expired:'登录失效',plan:'套餐受限',verify:'企业认证引导',comingSoon:'即将上线空态',cashierPage:'独立页收银台',oauthOk:'OAuth 授权成功',oauthFail:'OAuth 授权失败'}
const root=document.querySelector('#day-team'),main=root.querySelector('main'),foot=root.querySelector('footer')
const rows=main.querySelector('#rows'),keys=Object.keys(scenes)
const css=document.createElement('link');css.rel='stylesheet';css.href='feedback.css';document.head.append(css)
const route=k=>(k==='empty'?'knowledge':'organization')+'.html?feedback='+k+(k==='none'?'#team':'')
const controls=document.createElement('div')
controls.className='fbReview'
controls.innerHTML='<span>状态预览 · 仅演示</span><select aria-label="反馈场景"></select><button type="button">下一场景 →</button>'
foot.hidden=true;root.append(controls)
const picker=controls.querySelector('select')
keys.forEach(k=>picker.add(new Option(scenes[k],k)))
picker.value=mode;picker.onchange=()=>location.assign(route(picker.value))
controls.querySelector('button').onclick=()=>location.assign(route(keys[(keys.indexOf(mode)+1)%keys.length]))
const glyphs={
 saved:'M5 12l5 5L20 6',warn:'M12 7v6m0 4v.2M12 2L1 21h22z',failed:'M5 5l14 14M5 19L19 5',
 freeze:'M12 2v20M3 7l18 10M3 17L21 7M9 4l3 3 3-3M9 20l3-3 3 3M4 11l4-1-1-4M17 18l-1-4 4-1M17 6l-1 4 4 1M4 13l4 1-1 4',
 remove:'M3 6h18M9 6V3h6v3M6 6l1 15h10l1-15M10 10v7m4-7v7',
 empty:'M3 5q4-2 9 1 5-3 9-1v15q-4-2-9 1-5-3-9-1zM12 6v15M6 9l3 1M6 13l3 1',
 none:'M17 10a7 7 0 1 1-14 0 7 7 0 1 1 14 0M15 15l6 6M7 10h6',
 offline:'M2 2l20 20M3 9q3-3 5-3M10 5q7-1 12 4M6 13q3-3 6-2m3 0 3 2M9 17q3-2 6 0M12 21v.1',
 denied:'M5 10h14v11H5zM8 10V7a4 4 0 1 1 8 0v3M12 14v3',
 missing:'M3 6l6-3 6 3 6-3v15l-6 3-6-3-6 3zM9 3v15M15 6v15',
 expired:'M22 12a10 10 0 1 1-20 0 10 10 0 1 1 20 0M12 6v6l4 3',
 plan:'M3 7l5 4 4-8 4 8 5-4-2 11H5zM6 21h12',
 verify:'M12 2l9 4v6q0 6-9 10-9-4-9-10V6zM8 12l3 3 5-6',
 comingSoon:'M12 3l2.2 5.4L20 10.6l-5.8 2.2L12 18.2l-2.2-5.4L4 10.6l5.8-2.2Z',
 oauthOk:'M20 6L9 17l-5-5',
 oauthFail:'M12 8v5m0 4v.1M12 2a10 10 0 1 0 0 20 10 10 0 0 0 0-20Z'
}
function icon(key){return '<svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="'+(glyphs[key]||glyphs.offline)+'"/></svg>'}
function button(name,fn,tone=''){
 const b=document.createElement('button');b.type='button';b.textContent=name;b.className=tone;b.onclick=fn;return b
}
function block(className,kind,target){
 const el=document.createElement('div');el.className='fb '+className;el.dataset.kind=kind;target.append(el);return el
}
const go=url=>()=>location.assign(url)
const home=go('workbench.html')
function toast(kind,msg){
 document.querySelector('.fbToast')?.remove()
 const el=block('fbToast',kind,document.body)
 el.setAttribute('role',kind==='failed'?'alert':'status')
 el.innerHTML=icon(kind)+'<span>'+msg+'</span>'
 const x=button('×',()=>el.remove());x.setAttribute('aria-label','关闭提示');el.append(x)
 if(kind!=='failed')setTimeout(()=>el.remove(),4500)
}
function confirmAction(){
 const del=mode==='remove',d=document.createElement('dialog')
 d.className='fbDialog';d.setAttribute('aria-labelledby','fbTitle');document.body.append(d)
 const el=block('fbConfirm',mode,d)
 el.innerHTML=icon(mode)+'<div><h2 id="fbTitle">'+(del?'删除临平店？':'冻结滨江店？')+'</h2><p>'+(del?'删除后无法恢复。删除前会检查关联成员，企业至少需保留一家营业中门店。':'门店将暂停营业，关联的 <b>3 名成员</b> 会立即下线，冻结期间无法登录。')+'</p></div>'
 const actions=block('fbActions',mode,d)
 actions.append(button('取消',()=>d.close()),button(del?'确认删除':'确认冻结',()=>{d.close();toast('saved','演示完成，门店数据未更改')},del?'danger':'primaryAction'))
 d.showModal()
}
function skeleton(){
 rows.innerHTML=Array.from({length:4},()=>'<div class="fbSkeleton" aria-hidden="true"><i></i><i></i><i></i><i></i></div>').join('')
 rows.setAttribute('aria-label','正在加载门店');rows.setAttribute('aria-busy','true')
 main.querySelector('#count').textContent='正在加载门店…'
}
function restore(){
 skeleton()
 setTimeout(()=>{rows.removeAttribute('aria-busy');list();toast('saved','门店列表已恢复')},850)
}
function message(target,title,desc,action,fn,secondary,fn2){
 target.replaceChildren()
 const el=block('fbMessage',mode,target)
 el.innerHTML='<div class="fbArt">'+icon(mode)+'</div><h2>'+title+'</h2><p>'+desc+'</p>'
 const actions=block('fbActions',mode,el)
 actions.append(button(action,fn,'primaryAction'))
 if(secondary)actions.append(button(secondary,fn2))
}
const pages={
 denied:['你暂时没有访问权限','当前角色为门店运营，访问该页面需要额外权限。','如何开通',()=>toast('warn','请联系企业主理人或平台管理员开通权限'),'返回总管家',home],
 missing:['找不到这个页面','链接可能已失效，或页面已移至其他位置。','返回总管家',home,'返回上一页',()=>{if(document.referrer.startsWith(location.origin+'/')&&history.length>1)history.back();else home()}],
 service:['暂时无法连接服务','登录状态已保留，请稍后重试。','重试',go('organization.html#stores'),'去登录',go('auth.html')],
 expired:['登录已失效','请重新登录后继续使用工作台。','重新登录',go('auth.html')],
 plan:['当前套餐未包含此功能','你可以查看各套餐的能力和用量，选择适合团队的方案。','查看套餐方案',go('billing.html'),'返回总管家',home],
 verify:['先完成企业认证','开通 AI 外呼前，需要完成企业实名认证。','前往企业认证',go('verification.html'),'返回总管家',home],
 comingSoon:['经营驾驶舱即将上线','查看 AI 经营简报、核心增长指标与单点执行建议。核心能力正在接入中，可先前往 AI 经营总管家制定策略并协同推进任务。','返回 AI 经营总管家',home],
 oauthOk:['连接器授权成功','已完成「企业微信」OAuth 2.1 授权并安全加密保存凭证，正在为你返回连接器列表。','立即返回连接器',go('digital-team.html#connectors'),'返回总管家',home],
 oauthFail:['连接器授权未完成','授权过程已取消或状态码已过期（state mismatch）。已保留原配置，可返回重试。','重新发起授权',go('digital-team.html?link=mail#connectors'),'返回连接器',go('digital-team.html#connectors')]
}
if(pages[mode]){
 main.classList.remove('settingsPage');const view=document.createElement('div');main.replaceChildren(view);view.className='fbPage';message(view,...pages[mode])
 if(mode==='comingSoon'){
  const caps=document.createElement('div');caps.className='fbCaps'
  caps.innerHTML=['AI 每日经营简报','多渠道转化漏斗','异常指标预警','单点优化建议'].map(t=>'<span>'+t+'</span>').join('')
  view.querySelector('.fbActions').before(caps)
 }
 if(mode==='oauthOk')view.querySelector('.fbArt').dataset.tone='ok'
 if(mode==='oauthFail')view.querySelector('.fbArt').dataset.tone='err'
}
if(mode==='cashierPage'){
 main.classList.remove('settingsPage')
 const view=document.createElement('div');view.className='fbPage';main.replaceChildren(view)
 const wrap=block('fbMessage','cashierPage',view)
 wrap.innerHTML='<div class="fbCard"><div class="fbCardHead"><b>灵枢收银台</b><span>剩余 28:42</span></div><div style="font-size:13px;color:#556b84">全能增长小队 · 按年订阅（首年 8 折赠 1 月）</div><div class="fbAmount">¥5,750.00</div><div class="fbQr" role="img" aria-label="微信支付示例二维码"></div><div class="fbMeta"><div><span>订单编号</span><b>LS20261213105200918274</b></div><div><span>支付渠道</span><b>微信支付（扫码即刻开通）</b></div><div><span>归属企业</span><b>云栖装饰有限公司</b></div></div><div class="fbActions"><button type="button" id="backOrd">← 返回订单与账单</button><button type="button" class="primaryAction" id="chkPay">我已完成支付，刷新状态</button></div></div>'
 wrap.querySelector('#backOrd').onclick=go('orders.html')
 wrap.querySelector('#chkPay').onclick=()=>toast('saved','示例：已核验支付结果，权益已即时发放')
}
if(['freeze','remove'].includes(mode))confirmAction()
if(mode==='saved')toast('saved','门店信息已保存')
if(mode==='warn')toast('warn','网络不稳定，保存前请检查连接')
if(mode==='failed')toast('failed','保存失败，请稍后重试')
if(mode==='loading')skeleton()
if(mode==='retry'){
 main.querySelector('#count').textContent='门店列表'
 message(rows,'门店列表加载失败','暂时无法获取门店信息，请重新加载。','重新加载',restore)
}
if(mode==='empty'){
 const add=main.querySelector('#new');add.hidden=true
 message(main.querySelector('#shelf'),'把第一份资料交给数字员工','新建知识库，导入产品手册、服务流程或常见问题。','新建知识库',()=>add.click())
}
if(mode==='none'){
 const field=main.querySelector('.tools input');field.value='江南区'
 message(rows,'没有找到匹配的成员','试试其他姓名，或清空搜索条件。','清空搜索',()=>{field.value='';list();field.focus()})
}
if(mode==='offline'){
 const el=block('fbBanner','offline',main);main.prepend(el)
 el.innerHTML=icon('offline')+'<span>网络已断开，当前显示上次加载的数据。</span>'
 el.append(button('重新连接',()=>{el.remove();restore()}))
}
})()
