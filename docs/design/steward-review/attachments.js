// 离线设计稿从共享的 CHAT_ATTACHMENT_MODALITY_DEFAULTS 导出能力快照。
const baseCapabilities={
  "maxAttachmentsPerMessage": 10,
  "image": {
    "label": "图片",
    "allowedMimeTypes": [
      "image/jpeg",
      "image/png",
      "image/webp"
    ],
    "maxSizeBytes": 10485760
  },
  "audio": {
    "label": "音频",
    "allowedMimeTypes": [
      "audio/mpeg",
      "audio/wav",
      "audio/mp4",
      "audio/x-m4a",
      "audio/ogg",
      "audio/webm"
    ],
    "maxSizeBytes": 26214400,
    "maxDurationSeconds": 300
  },
  "video": {
    "label": "视频",
    "allowedMimeTypes": [
      "video/mp4",
      "video/quicktime",
      "video/webm"
    ],
    "maxSizeBytes": 52428800,
    "maxDurationSeconds": 120
  },
  "document": {
    "label": "文档",
    "allowedMimeTypes": [
      "application/pdf",
      "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
      "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      "text/csv",
      "text/markdown",
      "text/plain"
    ],
    "maxSizeBytes": 20971520
  }
}
const extensionMap={
 'image/jpeg':['jpg','jpeg'],'image/png':['png'],'image/webp':['webp'],
 'audio/mpeg':['mp3'],'audio/wav':['wav'],'audio/mp4':['m4a'],'audio/x-m4a':['m4a'],'audio/ogg':['ogg'],'audio/webm':['webm'],
 'video/mp4':['mp4'],'video/quicktime':['mov'],'video/webm':['webm'],'application/pdf':['pdf'],
 'application/vnd.openxmlformats-officedocument.wordprocessingml.document':['docx'],
 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet':['xlsx'],
 'text/csv':['csv'],'text/markdown':['md'],'text/plain':['txt']
}
const profiles=[
  ['全部附件','图片、文档、音频、视频',['NATIVE','BRIDGE','BRIDGE','NATIVE']],
  ['图片与文档','音频暂不可用，视频已关闭',['NATIVE','BRIDGE','DEGRADED','OFF']],
  ['仅图片','仅支持 JPG、JPEG 和 PNG',['NATIVE','OFF','OFF','OFF']],
  ['仅文字','所有附件能力均关闭',['OFF','OFF','OFF','OFF']]
]
let policy=0
function capabilities(){
  const modalities={}
  ;['image','document','audio','video'].forEach((k,i)=>{
    const spec=baseCapabilities[k]
    const allowedMimeTypes=policy===2&&i===0?['image/jpeg','image/png']:spec.allowedMimeTypes
    modalities[k]={...spec,status:profiles[policy][2][i],allowedMimeTypes}
  })
  return {modalities,maxAttachmentsPerMessage:baseCapabilities.maxAttachmentsPerMessage}
}
// 原生和桥接能力取并集。选择、粘贴、拖放、素材库共用规则，关闭与降级能力不参与。
function fileRules(caps=capabilities()){
  return Object.values(caps.modalities).filter(spec=>['NATIVE','BRIDGE'].includes(spec.status))
    .flatMap(spec=>spec.allowedMimeTypes.map(mime=>({mime,spec,ext:extensionMap[mime]||[]})))
}
function restriction(f){
  const ext=f.name.toLowerCase().split('.').pop(),mime=(f.type||'').split(';')[0].toLowerCase()
  const rule=fileRules().find(rule=>rule.ext.includes(ext)&&(!mime||mime==='application/octet-stream'||rule.mime===mime))
  if(!rule)return '当前不支持该格式'
  return f.bytes>rule.spec.maxSizeBytes?`超过 ${rule.spec.maxSizeBytes/1048576} MB 上限`:''
}
function syncCapabilities(){
  const picker=$('#picker'),rules=fileRules()
  picker.accept=[...new Set(rules.flatMap(r=>r.ext.map(x=>'.'+x)))].join(',')
  picker.disabled=!picker.accept||draft.files.length>=capabilities().maxAttachmentsPerMessage
  const rec=$('[data-do="record"]'),plus=$('[data-do="attach"]')
  if(!rec||!plus)return
  rec.disabled=picker.disabled||!rules.some(r=>r.mime.startsWith('audio/'))
  plus.disabled=picker.disabled
  plus.title=picker.disabled?(picker.accept?'已达附件数量上限':'当前仅支持文字'):'添加附件'
  rec.title=rec.disabled?'本轮语音不可用':'语音输入'
}
function openFiles(el){
  syncCapabilities()
  if($('#picker').disabled)return
  const classes=[...new Set(fileRules().map(r=>r.spec.label))].join('、')
  // 真实 WorkbenchPlusCascadeMenu：仅含上传本地文件（按能力快照）、技能与连接器，不含素材库入口（素材库由对话内 AssetPickerCard 承载）
  pop(el,'attach',choice('pick',['FileUp','上传本地文件',classes])+choice('skills',['Zap','添加技能','按业务场景挂载专业技能','mint'])+choice('connections',['Plug','本轮连接器','限定本轮可用的外部工具','gold']),264)
}
function drawFiles(){
  const list=$('.files')
  if(!list)return
  list.innerHTML=draft.files.map(({name,size,status,reason,percent},i)=>{
    const fail=status==='error',loading=status==='loading'
    const n=/\.(xlsx|csv)$/i.test(name)?'FileSpreadsheet':/\.(png|webp|jpe?g)$/i.test(name)?'Image':/\.(mp4|mov|webm)$/i.test(name)?'FileVideo':/\.(m4a|mp3|wav|ogg)$/i.test(name)?'FileAudio':'FileText'
    const act=fail&&!reason?tool('retry:'+i,'RotateCw','重试','tiny',15):''
    const caption=fail?reason||'上传中断':loading?`上传中 · ${percent}%`:size
    return `<div class="file ${status}">${tile(n,n==='FileSpreadsheet'?'mint':'')}<div class="fill"><div class="ellipsis" title="${esc(name)}">${esc(name)}</div><small class="${fail?'danger':''}">${caption}</small></div><div class="group">${act}${tool('discard:'+i,'X','移除'+name,'tiny',14)}</div>${loading?`<i style="width:${percent}%"></i>`:''}</div>`
  }).join('')
  syncCapabilities()
  refreshSend()
}
function progress(f){
  f.status='loading';f.percent=8;drawFiles()
  clearInterval(f.timer)
  f.timer=setInterval(()=>{
    if(!draft.files.includes(f)||f.status!=='loading')return clearInterval(f.timer)
    f.percent+=8
    if(f.percent>=100){
      clearInterval(f.timer);f.status='ok';$('#live').textContent='附件已就绪'
      return drawFiles()
    }
    const row=$$('.file')[draft.files.indexOf(f)]
    if(row){
      $('small',row).textContent=`上传中 · ${f.percent}%`
      $('i',row).style.width=f.percent+'%'
    }
  },155)
}
function loadFiles(files,existing=false){
  for(const f of files){
    if(draft.files.length>=capabilities().maxAttachmentsPerMessage){notify('已达附件数量上限');break}
    const file={name:f.name,bytes:f.size,type:f.type,size:f.size>1048576?(f.size/1048576).toFixed(1)+' MB':Math.ceil(f.size/1024)+' KB'}
    file.reason=restriction(file)
    file.status=file.reason?'error':'ok'
    draft.files.push(file)
    if(!file.reason&&!existing)progress(file)
  }
  drawFiles()
}
function attachmentExample(){
  draft.files=[{name:'上周到店明细.xlsx',size:'186 KB',bytes:190464,status:'ok'},{name:'预约清单.pdf',status:'loading',bytes:1258291,size:'1.2 MB',percent:46},{name:'门店照片.jpg',size:'2.1 MB',bytes:2202009,status:'error'}]
  recheckFiles()
  const f=draft.files[1]
  setTimeout(()=>{if(draft.files.includes(f)&&f.status==='loading'){f.status='ok';drawFiles()}},3500)
}
function recheckFiles(){
  draft.files.forEach(f=>{
    const prior=f.reason
    f.reason=restriction(f)
    if(f.reason)f.status='error'
    else if(prior)progress(f)
  })
  drawFiles()
}
commands.policy=()=>openBox('附件策略预览',`<p class="sub policy-info">用不同的能力快照验证文件筛选。修改仅在本页生效，现有草稿会重新校验。</p>${profiles.map(([t,d],i)=>entry('applyPolicy:'+i,'FileCheck2',t,d,i===policy?icon('Check'):'')).join('')}<hr><div class="small break">当前可选　${$('#picker').accept.split(',').join('　')||'无'}</div>`)
commands.applyPolicy=(el,k)=>{
  policy=+k
  closeBox()
  if(!$('#prompt'))navigate('home')
  recheckFiles()
  notify('已切换 · '+profiles[policy][0])
}
$('#picker').onchange=e=>{loadFiles(e.target.files);e.target.value=''}
