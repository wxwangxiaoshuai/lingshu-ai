const $=s=>document.querySelector(s),pages=['AI 搜索获客','搜店诊断','名片同步','发布审批','托管域治理','商家名录','门店名片','访问异常']
const groups={0:'商家端',1:'工作台 · 对话卡片',4:'管理端',5:'公开页面'}
let n,t=0,s=0
const btn=(name,fn,c='')=>`<button class="${c}" ${fn?'onclick="'+fn+'"':'disabled'}>${name}</button>`,go=i=>'jump('+i+')',set=i=>'s='+i+';draw()',primary=(a,b)=>btn(a,b,'primary'),mark=x=>'<span class="mark">'+x+'</span>',row=x=>'<div class="row">'+x+'</div>',push='<span class="push"></span>',note=x=>'<div class="notice">'+x+'</div>',field=(a,b)=>`<label>${a}<input placeholder="${b}"></label>`
const store='青禾摄影 · 太古里店',title='成都家庭照怎么选？拍摄前先问这三件事',words=['成都太古里附近哪家适合拍全家福？','成都亲子写真一般多少钱？','拍家庭照选室内还是外景？','成都儿童摄影哪家口碑好？','青禾摄影和南山影像怎么选？','成都哪里能拍宠物合照？']
const tag=(x,c='green')=>`<span class="dot ${c}" style="--dot:currentColor">${x}</span>`
function closeBox(){$('dialog').close()}
function qr(){return '<svg width="130" viewBox="0 0 25 25" fill="var(--ink)">'+Array.from({length:625},(_,i)=>Math.sin(i*464)>0?'<rect x="'+i%25+'" y="'+Math.floor(i/25)+'" width="1" height="1"/>':'').join('')+[ [0,0],[18,0],[0,18] ].map(([x,y])=>'<path transform="translate('+x+' '+y+')" fill-rule="evenodd" d="M0 0h7v7H0zM1 1h5v5H1zM2 2h3v3H2z"/>').join('')+'</svg>'}
const paths=['M3 18V9m6 9V4m6 14v-6m6 6V7','M16 16l5 5M18 10a8 8 0 1 1-16 0 8 8 0 1 1 16 0','M2 5h20v14H2zM6 10h4v4H6zM14 10h4m-4 4h3','M3 11L21 3l-7 18-3-8zM11 13L21 3','M12 2L3 6v6q1 6 9 10 8-4 9-10V6zM8 12l3 3 5-6','M3 6h18M3 12h18M3 18h18','M3 10l2-7h14l2 7Q18 14 15 10Q12 14 9 10Q6 14 3 10M5 13v8h14v-8','M12 7v6m0 4v.1M22 12a10 10 0 1 1-20 0 10 10 0 1 1 20 0','M12 22S4 14 4 9a8 8 0 1 1 16 0q0 5-8 13M15 9a3 3 0 1 1-6 0 3 3 0 1 1 6 0','M12 6v6l4 2M22 12a10 10 0 1 1-20 0 10 10 0 1 1 20 0','M4 3h5l1 5-3 2q2 5 7 7l2-3 5 1v5Q5 23 3 4z']
function icon(i){return '<svg width="18" height="18" viewBox="0 0 24 24"><path d="'+paths[i]+'"/></svg>'}
function studio(){
let c=primary('预约拍摄',s?'':'book()')
return '<div class="studio"><svg width="37" height="44" viewBox="0 0 40 48" fill="none" stroke="#304e39" stroke-width="1.65"><path d="M12 45Q23 27 21 7M21 19Q12 12 20 2Q28 12 21 19M20 27Q9 26 6 12Q19 16 20 27M20 27Q21 15 36 11Q34 24 20 27M16 36Q4 33 2 23Q13 25 16 36M16 36Q25 25 34 27Q29 36 16 36"/></svg><div><b>青禾摄影</b><small>QINGHE STUDIO</small></div>'+push+btn('到店信息','visitShop()','link')+c+'</div>'+(s?note('预览中 · 尚未公开，预约暂不可用'):'')+
'<div class="hero"><div><span>成都　／　太古里店</span><h1>趁今天，<br>拍张全家福。</h1>家庭摄影　 ·　 亲子写真　 ·　 宠物合影<br>'+btn('咨询拍摄档期　 ↗',s?'':'book()')+'</div><em>Family Portraits</em></div>'+
'<div class="visit"><div><small>01　/　VISIT</small><h2>青禾摄影 · 太古里店</h2>'+['成都市锦江区东街 18 号','10:00 – 19:00','028-XXXX 1068'].map((x,i)=>row(icon(i+8)+x)).join('')+'</div><div><small>02　/　BEFORE YOUR VISIT</small><h2>拍摄前，大家常问</h2><details open><summary>拍全家福要预留多久？</summary><p>建议留出两小时，方便一家人做造型、换装和拍摄。</p></details><details><summary>可以带宠物一起拍吗？</summary><p>可以，预约时请告诉我们宠物的数量和体型。</p></details></div></div><div class="row reviewbar">设计评审 · AI 示意图，虚构门店'+push+btn(s?'查看公开版':'查看预览版',set(s?0:1))+btn('返回商家名录',go(5))+btn('返回评审', 'backReview()')+'</div>'
}
function visitShop(){$('.visit').scrollIntoView({behavior:'smooth'})}

