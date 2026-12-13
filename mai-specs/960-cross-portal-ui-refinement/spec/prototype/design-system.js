const $=s=>document.querySelector(s),main=$('main')
const sections={system:'设计基础',controls:'基础控件',chat:'对话与 A2UI',feedback:'状态反馈',merchant:'商家端',admin:'管理端',index:'实施对照'}
const links=(base,string)=>string.split(' ').map(pair=>{const [id,label]=pair.split(':');return [label,base+id]})
const groups={
 chat:['对话与 A2UI','在总管家里检查用户气泡、Markdown、执行步骤和决策后的原位反馈。','WorkbenchMessageStream AiChatComposer A2UISurfaceRenderer',[
 ...links('workbench.html?chat&gallery#','hire:临时雇佣 credit:积分不足 connect:连接授权 timeout:授权超时 steps:多员工协作 handoff:线索交接 preview:内容预览 rewrite:合规改写 approve:发布确认 compare:数据对比 brief:补充资料'),
 ...links('workbench.html?chat#','report:经营复盘 turns:多轮追问 long:长消息与附件 stream:流式回复 code:代码与链接 error:中断恢复 editor:自定义Markdown')]],
 feedback:['状态反馈','轻量反馈用短提示，局部异常在原位置恢复，高风险操作先说明影响。','AppToaster AlertDialog PageSkeleton EmptyState ErrorPage ComingSoonState',[
 ['首次使用','knowledge.html?feedback=empty'],['筛选无结果','organization.html?feedback=none#team'],
 ...links('organization.html?feedback=','loading:骨架屏 retry:局部重试 offline:断网提示 freeze:冻结门店 remove:删除门店 saved:成功提示 warn:警告提示 failed:失败提示 service:服务不可用 denied:403无权限 missing:404不存在 expired:登录失效 plan:套餐限制 verify:认证引导 comingSoon:即将上线空态 cashierPage:独立页收银台 oauthOk:OAuth授权成功 oauthFail:OAuth授权失败')]],
 merchant:['商家端','常用操作靠近内容，设置点击直达。对话操作保持在消息流内。','AppShell CommandPalette WorkbenchLayout CashierChannelSelector',[
 ['总管家','workbench.html'],['数字员工','digital-team.html'],['技能库','digital-team.html#skills'],['连接器','digital-team.html#connectors'],['授权详情','digital-team.html?link=mail#connectors'],['知识库','knowledge.html'],['分片与导入','knowledge.html#imports'],['审批中心','approvals.html'],['直播与外呼','reach.html'],['门店管理','organization.html#stores'],['团队成员','organization.html#team'],['企业认证','verification.html'],['订阅与账本','billing.html'],['套餐续费','billing.html#renew'],['积分加油包','billing.html#pack'],['订单与账单','orders.html'],['收银台','orders.html#methods'],['合规与词库','compliance.html'],['桌面执行端','desktop.html'],['登录注册','auth.html']]],
 admin:['管理端','核对高密度表格、审核比对、交易流水、双账本与异常操作。数据为评审示例。','AppShell DataTable LightTable Modal Drawer',[
 ...links('admin.html#','home:系统概览 tenants:租户管理 tenants/0/detail:租户双账本详情 tenants/0/calibrate:全局账务校准 kyb:企业认证 kyb/0/0:审核详情 billing:商品目录 billing/1:计价规则 billing/1/diff:版本结构化Diff billing/2:周期守护任务 orders:订单与退款 orders/0/detail:按流水退款 kb:官方知识库 kb/1:跨租户运维 connectors:官方连接器 connectors/0/sandbox:结构化表单沙箱 connectors/1:平台技能 jobs:任务与队列 jobs/1:定时任务 jobs/2:死信队列 compliance:三层词库双栏 compliance/1:白名单巡检 compliance/2:改写进化对照审批 soon/%E5%AE%A1%E8%AE%A1%E6%97%A5%E5%BF%97:即将上线空态'),['模型网关','gateway.html'],['管理员登录','admin-login.html'],['登录401失效态','admin-login.html#kicked'],['运营页总览画廊','admin-ops-gallery.html']]]
}
const tags=names=>'<div class="tagbar">'+names.split(' ').map(n=>'<code>'+n+'</code>').join('')+'</div>'
const panel=(title,body,wide=false)=>'<section class="'+(wide?'wide':'')+'"><h2>'+title+'</h2>'+body+'</section>'
const token=n=>getComputedStyle(document.documentElement).getPropertyValue('--'+n).trim()
const demo=(t,c='',attr='')=>'<button type="button" class="'+c+'" '+attr+'>'+t+'</button>'
let timer
function notify(t){clearTimeout(timer);$('#toast').hidden=false;$('#toast').textContent=t;timer=setTimeout(()=>$('#toast').hidden=true,2200)}
function foundation(){
 const swatches=['brand:品牌蓝','brand-action:按下','accent:AI 青绿','content:正文','content-muted:辅助文字','outline:边框','surface:内容面','surface-selected:选中底色','success:成功','warning:警告','danger:错误','danger-solid:危险操作']
 const colors=swatches.map(s=>{
 const [id,t]=s.split(':'),key='color-'+id,v=token(key)
 return demo('<i style="background:'+v+'"></i>'+t+'<small>'+v.toUpperCase()+'</small>','','data-copy="--'+key+'" title="复制 --'+key+'"')
 }).join('')
 const type=['heading:经营总管家','section:本周到店表现','body:滨江店新增 24 次到店','label:更新于 10:30','metric:11,600'].map(s=>{
 const [k,t]=s.split(':'),v=token('text-'+k)
 return '<div class="sampleRow"><strong style="font-size:'+v+';font-weight:'+(['body','label'].includes(k)?400:600)+'">'+t+'</strong><code>'+k+' · '+v+'</code></div>'
 }).join('')
 const radius=['xs','sm','md','lg','xl'].map(k=>'<span style="border-radius:var(--radius-'+k+')">'+token('radius-'+k)+'</span>').join('')
 const spacing=[4,8,12,16,24,32].map(n=>'<div><i class="space" style="width:'+n+'px"></i><small>'+n+'</small></div>').join('')
 const motion=['transition-duration-fast','default-transition-duration','transition-duration-slow'].map((k,i)=>'<div class="sampleRow"><span>'+['悬停反馈','状态切换','容器过渡'][i]+'</span><div class="motion" style="flex:1;--speed:var(--'+k+')"><i></i></div><code>'+token(k)+'</code></div>').join('')
 main.innerHTML='<div class="hero"><div><h1>双端设计系统</h1><p>商家工作台与管理控制台，共用一套组件和交互规则。</p><div class="bar"><a class="jump mainBtn" href="#controls">体验控件</a><a class="jump" href="#chat">查看 A2UI →</a></div></div><div class="art"><canvas></canvas><canvas></canvas><canvas></canvas></div></div>'+
 '<div class="grid">'+panel('语义色彩','<p>点击色块复制变量名。蓝色用于主操作，蓝绿渐变用于 AI 入口，状态同时保留文字。</p><div class="colors">'+colors+'</div>'+tags('packages/ui/src/tokens.css v4'),true)+
 panel('字阶与数字','<p>中文优先 HarmonyOS Sans SC，数字与拉丁字母优先 Inter。未安装时使用系统字体。</p>'+type)+
 panel('圆角与间距','<p>按钮和输入框用小圆角，内容容器和弹窗逐级放大。</p><div class="radii">'+radius+'</div><h3>布局间距建议 · px</h3><div class="samples">'+spacing+'</div><div class="sampleRow"><span>控件高度</span><code>28 / 32 / 40 px</code></div><small>行内操作 28，常规操作 32，登录与独立表单 40。</small>')+
 panel('动效时长','<p>仅在状态变化时播放，跟随系统减少动态效果设置。</p>'+motion+demo('播放对比','textBtn','id="motion"'))+
 panel('容器层次','<div class="samples">'+['xs','card','overlay'].map((n,i)=>'<div style="padding:18px;border-radius:12px;box-shadow:var(--shadow-'+n+')">'+['轻浮层','内容卡片','对话框'][i]+'</div>').join('')+'</div><p style="margin-top:26px">常规列表用分隔线。高风险确认居中展示，工作台对话内的决策原位完成。</p>')+'</div>'
 main.querySelectorAll('canvas').forEach((el,i)=>teamArt.paint(el,[1,0,2][i]))
 $('#motion').onclick=e=>e.target.parentElement.classList.toggle('run')
}
function controls(){
 const row=html=>'<div class="samples">'+html+'</div>'
 const sw=(t,on)=>'<div class="bar">'+demo('','switch','role="switch" aria-label="'+t+'" aria-checked="'+on+'"')+t+'</div>'
 main.innerHTML='<h1>基础控件</h1><p>交互样稿，按共享组件的尺寸和语义配色绘制。可以直接点击、输入和切换状态。</p><div class="grid">'+
 panel('操作按钮',row(demo('保存修改','mainBtn','id="save"')+demo('取消')+demo('查看详情','textBtn')+demo('删除','danger','id="delete"')+demo('✦ 交给总管家','ai','id="ask"')+demo('暂不可用','','disabled'))+row(demo('小号 · 28','sm')+demo('常规 · 32')+demo('大号 · 40','lg'))+row(tags('Button ButtonGroup AlertDialog')),true)+
 panel('表单与校验','<form class="grid" novalidate><label>门店名称<input required placeholder="请输入门店名称"><small class="err" role="alert"></small></label><label>角色<select><option>店长</option><option>门店运营</option></select></label><label>联系方式<input value="138 **** 0026" disabled></label><label>生效日期<input type="date" value="2026-12-13"></label><div class="bar wide"><button class="mainBtn">校验表单</button><button type="reset">重置</button></div></form>'+row(tags('FormField TextInput SelectInput DatePicker')))+
 panel('选择与切换',row(sw('自动同步',true)+sw('接收提醒',false))+row('<label class="bar"><input type="checkbox" checked>同步工具</label><label class="bar"><input type="checkbox">同步资料</label>')+row('<label class="bar"><input type="radio" name="scope" checked>仅我可用</label><label class="bar"><input type="radio" name="scope">团队共享</label>')+row(tags('Switch Checkbox RadioGroup')))+
 panel('状态与反馈',row(['success:已完成','warning:待复审','danger:执行失败','brand:处理中'].map(s=>{const [k,t]=s.split(':');return '<span class="status" style="background:var(--color-'+k+'-subtle);color:var(--color-'+(k==='brand'?'brand-action':k)+')">'+t+'</span>'}).join(''))+row('<a href="#feedback">查看 16 种场景 →</a>')+row(tags('StatusBadge Tag AppToaster')))+
 panel('导航与浮层',row('<a class="jump" href="#merchant">商家端导航</a><a class="jump" href="#admin">管理端列表</a><a class="jump" href="#merchant/14">套餐弹窗</a>')+row(tags('AppShell Tabs CommandPalette Modal Drawer')))+'</div>'
 const form=$('form.grid'),input=form.querySelector('input')
 function validate(error){input.setAttribute('aria-invalid',error);$('.err').textContent=error?'请填写门店名称':''}
 form.onsubmit=e=>{e.preventDefault();validate(!input.value.trim());if(!input.value.trim())input.focus();else notify('校验通过 · 未提交数据')}
 input.oninput=form.onreset=()=>validate(false)
 $('#delete').onclick=()=>$('dialog').showModal()
 $('#save').onclick=e=>{const b=e.target;b.disabled=true;b.textContent='保存中…';setTimeout(()=>{b.disabled=false;b.textContent='保存修改';notify('演示完成 · 未保存数据')},800)}
 $('#ask').onclick=()=>location.hash='chat'
 main.querySelectorAll('button:not([id],[role],[type=reset],[type=submit])').forEach(b=>{if(!b.closest('form'))b.onclick=()=>notify('按钮示例 · '+b.textContent)})
}
function stage(k,n){
 const [title,desc,components,pages]=groups[k]
 const i=pages[n]?n:0
 main.innerHTML='<div class="line"><h1>'+title+'</h1>'+tags(components)+'</div><p>'+desc+'</p><div class="tools"><select aria-label="选择演示场景">'+pages.map(([label],j)=>'<option value="'+j+'">'+(j+1)+' / '+pages.length+'　'+label+'</option>').join('')+'</select>'+demo('上一页','','id="prev"')+demo('下一页','','id="next"')+'<select aria-label="预览宽度" id="width"><option value="0">自适应</option><option value="390">手机 · 390</option><option value="768">平板 · 768</option><option value="1280">桌面 · 1280</option></select>'+demo('重载','','id="reload"')+'<a target="_blank" rel="noopener" href="'+pages[i][1]+'">单独打开 ↗</a></div><div class="viewport"><iframe title="'+pages[i][0]+'"></iframe></div><footer>原型联动 · 所有数据和操作仅供演示。固定宽度超出可用空间时可以横向滚动。</footer>'
 const pick=$('.tools select'),frame=$('iframe'),size=$('#width')
 const go=j=>location.hash=k+'/'+(j+pages.length)%pages.length
 pick.value=i;pick.onchange=()=>go(Number(pick.value))
 $('#prev').onclick=()=>go(i-1);$('#next').onclick=()=>go(i+1)
 size.value=sessionStorage.getItem('gallery-width')||'0'
 size.onchange=()=>{sessionStorage.setItem('gallery-width',size.value);frame.style.width=+size.value?size.value+'px':'100%'}
 size.onchange()
 $('#reload').onclick=()=>{frame.src=pages[i][1]}
 frame.src=pages[i][1]
}
function directory(){
 const rows=[
 ['双端框架','AppShell Topbar CommandPalette','对齐侧栏折叠、悬停名称与设置直达','merchant'],
 ['业务列表','LightTable DataTable Pagination','统一窄屏次要字段、筛选与行内操作','admin'],
 ['Agent 对话','WorkbenchUserBubble AiRobotAvatar AiChatComposer AiMarkdown','抽出独立 Agent 可复用的会话外观','chat/11'],
 ['业务决策','A2UISurfaceRenderer LiquidSurfaceFrame HitlApprovalCard','对齐八类业务卡与五类动作，锁定决策结果','chat/8'],
 ['反馈与空态','PageSkeleton EmptyState ErrorPage AlertDialog','统一插图、重试位置、确认层级','feedback'],
 ['支付与订阅','CashierChannelSelector CashierQrStage Modal','保留多渠道扩展，套餐与加油包用大弹窗','merchant/16'],
 ['认证与风控','FormField Textarea InlineCallout','对照证照，突出驳回原因与影响范围','admin/2']
 ]
 main.innerHTML='<h1>实施对照</h1><p>组件名来自 packages/ui/src/index.tsx 的导出快照。下表列的是复用起点和待对齐设计，尚未验证生产组件逐项一致。</p><div class="grid">'+panel('页面与组件映射','<table><thead><tr><th>场景</th><th>现有导出</th><th>实施时对齐</th></tr></thead><tbody>'+rows.map(([n,c,t,k])=>'<tr><td><a href="#'+k+'">'+n+' ↗</a></td><td>'+tags(c)+'</td><td>'+t+'</td></tr>').join('')+'</tbody></table>',true)+
 panel('共享组件索引','<p>按英文名称或源码模块检索，点击复制组件名。路径相对于 packages/ui/src。</p><div class="tools"><input type="search" placeholder="例如 Button、ai/、shell" aria-label="搜索组件"><small id="count"></small></div><div class="directory"></div>',true)+'</div>'
 const input=$('main input')
 input.oninput=()=>{
 const q=input.value.toLowerCase().trim()
 const items=Object.entries(exportsUI).filter(([n,path])=>(n+' '+path).toLowerCase().includes(q))
 $('#count').textContent=items.length+' / '+Object.keys(exportsUI).length+' 项导出'
 $('.directory').innerHTML=items.map(([n,p])=>demo('<b>'+n+'</b><small>'+p+'</small>','','data-copy="'+n+'"')).join('')||'没有匹配的组件'
 }
 input.oninput()
}
function render(){
 const [key,n]=location.hash.slice(1).split('/')
 const k=Object.hasOwn(sections,key)?key:'system'
 $('nav').innerHTML=Object.entries(sections).map(([id,t])=>'<a href="#'+id+'" '+(k===id?'aria-current="page"':'')+'>'+t+'</a>').join('')
 document.title=sections[k]+' · 灵枢 AI 设计系统'
 if(groups[k])stage(k,Number(n))
 else if(k==='system')foundation()
 else if(k==='controls')controls()
 else directory()
 scrollTo(0,0)
 $('nav [aria-current]').scrollIntoView({block:'nearest',inline:'nearest'})
}
main.onclick=async e=>{
 const b=e.target.closest('button');if(!b)return
 if(b.getAttribute('role')==='switch')b.setAttribute('aria-checked',b.getAttribute('aria-checked')!=='true')
 if(b.dataset.copy){try{await navigator.clipboard.writeText(b.dataset.copy);notify('已复制 '+b.dataset.copy)}catch{notify(b.dataset.copy)}}
}
$('dialog').onclose=()=>{if($('dialog').returnValue==='ok')notify('已确认 · 未删除数据');$('dialog').returnValue=''}
window.onhashchange=render;render()
