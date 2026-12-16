const employees=['内容运营专员','客户服务专员','线索获取专员','合规审核专员']
let activeEmployee=-1,periodStart='',periodEnd='',monthView
const two=n=>String(n).padStart(2,'0')
const isoDate=d=>[d.getFullYear(),two(d.getMonth()+1),two(d.getDate())].join('-')
function placeMenu(el,anchor){
 const r=anchor.getBoundingClientRect()
 if(!el.matches(':popover-open'))el.showPopover()
 el.style.left=Math.max(6,Math.min(r.left,innerWidth-el.offsetWidth-8))+'px'
 el.style.top=Math.max(6,r.bottom+el.offsetHeight+8>innerHeight?r.top-el.offsetHeight-5:r.bottom+5)+'px'
}
function mountPickers(){
 const q=$('#staffQuery'),list=$('#people')
 q.oninput=()=>openStaff(false)
 q.onclick=()=>openStaff(true)
 list.ontoggle=()=>{const open=list.matches(':popover-open');q.setAttribute('aria-expanded',String(open));if(!open)q.removeAttribute('aria-activedescendant')}
 q.onkeydown=e=>{
  const items=[...list.children]
  if(e.key==='Enter'&&list.matches(':popover-open')){items[activeEmployee]?.click();return}
  if(e.key==='Tab'||e.key==='Escape'){list.hidePopover();return}
  if(!['ArrowDown','ArrowUp'].includes(e.key))return
  e.preventDefault()
  if(!list.matches(':popover-open'))return openStaff(true)
  if(!items.length)return
  activeEmployee=(activeEmployee+(e.key==='ArrowDown'?1:-1)+items.length)%items.length
  selectActive()
 }
 periodStart=periodEnd=''
}
function selectActive(){
 const items=[...$('#people').children]
 items.forEach((b,i)=>b.setAttribute('aria-selected',String(i===activeEmployee)))
 if(items[activeEmployee])$('#staffQuery').setAttribute('aria-activedescendant',items[activeEmployee].id)
 else $('#staffQuery').removeAttribute('aria-activedescendant')
}
function openStaff(all){
 const q=$('#staffQuery'),list=$('#people')
 q.focus();list.replaceChildren()
 for(const name of employees.filter(n=>all||n.includes(q.value.trim()))){
  const option=document.createElement('button')
  option.setAttribute('role','option');option.tabIndex=-1;option.id='staff'+employees.indexOf(name)
  option.innerHTML='<span class="avatar">'+name[0]+'</span>'+name
  option.onclick=()=>{q.value=name;list.hidePopover();q.focus()}
  list.append(option)
 }
 activeEmployee=Math.max(0,employees.indexOf(q.value))
 if(!list.children.length)list.textContent='没有匹配的员工'
 selectActive();list.style.width=q.offsetWidth+'px';placeMenu(list,q)
}
function openDates(){
 monthView=periodStart?new Date(periodStart.slice(0,7)+'-01T12:00'):new Date()
 monthView.setDate(1)
 paintDates()
 $('#dates .edge,#dates .today,#dates .days button')?.focus({preventScroll:true})
}
function changeMonth(step){
 monthView.setMonth(monthView.getMonth()+step);paintDates()
 $('#dates [aria-label="'+(step<0?'上个月':'下个月')+'"]').focus()
}
function paintDates(){
 const y=monthView.getFullYear(),m=monthView.getMonth(),today=isoDate(new Date())
 const menu=$('#dates')
 let cells=[...'一二三四五六日'].map(n=>'<small>'+n+'</small>').join('')+'<span></span>'.repeat((monthView.getDay()+6)%7)
 for(let i=1;i<=new Date(y,m+1,0).getDate();i++){
  const day=isoDate(new Date(y,m,i))
  const c=day===periodStart||day===periodEnd?'edge':day>periodStart&&day<periodEnd?'between':day===today?'today':''
  cells+='<button class="'+c+'" aria-label="'+day+'" onclick="chooseDay(this)">'+i+'</button>'
 }
 menu.innerHTML=row('<button class="quiet" aria-label="上个月" onclick="changeMonth(-1)">'+kitIcon('prev')+'</button><b>'+y+' 年 '+(m+1)+' 月</b><button class="quiet push" aria-label="下个月" onclick="changeMonth(1)">'+kitIcon('next')+'</button>')+
 '<div class="days">'+cells+'</div><p role="status">'+(periodStart&&!periodEnd?'已选 '+periodStart+'，请选择结束日期':'请选择开始日期')+'</p><footer>'+btn('近 7 天','recentDays(7)','link')+btn('近 30 天','recentDays(30)','link')+btn('清空','recentDays(0)','link push')+'</footer>'
 placeMenu(menu,$('#range'))
}
function chooseDay(el){
 const day=el.getAttribute('aria-label')
 if(!periodStart||periodEnd){periodStart=day;periodEnd='';paintDates();$('#dates .edge').focus();return}
 ;[periodStart,periodEnd]=[periodStart,day].sort();finishDates()
}
function recentDays(n){
 const d=new Date();periodEnd=n?isoDate(d):''
 d.setDate(d.getDate()-n+1);periodStart=n?isoDate(d):'';finishDates()
}
function finishDates(){
 $('#range span').textContent=periodStart?periodStart+' 至 '+periodEnd:'开始日期　至　结束日期'
 $('#dates').hidePopover();$('#range').focus()
}
