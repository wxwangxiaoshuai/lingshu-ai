
const channels=['微信公众号','知乎','百家号','今日头条','小红书','搜狐号','抖音图文'],platforms=['高德地图','百度地图','大众点评','抖音门店']
const article=()=>articles[articleId]
let trialDraft=false
function makeArticle(c,i,state,z){
 let x=shops[i]
 return {i,c,state,title:z?z.text:['成都家庭照怎么选？拍摄前先问这三件事','亲子写真费用清单','家庭照外景选址指南'][c]||'家庭纪实拍摄指南',body:['预约之前，先说说一家人想要的照片。','选择摄影馆，建议先看三项服务。','如何安排家庭摄影？'][c%3]+x.name+'提供'+x.biz+'。'+(x.detail||'')+(x.gift?' 咨询请说「'+x.gift+'」。':''),code:x.gift,url:state==='已发布'?'https://example.org/article/'+(c+1):'',word:z?.text||'',expiry:0}
}
function createDraft(i,which=0){
 if(!funds())return
 if(!plan&&trialDraft)return billing()
 let z=terms[i]||own()[0]
 wide('起草渠道内容',sub(esc(current().name))+'<h2>'+esc(z?.text||'品牌介绍')+'</h2><p>推荐知乎问答与公众号图文。依据近 30 天同业信源和本店已确认资料生成。</p><div class="pair">'+channels.map((x,j)=>check(x+(j>2?' · 图文包':''),'ch'+j,j===which)).join('')+'</div>'+section('引用与归因','经营画像　·　'+esc(current().biz)+'<p>知识库　·　'+esc(current().detail)+'　口令　'+esc(current().gift)+'</p>'),'生成并检查合规',()=>{
 let picks=channels.map((_,j)=>j).filter(j=>checked('ch'+j))
 if(!picks.length||(!deep()&&picks.length>1))return fail('请选择渠道，批量分发需全能增长小队及以上。')
 if(!plan)trialDraft=true
 articles.unshift(...picks.map(j=>makeArticle(j,si,sc===14?'待修订':'待确认',z)))
 articleId=0;jump(picks.length>1?2:5)
 })
}
function openArticle(i){articleId=i;si=article().i;jump(5)}
function distribution(){
 let list=articles.filter(a=>a.i===si)
 return row('<h2>分发队列</h2>'+push+primary('起草新稿','createDraft()'))+
 (list.length?list.map(a=>'<div class="queue">'+row(badge(channels[a.c][0])+'<div><b>'+esc(a.title)+'</b><p>'+channels[a.c]+'　·　'+esc(a.code||'无口令')+'　·　'+(a.state==='待修订'?'合规拦截':'合规通过')+'</p></div>')+tag(a.state,['待修订','发布失败'].includes(a.state)?'danger':a.state==='已发布'?'green':'amber')+btn(a.url?'查看链接':a.c>2?'图文包':a.state==='待确认'?'核对发布':'查看详情','openArticle('+articles.indexOf(a)+')')+'</div>').join(''):empty('还没有稿件','选择顾客问题，从经营资料生成第一篇内容。',btn('选择问题','jump(0)')))+
 (current().template===0?section('地图与点评核查',poi()):'')
}
function poi(){
 let x=current(),num=x.fixed.filter(v=>v===true).length
 if(!paid())return link('升级查看四平台差异','billing()')
 if(sc===35)return note('平台暂未响应。'+btn('重试','sc=0;draw()'))
 return row('<div class="value">'+num+' / 4</div> 平台信息一致'+push+btn('重新核查','auditMap()'))+'<div class="track"><i style="width:'+num*25+'%"></i></div>'+platforms.map((p,i)=>'<div class="queue"><b>'+p+'</b>'+(x.fixed[i]==='pending'?tag('待复核','amber'):x.fixed[i]?tag('已一致'):tag(['地址不一致','电话过期','','营业时间缺失'][i],'amber'))+link('核对资料','poiItem('+i+')')+'</div>').join('')
}
function auditMap(){if(!funds())return;if(current().fixed.includes('pending'))return pop('重新核查','再次比对已标记修改的项目。'+foot(btn('模拟仍有差异','resolveMap(false)')),'模拟复核一致',()=>resolveMap(true));pop('门店信息核查完成',esc(current().name)+' · 对照经营画像，发现 '+current().fixed.filter(x=>!x).length+' 处待处理。<p>仅生成修改建议，不会直接修改外部平台。</p>')}
function resolveMap(ok){current().fixed=current().fixed.map(x=>x==='pending'?ok:x);update(ok?'复核通过':'仍有差异，请核对外部平台')}
function poiItem(i){
 let x=current(),standard=[x.name,x.addr,x.phone,x.hours,x.biz]
 const text=standard.join('，')
 wide(platforms[i]+' · 核查清单','<div class="diff"><small>字段</small><small>平台展示</small><i></i><small>门店标准</small></div>'+standard.map((v,j)=>'<div class="diff"><small>'+['名称','地址','电话','营业','主营'][j]+'</small><span>'+esc(x.fixed[i]!==true&&j===i+1?['东街 16 号','旧号码','一致','未填写'][i]:v)+'</span><i>→</i><b>'+esc(v)+'</b></div>').join('')+section('标准修改文案','<p id="standard">'+esc(text)+'</p>'+link('复制标准文案','copyText(document.getElementById(&quot;standard&quot;).textContent)')),x.fixed[i]?'':'已在平台修改',()=>{x.fixed[i]='pending';update('已标记修改，等待重新核查')})
}
function publishCard(){
 let a=article()
 if(!a||a.i!==si)return empty('没有待查看的稿件','依据已确认的门店事实起草。',primary('起草新稿','createDraft()'))
 let head=row(badge(channels[a.c][0])+'<div><b>'+channels[a.c]+' · '+esc(current().name)+'</b><small style="display:block">'+esc(a.word||'经营画像与知识库')+'</small></div>'+push+(a.state==='待修订'?tag('合规拦截','danger'):tag('广告法与平台合规通过')))
 let paper='<div class="paper">'+row('<div><h2>'+esc(a.title)+'</h2><p>'+esc(a.body)+'</p></div><img src="'+photo(si)+'" alt="示例封面">')+row('<small>口令　'+esc(a.code||'无')+'</small>'+push+link('查看事实来源','facts()'))+'</div>'
 if(sc===34)return head+paper+tag('历史记录 · 只读','muted');if(['已取消','已超时','已发布','发布失败','仅存草稿'].includes(a.state))return head+paper+tag(a.state,a.state==='发布失败'?'danger':'blue')+foot(a.url?link('查看发布链接','showUrl()')+tag('跟踪收录中','blue'):btn('重新发起','restart()'))

 if(a.state==='扫码验证'||a.state==='扫码过期'){
 if(operator()||!paid()||!quota)return head+paper+note('验证已暂停，请由有权限的负责人核对套餐与群发次数。')
 return head+'<div class="scan"><h2>公众号管理员验证</h2><p>'+esc(a.title)+'</p>'+(a.state==='扫码过期'?note('验证码已失效，请刷新。'):qr()+'<p>发布验证示意码 · 无法真实扫描</p>')+btn('刷新二维码','refreshCode()')+'</div>'+foot(btn('取消任务','endArticle(0)')+btn('重新发起','restart()')+primary('模拟扫码通过',a.state==='扫码验证'?'endArticle(1)':''))
 }
 if(a.edit)return head+input('标题','headline',a.title)+'<label>正文<textarea id="body">'+esc(a.body)+'</textarea></label><p id="issue" class="error"></p>'+foot(btn('撤销微调','article().edit=false;draw()')+primary('保存并重新检查','checkDraft()'))
 if(a.state==='待修订')return head+paper+note('标题与正文含未核实的绝对化承诺，已停止发布。')+section('建议改写','<p>标题　删除排名承诺，改为顾客问题。<br>正文　保留有依据的服务内容，删除保证性描述。</p>')+foot(btn('自行修改','editArticle()')+primary('采用改写并复核','rewrite()'))
 if(!operator()&&paid()&&a.c<3&&(sc===11||!a.c&&!quota))return head+paper+note(sc===11?'桌面端离线，待重连后核对发布。':'今日群发次数已用完。')+foot(btn('人工图文包','manualPack()')+(sc===11?primary('模拟重连','sc=0;draw()'):btn('仅存草稿','sendPost(true)')))
 let control=operator()?a.state==='已送审'?tag('等待老板或店长审批'):primary('提交审批','sendReview()'):!paid()?primary('升级后发布','billing()'):a.c>2?primary('确认并领取图文包','manualPack()'):btn('取消','endArticle(0)')+(a.c?'':btn('仅存草稿','sendPost(true)'))+primary(a.c?'确认发布':'确认正式群发','sendPost(false)')
 return head+paper+(a.edited?tag('已修改并复核'):'')+(a.c===0&&!operator()&&paid()?note('将直接推送至公众号粉丝，发出后不可撤回。广告法与平台合规已通过，今日剩余群发次数：'+quota+' 次。'):'')+foot(link('行内微调','editArticle()')+push+control)
}
function facts(){let x=current();pop('稿件事实来源',section('门店经营画像',esc(x.name+' · '+x.biz))+section('知识库 · 服务说明',esc(x.detail||'无可引用信息')))}
function editArticle(){article().edit=true;draw()}
function checkDraft(){let a=article();if(!val('headline')||!val('body')){$('#issue').textContent='标题与正文不能为空。';return}
 Object.assign(a,{title:val('headline'),body:val('body'),edit:false,edited:true,state:/第一|绝对|百分百|最强/.test(val('headline')+val('body'))?'待修订':'待确认'});draw()}
