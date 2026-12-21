
const pages=['搜索与诊断','名片与转化','分发与地图','搜店体检卡','名片同步卡','发布审批卡','增长专家','托管域治理','信源图谱','商家名录','公开名片','访问异常']
const titles=['AI 搜店诊断与搜索词','官方品牌名片页','内容分发与地图核查']
const groups={0:'全域获客',3:'AI 工作台',7:'平台治理',9:'访客体验'}
let originInfo=null,fromAnswer=false
function jump(i){
 closeBox();oldView=n;n=i
 if(n===5&&article()?.i!==si)articleId=articles.findIndex(a=>a.i===si)
 if(n===9)dirPage=0
 if(n===10&&!fromAnswer)originInfo=null;fromAnswer=false
 history.replaceState(null,'','#'+i+'-'+sc)
 draw();window.scrollTo(0,0)
}
function switchStore(i){si=i;filter='';scope=0;tested=current().tested||[];partial=!!current().partial;cloud=!!current().cloud;articleId=articles.findIndex(a=>a.i===si);draw()}
function changeRole(i){role=i;draw()}
function board(){
 let x=current()
 let head='<div class="mast">'+row('<h1>AI 搜索获客</h1>'+(shops.length>1?sel('stores',stores(),si,'switchStore(this.selectedIndex)','当前门店'):'')+push+btn('预览官方名片页','preview()')+primary('发起 AI 搜店首诊','cold()'))+'</div>'
 if(sc===1)return head+empty('开始了解顾客眼里的你','还没做过 AI 搜店体检。基于现有门店资料，3 分钟查清豆包、DeepSeek、元宝对你的真实推荐情况。',primary('开始 3 分钟 AI 搜店首诊','cold()'))
 if(sc===7&&!retained)head+=note('套餐已调整为轻量获客组（含 1 家门店正式收录）。请在 7 天内指定保留的主力门店，其余门店将自动切回未收录保护状态，历史资料完整保留。'+btn('选择保留门店','retain()'))
 if(sc===7)head+=note('已暂停定时巡检。历史 40 词保留，前 15 个启用词可手动探测。')
 if(sc===8||sc===29)head+=note((sc===8?'续费宽限期已结束，公开收录已暂停。':'订阅到期，7 天宽限期内仍可续费。')+btn('续费恢复','billing()'))
 if(!plan&&trialSpent)head+=note(trialCopy+link('查看套餐','billing()'))
 if(sc===11)head+=note('前台电脑已离线，真实探测与自动发布受限。')
 if(x.block)head+=note('平台已暂停该门店公开访问，请联系管理员复核。')
 if(x.pending&&!operator())head+=note('有一条名片变更等待确认。'+btn('去核对','jump(4)'))
 return head+metrics()+tabs(titles,n,'jump')+[keywords,anchors,distribution][n]()
}
function assistant(){
 return '<div class="narrow">'+row('<svg width="32" height="32"><use href="#logo1"/></svg><b>'+(plan?'GEO 增长专家':'AI 总管家')+'</b><small>'+esc(current().name)+'</small>'+push+link('切换任务','jump(6)'))+'<div class="report">'+[report,syncCard,publishCard][n-3]()+'</div>'+row(link('← 返回获客工作台','jump('+(n-3)+')')+push+(n===3&&visible(current())?link('模拟访客从 AI 回答进入名片 ↗','fromSearch()'):''))+'</div>'
}
function fromSearch(){fromAnswer=true;originInfo={word:(tested[0]||own()[0])?.text,source:cloud?'云端检索':'豆包'};jump(10)}
function unavailable(){return empty(n===11?'找不到这个页面':'这张名片暂不可访问',n===11?'请检查地址或通过名录查找门店。':'可浏览其他已开放的门店。',primary('浏览商家名录','jump(9)'))}
function guide(){
 wide('934 · 交互评审','<p>本地模拟。左侧按角色分区，顶部场景选择会重置演示数据。切换门店、角色或页面保留当前进度。所有图片、指标、回执均为样例。</p>'+[
 ['首诊 → 预览 → 升级','新商家只填三项资料，体验版只能免费首诊一次。','takeScenario(1)'],
 ['名片配置 → 审批 → 获客','调整企微活码和服务资料，保存草稿后审批同步。','jump(1);editStore(2)'],
 ['意图词 → 分发 → 回链','查看存证，按引用结构起草；非自动渠道领取图文包。','jump(0)'],
 ['运营提交 → 老板审批','运营送审后从顶部切换老板，无需重置场景。','takeScenario(5);jump(5)'],
 ['预约 → 线索 → 归因','从回答进入公开页，提交后返回工作台查看归因。','jump(3)'],
 ['降级 → 保留主店','40 词、4 店，选店后保留历史。','takeScenario(7)'],
 ['治理 → 下线 → 恢复','同一门店在公开名录同步变化。','jump(7)']
 ].map(([a,b,c])=>section(a,row('<span>'+b+'</span>'+push+link('演示 →',c)))).join(''))
}
function draw(){
 document.body.classList.toggle('shop',n===10)
 $('nav').innerHTML=pages.map((x,i)=>(groups[i]?'<small>'+groups[i]+'</small>':'')+'<a href="#'+i+'" onclick="event.preventDefault();jump('+i+')" '+(n===i?'aria-current="page"':'')+'>'+icon([0,2,3,1,2,3,4,4,0,5,6,7][i])+x+'</a>').join('')
 $('header').innerHTML=link('评审路线','guide()')+'<small>第三版　·　仅演示</small>'+push+(n<7?link(plans[plan],'billing()')+sel('role',labels,role,'changeRole(this.selectedIndex)','角色'):'')+sel('scene',scenarios,sc,'takeScenario(this.selectedIndex)','场景')+link('重置','takeScenario(0)')
 let view=sc===17&&n!==10?'<div aria-busy="true"><h2>正在读取经营数据…</h2>'+[75,85,60,78].map(w=>'<section><div class="track" style="width:'+w+'%"></div></section>').join('')+foot(btn('模拟加载完成','takeScenario(0)'))+'</div>':sc===18&&n!==10?empty('数据加载失败','网络连接已中断。',primary('重新加载','takeScenario(0)')):n<3?board():n<6?assistant():n===6?expert():n===7?governance():n===8?graph():n===9?directory():n===10&&visible(current())?front(current().public):unavailable()
 $('article').innerHTML='<div class="wrap">'+view+'</div>'
 if($('#termList'))termRows()
 if($('#catalog'))findStore()
 if($('#adminRows'))adminRows()
 $('#returnBar')?.remove()
 if(n===10)document.body.insertAdjacentHTML('beforeend','<div id="returnBar">'+link('← 返回交互评审','jump(1)')+' · 示例资料　'+link('查看线索中心','crm()')+'</div>')
 if(innerWidth<801&&n!==10)$('nav [aria-current]').scrollIntoView({block:'nearest',inline:'center'})
}
function init(){let [a,b]=location.hash.slice(1).split('-').map(Number);seed(scenarios[b]?b:0);jump(pages[a]?a:0)}
onhashchange=init;init()
