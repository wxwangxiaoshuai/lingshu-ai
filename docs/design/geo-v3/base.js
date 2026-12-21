const $=s=>document.querySelector(s)
const btn=(name,fn,c='')=>`<button type="button" class="${c}" ${fn?'onclick="'+fn+'"':'disabled'}>${name}</button>`,go=i=>'jump('+i+')',set=i=>'s='+i+';draw()',primary=(a,b)=>btn(a,b,'primary'),mark=x=>'<span class="mark">'+x+'</span>',row=x=>'<div class="row">'+x+'</div>',push='<span class="push"></span>',note=x=>'<div class="notice">'+x+'</div>',field=(a,b)=>`<label>${a}<input placeholder="${b}"></label>`
const store='青禾摄影 · 太古里店',title='成都家庭照怎么选？拍摄前先问这三件事',words=['成都太古里附近哪家适合拍全家福？','成都亲子写真一般多少钱？','拍家庭照选室内还是外景？','成都儿童摄影哪家口碑好？','青禾摄影和南山影像怎么选？','成都哪里能拍宠物合照？']
const tag=(x,c='green')=>`<span class="dot ${c}" style="--dot:currentColor">${x}</span>`
function closeBox(){$('dialog').close()}
function qr(){return '<svg width="130" viewBox="0 0 25 25" fill="var(--ink)">'+Array.from({length:625},(_,i)=>Math.sin(i*i*73+Math.floor(i/25)*53)>0?'<rect x="'+i%25+'" y="'+Math.floor(i/25)+'" width="1" height="1"/>':'').join('')+[ [0,0],[18,0],[0,18] ].map(([x,y])=>'<path transform="translate('+x+' '+y+')" fill-rule="evenodd" d="M0 0h7v7H0zM1 1h5v5H1zM2 2h3v3H2z"/>').join('')+'</svg>'}
const paths=['M3 18V9m6 9V4m6 14v-6m6 6V7','M16 16l5 5M18 10a8 8 0 1 1-16 0 8 8 0 1 1 16 0','M2 5h20v14H2zM6 10h4v4H6zM14 10h4m-4 4h3','M3 11L21 3l-7 18-3-8zM11 13L21 3','M12 2L3 6v6q1 6 9 10 8-4 9-10V6zM8 12l3 3 5-6','M3 6h18M3 12h18M3 18h18','M3 10l2-7h14l2 7Q18 14 15 10Q12 14 9 10Q6 14 3 10M5 13v8h14v-8','M12 7v6m0 4v.1M22 12a10 10 0 1 1-20 0 10 10 0 1 1 20 0','M12 22S4 14 4 9a8 8 0 1 1 16 0q0 5-8 13M15 9a3 3 0 1 1-6 0 3 3 0 1 1 6 0','M12 6v6l4 2M22 12a10 10 0 1 1-20 0 10 10 0 1 1 20 0','M4 3h5l1 5-3 2q2 5 7 7l2-3 5 1v5Q5 23 3 4z']
function icon(i){return '<svg width="18" height="18" viewBox="0 0 24 24"><path d="'+paths[i]+'"/></svg>'}
const esc=x=>String(x).replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;').replaceAll('"','&quot;')
const link=(a,b)=>btn(a,b,'link'),badge=x=>'<span class="badge">'+x+'</span>',sub=x=>'<div class="eyebrow">'+x+'</div>'
function flash(x){clearTimeout(timer);$('#toast934').textContent=x;timer=setTimeout(()=>$('#toast934').textContent='',2800)}
function pop(a,b,action='',fn='',danger=false){
 const d=$('dialog')
 d.innerHTML=`<form><h2>${a}</h2>${b}<p class="error" role="alert"></p><footer><button type="button" onclick="closeBox()">${action?'取消':'关闭'}</button>${action?btn(action,'void 0',danger?'danger':'primary').replace('type="button"','type="submit"'):''}</footer></form>`
 d.querySelector('form').onsubmit=e=>{e.preventDefault();if(fn)fn()}
 d.className="";d.setAttribute('aria-labelledby','modalTitle');const heading=d.querySelector('h2');heading.id='modalTitle';heading.tabIndex=-1;if(!d.open)d.showModal();heading.focus({preventScroll:true});d.scrollTop=0
}
function values(){return [...document.querySelectorAll('dialog input,dialog textarea')].map(x=>esc(x.value.trim()))}
function fail(x){$('dialog .error').textContent=x}
function ring(rate){return `<svg class="ring" viewBox="0 0 110 110" aria-label="提及率 ${rate}%"><circle cx="55" cy="55" r="47" fill="none" stroke="var(--wash)" stroke-width="9"/><circle cx="55" cy="55" r="47" fill="none" stroke="var(--signal)" stroke-width="9" stroke-linecap="round" pathLength="100" stroke-dasharray="${rate} 100" transform="rotate(-90 55 55)"/><path d="M55 23v7M23 55h7M80 55h7M55 80v7" stroke="var(--edge)" stroke-width="2"/><circle cx="55" cy="55" r="17" fill="var(--selected)"/><circle cx="55" cy="55" r="7" fill="var(--brand)"/></svg>`}
function art(kind=0){return `<svg viewBox="0 0 240 130" fill="none" aria-hidden="true"><path d="M10 99Q70 48 126 82T232 76V119H10Z" fill="var(--wash)"/><g stroke="var(--signal)" stroke-width="2" stroke-linejoin="round"><path d="M24 106H220M52 106V64H118V106M60 65V48H108V65M128 106V34L173 18V106M186 106V61H204V106" fill="var(--selected)"/><path d="M66 78H78V90H66ZM91 78H103V106H91ZM139 43H159M139 55H159M139 67H159M139 79H159"/><circle cx="68" cy="30" r="9" fill="var(--accent)" stroke="none"/></g>${kind?'<circle cx="164" cy="72" r="34" fill="white" stroke="var(--action)" stroke-width="4"/><path d="M188 96l26 26M151 72h26" stroke="var(--action)" stroke-width="5" stroke-linecap="round"/>':''}</svg>`}
function empty(a,b,c=''){return '<div class="empty">'+art(1)+'<h2>'+a+'</h2><p>'+b+'</p>'+c+'</div>'}
function data(...cells){return '<div class="data">'+cells.map(x=>'<div>'+x+'</div>').join('')+'</div>'}
function photo(i){return i===1?'geo-pets.png':'geo-family.png'}

