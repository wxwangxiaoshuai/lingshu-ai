
function governance(){
 if(sc===28)return empty('暂无托管名片','商家创建名片后将在这里显示。')
 return row('<h1>托管域治理</h1>'+push+tag(sc===16?'只读视角':'合规风控','blue'))+tabs(['托管名片页','脱敏信源图谱'],0,'platformTab')+
 row('<h2>公开范围与风险</h2>'+push+btn('查看处置记录','logs()'))+
 '<div class="row tools"><input type="search" aria-label="搜索门店" placeholder="搜索门店名称或路径" oninput="adminRows(this.value)"></div><div id="adminRows"></div>'
}
function adminRows(q=''){
 $('#adminRows').innerHTML=shops.map((x,i)=>({...x,i})).filter(x=>(x.public.name+x.public.path).includes(q)).map(x=>'<div class="auditrow">'+row(badge('青')+'<div><b>'+esc(x.public.name)+'</b><p>/'+esc(x.public.path)+' · 门店 00'+(x.i+1)+'</p></div>')+'<div>'+plans[plan]+'<p>'+ (x.unsafe?'待复核':'合规通过')+'</p></div><div>'+statusTag(x)+'<p>30 天读取 '+x.hits+' 次</p></div>'+row(link('详情','adminDetail('+x.i+')')+(sc===16?'':btn(x.block?'解除下线':'紧急下线','risk('+x.i+')',x.block?'':'link danger')))+'</div>').join('')||empty('未匹配到门店','请更换搜索条件。')
}
function platformTab(i){jump(7+i)}
function logs(){pop('处置记录',adminLogs.map(x=>section(esc(x.name),esc(x.text)+'<p>商家已收到模拟通知</p>')).join('')||'暂无处置记录')}
function adminDetail(i){let x=shops[i];pop(esc(x.public.name),statusTag(x)+section('访问状态','/'+esc(x.public.path)+'<p>套餐　'+plans[plan]+'　·　近 30 天读取 '+x.hits+' 次</p>')+section('收录检查',(x.unsafe?'待复核':'合规通过')+'　·　基础资料 '+complete(x.public)+' / 4<p>'+(visible(x)?'已加入站点地图与公开名录':'不在站点地图与公开名录')+'</p>'))}
function risk(i){
 let x=shops[i]
 if(sc===16)return
 pop(x.block?'解除风控下线':'紧急下线名片',sub(esc(x.public.name))+'<p>/'+esc(x.public.path)+'</p>'+note(x.block?'恢复原发布状态，仍需符合套餐与合规要求。':'立即停止公开访问，移出名录并通知商家。搜索平台移除索引需要时间。')+'<label>处置原因<textarea id="why" maxlength="300"></textarea></label>',x.block?'确认解除':'确认紧急下线',()=>{
 if(val('why').length<2)return fail('请填写至少两个字的具体原因。')
 x.block=!x.block;adminLogs.unshift({name:x.public.name,text:(x.block?'下线 · ':'解除 · ')+val('why')});update('已记录处置并模拟通知商家')
 },!x.block)
}
function graph(){
 let rows=['zhihu.com','mp.weixin.qq.com','baijiahao.baidu.com','sohu.com'].map((d,i)=>({d,count:([86,62,45,19][(i+industry+engine)%4]+industry*5+engine)*(windowId?3:1),form:['问答','图文','测评','对比'][i]})).sort((a,b)=>b.count-a.count)
 return '<h1>托管域治理</h1>'+tabs(['托管名片页','脱敏信源图谱'],1,'platformTab')+
 row(sel('industry',['摄影','家装','企业服务'],industry,'industry=this.selectedIndex;draw()','行业')+sel('engine',engines,engine,'engine=this.selectedIndex;draw()','引擎')+sel('days',['近 30 天','近 90 天'],windowId,'windowId=this.selectedIndex;draw()','窗口')+push+link('样本说明','sample()'))+section('哪些来源更常被引用？','<p>偏好内容　'+rows[0].form+'　·　样本 '+rows.reduce((m,x)=>m+x.count,0)+' 次引用</p>'+rows.map((x,i)=>'<div class="chart">'+row(badge(x.d[0].toUpperCase())+'<div>'+x.d+'<small>'+x.form+'　·　权重 '+(x.count/rows[0].count).toFixed(2)+'</small></div>')+'<div class="track"><i style="width:'+x.count*100/rows[0].count+'%"></i></div><b>'+x.count+' 次</b></div>').join(''))
}
function sample(){pop('信源统计口径','仅显示按行业和引擎汇总的域名及内容形式，隐去商家和原始回答。样稿使用相对引用量演示权重，正式权重以平台聚合为准。')}
function directory(){
 if(sc===25)return empty('暂时没有开放收录的商家','请稍后再来。')
 return '<div class="cover"><div>'+sub('认证商家名录')+'<h1>发现身边的好店</h1><p>先看服务与作品，再联系门店。</p></div>'+art()+'</div>'+
 '<div class="row tools"><input id="find" type="search" aria-label="查找门店" placeholder="门店、服务或地址" oninput="dirPage=0;findStore()">'+sel('cityFilter',['全部城市',...new Set(shops.map(x=>x.public.city))],0,'dirPage=0;findStore()','城市')+sel('typeFilter',['全部行业','摄影','企业服务','通用品牌'],0,'dirPage=0;findStore()','行业')+'</div><div id="catalog"></div>'
}
function findStore(){
 let items=shops.map((x,i)=>({...x,i})).filter(x=>visible(x)&&(!idx('cityFilter')||x.public.city===val('cityFilter'))&&(!idx('typeFilter')||x.public.template===idx('typeFilter')-1)&&(x.public.name+x.public.addr+x.public.biz).includes(val('find')))
 $('#catalog').innerHTML=items.length?'<div class="directory">'+items.slice(dirPage*2,dirPage*2+2).map(x=>'<div>'+(x.public.template?art():'<img src="'+photo(x.i)+'" alt="家庭摄影示例作品">')+'<h2>'+esc(x.public.name)+'</h2><p>'+esc(x.public.city+' · '+x.public.addr)+'</p>'+link('查看名片 ↗','si='+x.i+';originInfo=null;jump(10)')+'</div>').join('')+'</div>'+foot(btn('上一页',dirPage?'dirPage--;findStore()':'')+(dirPage+1)+' / '+Math.ceil(items.length/2)+btn('下一页',(dirPage+1)*2<items.length?'dirPage++;findStore()':'')):empty('没有匹配的门店','只展示已开放收录的名片。',btn('重置筛选','draw()'))
}
function expert(){
 const names=['AI 搜店诊断与竞品反查','品牌名片结构化建模','高权重平台内容成稿','意图词与 ROI 策略','地图一致性体检']
 return '<div class="cover"><div>'+sub('数字员工　/　全域获客')+'<h1>'+(plan?'GEO 增长专家':'AI 总管家')+'</h1><p>总管家负责快速查询和首次体检。增长专家负责建页、分析与分发。</p></div>'+art()+'</div>'+
 section('总管家可以直接回答',row(btn('这个月获客表现如何？','summaryCard()')+btn('做一次搜店首诊','cold()')))+section('专业技能 · 5 项',names.map((x,i)=>'<div class="queue"><b>0'+(i+1)+'　'+x+'</b><small>'+['查回答和引用','核对事实与转化','起草后人工确认','筛选有效问题','核对四个平台'][i]+'</small>'+link(!plan?'升级解锁':'开始任务 →',plan?['probe()','editStore()','createDraft()','jump(0)','jump(2)'][i]:'billing()')+'</div>').join(''))
}
function summaryCard(){wide('AI 总管家 · 获客摘要',metrics()+foot(btn('查看完整战报','jump(0)')))}
