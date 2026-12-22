const byId=id=>document.getElementById(id);
const upload=byId('modal-upload');
const drop=byId('drop');
const files=byId('files');
const queue=byId('queue');
const ai=byId('understand');
const submit=upload.querySelector('.modal-foot .primary');
let pending=[];
let returnState='default';

function prepareUpload(low){
  byId('recharge').textContent='去充值 ↗';
  returnState=low?'default':isOperatorMode?(missingStore?'missing':'operator'):byId('store-filter').hidden?'single_store':'default';
  pending=low?[{name:'门店前台实拍.jpg',size:4200000},{name:'护理流程.mp4',size:32600000}]:[];
  if(low) byId('upload-anchor-select').value='';
  ai.disabled=low;
  ai.checked=!low;
  byId('credits').hidden=!low;
  renderQueue();
  requestAnimationFrame(()=>{
    upload.querySelector('.modal-body').scrollTop=0;
    drop.focus({preventScroll:true});
  });
}

function renderQueue(){
  queue.replaceChildren();
  pending.forEach((file,index)=>{
    const row=document.createElement('div');
    row.innerHTML='<span></span><small></small><button type="button">×</button>';
    row.firstChild.textContent=file.name;
    row.querySelector('small').textContent=(file.size/1e6).toFixed(1)+' MB';
    row.lastChild.setAttribute('aria-label','移除 '+file.name);
    row.lastChild.onclick=()=>{pending.splice(index,1);renderQueue()};
    queue.append(row);
  });
  submit.disabled=missingStore||!pending.length;
  submit.textContent=(ai.checked?'上传并分析':'仅存储并上传')+(pending.length?' ('+pending.length+')':'');
  submit.parentElement.dataset.cost=ai.checked?'按实际消耗计费':'0 积分';
}
function addFiles(list){
  const before=pending.length;
  for(const file of list){
    const limit={image:20,video:200,audio:50}[file.type.split('/')[0]];
    if(limit&&file.size<=limit*1e6&&pending.length<20)pending.push(file);
  }
  renderQueue();
  if(pending.length-before<list.length){
    const error=document.createElement('b');
    error.textContent='部分文件未添加，请检查格式、大小和数量。';
    queue.prepend(error);
  }
  files.value='';
}
drop.onclick=()=>files.click();
files.onchange=()=>addFiles(files.files);
drop.ondragover=e=>{e.preventDefault();drop.classList.add('drag')};
drop.ondragleave=()=>drop.classList.remove('drag');
drop.ondrop=e=>{e.preventDefault();drop.classList.remove('drag');addFiles(e.dataTransfer.files)};
ai.onchange=renderQueue;
byId('recharge').onclick=()=>{byId('recharge').textContent='演示模式 · 未接支付'};
upload.querySelectorAll('.modal-foot button,.modal-head button').forEach(btn=>{
  btn.onclick=()=>{pending=[];setState(returnState)};
});
all('.field').forEach((field,i)=>{
  const ctrl=field.querySelector('select,input,textarea');
  if(!ctrl)return;
  ctrl.id ||= 'control-'+i;
  const label=field.querySelector('label');
  if(label)label.htmlFor=ctrl.id;
});
all('.mini-pick').forEach((pick,i)=>{
  pick.insertAdjacentHTML('afterbegin','<div class="art '+['pose','clinic','proof'][i]+'"></div>');
  pick.tabIndex=0;
  pick.onkeydown=e=>{
    if(e.target===pick&&['Enter',' '].includes(e.key)){e.preventDefault();pick.click()}
  };
  pick.querySelector('button').onclick=e=>{
    e.stopPropagation();
    cards[[0,2,5][i]].click();
  };
});
document.addEventListener('keydown',e=>{
  const modal=document.querySelector('.modal-backdrop:not([hidden])');
  if(!modal||preview.open)return;
  if(e.key==='Escape')modal.querySelector('.modal-head button').click();
  if(e.key!=='Tab')return;
  const controls=[...modal.querySelectorAll('button,select,input,textarea')].filter(el=>el.offsetWidth&&!el.disabled);
  const edge=e.shiftKey?controls[0]:controls.at(-1);
  if(!modal.contains(document.activeElement)||document.activeElement===edge){
    e.preventDefault();
    (e.shiftKey?controls.at(-1):controls[0]).focus();
  }
});

