// 同一回复按块追加。切换指标仅替换图表；测算、已展开引用和输入草稿独立保留。
const monthlyData=[
 ['营业收入','万',[76,92,85,106,108.5,128.6],60,140],
 ['净利润','万',[18,22.7,20.8,26.3,29.2,32.8],10,40],
 ['新增客户','人',[226,268,252,318,357,386],200,400]
]
let metric=0,months=6,income=130,margin=25,phase=5,clockId
const localBtn=(key,txt,cls='')=>'<button class="'+cls+'" data-month="'+key+'">'+txt+'</button>'
function chart(){
 const [name,unit,values,min,max]=monthlyData[metric]
 const ys=values.slice(-months),x=i=>100*i/(months-1),y=v=>100*(max-v)/(max-min)
 const ticks=Array.from({length:5},(_,i)=>max-i*(max-min)/4)
 const grid=ticks.map(v=>'<path d="M0 '+y(v)+'H100" vector-effect="non-scaling-stroke" stroke="#e6ebf1" stroke-dasharray="3 4"/>').join('')
 const points=ys.map((v,i)=>x(i)+','+y(v)).join(' ')
 return '<div class="trendHead flex"><h3 class="grow">'+name+'趋势</h3>'+[6,3].map(n=>'<button data-month="period'+n+'" aria-pressed="'+(n===months)+'">近 '+n+' 月</button>').join('')+'</div><div class="curve">'+
 '<svg viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true">'+grid+'<polyline points="'+points+'" fill="none" stroke="#478cf4" stroke-width="2" vector-effect="non-scaling-stroke"/></svg>'+
 ticks.map(v=>'<span class="tick" style="top:'+y(v)+'%">'+v+unit+'</span>').join('')+
 ys.map((v,i)=>'<button class="point" style="left:'+x(i)+'%;top:'+y(v)+'%" data-point="'+i+'" aria-label="'+(13-months+i)+'月，'+name+v+unit+'"></button><span class="period" style="left:'+x(i)+'%">'+(13-months+i)+'月</span>').join('')+
 '<i class="guide" hidden></i><span class="readout" hidden></span></div>'
}
function valuesView(){
 return monthlyData.map(([name,unit,vs],i)=>'<button data-month="metric'+i+'" aria-pressed="'+(metric===i)+'"><span>'+name+'</span><b>'+vs[5]+(i===2?'':unit)+'</b><em>↑ '+((vs[5]/vs[4]-1)*100).toFixed(1)+'%</em></button>').join('')
}
function forecast(){
 return '<figure class="forecast arrive"><div class="flex"><h3 class="grow">下月利润测算</h3>'+localBtn('reset','重置','quiet')+'</div>'+
 [['预计月收入','income',60,200,income],['净利润率','margin',10,40,margin]].map(([title,key,min,max,value])=>'<label><span class="flex">'+title+'<b class="push" id="'+key+'Label"></b></span><input type="range" min="'+min+'" max="'+max+'" id="'+key+'" value="'+value+'"></label>').join('')+
 '<div class="total"><div><small>预计月净利润</small><output id="profit" for="income margin"></output></div><small id="delta" class="push"></small></div></figure><p id="interpret"></p><div class="after flex">'+localBtn('goal','净利润达到 35 万需要多少收入？')+localBtn('continue','按这组数字继续分析')+'</div><p id="answer" aria-live="polite"></p>'
}
function recalc(){
 if(!$('profit'))return
 for(const [id,v,u] of [['income',income,' 万元'],['margin',margin,'%']]){
  const slider=$(id);slider.value=v;slider.style.setProperty('--fill',(v-slider.min)/(slider.max-slider.min)*100+'%')
  $(id+'Label').textContent=v+u;slider.setAttribute('aria-valuetext',v+u)
 }
 const cents=income*margin,diff=cents-3280
 $('profit').textContent=Number((cents/100).toFixed(2))+' 万元'
 $('delta').textContent=diff?'比 12 月'+(diff>0?'多':'少')+Math.abs(diff)*100+' 元':'与 12 月持平'
 $('interpret').innerHTML='按 <strong>'+income+' 万元</strong> 的月收入测算，净利率每提高 1 个百分点，月利润就增加 <strong>'+income*100+' 元</strong>。'
 $('answer').textContent=''
}
const fragments=[
 '<p class="arrive">12 月总店的收入和利润都在增长。值得留意的是，<strong>收入涨了 18.5%，净利润只涨了 12.3%</strong>。</p>',
 '<figure class="arrive" id="analysis"><figcaption>总店经营 · 12 月环比<span>模拟数据</span></figcaption><div class="values"></div><div id="series"></div></figure>',
 '',
 '<p class="arrive">从 11 月到 12 月，净利率由 26.9% 降到了 25.5%。每赚 100 元收入，留下的利润少了约 1.4 元。建议先核对<strong>折扣、耗材和人工成本</strong>，再判断是哪一项拉低了利润。</p><p class="arrive">如果下个月营收继续增长，利润能跟上吗？拖动下面两个数值，就能看到不同情况下的结果。</p>',
 ''
]
function insertStage(root,n){
 if(n===2){const el=root.querySelector('#series');el.className='arrive';el.innerHTML=chart();return}
 root.insertAdjacentHTML('beforeend',n===4?forecast():fragments[n])
 if(n===1)root.querySelector('.values').innerHTML=valuesView()
}
function monthView(){
 const root=document.createElement('div');root.id='monthly'
 for(let i=0;i<phase;i++)insertStage(root,i)
 queueMicrotask(recalc)
 return speech('帮我复盘一下总店下半年的经营情况，再算算下个月能赚多少。')+actor.replace('data-do="trace" aria-expanded="false"','data-month="play"').replace('处理过程','重播生成').replace(icon('chevron-down'),'')+root.outerHTML
}
window.finishFlow=()=>{clearTimeout(clockId);phase=5}
function playMonth(){
 clearTimeout(clockId)
 const root=$('monthly')
 root.replaceChildren();phase=0
 const advance=()=>{
  if(!root.isConnected){phase=5;return}
  insertStage(root,phase++)
  if(phase<5)clockId=setTimeout(advance,[0,460,500,720,640][phase])
  else recalc()
 }
 advance()
}
function pointInfo(e){
 const t=e.target.closest('[data-point]');if(!t)return
 const curve=t.closest('.curve'),guide=curve.querySelector('.guide'),tip=curve.querySelector('.readout')
 guide.hidden=tip.hidden=['pointerout','focusout'].includes(e.type)
 const i=Number(t.dataset.point),[name,unit,vs]=monthlyData[metric]
 guide.style.left=t.style.left
 tip.style.left=i<(months-1)/2?'calc('+t.style.left+' + 10px)':'auto'
 tip.style.right=i>=(months-1)/2?'calc('+(100-parseFloat(t.style.left))+'% + 10px)':'auto'
 tip.innerHTML='<b>'+(13-months+i)+' 月</b><br>'+name+'　'+vs.at(i-months)+unit
}
for(const event of ['pointerover','pointerout','focusin','focusout'])document.addEventListener(event,pointInfo)
document.addEventListener('input',e=>{
 if(!e.target.closest('.forecast'))return
 income=Number($('income').value);margin=Number($('margin').value);recalc()
})
document.addEventListener('click',e=>{
 const key=e.target.closest('[data-month]')?.dataset.month;if(!key)return
 if(key==='play')return playMonth()
 if(key.startsWith('metric')||key.startsWith('period')){
  if(key.startsWith('metric'))metric=Number(key.at(-1));else months=Number(key.at(-1))
  document.querySelectorAll('.values button').forEach((b,i)=>b.setAttribute('aria-pressed',i===metric))
  $('series').innerHTML=chart()
  if(key.startsWith('period'))document.querySelector('[data-month="'+key+'"]').focus({preventScroll:true})
 }
 if(key==='reset'){income=130;margin=25;recalc()}
 if(key==='goal')$('answer').textContent='按 '+margin+'% 的净利率，月收入至少需要 '+(Math.ceil(350000/margin)/100)+' 万元。'
 if(key==='continue'){
  if(draft.value)return toast('输入框里还有草稿，已为你保留')
  draft.value='按月收入 '+income+' 万元、净利率 '+margin+'% 测算，请拆解客单价和到店人数目标。';syncComposer();draft.focus()
 }
})
function startFlow(){
 if(location.hash!=='#flow')return
 jump(4)
 if(!matchMedia('(prefers-reduced-motion: reduce)').matches)playMonth()
}
window.addEventListener('hashchange',startFlow)
startFlow()