const modes=['正常 首次使用 加载中 加载失败 套餐受限 桌面离线','真实探测 全部提及 云端快检 只读','待确认 合规待修订 仅预览 已上线 已暂缓 已超时 只读','公众号 知乎 百家号 行内微调 扫码验证 获取二维码 合规拦截 仅起草 已确认 已修改 已取消 已发布 发布失败 只读 草稿已保存','正常 暂无数据 加载中 加载失败 无处置权限','正常 空名录','公开 预览','下线 未找到']
const ideas=['先看 AI 是否提及品牌，再追踪顾客问题、公开名片与稿件。','把未提及品牌的原问题和回答证据放在一起，方便判断该补充什么。','逐项核对新旧事实，确认哪些信息即将对外公开。','先读稿件，再确认渠道、群发次数和不可撤回的影响。','按商家与路径核实处置对象，信源按实际引用量比较。','按城市和服务找商家，先看作品，再进入名片。','用作品建立第一印象，在访客主动咨询时收集信息。','区分已下线和地址错误，提供可继续浏览的路径。']
let active=0,returnPage=[0,0,0],brand='青禾摄影',city='成都',business='家庭摄影',draft=title,summary='先问清拍摄时长、精修张数和选片费用。带小朋友一起拍，建议预留两小时，给换装和休息留出时间。',channel=0,query='',filter=0,done=false,timer
const shops=['太古里店','天府店','玉林店','桐梓林店'],addresses=['锦江区东街 18 号','高新区天府大道 92 号','武侯区玉林路 16 号','武侯区桐梓林路 6 号'],slugs=['/qinghe/tgl','/qinghe/tf','/qinghe/yl','/luming/tzl'],hits=[824,462,0,213],status=[0,0,1,2],before=[0,0,1,0]
const categories=['本地推荐','价格报价','方案选型','口碑避坑','品牌对比','本地推荐'],channels=['微信公众号','知乎','百家号']
const esc=x=>String(x).replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;').replaceAll('"','&quot;')
const link=(a,b)=>btn(a,b,'link'),badge=x=>'<span class="badge">'+x+'</span>',sub=x=>'<div class="eyebrow">'+x+'</div>',nameOf=i=>(i===3?'鹿鸣花艺':brand)+' · '+shops[i]
function jump(i,a=0,b=0){
 if(i===6&&n!==6)returnPage=[n??0,s,t]
 n=i;s=a;t=b;query='';filter=0
 if(i===3){channel=a<3?a:0;restricted=a===6;modified=false}
 history.replaceState(null,'','#'+i+(a||b?'-'+a+'-'+b:''));draw();scrollTo(0,0)
}
function backReview(){jump(...returnPage)}
function flash(x){clearTimeout(timer);$('#toast934').textContent=x;timer=setTimeout(()=>$('#toast934').textContent='',2800)}
function pop(a,b,action='',fn='',danger=false){
 const d=$('dialog')
 d.innerHTML=`<form><h2>${a}</h2>${b}<p class="error" role="alert"></p><footer><button type="button" onclick="closeBox()">${action?'取消':'关闭'}</button>${action?btn(action,'void 0',danger?'danger':'primary'):''}</footer></form>`
 d.querySelector('form').onsubmit=e=>{e.preventDefault();if(fn)fn()}
 if(!d.open)d.showModal()
}
function values(){return [...document.querySelectorAll('dialog input,dialog textarea')].map(x=>esc(x.value.trim()))}
function fail(x){$('dialog .error').textContent=x}
function ring(rate){return `<svg class="ring" viewBox="0 0 110 110" aria-label="提及率 ${rate}%"><circle cx="55" cy="55" r="47" fill="none" stroke="var(--wash)" stroke-width="9"/><circle cx="55" cy="55" r="47" fill="none" stroke="var(--signal)" stroke-width="9" stroke-linecap="round" pathLength="100" stroke-dasharray="${rate} 100" transform="rotate(-90 55 55)"/><path d="M55 23v7M23 55h7M80 55h7M55 80v7" stroke="var(--edge)" stroke-width="2"/><circle cx="55" cy="55" r="17" fill="var(--selected)"/><circle cx="55" cy="55" r="7" fill="var(--brand)"/></svg>`}
function art(kind=0){return `<svg viewBox="0 0 240 130" fill="none" aria-hidden="true"><path d="M10 99Q70 48 126 82T232 76V119H10Z" fill="var(--wash)"/><g stroke="var(--signal)" stroke-width="2" stroke-linejoin="round"><path d="M24 106H220M52 106V64H118V106M60 65V48H108V65M128 106V34L173 18V106M186 106V61H204V106" fill="var(--selected)"/><path d="M66 78H78V90H66ZM91 78H103V106H91ZM139 43H159M139 55H159M139 67H159M139 79H159"/><circle cx="68" cy="30" r="9" fill="var(--accent)" stroke="none"/></g>${kind?'<circle cx="164" cy="72" r="34" fill="white" stroke="var(--action)" stroke-width="4"/><path d="M188 96l26 26M151 72h26" stroke="var(--action)" stroke-width="5" stroke-linecap="round"/>':''}</svg>`}
function empty(a,b,c=''){return '<div class="empty">'+art(1)+'<h2>'+a+'</h2><p>'+b+'</p>'+c+'</div>'}
function start(add=false){
 if(s===4)return plan()
 if(s===5&&!add)return pop('桌面端离线','<p>连接桌面端后可进行真实探测。也可以先做云端快检，结果会单独标注。</p>','使用云端快检',()=>{closeBox();jump(1,2)})
 pop(add?'新增买单意图词':'发起 AI 搜店首诊',add?'<p>用顾客会问的完整问题，便于识别真实购买意图。</p>'+field('顾客问题',words[0]):'<p>检测 AI 是否推荐你的门店，同时生成一份未公开的名片。</p>'+field('门店或品牌名称','青禾摄影')+field('主营业务','家庭摄影')+field('所在城市','成都')+'<small>每个问题覆盖 3 个引擎，计 1 词次，不消耗积分。</small>',add?'添加到词库':'开始首诊',()=>{
 let [a,b,c]=values()
 if(add){
 if(a.length<2||words.includes(a))return fail('请填写至少两个字且不重复的问题。')
 words.unshift(a);categories.unshift('通用买单词');closeBox();jump(0);flash('已加入监测')
 }else{
 if(!a||!b||!c)return fail('请补全名称、主营业务和城市。')
 brand=a;city=c;business=b;closeBox();active=2;jump(1);flash('首诊完成，名片预览已生成')
 }
 })
}
function plan(){pop('当前套餐额度','<p>已使用 36 / 36 词次。词级成交归因与更多名片收录额度可通过全能增长小队解锁。</p><p>评审稿不发起订阅或扣费。</p>','模拟升级后查看',()=>{closeBox();jump(0)})}
function metrics(){
 const blank=s>0&&s<4
 return '<div class="score">'+[['品牌 AI 提及率','66.7%','最近一次真实搜店'],['本月桌面探测','36 <small style="display:inline">/ '+(s===4?36:60)+' 词次</small>','每词覆盖 3 个引擎'],['30 天爬虫读取','1,286','开放收录 '+status.slice(0,3).filter(x=>x===0).length+' / 5 页'],['归因获客线索','28',s===4?link('解锁成交归因','plan()'):'累计成交 ¥32,600']].map(([a,b,c],i)=>row((i?'':ring(blank?0:66.7))+'<div>'+a+'<div class="value '+(i?'':'blue')+'">'+(blank?'—':b)+'</div><small>'+(blank?'暂无数据':c)+'</small></div>')).join('')+'</div>'
}
function data(...cells){return '<div class="data">'+cells.map(x=>'<div>'+x+'</div>').join('')+'</div>'}
function toolsBox(placeholder,options){
 return '<div class="row tools"><input type="search" aria-label="'+placeholder+'" placeholder="'+placeholder+'" oninput="query=this.value.trim();refresh()"><select aria-label="筛选" onchange="filter=this.selectedIndex;refresh()">'+options.map(x=>'<option>'+x+'</option>').join('')+'</select>'+push+'<small id="count"></small></div><div id="results"></div>'
}
function board(admin){
 const tabs=admin?['托管名片页','脱敏信源图谱']:['意图词库','托管名片页','内容分发']
 let h=row('<h1>'+pages[n]+'</h1>'+push+(admin?tag('平台视图','blue'):btn('＋ 新增意图词','start(true)')+primary('发起 AI 搜店首诊','start()')))
 h+=admin?'<p>核对商家公开状态与收录路径，查看脱敏后的行业引用分布。</p>':metrics()
 if(s===5)h+=note('桌面端离线，真实探测已暂停。现有数据仍可查看。')
 h+='<div class="tabs">'+tabs.map((x,i)=>`<button aria-pressed="${t===i}" onclick="jump(${n},${s},${i})">${x}<span>${s&&s<4?'':(admin?[4,4]:[words.length,3,3])[i]}</span></button>`).join('')+'</div>'
 if(s===1)return h+empty('暂无'+tabs[t],admin?(t?'每日汇总后可查看引用分布。':'商家创建名片后会在这里显示。'):t===2?'为未被提及的问题生成第一篇稿件。':'首诊会生成意图词和名片预览。',admin?'':primary(t===2?'查看搜店诊断':'开始首诊',t===2?go(1):'start()'))
 if(s===2)return h+'<div aria-busy="true">正在加载'+tabs[t]+'…'+[76,54,65,72].map(x=>'<section><div class="track" style="width:'+x+'%"></div></section>').join('')+'</div>'
 if(s===3)return h+empty('暂时无法加载','请检查网络后重试。',primary('重新加载',set(0)))
 if(admin&&t)return h+graph()
 if(!admin&&!t)return h+toolsBox('搜索顾客问题',['全部分类',...new Set(categories)])
 if(t===2)return h+toolsBox('搜索稿件标题',['全部渠道',...channels])
 return h+toolsBox('搜索商家、门店或路径',['全部状态','开放收录','预览保护','风控下线','套餐暂停'])
}


