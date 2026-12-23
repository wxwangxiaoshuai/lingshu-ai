const $=s=>document.querySelector(s),modal=$('dialog')
const esc=v=>String(v).replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('"','&quot;')
const btn=(label,action,style='')=>`<button class="${style}" ${style==="on"?'aria-pressed="true"':""} onclick="${action}">${label}</button>`
const pick=(label,id,items,value,action='')=>`<select aria-label="${label}" id="${id}" onchange="${action}">${items.map(x=>`<option ${x===value?'selected':''}>${esc(x)}</option>`).join('')}</select>`
const pairs=items=>'<dl>'+Object.entries(items).map(([k,v])=>`<dt>${k}</dt><dd>${esc(v)}</dd>`).join('')+'</dl>'
const scenes=['实时托管','活码与入口','接入与规则','应急透支','额度用尽','未接入','权限异常','体验沙箱','总管家','配额已满','单店','店长','余额为零','合规拦截']
const stores=['全部门店','朝阳旗舰店','望京体验店'], agents=['','张敏','王伟']
const states=['待人工','AI 托管','人工接管','好友欢迎语','已达发送上限','已结束']
const types=['企微好友活码','微信客服入口']
const rows=[
 ['春季保洁咨询',1,1,'抖音短视频',68,'首单立减 50 元'],
 ['官网在线咨询',1,2,'官网首页',114,'免费估价'],
 ['望京前台台卡',0,2,'门店海报',23,'到店礼'],
 ['社区团购咨询',1,1,'社区团购',32,'免费测量'],
 ['朝阳门店台卡',0,1,'到店咨询',8,'']]
const people=[
 ['林女士',0,0,'140 平还能再优惠吗？想跟店长聊聊。','全屋深度保洁怎么收费？','100㎡ 以内 398 元，两位保洁师约 3.5 小时完成，包含厨房除油和卫生间除垢。','A','您好，我是朝阳店长张敏。您家 140㎡，方便说一下几室几卫吗？我帮您核算首单优惠后的费用。'],
 ['陈先生',1,1,'周六下午三点可以吗？','周末能预约吗？','可以提前预约，您希望几点上门？','B','我帮您确认周六下午三点的排班，请问小区在哪里？'],
 ['周小姐',2,3,'好的，周日带家人来看。','周日营业吗？','周日上午九点开门，欢迎到店。','A','周日见，到店前给我留言就好。'],
 ['孙女士',3,2,'欢迎语已送达 · 1.4 秒','','','B'],
 ['赵先生',4,1,'已发送顾问活码，等待回复','想找顾问详细沟通。','已发您顾问活码，扫码即可联系。','A'],
 ['吴女士',5,3,'谢谢，已收到报价。','可以发报价吗？','报价已发出，请查收。','C']]
