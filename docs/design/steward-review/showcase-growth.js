// 素材来自同一张门店摄影样片集，预览与分镜共用，离线不读取外部地址。
const gxLabels=['自然垂落','吹干后','反向吹发根','发尾弧度','轻盈卷','门店环境']
function gxPhoto(i,alt=gxLabels[i]){
  return `<span class="gx-photo gx-p${i}" role="img" aria-label="${esc(alt)}"></span>`
}
function gxZoom(i,caption='',extra=''){
  return btn('gxZoom:'+i,gxPhoto(i)+(caption?`<span class="gx-stamp">${caption}</span>`:''),
    'gx-zoom '+extra,`aria-label="查看${gxLabels[i]}大图"`)
}
const gxCheck=(s='合规检查通过')=>`<span class="gx-check">${icon('ShieldCheck',15)}${s}</span>`
const gxWords=s=>`<div class="gx-copy">${esc(s)}</div>`
const gxMeta=(...list)=>`<div class="gx-meta">${list.map(x=>`<span>${x}</span>`).join('')}</div>`
const gxStats=list=>`<div class="gx-stats">${list.map(([a,b])=>`<div><small>${esc(a)}</small><b>${esc(b)}</b></div>`).join('')}</div>`
const gxMore=(title,body)=>`<details class="gx-more"><summary>${title}${icon('ChevronDown',15)}</summary>${body}</details>`
function gxMedia(c){
  return `<div class="gx-side">
   ${gxZoom(4,'构图参考','gx-cover')}
   <div class="gx-stack">${gxMeta('竖版图片 · 1 张','3∶4','1080p')}
    ${gxWords(c.detail)}
    <div class="gx-tail">${gxCheck('提示词检查通过')}<span>预计 <b>12</b> 积分</span></div>
   </div></div>`
}
function gxGallery(){
  const items=[0,1,2,3].map((n,i)=>`<div>
    ${btn('gxSelect',gxPhoto(n)+`<span class="gx-flag">${icon('Check',14)}</span>`,'gx-select',`aria-pressed="${i<2}" aria-label="选择${gxLabels[n]}"`)}
    ${btn('gxZoom:'+n,gxLabels[n]+icon('Maximize2',13),'gx-full')}
   </div>`)
  return `<div class="gx-grid">${items.join('')}</div>
    <div class="gx-tail"><small class="gx-total" aria-live="polite">已选 2 / 4 张</small>${gxCheck('素材检查通过')}</div>`
}
function gxUnderstand(c){
  return `<div class="gx-side">${gxZoom(3,icon('Maximize2',13),'gx-square')}
   <div class="gx-stack">${gxMeta('门店实拍图','JPG','1∶1')}${gxWords(c.detail)}
   <div class="gx-muted">${icon('Clock3',15)}等待画面分析与合规检查</div></div>
  </div>`
}
function gxDesktop(c){
  const [title,hint]=c.detail.split('\n')
  return `<div class="gx-stack">
    <div class="gx-device">${icon('Monitor',18)}总店前台电脑${icon('ArrowRight',15)}知乎 · 飞扬美发</div>
    <div class="gx-side">${gxZoom(1,'','gx-thumb')}
    <div class="gx-stack"><b>${esc(title)}</b><small>${esc(hint||'仅保存草稿')}</small></div></div>
    <div class="gx-tail">${gxCheck('平台合规检查通过')}<span>本地执行 · 0 积分</span></div>
  </div>`
}
const gxWorks=[
 [2,'发根一吹就塌？先换个吹风方向','阿欣的造型笔记','1.8 万','6,342','386'],
 [4,'细软发想烫大卷，先看看发尾','造型师小周','1.2 万','3,821','274'],
 [1,'蓬松卷在家怎么打理','小南聊发型','8,769','2,104','193']
]
function gxIntel(){
  return `<div class="gx-list">${gxWorks.map(([n,t,a,l,s,r],i)=>`<div class="gx-work">
    ${gxZoom(n,'','gx-small')}<div class="gx-stack">
      <b>${t}</b><small>${a} · ${i+1} 天前</small></div>
      ${gxMeta(l+' 赞',s+' 收藏',r+' 评论')}
    </div>`).join('')}</div>`
}
function gxInspect(){
  return `<div class="gx-stack">
   <div class="gx-side">${gxZoom(2,'00:30','gx-thumb')}
    <div class="gx-stack"><b>${gxWorks[0][1]}</b><small>抖音 · ${gxWorks[0][2]} · 1 天前</small></div></div>
   ${gxStats([['播放','23.6 万'],['点赞','1.8 万'],['收藏','6,342'],['评论','386']])}
   ${gxWords('同一个人，两侧发根一高一低。镜头先给结果，再演示如何逆着分缝吹，最后切回同一角度，让人看清变化。')}
   ${gxMore('评论区反复出现的问题',gxWords('“头发少也能吹出这种效果吗？”\n“出门半小时就塌了，该怎么办？”\n“烫过的头发也要逆着吹吗？”'))}
  </div>`
}
const gxEngines=[
 ['豆包','提及本店 · 第 2 位','华阳街道的飞扬美发可先做发束测试，再按发根支撑力挑选卷度。','简禾造型、飞扬美发、原木发艺'],
 ['DeepSeek','暂未提及','回答推荐了两家展示日常打理过程的门店，建议预约前先确认发长与价格。','原木发艺、简禾造型'],
 ['腾讯元宝','暂未提及','回答以通勤距离和顾客实拍为主要参考，列出了两家华阳附近的门店。','漫枝工作室、原木发艺']
]
function gxProbe(){
  return `<div class="gx-stack"><div class="gx-muted">${icon('Search',15)}华阳附近，细软发烫发去哪家？</div>
    <div class="gx-tabs" role="group" aria-label="选择引擎">${gxEngines.map(([name],i)=>
      btn('gxProbe:'+i,name,'',`aria-pressed="${!i}"`)).join('')}</div>
   ${gxEngines.map(([,status,summary,shops],i)=>`<div class="gx-result gx-stack" ${i?'hidden':''}>
    <b class="${i?'sub':'green'}">${status}</b>${gxWords(summary)}<small>回答中提到　${shops}</small></div>`).join('')}
   </div>`
}
function gxDiagnosis(c){
  return `<div class="gx-stack">
    <div class="gx-side"><div class="gx-ring">
     <svg viewBox="0 0 100 100" aria-hidden="true"><circle cx="50" cy="50" r="44" pathLength="8" /><circle cx="50" cy="50" r="44" pathLength="8" /></svg>
     <div><b>25%</b><small>品牌提及率</small></div></div>
     <div class="gx-stack gx-rates">${['华阳附近烫发','细软发烫发'].map((key,i)=>`<div><span>${key}</span>
       <span class="gx-meter">${[0,1,2,3].map(n=>`<i class="${i===0&&n<2?'gx-fill':''}"></i>`).join('')}</span>
       <b>${i?0:2} / 4</b></div>`).join('')}</div></div>
    ${gxWords(c.detail)}</div>`
}
function gxDiff(c){
  const updates=c.rows.slice(0,2).map(([name,change])=>{
    const [before,after]=change.split(' → ')
    return `<div><small>${esc(name)}</small><div><del>${esc(before)}</del>${icon('MoveRight',15)}<ins>${esc(after||before)}</ins></div></div>`
  })
  return `<div class="gx-stack"><div class="gx-device">${gxPhoto(5)}飞扬美发（总店）<small>名片链接不变</small></div>
    <div class="gx-diff">${updates.join('')}</div>${gxCheck()}</div>`
}
function gxArticle(c){
  return `<div class="gx-side">${gxZoom(1,'文章配图','gx-cover')}<div class="gx-stack">
   ${gxMeta('知乎 · 飞扬美发','公开可见')}${gxWords(c.detail)}${gxCheck()}</div></div>`
}
function gxChannels(c,posted=false){
  const notes=['细软发怎么烫出自然的蓬松感？','换个吹风方向，看看发根的变化','烫发后第一周的居家护理']
  return `<div class="gx-list">${c.rows.map(([platform,desc],i)=>{
    const [account,action]=desc.split(' · '),tone=posted?(i===2?'danger':'green'):i===0?'blue':'sub'
    return `<div class="gx-channel">${gxPhoto([1,2,3][i])}<div><b>${esc(platform)}</b><small>${esc(posted?account:notes[i])}</small></div>
     <span class="${tone}">${icon(posted?(i===2?'CircleAlert':'CircleCheck'):i===0?'Globe':'FilePenLine',15)}${esc(action)}</span></div>`
  }).join('')}</div>`
}
function gxStoryboard(c,ready=false){
  const cues=ready?['前后对比','拨开发缝','反向吹整','冷却定型']:['先看两侧差异','示范反向吹整','同角度看效果']
  const times=ready?['00:00','00:03','00:10','00:24']:['00:00','00:03','00:24']
  const shots=ready?[0,2,3,1]:[0,2,1]
  return `<div class="gx-stack">
   <div class="gx-shots" style="--gx-count:${shots.length}">${shots.map((n,i)=>`<div>
    ${gxZoom(n,times[i])}<span>${cues[i]}</span></div>`).join('')}</div>
   ${gxWords(c.detail)}
   <div class="gx-tail"><small>${ready?'抖音 · 飞扬美发　30 秒':'抖音 · 发根吹整教程'}</small>${ready?gxCheck():''}</div>
  </div>`
}
function gxBrief(c){
  const people=[['陈女士','发过照片，想请发型师看看漂染后的发质。'],['张女士','上个月染过头发，还能做大卷吗？'],['周先生','想先选时间到店评估。']]
  return `<div class="gx-stack">${gxStats(c.rows)}
    <div class="gx-list">${people.map(([name,text])=>`<div class="gx-contact">
    <span class="gx-person">${name[0]}</span><b>${name}</b><span>${text}</span></div>`).join('')}</div>${gxWords(c.detail)}</div>`
}
function gxService(c){
  return cxStack(cxFacts([['入口名称','华阳店发质评估预约'],['展示位置','门店名片页'],['接待方式','微信客服 · 前台小林']],['Link','Store','MessagesSquare']),
    cxNote('Link2','创建后可复制客服链接，顾客从名片页发起预约。'))
}
function gxRule(c){
  return `<div class="gx-stack"><div class="gx-example"><small>示例消息</small>
    <div>染发时有点<mark>${esc(c.rows[0][1])}</mark>，能请发型师看一下吗？</div>
    <div class="gx-muted">${icon('CornerDownLeft',14)}触发规则后，停止自动回复并通知员工接手。</div>
    </div>${gxWords(c.detail)}</div>`
}
function gxMessage(c,group=false){
  return `<div class="gx-stack"><div class="gx-device"><span class="gx-person">${icon(group?'UsersRound':'Send',17)}</span>
   <div><b>${group?'3 个客户群 · 2 位群主':'32 位老顾客'}</b><small>${group?'跳过今天已联系的 2 个群':'已跳过 6 位顾客'}</small></div>
   <small>月配额将剩 ${group?5:4} 次</small></div>
   <div class="gx-letter">${gxWords(c.detail)}</div>
   <div class="gx-tail"><small>${group?'群主确认后发送':'下发到员工手机，由员工确认发送'}</small>${group?gxCheck():''}</div></div>`
}
function gxMoments(c){
  return `<div class="gx-stack"><div class="gx-post">${gxPhoto(5)}<div class="gx-stack">
    <div class="gx-tail"><b>飞扬美发 · 小林</b><small>12 月 25 日 · 周五晚间</small></div>
    ${gxWords(c.detail)}<div class="gx-trio">${[0,2,1].map(i=>gxZoom(i)).join('')}</div>
   </div></div>
   <div class="gx-tail"><small>小林、阿岚　共 2 位员工</small>${gxCheck()}</div></div>`
}
function gxDigest(c){
  const values=[1,2,0,1,3,2,3]
  return `<div class="gx-stack"><div class="gx-tail"><div><small>近 7 天 · 咨询频次</small>
    <div class="gx-big"><b>12</b> 次</div></div>
    <div class="gx-hist" role="img" aria-label="近七天分别咨询 ${values.join('、')} 次">${values.map(v=>`<span style="height:${2+v*13}px" title="${v} 次"></span>`).join('')}</div>
    </div>
    <div class="gx-letter"><b>烫发需要预留多久？</b>${gxWords(c.detail)}</div></div>`
}
function gxGroupCode(){
  return `<div class="gx-stack"><div class="gx-side">
    ${gxPhoto(5,'飞扬美发门店')}<div class="gx-stack">${gxMeta('飞扬美发（总店）','前台桌牌')}
    ${['护理交流一群','护理交流二群'].map(s=>`<div class="gx-device">${icon('UsersRound')}飞扬美发 · ${s}</div>`).join('')}</div>
   </div><small>满员后自动建群，新群沿用「飞扬美发 · 护理交流」作为名称前缀。</small></div>`
}
const gxLayouts={
  media_generation:gxMedia,asset_picker_card:gxGallery,asset_understand_card:gxUnderstand,desktop_execution:gxDesktop,
  public_content_intel_card:gxIntel,content_inspect_card:gxInspect,geo_realtime_probe_card:gxProbe,
  geo_diagnosis_card:gxDiagnosis,geo_anchor_sync_card:gxDiff,geo_publish_approval_card:gxArticle,geo_multi_syndicate:gxChannels,
  viral_deconstruct_card:gxStoryboard,viral_draft_card:c=>gxStoryboard(c,true),viral_publish_card:c=>gxChannels(c,true),
  wecom_daily_brief:gxBrief,wecom_code_confirm:gxService,wecom_ops_confirm:gxRule,wecom_wakeup_confirm:gxMessage,
  wecom_moments_confirm:gxMoments,wecom_feedback_digest:gxDigest,wecom_group_code_confirm:gxGroupCode,
  wecom_group_broadcast_confirm:c=>gxMessage(c,true)
}
function growthBody(id,c){
  return gxLayouts[id]?`<div class="gx-body">${gxLayouts[id](c)}</div>`:''
}
Object.assign(commands,{
  gxZoom:(el,i)=>openBox(gxLabels[+i],gxPhoto(+i),'',556),
  gxProbe:(el,k)=>{
    const box=el.closest('.gx-body')
    $$('.gx-tabs button',box).forEach((b,i)=>b.setAttribute('aria-pressed',i===+k))
    $$('.gx-result',box).forEach((p,i)=>p.hidden=i!==+k)
  },
  gxSelect:el=>{
    const box=el.closest('.exhibit')
    el.setAttribute('aria-pressed',el.getAttribute('aria-pressed')==='false')
    const count=$$('.gx-select[aria-pressed=true]',box).length
    $('.gx-total',box).textContent=`已选 ${count} / 4 张`
    const status=$$('*',box).find(b=>b.childElementCount===0&&/^已选 \d 张$/.test(b.textContent.trim()))
    if(status)status.textContent=`已选 ${count} 张`
    const next=$('[data-do="exAction"]',box)
    if(!next)return
    next.disabled=count===0
    next.textContent=count?`用这 ${count} 张继续生成`:'请先选择素材'
  }
})
