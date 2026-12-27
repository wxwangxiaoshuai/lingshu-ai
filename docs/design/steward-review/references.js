// 引用与对应的语句一起出现。知识库摘录和公开网页沿用同一套悬浮与键盘交互。
const referenceData={
  book:{name:'预约须知',title:'门店预约须知',meta:'第 2 节 · 到店时间',text:'周末烫染请至少提前一天预约，并在预约时说明近期染烫情况。',mark:'至少提前一天预约',extra:'如需调整时间，请联系门店，等造型师确认后再到店。'},
  care:{name:'护理手册',title:'烫染与护理手册',meta:'第 4 节 · 发质评估',text:'首次到店的顾客需预留 15 分钟，供造型师检查发质、了解染烫史并确认护理方案。',mark:'预留 15 分钟',extra:'评估时间单独计算，不占用原定的护理时长。'},
  report:{name:'新客明细',title:'新客来源明细.xlsx',meta:'飞扬美发 · 12 月 14 日至 20 日',text:'上周共 90 人咨询，42 人到店。其中老客推荐 22 人，16 人到店，到店率为 72.7%。',mark:'到店率为 72.7%',extra:'以首次咨询渠道为准。每位顾客在同一周期内仅计一次。',icon:'FileSpreadsheet'},
  holiday:{name:'首都之窗',title:'国务院办公厅关于2026年部分节假日安排的通知',meta:'北京市人民政府 · 2025 年 11 月 4 日',text:'2026 年中秋节从 9 月 25 日（周五）至 27 日（周日）放假，共 3 天。',mark:'9 月 25 日',url:'https://www.beijing.gov.cn/zhengce/zhengcefagui/202511/t20251104_4258873.html'}
}
function refPill(id){
  const r=referenceData[id]
  const label=(r.url?'联网搜索':'知识库')+'，'+r.title
  return btn('ref:'+id,icon(r.url?'Globe':r.icon||'BookOpen',13)+esc(r.name),'ref-pill'+(r.url?' web':''),`aria-label="查看引用，${esc(label)}" aria-expanded="false" aria-haspopup="dialog"`)
}
function referenceChat(){
  return `<p>2026 年中秋假期是 <b>9 月 25 日至 27 日</b>，从周五到周日，共 3 天。${refPill('holiday')}</p>
  <h3>如果门店照常营业，建议这样安排</h3>
  <p><b>最晚 9 月 24 日确认首日预约。</b> 烫染需提前一天预约。${refPill('book')}</p>
  <p><b>给新客多留 15 分钟。</b> 评估发质后，再确定护理方案。${refPill('care')}</p>
  <blockquote>您好，中秋假期您哪天方便到店？如果近期染烫过，也请告诉我大概时间。</blockquote>`
}
function refAnswer(web){
  const text=web?`<p>2026 年中秋节假期是 <b>9 月 25 日至 27 日</b>，从周五到周日，共 3 天。${refPill('holiday')}</p>
    <p>门店要求提前一天预约烫染。建议最晚 <b>9 月 24 日</b> 确认首日预约。${refPill('book')}</p>`:
    `<p>这 <b>15 分钟</b> 是留给首次到店的顾客做发质评估的。造型师会先检查发质，了解近期染烫情况，再确定护理方案。${refPill('care')}</p>
    <p>如果安排在周末，还要提醒顾客<b>至少提前一天预约</b>。${refPill('book')}</p>`
  const offline=exMode===3
  return `<div class="ref-answer ex-body">${text}${offline?'<small>'+icon('WifiOff',14)+'已离线，仍可查看已加载的摘录。</small>':''}</div>`
}
const refBox=document.createElement('aside')
refBox.hidden=true
refBox.className='ref-preview'
refBox.id='refPreview'
refBox.setAttribute('role','dialog')
refBox.setAttribute('aria-labelledby','refTitle')
document.body.append(refBox)
let refAnchor=null,refPinned=false,refTimer,refDelay,refRestoring=false
function closeRef(restore=false){
  clearTimeout(refTimer);clearTimeout(refDelay)
  const el=refAnchor
  refAnchor=null
  refPinned=false
  refBox.hidden=true
  refBox.replaceChildren()
  el?.setAttribute('aria-expanded','false')
  el?.removeAttribute('aria-controls')
  if(restore&&el?.isConnected){
    refRestoring=true
    el.focus({preventScroll:true})
    refRestoring=false
  }
}
function placeRef(){
  if(!refAnchor)return
  if(!refAnchor.isConnected||!refAnchor.getClientRects().length)return closeRef()
  const rect=refAnchor.getBoundingClientRect(),gap=9
  const area=refAnchor.closest('.ex-scroll,#thread')?.getBoundingClientRect()
  if(area&&(rect.bottom<area.top||rect.top>area.bottom))return closeRef()
  const above=rect.top-gap-10,below=innerHeight-rect.bottom-gap-10
  refBox.style.maxHeight='min(410px,calc(100dvh - 24px))'
  const w=refBox.offsetWidth,h=refBox.offsetHeight
  // 同段还有其他引用时，优先利用行尾空白，避免浮层截断下一句。
  const cluster=refAnchor.closest('.ref-answer,.answer')
  const edge=cluster?Math.max(rect.right,...$$('.ref-pill',cluster).map(p=>p.getBoundingClientRect().right)):rect.right
  const side=cluster&&edge-rect.right<96&&edge+gap+w+12<innerWidth
  if(side&&innerHeight>h+30){
    refBox.style.left=edge+gap+'px'
    refBox.style.top=Math.min(innerHeight-h-12,Math.max(12,rect.top-22))+'px'
    return
  }
  const first=refAnchor.closest('p')?.nextElementSibling
  const up=(above>=h&&first&&innerWidth>=700)||(below<h&&above>below)
  const left=Math.max(12,Math.min(innerWidth-w-12,rect.right-w+16))
  if(Math.max(above,below)>120&&Math.max(above,below)<h)refBox.style.maxHeight=Math.max(above,below)+'px'
  const top=up?rect.top-refBox.offsetHeight-gap:rect.bottom+gap
  refBox.style.left=left+'px'
  refBox.style.top=Math.max(10,Math.min(innerHeight-refBox.offsetHeight-10,top))+'px'
}
function showRef(el,pin=false){
  clearTimeout(refDelay);clearTimeout(refTimer)
  if(!el.isConnected||modal.open)return
  if(el!==refAnchor)closeRef()
  const r=referenceData[el.dataset.do.split(':')[1]]
  refAnchor=el;refPinned=pin
  const offline=!!el.closest('.ref-answer')&&exMode===3
  el.setAttribute('aria-expanded','true')
  el.setAttribute('aria-controls',refBox.id)
  const link=r.url?(offline?'':`<a href="${r.url}" target="_blank" rel="noopener noreferrer">打开原文${icon('ArrowUpRight',14)}</a>`):btn('refRead','查看原文'+icon('ChevronRight',14),'link')
  refBox.innerHTML=`<div class="row ref-from${r.url?' web':''}">${icon(r.url?'Globe':r.icon||'BookOpen',16)}${r.url?'联网搜索':'知识库'}${tool('refClose','X','关闭引用','tiny push')}</div>
    <h3 id="refTitle">${esc(r.title)}</h3><small>${esc(r.meta)}</small>
    <p>${esc(r.text).replace(r.mark,'<mark>'+r.mark+'</mark>')}</p>
    <div class="row ref-bottom"><small>${offline?'离线摘录':r.url?'beijing.gov.cn':'飞扬美发 · 门店资料'}</small>${link}</div>`
  refBox.hidden=false
  placeRef()
}
function leaveRef(){
  clearTimeout(refDelay);clearTimeout(refTimer)
  // 进入摘录时取消关闭计时，避免浮层隐藏再打开时残留的悬停状态。
  if(!refPinned)refTimer=setTimeout(()=>{
    if(!refPinned&&!refBox.contains(document.activeElement)&&!refAnchor?.matches(':focus-visible'))closeRef()
  },refBox.getBoundingClientRect().left>(refAnchor?.getBoundingClientRect().right??0)+20?380:190)
}
Object.assign(commands,{
  ref:el=>{
    if(el===refAnchor&&refPinned)return closeRef(true)
    showRef(el,true)
  },
  refClose:()=>closeRef(true),
  refRead:()=>{
    const r=referenceData[refAnchor.dataset.do.split(':')[1]]
    closeRef(true)
    openBox(r.title,`<article class="ref-paper"><small>飞扬美发　/　知识库</small><h3>${esc(r.meta)}</h3>
      <p>${esc(r.text).replace(r.mark,'<mark>'+r.mark+'</mark>')}</p><p>${esc(r.extra)}</p></article>`)
  }
})
document.addEventListener('pointerover',e=>{
  if(e.pointerType==='touch'||refPinned)return
  const el=e.target.closest('.ref-pill')
  if(!el||el.contains(e.relatedTarget))return
  clearTimeout(refTimer);clearTimeout(refDelay)
  if(el!==refAnchor)refDelay=setTimeout(()=>showRef(el),155)
})
document.addEventListener('pointerout',e=>{
  const el=e.target.closest('.ref-pill')
  if(el&&!el.contains(e.relatedTarget))leaveRef()
})
refBox.onpointerenter=()=>clearTimeout(refTimer)
refBox.onpointerleave=leaveRef
document.addEventListener('pointerdown',e=>{
  if(refAnchor&&!refBox.contains(e.target)&&!refAnchor.contains(e.target))closeRef()
})
document.addEventListener('focusin',e=>{
  if(refRestoring||refBox.contains(e.target))return
  if(e.target.matches('.ref-pill:focus-visible')&&e.target!==refAnchor)return showRef(e.target)
  if(e.target!==refAnchor)closeRef()
})
document.addEventListener('keydown',e=>{
  if(!refAnchor||e.isComposing)return
  if(e.key==='Escape'){e.preventDefault();e.stopPropagation();closeRef(true);return}
  if(e.key!=='Tab')return
  const list=$$('button,a',refBox)
  if(e.target===refAnchor&&!e.shiftKey){e.preventDefault();list[0].focus();return}
  if(e.target===list[0]&&e.shiftKey){e.preventDefault();closeRef(true);return}
  if(e.target===list.at(-1)&&!e.shiftKey)closeRef(true)
},true)
document.addEventListener('scroll',placeRef,true)
window.addEventListener('resize',placeRef)
