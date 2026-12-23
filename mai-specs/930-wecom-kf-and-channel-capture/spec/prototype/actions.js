let timer,template='{客户}您好！欢迎联系{门店}。本次福利：{福利}。您想了解哪项服务？'
const keywords=['开发票','企业大单','换阿姨','索赔']
function preview(t){
 const row=rows[previewIndex],gift=row?.[5]
 const message=gift?t:t.split(/(?<=[。！？])/).filter(sentence=>!sentence.includes('{福利}')).join('')
 return (message||'您好，欢迎咨询！').replace(/\{(客户|门店|来源意图|福利)\}/g,(_,key)=>({客户:'孙女士',门店:row?stores[row[2]]:stores[store||1],来源意图:row?.[3]||"门店咨询",福利:gift})[key])
}
const sentWelcome=preview(template)
function toast(t){
 clearTimeout(timer);$('output').textContent=t;timer=setTimeout(()=>$('output').textContent='',2600)
}
function pop(title,body,ok='',action='',danger=false){
 modal.innerHTML=`<h2 id="title">${title}</h2><div class="dialogBody">${body}</div><div id="error" role="alert" class="danger"></div><div class="row">${btn(ok?'取消':'关闭','modal.close()')}${ok?btn(ok,action,danger?'danger':'primary'):''}</div>`
 if(!modal.open)modal.showModal()
}
function done(t){modal.close();render();toast(t)}
async function copy(t){
 try{await navigator.clipboard.writeText(t);modal.close();toast('已复制')}catch{pop('请手动复制',esc(t))}
}
function sync(b){b.disabled=true;b.textContent='同步中…';setTimeout(()=>{render();mode===6?checkAccess():toast('已同步 · 8 位成员、2 个客服、12 个标签')},550)}
function checkAccess(){pop('重新检测连接','请确认已在企业微信后台恢复微信客服权限。','模拟授权并检测',"mode=2;done('连接已恢复')")}
function recharge(){pop('充值算力积分',`模拟充值 100 点，优先抵扣透支 ${debt()} 点，剩余 ${100-debt()} 点。已转人工的会话可手动交回 AI。`,'模拟充值成功',"mode=tab;done('充值成功，已恢复 AI 接待能力')")}
function toggle(i){
 if(mode===4)return recharge()
 if(mode===6)return checkAccess()
 people[i][1]=people[i][1]===1?2:1;filter=-1;render();toast(states[people[i][1]])
}
function profile(i){
 const [n,,r,,,,grade]=people[i]
 pop('线索中心 · '+n,pairs({来源:rows[r][3],意向:grade+' 级',负责人:agents[rows[r][2]],门店:stores[rows[r][2]]}))
}
function codes(){
 const head=['入口名称','类型','归属门店','接待','挂载场景','入池','状态','操作']
 return `<div class="row">${pick('入口类型','kind',['全部入口类型',...types],typeFilter,'typeFilter=this.value;render()')}<span class="push"></span>入口配额　${mode===9?50:rows.length} / ${codeLimit()}</div>${mode===9?'<div class="note warn">创建额度已满，已有入口及归因继续有效。请升级套餐。</div>':''}<div class="scroll"><table><thead><tr>${head.map(x=>'<th>'+x+'</th>').join('')}</tr></thead><tbody>${rows.map(codeRow).join('')||'<tr><td colspan="8">暂无匹配的入口，请调整筛选。</td></tr>'}</tbody></table></div>`
}
function codeRow([n,k,s,src,num,,off],i){
 if(!scoped(i)||types.includes(typeFilter)&&typeFilter!==types[k])return ''
 const actions=btn('编辑',`edit(${i})`,'link')+btn(off?'启用':'停用',`disableRow(${i})`,'link danger')
 return `<tr><td><b>${esc(n)}</b><br><small>${k?'scene':'state'} · channel_0${i+1}</small></td><td>${types[k]}</td><td>${stores[s]}</td><td>${k?'在线客服 · ':''}${agents[s]}</td><td>${esc(src)}</td><td>${num}</td><td><em class="${off?'':'good'}">${off?'已停用':'启用中'}</em></td><td>${off?'':btn('查看二维码',`qr(${i})`,'link')+(k?btn('复制客服链接',`copy(url(${i}))`,'link'):'')}${actions}</td></tr>`
}
function disableRow(i){
 if(rows[i][6]){rows[i][6]=false;return done('入口已启用')}
 pop('停用「'+esc(rows[i][0])+'」？','关联页面将无法通过此入口接待新客户。历史线索与归因保留。','确认停用',`rows[${i}][6]=true;done('入口已停用')`,true)
}
const url=i=>i<4?'https://example.invalid/channel/'+(i+1):'https://example.invalid/demo'
const sample='<br><img width="144" height="144" src="sample.svg" alt="演示二维码"><br>仅供预览，无法接入真实客服。'
function qr(i){
 const [name,service,storeId,source]=rows[i]
 const asset=previews[i]||previews[4]
 const target=service?'微信扫码，直接咨询客服':'微信扫码，添加企业微信好友'
 const icon=path=>`<svg aria-hidden="true" width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="${path}"/></svg>`
 const download=icon('M12 3v12m-5-5 5 5 5-5M4 15v5h16v-5')
 const link=icon('M10 13a5 5 0 0 0 7 0l3-3a5 5 0 0 0-7-7l-2 2M14 11a5 5 0 0 0-7 0l-3 3a5 5 0 0 0 7 7l2-2')
 modal.innerHTML=`<section class="share">
 <header><h2 id="title" class="push">${types[service]}</h2>
 <button class="close" aria-label="关闭" onclick="modal.close()">${icon('M5 5l14 14M5 19 19 5')}</button></header>
 <div class="poster">
 <h3>${esc(name)}</h3>
 <div>${stores[storeId]} · ${service?'客服':'顾问'} ${agents[storeId]}</div>
 <img src="${asset}" width="208" height="208" alt="${esc(name)}演示二维码">
 <strong>${target}</strong>
 <small>来源归因 · ${esc(source)}</small>
 </div>
 <div class="shareActions">
 <a download="${esc(name)}-演示码.png" href="${asset}">${download}下载二维码</a>
 ${service?btn(link+'复制客服链接',`copyEntry(${i},this)`,'primary'):''}
 </div>
 <small role="status" id="shareHint">二维码用于海报或台卡${service?'，链接用于官网咨询按钮':''}。<br>${source.includes('抖音')?'追爆正文仅绑定专属暗号。':''}仅供演示，无法真实接待。</small>
 </section>`
 modal.showModal()
}
async function copyEntry(i,button){
 try{
  await navigator.clipboard.writeText(url(i))
  button.textContent='已复制客服链接'
  $('#shareHint').textContent='已复制演示链接，仅供预览，无法真实接待。'
 }catch{
  $('#shareHint').innerHTML=`<label>请手动复制演示链接<input readonly value="${url(i)}"></label>`
  $('#shareHint input').select()
 }
}
const field=(title,id,v='',type='text')=>`<label>${title}<input id="${id}" type="${type}" autocomplete="off" value="${esc(v)}"></label>`
function edit(i=-1){
 if(mode===6)return checkAccess()
 if(i<0&&(mode===9||rows.length>=codeLimit()))return upgrade()
 const [n,k,s,src,,gift]=rows[i]||['',0,store||1,'','']
 pop(i<0?'新建活码 / 入口':'编辑入口',field('入口名称','entry',n)+
 '<label>入口类型'+pick('类型','type',types,types[k])+'</label><label>门店与接待人'+pick('接待','route',stores.slice(1,[10,11].includes(mode)?2:3).map((x,j)=>x+' · '+agents[j+1]),stores[s]+' · '+agents[s])+'</label>'+field('来源场景','source',src)+field('承诺福利（选填）','gift',gift)+'<small>好友活码用于添加顾问，微信客服入口支持免加好友咨询。</small>',i<0?'确认生成':'保存修改',`saveCode(${i})`)
}
const val=id=>$('#'+id).value.trim()
function saveCode(i){
 if(!val('entry')||!val('source'))return $('#error').textContent='请填写入口名称和来源场景'
 if(/全网最低|百分百|绝对/.test(val('gift')))return $('#error').textContent='请删除绝对化承诺，改为具体优惠条件'
 const old=rows[i],idx=old?i:rows.length
 rows[idx]=[val('entry'),$('#type').selectedIndex,$('#route').selectedIndex+1,val('source'),old?.[4]||0,val('gift'),old?.[6]]
 store=rows[idx][2];typeFilter='';done('入口已保存');if(!old)qr(idx)
}
let draft=template,route='朝阳旗舰店 · 张敏',binding='张敏 · 店长'
function saveTemplate(){
 if(mode===11)return
 if(!draft.trim()||/全网最低|绝对|百分百/.test(draft))return toast('未保存，请填写欢迎语并移除绝对化承诺')
 template=draft;$('#saveWelcome').disabled=true;toast('合规检查通过，欢迎语已保存')
}
function add(){
 if(mode===11)return
 if(mode===9||keywords.length>=wordLimit())return upgrade()
 const x=val('kw')
 if(!x||[...keywords,...defaults.flatMap(row=>row.slice(1))].some(t=>normalizeTerm(t)===normalizeTerm(x)))return toast('请输入未添加的关键词')
 keywords.push(x);render();toast('关键词已生效')
}
function unbind(){pop('解除企业微信绑定？','AI 接待和渠道同步将暂停，历史线索保留。','确认解绑',"modal.close();resetTags();scene(5)",true)}
function upgrade(){
 pop('升级套餐',mode===7?'轻量获客组支持 1 个客服、5 个活码和 10 个自定义词。':'当前配额已满，升级企业版可使用 100 个客服、500 个活码和 200 个自定义词。','模拟升级',mode===7?'modal.close();scene(5)':"enterprise=true;mode=tab;done('已升级企业版')")
}
function sandbox(){
 const steps=['问价与实拍图','到店与活码','转人工提醒']
 return `<div class="note blue row"><span class="push">当前为体验沙箱模式，升级「轻量获客组」即可绑定真实企业微信，开启 7×24 AI 接待与 -50 点应急透支。</span>${btn('升级解锁真实企微','upgrade()','primary')}</div>
 <div class="flow"><h2>体验一次客户接待</h2><p>模拟对话，不外发消息，不消耗积分。</p><div class="tabs">${steps.map((x,i)=>btn(i+1+'　'+x,`step=${i};render()`,step===i?'on':'')).join('')}</div>
 <div class="box"><div class="bubble">${['100 平全屋保洁多少钱？有实拍吗？','想周日到店，怎么联系？','最低价多少？找你们店长。'][step]}</div>${['<div class="bubble reply">您好，我是 AI 客服。100㎡ 以内 398 元，给您发一张完工图参考。<small>已附实拍图 · 已发 2 / 5 条</small></div>','<div class="bubble reply">周日九点开门，扫码添加顾问即可预约。'+sample+'</div>','<div class="note warn">命中底价与人工请求，AI 已静音 2 小时。<br>已向店长张敏推送接管提醒。</div>'][step]}</div>${btn(step===2?'重新体验':'下一步','step=(step+1)%3;render()','primary')}</div>`
}
let created=false,enterprise=false
function assistant(){
 const card=(title,body,action)=>`<section class="box"><h2>${title}</h2>${body}<div class="row">${action}</div></section>`
 return `<div class="flow"><h1>AI 总管家</h1><p>今天的私域接待情况怎么样？</p>
 ${card('今日私域战报',pairs({今日AI接待:'26 人',入池线索:'18 条',待人工:count(0)+' 人',主要原因:'要求店长报价'}),btn('前往私域中心处理','go(0)','primary'))}
 帮我创建周末家政团购活码。
 ${card(created?'周末团购 · 已创建':'确认创建「周末团购」',created?sample:pairs({类型:types[0],门店:stores[1],接待:agents[1],福利:'赠玻璃清洁'}),created?btn('下载二维码',"qr(rows.findIndex(r=>r[0]==='周末团购'))"):btn('确认创建活码','createCard()','primary'))}
 ${card('转人工规则','<p>客户提到「重新报价」时转人工处理。</p>',keywords.includes('重新报价')?'已添加关键词':btn('确认执行',"keywords.length>=wordLimit()?upgrade():(keywords.push('重新报价'),render())"))}
 ${card('交回 AI 托管','<p>林女士 · 店长已核实价格，可继续自动接待。</p>',people[0][1]===1?'已交回 AI':btn('确认执行','toggle(0)'))}</div>`
}
function createCard(){
 if(rows.length>=codeLimit())return upgrade()
 rows.push(['周末团购',0,1,'社区团购',0,'赠玻璃清洁']);created=true;render()
}
const codeLimit=()=>enterprise?500:50,wordLimit=()=>enterprise?200:50
if(location.hash==='#tags')scene(2);else render()
window.addEventListener('hashchange',()=>{if(location.hash==='#tags'&&!modal.open)scene(2)})
