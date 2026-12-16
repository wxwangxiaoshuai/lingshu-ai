const $=s=>document.querySelector(s)
const article=$('article'),dialog=$('dialog')
const icons=[
'M3 3h7v7H3zM14 3h7v7h-7zM3 14h7v7H3zM14 14h7v7h-7z',
'M3 5h18v14H3zM8 5v14M3 10h18',
'M4 3h16v18H4zM8 8h8M8 12h8M8 16h4',
'M3 4h18v16H3zM3 9h18M3 14h18M10 4v16',
'M4 17h16l-2-3V9a6 6 0 0 0-12 0v5zM10 20q2 2 4 0',
'M3 4h18v13H9l-6 4zM7 9h10M7 13h6',
'M3 7h18v13H3zM12 7V3M8 12v2M16 12v2',
'M14 4h6v16h-6M3 12h13M11 7l5 5-5 5']
const icon=i=>'<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round" stroke-linecap="round" aria-hidden="true"><path d="'+icons[i]+'"/></svg>'
const btn=(s,action,c='')=>'<button type="button" class="'+c+'" onclick="'+action+'">'+s+'</button>'
const row=s=>'<div class="row">'+s+'</div>'
const block=(title,body)=>'<section><h2>'+title+'</h2>'+body+'</section>'
const dot=(s,c)=>'<span class="dot" style="--dot:var(--'+c+')">'+s+'</span>'
const tabs=(names,active,fn)=>'<div class="tabs">'+names.map((name,i)=>'<button aria-pressed="'+(i===active)+'" onclick="'+fn+'('+i+')">'+name+'</button>').join('')+'</div>'
let timer
function notify(s){
 clearTimeout(timer)
 const el=dialog.open?$('#local'):$('#toast')
 el.innerHTML=kitIcon('ok');el.append(document.createTextNode(s))
 timer=setTimeout(()=>el.textContent='',2500)
}
function openBox(title,body){
 dialog.innerHTML='<div class="row"><h2 id="dialogTitle">'+title+'</h2>'+btn('关闭','dialog.close()','link push')+'</div>'+body+'<div role="status" id="local"></div>'
 dialog.showModal()
}
function foundation(){
 const palette=(labels,keys)=>row(keys.split(' ').map((key,i)=>'<div class="swatch"><i style="background:var(--'+key+')"></i>'+labels.split(' ')[i]+'<br><small>'+getComputedStyle(document.documentElement).getPropertyValue('--'+key).toUpperCase()+'</small></div>').join(''))
 return studioPreview()+compareBlue()+block('品牌与交互',palette('科技蓝 主按钮 操作与悬停 按下 选中 点缀','signal brand action pressed selected accent'))+
 block('冷调蓝灰',palette('主文 次文 辅助 分隔 控件边','ink secondary muted line edge'))+
 block('字体与图标','<div class="grid"><div><h1>团队协作</h1><p>20 / 600　页面标题</p><b>内容运营专员</b><p>14 / 600　列表主信息</p></div><div>每周一汇总门店动态<p>13 / 400　正文</p><small>更新于 12 月 16 日　09:30<br>12 / 400　辅助与编号</small></div><div>'+row(icons.map((_,i)=>icon(i)).join(''))+'<p>线性图标 16 px　导航 18 px　描边 1.8 px</p></div></div>')+
 block('间距与层次',row([4,8,12,16,20,24,32].map(n=>'<span class="swatch"><i style="height:12px;width:'+n+'px;background:var(--brand)"></i>'+n+' px</span>').join(''))+'<p>控件圆角 6 px　菜单 8 px　成果 10 px　画布与弹窗 16 px。普通内容不加阴影。</p>')
}
function controls(){
 return taskCard()+'<div class="controlKit">'+block('操作层级',row(btn(labelIcon('plus','新建任务'),'edit()','primary')+btn('查看详情','inspect(0)')+btn('编辑','edit()','link')+btn(labelIcon('trash','删除'),'confirmDelete()','danger')+'<button disabled>不可用</button><button disabled aria-busy="true">保存中…</button>'))+
 block('筛选与选择',row('<input type="search" placeholder="搜索名称" aria-label="搜索名称" oninput="previewFilter(this.value)"><select aria-label="选择门店"><option>全部门店</option><option>滨江店</option></select><label><input type="checkbox" checked> 仅看我的</label><label><input type="checkbox" role="switch" checked> 接收通知</label>')+
 row('<label><input name="access" type="radio" checked> 仅自己</label><label><input name="access" type="radio"> 团队共享</label><span class="tag">内容运营</span>')+'<p id="hint" aria-live="polite"></p>')+
 block('状态与进度',row(dot('运行中','green')+dot('待确认','amber')+dot('已暂停','muted')+dot('执行失败','red')+'<progress aria-label="处理进度" value="65" max="100" style="accent-color:var(--brand)"></progress>65%'))+
 block('菜单与提示',row(menu()))+block('容器',btn('打开居中弹窗','edit()')+'<details><summary>行内展开 · 配送范围</summary>滨江店周边 3 公里内</details>')+'</div>'
}
function previewFilter(v){$('#hint').textContent=v?'当前关键词　'+v:''}
function form(){
 return '<form novalidate onsubmit="save(event)"><div class="field"><label for="task">任务名称 *</label><input required id="task" autocomplete="off" aria-describedby="err" oninput="validate(this)" placeholder="填写任务名称"><small id="err">用于团队识别这项任务</small></div>'+
 '<div class="field"><label for="shop">执行门店</label><select id="shop"><option>滨江店</option><option>全部门店</option></select></div><div class="field"><label for="date">执行日期</label><input id="date" type="date"></div>'+
 '<label for="desc">任务说明</label><textarea id="desc" style="width:100%;margin-top:6px" placeholder="补充目标和注意事项"></textarea><footer>'+btn('取消','cancelForm()')+'<button class="primary">保存</button></footer></form>'
}
function edit(){openBox('新建任务',form())}
function cancelForm(){if(dialog.open)dialog.close();else $('form').reset();if(!dialog.open&&$('#task'))validate($('#task'),true)}
function validate(input,reset=false){
 const invalid=!reset&&!input.value.trim()
 input.setAttribute('aria-invalid',String(invalid))
 $('#err').textContent=invalid?'请填写任务名称':'用于团队识别这项任务'
 $('#err').className=invalid?'danger':''
 return !invalid
}
function save(e){
 e.preventDefault()
 if(!validate($('#task')))return $('#task').focus()
 dialog.close();notify('已保存示例')
}
const data=[
 ['春季上新素材','滨江店',12,0],['门店活动文案','西湖店',11,1],['客户回访清单','滨江店',10,2],
 ['内容选题周报','滨江店',9,0],['新品介绍','西湖店',8,1],['周末活动策划','滨江店',7,2]
]
const state=i=>[dot('已完成','green'),dot('待确认','amber'),dot('运行中','brand')][i%3]
function inspect(i){
 const item=data[i]||data[0]
 openBox(item[0],row(state(item[3])+item[1]+'　·　任务编号 LS-0'+(i+1))+'<details open><summary>执行范围</summary>仅生成草稿，发布前需人工确认。</details>')
}
let filter=0,page=0,storeFilter=''
function listing(){
 filter=page=0;storeFilter=''
 return '<section class="boxkit tableKit"><div class="tableHead"><div id="filter"></div>'+
 row('<span class="searchBox">'+kitIcon('search')+'<input id="query" type="search" placeholder="搜索任务名称或编号" aria-label="搜索任务名称或编号" oninput="page=0;results()"></span>'+
 '<select id="storeSelect" aria-label="按门店筛选" onchange="storeFilter=this.value;page=0;results()"><option value="">全部门店</option><option value="滨江店">滨江店</option><option value="西湖店">西湖店</option></select>'+
 btn('重置','resetList()','link')+btn(labelIcon('plus','新建任务'),'edit()','primary push'))+'</div>'+
 '<div class="tableWrap"><table><thead><tr><th>任务名称</th><th>门店</th><th>素材数</th><th>状态</th><th>操作</th></tr></thead><tbody></tbody></table></div><div id="pager"></div></section>'
}
function resetList(){$('#query').value='';$('#storeSelect').value='';storeFilter='';setFilter(0)}
function setFilter(i){filter=i;page=0;results();$('#filter [aria-pressed=true]')?.focus()}
function results(){
 const q=$('#query').value.trim().toLowerCase()
 const byQuery=data.map((d,i)=>[d,i]).filter(([d,i])=>(!storeFilter||d[1]===storeFilter)&&(!q||d[0].toLowerCase().includes(q)||('ls-0'+(i+1)).includes(q)))
 const counts=[byQuery.length,0,0,0]
 for(const [d] of byQuery)counts[d[3]+1]++
 $('#filter').innerHTML='<div class="tabs">'+['全部','已完成','待确认','运行中'].map((name,i)=>'<button aria-pressed="'+(i===filter)+'" onclick="setFilter('+i+')">'+name+'<span class="tabCount">'+counts[i]+'</span></button>').join('')+'</div>'
 const ids=byQuery.filter(([d])=>!filter||filter===d[3]+1).map(([,i])=>i)
 const pages=Math.max(1,Math.ceil(ids.length/4))
 if(page>=pages)page=pages-1
 $('tbody').innerHTML=ids.slice(page*4,page*4+4).map(i=>'<tr><td><b>'+data[i][0]+'</b><small class="mono">LS-0'+(i+1)+'</small></td><td>'+data[i][1]+'</td><td class="mono">'+data[i][2]+'</td><td>'+state(data[i][3])+'</td><td>'+btn('详情','inspect('+i+')','link')+'</td></tr>').join('')||
 '<tr><td colspan="5"><div class="empty compact"><span class="stateOrb">'+kitIcon('search',22)+'</span><h3>没有匹配结果</h3><p>尝试更换关键词或清空筛选条件。</p>'+btn('清空筛选','resetList()')+'</div></td></tr>'
 $('#pager').innerHTML='<footer class="pagerBar"><span class="pushStart">共 <b class="mono">'+ids.length+'</b> 条</span>'+(ids.length>4?btn(kitIcon('prev',14)+'<span>上一页</span>','page=Math.max(0,page-1);results()').replace('<button',page?'<button':'<button disabled')+'<span class="pageNum mono">'+(page+1)+' / '+pages+'</span>'+btn('<span>下一页</span>'+kitIcon('next',14),'page=Math.min('+(pages-1)+',page+1);results()').replace('<button',page<pages-1?'<button':'<button disabled'):'')+'</footer>'
}
function confirmDelete(){
 openBox('删除草稿？','<p>「春季上新素材」删除后无法恢复，已发布内容不受影响。</p><footer>'+btn('取消','dialog.close()')+btn('确认删除','deleted()','danger')+'</footer>')
}
function deleted(){dialog.close();openBox('草稿已删除','「春季上新素材」的删除操作已完成模拟。')}
function feedback(){
 return '<div id="banner" role="alert"></div><div class="feedbackLayout">'+
 pane('原位反馈与确认','<p class="paneSub">优先原位变更状态，高风险操作才弹窗二次确认。</p><div class="actionGrid">'+
 '<div class="actionCell"><div><b>断网横幅</b><small>顶部原位提示并提供重连入口</small></div>'+btn(labelIcon('wifi','模拟离线'),'offline()')+'</div>'+
 '<div class="actionCell"><div><b>原位切换</b><small>轻操作直接反馈，不打断浏览</small></div>'+btn('收藏','favorite(this)')+'</div>'+
 '<div class="actionCell"><div><b>顶部轻提示</b><small>保存成功 2.5 秒自动消隐</small></div>'+btn(labelIcon('save','保存'),'notifySaved()','primary')+'</div>'+
 '<div class="actionCell"><div><b>危险确认</b><small>说明影响范围，确认按钮写明动作</small></div>'+btn(labelIcon('trash','删除草稿'),'confirmDelete()','danger')+'</div></div>')+
 pane('空状态与恢复',tabs(['首次使用','无结果','加载中','网络失败','无权限'],0,'showState')+'<div id="sample" aria-live="polite"></div>')+'</div>'
}
function favorite(el){const next=el.getAttribute('aria-pressed')!=='true';el.setAttribute('aria-pressed',String(next));el.textContent=next?'已收藏':'收藏';clearTimeout(el.timer);el.timer=setTimeout(()=>el.textContent=next?'取消收藏':'收藏',2500)}
function notifySaved(){notify('已保存')}
function showState(i){
 document.querySelectorAll('.tabs button').forEach((el,j)=>el.setAttribute('aria-pressed',String(i===j)))
 const [glyph,title,copy,action]=[
  ['inbox','暂无任务','创建第一项任务，开始与数字员工协作。','新建任务'],
  ['search','没有匹配结果','尝试更换关键词或清空当前筛选条件。','清空筛选'],
  [],
  ['wifi','无法加载任务','请检查网络连接，重试会保留当前筛选。','重试'],
  ['lock','暂无查看权限','请联系门店管理员开通对应访问权限。']
 ][i]
 $('#sample').innerHTML=i===2?'<div class="skeletonList" aria-label="加载中" aria-busy="true">'+
  '<div class="skeletonRow"><span class="skDot"></span><div class="skLines"><span class="skeleton" style="width:42%"></span><span class="skeleton" style="width:74%"></span></div><span class="skPill"></span></div>'.repeat(3)+'</div>':
  '<div class="empty"><span class="stateOrb'+(i===3?' warn':'')+'">'+kitIcon(glyph,24)+'</span><h3>'+title+'</h3><p>'+copy+'</p>'+(action?btn(action,i?'recover()':'edit()',i===0?'primary':''):'')+'</div>'
}
function recover(){showState(2);setTimeout(()=>{if($('#sample .skeletonList'))$('#sample').innerHTML='<div class="recoveredRow">'+dot('已恢复连接','green')+'<b>'+data[0][0]+'</b><small class="mono">LS-01</small>'+btn('查看详情','inspect(0)','link push')+'</div>'},650)}
function work(){
 return '<section class="boxkit aiDemo"><div class="row"><h2>对话流原位协作预览</h2><small class="push">步骤轨自动折叠 · 成果轻边框 · 分行核对</small></div>'+
 '<div class="aiComposer"><textarea id="goal" aria-label="任务目标" placeholder="输入目标，例如：为滨江店准备春季新品上新文案"></textarea>'+
 '<div class="row composerFoot"><div class="chipRow">'+['春季上新文案','周末门店活动','老客回访清单'].map(s=>'<button type="button" class="chip" onclick="fillGoal(this.textContent)">'+s+'</button>').join('')+'</div>'+
 btn(labelIcon('spark','生成示例'),'generate()','ai push')+'</div></div>'+
 '<div id="output" aria-live="polite"></div></section>'
}
function fillGoal(s){const g=$('#goal');g.value='为滨江店准备「'+s+'」草稿';g.focus()}
function generate(){
 const out=$('#output')
 out.innerHTML='<details class="stepPanel" open><summary>'+dot('正在协作 · 2 个步骤','signal')+'</summary><ol class="time"><li class="done">'+dot('已整理门店资料','green')+'<small class="mono">0.4s</small></li><li class="liveStep">'+dot('正在生成内容草稿','signal')+'<small class="mono">处理中</small></li></ol></details>'
 setTimeout(()=>{
 if(!out.isConnected)return
 out.innerHTML='<details class="stepPanel"><summary>'+dot('协作已完成 · 2 个步骤','green')+'<small class="push">展开回看</small></summary><ol class="time"><li class="done">'+dot('已整理门店资料','green')+'<small class="mono">0.4s</small></li><li class="done">'+dot('已生成内容草稿','green')+'<small class="mono">0.9s</small></li></ol></details>'+
 '<div class="deliverableCard"><div class="row"><span class="tag">可交付成果</span><b id="objective"></b><small class="push">内容运营专员</small></div>'+
 '<p class="draftQuote">示例草稿 · 春日限定新品本周抵达滨江店，到店即享首杯立减，欢迎品尝。</p>'+
 '<dl class="kvList"><div><dt>执行对象</dt><dd>滨江店</dd></div><div><dt>影响范围</dt><dd>仅提交团队审核，暂不对外发布</dd></div></dl>'+
 '<footer>'+btn('暂不提交','decision(false)')+btn('确认提交','decision(true)','primary')+'</footer></div>'
 $('#objective').textContent=$('#goal').value.trim()||data[0][0]
 },900)
}
function decision(ok){$('#output footer').innerHTML=ok?dot('已提交团队审核 · 尚未发布','green'):dot('已保留为本地草稿','muted')}
const views=[
 ['spec','视觉基础',()=>'<div id="palette">'+foundation()+'</div>'],['brand','品标与语义色',branding],
 ['controls','通用控件',controls],['matrix','按钮与输入矩阵',matrix],['forms','表单与校验',formKit],['fields','验证与上传',fields],
 ['table','表格与筛选',listing],['data','数据与展示',displayKit],['feedback','反馈与状态',feedback],['overlay','浮层与通知',extras],
 ['blocks','AI 场景卡片',blocks],['admin','管理端概览',admin],
 ...Object.entries(scenes).map(([id,[name]])=>[id,name,()=>mountScene(id)])]
