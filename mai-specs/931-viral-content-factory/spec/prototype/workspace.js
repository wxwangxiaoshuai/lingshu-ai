const all = selector => [...document.querySelectorAll(selector)];
const pop = byId('detail');
const cards = all('#radar-grid article');
const titles = cards.map(card => card.querySelector('.card-title').textContent);
const formats = ['video','image','script'];
const media = ['护理过程','独立包间','店主口播','产品细节','门店外景','服务准备'];

all('.story-thumb').forEach((el,i)=>el.classList.add('p'+[4,1,0,2,4,1,3,5][i]));
all('tbody tr td:first-child').forEach((cell,i)=>cell.insertAdjacentHTML('afterbegin','<span class="mini photo p'+[0,1,2,0,2,4][i]+'"></span>'));
all('#panel-genes article').forEach((card,i)=>{
  const frames = [[4,0,2],[1,3,5],[2,3,4]][i];
  card.insertAdjacentHTML('afterbegin','<div class="gene-art">'+frames.map(n=>'<span class="photo p'+n+'"></span>').join(' → ')+'</div>');
});
function showPanel(title,html,action='',run=null) {
  pop.dataset.view=title==='桌面执行端'?'desktop':'standard';
  pop.innerHTML='<div class="section-line"><h2 id="detailTitle"></h2><button class="btn ghost" onclick="pop.close()">关闭</button></div>'+html;
  byId('detailTitle').textContent=title;
  if(action){
    const footer=document.createElement('footer');
    footer.innerHTML='<button class="btn primary"></button>';
    footer.firstChild.textContent=action;
    footer.firstChild.onclick=()=>{pop.close();run?.()};
    pop.append(footer);
  }
  if(!pop.open)pop.showModal();
}
function startWork(n,fmt){
  byId('sb-title').textContent=['静安冬季护理','下班后的静安小店','店主说 · 明码标价'][n]+' · 创作预览';
  openStoryboardModal(fmt);
}
function inspectWork(n){
  const card=cards[n];
  showPanel('爆款拆解','<div class="photo hero p'+n+'"></div><h3>'+titles[n]+'</h3><p>'+card.querySelector('.meta-row').textContent+' · '+card.querySelector('.evidence span').textContent+'</p><div class="pub-row"><b>开场</b>'+['为什么顾客愿意再次消费？','下班后，在哪里放松一小时？','不推销，店铺靠什么留住客人？'][n]+'</div><div class="pub-row"><b>叙事顺序</b>'+['价格反差 → 实拍过程 → 回访理由','下班情境 → 空间体验 → 预约提示','顾客疑问 → 店主回答 → 服务承诺'][n]+'</div><p>'+card.querySelector('.insight').textContent+'</p>','一键追爆',()=>startWork(n,formats[n]));
}
function filterRadar(){
  const source=document.querySelector('#panel-radar select').selectedIndex;
  cards.forEach(el=>el.hidden=el.dataset.ignore==='yes'||(source!==0&&source!==Number(el.dataset.origin)));
  byId('restore').hidden=!cards.some(el=>el.dataset.ignore==='yes');
}
byId('btn-radar-refresh').insertAdjacentHTML('beforebegin','<button hidden class="btn ghost" id="restore">恢复忽略</button>');
byId('restore').onclick=()=>{cards.forEach(el=>delete el.dataset.ignore);filterRadar()};
function ignoreWork(btn){btn.closest('article').dataset.ignore='yes';filterRadar()}
document.querySelector('#panel-radar select').onchange=filterRadar;
byId('btn-radar-refresh').onclick=event=>{
  event.currentTarget.disabled=true;
  event.currentTarget.textContent='30 分钟后可刷新';
  toastHint('已完成巡检，暂时没有新内容');
};
function report(){
  showPanel('静安店冬季护理 · 作品趋势','<p>抖音 · 静安官方主号　｜　最近采集于发布后 72 小时</p><div class="pub-row">累计播放 <strong>94,200</strong>新增 <strong>+32,400</strong></div><svg class="plot" viewBox="0 0 540 150"><path d="M20 25H520M20 70H520M20 115H520" stroke="#e1ebfa"/><path d="M42 96L298 36V116H42Z" fill="#ebf6ff"/><path d="M42 96L298 36" stroke="#0085ff" stroke-width="3"/><g fill="#0073eb"><circle cx="42" cy="96" r="5"/><circle cx="298" cy="36" r="5"/></g><g fill="#45617c" font-size="13"><text x="22" y="76">61,800</text><text x="278" y="23">94,200</text><text x="22" y="139">24 小时</text><text x="277" y="139">72 小时</text><text x="436" y="139">7 天 · 待采集</text></g></svg><div class="pub-row">归因线索 38　·　高意向 16　·　成交 9</div><p>专属暗号「静安冬季01」　·　发布后 30 天内按成交前最后一次有效触达归因。</p><h3>关联素材</h3>'+gallery([4,1,0,2]));
}
function gallery(items){
 return '<div class="gallery">'+items.map(i=>'<button class="photo p'+i+'" data-media="'+i+'">'+media[i]+'</button>').join('')+'</div>';
}
function materials(thumb){
 showPanel('静安寺旗舰店 · 选择素材','<p>仅显示本店可用、已通过合规检查的素材。</p>'+(mode==='cold'?'<div class="empty-state">素材库暂无实拍素材</div>':gallery([0,1,2,3,4,5])));
 all('#detail [data-media]').forEach(btn=>btn.onclick=()=>{
   if(!thumb)return showPanel(btn.textContent,'<div class="photo p'+btn.dataset.media+'" style="aspect-ratio:1"></div>');
   const id=btn.dataset.media;
   thumb.className='story-thumb p'+id;
   thumb.querySelector('span:last-of-type').textContent=media[id];
   document.querySelector('.phone-bg').className='phone-bg p'+id;
   pop.close();markChanged();
 });
}
all('.story-thumb button').forEach(btn=>btn.onclick=()=>materials(btn.parentElement));
function desktop(){
 showPanel('桌面执行端','<div class="pub-row"><strong>静安寺旗舰店</strong><span class="live">在线</span></div><h3>正在执行</h3><div class="pub-row">发布抖音短视频 <span>上传中 · 68%</span><progress style="width:100%" max="100" value="68"></progress></div><div class="pub-row">发布微信视频号 <span class="pill warn">需要人工验证</span></div><p>请在对应账号的浏览器窗口完成验证。剩余 12 分钟。</p><h3>等待执行</h3><div class="pub-row">巡检行业对标号 <span>空闲时执行</span></div><div class="pub-row">回采作品互动数据 <span>72 小时</span></div>',mode==='operator'?'知道了':'查看验证指引',()=>{if(mode!=='operator')toastHint('请在桌面端完成验证后继续，未确认结果前请勿重发')});
}
function adminPanel(){
 showPanel('平台管理 · 追爆服务','<div class="pub-row"><b>企业版 · 静安护理</b><span class="live">运行正常</span></div><h3>租户权益</h3>'+['行业关键词上限','对标账号上限','每日巡检次数'].map((t,i)=>'<label class="pub-row">'+t+'<input class="input" style="width:92px" type="number" min="1" value="'+(i===2?2:50)+'"></label>').join('')+'<h3>近 24 小时 · 执行健康度</h3>'+['抖音视频发布','视频号发布','账号巡检','互动回采'].map((t,i)=>'<div class="pub-row">'+t+'<b>'+[98,96,100,99][i]+'%</b><span class="label">'+['上传超时 2','需验证 4','无异常','账号离线 1'][i]+'</span></div>').join(''),'保存配额',()=>toastHint('演示配额已确认，不影响真实租户'));
}
byId('taskFilter').onchange=e=>all('#panel-tasks tbody tr').forEach((r,i)=>r.style.display=!e.target.selectedIndex||e.target.selectedIndex===i+1?'':'none');
all('.nav-item').forEach((btn,i)=>{
 if(i===7)btn.onclick=desktop;
 else if(i===2)btn.onclick=()=>materials();
 else if(i===1)btn.onclick=()=>{setScene('a2ui');draft.scrollIntoView({block:'center'})};
 else if(i===5)btn.onclick=()=>location.href='../../../../docs/design/geo-v3.html';
 else if(!btn.onclick)btn.disabled=true;
});
all('.story-card textarea,#modal-image-view input,#modal-image-view textarea,#modal-monitor input').forEach(el=>el.setAttribute('aria-label',el.closest('.field')?.querySelector('.label')?.textContent||el.placeholder));
byId('feed-input').setAttribute('aria-label','输入参考内容');
draft.querySelector('.meta-row').insertAdjacentHTML('beforebegin','<div class="film">'+[4,1,0,2].map(i=>'<span class="photo p'+i+'"></span>').join('')+'<small>4 个分镜 · 30 秒</small></div>');
all('.a2ui-card')[0].querySelector('.card-top>div').insertAdjacentHTML('afterbegin','<span class="mini photo p0"></span>');
all('.kpi-card').forEach((el,i)=>{
 const points=['0,24 10,19 20,21 30,9 40,14 55,2','0,22 10,17 20,20 30,10 40,12 55,3','0,24 10,21 20,9 30,15 40,13 55,4','0,23 10,20 20,16 30,18 40,8 55,3'][i];
 el.insertAdjacentHTML('beforeend','<svg aria-hidden="true" class="trend" viewBox="0 0 56 26"><polyline points="'+points+'" fill="none" stroke="'+(i===3?'#00b99c':'#2696ff')+'" stroke-width="2" stroke-linejoin="round"/></svg>');
});
function planTime(){
 showPanel('发布时间','<p>静安寺旗舰店 · 按北京时间错峰执行</p><label class="pub-row">选择时间<input class="input" type="datetime-local" id="when"></label><p>留空将立即发布。修改排期需要重新确认。</p>','确认时间',()=>{
   const date=byId('when').value;
   if(date && new Date(date)<=new Date())return toastHint('请选未来时间');
   byId('schedule').textContent=date?date.replace('T',' '):'立即发布';
   markChanged({target:byId('schedule')});
 });
}
const presets=[['静安护理探店','冬季补水实测','门店零推销体验','上海下班放松'],['抖音 · 沪上轻医美严选','视频号 · 陈总聊实体','小红书 · 魔都探店笔记']];
const configs=new Map();
let editing;
const fields=all('#modal-monitor div.field');
function loadMonitor(){
 const cap=mode==='trial'?2:5;
 editing=structuredClone(configs.get(mode)||presets.map(list=>list.slice(0,mode==='empty'?0:cap)));
 fields.forEach((field,i)=>{
   const row=field.lastElementChild;
   const input=row.querySelector('input'), add=row.querySelector('button');
   input.value='';
   const render=()=>{
     while(field.children.length>2) field.children[1].remove();
     const box=document.createElement('div');
     box.style='display:flex;gap:8px;flex-wrap:wrap';
     field.insertBefore(box,row);
     editing[i].forEach((name,index)=>{
       const entry=document.createElement('button');
       entry.className='pill info';
       entry.textContent=name+'  ×';
       entry.setAttribute('aria-label','移除'+name);
       entry.onclick=()=>{editing[i].splice(index,1);render()};
       box.append(entry);
     });
     if(mode==='trial' && i===1)box.insertAdjacentHTML('beforeend','<span class="pill warn">魔都探店笔记 · 超配暂停</span>');
     byId(i?'account-count':'word-count').textContent=editing[i].length+'/'+cap;
     add.disabled=editing[i].length>=cap;
   };
   add.onclick=()=>{
     const value=input.value.trim();
     if(!value||editing[i].includes(value))return toastHint('请填写新的监控内容');
     editing[i].push(value);input.value='';render();
   };
   render();
 });
}
function saveMonitor(){
 configs.set(mode,structuredClone(editing));
 const cap=mode==='trial'?2:5;
 byId('quota-text').textContent=editing[0].length+'/'+cap+' 词 · '+editing[1].length+'/'+cap+' 号';
 closeModal('modal-monitor');toastHint('已保存监控配置，下次巡检生效');
}
let priorFocus;
const modalObserver=new MutationObserver(()=>{
 const visible=document.querySelector('.modal-backdrop:not([hidden])');
 document.querySelector('.shell').inert=Boolean(visible);
 document.querySelector('.proto-bar').inert=Boolean(visible);
 document.body.style.overflow=visible?'hidden':'';
 if(visible){priorFocus=document.activeElement;visible.querySelector('button').focus({preventScroll:true})}
 else priorFocus?.focus({preventScroll:true});
});
all('.modal-backdrop').forEach(el=>modalObserver.observe(el,{attributes:true,attributeFilter:['hidden']}));
byId('store-select').onchange=e=>{
 const store=e.target.selectedIndex;
 all('#panel-tasks tbody tr,#panel-roi tbody tr').forEach(row=>{
   row.hidden=Boolean(store)&&row.textContent.includes('陆家嘴')!==(store===2);
 });
 kpis.hidden=Boolean(store);
 byId('panel-roi').querySelector('details').hidden=store===2;
 byId('panel-roi').querySelector('.section-line button').hidden=store===2;
 byId('panel-genes').querySelector('article:last-child').hidden=store===2;
};
all('.pub-row button').filter(b=>b.textContent==='查看回链').forEach(b=>b.onclick=()=>showPanel('发布留证','<div class="photo hero p0"></div><h3>静安冬季护理 · 抖音</h3><p>静安官方主号 · 已发布，原型仅展示示例留证。</p>'));
all('#panel-tasks button').forEach(btn=>{
 if(btn.textContent==='继续发布')btn.onclick=desktop;
 if(btn.textContent==='核实发布状态')btn.onclick=()=>showPanel('核实发布结果','<h3>创始人明码标价承诺 · 视频号</h3><p>当前上传回执中断。请核对创作者中心的账号、作品内容和发布时间。未获得明确结果前，不会再次发布。</p><div class="pub-row">作品回链<span class="pill warn">待确认</span></div>','查询作品列表',()=>toastHint('尚未取得作品证据，已保留原任务'));
});
