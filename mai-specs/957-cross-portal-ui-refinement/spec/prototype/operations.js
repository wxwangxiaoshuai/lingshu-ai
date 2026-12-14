// 独立评审原型，所有示例变更仅在当前页面存续。
const $ = s => document.querySelector(s), main = $('main'), modal = $('dialog')
const names = ['模型网关','知识库','能力中心','商家知识库']
const icons = '文档 连接器 数字员工 知识库 数据分析 门店 电商 客户管理 客服 日程 内容创作 图片 网站 数据库 邮件 推广'.split(' ')
const routes = ['gateway','kb','abilities','merchant']
const tabs = [['运行大盘','渠道与模型','路由策略','调用明细','异步任务'],['官方行业库','跨租户运维'],['数字员工','技能库','连接器'],['自有知识库','已挂载行业库']]
const esc = v => String(v).replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;').replaceAll('"','&quot;')
const button = (label,action,style='',extra='') => `<button type="button" class="${style}" data-act="${action}" ${extra}>${label}</button>`
const add = (label,action) => button(glyphs[17]+label,action,'primary')
const link = (label,action) => button(label,action,'link')
const tag = (label,warn=false) => `<em class="${warn?'warn':''}">${label}</em>`
const badge = id => `<span class="badge">${typeof id==='number'?glyphs[id]:'<img alt="" src="'+id+'">'}</span>`
const row = (id,title,meta,state,actions) => `<div class="item">${badge(id)}<div class="grow"><h3>${title}</h3><p>${meta}</p></div>${state}<div class="row">${actions}</div></div>`
const metrics = items => '<div class="metrics">'+items.map(([k,v])=>`<div><small>${k}</small><b>${v}</b></div>`).join('')+'</div>'
const field = (label,id,value='',hint='') => `<label>${label}<input id="${id}" value="${esc(value)}" placeholder="${hint}" maxlength="60"></label>`
const choice = (label,id,values) => `<label>${label}<select id="${id}">${values.map(v=>'<option>'+esc(v)+'</option>').join('')}</select></label>`
let page,tab,timer
function show(title,body,actions=''){
  modal.innerHTML=`<div class="bar"><h2 id="title">${title}</h2>${button(glyphs[23],'close','','aria-label="关闭"')}</div>${body}<div role="alert"></div><footer>${actions}</footer>`
  if(!modal.open) modal.showModal()
  modal.scrollTop=0
  modal.querySelector('input:not([hidden]),select,textarea,footer button:last-child')?.focus()
}
function done(message){
  modal.close(); render(); clearTimeout(timer)
  $('#notice').textContent=message
  timer=setTimeout(()=>$('#notice').textContent='',3200)
}
function go(p,t=0){modal.close(); location.hash=routes[p]+'/'+t; render()}
function render(){
  const [key,index]=location.hash.slice(1).split('/')
  page=Math.max(0,routes.indexOf(key)); tab=tabs[page][Number(index)]?Number(index):0
  $('#portal').textContent=page===3?'商家工作台':'管理控制台'
  $('nav').innerHTML='<small>AI 能力与运行</small>'+names.map((name,i)=>(i===3?'<small>商家视角</small>':'')+
    button(glyphs[[16,3,25,5][i]]+name,'go:'+i,'',`aria-pressed="${page===i}"`)).join('')
  const [description,action,body]=[gateway,library,abilities,library][page]()
  main.innerHTML=`<div class="bar"><div><h1>${names[page]}</h1><p>${description}</p></div>${action}</div>
    <div class="tabs">${tabs[page].map((name,i)=>button(name,'go:'+page+':'+i,'',`aria-pressed="${i===tab}"`)).join('')}</div>${body}`
}
const official = [
  {name:'家装咨询手册',icon:5,label:'家装',count:24},
  {name:'门店服务规范',icon:8,label:'通用',count:12},
  {name:'餐饮常见问题',icon:3,label:'餐饮',count:8}
]
const own=[{name:'品牌产品与价目手册',label:'价目表',icon:0,count:6}]
let compact=false,failed=true,reindexed=[false,false],onlyFailed=false
const collection=()=>page===3&&!tab?own:official
function library(){
  if(page===1&&tab)return ['仅显示脱敏元数据，文档正文对平台运维不可见。','',operations()]
  const mounted=page===3&&tab
  const cards=collection().map((kb,i)=>{
    const title=esc(kb.name),meta=esc(kb.label||'通用')+' · '+kb.count+' 份文档'
    const state=tag(kb.count?'可检索':'待导入',!kb.count)
    const actions=link(kb.count?'检索测试':'导入资料',(kb.count?'test:':'import:')+i)+
      (mounted?'':(kb.count?link('导入资料','import:'+i):'')+link('编辑','edit:'+i))
    return compact?row(kb.icon,title,meta,state,actions):`<article><div class="bar">${badge(kb.icon)}${state}</div><div><h3>${title}</h3><p>${meta}</p></div><div class="row">${actions}</div></article>`
  }).join('')
  return [page===3?'维护团队共享资料，验证数字员工能否准确找到答案。':'维护行业资料，导入后用真实业务问题验证召回效果。',
    mounted?'':add(page===3?'新建知识库':'新建行业库','edit:-1'),
    `<div class="bar"><input id="filter" aria-label="搜索知识库" placeholder="搜索知识库名称或标签"><div class="row">${['卡片','列表'].map((l,i)=>button(glyphs[18+i]+l,'view:'+i,'',`aria-pressed="${Number(compact)===i}"`)).join('')}</div></div>
    <div id="books" class="${compact?'hint':'grid'}">${cards}</div><p id="empty" hidden>没有匹配的知识库，请更换关键词。</p>`]
}
function operations(){
  return metrics([['知识库',3],['文档总数',3],['解析中',1],['失败待处理',Number(failed)]])+
    button(onlyFailed?'显示全部':'仅看失败','filter')+'<section>'+
    (failed||!onlyFailed?row(0,'门店资料.pdf','云栖装饰 · 门店手册',failed?tag('解析超时',true):tag(reindexed[0]?'索引已更新':'已完成'),failed?link('重试解析','retry'):link('重建索引','reindex')):'<p>暂无失败文档</p>')+
    (onlyFailed?'':row(0,'接待规范.docx','木棉家居 · 培训资料',tag('解析中'),'')+
    row(0,'常见问题.csv','山野咖啡 · 客服资料',tag(reindexed[1]?'索引已更新':'已完成'),link('重建索引','reindex:1')))+'</section>'
}
let selected=3,revision=0
function edit(i){
  const kb=collection()[i]||{},merchant=page===3
  selected=kb.icon??3;revision++
  show((i<0?'新建':'编辑')+(merchant?'知识库':'官方行业库'),
    '<div class="hint row"><div id="sample"></div><strong id="preview"></strong></div>'+
    field('知识库名称','name',kb.name||'','例如：售后服务手册')+
    '<strong>知识库图标</strong><div class="picker">'+icons.map((v,j)=>button(glyphs[j],'icon:'+j,'',`title="${v}" aria-label="${v}"`)).join('')+'</div>'+
    '<div class="row">'+button(glyphs[20]+'上传图标','upload')+link('恢复默认','icon:3')+'</div>'+
    '<input hidden type="file" id="file" accept="image/png,image/jpeg,image/webp"><small>正方形 PNG、JPEG 或 WebP，边长 48–2048 像素，最多 2 MB</small>'+
    field(merchant?'业务标签（选填）':'行业标签','label',kb.label||'')+
    (merchant?choice('适用范围','scope',[...new Set([kb.scope||'品牌通用','品牌通用','中心店','滨江店'])])+
    '<label>简要说明<textarea id="desc">'+esc(kb.desc||'')+'</textarea></label>':''),
    button('取消','close')+button(i<0?'创建':'保存','save:'+i,'primary'))
  preview()
}
function preview(){
  $('#sample').innerHTML=badge(selected)
  $('#preview').textContent=$('#name').value.trim()||'知识库预览'
  document.querySelectorAll('.picker button').forEach((b,i)=>b.setAttribute('aria-pressed',String(i===selected)))
}
async function upload(file){
  if(!file)return
  const token=++revision,save=$('footer .primary')
  save.disabled=true; $('#file').value=''
  try{
    if(!['image/png','image/jpeg','image/webp'].includes(file.type)||file.size>2097152)throw Error()
    const image=await createImageBitmap(file)
    try{
      if(token!==revision)return
      if(image.width!==image.height||image.width<48||image.width>2048)throw Error()
      const canvas=document.createElement('canvas');canvas.width=canvas.height=48
      canvas.getContext('2d').drawImage(image,0,0,48,48)
      selected=canvas.toDataURL(); preview();error('')
    }finally{image.close()}
  }catch{if(token===revision)error('请选择 2 MB 以内、边长 48–2048 像素的正方形 PNG、JPEG 或 WebP 图片。')}
  finally{if(token===revision)save.disabled=false}
}
const error=message=>modal.querySelector('[role=alert]').textContent=message
function saveBook(i){
  const name=$('#name').value.trim(),items=collection()
  if(!name)return error('请填写知识库名称')
  if(items.some((k,j)=>j!==i&&k.name===name))return error('已有同名知识库，请更换名称')
  const kb={count:0,...items[i],name,icon:selected,label:$('#label').value.trim(),scope:$('#scope')?.value,desc:$('#desc')?.value}
  if(i<0)items.unshift(kb);else items[i]=kb
  done(i<0?'已创建，可继续导入资料':'知识库已更新')
}
let stage=0,channel='华东推理渠道',price='2.00',route='客服问答',model='通用对话 Pro',fixed=false
const steps=['接入渠道','发现模型','配置价格','绑定路由','验证可用']
function gateway(){
  const pending=stage<5,ready=fixed?'已恢复':'探活异常'
  const account=row(13,'主推理渠道','对话标准版 · 主用',tag(ready,!fixed),link(fixed?'查看详情':'诊断','diagnose'))
  const candidate=row(16,esc(model),esc(channel)+' · '+(stage>=3?price+' 元 / 百万输入字符':'未定价'),tag(steps[stage]||'可用',pending),link(pending?'继续配置':'查看路由',pending?'setup':'simulate'))
  const views=[
    metrics([['今日调用','18,642'],['成功率','99.82%'],['平均耗时','812 ms'],['今日成本','¥ 326.40']])+
    '<section><h2>需要处理</h2>'+(!fixed?account:'')+(pending?row(25,'完成模型接入',steps.join('  ›  '),tag(steps[stage],true),link(stage?'继续配置':'开始接入','setup')):'')+(fixed&&!pending?'<p>当前没有待处理事项</p>':'')+'</section>'+
    '<section><div class="bar"><h2>最近调用</h2>'+link('全部明细','go:0:3')+'</div>'+calls()+'</section>',
    '<section><h2>已接入渠道</h2>'+account+(stage?candidate:'')+'</section>',
    '<section>'+row(25,esc(route),'主模型 → 备用模型',tag('已启用'),link('模拟路由','simulate'))+'</section>',
    '<section>'+calls()+'</section>',
    '<section>'+row(11,'门店宣传图生成','10:52 · 图片生成',tag('已完成'),link('执行详情','job'))+'</section>'
  ]
  return ['关注服务可用性、模型成本和调用质量。',stage===5?button('查看路由','simulate','primary'):add(stage?'继续接入':'接入模型','setup'),views[tab]]
}
function calls(){
  return row(8,'客服问答','10:53:42 · 备用渠道 · 964 ms',tag('已切换备用',true),link('查看原因','diagnose'))+
    row(10,'营销文案','10:52:17 · 标准渠道 · 680 ms',tag('成功'),link('执行详情','detail'))
}
function setup(){
  if(stage===5)return simulate()
  const bodies=[field('渠道名称','value',channel)+'<p>使用示例凭据模拟连通检查，无需输入真实密钥。</p>',
    choice('已发现 2 个模型','value',[model,'轻量对话 Lite'])+'<p>支持文本对话、工具调用及流式输出。</p>',
    field('每百万输入字符售价（元）','value',price)+'<p>本次示例只调整输入价格，输出价格沿用默认配置。</p>',
    choice('选择应用场景','value',['客服问答','营销文案'])+'<p>先作为备用模型验证。验证通过后才应用到所选路由。</p>',
    row(16,esc(model),esc(channel)+' · '+esc(route)+' · ¥ '+price,tag('待验证',true),'')+'<p>模拟主渠道不可用，检查备用模型是否正常响应。</p>']
  show('接入模型', '<div class="rail">'+steps.map((s,i)=>i===stage?'<strong>'+s+'</strong>':(i<stage?'✓ ':'')+s).join(' › ')+'</div>'+bodies[stage],
    (stage?button('上一步','back'):'')+button(['检查连接','确认模型','确认价格','预览变更','试跑并启用'][stage],'next','primary'))
}
function next(){
  const v=$('#value')?.value.trim()
  if(stage<4&&!v)return error('请填写当前配置')
  if(stage===0)channel=v
  if(stage===1)model=v
  if(stage===2){
    if(!/^\d{1,6}(\.\d{1,2})?$/.test(v)||!Number(v))return error('请输入大于零的金额，最多保留两位小数')
    price=v
  }
  if(stage===3)route=v
  if(++stage<5)return setup()
  done('试跑通过，备用模型已启用');simulate()
}
function simulate(){
  show('路由模拟 · '+esc(route),row(16,'主模型 · 对话标准版','模拟连接超时',tag('切换备用',true),'')+
    row(16,stage===5?esc(model):'备用对话模型','响应成功 · 964 ms',tag('已命中'),'')+
    '<div class="hint">模拟输入 100 万字符，预计输入费用 ¥ '+(stage===5?price:'1.80')+'。示例不产生实际扣费。</div>',button('完成','close','primary'))
}
let synced=false,connected=false,version=0,published=0,gray=false,employee='家装获客顾问'
function abilities(){
  const state=connected?tag('可用'):tag('依赖待修复',true)
  const views=[
    row(2,esc(employee),version?'当前版本 v'+version+' · '+(published?'线上 v'+published:'尚未上线'):'到店活动文案 · 客户回访',tag(gray?'灰度中':version===published&&published?'已发布':'草稿',!published),link('查看依赖','dependencies')+link('版本管理','versions')),
    row(10,'到店活动文案','平台通用 · 无需连接器',tag('已启用'),link('查看关联','dependencies'))+
    row(7,'客户回访','家装行业 · 客户管理系统',state,link('查看依赖','dependencies')),
    row(1,'客户管理系统','团队共享 · '+(synced?'已同步 3 个工具':'尚未同步工具'),connected?tag('已启用'):tag('待配置',true),link('沙箱试跑','sandbox')+(connected?link('停用','disable'):''))]
  return ['检查员工、技能与工具的关联，验证后再发布。',button('检查依赖','dependencies','primary'),
    '<section><h2>'+tabs[2][tab]+'</h2>'+views[tab]+'</section>'+
    '<section><h2>能力依赖</h2>'+row(25,esc(employee)+' → 客户回访 → 客户管理系统',connected?'工具已通过试跑':'回访技能暂时无法调用客户工具',state,link(connected?'查看详情':'处理问题',connected?'dependencies':'sandbox'))+'</section>']
}
function versions(){
  show('版本管理 · '+esc(employee),row(2,'当前草稿 v'+version,'线上版本：'+(published?'v'+published:'无'),tag(gray?'灰度中':'草稿'),'')+
    field('数字员工名称','employee',employee)+'<p>保存后生成新版本。发布前须验证关联工具。</p>'+
    (version>published?'<div class="hint">变更摘要 · '+esc(historyNames[published])+' → '+esc(employee)+'</div>':''),
    button('保存新版','draft')+(version>published?button(connected?(gray?'全量发布':'灰度发布'):'修复依赖',connected?'confirm':'sandbox','primary'):''))
}
const historyNames=[employee]
function sandbox(){
  show('沙箱试跑 · 客户管理系统',synced?choice('选择工具','tool',['查询客户','查询标签','查询跟进记录'])+
    field('示例客户编号','customer','C-028')+'<p>仅模拟只读查询，不会访问真实客户资料。</p>':
    '<div class="hint">需要先同步工具目录，可在此处完成并继续试跑。</div>',
    button(synced?'运行试跑':'同步工具',synced?'run':'sync','primary'))
}
function searchBook(i){
  const kb=collection()[i]
  show('检索测试 · '+esc(kb.name),field('测试问题','query',kb.query||'如何预约服务？')+
    '<p>示例采用关键词匹配，试试输入“预约”或“退款”。</p><div id="answer" aria-live="polite"></div>',button('检索','query:'+i,'primary'))
}
function query(i){
  const kb=collection()[i],q=$('#query').value.trim()
  if(!q)return error('请先填写问题')
  error('');kb.query=q
  const text=kb.text||'预约服务请在门店首页选择到店时间，提交后由顾问确认。'
  const match=Array.from(q).some((_,j)=>j>0&&text.includes(q.slice(j-1,j+1)))
  $('#answer').innerHTML='<div class="hint">'+(match?'<strong>命中 · '+esc(kb.name)+' / 片段 01</strong>'+esc(text):'未命中，尝试更换关键词或补充资料。')+'</div>'+
    (page===3&&tab?'':link('补充资料后重试','import:'+i))
}
const actions={
  close:()=>modal.close(),go,setup,next,simulate,versions,sandbox,query,
  back:()=>{stage--;setup()},
  diagnose:()=>show('调用诊断',row(16,'主渠道请求超时','10:53:41 · 切换备用后成功',tag(fixed?'已恢复':'待复测',!fixed),'')+'<p>检查主渠道网络连接，恢复后重新探活。</p>',button('重新探活','probe','primary')),
  probe:()=>{fixed=true;done('探活成功，主渠道已恢复')},
  detail:()=>show('调用详情','标准渠道 · 对话标准版 · 输入 320 字符 · 输出 126 字符'),
  job:()=>show('任务详情','已提交 → 生成完成 → 结果已交付 · 耗时 18 秒'),
  edit,save:saveBook,test:searchBook,
  view:i=>{compact=!!i;render()},
  icon:i=>{revision++;selected=i;preview();error('');$('footer .primary').disabled=false},
  upload:()=>$('#file').click(),
  import:i=>show('导入资料 · '+esc(collection()[i].name),'<label>粘贴示例文本<textarea rows="5" id="text" placeholder="输入可用于检索的资料"></textarea></label><p>演示仅展示最近导入的片段。</p>',button('解析并测试','parse:'+i,'primary')),
  parse:i=>{
    const kb=collection()[i],text=$('#text').value.trim()
    if(!text)return error('请先填写资料')
    kb.text=text;kb.count++;kb.query=kb.query||text.slice(0,8);render();searchBook(i);query(i)
  },
  filter:()=>{onlyFailed=!onlyFailed;render()},
  retry:()=>{failed=false;done('门店资料.pdf 已重新解析完成')},
  reindex:i=>show('重建索引 · '+(i?'客服资料':'门店手册'),choice('费用承担方','payer',['平台承担','租户承担'])+'<p>示例预计 12 积分。新索引完成后切换，期间保留旧索引。</p>',button('取消','close')+button('确认重建','build:'+Number(!!i),'primary')),
  build:i=>{reindexed[i]=true;done('重建完成，已切换索引 · '+$('#payer').value)},
  dependencies:()=>show('依赖检查 · '+esc(employee),row(10,'到店活动文案','无需外部工具',tag('可用'),'')+
    row(7,'客户回访','依赖客户管理系统',tag(connected?'可用':'待修复',!connected),''),
    button(connected?'版本管理':'检查连接器',connected?'versions':'sandbox','primary')),
  sync:()=>{synced=true;sandbox()},
  run:()=>{
    if(!$('#customer').value.trim())return error('请输入示例客户编号')
    show('试跑通过',row(22,$('#tool').value,'返回 1 条脱敏记录 · 132 ms · 预计 0 积分',tag('成功'),''),
      button(connected?'返回版本管理':'启用并返回版本管理','enable','primary'))
  },
  enable:()=>{connected=true;render();versions()},
  disable:()=>show('停用客户管理系统？','将影响「客户回访」技能和「'+esc(employee)+'」，发布版本也将无法调用此工具。',button('取消','close')+button('确认停用','stop')),
  stop:()=>{connected=false;done('已停用，关联能力需要修复')},
  draft:()=>{
    const value=$('#employee').value.trim()
    if(!value)return error('请输入名称')
    historyNames[++version]=employee=value;gray=false;render();versions()
  },
  confirm:()=>show(gray?'确认全量发布？':'确认灰度发布？','v'+version+' 将对'+(gray?'全部适用商家':'10% 的适用商家')+'生效。',button('返回','versions')+button('确认发布','publish','primary')),
  publish:()=>{if(gray)published=version;gray=!gray;done(gray?'灰度已开启，可在版本管理中继续发布':'已全量发布')}
}
document.addEventListener('click',event=>{
  const value=event.target.closest('[data-act]')?.dataset.act
  if(!value)return
  const [key,...params]=value.split(':')
  actions[key](...params.map(Number))
})
document.addEventListener('input',event=>{
  if(event.target.id==='name')preview()
  if(event.target.id!=='filter')return
  let count=0
  for(const node of $('#books').children){
    const visible=node.textContent.includes(event.target.value.trim())
    node.style.display=visible?'':'none'
    if(visible)count++
  }
  $('#empty').hidden=!!count
})
document.addEventListener('change',event=>{if(event.target.id==='file')upload(event.target.files[0])})
modal.addEventListener('close',()=>revision++)
window.addEventListener('hashchange',()=>{modal.close();render()})
render()