function render(){
 const key=location.hash.slice(1)||new URLSearchParams(location.search).get('v')
 const [id,name,view]=views.find(v=>v[0]===(key==='login'?'merchant-login':key))||views[0]
 document.body.classList.toggle('scene',!!scenes[id])
 $('nav').innerHTML=views.map(([k,n],i)=>(groups[k]?'<small>'+groups[k]+'</small>':'')+'<a href="#'+k+'" '+(id===k?'aria-current="page"':'')+'>'+(kitNav[k]?kitIcon(kitNav[k],18):icon([0,0,1,1,2,2,3,3,4,4,5,3,5,2,3,1,0,6,6,6,1,2,7][i]))+n+'</a>').join('')
 dismissSignal()
 catalogHeader(id,name)
 article.toggleAttribute('data-kit',!!kitNav[id])
 article.innerHTML=(scenes[id]?'':'<h1 tabindex="-1">'+name+'</h1>')+view()
 if(id==='fields')mountFiles()
 if(id==='overlay')bulletin()
 if(id==='table')results()
 if(id==='feedback')showState(0)
 if(!scenes[id])$('nav [aria-current]').scrollIntoView({block:'nearest',inline:'nearest'})
 window.scrollTo(0,0)
}
window.addEventListener('hashchange',()=>{render();$('h1')?.focus({preventScroll:true})})
render()
function menu(){
 return '<button popovertarget="actions">更多操作　⌄</button><div popover id="actions">'+
 btn('查看详情','closeMenu();inspect(0)','link')+btn('新建任务','closeMenu();edit()','link')+'</div>'+
 '<span class="tip"><button aria-describedby="tip" aria-label="查看保存说明" onclick="toggleTip(this)">保存说明</button><span id="tip" role="tooltip">仅在当前预览中演示，不会提交到服务器。</span></span>'
}
function closeMenu(){$('#actions').hidePopover()}
function toggleTip(el){el.parentElement.classList.remove('hide')}
function offline(){
 $('#banner').innerHTML=row(kitIcon('alert')+'<span>网络已断开，当前填写的内容会保留。</span>'+btn('重新连接','online()','link push'))
}
function online(){$('#banner').textContent='';notify('网络已恢复')}
document.addEventListener('keydown',e=>{if(e.key==='Escape')$('.tip')?.classList.add('hide')})
document.addEventListener('focusout',e=>e.target.closest('.tip')?.classList.remove('hide'))
