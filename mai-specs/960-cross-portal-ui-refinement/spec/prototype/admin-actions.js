const fieldOps=(name,value='')=>'<label>'+name+(Array.isArray(value)?'<select>'+options(value)+'</select>':name.includes('原因')||name.includes('正文')||name.includes('文本')?'<textarea rows="3">'+escOps(value)+'</textarea>':'<input value="'+escOps(value)+'">')+'</label>'
const fields=spec=>'<div class="opFields">'+spec.map(([n,v])=>fieldOps(n,v)).join('')+'</div>'
const groupOps=(...items)=>'<div class="endOps">'+items.map(s=>op(s,'outline')).join('')+'</div>'
function tenantBody(i,r){
 const head=tabs(['基本信息','算力积分','订阅与权益'],i,'tenant')
 if(i===0)return head+cols.slice(1).map((t,j)=>pair(t,r[j+1])).join('')+groupOps(r[4]==='正常'?'风控冻结':'解冻','强制下线')
 if(i===1)return head+stats(['净可用积分='+r[6].split(' ')[0],'在途冻结=120','透支负债=0','7日临期=800'])+
 '<div class="opBlock"><h2>活跃积分桶构成（扣减顺位：结转 → 月赠 → 加油包）</h2><div class="bucketBar" role="img" aria-label="结转桶 14%，月赠桶 56%，加油包 30%"><span style="width:14%;background:#00af9a"></span><span style="width:56%;background:#1564e4"></span><span style="width:30%;background:#6ea8ff"></span></div><div class="bucketLegend"><span><i style="background:#00af9a"></i>结转桶 1,600</span><span><i style="background:#1564e4"></i>月赠桶 6,500</span><span><i style="background:#6ea8ff"></i>加油包 3,500</span></div></div>'+
 groupOps('人工调账','校准余额')+
 box('账本明细',tabs(['活跃分桶','变动流水（含财务口径）','在途冻结'],0,'ledger')+'<div id="ledger">'+pair('结转桶 · 2026-12-31 到期','1,600 积分')+pair('月赠桶 · 2026-12-31 到期','6,500 积分')+pair('永久加油包 · 长期有效','3,500 积分')+'</div>')
 return head+pair('当前套餐',r[2])+pair('业务状态',r[3])+pair('当前周期','2026.11.15 — 2026.12.14')+pair('企业定制覆写','默认标准权益（可人工覆盖数字员工白名单）')+groupOps('人工延期','线下开通')+box('权益发放记录',pair('本期权益','已发放 · 6,500 积分'))
}
function orderBody(r){
 const amount=r[2].split(' / ')[0]
 const flow=(name,id,channel,remain)=>box(name+' · '+channel,pair('支付流水',id)+pair('剩余可退',remain)+op('发起退款','textAct','退款'+id))
 return stats(['应付='+amount,'已退='+r[2].split(' / ')[1],'履约='+r[4]])+
 (r[3]==='待支付'?groupOps('改价'):flow('主支付','P'+r[0].slice(-4),'微信支付',r[0].endsWith('8102')?'¥479':amount))+
 (r[5]==='极端双付'?flow('重复支付','D8105','支付宝','¥100'):'')+
 box('退款记录',r[0].endsWith('8102')?pair('原路退回 · 已完成','¥120'):'暂无退款')+
 (r[4]==='履约失败'?groupOps('重试履约'):r[5]!=='—'?groupOps('标记人工已处置'):'')
}
function editor(cmd,r){
 const n=cmd==='编辑'||cmd==='配置'?r[0].split('~')[0]:''
 const choose=(items,v)=>[...new Set([v,...items].filter(Boolean))]
 if(moduleKey==='billing')return tabNo?fields([['规则名称',n],['计费模式',choose(['按词元','按次','按时长','按页'],n&&r[1])],['扣分策略',['按成本加价','固定积分','平台承担']],['失败策略',['失败免扣','照常计费']],['倍率/折数（如 1.5 倍 = 15,000 bps）','1.5'],['峰谷时段计价',['全天统一价','启用峰谷折扣（00:00–08:00 5 折）']],['版本说明']])+groupOps('毛利试算'):fields([['商品名称',n],['商品编码',n?r[0].split('~')[1]:''],['商品分类',choose(['订阅套餐','加油包','体验礼包'],n&&r[1].split(' · ')[0])],['销售渠道',choose(['自助购买','联系销售'],n&&r[1].split(' · ')[1])],['基准价（元）',n?r[3].split('¥').pop():''],['首月特惠（元）',n&&r[4]!=='—'?r[4].slice(1):''],['关联档位',choose(['轻量','全能','企业'],n&&r[2])],['月赠积分']])
 if(moduleKey==='connectors')return tabNo?fields([['技能名称',n],['技能层级',choose(['平台官方','行业精选'],n&&r[1])],['触发场景说明'],['操作指令正文'],['关联官方连接器',choose(['客户系统','个人日历'],n&&r[3])],['限定关联工具（可选）']]):fields([['连接器名称',n],['接入形态',['标准 MCP（Streamable HTTP）','HTTP-to-MCP 零代码桥接']],['认证协议',choose(['API Key','OAuth 2.1'],n&&r[2])],['授权范围',choose(['全店共享','平台托管','个人账号'],n&&r[1])],['默认确认级别',['自动执行','执行前需确认','强审批']],['计费项标识']])+callout('计费项留空时免费调用。强审批不可降级，云端严禁 stdio。')
 if(moduleKey==='kb')return fields([['知识库名称',n],['行业标签',n?r[1]:''],['简介'],['发布状态',choose(['草稿','已启用'],n&&r[4])]])
 if(cmd==='新建词库')return fields([['词库名称'],['词库编码'],['词库层级',['平台通用','行业','平台规范']],['适用行业']])
 return fields([['敏感词',n],['所属词库',choose(['广告法通用','行业资质','平台规范'],n&&r[1])],['级别',choose(['拦截','提醒'],n&&r[2])],['匹配模式',['精确','正则']],['加白策略',choose(['红线禁豁免','允许持证'],n&&r[4])],['建议替换词',n?r[5]:''],['法规依据'],['安全短语']])
}
function actionContent(cmd,r){
 const info=()=>cols.slice(1).map((t,i)=>pair(t,r[i+1])).join('')
 if(cmd==='详情'&&moduleKey==='tenants'||cmd.startsWith('tenant'))return [tenantBody(+cmd.slice(-1)||0,r)]
 if(cmd==='更多')return [groupOps(r[4]==='正常'?'风控冻结':'解冻','强制下线')]
 if(cmd==='订单详情')return [orderBody(r)]
 if(cmd.startsWith('退款')){
 const dup=cmd[2]==='D',sub=!dup&&!r[0].includes('加油包'),remaining=r[0].endsWith('8102')?'479':r[2].split(' / ')[0].slice(1)
 const choices=sub?[['退款方式',['标准撤销退款 · 回滚权益','客诉折让 · 不回滚权益']]]:[]
 return [pair('原支付流水',cmd.slice(2))+pair('原渠道',dup?'支付宝':'微信支付')+'<div data-refundable="'+remaining+'">'+pair('可退金额','¥'+remaining)+'</div>'+fields([...choices,['退款金额（元）',remaining],['退款原因']])+callout(dup?'仅退回重复支付，保留主支付权益。':'退款仅针对上方支付流水。'),'预览退款']
 }
 if(cmd.startsWith('pause'))return [callout('暂停后新任务排队等待，正在执行的任务不受影响。'),'确认暂停']
 if(cmd==='查看原图'||cmd==='查看凭证')return ['<div class="paper">仅供设计评审 · 虚构样本<h2>'+(cmd==='查看原图'?'营业执照':r[2])+'</h2>'+r[0].split('~')[0]+'</div>'+callout('正式页面通过短时只读链接查看原件，访问将记录在审计日志中。')]
 if(cmd==='驳回'&&moduleKey==='kyb')return [callout('驳回原因会展示给商家。')+groupOps('证照模糊','信息不一致')+fieldOps('驳回原因'),'确认驳回']
 if(cmd==='详情')return [info()+pair('链路追踪','trace-'+r[0].split('~')[1])+pair('租户','T-1086')+pair('任务来源','系统调度')]
 if(cmd==='版本')return [pair('当前生效版本',r.at(-1)+'（2026-12-12 15:30 · 林运维）')+box('结构化版本对比（v4 → '+r.at(-1)+'）','<table class="diffTable"><thead><tr><th>配置字段</th><th>上一版本</th><th>当前版本</th></tr></thead><tbody><tr><td>扣分策略</td><td>固定 2 积分 / 次</td><td class="chg">成本 × 1.5（15,000 bps）</td></tr><tr><td>谷时折扣（00:00–08:00）</td><td>未启用</td><td class="add">已启用（5 折 · 5,000 bps）</td></tr><tr><td>失败扣费策略</td><td>失败免扣</td><td>失败免扣（未变更）</td></tr></tbody></table>')+callout('所有字段差异按运营可读名称对比，不暴露底层 JSON 原始快照。')]
 if(cmd==='管理')return [info()+groupOps('上传资料','录入问答')+box('官方资料示例',pair(r[0].split('~')[0]+'.pdf','已完成')+groupOps('查看分片','删除文档'))]
 if(cmd==='查看分片')return [box('分片 01 · 官方示例','首次接待时确认客户需求、预约门店与到店时间。')+box('分片 02 · 官方示例','如有变更，提前与门店沟通新的预约时段。')]
 if(cmd==='毛利试算')return [fields([['测试档位',['轻量获客组','全能增长小队']],['毛利红线（%）','20'],['样本用量','1000']])+callout('以下为示例结果，未执行实际计费。')+stats(['收入=¥1.50','成本=¥1.00','毛利率=33.33%'])]
 if(cmd==='沙箱试跑')return ['<div class="sandboxGrid"><div class="sandboxPane"><h3>结构化参数表单（SchemaArgsForm）</h3>'+fields([['目标工具',['query_customer_profile（只读）','list_follow_ups（只读）']],['租户作用域',['平台测试租户（免扣商家积分）','云栖装饰（只读模拟）']],['客户关键词','张先生'],['返回条数上限','10']])+callout('按工具 JSON Schema 自动生成字段，无需手写 JSON。')+'</div><div class="sandboxPane"><h3>执行回执与脱敏响应</h3>'+stats(['结果=成功','耗时=128 ms','计费=2 积分'])+'<details open><summary>查看脱敏原始响应</summary><pre>{\n  "status": "ok",\n  "matched": 2,\n  "items": [\n    { "name": "张**", "store": "滨江店", "intent": "高意向" }\n  ]\n}</pre></details></div></div>','重新试跑']
 if(cmd==='手动账务校准')return [callout('当 Redis 热缓存余额与 PG 复式账本存在冷启动偏差时，可按租户执行安全只读对账并同步缓存版本。')+fields([['目标租户',['云栖装饰（T-1086）','青禾口腔（T-1085）','木棉家居（T-1084）']],['校准说明','例行账务一致性校验']]),'执行账务校准']
 if(cmd==='检索测试')return [fieldOps('检索问题','客户如何预约？')+box('命中片段 · 示例',pair('官方资料 · 分片 01','相关度 0.92')+'客户可在营业时间内联系门店预约。')]
 if(cmd==='批量重放'){
 const count=document.querySelectorAll('#opTable input:checked').length
 return count?[callout('将向原业务队列重新投递 '+count+' 条记录。保留原幂等键，生成新追踪链路。'),'确认重放']:[callout('请先勾选需要重放的死信记录。')]
 }
 if(['编辑','配置','新增词条'].includes(cmd)||cmd.startsWith('新建'))return [editor(cmd,r),'保存']
 const forms={
 '人工调账':[['调整方向',['增加','扣减']],['积分数'],['调账原因']],
 '人工延期':[['延期天数'],['延期原因']],
 '线下开通':[['正式套餐',['轻量获客组','全能增长小队','企业定制版']],['合同实收金额（元）'],['开通原因']],
 '撤销认证':[['撤销原因'],['恢复免费核验次数',['否','是']]],
 '改价':[['调整后应付金额（元）'],['改价原因']],
 '手动触发':[['单批处理条数（可选）'],['限定租户（可选）']],
 '毛利试算':[['测试档位',['轻量获客组','全能增长小队']],['毛利红线（%）','20'],['样本用量','1000']],
 '重建索引':[['目标模型',['系统默认向量路由','向量模型 B']],['计费归属',['平台','租户']]],
 '检索测试':[['检索问题','客户如何预约？']],
 '录入问答':[['标准问'],['标准答']],
 '批量导入':[['多行文本','活动价,提醒,精确']],
 '沙箱试跑':[['工具参数','{}']],
 '撤回':[['撤回原因']],
 '采纳晋升':[['审批理由（可选）']],
 '驳回':[['审批理由（可选）']],
 '风控冻结':[['冻结原因']],'解冻':[['解冻原因']],'重试履约':[['重试原因（可选）']],'标记人工已处置':[['处置说明']]
 }
 const notices={'风控冻结':'全员将立即下线，重新登录后只能查看。','强制下线':'该商家下所有活跃会话都将失效。','改价':'新金额不能高于原价，旧支付二维码会失效。','紧急下线':'所有商家将暂停调用，已授权凭证保留。','撤回':'白名单立即失效，撤回原因会写入审计。','采纳晋升':'候选表达将作为平台静态替换词立即生效。','重建索引':'重建完成后切换版本，运维界面不展示租户正文。','删除':'此操作不可恢复，请先核对记录。','审核通过':'确认企业名称、信用代码与证照原件一致后通过复审。','上传资料':'上传预览仅使用示例文件，不读取本机资料。示例文件 · 服务流程.pdf','刷新':'预览已载入最新示例。'}
 return [(notices[cmd]?callout(notices[cmd]):'')+(forms[cmd]?fields(forms[cmd]):cmd==='刷新'?'':info()),cmd==='刷新'?'':'确认'+cmd]
}
function openAdminAction(cmd){
 if(cmd.startsWith('ledger')){
 qs('#ledger').innerHTML=[pair('结转桶 · 2026-12-31 到期','1,600 积分')+pair('月赠桶 · 2026-12-31 到期','6,500 积分')+pair('永久加油包 · 长期有效','3,500 积分'),pair('12-13 09:40 · 经营对话（收入 ¥0.18 / 成本 ¥0.12）','−12 积分')+pair('12-12 18:10 · 加油包履约入账','+3,500 积分'),pair('在途冻结 · 语音转写作业 #J-2091','120 积分 · 剩余 TTL 4m')][+cmd.at(-1)]
 qs('#ledger').previousElementSibling.querySelectorAll('button').forEach(b=>b.classList.toggle('selected',b.dataset.op===cmd));return
 }
 if(['证照模糊','信息不一致'].includes(cmd)){qs('.ops textarea').value=cmd==='证照模糊'?'营业执照照片模糊，请上传清晰原件。':'企业名称或信用代码与执照不一致，请核对后重提。';return}
 const global=cmd.startsWith('新建')||['批量重放','刷新','批量导入','新增词条','手动账务校准'].includes(cmd)||cmd.startsWith('pause')
 const r=record||records[0]
 const [content,submit]=actionContent(cmd,r)
 opsDialog.classList.toggle('wide',['沙箱试跑','版本','详情','订单详情'].includes(cmd)||cmd.startsWith('tenant'))
 const title=cmd.startsWith('tenant')||cmd==='详情'&&moduleKey==='tenants'?'租户详情':cmd.startsWith('退款')?'按流水退款':cmd.startsWith('pause')?'暂停'+['知识库','订单'][+cmd.at(-1)]+'队列':cmd
 opsDialog.innerHTML='<div class="row between"><h2 id="opTitle">'+title+'</h2>'+op('关闭','','close')+'</div><div class="context">'+(global?catalog[moduleKey][0]:r[0].replace('~',' · '))+'</div>'+content+
 '<div class="endOps"><small>仅演示 · 不提交</small>'+(submit?op('取消','outline','close')+op(submit,'mainAct','finish'):'')+'</div>'
 if(!opsDialog.open)opsDialog.showModal()
 opsDialog.scrollTop=0;opsDialog.querySelector('button').focus()
}
