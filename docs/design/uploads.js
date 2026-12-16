// 离线样板仅读取文件名和大小，保留替换前的条目直到模拟成功。
let uploads=[],uploadSeq=0,targetId=null
function mountFiles(){
 const picker=$('#pickFile'),area=$('#dropPad')
 picker.onchange=()=>{enqueue([...picker.files],targetId);picker.value=''}
 area.onclick=e=>{if(!e.target.closest('button'))pickFiles()}
 area.ondragover=e=>{e.preventDefault();area.classList.add('drag');area.querySelector('h3').textContent='松开即可添加文件'}
 area.ondragleave=e=>{if(!area.contains(e.relatedTarget))leave()}
 function leave(){area.classList.remove('drag');area.querySelector('h3').textContent='拖放文件到这里'}
 area.ondrop=e=>{e.preventDefault();leave();enqueue([...e.dataTransfer.files])}
 demoQueue()
 mountPickers()
}
function pickFiles(id=null){
 const picker=$('#pickFile')
 targetId=id;picker.multiple=id===null;picker.click()
}
function demoQueue(){
 uploads=[
  {id:++uploadSeq,name:'春季门店活动方案.pdf',size:'2.4 MB',state:'done'},
  {id:++uploadSeq,name:'新品陈列参考.png',size:'860 KB',state:'paused',percent:64},
  {id:++uploadSeq,name:'门店培训手册.docx',size:'1.2 MB',state:'error',reason:'连接中断，可重试'}
 ]
 drawQueue('已载入 3 份示例文件')
}
function enqueue(list,id=null){
 for(const {name,size} of list){
  const ext=name.split('.').pop().toLowerCase()
  const reason=!['docx','xlsx','pdf','png','jpg','jpeg'].includes(ext)||!name.includes('.')?'格式不支持，请更换文件':!size?'文件为空，请更换文件':size>20*1024*1024?'超过 20 MB，请更换文件':''
  const next={name,id:++uploadSeq,size:size>=1048576?(size/1048576).toFixed(1)+' MB':Math.ceil(size/1024)+' KB',state:reason?'invalid':'running',reason,percent:0}
  const index=uploads.findIndex(x=>x.id===id)
  if(index<0)uploads.push(next)
  else{
   const old=uploads[index]
   next.backup=old.state==='done'?old:old.backup
   uploads[index]=next
  }
  if(!reason)simulate(next)
 }
 drawQueue(list.length?'已添加 '+list.length+' 份文件':'请选择文件')
}
function simulate(item){
 item.state='running';item.percent??=0
 const timer=setInterval(()=>{
  if(!$('#queue')||!uploads.includes(item)||item.state!=='running')return clearInterval(timer)
  item.percent=Math.min(100,item.percent+4)
  if(item.percent===100){
   clearInterval(timer);item.state='done';delete item.backup
   drawQueue(item.name+' 已完成模拟上传')
  }else{
   const node=$('#file'+item.id)
   node.querySelector('progress').value=item.percent
   node.querySelector('.percent').textContent=item.percent+'%'
  }
 },140)
}
function fileAction(id,kind){
 const i=uploads.findIndex(item=>item.id===id),item=uploads[i]
 if(kind==='retry')simulate(item)
 else if(item.backup)uploads[i]=item.backup
 else uploads.splice(i,1)
 drawQueue(kind==='retry'?'继续模拟上传':item.backup?'已恢复原文件':'已移除文件')
 const nodes=document.querySelectorAll('.assetRow')
 ;(nodes[Math.min(i,nodes.length-1)]?.querySelector('button')||$('#dropPad button')).focus({preventScroll:true})
}
function fileRow(item){
 const {id,state,size,percent,name}=item
 const ext=name.split('.').pop().toUpperCase()
 const colors={PDF:'#d84543',DOCX:'#076dda',XLSX:'#008375',PNG:'#069d99',JPG:'#1185bc',JPEG:'#1185bc'}
 const safe=Object.hasOwn(colors,ext)?ext:'FILE'
 const retry=['paused','error'].includes(state),busy=state==='running'
 const action=retry?btn(state==='paused'?'继续':'重试','fileAction('+id+',\'retry\')','retry link'):busy?'':btn('替换','pickFiles('+id+')','link')
 const info={done:'上传完成',invalid:item.reason,error:item.reason,paused:'已暂停',running:'上传中'}[state]
 const bar=busy||state==='paused'?'<span class="percent">'+percent+'%</span><progress aria-label="上传进度" max="100" value="'+percent+'"></progress>':''
 const node=document.createElement('div')
 node.className='assetRow';node.id='file'+id
 node.innerHTML='<div class="fileGlyph" style="--file:'+(colors[safe]||'#64758b')+'">'+safe+'</div><div><b></b><small>'+size+'　<span class="'+(state==='done'?'ok':item.reason?'failed':'')+'">'+info+'</span> '+bar+'</small></div>'+row(action+closeBtn(busy||item.backup?'取消':'移除','fileAction('+id+',\'remove\')'))
 node.querySelector('b').textContent=name;node.querySelector('b').title=name
 for(const b of node.querySelectorAll('button'))b.setAttribute('aria-label',(b.textContent||b.getAttribute('aria-label'))+' '+name)
 return node
}
function drawQueue(msg){
 $('#queueTitle').textContent='文件列表 · '+uploads.length
 $('#queue').replaceChildren(...uploads.map(fileRow))
 $('#uploadHint').textContent=uploads.length?msg:'暂无附件'
}