const input=(label,id,val='',type='text')=>`<label>${label}<input id="${id}" type="${type}" value="${esc(val)}"></label>`
const sel=(id,items,index=0,fn='',desc='选择')=>`<select aria-label="${desc}" id="${id}" onchange="${fn}">${items.map((x,i)=>`<option ${i===index?'selected':''}>${esc(x)}</option>`).join('')}</select>`
const val=id=>$('#'+id).value.trim(),idx=id=>$('#'+id).selectedIndex
const check=(label,id,on)=>`<label class="check"><input id="${id}" type="checkbox" ${on?'checked':''}> ${label}</label>`
const checked=id=>$('#'+id).checked
const tabs=(items,i,fn)=>'<div class="tabs">'+items.map((x,j)=>`<button aria-pressed="${i===j}" onclick="${fn}(${j})">${x}</button>`).join('')+'</div>'
const foot=x=>'<footer>'+x+'</footer>',section=(a,b)=>'<section><h2>'+a+'</h2>'+b+'</section>'
function wide(...args){pop(...args);$('dialog').className='wide'}
function update(msg){closeBox();draw();if(msg)flash(msg)}
async function copyText(text){
 try{await navigator.clipboard.writeText(text);if($('dialog').open)$('dialog .error').innerHTML=tag('已复制');else flash('已复制')}
 catch{pop('复制内容','<textarea readonly>'+esc(text)+'</textarea><p>选中内容后按系统复制快捷键。</p>');$('dialog textarea').select()}
}
const plans=['体验版','轻量获客组','全能增长小队','企业版'],labels=['老板','店长','运营'],engines=['豆包','DeepSeek','腾讯元宝'],categories=['同城推荐','品类对比','避坑口碑','核心服务']
const scenarios=['日常经营','新商家 · 无资料','体验版 · 首诊后','轻量版 · 单店','企业版 · 多店','运营 · 提交审批','店长 · 门店管理','降级 · 7 天宽限','订阅过期 · 已停收录','积分不足','月度词次耗尽','桌面离线','部分成功 · 待接管','全部未发出','合规未通过','名片资料缺失','管理端只读','加载中','请求失败','活码加载失败','重复预约','预约限流','预约网络中断','扫码过期','发布失败','空名录','首诊 · 全部提及','预约页已下线','空治理列表','到期 · 续费宽限','空内容队列','名片未生成','词位已满','审批已超时','只读历史','地图库暂不可用','体验版 · 已有画像','名片 · 企业服务','名片 · 通用品牌','名片 · 无增强资料','公众号 · 次数用完']
const trialCopy='官方名片页已就绪（含门店信息与预约入口），当前处于未收录保护状态。升级轻量获客组（¥199/月）一键开启全网 AI 收录、自动巡检与首篇纠偏稿发布。'
let n=0,sc=0,plan=2,role=0,si=0,shops=[],terms=[],articles=[],leads=[],used=36,timer,period=1,model=0,engine=0,industry=0,windowId=0,selected=0,articleId=0,cloud=false,trialSpent=false,retained=false,queued=false,scheduled=true,dirCity=0,dirType=0,dirPage=0,oldView=0,adminLogs=[],filter='',scope=0,quota=1
const current=()=>shops[si],cap=()=>[5,15,60,300][plan],limit=()=>[0,30,300,2000][plan],paid=()=>plan>0&&sc!==8,deep=()=>plan>=2&&paid(),operator=()=>role===2,stores=()=>shops.map(x=>x.name)
const visible=x=>x.live&&!x.block&&!x.paused&&paid(),amount=x=>'¥'+x.toLocaleString('zh-CN')
function seed(k){
 tested=[];partial=false;trialDraft=false;originInfo=null;sc=k;role=k===5?2:k===6?1:0;plan=[1,2,26,36].includes(k)?0:[3,7].includes(k)?1:k===4?3:2
 si=selected=articleId=dirCity=dirType=dirPage=scope=0;period=1;model=0;filter='';queued=retained=false;scheduled=deep();trialSpent=k===2||k===26;cloud=!plan;adminLogs=[];quota=k===40?0:1
 used=k===10?limit():plan===1?8:plan?36:0
 shops=['太古里','天府','玉林','桐梓林'].map((x,i)=>{
 let a={name:'青禾摄影 · '+x+'店',city:'成都',biz:'家庭摄影、亲子写真与宠物合影',addr:['锦江区东街 18 号','高新区天府大道 92 号','武侯区玉林路 16 号','武侯区桐梓林路 6 号'][i],hours:'10:00 – 19:00',path:['qinghe/tgl','qinghe/tf','qinghe/yl','qinghe/tzl'][i],phone:'028-XXXX '+(1068+i),code:'青禾顾问 '+(i+1),form:true,memo:true,gift:['青禾家庭照','天府合影','玉林相册','桐梓林写真'][i],benefit:'预约到店赠一张精修照片',template:0,price:'家庭纪实摄影',cost:'899',detail:'90 分钟拍摄 · 12 张精修 · 两套造型',team:'林禾 · 家庭摄影师',review:'孩子慢慢放松下来，拍到了我们平时相处的样子。',faq:'建议预留两小时，方便换装、休息和拍摄。',trust:true,cert:true}
 if([37,38,39].includes(k)&&!i)Object.assign(a,{template:k===37?1:2,name:k===37?'澄川工业设计':'松庭工作室',biz:k===37?'产品设计与小批量打样':'创意设计与品牌咨询',addr:'成都 · 全国服务',code:'项目顾问',price:k===39?'':'方案咨询',cost:'',detail:'按项目范围报价',review:k===39?'':'案例 · 生活用品系列产品外观设计',team:k===39?'':'产品设计与工程联合团队',trust:false,cert:k!==39,faq:'请提前一个工作日联系顾问。',gift:'',benefit:'',path:'studio'})
 if(k===14&&!i)a.biz='全城第一家庭摄影';if(k===1)Object.assign(a,{name:'待补充',biz:'',addr:'',hours:'',city:'',template:2,trust:false,cert:false,team:'',price:'',cost:'',detail:'',review:'',faq:'',phone:'',code:'',gift:'',benefit:''})
 if(k===15&&!i)Object.assign(a,{addr:'',phone:'',code:'',form:false})
 return {...a,hasProof:k!==1,public:{...a},live:!!plan&&![14,15,31].includes(k)&&(i<2||k===7),block:false,paused:k===8,dirty:false,auto:false,pending:false,unsafe:k===14&&!i,click:[0,0],hits:[824,462,80,42][i],fixed:[false,false,true,false],proposed:!i&&k!==15,missing:k===31}
 })
 if(plan<2&&k!==7)shops=shops.slice(0,1)
 terms=[];leads=[]
 shops.forEach((x,i)=>{
 let count=k===1?0:k===7?10:k===32?15:!plan?5:6
 for(let j=0;j<count;j++)terms.push({i,text:j<6?words[j].replace('太古里',(x.name.split(' · ')[1]||'成都店').slice(0,-1)):'成都摄影套餐 '+j+' 怎么选？',type:[0,3,1,2,1,0][j%6],rival:j%2?'晴日摄影':'南山影像',ranks:[[0,0,0],[0,0,0],[2,1,3],[1,2,1],[3,2,2],[2,1,1]][j%6],views:[52,34,96,83,152,63][j%6],off:false})
 if(plan&&k!==1)for(let j=0;j<[18,10,4,2][i];j++)leads.push({i,word:terms.filter(x=>x.i===i)[[2,3,5][j%3]]?.text,soft:j%4===1,stage:j%5===0?2:j%3===0?1:0,money:j%5===0?1800+j*100:0,age:j*2,last:terms.filter(t=>t.i===i)[[3,5,2][j%3]]?.text,source:engines[j%3],who:'访客 '+(i+1)+'0'+(j+1)})
 })
 articles=[1,30].includes(k)?[]:channels.slice(0,3).map((_,i)=>makeArticle(i,0,i?'已发布':'待确认'))
 if(!plan)articles=[];if(k===14)Object.assign(articles[0],{title:'全城第一摄影馆',body:'保证百分百满意。'});if(articles.length){articles[0].state=({14:'待修订',23:'扫码过期',24:'发布失败',33:'已超时',34:'已发布'})[k]||'待确认'}
}
function takeScenario(k){
 seed(k)
 let target=({1:0,2:3,7:0,8:1,10:0,11:0,12:0,13:0,14:5,15:1,16:7,19:10,20:10,21:10,22:10,23:5,24:5,25:9,26:3,27:10,28:7,29:0,30:2,31:1,32:0,33:5,34:5,35:2,36:0,37:10,38:10,39:10,40:5})[k]??n
 jump(target)
}
function billing(){
 wide('套餐与用量','<p>当前为'+plans[plan]+' · 模拟演示，不发生扣费。</p>'+plans.map((x,i)=>section(x+'　'+['¥9.9','¥199 / 月','¥599 / 月','¥1,999+ / 月'][i],row('<span>'+['5 词 · 仅预览 · 免费首诊 1 次','15 词 · 1 店 · 30 词次 / 月','60 词 · 10 店 · 300 词次 / 月','300+ 词 · 不限门店 · 2,000+ 词次 / 月'][i]+'</span>'+push+(role?'联系老板':i>plan?btn('模拟升级','upgrade('+i+')'):i===plan?tag('当前套餐'):'')))).join('')+foot(role?'请联系老板管理订阅。':primary(sc===8||sc===29?'模拟续费并恢复':'模拟充值积分','upgrade(plan)')))
}
function upgrade(i){plan=i;sc=0;retained=false;shops.forEach(x=>x.paused=false);update('权益已更新，请重新发起操作')}
function funds(){if(sc===9||sc===8){pop(sc===9?'积分余额不足':'订阅已到期','已在执行前停止，没有扣费。','查看套餐',billing);return false}return true}
function retain(){
 if(role)return pop('仅老板可选店','请联系老板指定保留的门店。')
 wide('保留一家主力门店','<p>7 天后按近 30 天线索数优先，同分按访问量自动选择。其他名片保留历史，停止收录。</p>'+shops.map((x,i)=>section(x.name,row('线索 '+leads.filter(l=>l.i===i&&l.age<=30).length+' 条　访问 '+x.hits+' 次'+push+btn('选择此店','chooseStore('+i+')')))).join('')+foot(btn('模拟宽限期结束','chooseStore(0)')))
}
function chooseStore(i){pop('确认保留 '+esc(shops[i].name),'其余门店转为保护状态。巡检配置保留，定时任务暂停。','确认保留',()=>{si=i;shops.forEach((x,j)=>x.paused=i!==j);retained=true;terms.sort((a,b)=>Number(b.i===i)-Number(a.i===i));tested=[];partial=false;update('已保留主力门店')})}