function refresh(){
 if(!$('#results'))return
 let head,items
 if(!n&&!t){
 head=['顾客问题','意图分类','状态','']
 items=words.map((w,i)=>[w,[...new Set(categories)].indexOf(categories[i]),data(row('<span class="number">'+String(i+1).padStart(2,'0')+'</span><b>'+w+'</b>'),categories[i],i===words.length-1?tag('已归档','muted'):tag('监测中'),i>=words.length-6&&i<words.length-4?link('查看诊断','jump(1)'):'')])
 }else if(t===2){
 head=['稿件','分发渠道','状态','操作']
 items=[draft,'亲子写真费用清单','家庭照外景选址指南'].map((x,i)=>[x,i,data(row(badge(['文','知','百'][i])+'<b>'+x+'</b>'),channels[i],i||done?tag('已发布'):tag('待确认','amber'),link(i||done?'查看稿件':'核对发布',i?'readArticle('+i+')':done?'jump(3,11)':'jump(3)'))])
 }else{
 head=['商家与公开路径','30 天爬虫读取','收录状态','操作']
 items=shops.slice(0,n?4:3).map((x,i)=>{
 let k=!n&&s===4&&i===1?3:status[i]
 let action=n?s===4?'仅查看':btn(k===2?'解除下线':'紧急下线','risk('+i+')',k===2?'':'link danger'):k===3?link('查看额度','plan()'):k===2?link('查看原因','blocked()'):k===1?btn('确认上线','active='+i+';jump(2)'):link('查看名片 ↗','active='+i+';jump(6)')
 return [nameOf(i)+slugs[i],k,data(row((n?badge(nameOf(i)[0]):'<img class="thumb" src="'+photo(i)+'" alt="">')+'<div><b>'+nameOf(i)+'</b><small>'+city+'　'+slugs[i]+'</small></div>'),hits[i]+' 次',tag(['开放收录','预览保护','风控下线','套餐暂停'][k],['green','amber','danger','muted'][k]),action)]
 })
 }
 let visible=items.filter(([x,k])=>x.includes(esc(query))&&(!filter||filter===k+1))
 $('#count').textContent='共 '+visible.length+' 项'
 $('#results').innerHTML=visible.length?data(...head).replace('class="data"','class="data headrow"')+visible.map(x=>x[2]).join(''):empty('没有匹配结果','试试其他关键词或筛选条件。',btn('清除筛选','jump(n,s,t)'))
}
function blocked(){pop('平台已暂停访问','<p>请联系平台核对风控原因。解除后，名片将恢复原有发布状态。</p>')}
function risk(i){
 let restore=status[i]===2
 pop(restore?'解除风控下线':'紧急下线名片',sub(nameOf(i))+'<p>'+slugs[i]+'</p>'+note(restore?'解除后恢复原有收录状态。':'公开页将停止访问并清除缓存，搜索平台移除索引需要时间。')+'<label>处置原因<textarea placeholder="请说明事实依据，便于后续复核"></textarea></label>',restore?'确认解除':'确认紧急下线',()=>{
 if(!values()[0])return fail('请填写处置原因。')
 if(!restore)before[i]=status[i]
 status[i]=restore?before[i]:2;closeBox();refresh();flash(restore?'已恢复原有状态':'名片已下线')
 },!restore)
}
function graph(){
 return row('<div><h2>哪些来源被 AI 引用？</h2><p>过去 30 天 · 摄影行业 · 按引用次数排列</p></div>'+push+link('统计口径','definition()'))+'<div>'+['zhihu.com','mp.weixin.qq.com','baijiahao.baidu.com','sohu.com'].map((x,i)=>'<div class="chart">'+row(badge(x[0].toUpperCase())+'<div>'+x+'<small>'+['豆包','DeepSeek','腾讯元宝','豆包'][i]+' · '+(i?'图文':'问答')+'</small></div>')+'<div class="track"><i style="width:'+ [100,72,52,22][i]+'%"></i></div><b>'+[86,62,45,19][i]+' 次</b></div>').join('')+'</div><p class="stamp">仅展示聚合数据，已隐去商家身份与原始提问。</p>'
}
function definition(){pop('引用次数','按行业、引擎、域名与内容形式汇总。条形长度以当前最高引用次数为基准，不能直接推算成交量。')}
function readArticle(i){pop(['','亲子写真费用清单','家庭照外景选址指南'][i],sub(channels[i]+' · 已发布')+(i===1?'预约前，先核对基础套餐包含的服装、底片与精修数量。':'带小朋友拍外景，建议优先选择有树荫、方便休息的地方。'))}
const lost=()=>words.slice(-6,-4)
function evidence(i){pop('搜店回答存证',sub((s===2?'云端快检':['豆包','腾讯元宝'][i])+' · 示例摘录')+'<h2>'+lost()[i]+'</h2><section><p>'+['可以了解南山影像的家庭合影服务，预约前确认可容纳人数与布景。','晴日摄影根据服装套数和精修数量分档报价，建议先询问套餐明细。'][i]+'</p></section>'+tag('回答未提及'+brand,'amber'))}
function diagnosis(){
 const all=s===1
 return row(sub(s===2?'云端快检':'桌面端真实探测')+push+'<small>'+city+' · '+brand+'</small>')+'<h1>AI 搜店诊断报告</h1><div class="summary">'+ring(all?100:66.7)+'<div><div class="value blue">'+(all?'100':'66.7')+'%　品牌提及率</div><p>'+(all?'6 个问题全部提及了你的品牌。':'6 个问题中有 4 个提及品牌。另 2 个问题值得优先补充内容。')+'</p></div></div>'+
 (all?'':lost().map((x,i)=>'<section>'+row('<span class="number">0'+(i+1)+'</span><b>'+x+'</b>'+push+link('查看存证 ↗','evidence('+i+')'))+'<p style="margin-left:38px">当前优先推荐　'+['南山影像','晴日摄影'][i]+'</p></section>').join(''))+
 '<footer>'+btn('预览名片','jump(6,1)')+link('升级开放收录','plan()')+push+(all||s===3?'':primary('为首个问题起草稿件','compose()'))+'</footer>'
}
function compose(){draft='太古里附近拍全家福，如何选一家合适的摄影馆？';summary=brand+'提供'+business+'服务。预约前，建议先确认家庭人数、拍摄时间和是否携带宠物。';done=false;jump(3)}
function sync(){
 const preview=link('预览名片 ↗','jump(6,1)')
 if(s>=3&&s<6)return row(tag(['已上线','已暂缓','已超时'][s-3],s===3?'green':'muted')+nameOf(active)+push+preview)
 return row(sub('品牌名片　/　公开信息变更')+push+(s===1?tag('合规待修订','danger'):tag('合规已通过')))+'<h1>'+nameOf(active)+'</h1><p>'+slugs[active]+'</p><div class="diff"><small>变更项</small><small>原信息</small><span></span><small>上线后</small></div>'+[['营业时间','09:30 – 18:00','10:00 – 19:00'],['门店地址','东街 16 号',addresses[active]]].map(([x,a,b])=>'<div class="diff"><span>'+x+'</span><del>'+a+'</del><i>→</i><b>'+b+'</b></div>').join('')+
 (s===1?note('请先修订未通过合规检查的内容。'):s===2?note('当前角色仅可预览，请联系店长或企业主理人确认。'):'<p class="stamp">确认后，访客和搜索引擎可读取新信息。实际收录时间由各平台决定。</p>')+'<footer>'+preview+push+(s===2||s===6?'':btn('暂不更新',set(4))+primary('确认上线同步',s===1?'':'online()'))+'</footer>'
}
function online(){if(status[active]===2)return blocked();status[active]=0;s=3;draw();flash('已同步公开信息')}


