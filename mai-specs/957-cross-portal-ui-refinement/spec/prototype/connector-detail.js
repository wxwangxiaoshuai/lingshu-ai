function connectorDetail({q,sheet,make,icon,action,field,result,preview,drawSymbols,paint,refresh}){
return function detail(item){
 const [glyph,name,desc,state,scope,h]=item
 const personal=scope==='仅我可用',manage=personal||!q('.readonly').checked
 const key=name==='预约系统'||name==='客户系统',linked=state==='已连接'
 const [body,foot]=sheet(name)
 preview.classList.add('access')
 const tools={'客户系统':['查询客户档案','查看跟进记录'],'共享资料库':['搜索资料','读取文档'],'个人日历':['查看日程','查询空闲时段'],'门店报表':['查询门店指标','查看预约统计'],'个人邮箱':['搜索往来邮件','读取邮件正文'],'预约系统':['查询预约','查看可预约时段']}[name]
 const note=body.querySelector('.sample');note.setAttribute('role','status')
 const show=t=>{note.textContent=t}
 function change(connected){
  item[3]=connected?'已连接':'未连接'
  refresh()
  detail(item)
  preview.querySelector(".foot button").focus()
  result(preview,connected?'演示已连接，未保存真实凭证。':'连接已断开，可随时重新授权。')
 }
 const intro=make('div','authHero'),logo=make('span','stamp'),text=make('div')
 logo.style.setProperty('--h',h);logo.append(icon(glyph))
 text.append(make('b','',scope+' · '+state),make('p','',desc))
 intro.append(logo,text);body.prepend(intro)
 show(!manage?'团队连接由老板或店长管理，你可以查看可用能力。':personal?'个人账号授权仅你本人可用。':'团队共享授权，数字员工可在权限范围内调用。')
 body.append(make('h4','','凭证与授权'))
 const box=make('div','authArea');body.append(box)
 if(!manage)box.append(make('p','','你没有更改团队凭证的权限。'))
 else if(key){
  const input=field(box,'接口密钥',linked?'•••••••• 83F2':'')
  input.readOnly=true;input.placeholder='预览仅使用示例密钥'
  action(box,'填入示例密钥','secondary',()=>{input.value='•••••••• 91A6';save.disabled=false})
  const save=action(box,'保存凭证','create',()=>change(true));save.disabled=true
 }else{
  const demo=make('select');demo.setAttribute('aria-label','授权演示结果')
  ;['授权成功','用户取消','验证失败','弹窗被拦截'].forEach(t=>demo.add(new Option(t)))
  const l=make('label','','模拟结果 ');l.append(demo);box.append(l)
  action(box,linked?'重新授权':'一键授权','create',()=>callback(demo.selectedIndex))
 }
 if(linked&&manage)action(box,key?'断开凭证':'断开授权','disconnect',()=>{
  box.replaceChildren(make('b','','确认断开「'+name+'」？'),make('p','','数字员工将暂时无法调用受保护的能力。'))
  action(box,'取消','',()=>detail(item)).focus()
  action(box,'确认断开','disconnect',()=>change(false))
 })
 const bar=make('div','line');body.append(bar)
 bar.append(make('b','',linked?'可用工具 · 2':'授权后可用'))
 if(linked){
  if(manage)action(bar,'同步工具','secondary',()=>show('模拟同步完成 · 2 个工具'))
  action(bar,'测试连通','secondary',()=>show('模拟连通正常 · 128 ms'))
 }
 for(const tool of tools){
  const r=make('div','line toolLine');r.append(tool,make('small','','只读查询'));body.append(r)
  if(!linked)continue
  if(manage){
   const select=make('select');select.setAttribute('aria-label',tool+'确认级别')
   ;['自动执行','执行前需确认'].forEach(t=>select.add(new Option(t)))
   select.onchange=()=>show('演示策略已更新');r.append(select)
  }
  const toggle=make('input');toggle.type='checkbox';toggle.checked=true;toggle.disabled=!manage
  toggle.setAttribute('aria-label','启用'+tool);r.append(toggle)
 }
 if(linked&&manage){
  const log=make('details');log.append(make('summary','','最近调用审计记录'),make('p','','暂无调用记录。'));body.append(log)
 }
 foot.prepend(make('small','','仅演示 · 不访问外部服务'))
 drawSymbols()
 function callback(index){
  if(index===3){show('浏览器已拦截授权窗口，请允许弹窗后重试。');return}
  preview.classList.add('callback')
  body.replaceChildren();foot.replaceChildren()
  const art=make('div','authBridge'),bot=make('canvas')
  paint(bot,0);art.append(bot,make('i'),logo);body.append(art,make('h2','','正在完成授权验证…'),make('p','','正在同步授权状态 · 仅演示'))
  preview.focus()
  setTimeout(()=>{
   if(!preview.open||!body.isConnected)return
   body.querySelector('h2').textContent=['授权已完成','已取消本次授权','授权验证未通过'][index]
   body.querySelector('p').textContent=['即将自动返回连接器详情。','未保存任何凭证，可以稍后再试。','授权链接已失效，请返回连接器重新授权。'][index]
   const back=()=>index?detail(item):change(true)
   action(foot,index?'返回连接器':'立即返回','create',back).focus()
   if(!index)setTimeout(()=>{if(preview.open&&body.isConnected)back()},1500)
  },750)
 }
}
}