// 仅在主动查看时打开说明，切换状态不遮挡页面。
function showRule(key){
  const titles={archived:'归档保护规则',trash:'回收站规则',operator:'运营专员权限','quota-full':'存储已超额，上传已暂停'};
  byId('rule-dialog').dataset.kind=key;
  byId('rule-title').textContent=titles[key];
  all('#rule-dialog .banner').forEach(item=>item.hidden=item.id!=='banner-'+key);
  byId('rule-dialog').showModal();
}

// 按当前锚点展示对应的演示素材，主视觉排在首位。
const samples={
  BRAND_LOGO:['mark','悦颜标准标识','悦颜横版标识'],
  STORE_ENV:['art clinic','静安旗舰店前台','徐汇店接待大厅','静安旗舰店门头','一楼咨询区'],
  HERO_PRODUCT:['art serum','水润精华主图','补水护理套装','精华液特写','秋季护理系列','焕肤体验装'],
  CUSTOMER_CASE:['art pose','护理体验记录','秋季补水回访','顾客体验分享'],
  CREDENTIAL_PROOF:['art proof','门店资质证书','专业服务认证']
};
function renderBindings(code){
  const [style,...items]=samples[code];
  byId('bound-count').textContent=items.length+' / 5';
  byId('slots').innerHTML=Array.from({length:5},(_,i)=>i<items.length?'<i class="filled"></i>':'<i></i>').join('');
  byId('bound-list').replaceChildren();
  items.forEach((title,i)=>{
    const row=document.createElement('div');
    row.className='binding';
    row.innerHTML=`<div class="thumb ${style}">${style==='mark'?'YUEYAN':''}</div>
      <div><strong>${title}</strong><small>合规通过</small></div>
      ${i?'<button class="btn">设为主视觉</button>':'<span class="pill info">主视觉</span>'}
      <button class="btn ghost">移出</button>`;
    if(i)row.querySelector('button').onclick=()=>{
      items.unshift(...items.splice(i,1));
      update();
    };
    row.lastElementChild.onclick=()=>{items.splice(i,1);update()};
    byId('bound-list').append(row);
  });
  byId('modal-anchor-manage').querySelector('.modal-foot button').disabled=items.length>=5;
  function update(){
    samples[code]=[style,...items];
    document.querySelector(`[data-slot="${code}"] .anchor-meta`).textContent=items.length?'主视觉 · '+items.length+' 条':'待补充';
    renderBindings(code);
  }
}

// 门店缺失时，即使拖入文件重新计算队列也不能提交。
let missingStore=false;
const storeChoices=Array.from(byId('upload-store').options,o=>o.textContent);
function configureStore(view){
  missingStore=view==='missing';
  const field=byId('upload-store');
  const choices=isOperatorMode?[missingStore?'未关联门店':storeChoices[1]]:storeChoices;
  field.replaceChildren(...choices.map(name=>new Option(name)));
  field.disabled=isOperatorMode;
  byId('store-warning').hidden=!missingStore;
  if(isOperatorMode)byId('upload-anchor-select').value='';
  if(!upload.hidden)renderQueue();
}

// 静态演示仅切换反馈，不发起扣款或修改真实门店。
function showScenario(view){
  const states={
    missing:['未关联门店，请联系老板分配门店后再上传。','查看上传限制',openNormalUpload],
    recover:['护理流程视频 · 正在恢复分析结果，请勿重复提交','恢复中'],
    speech:['护理口播 · 转写失败，未扣积分','重试分析','护理口播 · 已排队，分析成功后按实际消耗计费'],
    fallback:['静安店门头主视觉 · 未体检，AI 暂不使用。本店暂无其他可用素材，已回退至全品牌门头。','查看取材结果','AI 选用全品牌门头 · 合规通过。静安店原主视觉仍保留。'],
    scope:['门头主视觉改为静安店专属后，将从全品牌和徐汇店锚点移除。','确认调整归属','已改为静安店专属，徐汇店不再可见，全品牌门头待补充。']
  };
  const state=states[view];
  byId('scenario').hidden=!state;
  if(!state)return;
  const [message,label,next]=state;
  const action=byId('scenario-action');
  byId('scenario-text').textContent=message;
  action.hidden=false;
  action.disabled=!next;
  action.textContent=label;
  action.onclick=typeof next==='function'?next:()=>{
    byId('scenario-text').textContent=next;
    action.hidden=true;
  };
}
