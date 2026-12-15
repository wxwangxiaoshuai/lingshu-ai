
const portraits={
 orchestrator:'AI 经营总管家',acquisition:'获客官',wecom_basic:'企微基础客服',legal:'AI 法务官',
 geo:'GEO 专员',radar:'评论截流雷达',growth_trial:'体验数字员工',voice_outbound:'AI 外呼专员',
 live_host:'数字人直播场控',multi_store_brain:'多店经营大脑',private_skill:'销冠私有技能'
}
const domains=['通用协同','总控编排','增长获客','私域客服','合规法务','经营分析','定制专员']
const portrait=key=>Object.hasOwn(portraits,key)?`avatars/${key}.webp`:key
function editProfile(create=false){
 if(read)return
 temp=structuredClone(base)
 const initial=create?{name:'',code:'',domain:'增长获客',avatar:'orchestrator',description:'',on:false}:profile
 let avatar=initial.avatar,uploadId=0,changed=false
 const previous=document.activeElement
 modal.className='profile'
 modal.innerHTML=`<form novalidate>
 <div class="profileHead row"><div><h2 id="title">${create?'新建数字员工':'编辑基础档案'}</h2>
 <small>${create?'创建后进入首版草稿，发布并关联套餐后商家可见。':'形象和简介将同步到商家端，版本配置保持不变。'}</small></div>
 <button type="button" class="push" id="dismiss" aria-label="关闭">${icon('x',20)}</button></div>
 <div class="profileScroll"><div class="identity">
 <div class="portraitPane">
 <div class="stage"><img id="preview" alt="" width="146" height="146">
 <strong id="liveName"></strong><small id="liveDomain"></small></div>
 <div class="row galleryTitle"><b>员工形象</b><small id="roleLabel" class="push"></small></div>
 <div class="gallery">${Object.entries(portraits).map(([key,label])=>`<button type="button" data-role="${key}" title="${label}" aria-label="${label}"><img src="${portrait(key)}" alt=""></button>`).join('')}
 <button type="button" title="上传自定义头像" id="upload" aria-label="从本地选择图片">${icon('plus',20)}</button></div>
 <input type="file" accept="image/png,image/jpeg,image/webp" hidden id="asset">
 <button type="button" class="uploadText" onclick="$('#asset').click()">上传自定义头像</button><small class="uploadTip">正方形 PNG、JPEG 或 WebP<br>边长 48–2048 像素，最多 2 MB</small>
 <small role="alert" id="uploadError" class="error"></small></div>
 <div class="profileFields">
 <label class="field"><span>员工名称 <em>*</em></span><input autocomplete="off" id="ename" class="input" required maxlength="64" value="${esc(initial.name)}" placeholder="例如，私域复购运营官"></label>
 <label class="field"><span class="row">员工编码 ${create?'<small>以字母开头，2–64 位</small>':'<small class="push">'+icon('lock-keyhole',13)+' 创建后不可修改</small>'}</span>
 <input id="ecode" class="input" maxlength="64" ${create?'required placeholder="小写字母、数字或下划线"':'readonly'} value="${esc(initial.code)}"></label>
 <label class="field">领域分类<select class="input" id="domain">${options(domains,initial.domain)}</select></label>
 <label class="field"><span class="row">员工简介<small id="counter" class="push"></small></span>
 <textarea id="description" class="input" maxlength="500" placeholder="介绍擅长的任务和能为商家提供的帮助…">${esc(initial.description)}</textarea></label>
 ${create?'':`<label class="availability row"><span><b>运行状态</b><small id="stateHint"></small></span>
 <span class="row push"><span id="statusLabel"></span><input id="enabled" type="checkbox" role="switch" aria-label="启用数字员工" ${initial.on?'checked':''}></span></label>`}
 </div></div>
 ${create?`<section><h3>首版能力</h3>${routeBox(temp)}<label class="field gap">系统指令<textarea class="input" required maxlength="20000" id="first"></textarea></label>
 <label class="field gap">技能绑定${select('首版技能绑定',['按需自动加载','指定技能'],temp.技能,"temp.技能=this.value;$('#skills').hidden=this.selectedIndex===0")}</label>
 <div class="row gap" id="skills" hidden>${['经营分析','活动策划','内容创作'].map(s=>check(s,false,`temp.指定技能=this.checked?[...temp.指定技能,'${s}']:temp.指定技能.filter(x=>x!=='${s}')`)).join('')}</div>${toolGrid(temp)}</section>`:''}
 </div>
 <div class="profileFoot row"><small id="formHint" role="alert"></small><div class="actions">
 <button type="button" class="btn" id="cancelEdit">取消</button><button id="commit" class="btn primary">${create?'创建并编排':'保存档案'}</button></div></div></form>`
 const form=$('dialog form')
 function preview(){
 $('#preview').src=portrait(avatar)
 $('#preview').className=portraits[avatar]?'':'custom'
 $('#roleLabel').textContent=portraits[avatar]||'自定义头像'
 for(const item of modal.querySelectorAll('[data-role]'))item.setAttribute('aria-pressed',item.dataset.role===avatar)
 $('#upload').setAttribute('aria-pressed',!portraits[avatar])
 $('#liveName').textContent=$('#ename').value.trim()||'新数字员工'
 $('#liveDomain').textContent=$('#domain').value
 $('#counter').textContent=$('#description').value.length+' / 500'
 if(create)return
 const on=$('#enabled').checked
 $('#statusLabel').textContent=on?'已启用':'已停用'
 $('#stateHint').textContent=on?'允许有权益的商家使用':'停用后，商家将无法调用'
 $('#formHint').textContent=on!==initial.on?'保存后，新的运行状态将立即生效。':''
 }
 function chooseAvatar(value){
 avatar=value;changed=true;uploadId++
 $('#commit').disabled=false;$('#uploadError').textContent='';preview()
 }
 modal.querySelectorAll('[data-role]').forEach(el=>el.onclick=()=>chooseAvatar(el.dataset.role))
 $('#upload').onclick=()=>$('#asset').click()
 $('#asset').onchange=async e=>{
 const file=e.target.files[0];if(!file)return
 e.target.value=''
 const ticket=++uploadId
 $('#commit').disabled=true
 try{
 if(!['image/png','image/jpeg','image/webp'].includes(file.type)||file.size>2097152)throw Error()
 const img=await createImageBitmap(file)
 if(ticket!==uploadId){img.close();return}
 if(img.width!==img.height||img.width<48||img.width>2048){img.close();throw Error()}
 const c=document.createElement('canvas');c.width=c.height=48
 c.getContext('2d').drawImage(img,0,0,48,48);img.close();chooseAvatar(c.toDataURL())
 }catch{
 if(ticket===uploadId){$('#uploadError').textContent='图片不符合要求，请重新选择。';$('#commit').disabled=false}
 }}
 form.oninput=e=>{
 if(e.target.id==='asset')return
 changed=true;e.target.removeAttribute('aria-invalid')
 $('#formHint').textContent='';preview()
 }
 function exit(){
 if(!changed)return modal.close()
 if($('#discardEdit'))return $('#discardEdit').focus()
 $('#formHint').textContent='有未保存的修改，确定放弃吗？'
 $('#cancelEdit').insertAdjacentHTML('beforebegin','<button type="button" id="discardEdit" class="bad">放弃修改</button>')
 $('#discardEdit').onclick=()=>modal.close()
 $('#cancelEdit').textContent='继续编辑'
 $('#cancelEdit').onclick=()=>{$('#discardEdit').remove();$('#formHint').textContent='';$('#cancelEdit').textContent='取消';$('#cancelEdit').onclick=exit}
 $('#cancelEdit').focus()
 }
 $('#dismiss').onclick=$('#cancelEdit').onclick=exit
 modal.oncancel=e=>{e.preventDefault();exit()}
 modal.onclose=()=>{if(modal.open)return;uploadId++;modal.oncancel=null;modal.onclose=null;if(previous?.isConnected)previous.focus()}
 function invalid(el,text){
 el.setAttribute('aria-invalid','true');$('#formHint').textContent=text;el.focus()
 }
 form.onsubmit=e=>{
 e.preventDefault()
 if($('#commit').disabled)return
 const name=$('#ename').value.trim(),code=$('#ecode').value.trim()
 if(!name)return invalid($('#ename'),'请填写员工名称。')
 if(create&&!/^[a-z][a-z0-9_]{1,63}$/.test(code))return invalid($('#ecode'),'请检查员工编码格式。')
 if(create&&!$('#first').value.trim())return invalid($('#first'),'请填写首版系统指令。')
 if(create&&temp.技能==='指定技能'&&!temp.指定技能.length)return invalid($('#skills input'),'请至少选择一项技能。')
 profile={name,code,avatar,description:$('#description').value.trim(),domain:$('#domain').value,on:!create&&$('#enabled').checked}
 modal.close()
 if(!create){draw();rememberDemo();$('#editIdentity').focus({preventScroll:true});return toast('已更新数字员工「'+name+'」')}
 temp.系统指令=$('#first').value.trim();temp.变更说明='首版草稿'
 versions={1:{data:temp,state:'草稿',time:'刚刚'}};serial=1;live=gray=0;tab=0;logs={};choose(1)
 }
 preview();modal.showModal();$('#ename').focus({preventScroll:true})
}