function publish(){
 const approved=s>=8&&s!==13,read=s===7||s===13,blocked=s===6
 if(approved)return row(tag(['已确认发布','已按修改稿执行','已取消','发布完成','发布失败','','草稿已保存'][s-8],s===12?'danger':s===10?'muted':'green')+channels[channel]+push+(s===12?btn('重新发起','jump(3,channel)'):link('查看稿件','previewDraft()'))) +'<section><b>'+draft+'</b></section>'
 const head=row(badge(['文','知','百'][channel])+'<div><b>'+channels[channel]+'发布确认</b><small style="display:block">'+brand+'</small></div>'+push+(blocked?tag('合规拦截','danger'):tag('合规已通过')))
 if(s===4||s===5)return head+'<section style="text-align:center"><h2>等待管理员扫码</h2><p>'+draft+'</p>'+(s===5?'<p>正在获取短效二维码…</p>':qr()+'<p>验证示意图 · 不可扫描</p>')+link('刷新二维码','reloadCode()')+'</section><footer>'+btn('取消',set(10))+primary('模拟验证通过','finish()')+'</footer>'
 let edit=s===3
 return head+'<div class="paper">'+(edit?'<label>稿件标题<input id="draft" value="'+draft+'"></label><label>稿件摘要<textarea id="summary">'+summary+'</textarea></label><p id="validation" class="error"></p>':row('<div><h2>'+draft+'</h2><p>'+summary+'</p></div><img alt="家庭摄影示意封面" src="geo-family.png">'))+row('<small>线索归因口令　青禾家庭照</small>'+push+(read?'':link(edit?'收起微调':'行内微调',edit?'saveEdit()':set(3))))+'</div>'+
 (blocked?note('稿件未通过合规检查，修改后需重新审核。'):read?note('仅供查看，请联系店长或企业主理人确认发布。'):channel?'<p>确认后，稿件将公开发布至'+channels[channel]+'。</p>':note('正式群发不可撤回，将使用 1 次群发额度。今日预计剩余 1 次。'))+
 (read?'':'<footer>'+btn('取消',set(10))+push+(channel?'':btn('仅存草稿',blocked||restricted?'':'submitDraft(true)'))+primary(channel?'确认发布':'确认正式群发',blocked||restricted?'':'submitDraft(false)')+'</footer>')
}
let restricted=false,modified=false
function saveEdit(){
 if(s!==3)return true
 let a=$('#draft').value.trim(),b=$('#summary').value.trim()
 if(!a||!b){$('#validation').textContent='标题和摘要都需要填写。';return false}
 modified=modified||esc(a)!==draft||esc(b)!==summary
 draft=esc(a);summary=esc(b);s=restricted?6:channel;draw();return !restricted
}
function submitDraft(save){if(!saveEdit()||restricted)return;s=save?14:channel?modified?9:8:4;draw()}
function finish(){done=true;s=11;draw()}
function reloadCode(){s=5;draw();setTimeout(()=>{if(n===3&&s===5){s=4;draw();flash('验证图已刷新')}},850)}
function previewDraft(){pop(draft,'<p>'+summary+'</p>')}
function assistant(){
 let a=['','哪些问题里，AI 还没有推荐我们？','帮我核对这次门店信息更新。','帮我检查稿件，发布前让我确认。'][n]
 return '<div class="row" style="justify-content:flex-end;margin-bottom:30px"><span style="background:var(--wash);padding:12px 18px;border-radius:12px">'+a+'</span></div>'+row('<svg width="30" height="30"><use href="#logo1"/></svg><b>AI 总管家</b><small>搜索获客助手</small>')+'<div class="report">'+[null,diagnosis,sync,publish][n]()+'</div>'+link('← 返回 AI 搜索获客','jump(0,0,n-1)')
}
function directory(){
 let a='<div class="cover"><div>'+sub('灵枢 AI　/　认证商家名录')+'<h1>在'+city+'，找到合适的门店</h1><p>查看门店服务、营业时间与预约方式。</p></div>'+art()+'</div>'
 if(s)return a+empty('暂无已开放收录的商家','商家开放收录后将在这里展示。')
 return a+'<div class="row tools"><input type="search" aria-label="查找商家" placeholder="搜索商家、门店或服务" oninput="query=this.value.trim();findStore()"></div><div id="shops"></div>'
}
function findStore(){
 let ids=status.map((_,i)=>i).filter(i=>!status[i]&&(nameOf(i)+(i===3?'花艺':business)+addresses[i]).includes(esc(query)))
 $('#shops').innerHTML=ids.length?'<div class="directory">'+ids.map(i=>'<div>'+(i===3?art():'<img src="'+photo(i)+'" alt="家庭摄影示意作品" style="object-position:center 42%">')+'<h2>'+nameOf(i)+'</h2><p>'+addresses[i]+'　·　'+(i===3?'花艺':business)+'</p>'+link('查看名片　↗','active='+i+';jump(6)')+'</div>').join('')+'</div>':empty('没有匹配的门店','请尝试其他商家名称或服务。',btn('重置搜索','jump(5)'))
}
function photo(i){return i===1?'geo-pets.png':'geo-family.png'}
function shop(){
 if(!s&&status[active]===2)return unavailable()
 if(active===3)return '<div class="cover"><div>'+sub('成都 · 花艺')+'<h1>鹿鸣花艺</h1><p>'+addresses[3]+' · 10:00 – 19:00</p>'+primary('预约咨询',s?'':'book()')+'</div>'+art()+'</div>'+link('返回名录','jump(5)')
 return studio().replace('class="hero"','class="hero" style="background-image:url('+photo(active)+')"').replaceAll('太古里店',shops[active]).replaceAll('青禾摄影',brand).replaceAll('成都',city).replace('锦江区东街 18 号',addresses[active]).replace('家庭摄影',business)
}
function book(){
 pop('预约咨询',sub(nameOf(active))+'<p>留下联系方式，方便门店与你确认档期。演示请使用虚构信息。</p>'+field('您的称呼','怎么称呼你')+field('联系电话','方便回电的号码')+'<label>咨询需求（选填）<textarea placeholder="预约日期、人数或其他需求"></textarea></label>','提交预约',()=>{
 let [user,phone]=values()
 if(!user||!/^[0-9+() -]{7,20}$/.test(phone)||phone.replace(/[^0-9]/g,'').length<7)return fail('请填写称呼和有效的联系电话。')
 pop('预约需求已提交',tag('模拟提交成功')+'<p>实际预约时间以门店确认为准。本次演示不会发送或保存个人信息。</p>')
 })
}
function unavailable(){return empty(s?'找不到这个页面':'这张名片已下线',s?'请检查链接是否完整，或在名录中查找商家。':'门店信息和预约入口暂不可用。',primary('浏览商家名录',go(5)))}
function explain(){pop('本页设计思路','<h2>'+pages[n]+'</h2><p>'+ideas[n]+'</p><section>独立评审稿 · 示例数据<p>顶部可切换异常与角色状态。搜索筛选、跨页跳转、图片和反馈均为设计提案，未接入实际服务。</p></section>')}
function draw(){
 document.body.classList.toggle('shop',n===6)
 $('nav').innerHTML=pages.map((x,i)=>(groups[i]?'<small>'+groups[i]+'</small>':'')+'<a href="#'+i+'" onclick="event.preventDefault();active=0;jump('+i+')" '+(i===n?'aria-current="page"':'')+'>'+icon(i)+x+'</a>').join('')
 $('header').innerHTML=link('设计说明','explain()')+' / '+pages[n]+'<small>交互评审 · 示例数据</small><select aria-label="切换样稿状态" onchange="jump(n,this.selectedIndex,t)">'+modes[n].split(' ').map((x,i)=>'<option '+(s===i?'selected':'')+'>'+x+'</option>').join('')+'</select>'
 if(n===3&&s===6)restricted=true
 let content=n===0||n===4?board(n===4):n<4?assistant():n===5?directory():n===6?shop():unavailable()
 $('article').innerHTML='<div class="wrap"><div class="'+(n>0&&n<4||n===6?'narrow':'')+'">'+content+'</div></div>'
 refresh();if(n===5&&!s)findStore();if(innerWidth<801&&n!==6)$('nav [aria-current]').scrollIntoView({inline:'center',block:'nearest'})
}
function init(){let [i,a,b]=location.hash.slice(1).split('-').map(Number);jump(pages[i]?i:0,a||0,b||0)}
onhashchange=init;init()
