const all = selector => [...document.querySelectorAll(selector)];
const query = document.querySelector('.search-wrap input');
const filters = all('#filter-bar select');
const paths = [
  'M12 2Q13 11 22 12Q13 13 12 22Q11 13 2 12Q11 11 12 2Z',
  'M9 12a4 4 0 1 0 0-8 4 4 0 1 0 0 8M2 21a7 7 0 0 1 14 0M16 5q7 4 0 7M17 15q5 1 5 6',
  'M12 6Q8 3 2 5V19Q8 17 12 20Q16 17 22 19V5Q16 3 12 6V20',
  'M3 4H21V20H3ZM3 17L9 11L14 16L17 13L21 17M16 8h1',
  'M5 3H19V21H5ZM8 12L11 15L16 9',
  'M18 10a8 8 0 1 1-16 0 8 8 0 1 1 16 0M16 16L22 22',
  'M3 20V13H7V20ZM10 20V8H14V20ZM17 20V3H21V20Z'
];
all('.nav-item').forEach((el,i)=>{
  el.insertAdjacentHTML('afterbegin',`<svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-linejoin="round" stroke-width="1.7"><path d="${paths[i]}"/></svg>`);
});
all('.anchor-thumb.has-img').forEach((el,i)=>{
  el.textContent=i?'':'YUEYAN';
  el.className='anchor-thumb '+['mark','art clinic','art serum','art pose','art proof'][i];
});
const gallery=document.querySelector('#gallery-grid');
for(const [slot,title,style] of [['BRAND_LOGO','悦颜品牌标识','mark'],['CREDENTIAL_PROOF','门店资质证书','art proof']]){
  gallery.insertAdjacentHTML('beforeend',`<article class="asset-card" data-slot="${slot}">
    <div class="asset-preview ${style}">${style==='mark'?'YUEYAN':''}<span class="badge-tl mono">1:1 · 图片</span><span class="badge-tr pill ok">合规通过</span></div>
    <div class="asset-body"><div class="asset-title">${title}</div><div class="tag-row"><span class="tag">全品牌通用</span></div></div></article>`);
}
all('.gallery .asset-preview').forEach((el,i)=>{
  if(i===4||i===5)return;
  [...el.childNodes].filter(n=>n.nodeType===3).forEach(n=>n.remove());
  el.className+=' '+['art pose','art serum poster','art clinic','','','','art serum','art clinic'][i];
});
for(let i=0;i<70;i++){
  const bar=document.createElement('i');
  bar.style.height=5+Math.abs(Math.sin(i*1.7)*Math.cos(i*.12))*49+'%';
  document.querySelector('.asset-preview.audio').append(bar);
}
// 仅用本地样例演示检索，避免向外部服务发送输入。
const cards=all('.gallery .asset-card');
const keywords=['短视频 竖屏 客户对比案例 对话入库','全品牌通用 网页上传 产品展示','横屏 网页上传 门店实拍 环境','口播钩子 全品牌通用','方图 网页上传','方图 网页上传 信任背书','图片 横屏 网页上传','图片 横屏 网页上传'];
const usage=[6,0,0,3,0,0];
const leads=[4,0,0,2,0,0];
function refresh(){
  const words=query.value.trim().split(/\s+/);
  filters.slice(0,-1).forEach(f=>{if(f.selectedIndex&&!f.hidden)words.push(f.value.split(' ')[0])});
  const rank=[null,usage,leads][filters.at(-1).selectedIndex];
  cards.forEach((card,i)=>{
    const content=card.textContent+keywords[i];
    card.hidden=Boolean(activeSlot&&card.dataset.slot!==activeSlot)||words.some(w=>!content.toLowerCase().includes(w.toLowerCase()));
    card.style.order=rank?-(rank[i]||0):i;
  });
  document.querySelector('#miss').hidden=document.querySelector('#filter-bar').hidden||cards.some(c=>!c.hidden&&!c.parentElement.hidden);
}
filters.forEach(f=>{f.setAttribute('aria-label',f.options[0].text);f.onchange=refresh});
query.oninput=refresh;
document.querySelector('#reset').onclick=()=>{
  query.value='';
  filters.forEach(f=>f.selectedIndex=0);
  clearAnchorFilter();
  query.focus();
};
all('.anchor-slot,.nav-item[onclick],article[onclick]').forEach(el=>{
  el.tabIndex=0;
  el.onkeydown=e=>{
    if(e.target!==el||!['Enter',' '].includes(e.key))return;
    e.preventDefault();
    el.click();
  };
});
// 合规编辑演示仅对应活动海报，其余样例打开各自的素材预览。
const preview=document.createElement('dialog');
preview.className='quick-view';
preview.setAttribute('aria-labelledby','preview-name');
document.body.append(preview);
cards.slice(0,6).forEach((card,i)=>{
  if(i===1)return;
  card.tabIndex=0;
  card.setAttribute('role','button');
  card.onclick=()=>{
    preview.innerHTML='<form method="dialog"><button class="btn">关闭</button><h2 id="preview-name" class="h2"></h2></form>';
    preview.querySelector('h2').textContent=card.querySelector('.asset-title').textContent;
    preview.append(...[...card.children].map(child=>child.cloneNode(true)));
    preview.showModal();
  };
  card.onkeydown=e=>{
    if(['Enter',' '].includes(e.key)){e.preventDefault();card.click()}
  };
});