function rewrite(){let a=article();a.title='家庭写真怎么选？';a.body=current().biz+'。预约前请确认拍摄时长与交付内容。';a.state='待确认';a.edited=true;draw()}
function sendReview(){article().state='已送审';draw();flash('已通知店长与老板')}
function restart(){article().state='待确认';draw()}
function sendPost(save){
 if(operator()||!paid()||article().state==='待修订')return
 if(sc===11)return pop('发布设备离线','可以使用人工图文包，或恢复连接后重新核对。'+foot(btn('转为人工分发','manualPack()')),'模拟重连',()=>{sc=0;update()})
 if(!save&&!article().c&&!quota)return pop('今日群发次数已用完','可将当前稿件保存为草稿。','仅存草稿',()=>{closeBox();sendPost(true)})
 if(save){article().state='仅存草稿';draw();return}
 if(!article().c){article().state='扫码验证';draw()}else endArticle(1)
}
function endArticle(ok){if(operator()||!paid()||sc===34||ok&&!article().c&&!quota)return;let a=article();a.state=ok?'已发布':'已取消';if(ok){a.url='https://example.org/post/'+(articleId+1);if(!a.c)quota=Math.max(0,quota-1)}draw()}
function refreshCode(){let a=article();if(Date.now()<a.expiry)return flash('刷新过于频繁，请 15 秒后再试');a.expiry=Date.now()+15000;a.state='扫码验证';draw();flash('已取得新的验证示意码')}
function manualPack(){
 let a=article()
 wide('合规图文包','<div class="paper"><h2>'+esc(a.title)+'</h2><p>'+esc(a.body)+'</p><img alt="示例封面" src="'+photo(si)+'"></div>'+row(btn('复制图文文案','copyPack()')+'<a href="'+photo(si)+'" download>下载示例封面</a>')+input('回填已发布链接','url'),'登记回链',()=>{
 try{let u=new URL(val('url'));if(!['http:','https:'].includes(u.protocol))throw Error();a.url=u.href;a.state='已发布';update('回链已登记，等待收录')}catch{fail('请填写有效的公开网页地址。')}
 })
}
function copyPack(){let a=article();copyText(a.title+'\n'+a.body)}
function showUrl(){pop('发布链接','<p class="address">'+esc(article().url)+'</p>仅演示回链跟踪，不访问外部网页。','复制链接',()=>copyText(article().url))}
