const metrics=[
  {name:'到店人数',unit:'人',values:[[12,16,14,18,16,22,28],[11,10,13,11,15,20,25],[8,12,10,12,11,18,19]],max:30},
  {name:'实收金额',unit:'元',values:[[3100,4320,3110,4680,3880,5920,7750],[2520,2260,3380,2480,3920,5200,6700],[1840,2900,2180,3050,2640,4640,4950]],max:9000},
  {name:'首次到店',unit:'人',values:[[3,4,3,7,6,8,11],[3,2,5,3,4,9,10],[2,2,3,4,3,8,7]],max:12}
]
const fmt=n=>n.toLocaleString('zh-CN')
const total=arr=>arr.reduce((v,n)=>v+n,0)
const periods=['12 月 14 日 – 20 日','12 月 7 日 – 13 日']
const days=['一','二','三','四','五','六','日']
let week=0,metric=0,seats=12
function chartHeader(){
  return `<div class="row chart-head">
    <div class="metrics" role="group" aria-label="门店经营概览">${metrics.map((m,i)=>
      btn('metric:'+i,m.name,'measure',`aria-pressed="${i===metric}"`)
    ).join('')}</div>
    ${btn('period',periods[week]+icon('ChevronDown',14),'push sub date')}
    ${tool('expand','Maximize2','展开图表与每日明细','tiny',15)}</div>`
}
function aggregates(){
  const m=metrics[metric],value=total(m.values[week]),before=total(m.values[week+1])
  const change=((value-before)*100/before).toFixed(1)
  return `<div class="chart-result row" aria-live="polite">
    <div class="chart-total"><b>${metric===1?'¥':''}${fmt(value)}</b>${metric===1?'':m.unit}</div>
    <span class="green row" aria-label="环比增长 ${change}%">${icon('TrendingUp',15)}${change}%</span>
    <span class="diff">比前一周多 ${fmt(value-before)} ${m.unit}</span>
    <div class="keys row push"><span class="row"><i></i>所选周</span><span class="row"><i></i>前一周</span></div>
  </div>`
}
// 保持曲线单调，不在相邻日期之间制造不存在的高点或低点。
function lineFor(values){
  const points=values.map((v,i)=>[i*108,120-v/metrics[metric].max*120])
  let d=`M0 ${points[0][1]}`
  const smooth=(a,b)=>Math.sign(a)!==Math.sign(b)?0:Math.sign(a)*Math.min(Math.abs(a),Math.abs(b))*.45
  for(let i=1;i<points.length;i++){
    const [x1,y1]=points[i-1],[x2,y2]=points[i]
    const a=y1-(points[i-2]?.[1]??y1),b=y2-y1,c=(points[i+1]?.[1]??y2)-y2
    d+=` C${x1+40} ${y1+smooth(a,b)} ${x2-40} ${y2-smooth(b,c)} ${x2} ${y2}`
  }
  return d
}
function graph(id='g'){
  const m=metrics[metric],v=m.values[week],prev=m.values[week+1],a=lineFor(v),b=lineFor(prev)
  const ygrid=[0,1,2,3].map(i=>`<div class="grid-tick" style="bottom:${i*100/3}%"><span>${fmt(m.max*i/3)}</span></div>`).join('')
  const xgrid=days.map((day,i)=>`<span class="axis-label" style="left:${i*100/6}%">周${day}</span>`).join('')
  const point=(val,i)=>`<i class="datum" style="left:${i*100/6}%;bottom:${100*val/m.max}%"></i>`
  const label=days.map((day,i)=>`周${day} ${v[i]} ${m.unit}，前一周 ${prev[i]} ${m.unit}`).join('。')
  return `<div class="plot" role="img" aria-label="${m.name}。${label}" data-week="${week}" data-metric="${metric}">
   ${ygrid}${xgrid}
   <svg viewBox="0 0 648 120" preserveAspectRatio="none" aria-hidden="true">
    <defs><linearGradient id="${id}" x2="0" y2="1"><stop stop-color="var(--brand)" stop-opacity=".13"/><stop offset="1" stop-color="var(--brand)" stop-opacity="0"/></linearGradient></defs>
    <g class="plot-data"><path d="${a} V120 H0Z" fill="url(#${id})"/>
     <path d="${b}" fill="none" stroke="var(--ref-wb-jade-2)" stroke-width="1.5" stroke-linecap="round" stroke-dasharray="4 6"/>
     <path d="${a}" stroke="var(--brand)" stroke-width="2.5" stroke-linecap="round" fill="none"/>
    </g>
   </svg><div class="markers" aria-hidden="true"><i class="day-rule" hidden></i>${v.map(point).join('')}</div>
   <div class="hover-point" hidden></div></div>`
}
function insight(){
  return `<section class="surface insight" aria-label="门店经营概览">${chartHeader()}${aggregates()}<div class="series">${graph()}</div></section>`
}
function showPoint(e){
  const plot=e.target.closest('.plot')
  if(!plot)return
  const {left,width}=plot.getBoundingClientRect()
  const i=Math.min(6,Math.max(0,Math.round((e.clientX-left)*6/width)))
  if(+plot.dataset.day===i)return
  plot.dataset.day=i
  const m=metrics[+plot.dataset.metric],w=+plot.dataset.week
  const line=$('.day-rule',plot),tooltip=$('.hover-point',plot)
  line.hidden=false
  line.style.left=i*100/6+'%'
  $$('.datum',plot).forEach((dot,j)=>dot.classList.toggle('live-day',i===j))
  tooltip.hidden=false
  tooltip.style.left=i*100/6+'%'
  const gap=width<240?3:10
  tooltip.style.transform=i<3?`translateX(${gap}px)`:`translateX(calc(-100% - ${gap}px))`
  tooltip.innerHTML=`<b>12 月 ${14-w*7+i} 日 · 周${days[i]}</b>
    <span>${m.name}<strong>${fmt(m.values[w][i])} ${m.unit}</strong></span>
    <span>前一周<strong>${fmt(m.values[w+1][i])} ${m.unit}</strong></span>`
}
document.addEventListener('pointermove',showPoint)
document.addEventListener('pointerdown',showPoint)
document.addEventListener('pointerout',e=>{
  const plot=e.target.closest('.plot')
  if(!plot||plot.contains(e.relatedTarget))return
  delete plot.dataset.day
  $('.hover-point',plot).hidden=true
  $('.day-rule',plot).hidden=true
  $('.live-day',plot)?.classList.remove('live-day')
})
function dailyTable(){
  return `<div class="table-wrap"><table><thead><tr><th>日期</th>${metrics.map(m=>`<th>${m.name}（${m.unit}）</th>`).join('')}</tr></thead>
    <tbody>${days.map((d,i)=>`<tr><td>12 月 ${14-week*7+i} 日　周${d}</td>${metrics.map(m=>`<td>${fmt(m.values[week][i])}</td>`).join('')}</tr>`).join('')}</tbody></table></div>`
}
function updateChart(){
  const el=$$('.insight').at(-1)
  const id=$('linearGradient',el).id
  el.innerHTML=chartHeader()+aggregates()+`<div class="series">${graph(id)}</div>`
}
function calcContent(){
  return `<div class="row"><h3>周末预约测算</h3><small class="push">12 月 26 日 – 27 日</small></div>
   <p id="forecast" class="forecast row" role="status"></p>
   <div class="capacity-line" aria-hidden="true">${Array.from({length:60},(_,i)=>`<i class="${i<42?'taken':'free'}"></i>`).join('')}</div>
   <div class="capacity"><span>已预约 42 人</span><span>新增 <b class="gain">${seats} 人</b></span><span>预留 <b id="left">${18-seats} 人</b></span></div>
   <div class="row"><label for="seats">新增预约名额</label><b id="count" class="count push blue">${seats} 人</b></div>
   <input type="range" name="seats" id="seats" class="seats" min="0" max="18" value="${seats}" aria-describedby="forecast">
   <div class="row"><small>0 人</small><small class="push">18 人</small></div>`
}
function setupCalc(){
  const input=$('#seats')
  if(!input)return
  input.oninput=()=>{
    seats=+input.value
    $('#left').textContent=18-seats+' 人'
    $('#count').textContent=seats+' 人'
    input.setAttribute('aria-valuetext',seats+' 人')
    const card=input.closest('.calc')
    $('.gain',card).textContent=seats+' 人'
    $$('.capacity-line .free',card).forEach((tick,i)=>tick.classList.toggle('added',i<seats))
    $('#forecast').innerHTML=`<span>预计增加实收<br><b>¥${fmt(seats*260)}</b></span>
      <small class="push">约满后 ${42+seats} / 60 人<br>按上周人均实收 260 元估算</small>`
    const saturday=Math.round(seats*5/12)
    const schedule=$('#schedule')
    if(schedule)schedule.textContent=seats?`周六可加 ${saturday} 人，周日可加 ${seats-saturday} 人。顾客回复意向后，再逐一核对具体时间。`:'保留全部空位，本次不发邀约。'
    input.style.setProperty('--booked',seats*100/18+'%')
    $('[data-do="composeOffer"]',card).disabled=!seats
  }
  input.oninput()
}
function estimate(){
  const calc=`<section class="surface calc">${calcContent()}<div class="foot row">${btn('resetCalc',icon('RotateCcw',14)+'恢复建议','sub')}${btn('composeOffer','生成邀约文案'+icon('ArrowRight'),'primary push')}</div></section>`
  return `<p>周末两天还剩 <b>18 个空位</b>。建议先放出 12 个预约名额，留 6 个给临时到店的顾客。</p>${calc}<p id="schedule">周六可加 5 人，周日可加 7 人。顾客回复意向后，再逐一核对具体时间。</p>`
}
Object.assign(commands,{
  metric:(el,i)=>{metric=+i;updateChart();$$('.insight [data-do="metric:'+i+'"]').at(-1).focus({preventScroll:true})},
  period:el=>pop(el,'period',periods.map((p,i)=>entry('week:'+i,'CalendarDays',p,'',week===i?icon('Check'):'')).join(''),216,'right'),
  week:(el,i)=>{week=+i;updateChart()},
  expand:()=>openBox('门店经营概览 · '+periods[week],`<div class="details-plot"><b>${metrics[metric].name}</b>${aggregates()}${graph('large')}</div>${dailyTable()}<p class="small">数据来源　门店预约、到店明细表 · 按到店日期统计</p>`,'',760),
  resetCalc:()=>{$('#seats').value=12;$('#seats').oninput()},
  composeOffer:el=>{
    if(run)return
    $('#seats').disabled=true
    nextTurn(el,`按 ${seats} 个名额写一条周末老客邀约。`,'approval')
  }
})
