// 16 种 lingshu.basic 受控液态原语（100% 对齐 packages/shared/src/a2ui-catalog.ts & a2ui-basic-primitives.tsx）
// 严格剥离非契约装饰（无虚构 7 天柱状图、无表内进度条、无图标徽章、无字数统计、无复选组）
let bxTabIdx=0,bxSelectVal='wecom_followup',bxChecked=true,bxBtnTriggered=false,bxEmptyTable=false,bxListOrdered=true

function bxTabs(){
  const items=[['sat','周六排班'],['sun','周日排班'],['all','全周汇总']]
  return `<div class="bx-stack">
    <div class="bx-tabs" role="tablist" aria-label="预约时段">${items.map(([v,label],i)=>btn('bxTab:'+i,label,'',`role="tab" aria-selected="${i===bxTabIdx}" tabindex="${i===bxTabIdx?0:-1}"`)).join('')}</div>
    <p class="bx-note" role="status">当前选中 activeTab：<code>${items[bxTabIdx][0]}</code>（Tabs 原语仅渲染选项卡栏，内容由外层数据绑定驱动）</p>
  </div>`
}
function bxMetric(){
  // 真实 Metric：仅 label + 等宽 value + muted delta（无虚构迷你柱状图与趋势图标）
  return `<div class="bx-grid-3">
    <div class="bx-metric-tile"><small>上周到店人数</small><b>126 人</b><span>较前一周 +21 人</span></div>
    <div class="bx-metric-tile"><small>老客复购率</small><b>42.8%</b><span>较前一周 +3.2%</span></div>
    <div class="bx-metric-tile"><small>预约履约率</small><b>91.5%</b><span>持平</span></div>
  </div>`
}
function bxTable(){
  const labels=['新客来源','咨询','到店','到店率']
  const rows=bxEmptyTable?[]:[['老客推荐','22','16','72.7%'],['短视频','48','18','37.5%'],['附近搜索','20','8','40.0%']]
  const head=labels.map(t=>`<th scope="col">${t}</th>`).join('')
  const body=rows.length
    ? rows.map(r=>`<tr>${r.map((cell,i)=>i?`<td>${cell}</td>`:`<th scope="row">${cell}</th>`).join('')}</tr>`).join('')
    : `<tr><td colspan="4" class="bx-empty-cell">暂无数据（rows: [] 空态）</td></tr>`
  return `<div class="bx-stack">
    <div class="row"><small class="muted">纯文本单元格（columns 1–12 列，无内嵌进度条）</small>${btn('bxToggleTable',bxEmptyTable?'查看示例数据':'切换空态','link push')}</div>
    <table aria-label="上周新客到店表现"><thead><tr>${head}</tr></thead><tbody>${body}</tbody></table>
  </div>`
}
function bxList(){
  const items=['核对周末发型师排班，确认可开放名额。','优先回访上月到店且近期未预约的老客。','收到回复后逐一确认时段，保留临时到店空位。']
  const tag=bxListOrdered?'ol':'ul'
  return `<div class="bx-stack">
    <div class="row"><small class="muted">ordered: ${bxListOrdered}</small>${btn('bxToggleList',bxListOrdered?'切换无序列表':'切换有序列表','link push')}</div>
    <${tag} class="bx-plain-list ${bxListOrdered?'ordered':''}">${items.map(s=>`<li>${s}</li>`).join('')}</${tag}>
  </div>`
}
function bxSelect(){
  const opts=[['wecom_followup','老客私信回访'],['moments_post','朋友圈动态'],['video_script','短视频口播']]
  const cur=opts.find(([v])=>v===bxSelectVal)?.[1]||'请选择…'
  return `<div class="bx-field"><b>文案用途（纯文字选项，无图标）</b>
    <details class="bx-select"><summary aria-label="选择文案用途"><span>${cur}</span>${icon('ChevronDown',15)}</summary>
      <div>${opts.map(([v,label])=>btn('bxFormat:'+v,label+(v===bxSelectVal?icon('Check',14):''),'',`aria-pressed="${v===bxSelectVal}"`)).join('')}</div>
    </details>
  </div>`
}
function bxCheckbox(){
  return `<div class="bx-stack">
    <small class="muted">Checkbox 为单个布尔控件（非复选组）</small>
    <div class="bx-options">${btn('bxCheck',`<span>${icon('Check',13)}</span>附带周末可约时段说明`,'',`role="checkbox" aria-checked="${bxChecked}"`)}
    ${btn('bxCheckDisabled',`<span>${icon('Check',13)}</span>已禁用态示例（disabled）`,'',`role="checkbox" aria-checked="false" disabled`)}</div>
  </div>`
}
const bxSamples={
  Column:()=>`<div class="bx-stack">
    <small class="muted">flex-col 纵向容器，支持 gap: xs | sm | md | lg</small>
    <div class="bx-col-demo"><div>区块 1 · 核对今日预约（上午 8 位，下午 12 位）</div><div>区块 2 · 整理染发对比素材</div><div>区块 3 · 跟进 4 位待确认老客</div></div>
  </div>`,
  Row:()=>`<div class="bx-stack">
    <small class="muted">flex items-center 横向容器，支持 gap（xs–lg）与 wrap</small>
    <div class="bx-row-demo"><span>总店</span><span>造型师：林瑜</span><span>16:30 可约</span><span>可折行 wrap: true</span></div>
  </div>`,
  Card:()=>`<div class="bx-stack">
    <article class="bx-plain-card"><h4>周末护理预约</h4><p>14:00 – 15:30 · 林瑜 · 飞扬美发（总店）</p></article>
    <article class="bx-plain-card"><p>无 title 的纯容器变体（固定 1px hairline 白底）</p></article>
  </div>`,
  Divider:()=>`<div class="bx-separated">
    <p>已确认 14 位老客的预约时间。</p>
    <hr class="bx-hr" aria-label="无文字分隔线">
    <p>上方为无 label 分隔线，下方为带 label（≤40字）分隔线：</p>
    <div>待跟进</div>
    <p>还有 4 位顾客想换到周日下午。</p>
  </div>`,
  Tabs:bxTabs,
  Text:()=>`<div class="bx-stack">
    <p>默认正文（neutral）：本周末还可接待 18 人，建议开放 12 个预约名额。</p>
    <p class="bx-muted-txt">弱化正文（muted: true）：按现有排班测算，未计入临时加班。</p>
    <p class="bx-t-brand">品牌强调（tone: brand）：优先邀约高意向老客。</p>
    <p class="bx-t-success">成功语义（tone: success）：文案合规校验已通过。</p>
    <p class="bx-t-warning">警告语义（tone: warning）：周六下午仅剩 1 个空位。</p>
    <p class="bx-t-danger">危险语义（tone: danger）：当前积分不足，无法继续。</p>
  </div>`,
  Heading:()=>`<div class="bx-headings">
    <h2 class="bx-h2">h2 · 门店经营周报（text-section）</h2>
    <h3 class="bx-h3">h3 · 新客来源分布（text-body）</h3>
    <h4 class="bx-h4">h4 · 老客推荐明细（text-body）</h4>
  </div>`,
  Badge:()=>`<div class="bx-badges">
    <span class="bx-neutral">neutral · 待开始</span>
    <span class="bx-brand">brand · 进行中</span>
    <span class="bx-success">success · 已完成</span>
    <span class="bx-warning">warning · 待确认</span>
    <span class="bx-danger">danger · 已拦截</span>
  </div>`,
  Metric:bxMetric,
  Table:bxTable,
  List:bxList,
  Callout:()=>`<div class="bx-stack">
    <div class="bx-co info"><div><b>提示（neutral / brand → info）</b><p>周末烫染建议提前一天确认预约。</p></div></div>
    <div class="bx-co success"><div><b>成功（success）</b><p>全部字段已通过广告法与平台违禁词校验。</p></div></div>
    <div class="bx-co warn"><div><b>提醒（warning）</b><p>周六下午 3 点存在预约时段冲突，建议错开安排。</p></div></div>
    <div class="bx-co error"><div><b>异常（danger）</b><p>当前未检测到可用素材，请先上传门店实拍。</p></div></div>
  </div>`,
  Button:()=>`<div class="bx-stack">
    <div class="bx-buttons">
      ${btn('bxWrite:0',bxBtnTriggered?'已触发（防连点锁定）':'brand → primary（起草邀约）','primary',bxBtnTriggered?'disabled':'')}
      ${btn('bxWrite:1','neutral → secondary（仅写一句）','secondary')}
      ${btn('bxWrite:2','danger → danger（清空草稿）','danger-btn')}
      ${btn('bxWrite:3','disabled 禁用态','primary','disabled')}
    </div>
    <p class="bx-result" role="status">${bxBtnTriggered?'已向总管家发出 AGENT_CONTINUE 续聊意图（按钮原地锁定防连点）。点下方重置预览：':''}${bxBtnTriggered?btn('bxResetBtn','重置按钮','link'):''}</p>
  </div>`,
  TextField:()=>`<div class="bx-stack">
    <label class="bx-field"><b>活动名称（标准输入，无字数统计）</b><input name="campaign" autocomplete="off" placeholder="例如：周末发尾护理" value="周末发尾护理"></label>
    <label class="bx-field"><b>空值 placeholder 态</b><input name="emptyField" autocomplete="off" placeholder="请输入目标客群描述…"></label>
    <label class="bx-field"><b>禁用态</b><input name="disabledField" value="不可编辑内容" disabled></label>
  </div>`,
  Select:bxSelect,
  Checkbox:bxCheckbox
}
function basicBody(id){
  return Object.hasOwn(bxSamples,id)?`<section class="bx-sample">${bxSamples[id]()}</section>`:''
}
Object.assign(commands,{
  bxTab:(button,i)=>{bxTabIdx=+i;exRender(exMode)},
  bxToggleTable:()=>{bxEmptyTable=!bxEmptyTable;exRender(exMode)},
  bxToggleList:()=>{bxListOrdered=!bxListOrdered;exRender(exMode)},
  bxFormat:(button,v)=>{bxSelectVal=v;exRender(exMode)},
  bxCheck:()=>{bxChecked=!bxChecked;exRender(exMode)},
  bxWrite:(button,i)=>{
    if(i==='0'){bxBtnTriggered=true;exRender(exMode);return}
    const area=$('.bx-result',button.closest('.bx-sample'))
    if(area)area.textContent=i==='1'?'已触发 AGENT_CONTINUE（次要动作）':'已触发 AGENT_CONTINUE（危险动作）'
  },
  bxResetBtn:()=>{bxBtnTriggered=false;exRender(exMode)}
})