const original=people.map(p=>p[1])
let mode=0,tab=0,store=0,selected=0,filter=-1,query='',typeFilter='',step=0
const scoped=i=>!store||rows[i][2]===store
const count=k=>people.filter(p=>scoped(p[2])&&p[1]===k).length
const debt=()=>mode===3?18:mode===4?50:0
function scene(i){
 const previous=mode
 mode=i;tab=i===9?1:i===11?2:i<3?i:0;store=[10,11].includes(i)?1:0
 if(previous===13||i===13)people[1][1]=i===13?0:1
 if(i===4)people.forEach(p=>{if(p[1]===1)p[1]=0})
 else if(i===0)people.forEach((p,j)=>p[1]=original[j])
 selected=i===13?1:0;step=0;filter=-1;query=typeFilter='';render()
}
function go(i){tab=i;if(mode<3||mode===8)mode=i;render()}
const paths=['M3 13h4l3-9 4 16 3-9h4','M12 7v6m0 3v1M12 2a10 10 0 1 0 .01 0','M3 20v-6m6 6V9m6 11V5m6 15V2','M4 13l5 5L20 6']
function metrics(){
 return '<div class="metrics">'+['AI 接待中','待人工接管','今日入池线索','企微连接'].map((t,i)=>`<div class="metric"><svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" class="${i===1&&count(0)||i===3&&mode===6?'warn':i>1?'good':''}"><path d="${i===3&&mode===6?paths[1]:paths[i]}"/></svg><div>${t}<b style="${i===1&&count(0)?'color:#ad5900':''}">${[count(1),count(0),store?[0,12,6][store]:18,mode===6?'需授权':'已连接'][i]}</b></div></div>`).join('')+'</div>'
}
function banner(){
 if(mode===6)return `<div class="note warn row"><b class="push">微信客服权限已失效，请在企微后台重新授权后检测。</b>${btn('重新检测连接','checkAccess()')}</div>`
 if(mode===12)return `<div class="note warn row"><div class="push"><b>算力积分已用完 · 应急额度剩余 50 点</b><small>仅保障进行中的微信客服回复。已暂停意向提取，好友欢迎语和线索入池不受影响。</small></div>${btn('立即充值','recharge()')}</div>`
 if(!debt())return ''
 return `<div class="note warn row"><div class="push"><b>${mode===3?'算力余额不足，已启用私域应急透支（已用 18/50 点），建议及时充值避免聊单转人工。':'应急额度已用尽（50/50 点），AI 回复已暂停，待回复会话已转人工。'}</b><small>${mode===3?'仅保障进行中的微信客服回复。':''}暂停提取新意向，线索入池和好友欢迎语照常运行。</small></div>${btn('立即充值','recharge()')}</div>`
}
function render(){
 $('nav').innerHTML='<small>原型预览</small>'+scenes.map((t,i)=>btn(t,`scene(${i})`,mode===i?'on':'')).join('')
 document.querySelectorAll('aside button').forEach((b,i)=>b.classList.toggle('on',i===(mode===8?0:1)))
 const tabs=scenes.slice(0,3).map((t,i)=>btn(t+(!i&&count(0)?` <em>${count(0)}</em>`:''),`go(${i})`,tab===i?'on':'')).join('')
 const title='<h1>私域中心</h1>'
 if([5,7,8].includes(mode)){$('article').innerHTML=mode===8?assistant():title+(mode===7?sandbox():`<div class="center"><h2>连接企业微信，开始接待客户</h2><p>同步客服与成员后，可创建渠道入口并开启 AI 托管。</p>${btn('前往接入企业微信','connect()','primary')}</div>`);return}
 const action=[btn('同步企微状态','sync(this)'),btn('＋ 新建活码 / 入口','edit()','primary'),mode===11?'':btn('同步成员与标签','sync(this)')][tab]
 $('article').innerHTML=`<header>${title}<div class="push">${[10,11].includes(mode)?'':pick('门店','store',stores,stores[store],'store=this.selectedIndex;render()')}</div>${action}</header>${banner()}${metrics()}<div class="tabs">${tabs}</div>${tab===2?rules():tab===1?codes():desk()}`
 if(!tab)list()
 $('nav .on')?.scrollIntoView({block:"nearest",inline:"nearest"})
}
function desk(){
 return `<div class="desk"><div class="rail"><input aria-label="搜索客户或渠道" type="search" name="customer" autocomplete="off" value="${esc(query)}" placeholder="搜索客户或渠道…" oninput="query=this.value;list()"><div class="chips"></div><div id="people"></div></div><div class="thread"></div><div class="context"></div></div>`
}
function list(){
 $('.chips').innerHTML=['全部','待人工','AI 托管','人工接管','好友欢迎语','发送上限','已结束'].map((x,i)=>btn(x,`filter=${i-1};list()`,filter===i-1?'on':'')).join('')
 const ids=people.map((_,i)=>i).filter(i=>{
 const [n,k,r]=people[i];return scoped(r)&&(filter<0||filter===k)&&(n+rows[r][3]+rows[r][0]).includes(query.trim())
 }).sort((a,b)=>(people[b][1]===0)-(people[a][1]===0))
 if(!ids.includes(selected))selected=ids[0]
 $('#people').innerHTML=ids.map(i=>{
 const [n,k,r,msg]=people[i]
 return `<button aria-pressed="${selected===i}" class="person ${selected===i?'on':''}" onclick="selected=${i};list()"><div><time>${17-i}:04</time><b>${n}</b><small>${msg}</small><small><span style="color:${['#975000','#0065ce','#00735e','#475b74','#b52f31','#475b74'][k]}" class="state">${k===3?'只读':states[k]}</span> · ${k===3?'好友活码':'微信客服'} · ${rows[r][3]}</small></div></button>`
 }).join('')||btn('清除筛选',"query='';filter=-1;render()",'link')
 if(!ids.length){$('.thread').innerHTML='<div class="center">没有匹配的会话</div>';$('.context').innerHTML='';return}
 thread(selected)
}
function thread(i){
 const [name,k,r,msg,ask,answer,grade,tip]=people[i],[entry,,s,src,,gift]=rows[r],agent=agents[s]
 const id='wm_demo_0'+(i+1),used=k===4?5:1
 const head=`<header><div class="push"><h2>${name} <em class="${k===1?'good':k===0?'':'blue'}">${states[k]}</em></h2>${btn(id+' ⧉',`copy('${id}')`,'link')}</div>${k<3?btn(k===1?'暂停 AI 人工接管':'交回 AI 托管',`toggle(${i})`,'primary'):''}</header>`
 const chat=`<small>${name}　${17-i}:01</small><div class="bubble">${ask}</div><div class="right"><small>AI 企微客服　${17-i}:02</small></div><div class="bubble reply">${answer}<small>引用 · ${['门店价目表','预约说明','营业时间','', '顾问名片','报价单'][i]}</small></div><div class="right"><small>${sessionTagStatus(i)}</small></div>${k===4?'':`<div class="bubble">${msg}</div>`}`
 const receipt=`<div class="note good">欢迎语已送达 · 1.4 秒 · 0 积分</div><div class="bubble">${esc(sentWelcome)}</div>接洽顾问 · ${agent}<p>加好友后的 1v1 私聊请在企业微信原生端进行。</p>`
 const reason=mode===13&&i===1&&k===0?'报价承诺未通过合规检查，消息未发出':mode===4&&k===0?'积分不足':i===0&&k===0?'客户要求店长报价':'员工已接管'
 const note=k===4?'本轮已达微信客服 5 条消息发送上限，AI 已暂停自动外发，待客户回复后自动刷新，或前往企业微信继续跟进。':k===0||k===2?`<b>人工接管静音中 · 剩余 ${k===0?116:120} 分钟</b><br>${reason}，已通知${agent}。在微信客服回复可顺延 2 小时。`:''
 $('.thread').innerHTML=head+`<div class="stream">${k===3?receipt:chat}${note?`<div class="note warn">${note}</div>`:''}</div>`
 $('.context').innerHTML=`<h3>线索档案</h3>${pairs({来源渠道:src,入口名称:entry,线索意向:grade+' 级',承诺福利:gift,归属门店:stores[s]})}${btn('在线索中心查看 ↗',`profile(${i})`,'link')}<hr>${k===3?'好友欢迎语 · 只读':k===5?'本次接待已结束':`<h3>微信客服窗口</h3>${pairs({'48 小时窗口':'剩余 47 小时',本轮已发:used+' / 5 条',合规检查:'已通过'})}`}${tip?`<div class="suggest"><h3>✦ 建议回复</h3><p>${tip}</p>${btn('复制建议回复',`copy(people[${i}][7])`)}</div>`:''}`
}
