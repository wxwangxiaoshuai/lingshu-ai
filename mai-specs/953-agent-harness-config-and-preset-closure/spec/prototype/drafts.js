
let saveTimer,saveProblem=''
const draftId=()=>ids().find(n=>status(n)==='草稿')
const editable=()=>!read&&Boolean(v)&&(v===draftId()||v===live&&!draftId())
function draftLink(){
 const existing=draftId()
 if(read||existing===v&&v)return ''
 if(existing)return btn('继续编辑草稿 v'+existing,'openDraft()','btn primary','pencil')
 if(v===live&&v)return ''
 return btn(v?'基于此版新建草稿':'创建首版草稿','openDraft()','btn primary','plus')
}
function openDraft(){
 if(read)return
 leave(()=>{
 const existing=draftId()
 if(existing){tab=0;return choose(existing)}
 if(v&&v===live)return
 ask('创建草稿',v?'复制 v'+v+' 的配置，原版本保持不变。':'使用默认配置创建首版草稿。','创建草稿',()=>{
 tab=0;choose(createDraft(d))
 })
 })
}
function createDraft(data){
 const existing=draftId()
 if(existing)return existing
 versions[++serial]={data:structuredClone(data),state:'草稿',time:'刚刚'}
 return serial
}
function resetSave(){
 clearTimeout(saveTimer);saveProblem='';dirty=false
}
function mark(event){
 if(!editable()||event?.isComposing)return
 clearTimeout(saveTimer)
 dirty=true
 const version=v
 saveTimer=setTimeout(()=>{if(version===v)flushDraft()},event?.target.matches('textarea,input:not([type=checkbox])')?450:0)
}
function issue(){
 if(d.路由===names[4])return [$('[aria-label=模型路由]'),'请选择启用的模型路由']
 if(d.技能==='指定技能'&&!d.指定技能.length)return [$('[aria-label=技能绑定]'),'请至少选择一项技能']
 if(!d.系统指令.trim()||d.系统指令.length>20000)return [$('#系统指令'),'系统指令需填写 1–20000 个字符']
 for(const [k,[def,min,max]] of Object.entries(limits)){
 if(typeof def!=='number')continue
 if(!Number.isInteger(d[k])||d[k]<min||d[k]>max)return [document.getElementById(k),'请输入 '+min+'–'+max+' 之间的整数']
 }
}
function clearIssue(){
 $('#saveIssue')?.remove()
 main.querySelectorAll('[aria-invalid]').forEach(el=>el.removeAttribute('aria-invalid'))
 $('#fieldIssue')?.remove()
}
function showIssue(message,field,focus){
 saveProblem=message
 clearIssue()
 $('.bar').insertAdjacentHTML('afterend',`<div class="banner warn" id="saveIssue" role="alert">未能保存 · ${message}<div class="row">${field?'':btn('重试','flushDraft(true)')}${btn('撤销未保存修改','choose(v)','btn ghost')}</div></div>`)
 if(!field)return
 field.setAttribute('aria-invalid','true')
 field.insertAdjacentHTML('afterend',`<small class="error" id="fieldIssue">${message}</small>`)
 if(focus){
 if(field.closest('details'))field.closest('details').open=true
 field.focus();field.scrollIntoView({block:'center'})
 }
}
// 自动保存只更新版本信息，保留当前光标、审批勾选和滚动位置。
function syncEditor(){
 const template=document.createElement('template')
 template.innerHTML=editor()
 for(const selector of ['.bar','.versions','#draftDelete']){
 main.querySelector(selector).replaceWith(template.content.querySelector(selector))
 }
 const count=Object.keys(defaults).filter(k=>defaults[k]!==d[k]).length
 $('summary .pill').textContent=count?'已自定义 '+count+' 项':'全部默认'
}
function flushDraft(focus=false){
 clearTimeout(saveTimer)
 if(!dirty)return true
 if(!editable())return false
 clearIssue()
 if(d.并发策略!=='防抖合并'){
 d['防抖窗口（毫秒）']=0
 document.getElementById('防抖窗口（毫秒）').value=0
 }
 if(sameConfig(versions[v].data,d)){resetSave();return true}
 const problem=issue()
 if(problem){showIssue(problem[1],problem[0],focus);return false}
 if(fail){fail=false;showIssue('网络中断，已保留本次输入');return false}
 if(v===live){
 v=createDraft(d);session=0;from=live;to=v
 }else{
 const record=versions[v]
 record.tested=record.tested?'修改后未重测':''
 record.data=structuredClone(d);record.time='刚刚';record.rev=(record.rev||0)+1
 }
 resetSave();syncEditor();rememberDemo()
 return true
}
function leave(fn){
 if(timer)return toast('请先停止生成')
 if(flushDraft(true))fn()
}


// 仅原型使用标签页存储保留已提交的版本快照，试跑消息不写入浏览器存储。
const demoKey='lingshu:953:version-demo:1'
function rememberDemo(){
 try{
 sessionStorage.setItem(demoKey,JSON.stringify({versions,v,live,gray,rate,tenants,serial,profile,read,scene:$('#scene').selectedIndex}))
 }catch{
 if(!$('#storageWarning'))main.insertAdjacentHTML('afterbegin','<div class="banner warn" id="storageWarning">浏览器未允许本地存储，刷新将丢失本次演示改动。</div>')
 }
}
function resumeDemo(){
 try{
 const snapshot=JSON.parse(sessionStorage.getItem(demoKey))
 if(snapshot){
 ;({versions,live,gray,rate,tenants,serial,profile,read}=snapshot)
 $('#scene').selectedIndex=snapshot.scene
 tab=0;only=true;logs={};fail=false
 return choose(snapshot.v)
 }
 }catch{}
 init()
}
function sameConfig(a,b){
 const normalize=data=>JSON.stringify({...data,
 审批:Object.entries(data.审批).sort(),
 指定技能:[...data.指定技能].sort(),委派目标:[...data.委派目标].sort(),移交目标:[...data.移交目标].sort()})
 return normalize(a)===normalize(b)
}

