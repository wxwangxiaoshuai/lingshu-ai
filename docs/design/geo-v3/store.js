
const templates=['本地到店服务','企业与专业服务','通用品牌']
const fields={name:'门店或品牌名称',city:'城市',biz:'主营简介',addr:'地址或服务范围',hours:'服务时间',path:'访问路径',code:'企微活码',form:'预约表单',memo:'需求备注',phone:'门店电话',gift:'专属口令',benefit:'到店礼遇',template:'行业模板',price:'服务项目',cost:'参考价',detail:'包含内容',team:'团队与资质',review:'口碑或案例',faq:'常见问题回答',trust:'信任指标',cert:'核验信息'}
const complete=x=>[x.name,x.biz,x.city&&x.addr,x.phone||x.code||x.form].filter(Boolean).length
const stateOf=x=>x.block?'风控下线':x.paused?'降级保护':x.unsafe&&!x.live?'合规保护':visible(x)?'开放收录':'预览保护'
const statusTag=x=>tag(stateOf(x),x.block?'danger':visible(x)?'green':'amber')
function anchors(){
 let x=current()
 if(x.missing)return empty('尚未生成名片','使用经营画像与已确认的知识库资料生成预览。',primary('生成名片','current().missing=false;editStore()'))
 return (x.proposed?note(row('经营画像更新了营业时间，待核对后同步。'+push+link('查看变更','applyFacts()'))):'')+
 row('<h2>官方品牌名片页</h2>'+push+btn('同步设置','autoSetup()')+primary('编辑与转化配置','editStore()'))+
 '<div class="asset"><img alt="门店示意封面" src="'+photo(si)+'"><div>'+row('<b>'+esc(x.name)+'</b>'+statusTag(x))+'<p>p.lingshu.ai/'+esc(x.path)+'</p>'+row('基础资料 '+complete(x)+' / 4　·　增强区块 '+[x.trust,x.price,x.team,x.review,x.faq].filter(Boolean).length+' / 5　·　近 30 天读取 '+x.hits+' 次')+'<p>最近读取　今天 10:32　'+(x.code?'企微':'')+(x.form?'　预约':'')+(x.phone?'　电话':'')+'</p></div></div>'+
 row(btn('查看门面','preview()')+(visible(x)?link('打开公开页 ↗','jump(10)'):'')+push+(x.pending?tag('等待审批','amber'):x.block?link('查看原因','blockedStore()'):primary(operator()?'提交审批':x.live?'核对并同步':'申请上线','requestSync()')))+
 section('名片带来的咨询',row('企微打开 '+x.click[0]+' 次　·　拨号点击 '+x.click[1]+' 次'+push+link('查看线索','crm()'))+'<p>点击仅表示咨询意向，不计作已添加好友、已接通或入池线索。</p>')+
 (x.previousPath?section('旧地址已保留','/'+esc(x.previousPath)+' → /'+esc(x.path)+'　·　模拟永久跳转'):'')+section('已绑定的事实来源','经营画像　·　门店资料与营业时间　　知识库　·　拍摄服务说明'+foot(link('查看引用与补充资料','editStore(1)')))
}
function applyFacts(){if([33,34].includes(sc))return;let x=current();x.hours='10:30 – 19:30';x.proposed=false;x.dirty=true;if(x.auto&&!operator()&&!x.unsafe&&visible(x)&&complete(x)===4){x.public={...x.public,hours:x.hours};draw();flash('已按自动保鲜设置同步营业时间')}else jump(4)}
function autoSetup(){if(operator())return pop('同步设置','运营仅可提交审批。');pop('合规通过后自动保鲜','<p>仅对已上线门店的画像和知识库变更生效。合规未通过时暂停同步，转人工核对。</p>'+check('允许合规通过后自动更新公开信息','auto',current().auto),operator()?'':'确认设置',()=>{current().auto=checked('auto');update('同步设置已更新')})}
function blockedStore(){pop('平台已暂停公开访问','请核对平台通知并联系管理员复核。恢复前不会开放收录。')}
let work
function editStore(tab=0){
 work={...current()}
 editTab(tab,false)
}
function editTab(tab,collect=true){
 if(collect)readForm()
 const x=work
 const entry=k=>input(fields[k],k,x[k])
 const group=keys=>'<div class="pair">'+keys.split(' ').map(entry).join('')+'</div>'
 const text=[
 '<p>来源　经营画像 · 门店档案。四项基础资料完整后方可申请上线。</p><label>行业模板　'+sel('template',templates,x.template)+'</label>'+group('name city biz addr hours path')+'<small>访问地址　p.lingshu.ai / 品牌 / 分店。修改后旧网址将重定向。</small>',
 '<p>以下均为示例资料。清空无依据的字段即可隐藏对应区块。参考价单位为元。</p>'+group('price cost detail team review faq')+(x.hasProof?check('展示经营画像中的四项信任指标','trust',x.trust)+check('展示已核验的主体信息','cert',x.cert):note('尚无核验记录与经营指标，相关区块自动隐藏。'))+(x.hasProof?section('知识库 · 服务说明','<p>示例原文「家庭纪实含 12 张精修，两套造型。」</p>'+btn('确认引用此条','useQuote()')):''),
 '<p>仅为本店设置。请选择至少一种访客联系方式。</p>'+row('<div class="qrMini">'+codeArt(x)+'</div><div>'+entry('code')+'<label class="fileView">选择本地活码图片<input type="file"  accept="image/png,image/jpeg,image/webp" onchange="setImage(this)"></label>'+row(btn('替换示例活码','replaceCode()')+link('移除','clearCode()'))+'</div>')+'<small>仅在本机预览，不上传。支持 PNG、JPEG 或 WebP，最大 5 MB。</small>'+group('phone gift benefit')+check('开启预约表单 · 称呼与电话必填','form',x.form)+check('显示选填咨询需求','memo',x.memo)+'<p>口令用于内容线索匹配，保存并上线后在本店生效。</p>'
 ]
 wide('编辑名片 · '+esc(current().name),tabs(['基础信息','信任与服务','转化配置'],tab,'editTab')+text[tab]+foot(link('预览草稿','draftPreview('+tab+')')),'保存草稿',()=>{
 readForm()
 if(!/^[a-z0-9-]{2,64}(\/[a-z0-9-]{1,64})?$/.test(x.path)||/^(api|directory|health|assets|robots|sitemap|favicon)(\/|$)/.test(x.path)||shops.some((a,i)=>i!==si&&a.path===x.path))return fail('请在基础信息中填写未占用的英文小写路径，避开保留地址。')
 if(!x.code)x.image='';if(x.gift&&shops.some((a,i)=>i!==si&&a.gift===x.gift))return fail('该口令已被其他门店使用，请使用独立口令。');if(x.code&&shops.some((other,i)=>i!==si&&other.code===x.code))return fail('请使用本店独立活码。');if(!x.name||x.cost&&!/^\d{1,7}$/.test(x.cost))return fail('请填写门店名称并检查参考价是否为正整数。')
 Object.assign(current(),x,{dirty:true,pending:false,proposed:false,unsafe:/绝对|全城第一|最强/.test(JSON.stringify(Object.keys(fields).map(k=>x[k])))})
 update('草稿已保存，公开信息未改变')
 })
}
function useQuote(){$('#detail').value='12 张精修 · 两套造型'}
function codeArt(x){return x.image?'<img alt="本店活码" width="130" src="'+x.image+'">':x.code?qr():'未绑定'}
function setImage(el){
 let file=el.files[0]
 if(!file)return
 if(!['image/jpeg','image/png','image/webp'].includes(file.type)||file.size>5242880)return fail('请选择 5 MB 以内的图片。')
 work.image=URL.createObjectURL(file);$('#code').value=file.name;$('.qrMini').innerHTML=codeArt(work)
}
function clearCode(){work.image='';$('.qrMini').textContent='未绑定';$('#code').value=''}
function replaceCode(){work.image='';$('.qrMini').innerHTML=qr();$('#code').value='顾问 '+(si+1)+' · 新活码 '+Date.now().toString().slice(-3)}
function readForm(){for(let k in fields){let el=$('dialog #'+k);if(el)work[k]=k==='template'?el.selectedIndex:el.type==='checkbox'?el.checked:el.value.trim()}}
function draftPreview(tab){readForm();wide('草稿预览',front(work,true),'返回编辑',()=>editTab(tab,false))}
function preview(){wide('名片预览',(plan?'':note(trialCopy)+btn('查看升级方案','billing()'))+front(current(),true))}
function requestSync(){
 let x=current()
 if(x.block)return blockedStore()
 if(!paid()||x.paused)return billing()
 if(complete(x)<4||x.unsafe)return pop('请先修订名片',x.unsafe?'存在未核实的宣传表述。请检查并移除绝对化承诺。':'请补齐名称、主营、城市及地址或服务范围，并配置至少一种联系方式。','编辑资料',()=>editStore())
 if(operator()){x.pending=true;jump(1);flash('已提交给老板或店长审批');return}
 jump(4)
}
function syncCard(){
 let x=current(),keys=Object.keys(fields).filter(k=>x[k]!==x.public[k])
 const format=(k,v)=>k==='template'?templates[v]:typeof v==='boolean'?v?'开启':'关闭':esc(v||'未填写')
 if([33,34].includes(sc))return note('历史确认单已关闭，不可再次操作。');if(!keys.length&&x.proposed&&!x.unsafe&&!x.pending)return '<h1>营业时间发生变化</h1><p>画像建议将营业时间更新为 10:30 – 19:30。</p>'+primary('生成差异清单','applyFacts()')
 return row(sub('名片更新 · '+esc(x.name))+push+(x.unsafe?tag('合规待修订','danger'):tag('广告法合规通过')))+'<h1>'+(keys.length?'核对 '+keys.length+' 项变更':'确认公开信息')+'</h1><p>p.lingshu.ai/'+esc(x.path)+'</p>'+
 (keys.length?keys:['name','biz','addr','hours']).map(k=>'<div class="diff"><small>'+fields[k]+'</small><del>'+format(k,x.live?x.public[k]:'')+'</del><i>→</i><b>'+format(k,x[k])+'</b></div>').join('')+
 '<p>基础资料 '+complete(x)+' / 4　·　'+(x.block||x.paused||x.unsafe||!paid()||complete(x)<4?'暂不可收录':'确认后开放收录')+'</p>'+
 (sc===33||sc===34?note('历史确认单已关闭。'):foot(btn('预览名片','preview()')+link('修订','editStore()')+push+btn('暂不更新','deferSync()')+primary(operator()?'提交审批':'确认同步上线','commitSync()')))
}
function deferSync(){current().pending=false;jump(1);flash('已暂缓，公开版本保持不变')}
function commitSync(){if([33,34].includes(sc))return;
 let x=current()
 if(operator()||!paid()||x.block||x.paused||complete(x)<4||x.unsafe)return requestSync()
 if(!x.live&&shops.filter(visible).length>=[0,1,10,Infinity][plan])return billing()
 x.public=Object.fromEntries(Object.keys(fields).map(k=>[k,x[k]]));if(x.public.path!==x.path)x.previousPath=x.public.path;x.public.image=x.image;x.live=true;x.pending=x.dirty=false
 jump(1);flash('✓ 已确认并同步上线')
}
function opening(text){
 const time=text.match(/(\d{2}):(\d{2}).*?(\d{2}):(\d{2})/)
 if(!time)return ''
 const hm=new Intl.DateTimeFormat('en-GB',{timeZone:'Asia/Shanghai',hour:'2-digit',minute:'2-digit'}).format(new Date())
 return hm>=time[1]+':'+time[2]&&hm<time[3]+':'+time[4]?tag('营业中'):tag('休息中','muted')
}
function front(x,previewing=false){
 const local=!x.template&&x.name.startsWith('青禾')
 const action=(a,fn,p=false)=>(p?primary:btn)(a,previewing?'':fn)
 const main=x.code?action('添加企业微信顾问','consult()',true):x.form?action('在线预约','book()',true):x.phone?action('一键拨号','dial()',true):''
 const anchor=(a,key)=>'<a href="#'+key+'" onclick="event.preventDefault();this.closest(&quot;.site&quot;).querySelector(&quot;#'+key+'&quot;).scrollIntoView({behavior:&quot;smooth&quot;})">'+a+'</a>'
 return '<div class="site"><div class="studio">'+(x.name.startsWith('青禾')?'<svg width="37" height="44" viewBox="0 0 40 48" fill="none" stroke="#304e39" stroke-width="1.65"><path d="M12 45Q23 27 21 7M21 19Q12 12 20 2Q28 12 21 19M20 27Q9 26 6 12Q19 16 20 27M20 27Q21 15 36 11Q34 24 20 27M16 36Q4 33 2 23Q13 25 16 36M16 36Q25 25 34 27Q29 36 16 36"/></svg>':badge(esc(x.name[0]||'店')))+'<div><b>'+esc(x.name)+'</b><small>'+(x.cert?'认证商家　·　':'')+esc(x.city)+'</small></div>'+push+(x.price?anchor('项目价目','services'):'')+(x.team?anchor(local?'团队':'企业资质','staff'):'')+(x.review?anchor(local?'口碑':'案例','caseStudy'):'')+(x.faq?anchor('常见问题','questions'):'')+main+'</div>'+
 (local?'<div class="hero" style="background-image:url('+photo(si)+')"><div><span>'+esc(x.city)+'　／　'+esc(x.hours)+'</span><h1>趁今天，<br>拍张全家福。</h1>'+esc(x.biz)+'<br>'+action('咨询拍摄档期　↗',x.code?'consult()':x.form?'book()':x.phone?'dial()':'')+'</div></div>':'<div class="cover"><div>'+sub(templates[x.template])+'<h1>'+esc(x.biz)+'</h1><p>'+esc(x.addr)+'</p></div>'+art()+'</div>')+
 (x.trust?'<div class="proof">'+[['8 年','服务经验'],['2,680','累计服务家庭'],['7 天','交付周期'],['98%','回访满意度']].map(([a,b])=>'<div><b>'+a+'</b><small>'+b+'</small></div>').join('')+'</div>':'')+
 '<div class="split"><div>'+row((x.cert?tag('主体已核验'):'')+'<span>'+esc(x.city+' · '+x.addr)+'</span>')+
 (x.price?'<section id="services">'+sub('01　/　服务与参考价')+row('<h2>'+esc(x.price)+'</h2>'+push+'<b class="blue">'+(x.cost?'¥'+esc(x.cost)+' 起':'咨询报价')+'</b>')+'<p>'+esc(x.detail)+'</p></section>':'')+
 (x.team?'<section id="staff">'+sub('02　/　'+(local?'服务团队':'资质与能力'))+'<h2>'+esc(x.team)+'</h2></section>':'')+
 (x.review?'<section id="caseStudy">'+sub('03　/　'+(local?'顾客回访':'服务案例'))+'<blockquote>'+esc(x.review)+'</blockquote></section>':'')+
 (x.faq?'<section id="questions"><h2>常见问题</h2><details open><summary>需要预留多少时间？</summary><p>'+esc(x.faq)+'</p></details></section>':'')+
 '</div><div class="contact card"><h2>'+esc(x.name)+'</h2><p>'+esc(x.hours)+'　'+opening(x.hours)+'</p>'+(x.benefit?'<b>'+esc(x.benefit)+'</b>':'')+(x.gift?'<p>咨询时请说「'+esc(x.gift)+'」</p>':'')+main+(x.form&&x.code?action('在线预约到店时段','book()'):'')+(x.phone&&(x.form||x.code)?action('一键拨号　'+esc(x.phone),'dial()'):'')+'</div></div>'+foot((x.cert?'官方认证品牌主页　·　':'')+'由灵枢提供托管')+'</div>'
}
function consult(){
 const x=current(),a=x.public;if(!a.code||!visible(x))return;x.click[0]++
 pop('添加企业微信顾问','<div style="text-align:center">'+sub(esc(a.name))+(sc===19?note('活码加载失败，请改用预约或电话。'):'<div class="visitor">'+codeArt(a)+'</div><p>'+(a.image?'请使用微信扫码添加本店顾问':esc(a.code)+' · 示意码不可扫描')+'</p>')+(a.gift?'<p>添加后发送「'+esc(a.gift)+'」</p>':'')+row((a.form?btn('预约咨询','book()'):'')+(a.phone?btn('拨打电话','dial()'):'')+(sc===19?btn('重试','sc=0;consult()'):''))+'</div>')
}
function dial(){current().click[1]++;pop('拨打门店电话','<h2>'+esc(current().public.phone)+'</h2><p>演示到系统拨号确认前为止，不拨出真实电话。</p>')}
async function phoneDigest(phone){return Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(phone)))).join('-')}
function book(){
 const x=current(),a=x.public
 pop('预约到店时段',sub(esc(a.name))+input('您的称呼','who')+input('联系电话','tel','','tel')+input('期望时间','slot','','datetime-local')+(a.memo?input('咨询需求（选填）','remark'):'')+'<small>请使用虚构信息。实际到店时间以顾问确认为准。</small>','提交预约',async()=>{
 if(!val('who')||!/^1\d{10}$/.test(val('tel'))||!val('slot'))return fail('请填写称呼、11 位手机号和期望时间。')
 if(!visible(x)||sc===27)return pop('该门店已下线','无法接收新预约。','浏览其他门店',()=>jump(9))
 if(sc===21||sc===22){fail(sc===21?'提交过于频繁，请稍后重试。':'网络中断，信息已保留，请重试。');sc=0;return}
 const key=await phoneDigest(val('tel'))
 if(sc===20||leads.some(l=>l.i===si&&l.key===key))return pop('已收到你的预约','同一门店近期已有相同电话的预约，无需重复提交。')
 leads.unshift({i:si,word:originInfo?.word||'直接访问',memo:a.memo?val('remark'):'',who:val('who').slice(0,1)+'**',key,source:originInfo?.source||'直接访问',stage:0,money:0,age:0,slot:val('slot'),gift:a.gift})
 pop('预约需求已提交','<p>'+esc(a.name)+'　'+esc(val('slot'))+'</p>顾问将与你确认时间。演示不会实际发送。')
 })
}
