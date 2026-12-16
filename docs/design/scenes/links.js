;(()=>{
 const routes={'workbench.html':'merchant','knowledge.html':'knowledge','digital-team.html':'resources','approvals.html':'approvals','organization.html':'org','verification.html':'kyb','auth.html':'merchant-login'}
 document.addEventListener('click',event=>{
  const a=event.target.closest('a[href]')
  if(!a||!a.pathname.endsWith('.html')||a.getAttribute('href').startsWith('#'))return
  const file=a.pathname.split('/').pop()
  const id=a.dataset.route||({'#skills':'skills','#connectors':'connectors','#stores':'stores','#team':file==='organization.html'?'org':'resources'})[a.hash]||routes[file]
  if(!id){
   event.preventDefault()
   const box=document.createElement('dialog')
   box.id='baseline'
   box.innerHTML='<form method="dialog"><p>该入口沿用现有产品，本样板未接入业务服务。</p><button class="primary">返回</button></form>'
   document.body.append(box);box.onclose=()=>box.remove();box.showModal();return
  }
  if(!a.dataset.route)a.dataset.route=id
  const destination='../lingshu-design-v4.html?tone='+document.documentElement.dataset.tone+'#'+id
  if(parent!==window&&!event.ctrlKey&&!event.metaKey){
   event.preventDefault()
   parent.postMessage({route:id},'*')
  }else a.href=destination
 },true)
 window.addEventListener('hashchange',()=>{
  const path=location.pathname.split('/').pop()
  const id=path==='digital-team.html'?({'#skills':'skills','#connectors':'connectors'})[location.hash]||'resources':
   path==='organization.html'&&['#team','#stores'].includes(location.hash)?location.hash==='#team'?'org':'stores':null
  if(id&&window!==parent)parent.postMessage({sync:id},'*')
 })
})()
