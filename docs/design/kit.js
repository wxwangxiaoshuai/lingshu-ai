const glyphs={
 upload:'M12 16V3M6 9l6-6 6 6M4 15v5h16v-5',close:'M6 6l12 12M6 18L18 6',
 ok:'M5 12l5 5L20 6',user:'M16 8a4 4 0 1 1-8 0 4 4 0 0 1 8 0M4 21v-2a8 5 0 0 1 16 0v2',
 down:'M6 9l6 6 6-6',next:'M9 6l6 6-6 6',prev:'M15 6l-6 6 6 6',calendar:'M4 5h16v16H4zM4 10h16M8 3v4M16 3v4M8 14h2M14 14h2M8 17h2',
 plus:'M12 4v16M4 12h16',save:'M5 3h11l4 4v14H4V3zM8 3v6h8V3M8 21v-7h8v7',
 alert:'M12 3L2 21h20ZM12 10v4M12 17v.1',error:'M22 12a10 10 0 1 1-20 0 10 10 0 1 1 20 0M12 7v6M12 17v.1',
 bell:'M4 17h16l-2-3V9a6 6 0 0 0-12 0v5zM10 20q2 2 4 0',
 spark:'M10 4l2.2 6L18 12l-5.8 2.2L10 21l-2-6.8L2 12l6-2ZM19 2v6M16 5h6',
 search:'M17 10a7 7 0 1 1-14 0 7 7 0 0 1 14 0M15 15l6 6',trash:'M4 6h16M6 6l1 15h10l1-15M9 6V3h6v3M10 10v7M14 10v7',
 table:'M3 4h18v16H3ZM3 10h18M9 10v10',chart:'M4 3v18h17M9 16v-5M14 16V5M19 16V8',
 layers:'M2 7l10-5 10 5-10 5ZM2 12l10 5 10-5M2 17l10 5 10-5',control:'M3 7h6M13 7h8M3 17h12M19 17h2M9 4h4v6H9zM15 14h4v6h-4z',
 form:'M5 3h14v18H5zM9 8h6M9 12h6M9 16h3',matrix:'M3 4h7v6H3zM14 4h7v6h-7zM3 14h7v6H3zM14 14h7v6h-7z',
 message:'M3 4h18v13H9l-6 4ZM7 9h10M7 13h6',
 copy:'M9 9h11v11H9zM5 15H4a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1h10a1 1 0 0 1 1 1v1',
 inbox:'M4 4h16l2 10v6H2v-6ZM2 14h6l2 3h4l2-3h6',
 wifi:'M2 8.5a15 15 0 0 1 20 0M5.5 12a10 10 0 0 1 13 0M9 15.5a5 5 0 0 1 6 0M12 19h.01',
 lock:'M5 11h14v10H5zM8 11V7a4 4 0 0 1 8 0v4',
 shield:'M12 3l8 3v6c0 5-3.5 8-8 9-4.5-1-8-4-8-9V6Z',
 pin:'M12 17v5M8 4h8l-1 6 3 3H6l3-3Z'
}
const kitIcon=(name,size=16)=>'<svg width="'+size+'" height="'+size+'" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="'+glyphs[name]+'"/></svg>'
const kitNav={brand:'layers',controls:'control',matrix:'matrix',forms:'form',fields:'upload',table:'table',data:'chart',feedback:'message',overlay:'bell',blocks:'spark',admin:'shield'}
const labelIcon=(key,name)=>kitIcon(key)+'<span>'+name+'</span>'
const pane=(name,content)=>'<section class="boxkit"><h2>'+name+'</h2>'+content+'</section>'
const closeBtn=(label,fn)=>'<button type="button" class="quiet" aria-label="'+label+'" onclick="'+fn+'">'+kitIcon('close')+'</button>'
function fields(){
 const drop='<input id="pickFile" hidden multiple type="file" accept=".pdf,.png,.jpg,.jpeg,.docx,.xlsx"><div class="uploadPad" id="dropPad"><img src="upload.svg" alt=""><h3>拖放文件到这里</h3><p>PDF、DOCX、XLSX、JPG、PNG　·　<span style="white-space:nowrap">单个不超过 20 MB</span></p>'+
 btn(labelIcon('upload','选择文件'),'pickFiles()','primary')+'</div>'
 const queue='<div class="row queueHead"><b id="queueTitle">文件列表</b><small>本地模拟，文件不会上传</small>'+btn('重置示例','demoQueue()','link push')+'</div><div id="queue"></div><p id="uploadHint" aria-live="polite"></p>'
 const select='<div class="field"><label for="staffQuery">数字员工</label><div class="combo">'+kitIcon('user')+'<input id="staffQuery" role="combobox" aria-controls="people" aria-expanded="false" aria-autocomplete="list" autocomplete="off" placeholder="输入或选择员工"><button type="button" class="quiet" aria-label="展开员工列表" onclick="openStaff(true)">'+kitIcon('down')+'</button></div></div><div id="people" popover role="listbox" aria-label="员工列表"></div>'
 const date='<div class="field"><label for="range">日期范围</label><button id="range" class="dateOpen" aria-haspopup="dialog" aria-controls="dates" onclick="openDates()">'+kitIcon('calendar')+'<span>开始日期　至　结束日期</span>'+kitIcon('down')+'</button></div><div id="dates" role="dialog" aria-label="选择日期范围" popover></div>'
 return '<div class="kitLayout">'+pane('附件上传',drop+queue)+'<div>'+pane('员工与日期范围',select+date)+identityFields()+
 pane('紧凑附件入口',row(btn(labelIcon('plus','添加附件'),'pickFiles()')+'<small>与上传区共用文件列表</small>'))+'</div></div>'
}
const samples=[
 ['ok','#007d68','#e5f9f2','文件上传完成','3 份文件已加入知识库。','查看知识库','#knowledge'],
 ['bell','#0064cb','#eaf4ff','草稿已生成','内容运营专员完成了春季上新文案。','查看工作台','#merchant'],
 ['alert','#a15b00','#fff4de','需要确认发布范围','确认门店和渠道后再发布。','前往审批','#approvals'],
 ['error','#bc3b36','#fff0ed','有 1 份文件上传失败','连接中断，其他文件不受影响。','查看文件列表','#fields']
]
function signalCard(i,live=false){
 const [g,hue,pale,title,text,label,url]=samples[i]
 const action=live?'<a href="'+url+'" onclick="dismissSignal()">'+label+'</a>':btn('预览通知','notice('+i+')','link')
 return '<div class="signalItem" style="--hue:'+hue+';--pale:'+pale+'"><span class="signalMark">'+kitIcon(g)+'</span><div><b>'+title+'</b><p>'+text+'</p>'+action+'</div>'+(live?closeBtn('关闭通知','dismissSignal()'):'')+'</div>'
}
function extras(){
 return '<div class="signalLayout">'+pane('异步通知',samples.map((_,i)=>signalCard(i)).join(''))+'<div>'+
 pane('全局搜索与浮层',row(btn(labelIcon('search','搜索功能　⌘ K'),'palette()')+btn('关于灵枢','about()','link')))+
 pane('顶部轻提示',row(btn(labelIcon('save','保存'),'notifySaved()','primary')+'<small>成功后显示 2.5 秒</small>'))+
 pane('可关闭公告','<div id="bulletin"></div>'+btn('恢复公告','bulletin()','link'))+
 pane('局部异常与恢复','<div class="callout">'+row(dot('当前区域加载失败','red')+btn('重试','recoverArea(this)','link push'))+'</div><p>其他区域可继续操作</p>')+
 pane('接入中','<small>功能开通后，记录将显示在这里。</small>')+'</div></div>'
}
function recoverArea(el){el.closest('.callout').innerHTML=dot('内容已恢复','green')}
function bulletin(){$('#bulletin').innerHTML='<div class="callout">'+row('新版本已就绪，可在任务结束后更新。'+closeBtn('关闭公告','this.closest(\'.callout\').remove()'))+'</div>'}
function dismissSignal(){$('#notification')?.remove()}
function notice(i=1){
 dismissSignal()
 const el=document.createElement('div')
 el.id='notification';el.setAttribute('role','status')
 el.innerHTML=signalCard(i,true)+(i<2?'<span class="timer"></span>':'')
 document.body.append(el)
 if(i>=2)return
 const animation=el.lastElementChild.animate([{transform:'scaleX(1)'},{transform:'scaleX(0)'}],6000)
 if(matchMedia('(prefers-reduced-motion: reduce)').matches)el.lastElementChild.style.opacity=0
 animation.onfinish=()=>el.remove()
 const sync=()=>el.matches(':hover,:focus-within')?animation.pause():animation.play()
 for(const name of ['mouseenter','mouseleave','focusin','focusout'])el.addEventListener(name,()=>queueMicrotask(sync))
 sync()
}
function goBackSample(){location.hash='controls'}
function generateSample(b){
 const width=b.offsetWidth
 b.disabled=true;b.style.width=width+'px';b.setAttribute('aria-busy','true');b.textContent='生成中…'
 setTimeout(()=>{b.disabled=false;b.removeAttribute('aria-busy');b.innerHTML=labelIcon('spark','生成示例');if(b.isConnected)notice(1)},1200)
}
