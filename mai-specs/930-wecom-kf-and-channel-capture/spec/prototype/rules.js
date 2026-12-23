const triggers=['A 级高意向','B 级中意向','C 级低意向','转人工跟进']
const routes=['朝阳旗舰店 · 张敏','望京体验店 · 王伟']
let secondRoute=routes[1]
function symbol(path){
 return `<svg aria-hidden="true" width="19" height="19" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="${path}"/></svg>`
}
function rules(){
 return `<div class="settings">
 <section class="connection">
 <header><h2>北京洁净家政服务有限公司</h2><em class="push ${mode===6?'':'good'}">${mode===6?'权限缺失':'企微已连接'}</em>
 ${btn('分项检测','probe()')}${mode===11?'':btn('更换配置','connect()')+btn('解除绑定','unbind()','link danger')}</header>
 <div class="facts">${Object.entries({'接入方式':'企业自建应用','微信客服':enterprise?'2 / 100 个':'2 / 10 个','默认接待':mode===10?routes[0]:route,'成员绑定':binding}).map(([k,v])=>`<div><small>${k}</small>${v}</div>`).join('')}</div></section>
 <div class="grid">${tagPanel()}${welcome()}</div>
 ${handoff()}</div>`
}
let previewIndex=2
function welcome(){
 const options=rows.map((r,i)=>({r,i})).filter(({r,i})=>!r[1]&&!r[6]&&scoped(i))
 if(!options.some(x=>x.i===previewIndex))previewIndex=options[0]?.i??-1
 const row=rows[previewIndex]
 return `<section class="box welcome">
 <header><h2 class="push">${symbol('M3 4h18v13H9l-6 4zM7 9h10M7 13h6')}新好友欢迎语</h2><em class="good">0 积分</em></header>
 <p>客户通过活码添加顾问后，自动发送一次。</p>
 <div class="tokens" ${mode===11?'hidden':''}>插入变量 ${['客户','门店','来源意图','福利'].map(x=>btn('＋ '+x,`insertToken('${x}')`,'link')).join('')}</div>
 <textarea ${mode===11?'readonly':''} id="greeting"  name="welcome" aria-label="欢迎语" rows="2" oninput="updateWelcome(this)">${esc(mode===11?template:draft)}</textarea>
 <div class="example">
 ${row?`<header><small class="push">客户收到的消息</small><select aria-label="预览好友活码" onchange="previewIndex=Number(this.value);refreshWelcome()">${options.map(({r,i})=>`<option value="${i}" ${i===previewIndex?'selected':''}>${esc(r[0])}</option>`).join('')}</select></header>`:'<small>通用预览 · 暂无可用好友活码</small>'}
 <div id="preview">${esc(preview(mode===11?template:draft))}</div></div>
 <div class="row offer"><small class="push">${row?'福利取自所选活码 · '+esc(row[5]||'未设置'):'福利由每张好友活码单独设置'}</small>${row?btn('编辑福利','editOffer()','link'):btn('前往活码与入口','go(1)','link')}</div>
 <div class="row"><small class="push">${mode===11?"企业欢迎语由老板维护":"保存时检查内容合规性"}</small><button class="primary" id="saveWelcome" onclick="saveTemplate()" ${mode===11||draft===template?'disabled':''}>保存欢迎语</button></div></section>`
}
function refreshWelcome(){
 $('.welcome').outerHTML=welcome()
 $('.welcome select')?.focus({preventScroll:true})
}
function editOffer(){
 const row=rows[previewIndex]
 pop('编辑活码福利',`<p>${esc(row[0])} · ${stores[row[2]]}</p>${field('承诺福利（选填）','benefit',row[5])}<small>与「活码与入口」中的设置同步。修改只影响此后扫码的新好友。留空时不发送福利句，系统不会自动发券。</small>`,'保存福利','saveOffer()')
}
function saveOffer(){
 const gift=val('benefit')
 if(/全网最低|百分百|绝对/.test(gift))return $('#error').textContent='请删除绝对化承诺，改为具体优惠条件'
 rows[previewIndex][5]=gift;modal.close();refreshWelcome();toast('已更新活码福利')
}
function updateWelcome(input){
 draft=input.value;$('#preview').textContent=preview(mode===11?template:draft);$('#saveWelcome').disabled=draft===template
}
function insertToken(x){
 const input=$('#greeting')
 input.setRangeText('{'+x+'}',input.selectionStart,input.selectionEnd,'end')
 input.focus();updateWelcome(input)
}
const defaults=[['要求人工服务','找人工','转人工'],['投诉或退款','投诉','举报','退款'],['询价或签约','底价','保底','签合同']]
function handoff(){
 return `<section class="box transfer"><header><h2 class="push">${symbol('M12 2l9 4v6q0 6-9 10-9-4-9-10V6zM8 12l3 3 5-6')}什么时候转人工？</h2>${btn('试一句客户消息','tryHandoff()','link')}</header>
 <p>客户说到以下任一关键词时，AI 会暂停回复，并通知接待人。</p>
 <div class="grid"><div><header><h3>系统已覆盖</h3><small>始终开启</small></header>
 ${defaults.map(([name,...terms])=>`<div class="built"><span>${name}</span>${terms.map(t=>`<span>${t}</span>`).join('')}</div>`).join('')}</div>
 <div><header><h3>企业自定义关键词</h3><small>${mode===9?50:keywords.length} / ${wordLimit()}</small></header>
 <div class="row entry" ${mode===11?'style="display:none"':''}><input id="kw" name="keyword" autocomplete="off" aria-label="新关键词" placeholder="例如：改约时间" onkeydown="if(event.key==='Enter'&&!event.isComposing)add()">${btn('添加关键词','add()')}</div>
 <div class="row terms">${keywords.map((x,i)=>`<span>${esc(x)}<button ${mode===11?'hidden':''} aria-label="移除关键词 ${esc(x)}" onclick="keywords.splice(${i},1);render();toast('已移除')">×</button></span>`).join('')||'<small>没有补充词时，系统规则仍然生效。</small>'}</div></div></div>
 <div class="timing">${symbol('M22 12a10 10 0 1 1-20 0 10 10 0 1 1 20 0M12 6v6l4 2')}<span>每次人工回复后，AI 暂停 <b>2 小时</b>。恢复前 <b>15 分钟</b> 提醒接待人，也可以提前交回 AI。</span></div></section>`
}
function tryHandoff(){
 pop('试一句客户消息',`<p>这里只检查关键词，不会发送消息或通知员工。</p><label>客户消息<input id="phrase" oninput="checkPhrase()" value="我想找人工问问价格"></label><div class="example" id="result" role="status"></div>`)
 checkPhrase()
}
const normalizeTerm=x=>x.normalize('NFKC').trim().toLowerCase()
function checkPhrase(){
 const word=[...defaults.flatMap(row=>row.slice(1)),...keywords].filter(t=>normalizeTerm(val('phrase')).includes(normalizeTerm(t))).join('、')
 $('#result').textContent=word?`提到「${word}」，AI 会暂停回复并通知接待人。`:'未触发关键词规则，仍会检查对话内容和其他风险。'
}
function checks(){
 return `<div class="checks">${['通讯录可见范围','客户联系','微信客服权限','会话管理独占权限','消息与好友回调'].map((x,i)=>`<span>${x} <small class="${i===2&&mode===6?'danger':''}">${i===2&&mode===6?'缺少权限':'✓ 正常'}</small></span>`).join('')}</div>`
}
function probe(){
 pop('企微连接检测',checks()+(mode===6?'<p>请为自建应用开启微信客服权限后重新检测。</p>':''),mode===6?'重新授权':'','checkAccess()')
}
function connect(){
 modal.innerHTML=`<section class="setup">
 <header><h2 id="title" class="push">企业微信接入</h2><button type="button" class="close" aria-label="关闭" onclick="modal.close()">${symbol('M5 5l14 14M5 19 19 5')}</button></header>
 <div class="steps"><b>①　应用与回调</b><b>②　接待与检测</b></div>
 <div class="setupBody">
 <div id="credentials">
 <h3>企业自建应用</h3>
 <p>仅使用演示凭证，请勿填写真实密钥。代开发扫码授权暂未开放。</p>
 <div class="grid">${field('企业 ID','corp','ww_demo')}${field('应用编号','app','100002')}</div>
 ${field('应用密钥','secret','demo','password')}
 <hr><header><h3 class="push">消息回调</h3>${btn('生成演示参数','generateDemo()','link')}</header>
 <div class="grid">${field('回调令牌','token','demo','password')}${field('回调密钥','key','demo','password')}</div>
 <small id="generated" role="status">用于验证并接收客服消息和好友事件。</small></div>
 <div id="reception" hidden>
 <h3>客服接待安排</h3><p>无法识别来源时，按客服账号分配默认接待人。</p>
 ${['官网咨询客服','活动咨询客服'].map((x,i)=>`<label>${x}${pick(x,'route'+i,mode===10?[routes[0]]:routes,i?secondRoute:route)}</label>`).join('')}
 <label>企微成员绑定灵枢账号（选填）${pick('绑定账号','bind',['张敏 · 店长','不绑定'],binding)}</label>
 <hr><h3>连接检测</h3>${checks()}</div>
 <div id="error" role="alert" class="danger"></div></div>
 <div class="setupFoot">${btn('取消','modal.close()')}${btn('下一步','nextStep()','primary')}</div></section>`
 modal.showModal()
}
function generateDemo(){
 for(const id of ['token','key'])$('#'+id).value='demo-'+crypto.randomUUID()
 $('#generated').textContent='已生成两项演示参数，仅用于本次预览。'
}
function nextStep(){
 const missing=[...modal.querySelectorAll('input')].find(x=>!x.value.trim())
 if(missing){$('#error').textContent='请填写'+missing.parentElement.textContent;missing.focus();return}
 showStep(true)
}
function showStep(next){
 $('#credentials').hidden=next;$('#reception').hidden=!next
 $('.setup').classList.toggle('next',next)
 $('.setupBody').scrollTop=0
 $('#error').textContent=next&&mode===6?'请在企微后台恢复微信客服权限，再重新检测。':''
 $('.setupFoot').innerHTML=next?btn('上一步','showStep(false)')+btn(mode===6?'模拟授权并重检':'保存配置','saveConnection()','primary'):btn('取消','modal.close()')+btn('下一步','nextStep()','primary')
 $(next?'#route0':'#corp').focus({preventScroll:true})
}
function saveConnection(){
 if(mode===6){mode=2;$('.setup .checks').outerHTML=checks();showStep(true);render();return}
 route=val('route0');secondRoute=val('route1');binding=val('bind')
 tab=2;if(mode===5)mode=2
 done('连接检测通过，已保存接待配置')
}
