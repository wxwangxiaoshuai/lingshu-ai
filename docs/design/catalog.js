const scenes={
 merchant:['AI 工作台','scenes/workbench.html'],
 dashboard:['经营驾驶舱','scenes/dashboard.html'],
 approvals:['审批中心','scenes/approvals.html'],
 knowledge:['知识库','scenes/knowledge.html'],
 skills:['技能库','scenes/digital-team.html#skills'],
 connectors:['连接器','scenes/digital-team.html#connectors'],
 resources:['员工与资源','scenes/digital-team.html'],
 team:['机甲与职业档案','dossier/index.html'],
 org:['团队成员','scenes/organization.html#team'],
 stores:['门店管理','scenes/organization.html#stores'],
 kyb:['企业认证','scenes/verification.html'],
 'merchant-login':['登录与注册','auth/index.html']
}
const groups={spec:'视觉规范',controls:'通用组件',blocks:'场景组件',merchant:'完整场景'}
function toneLink(path){
 const [file,hash]=path.split('#')
 return file+'?look='+document.documentElement.dataset.look+'&tone='+document.documentElement.dataset.tone+(hash?'#'+hash:'')
}
function switchBlue(tone){
 document.documentElement.dataset.tone=tone
 const url=new URL(location.href)
 url.searchParams.set('tone',tone)
 history.replaceState(null,'',url)
 const frame=$('iframe')
 if(frame){
  frame.contentWindow.postMessage({theme:tone},'*')
  $('#full').href=toneLink(scenes[frame.dataset.id][1])
 }
 if($('#palette'))$('#palette').innerHTML=foundation()
}
function mountScene(id){
 const [name,path]=scenes[id],src=toneLink(path)
 return '<iframe data-id="'+id+'" title="'+name+'" src="'+src+'"></iframe>'
}
function catalogHeader(id,name){
 const options=views.map(([k,n])=>'<option value="'+k+'" '+(k===id?'selected':'')+'>'+n+'</option>').join('')
 const title=scenes[id]?'<a href="#spec">组件目录</a><select aria-label="切换样板" onchange="location.hash=this.value">'+options+'</select><a id="full" href="'+toneLink(scenes[id][1])+'" target="_blank" rel="noopener">独立查看 ↗</a>':'<span>设计系统　/　'+name+'</span>'
 $('header').innerHTML=title+'<select class="look" aria-label="组件风格" onchange="switchLook(this.value)"><option value="studio">灵动版</option><option value="base">基础版</option></select><select class="push" aria-label="科技蓝对比" onchange="switchBlue(this.value)"><option value="bright">明亮科技蓝</option><option value="classic">原清透蓝</option></select>'
 $('header .look').value=document.documentElement.dataset.look
 $('header select.push').value=document.documentElement.dataset.tone
}
window.addEventListener('message',e=>{
 const frame=$('iframe')
 if(!frame||e.source!==frame.contentWindow)return
 if(Object.hasOwn(scenes,e.data?.route))location.hash=e.data.route
 const id=e.data?.sync
 if(!Object.hasOwn(scenes,id))return
 frame.dataset.id=id
 frame.title=scenes[id][0]
 history.replaceState(null,'','#'+id)
 catalogHeader(id,frame.title)
})
function mark(size=40){return '<svg aria-hidden="true" width="'+size+'" height="'+size+'"><use href="#logo1"/></svg>'}
const tile=(title,content)=>'<div class="card"><h3>'+title+'</h3>'+content+'</div>'
const grid=(...parts)=>'<div class="grid">'+parts.join('')+'</div>'
const metrics=()=>grid(...[
 ['商家总数','1,286','新增 12 家','green'],
 ['活跃门店','843','较昨日 +8 家','green'],
 ['在线用户','326','实时在线','signal'],
 ['今日会话','4,268','完成率 98%','green']
].map(([s,val,sub,c])=>'<div class="card kpiCard"><div class="row"><h3>'+s+'</h3><span class="kpiDot" style="--dot:var(--'+c+')"></span></div><div class="metric mono">'+val+'</div>'+dot(sub,c)+'</div>'))
function branding(){
 const hues=[
  ['#0073eb','工作台'],['#00847c','门店'],['#bd6600','待办'],['#c63b40','风险'],
  ['#26703c','已完成'],['#137da3','消息'],['#576a80','成员'],['#8b6125','档案']
 ]
 return pane('蓝白飞燕品标','<div class="brandStage"><div class="brandTile"><div class="row">'+mark(16)+mark(24)+mark(32)+mark(48)+'</div><small>16 / 24 / 32 / 48 px 多尺寸清晰识别</small></div>'+
 '<div class="brandTile lockup"><strong>'+mark(36)+'灵枢 AI</strong><small>浅底标准组合</small></div>'+
 '<div class="brandTile night"><strong>'+mark(36)+'灵枢 AI</strong><small>深底反白组合</small></div></div>'+
 '<div class="row" style="margin-top:12px"><small>字体采用 HarmonyOS Sans SC，数字全局等宽。</small>'+btn('关于灵枢','about()','link push')+'</div>')+
 pane('功能图标与语义色','<div class="semanticGrid">'+hues.map(([h,s],i)=>'<div class="semanticItem"><span class="appmark" style="background:'+h+'">'+icon(i)+'</span><div><b>'+s+'</b><small class="mono">'+h.toUpperCase()+'</small></div><span class="tag push" style="background:'+h+'14;color:'+h+'">'+s+'</span></div>').join('')+'</div>')+
 pane('层次与布局','<div class="grid">'+
 '<div class="card"><h3>白色内容区</h3><p>依靠字阶、留白与水平细线分组，不加灰底块与多余阴影。</p></div>'+
 '<div class="card canvasSample"><h3>冷调主画布 · 16 px</h3><p>侧栏 184 px、顶栏 52 px，内容区上下 18 px、左右 20 px。</p></div>'+
 '<div class="card floatSample"><h3>悬浮浮层 · 8 px</h3><p>菜单、通知与居中大弹窗按层级叠加轻投影。</p></div></div>')
}
function about(){openBox('关于灵枢 AI',row(mark(48)+'灵枢 AI　·　设计系统 V4')+'<a href="fonts/LICENSE.txt">查看字体许可</a>')}
function matrix(){
 const variants=['primary','','link','danger','ai']
 return pane('操作矩阵','<div class="tableWrap matrixKit"><table><thead><tr><th>类型</th><th>常规</th><th>悬停</th><th>按下</th><th>禁用</th></tr></thead><tbody>'+
 ['主操作','次操作','文字','危险','AI 入口'].map((s,i)=>'<tr><td><b>'+s+'</b></td>'+['','hover','down','disabled'].map(st=>'<td><button class="'+variants[i]+' '+st+'" '+(st==='disabled'?'disabled':'onclick="'+['notifySaved()','goBackSample()','inspect(0)','confirmDelete()','generateSample(this)'][i]+'"')+'>'+labelIcon(['save','prev','next','trash','spark'][i],['保存','返回','详情','删除','生成示例'][i])+'</button></td>').join('')+'</tr>').join('')+'</tbody></table></div>')+
 pane('尺寸与分组',row('<button style="height:28px;font-size:12px;border-radius:6px" onclick="notifySaved()">小号 28</button>'+btn('中号 32','notifySaved()')+'<button style="height:40px;padding:0 16px;border-radius:8px;font-size:14px" onclick="notifySaved()">大号 40</button>'+btn(labelIcon('plus','新建'),'edit()','primary')+'<div class="segment" role="group" aria-label="时间单位">'+['日','周','月'].map((s,i)=>'<button aria-pressed="'+(i===0)+'" onclick="segment(this)">'+s+'</button>').join('')+'</div>'))+
 pane('输入状态','<div class="grid">'+['默认','聚焦','已填写','错误','禁用','只读'].map((s,i)=>'<label>'+s+'<input class="sampleInput '+(i===1?'focused':'')+'" placeholder="输入名称" '+['','','value="滨江店"','aria-invalid="true"','disabled','readonly value="总店"'][i]+'>'+(i===3?'<small class="danger">请填写名称</small>':'')+'</label>').join('')+'</div>')
}
function segment(el){for(const item of el.parentElement.children)item.setAttribute('aria-pressed',String(el===item))}
function identityFields(){
 return pane('身份与验证','<div class="field"><label for="tel">手机号</label><input id="tel" type="tel" autocomplete="tel" placeholder="请输入手机号"></div>'+
 '<div class="field"><label for="pass">密码</label>'+row('<input id="pass" type="password" autocomplete="current-password">'+btn('显示','reveal(this)','link'))+'</div>'+
 '<div class="field"><label for="otp">验证码</label>'+row('<input id="otp" inputmode="numeric" autocomplete="one-time-code" maxlength="6">'+btn('获取示例码','otpDemo()'))+'</div>')
}
function reveal(el){const p=$('#pass');p.type=p.type==='password'?'text':'password';el.textContent=p.type==='text'?'隐藏':'显示'}
function otpDemo(){$('#otp').value='326817';notify('已填入示例验证码')}
function palette(){
 openBox('搜索功能','<input type="search" aria-label="搜索设计样板" placeholder="搜索组件或场景" id="findView" oninput="matchView(this.value)"><div id="matches"></div>')
 matchView('');$('#findView').focus()
}
function matchView(q){$('#matches').innerHTML=views.filter(v=>v[1].includes(q.trim())).map(([k,n])=>'<a href="#'+k+'" onclick="dialog.close()">'+n+'</a>').join('')||'没有匹配项'}
document.addEventListener('keydown',e=>{if((e.metaKey||e.ctrlKey)&&e.key.toLowerCase()==='k'&&!dialog.open){e.preventDefault();palette()}})
function timeline(){
 const steps=[['已接收目标','green','09:20','done'],['已整理门店资料','green','09:21','done'],['正在生成内容','signal','进行中','liveStep'],['等待人工确认','muted','待执行','']]
 return '<ol class="time">'+steps.map(([s,c,t,cls])=>'<li class="'+cls+'">'+dot(s,c)+'<small class="mono">'+t+'</small></li>').join('')+'</ol>'
}
function blocks(){
 return work()+
 pane('目标、计划与协作',grid(
  '<div class="card aiCard"><div class="row"><h3>本周目标</h3><span class="tag push mono">50%</span></div><p>准备滨江店春季新品上新素材与投放排期</p><div class="meterBar"><i style="width:50%"></i></div><small class="mono">已完成 2 / 4 项</small></div>',
  '<div class="card aiCard"><h3>执行计划</h3>'+timeline()+'</div>',
  '<div class="card aiCard"><div class="row"><h3>协作成员</h3><small class="push">2 位在线</small></div><div class="memberStack"><div class="memberRow"><span class="avatar">文</span><div><b>内容运营专员</b><small>文案与视觉脚本</small></div></div><div class="memberRow"><span class="avatar teal">审</span><div><b>合规审核专员</b><small>广告法与平台校验</small></div></div></div><a class="cardLink" href="#team">查看职业档案 →</a></div>'
 ))+
 pane('成果与审批',grid(
  '<div class="card aiCard deliverableAccent"><div class="row"><span class="tag">内容草稿</span><b class="push mono">V1</b></div><h3 style="margin-top:8px">春季新品 · 门店推广文案</h3><p id="draftText" class="draftQuote">春日限定新品本周抵达滨江店，欢迎到店品尝。</p><div class="row">'+btn('编辑草稿','draftEdit()','link')+btn(labelIcon('pin','固定成果'),'togglePin(this)','push')+'</div></div>',
  '<div class="card aiCard hitlAccent"><div class="row"><span class="tag warnTag">待人工确认</span><small class="push">发布前门禁</small></div><dl class="kvList" style="margin:10px 0"><div><dt>执行对象</dt><dd>滨江店 · 小红书账号</dd></div><div><dt>影响范围</dt><dd>对外发布 1 条图文内容</dd></div></dl><a class="cardLink" href="#approvals">进入审批中心 →</a></div>'
 ))+
 pane('线索、洞察与权限',grid(
  '<div class="card aiCard"><div class="row"><span class="miniGlyph blue">'+kitIcon('user',15)+'</span><h3>待跟进客户</h3><span class="tag push">优先回访</span></div><p>张女士 · 咨询周末到店预约与新品折扣</p><small>来源：企微私信 · 10 分钟前</small></div>',
  '<div class="card aiCard"><div class="row"><span class="miniGlyph teal">'+kitIcon('spark',15)+'</span><h3>内容洞察</h3></div><p>近七日门店咨询集中在营业时间与停车指引。</p><a class="cardLink" href="#knowledge">补充知识库 →</a></div>',
  '<div class="card aiCard"><div class="row"><span class="miniGlyph amber">'+kitIcon('lock',15)+'</span><h3>连接未就绪</h3></div><p>小红书发布连接需要管理员完成授权。</p><div class="row"><a class="cardLink" href="#connectors">查看连接器 →</a><a class="cardLink push" href="#merchant">返回工作台 ↗</a></div></div>'
 ))
}
function togglePin(el){const on=el.getAttribute('aria-pressed')!=='true';el.setAttribute('aria-pressed',String(on));el.innerHTML=labelIcon('pin',on?'已固定':'固定成果')}
function draftEdit(){openBox('编辑草稿','<textarea aria-label="草稿内容" style="width:100%"></textarea><footer>'+btn('保存','draftSave()','primary')+'</footer>');$('dialog textarea').value=$('#draftText').textContent}
function draftSave(){$('#draftText').textContent=$('dialog textarea').value;dialog.close();notifySaved()}
function trend(days=7){
 const base=[28,46,38,60,54,68,82]
 const values=days===7?base:Array.from({length:days},(_,i)=>Math.round(32+i*1.65+Math.sin(i*1.1)*9))
 const pts=values.map((v,i)=>[+(i*580/(days-1)+10).toFixed(1),+(102-Math.min(92,v)).toFixed(1)])
 const line=pts.map(p=>p.join(',')).join(' ')
 const last=pts.at(-1)
 const dots=pts.map((p,i)=>i===pts.length-1?'<circle cx="'+p[0]+'" cy="'+p[1]+'" r="7" fill="var(--signal)" opacity=".16"/><circle cx="'+p[0]+'" cy="'+p[1]+'" r="3.6" fill="white" stroke="var(--signal)" stroke-width="2.2"/>':(days<=10?'<circle cx="'+p[0]+'" cy="'+p[1]+'" r="2.6" fill="white" stroke="var(--signal)" stroke-width="1.6"/>':'')).join('')
 const uid='tg'+days
 return '<svg class="trendSvg" viewBox="0 0 600 116" role="img" aria-label="近期会话趋势，起点 '+values[0]+'，终点 '+values.at(-1)+'">'+
 '<defs><linearGradient id="'+uid+'" x1="0" y1="0" x2="0" y2="1"><stop offset="0%" stop-color="var(--signal)" stop-opacity=".22"/><stop offset="100%" stop-color="var(--signal)" stop-opacity="0"/></linearGradient></defs>'+
 '<path stroke="var(--line)" stroke-dasharray="3 4" d="M10 22H590M10 62H590M10 102H590"/>'+
 '<polygon fill="url(#'+uid+')" points="10,102 '+line+' 590,102"/>'+
 '<polyline vector-effect="non-scaling-stroke" fill="none" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" stroke="var(--signal)" points="'+line+'"/>'+dots+'</svg>'+
 '<div class="row chartAxis"><small>近 '+days+' 天</small><small class="push">今日 · <b class="mono">'+values.at(-1)+'</b></small></div>'
}
function admin(){
 return '<div class="callout adminBar">'+row('<span class="barTitle">待处理事项</span>'+dot('企业认证待审核 3','amber')+dot('连接异常 1','red')+'<a class="push" href="#kyb">前往审核 →</a>')+'</div>'+metrics()+
 '<div class="charts adminCharts">'+
 pane('平台运行趋势','<div class="row" style="margin-bottom:10px"><small id="trendMeta">日均会话 <b class="mono">4,268</b> · 较上周 +12.4%</small><div class="segment push" role="group" aria-label="统计周期"><button aria-pressed="true" onclick="period(7,this)">近 7 天</button><button aria-pressed="false" onclick="period(30,this)">近 30 天</button></div></div><div id="trend">'+trend(7)+'</div>')+
 pane('系统健康','<div class="healthList">'+[['模型网关','18 ms','99.98%'],['任务队列','12 ms','99.99%'],['消息服务','32 ms','99.95%']].map(([s,ms,sla])=>'<div class="healthRow"><div><b>'+s+'</b><small class="mono">可用率 '+sla+'</small></div><span class="push">'+dot('正常','green')+'</span><span class="latency mono">'+ms+'</span></div>').join('')+'</div>')+'</div>'+
 pane('最近加入的商家','<div class="tableWrap"><table><thead><tr><th>商家名称</th><th>行业</th><th>门店</th><th>认证状态</th><th>操作</th></tr></thead><tbody>'+
 [['杭州西湖餐饮','M-1042','餐饮',3,0],['苏州稻香农业','M-1041','农业',2,1],['深圳智造装备','M-1040','制造',1,1]].map(([s,id,ind,st,ok])=>'<tr><td><div class="row" style="gap:10px;flex-wrap:nowrap"><span class="avatar'+(ok?'':' amber')+'">'+s[0]+'</span><div><b>'+s+'</b><small class="mono">'+id+'</small></div></div></td><td><span class="tag">'+ind+'</span></td><td class="mono">'+st+'</td><td>'+dot(ok?'已认证':'待审核',ok?'green':'amber')+'</td><td><a href="#kyb">'+(ok?'查看':'审核')+'</a></td></tr>').join('')+'</tbody></table></div>')
}
function period(n,el){
 if(el)segment(el)
 $('#trend').innerHTML=trend(n)
 const meta=$('#trendMeta')
 if(meta)meta.innerHTML=n===7?'日均会话 <b class="mono">4,268</b> · 较上周 +12.4%':'日均会话 <b class="mono">3,912</b> · 较上月 +18.6%'
}
function displayKit(){
 const bars=[['图文',71],['视频',43],['海报',26]]
 return '<nav class="crumbRow" aria-label="页面位置"><a href="#admin">系统概览</a>'+kitIcon('next',12)+'<span>运行记录</span></nav>'+metrics()+
 pane('图表与指标','<div class="vizGrid">'+
  '<div class="card"><h3>近七日任务趋势</h3>'+trend(7)+'</div>'+
  '<div class="card"><h3>任务分布</h3><div class="donutWrap"><div class="donut" role="img" aria-label="完成 70%，进行中 20%，待确认 10%"></div><div class="donutCenter"><b class="mono">24</b><small>总任务</small></div></div><div class="legendList">'+[['已完成','70%','signal'],['进行中','20%','accent'],['待确认','10%','amber']].map(([l,p,c])=>'<div class="row">'+dot(l,c)+'<b class="push mono">'+p+'</b></div>').join('')+'</div></div>'+
  '<div class="card"><h3>素材产出统计</h3><div class="barList">'+bars.map(([s,v])=>'<div class="barItem"><div class="row"><span>'+s+'</span><b class="push mono">'+v+' 份</b></div><div class="meterBar"><i style="width:'+v+'%"></i></div></div>').join('')+'</div></div></div>')+
 pane('时间线与滚动日志','<div class="grid">'+
  '<div class="card"><h3>执行记录</h3>'+timeline()+'</div>'+
  '<div class="card"><div class="row"><h3>事件详情</h3><small class="push">可滚动回看</small></div><div class="events" tabindex="0" aria-label="任务记录">'+Array.from({length:10},(_,i)=>'<div class="eventLine"><span class="mono">10:'+String(30-i).padStart(2,'0')+'</span><span>已完成第 '+(10-i)+' 批内容校验</span></div>').join('')+'</div></div></div>')+
 pane('代码片段与折叠说明','<div class="codeBar"><code class="mono">status = "completed"</code>'+btn(labelIcon('copy','复制'),'copyCode(this)','link push')+'</div>'+
 '<details><summary>查看状态含义</summary>任务完成后自动收起步骤轨，保留摘要与可交付成果，仍可随时展开回看。</details>')
}
async function copyCode(el){try{await navigator.clipboard.writeText($('code').textContent);el.innerHTML=labelIcon('ok','已复制')}catch{el.textContent='请手动复制'}setTimeout(()=>el.innerHTML=labelIcon('copy','复制'),2500)}
function compareBlue(){
 const names=['明亮科技蓝','原清透蓝']
 return '<div class="compareBlue">'+['bright','classic'].map((t,i)=>{
  const active=document.documentElement.dataset.tone===t
  return '<button class="tone '+t+'" aria-pressed="'+active+'" onclick="selectBlue(this)" data-id="'+t+'">'+
   row('<b>'+names[i]+'</b><small>'+(i?'#006BE6':'#0085FF')+'</small><span class="push">'+(active?'✓ 当前预览':'切换预览')+'</span>')+
   row('<span class="appmark">'+icon(5)+'</span><span class="under">待我审批</span><span class="tag">进行中</span><span class="example push">新建任务</span>')+'</button>'
 }).join('')+'</div>'
}
function selectBlue(el){
 const tone=el.dataset.id
 $('header select.push').value=tone
 switchBlue(tone)
 $('.tone[aria-pressed=true]').focus({preventScroll:true})
}
function switchLook(look){
 document.documentElement.dataset.look=look
 const url=new URL(location.href)
 url.searchParams.set('look',look)
 history.replaceState(null,'',url)
 const frame=$('iframe')
 if(!frame)return
 frame.contentWindow.postMessage({look},'*')
 $('#full').href=toneLink(scenes[frame.dataset.id][1])
}
function studioPreview(){
 const cards=[['knowledge',2,'知识库','文档与切片'],['skills',0,'技能库','能力与工具'],['connectors',7,'连接器','连接与授权'],['approvals',4,'审批中心','核对与确认']]
 return '<div class="atelier"><img src="flight.svg" alt=""><div><small>灵枢 AI　 /　设计系统 V4</small><h1>让数字员工协同工作</h1><p>从一个目标开始，查看协作过程、成果和待确认事项。</p><a href="#merchant">进入 AI 工作台　↗</a></div></div><div class="sceneLinks">'+cards.map(([key,i,name,desc])=>'<a href="#'+key+'"><span class="glyph">'+icon(i)+'</span><span><b>'+name+'</b><small>'+desc+'</small></span></a>').join('')+'</div>'
}
// 同一张任务卡演示控件联动，输入仅通过 textContent 回显。
function taskCard(preview=false){
 const action=preview?'':btn('暂停任务','pauseSample(this)')+btn('查看详情','inspect(0)','primary')
 return '<div class="taskShow"><div class="dial" aria-hidden="true"><b>'+(preview?icon(2):'65<small>%</small>')+'</b></div><div class="taskIntro">'+row('<small>内容运营专员</small><span id="runState">'+(preview?dot('草稿','muted'):dot('正在生成','green'))+'</span>')+
 '<h2 id="runName">'+(preview?'未命名任务':'春季上新素材')+'</h2><p id="runMeta">'+(preview?'滨江店　·　未设日期':'滨江店　·　已生成 13 / 20 份素材')+'</p><p id="runDesc"></p></div>'+row(action)+'</div>'
}
function pauseSample(el){
 const paused=el.textContent==='暂停任务'
 $('#runState').innerHTML=paused?dot('已暂停','amber'):dot('正在生成','green')
 el.textContent=paused?'继续任务':'暂停任务'
 $('.dial').classList.toggle('paused',paused)
}
function updatePreview(){
 if(!$('#runName')||!$('#task'))return
 $('#runName').textContent=$('#task').value.trim()||'未命名任务'
 $('#runMeta').textContent=$('#shop').value+'　·　'+($('#date').value||'未设日期')
 $('#runDesc').textContent=$('#desc').value
}
function formKit(){return '<div class="formKit">'+form()+'<div class="live"><h2>任务预览</h2>'+taskCard(true)+'</div></div>'}
document.addEventListener('input',updatePreview)
document.addEventListener('reset',()=>queueMicrotask(updatePreview))
