// 在真实对话构图中演示证据、建议、拟稿、修订和审批的衔接。
let reportState='initial'
let copyDraft='细软发的发根容易贴头皮。到店后，我们会先看发根支撑力、发尾弹性和近期染烫情况，再一起选卷度。想减少早晨打理时间，也可以先试试逆向吹干发根，看看蓬松度能维持多久。'
const ask='顾客问 AI 到哪里烫头发时，能找到我们店吗？'
function reportView(){
 const started=reportState!=='initial'
 const report=diagnosis()
 const result=started?'<details><summary>查看首诊依据　·　2 / 8 条提及</summary>'+report+'</details>':report
 const body=reportState==='edit'?'<textarea id="revision" aria-label="修订文章" rows="6">'+esc(copyDraft)+'</textarea>':'<p>'+esc(copyDraft)+'</p>'
 const controls=reportState==='edit'?btn('saveText','保存修改','primary'):reportState==='submitted'?'<div class="outcome">'+icon('circle-check')+'已提交发布审批，尚未公开发布。</div>':btn('revise','修改稿件','border')+btn('requestReview','提交发布审批','primary')
 const next=started?'<div class="paper"><div class="meta flex">知乎　/　飞扬美发　·　草稿</div><strong>细软发想要自然蓬松，烫之前先看什么？</strong>'+body+'</div><div class="decision">'+controls+'</div>':'<div class="decision"><small>只生成草稿，不会发布</small>'+btn('prepare','起草烫发指南','primary','pen-line')+'</div>'
 return speech(ask)+actor+'<div id="logs" hidden class="logs">已读取本次首诊的 8 条回答，按品牌是否出现逐条核对。</div><div class="response"><h2>8 条回答中，只有 2 条提到了飞扬美发</h2><p>两次提及都来自常规门店咨询。顾客问到细软发烫发和造型时，回答中还没出现你的门店。</p>'+result+next+'</div>'
}
function reportUpdate(state){
 reportState=state;render()
 if(state==='edit')$('revision').focus()
 else $('thread').scrollTop=$('thread').scrollHeight
}
Object.assign(actions,{
 prepare:()=>reportUpdate('draft'),
 revise:()=>reportUpdate('edit'),
 saveText:()=>{if(!$('revision').value.trim())return toast('请填写正文');copyDraft=$('revision').value;reportUpdate('draft')},
 requestReview:()=>reportUpdate('submitted')
})
document.addEventListener('click',e=>{
 const b=e.target.closest('[data-sample]')
 if(!b||scene!==9)return
 sample=Number(b.dataset.sample)
 const instrument=b.closest('.instrument')
 const wrap=document.createElement('div');wrap.innerHTML=diagnosis()
 instrument.replaceWith(wrap.firstElementChild)
 document.querySelector('[data-sample="'+sample+'"]').focus({preventScroll:true})
})
function openReport(){
 if(location.hash!=='#diagnosis')return
 labels[9]='门店搜索可见度诊断'
 jump(9)
 $('sessions').querySelector('[aria-current=true]')?.scrollIntoView({block:'nearest'})
}
window.addEventListener('hashchange',openReport)
openReport()
