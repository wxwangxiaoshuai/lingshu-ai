// 48 张 lingshu.business 业务卡全生命周期真实状态渲染引擎（零臆想、全状态覆盖、对齐 5 类动作契约）
const stBadge=(tone,txt)=>`<span class="badge ${tone}">${esc(txt)}</span>`
const stCallout=(tone,title,msg)=>`<div class="st-callout ${tone}"><div><b>${esc(title)}</b>${msg?`<p>${esc(msg)}</p>`:''}</div></div>`
const stConverged=(title,sub,extra='',neutral=false)=>`<div class="ex-receipt ${neutral?'is-neutral':''}" role="status">${icon(neutral?'MinusCircle':'CircleCheck',20)}<div><b>${esc(title)}</b>${sub?`<small>${esc(sub)}</small>`:''}</div><div class="push row">${extra}</div></div>`
const stSkeleton=(c)=>`<section class="exhibit st-skel" aria-busy="true" aria-label="${esc(c.name)}加载中">
  <div class="ex-title"><span class="skel-box" style="width:32px;height:32px;border-radius:9px"></span><span class="skel-box" style="width:42%;height:18px"></span><span class="skel-box push" style="width:68px;height:22px;border-radius:99px"></span></div>
  <div class="ex-body"><div class="skel-box" style="width:88%;height:14px"></div><div class="skel-box" style="width:72%;height:14px;margin-top:10px"></div><div class="skel-box" style="width:100%;height:68px;margin-top:14px;border-radius:10px"></div></div>
</section>`
const stFrame=(c,badgeHtml,bodyHtml,footerHtml='')=>`<section class="exhibit" data-id="${c.id}">
  <div class="ex-title">${tile(c.glyph)}<h2>${esc(c.title)}</h2>${badgeHtml||''}</div>
  <div class="ex-body">${bodyHtml}</div>
  ${footerHtml?`<footer>${footerHtml}</footer>`:''}
</section>`
const stNoPerm=(reason='当前账号仅可查看。')=>stCallout('warn','当前账号无操作权限',reason)
const stAct=(label,cls='secondary',msg='')=>btn('stNotify:'+encodeURIComponent(msg||label),label,cls)

function renderBusinessCard(c,st){
  if(st==='skeleton')return stSkeleton(c)
  switch(c.id){
    // 01 step_rail
    case 'step_rail':{
      const rows=st==='done'?[['读取门店档案','已完成','done'],['查阅价目表','已完成','done'],['核对营业时间','已完成','done']]
        :st==='error'?[['读取门店档案','已完成','done'],['查阅价目表','连接超时 · 步骤已阻断','error'],['核对营业时间','未开始','pending']]
        :[['读取门店档案','已完成','done'],['查阅价目表','已完成','done'],['核对营业时间','进行中','current']]
      const body=`<ol class="cx-track">${rows.map(([k,v,s],i)=>`<li class="${s}"><span>${s==='done'?icon('Check',13):s==='error'?icon('X',13):i+1}</span><b>${k}</b><small>${v}</small></li>`).join('')}</ol>`
      return stFrame(c,stBadge(st==='done'?'green':st==='error'?'danger':'blue',st==='done'?'全部完成':st==='error'?'步骤阻断':'核对中'),body)
    }

    // 02 hitl_approval（4态互斥机 + 渐进信任 + 改稿二次合规拦截 + 桌面离线 + L3 + 收敛）
    case 'hitl_approval':{
      if(st==='converged')return stConverged('已确认执行（含微调） · 消耗 12 积分','由 汪小帅 于 10:28 审批 · 已沉淀至 AI 偏好',
        stAct('查看偏好','link','INSPECT_NAV → preference_highlight')+stAct('查看详情','secondary','INSPECT_NAV → approval_diff'))
      const isL3=st==='l3'
      const badge=stBadge(isL3?'danger':'blue',isL3?'L3 强审批 · 需逐项核对':'L2 需确认 · 预计 12 积分')
      let body=gxMeta('飞扬美发 · 总店','门店主页 · 公开可见','规则来源：默认分级')
      if(st==='editing'){
        body+=`<div class="st-form"><label class="stack">发布正文（行内微调）<textarea rows="3">春季预约现已开放，细软发到店可免费做 15 分钟发质评估，建议提前一天预约。</textarea></label>
        <label class="st-check"><input type="checkbox" checked><span>记住本次修改偏好（沉淀至 AI 偏好记忆）</span></label>
        <input class="st-input" placeholder="可选：补充偏好摘要，如「活动通知附带免费发质评估」"></div>`
      }else if(st==='rejecting'){
        body+=`<div class="gx-letter">${esc(c.detail)}</div><div class="st-form"><label class="stack">驳回原因（可选，将反馈给总管家调整）<textarea rows="2" placeholder="例如：把预约时间改成工作日优先…"></textarea></label></div>`
      }else{
        body+=`<div class="gx-letter">${esc(c.detail)}</div>`
      }
      if(st==='compliance_err')body+=stCallout('error','改稿二次合规复检拦截','检测到「全城最自然」属绝对化表述，请修改后再提交审批。')
      if(st==='offline')body+=stCallout('warn','目标桌面端离线','「总店前台电脑」当前离线，已禁用派发主按钮。')
      if(st==='no_perm')body+=stNoPerm('本操作需要门店审批权限（approvals.decide），请通知老板或店长处理。')
      if(!isL3&&st==='preview')body+=`<label class="st-check"><input type="checkbox"><span>后续同类低风险通知自动放行（L2 渐进授权）</span></label>`
      let foot=''
      if(st==='no_perm')foot=''
      else if(st==='offline')foot=stAct('查看重连指引','secondary','INSPECT_NAV → /settings/desktop')+btn('stNotify:离线不可派发','确认执行','primary push','disabled')
      else if(st==='editing')foot=btn('exState:0','取消微调','sub')+btn('exState:7','保存微调并执行','primary push')
      else if(st==='rejecting')foot=btn('exState:0','返回','sub')+stAct('确认驳回','danger-btn push','HITL_DECISION → REJECTED')
      else foot=btn('exState:1','行内微调','sub')+btn('exState:2','驳回','secondary')+btn('exState:7',isL3?'确认高风险执行':'确认执行','primary push')
      return stFrame(c,badge,cxStack(body),foot)
    }

    // 03 compliance_rewrite（多字段：PASS 折叠 + 原文违禁词高亮 + 逐项改写 + 失焦复检 + 全通过双按钮）
    case 'compliance_rewrite':{
      if(st==='pass'){
        const body=cxStack(stCallout('success','全部 3 个字段已通过合规复检','广告法与平台敏感词均已通过，可复制全文或继续执行。'),
          `<details class="gx-more"><summary>✓ 标题 · 合规通过${icon('ChevronDown',14)}</summary><div class="gx-copy">先做发质评估，再选适合细软发的自然烫发方案</div></details>`,
          `<details class="gx-more"><summary>✓ 正文 · 合规通过${icon('ChevronDown',14)}</summary><div class="gx-copy">根据发质弹性与发根支撑力定制卷度，护理效果因人而异。</div></details>`)
        return stFrame(c,stBadge('green','全部通过 · PASS'),body,stAct('复制改写后全文','secondary','LOCAL_UI:copy → 已复制改写后全文')+stAct('按此版本继续执行','primary push','AGENT_CONTINUE → compliance_continue_with_rewritten'))
      }
      const body=cxStack(
        stCallout('error','1 处拦截（BLOCK）· 1 处建议优化（WARN）','合规字段已默认折叠，失焦自动触发二次复检。'),
        `<div class="st-field-box block"><div class="row"><b>标题</b>${stBadge('danger','拦截 · 绝对化用语')}${stAct('AI 改写此项','link push','DIRECT_API → compliance.rewrite(title)')}</div>
          <p class="st-hl">来试试<mark class="hl-block" title="广告法禁用绝对化承诺">全城最好、保证烫后完全不伤发</mark>的春季轻盈卷</p>
          <textarea class="st-ta" rows="2">来试试全城最好、保证烫后完全不伤发的春季轻盈卷</textarea></div>`,
        `<div class="st-field-box warn"><div class="row"><b>首评引导</b>${stBadge('amber','建议优化 · 诱导引流')}${stAct('AI 改写此项','link push','DIRECT_API → compliance.rewrite(comment)')}</div>
          <p class="st-hl">评论区扣 1 <mark class="hl-warn" title="平台易判定诱导互动">私信领免单券</mark></p></div>`,
        `<details class="gx-more"><summary>✓ 正文 · 合规通过（默认折叠）${icon('ChevronDown',14)}</summary><div class="gx-copy">洗发后逆向吹干发根，再到店做 15 分钟发质评估。</div></details>`,
        st==='error'?stCallout('error','复检服务暂不可用','请稍后重试单字段复检，你的编辑草稿已保留。'):''
      )
      return stFrame(c,stBadge('danger','BLOCK · 待改写'),body,stAct('重新复检','secondary','DIRECT_API → compliance.check')+btn('exState:1','AI 一键改写全篇','primary push'))
    }

    // 04 credit_insufficient（含 requiredPoints<=0 COPY-10 降级）
    case 'credit_insufficient':{
      const known=st==='deficit'
      const body=known
        ? cxStack(cxMeter(60,'当前可用 18 积分 / 本次需要 30 积分（还差 12 积分）'),cxNote('HandCoins','补足积分后可回到当前会话继续，本次生成尚未扣费。'))
        : cxStack(cxNote('HandCoins','当前可用 0 积分，余额不足以发起本次任务，请充值后继续。'))
      return stFrame(c,stBadge('amber','前置拦截'),body,stAct('前往充值','primary push','INSPECT_NAV → /settings/billing'))
    }

    // 05 temp_hire_confirm（去臆想参考图，补机甲图标 + 3按钮：查看套餐 / 拒绝 / 确认雇佣）
    case 'temp_hire_confirm':{
      if(st==='converged')return stConverged('已确认临时雇佣 · 设计专员','仅本次会话有效 · 等待执行结果，常驻团队不变')
      const body=cxStack(
        `<div class="cx-person"><span>${icon('Bot',20)}</span><div><b>设计专员</b><small>临时雇佣 · 仅本次会话有效 · 预计 20 积分/次</small></div></div>`,
        `<p>本次将临时调用设计专员完成「春季活动封面」制作，任务结束后不会变更你的常驻数字员工编制。</p>`,
        st==='no_perm'?stNoPerm():''
      )
      const foot=st==='no_perm'?'':stAct('查看套餐','link','INSPECT_NAV → /settings/billing')+stAct('拒绝','secondary push','HITL_DECISION → REJECTED')+btn('exState:2','确认雇佣（20 积分）','primary')
      return stFrame(c,stBadge('blue','L2 需确认'),body,foot)
    }

    // 06 lead_handoff（跨数字员工交接 fromAgent -> toAgent + DEGRADED 重试）
    case 'lead_handoff':{
      if(st==='completed')return stConverged('线索交接已完成 · 已进入线索中心','获客官 → 私域销售专员 · 顾客「林女士」',stAct('前往线索中心','secondary','INSPECT_NAV → /crm'))
      const tone=st==='degraded'?'amber':st==='accepted'?'green':'blue'
      const label=st==='degraded'?'交接降级':st==='accepted'?'已接收':'已派发'
      const body=cxStack(
        `<div class="gx-device">${icon('Bot',16)}获客官${icon('ArrowRight',14)}私域销售专员</div>`,
        cxFacts([['顾客','林女士 · 细软发烫发咨询'],['来源渠道','门店名片页'],['意向摘要','周末方便到店，希望先了解发根蓬松与日常打理']]),
        st==='degraded'?stCallout('warn','自动交接降级','私域销售专员当前繁忙，线索已落库 CRM，可点击重试交接。'):''
      )
      const foot=st==='degraded'
        ? stAct('前往线索中心','secondary','INSPECT_NAV → /crm')+stAct('重试交接','primary push','DIRECT_API → lead.retry_handoff')
        : stAct('查看交接详情','secondary','INSPECT_NAV → handoff_detail')+stAct('前往线索中心','primary push','INSPECT_NAV → /crm')
      return stFrame(c,stBadge(tone,label),body,foot)
    }

    // 07 content_preview（去臆想封面图，纯文本 + 合规徽章 + 复制全文）
    case 'content_preview':{
      const map={pass:['green','合规通过'],warn:['amber','建议优化'],block:['danger','存在拦截']}
      const [tone,txt]=map[st]||map.pass
      const body=cxStack(gxMeta('小红书笔记','纯文本成稿'),gxWords(c.detail))
      return stFrame(c,stBadge(tone,txt),body,stAct('复制全文','secondary push','LOCAL_UI:copy → 已复制全文'))
    }

    // 08 connector_auth（委托 mcp-review.js，已补 PLATFORM_SHARED）
    case 'connector_auth':return mcCard()

    // 09 manual_reconcile（补冻结积分 + 截止时间 + personalOnly 区分 + EXPIRED）
    case 'manual_reconcile':{
      if(st==='confirmed')return stConverged('已确认生效 · 释放核实挂起','由 汪小帅 于 16:38 确认，不会重复发布')
      if(st==='expired')return stConverged('已超时自动放弃（EXPIRED）','超过核实截止时间，已自动退回冻结的 8 积分','',true)
      const headBadge=`<div class="row">${stBadge('amber','冻结 8 积分')}${stBadge('neutral','截止 12-27 18:30')}</div>`
      const body=cxStack(
        `<p>工具「知乎文章发布」未收到平台最终回执。请先前往知乎账号核对最新作品，确认是否已生效，避免重复发布。</p>`,
        st==='pending'?reconcileNote():'',
        st==='no_perm_self'?stNoPerm('本操作涉及个人授权账号，仅发起人本人可核实。'):'',
        st==='no_perm_mgr'?stNoPerm('仅发起人或同门店店长 / 老板可核实此项。'):''
      )
      const foot=st!=='pending'?'':btn('dropTask','放弃任务','link reconcile-danger')+stAct('未生效，重试','secondary push','DIRECT_API → turn.reconcile_decide(RETRY)')+btn('exState:3','确认已生效','primary')
      return stFrame(c,headBadge,body,foot)
    }

    // 10 delegation_task_graph（单列垂直时间线，去掉臆想三层树，含耗时/积分/单步查看/重试/取消）
    case 'delegation_task_graph':{
      const steps=st==='failed'
        ? [['内容专员','COMPLETED','起草 3 篇春季细软发选题','14.2s · 6 积分',true,false,false],['设计专员','FAILED','从素材库匹配发根对比图 · 素材库请求超时','8.1s · 0 积分',false,true,false],['搜索获客专员','WAITING_APPROVAL','等待确认门店名片同步','—',false,false,true]]
        : st==='async'
        ? [['内容专员','RUNNING','异步撰写本周 5 篇同城笔记（完成后将通知你）','进行中',false,false,true],['设计专员','QUEUED','等待文案定稿后配图','排队中',false,false,true]]
        : [['内容专员','COMPLETED','起草春季细软发选题与正文','12.6s · 5 积分',true,false,false],['设计专员','RUNNING','筛选已授权发根对比实拍素材','6.4s',false,false,true],['合规专员','QUEUED','等待初稿完成自动复检','排队中',false,false,false]]
      const toneOf=s=>({COMPLETED:'green',RUNNING:'blue',WAITING_APPROVAL:'amber',FAILED:'danger',QUEUED:'neutral',CANCELLED:'neutral'})[s]||'neutral'
      const body=`<div class="st-meta-bar"><span>${st==='async'?'异步委派（完成后通知）':'同步并行协同'}</span><b>已完成 ${st==='async'?0:1} / ${steps.length}</b></div>
        <ol class="st-del-list">${steps.map(([name,s,desc,meta,canView,canRetry,canCancel])=>`<li>
          <div class="row"><b>${name}</b>${stBadge(toneOf(s),s)}<small class="push">${meta}</small></div>
          <p>${desc}</p>
          <div class="row st-del-ops">${canView?stAct('查看结果','link','INSPECT_NAV → subagent_result'):''}${canRetry?stAct('重试此步','secondary','DIRECT_API → delegation.retry'):''}${canCancel?stAct('取消','link','DIRECT_API → delegation.cancel'):''}</div>
        </li>`).join('')}</ol>`
      return stFrame(c,stBadge(st==='failed'?'danger':'blue',st==='failed'?'1 步失败':'协同中'),body,stAct('收起明细','link push','LOCAL_UI:toggle'))
    }

    // 11 handoff_receipt（9态 + handoffType + hopCount/maxHops + degradedToManual）
    case 'handoff_receipt':{
      const map={accepted:['blue','已接收'],created:['neutral','已创建'],pending_gate:['amber','等待放行'],dispatched:['blue','已派发'],degraded:['amber','转人工'],rejected:['amber','已拒绝'],failed:['danger','交接失败'],completed:['green','已完成'],expired:['neutral','已过期'],cancelled:['neutral','已取消']}
      const [tone,lbl]=map[st]||map.accepted
      const body=cxStack(
        '<p>整理飞扬美发总店的公开名片更新草稿，补齐华阳街道地址与营业时间。</p>',
        cxFacts([['发起方','经营总管家'],['接收方','搜索获客专员']]),
        gxMeta('协同委派','流转次数 1 / 5'),
        ['degraded','rejected'].includes(st)?stCallout('warn','已降级为人工跟进','超过最大自动流转策略或目标专员不可用，请由人工在交接单中继续。'):'',
        st==='failed'?stCallout('error','交接执行失败','目标会话上下文初始化超时，请稍后重试。'):''
      )
      return stFrame(c,stBadge(tone,lbl),body,stAct('查看交接单','secondary push','INSPECT_NAV → handoff_detail'))
    }

    // 12 plan_board（聚焦条 + ownerLabel + deliveredSummary + 失败单步重试/跳过 + canOperate只读 + 全完成收敛）
    case 'plan_board':{
      if(st==='converged')return stConverged('计划已全部完成（4 / 4 步）','搜索获客推广 · 全部步骤已交付',stAct('展开步骤','link','LOCAL_UI:toggle')+stAct('完整计划','secondary','INSPECT_NAV → plan_board_detail'))
      const isFail=st==='failed',isRo=st==='readonly'
      const body=cxStack(
        `<div class="st-meta-bar"><span>聚焦下一步</span><b>${isFail?'第 2 步失败 · 等待处理':'正在核对搜索结果（1 / 4）'}</b></div>`,
        `<ol class="st-plan-list">
          <li class="done"><div><b>1. 补齐门店地址</b><small>负责：经营总管家 · 已交付：华阳街道地址已核对</small></div>${stBadge('green','已完成')}</li>
          <li class="${isFail?'err':'cur'}"><div><b>2. 核对 AI 搜店结果</b><small>负责：搜索获客专员${isFail?' · 豆包实测超时，未返回完整存证':''}</small>
            ${isFail&&!isRo?`<div class="row st-del-ops">${stAct('重试此步','secondary','AGENT_CONTINUE → plan.retry_step')}${stAct('跳过继续','link','AGENT_CONTINUE → plan.skip_step')}</div>`:''}</div>${stBadge(isFail?'danger':'blue',isFail?'失败':'进行中')}</li>
          <li><div><b>3. 同步门店公开名片</b><small>负责：搜索获客专员</small></div>${stBadge('neutral','待开始')}</li>
          <li><div><b>4. 复测推荐变化</b><small>负责：搜索获客专员</small></div>${stBadge('neutral','待开始')}</li>
        </ol>`,
        isRo?stNoPerm('当前仅创建人或有写权限成员可重试/跳过步骤。'):''
      )
      return stFrame(c,stBadge(isFail?'danger':'blue',isFail?'1 步失败':'进行中 1/4'),body,stAct('收起步骤','link','LOCAL_UI:toggle')+btn('exAction','查看完整计划','secondary push'))
    }

    // 13 kb_ingest_summary（去臆想百分比条，覆盖 PROCESSING / INGESTED / QA）
    case 'kb_ingest_summary':{
      const isProc=st==='processing',isQa=st==='ingested_qa'
      const body=cxStack(
        gxMeta('知识库：门店服务与价目库',isQa?'来源：问答条目（QA）':'来源：文档（DOCUMENT）','共 3 条'),
        `<ul class="st-simple-list"><li><b>${isQa?'烫发需要预留多久？':'护理手册.pdf'}</b><small>${isQa?'标准答复已写入向量索引':'服务流程与发质评估标准'}</small></li>
        <li><b>${isQa?'漂染后多久可以烫发？':'预约须知.docx'}</b><small>${isQa?'标准答复已写入向量索引':'周末预约与改期说明'}</small></li>
        <li><b>${isQa?'门店停车是否免费？':'最新价目表.xlsx'}</b><small>${isProc?'正在切片并建立检索索引…':'已可被总管家引用'}</small></li></ul>`
      )
      const foot=(isProc?stAct('查看解析进度','secondary','AGENT_CONTINUE → kb.check_ingest_progress'):stAct('继续补充一条','secondary','AGENT_CONTINUE → kb.continue_add_qa'))+stAct('前往知识库查看','primary push','INSPECT_NAV → /knowledge')
      return stFrame(c,stBadge(isProc?'blue':'green',isProc?'解析中':'已入库'),body,foot)
    }

    // 14 kb_chunk_edit_confirm（原位微调 Textarea + 积分提示 + 无权 + 收敛）
    case 'kb_chunk_edit_confirm':{
      if(st==='converged')return stConverged('知识切片已更新并重算向量','门店服务与价目库 / 预约须知 · 第 2 节')
      const body=cxStack(
        gxMeta('门店服务与价目库 / 预约须知','第 2 节 · 到店时间','预计 2 积分'),
        cxChange('周末可直接到店，按先后顺序安排发型师。','周末烫染请提前一天预约，到店优先安排发质评估。','修订前','修订后'),
        st==='editing'?`<div class="st-form"><label class="stack">原位微调修订内容<textarea rows="3">周末烫染请至少提前一天预约，预约时请说明近期染烫情况。</textarea></label></div>`:'',
        cxNote('BookOpen','修改后将自动重算向量并立即生效。'),
        st==='no_perm'?stNoPerm():''
      )
      const foot=st==='no_perm'?'':btn('exState:'+(st==='editing'?0:1),st==='editing'?'收起微调':'微调内容','sub')+stAct('暂不修改','secondary','HITL_DECISION → REJECTED')+btn('exState:3',st==='editing'?'保存微调并更新切片':'确认更新切片','primary push')
      return stFrame(c,stBadge('blue','L2 需确认'),body,foot)
    }

    // 15 kb_citations（独立折叠胶囊卡本体 + 5 态 + 无权查看片段）
    case 'kb_citations':{
      if(st==='not_searched')return `<div class="st-capsule neutral">${icon('BookOpen',15)}<span>企业知识 · 本轮未触发知识库检索（NOT_SEARCHED）</span></div>`
      if(st==='zero_hit')return `<div class="st-capsule neutral">${icon('BookOpen',15)}<span>企业知识 · 已检索但未命中相关切片（ZERO_HIT）</span></div>`
      if(st==='hit_unused')return `<div class="st-capsule neutral">${icon('BookOpen',15)}<span>企业知识 · 命中 2 条但本轮回答未采用（HIT_UNUSED）</span></div>`
      if(st==='error')return `<div class="st-capsule warn">${icon('TriangleAlert',15)}<span>企业知识 · 检索服务暂时异常，已改用通用上下文回答（SEARCH_ERROR）</span></div>`
      const body=`<ol class="st-cite-list">
        <li><div class="row"><b>[1] 预约须知</b><small>第 2 节 · 到店时间</small>${stAct('查看片段','link push','INSPECT_NAV → kb_citation_snippet')}</div><p>周末烫染建议至少提前一天预约，预约时请说明近期染烫情况。</p></li>
        <li><div class="row"><b>[2] 内部员工培训手册</b><small>第 4 页</small><span class="badge neutral push">无权查看原片段</span></div><p class="muted">当前账号无该知识库文档的原文查阅权限，仅保留引用来源。</p></li>
      </ol>`
      return stFrame(c,stBadge('blue','已引用 · 2 处'),body,stAct('收起引用列表','link push','LOCAL_UI:toggle'))
    }

    // 16 deep_link_nav（标准帧 + contextBadge + reason + 底部 CTA）
    case 'deep_link_nav':{
      const body=cxStack(`<p>在「团队管理 → 加入申请」中核对新同事的申请信息，确认角色后即可审批通过。</p>`)
      return stFrame(c,stBadge('blue','2 条待审批'),body,stAct('前往加入申请','secondary push','INSPECT_NAV → /settings/team'))
    }

    // 17 system_op_confirm（L2 通用 diffRows + L3 红标危险确认 + RECEIPT 复制链接与短信降级 + 跨轮折叠）
    case 'system_op_confirm':{
      if(st==='receipt_collapsed')return `<div class="st-capsule neutral">${icon('CircleCheck',15)}<span>已生成「总店门店运营」邀请链接（已随下一轮自动收起）</span>${btn('exState:2','展开回执','link push')}</div>`
      if(st==='receipt'){
        const body=cxStack(
          `<p>已为「飞扬美发 · 总店」生成 7 天有效邀请链接，同事打开提交申请后由负责人审核加入。</p>`,
          stCallout('warn','短信通知发送失败（已降级）','未能自动发送邀请短信，请复制下方邀请链接通过微信发送给同事。')
        )
        return stFrame(c,stBadge('green','执行回执 · RECEIPT'),body,stAct('前往团队管理页','secondary','INSPECT_NAV → /settings/team')+stAct('复制邀请链接','primary push','DIRECT_API → team.copy_invite_link'))
      }
      const isL3=st==='l3'
      const body=cxStack(
        isL3?stCallout('error','重要操作，请仔细核对（L3 强审批）','停用员工账号将立即终止其所有进行中会话并回收门店访问权限，操作不可自动撤销。'):'',
        cxFacts(isL3?[['目标成员','运营 · 小周'],['账号状态','正常 → 停用'],['受影响对象','总店工作台、3 个共享会话']]:[['操作对象','飞扬美发 · 总店'],['预设角色','门店运营'],['邀请有效期','7 天（负责人审核生效）']]),
        st==='no_perm'?stNoPerm():''
      )
      const foot=st==='no_perm'?'':stAct('取消','secondary','HITL_DECISION → REJECTED')+btn('exState:2',isL3?'确认停用账号':'确认生成邀请链接',(isL3?'danger-btn':'primary')+' push')
      return stFrame(c,stBadge(isL3?'danger':'blue',isL3?'L3 强审批':'L2 需确认'),body,foot)
    }

    // 18 business_profile_update（多维勾选 + 行内微调 + 多店作用域切换）
    case 'business_profile_update':{
      if(st==='converged')return stConverged('已更新 2 项门店经营画像','作用域：飞扬美发 · 总店 · 后续答复立即生效')
      const body=cxStack(
        `<div class="row"><b>生效作用域</b><select class="st-select push" aria-label="选择生效作用域"><option>仅门店：飞扬美发（总店）</option><option>品牌通用（全店默认）</option></select></div>`,
        `<div class="st-check-item"><label class="st-check"><input type="checkbox" checked><b>营业时间</b></label>${cxChange('10:00–21:00','09:00–21:00','原值','更新为')}</div>`,
        `<div class="st-check-item"><label class="st-check"><input type="checkbox" checked><b>主营特色</b></label>${st==='editing'?'<textarea class="st-ta" rows="2">专注细软发自然蓬松烫发，提供到店免费 15 分钟发质评估。</textarea>':cxChange('剪发、染发、烫发','专注细软发自然蓬松烫发与发质评估','原值','更新为')}</div>`,
        st==='no_perm'?stNoPerm():''
      )
      const foot=st==='no_perm'?'':btn('exState:'+(st==='editing'?0:1),st==='editing'?'完成微调':'微调字段','sub')+stAct('暂不更新','secondary','HITL_DECISION → REJECTED')+btn('exState:3','确认更新（2 项）','primary push')
      return stFrame(c,stBadge('blue','L2 需确认'),body,foot)
    }

    // 19 personal_memory_notice（紧凑单行轻提示条 + 撤销 DIRECT_API + 管理 INSPECT_NAV + UNDONE）
    case 'personal_memory_notice':{
      if(st==='undone')return `<div class="st-capsule neutral">${icon('RotateCcw',15)}<span>已撤销该条个人偏好（UNDONE）</span>${btn('exState:0','恢复预览','link push')}</div>`
      return `<div class="st-capsule info">${icon('Sparkles',15)}<span class="fill">已记住您的个人偏好：<b>写回访话术语气自然、不加促销表情</b></span>${btn('exState:1','撤销','link')}${stAct('管理','link','INSPECT_NAV → memory_manager')}</div>${st==='error'?stCallout('error','撤销失败','网络繁忙，请稍后重试。'):''}`
    }

    // 20 routine_config_confirm（标准键值表，无臆想日出插画，含 CREATE / UPDATE / DELETE + 静默顺延 + 重复提醒）
    case 'routine_config_confirm':{
      if(st==='converged')return stConverged('定时托管已启用 · 每日预约晨报','下次执行：明日 08:30（东八区）· 发送至管家播报')
      const isDel=st==='delete',isUpd=st==='update'
      const body=cxStack(
        cxFacts([['托管名称','每日预约晨报'],['执行规则',isUpd?'每周一至周五 08:00':'每个营业日 08:30'],...(isDel?[]:[['下次执行',isUpd?'下个工作日 08:00':'明日 08:30']]),['适用范围','飞扬美发 · 总店'],...(isDel?[]:[['接收方式','仅自己可见']]),['算力与安全','预计 2 积分/次 · 仅只读汇总，不对外发送']]),
        st==='create'?stCallout('warn','静默时段与重复提醒','若原定时间落在 21:00–08:00 静默时段，将自动顺延至次日 08:00。当前已有 1 条相近晨报任务。'):'',
        st==='no_perm'?stNoPerm():''
      )
      const foot=st==='no_perm'?'':stAct('取消','secondary','HITL_DECISION → REJECTED')+btn(isDel?'stNotify:已确认删除':isUpd?'stNotify:已确认修改':'exState:4',isDel?'确认删除':isUpd?'确认并更新':'确认并启用',(isDel?'danger-btn':'primary')+' push')
      return stFrame(c,stBadge(isDel?'danger':'blue',isDel?'删除确认 · DELETE':isUpd?'修改确认 · UPDATE':'新建确认 · CREATE'),body,foot)
    }

    // 21 proactive_brief（去臆想排班热力条，覆盖 6 种 kind + 围绕简报深聊 + 暂停/恢复）
    case 'proactive_brief':{
      const map={digest:['blue','晨间简报'],alert:['amber','阈值预警'],credit_skip:['amber','积分不足跳过'],auto_paused:['amber','已自动暂停'],perm_paused:['danger','权限变更暂停']}
      const [tone,lbl]=map[st]||map.digest
      let body=''
      if(st==='digest')body=cxStack(gxStats([['今日预约','18 位 (+3)'],['待回访','6 位'],['空闲时段','2 段']]),`<p>14:00 和 16:30 各有一段空档，建议优先回访近期咨询烫发的老客。</p>`)
      else if(st==='alert')body=cxStack(stCallout('warn','触发预警：核心词连续 2 次未被豆包提及','华阳细软发烫发 · 首次触发 昨日 19:40'),`<p>周边 2 家竞品近期更新了知乎问答，建议尽快补发门店原创问答。</p>`)
      else if(st==='credit_skip')body=stCallout('warn','本次定时巡检已跳过（积分不足）','执行「AI 搜店巡检」需 6 积分，当前可用 2 积分，充值后下次将自动恢复。')
      else if(st==='auto_paused')body=stCallout('warn','连续 2 次失败，任务已自动暂停','目标桌面端连续离线，确认桌面端上线后可点击下方一键恢复。')
      else body=stCallout('error','因权限变更已暂停托管','当前账号不再具备目标门店的巡检权限，请联系老板重新授权。')
      const foot=(st==='auto_paused'?stAct('恢复任务','secondary','DIRECT_API → routine.resume'):stAct('暂停此任务','sub','DIRECT_API → routine.pause'))+stAct('前往处理','secondary','INSPECT_NAV → /crm')+stAct('围绕简报深聊','primary push','LOCAL_UI:draft_chat → 预填简报上下文')
      return stFrame(c,stBadge(tone,lbl),body,foot)
    }

    // 22 web_sources（独立折叠胶囊卡本体 + 3 态 + 复制链接）
    case 'web_sources':{
      if(st==='zero_hit')return `<div class="st-capsule neutral">${icon('Globe',15)}<span>联网来源 · 未检索到高相关公开网页（ZERO_HIT）</span></div>`
      if(st==='error')return `<div class="st-capsule warn">${icon('TriangleAlert',15)}<span>联网来源 · 联网搜索暂时不可用（SEARCH_ERROR）</span></div>`
      const body=`<ol class="st-cite-list">
        <li><div class="row"><b>[1] 2026 年部分节假日安排的通知</b><small>gov.cn · 2025-11-12</small>${stAct('复制链接','link push','LOCAL_UI:copy → 已复制来源链接')}</div><p>中秋节：9 月 25 日至 27 日放假，共 3 天。</p></li>
        <li><div class="row"><b>[2] 细软发烫发护理实操建议</b><small>zhihu.com · 2026-10-08</small>${stAct('复制链接','link push','LOCAL_UI:copy → 已复制来源链接')}</div><p>先评估发根支撑力与近期漂染记录，再决定卷度与软化时间。</p></li>
      </ol>`
      return stFrame(c,stBadge('blue','联网来源 · 2 篇'),body,stAct('收起列表','link push','LOCAL_UI:toggle'))
    }

    // 23 media_generation（去待确认态臆想构图图 + 5 态 + 图片/视频/语音）
    case 'media_generation':{
      if(st==='cancelled')return stConverged('已取消生成 · 未扣积分','竖版图片 · 3:4 · 未发起模型生成','',true)
      if(st==='failed')return stFrame(c,stBadge('danger','生成失败 · 未扣积分'),stCallout('error','画面生成超时，未扣除积分','提示词已保留，可直接点击重新生成。'),stAct('重新生成','primary push','AGENT_CONTINUE → media_retry'))
      if(st==='generating')return stFrame(c,stBadge('blue','生成中 · 预计 25 秒'),cxStack(`<div class="st-gen-pulse">${icon('Sparkles',20)}<span>正在生成竖版封面（3:4 · 1080p）…</span></div>`,gxWords('自然光窗边侧拍，细软发轻盈卷弧度，左侧留白，无文字无水印。')),stAct('取消生成','secondary push','DIRECT_API → media.cancel_job'))
      if(st==='completed_img'){
        const body=cxStack(`<div class="gx-side">${gxZoom(4,'成图预览','gx-cover')}<div class="gx-stack">${gxMeta('竖版图片 · 已完成','3:4','实扣 12 积分')}${gxWords('已生成 1 张无水印高清封面图，可放大预览、沉淀至素材库或继续配营销文案。')}</div></div>`)
        return stFrame(c,stBadge('green','已完成'),body,stAct('沉淀入素材库','secondary','DIRECT_API → assets.save_from_media')+stAct('下载原件','sub','DIRECT_API → media.download_url')+stAct('再生成一张','sub','AGENT_CONTINUE → media_regenerate')+stAct('配营销文案','primary push','AGENT_CONTINUE → media_write_copy'))
      }
      if(st==='completed_vid'){
        const body=cxStack(gxMeta('短视频 10s · 9:16','实扣 35 积分'),`<div class="st-media-bar">${icon('FileVideo',18)}<b>轻盈卷发根吹整示范.mp4</b><small class="push">00:10 · 1080p</small>${stAct('放大播放','secondary','INSPECT_NAV → media_preview')}</div>`,
          `<div class="st-media-bar">${icon('Volume2',18)}<b>口播配音 · 温柔女声.mp3</b><small class="push">00:18</small>${stAct('试听','secondary','LOCAL_UI:toggle')}</div>`)
        return stFrame(c,stBadge('green','视频 / 语音已完成'),body,stAct('沉淀入素材库','secondary','DIRECT_API → assets.save_from_media')+stAct('配营销文案','primary push','AGENT_CONTINUE → media_write_copy'))
      }
      // AWAITING_CONFIRM（无臆想参考图）
      const body=cxStack(gxMeta('竖版图片 · 1 张','3:4','1080p','预计 25 秒'),gxWords('自然光从窗边照进来，模特微微侧身，发尾有松散弧度。画面左侧留白，方便后续添加标题。不添加文字和水印。'),`<div class="gx-tail">${gxCheck('提示词合规通过')}<span>预计消耗 <b>12</b> 积分</span></div>`)
      return stFrame(c,stBadge('blue','待确认 · AWAITING_CONFIRM'),body,btn('exState:5','取消','secondary')+btn('exState:1','确认并开始生成','primary push'))
    }

    // 24 asset_picker_card（图片/视频/音频 + 规格/时长/线索数 + 单条合规灯 + 0 选禁用）
    case 'asset_picker_card':{
      const sel=st==='selected'
      const items=[
        [0,'吹干前 · 自然垂落','IMAGE','3:4 · 带来 4 条线索','PASS',sel],
        [1,'吹干后 · 发根支撑','IMAGE','3:4 · 带来 9 条线索','PASS',sel],
        [2,'发根吹整 30s 实拍','VIDEO','9:16 · 00:30 · 带来 12 条线索','WARNING',false]
      ]
      const body=`<div class="st-asset-grid">${items.map(([p,t,type,meta,light,on])=>`<div class="st-asset-item ${on?'is-on':''}">
        ${gxPhoto(p,t)}<div class="st-asset-info"><div class="row"><b>${t}</b>${stBadge(light==='PASS'?'green':'amber',light==='PASS'?'合规通过':'建议优化')}</div>
        <small>${type} · ${meta}</small><div class="row">${stAct('预览','link','INSPECT_NAV → media_preview')}${btn('exState:'+(sel?0:1),on?'已选中':'选择','sub push')}</div></div>
      </div>`).join('')}</div>`
      return stFrame(c,stBadge('blue',sel?'已选 2 项':'未选择'),body,stAct('打开素材库查看全部','secondary','INSPECT_NAV → /assets')+btn('stNotify:AGENT_CONTINUE → assets_continue',sel?'用已选 2 项继续':'请先选择素材','primary push',sel?'':'disabled'))
    }

    // 25 asset_understand_card（极简文本状态卡，无臆想缩略图，5 态 × 合规灯）
    case 'asset_understand_card':{
      const map={stored:['neutral','仅入库 · 待理解','neutral','未检查'],queued:['blue','排队 / 分析中','neutral','检查中'],ready:['green','AI 理解已完成','green','合规通过'],failed:['danger','AI 理解失败','neutral','未检查'],blocked:['green','AI 理解已完成','danger','合规拦截']}
      const [t1,l1,t2,l2]=map[st]||map.stored
      const body=cxStack(`<div class="row"><b>轻盈卷 · 发尾弧度特写.jpg</b><small class="push">版本 v1</small></div>`,
        `<div class="row">${stBadge(t1,l1)}${stBadge(t2,l2)}</div>`,
        st==='ready'?'<p>识别标签：细软发、轻盈卷、自然光窗边、发尾特写。适用于小红书图文与 GEO 问答配图。</p>':'',
        st==='failed'?stCallout('error','画面理解任务超时','请点击下方重试 AI 理解，原图已安全保存在素材库。'):'',
        st==='blocked'?stCallout('error','合规拦截（BLOCKED）','图片角落检测到明显竞品品牌水印，禁止用于公开发布。'):'')
      const act=(st==='stored'||st==='failed')?stAct(st==='failed'?'重试 AI 理解':'补全 AI 理解','primary push','DIRECT_API → assets.trigger_understand'):''
      return stFrame(c,stBadge(t1,l1),body,stAct('在素材库查看','secondary','INSPECT_NAV → /assets')+act)
    }

    // 26 desktop_execution（7 态全覆盖，无待确认态臆想封面图，含离线阻断重检 + 全页存证 + 单行折叠）
    case 'desktop_execution':{
      if(st==='collapsed')return `<div class="st-capsule ok">${icon('CircleCheck',15)}<span>已完成 · 「细软发怎么烫」已存入知乎草稿箱（本地执行 · 0 积分）</span>${btn('exState:5','展开存证','link push')}</div>`
      const headMap={confirm:['blue','待确认 · 存草稿'],offline:['amber','桌面端离线'],queued_offline:['amber','离线排队待领'],running:['blue','执行中 · RUNNING'],need_human:['amber','需本机扫码验证'],completed:['green','已完成 · COMPLETED'],failed:['danger','执行失败']}
      const [tone,lbl]=headMap[st]||headMap.confirm
      const body=cxStack(
        `<div class="gx-device">${icon('Monitor',16)}总店前台电脑${icon('ArrowRight',14)}知乎 · 飞扬美发</div>`,
        st==='confirm'?cxStack(gxWords('正文与标题将通过本机已登录账号存入知乎草稿箱，确认本次不会公开发布。'),`<div class="gx-tail">${gxCheck('平台合规通过')}<span>本地执行 · 0 积分</span></div>`):'',
        st==='offline'?stCallout('warn','目标桌面端当前离线','请确认「总店前台电脑」已打开灵枢桌面端并保持联网，再重检在线状态。'):'',
        st==='queued_offline'?stCallout('info','已进入离线队列，待电脑上线自动领取','安全提示：执行期间请勿强行关闭浏览器窗口。'):'',
        st==='running'?cxStack(`<div class="st-gen-pulse">${icon('Activity',18)}<span>正在写入知乎草稿箱（步骤 2 / 3：填充正文并保存草稿）…</span></div>`,cxNote('ShieldCheck','执行期间可随时点击中止任务，不会公开发布。')):'',
        st==='need_human'?stCallout('warn','平台触发本机安全验证','请在「总店前台电脑」桌面端弹窗中完成知乎扫码验证，验证通过后将自动继续。'):'',
        st==='completed'?cxStack(`<div class="gx-side">${gxZoom(1,'全页存证截屏','gx-thumb')}<div class="gx-stack"><b>已保存至知乎草稿箱</b><small>外部链接：zhihu.com/creator/drafts · 0 积分</small>${stAct('查看全页存证','link','INSPECT_NAV → image')}</div></div>`):'',
        st==='failed'?stCallout('error','桌面端执行失败','目标账号登录态已过期，请在本机重新登录知乎后重试。'):''
      )
      let foot=''
      if(st==='confirm')foot=stAct('取消','secondary','HITL_DECISION → REJECTED')+btn('exState:3','确认存草稿','primary push')
      else if(st==='offline')foot=stAct('去查看桌面端','secondary','INSPECT_NAV → /settings/desktop')+stAct('重检在线状态','primary push','AGENT_CONTINUE → desktop.recheck_online')
      else if(['queued_offline','running','need_human'].includes(st))foot=stAct('中止任务','danger-btn push','DIRECT_API → desktop.cancel_execution')
      else if(st==='completed')foot=btn('exState:6','折叠为单行','link')+stAct('打开知乎草稿页','secondary push','安全外链打开')
      else if(st==='failed')foot=stAct('检查桌面端','secondary','INSPECT_NAV → /settings/desktop')+btn('exState:3','重试执行','primary push')
      return stFrame(c,stBadge(tone,lbl),body,foot)
    }

    // 27 desktop_asset_sync_card（Feature 922 新增第 48 张卡！完整 5 态）
    case 'desktop_asset_sync_card':{
      const map={syncing:['blue','同步中 · SYNCING'],completed:['green','同步完成 · COMPLETED'],partial:['amber','部分拦截 · PARTIAL_BLOCKED'],offline:['amber','离线指引 · OFFLINE_GUIDANCE'],failed:['danger','同步失败 · FAILED']}
      const [tone,lbl]=map[st]||map.completed
      const stats=st==='syncing'?[['已上传','4 张'],['去重跳过','2 张'],['拦截','0 张']]
        :st==='partial'?[['已上传','6 张'],['去重跳过','3 张'],['配额/合规拦截','2 张']]
        :[['已上传','8 张'],['去重跳过','3 张'],['拦截','0 张']]
      let body=cxStack(`<div class="gx-device">${icon('Monitor',16)}总店前台电脑${icon('ArrowRight',14)}素材库 · 春季实拍</div>`)
      if(st==='offline')body+=stCallout('warn','桌面端离线，无法扫描本地文件夹','请在「总店前台电脑」启动灵枢桌面端，系统将自动恢复增量同步。')
      else if(st==='failed')body+=stCallout('error','文件夹同步失败','未能读取指定目录「春季实拍」，请检查本机文件夹授权。')
      else{
        body+=gxStats(stats)
        if(st==='partial')body+=stCallout('warn','2 项被跳过或拦截','「门店活动大图.psd」格式不支持；「竞品对比.jpg」触发合规拦截。')
        if(st!=='syncing')body+=`<div class="st-sync-previews">${[[0,'自然垂落.jpg','PASS'],[1,'吹干后.jpg','PASS'],[3,'发尾弧度.jpg','PASS']].map(([p,name,l])=>`<div class="st-sync-chip">${gxPhoto(p,name)}<span>${name}</span>${stBadge('green','合规')}</div>`).join('')}</div>`
      }
      const foot=st==='offline'||st==='failed'
        ? stAct('前往桌面端设置','secondary','INSPECT_NAV → /settings/desktop')+stAct('重试文件夹同步','primary push','DIRECT_API → desktop.trigger_folder_sync')
        : st==='syncing'?stAct('在素材库查看','secondary push','INSPECT_NAV → /assets')
        : stAct('在素材库查看','secondary','INSPECT_NAV → /assets')+stAct('用合规新素材起草内容','primary push','AGENT_CONTINUE → 携带 passAssetIds 续聊')
      return stFrame(c,stBadge(tone,lbl),body,foot)
    }

    // 28 public_content_intel_card（去臆想封面图，逐条行内 4 动作 + 切平台/自动盯 + 降级/不可用/空态）
    case 'public_content_intel_card':{
      if(st==='unavailable')return stFrame(c,stBadge('amber','不可用'),stCallout('warn','未绑定可用桌面端账号','公域爆款站内实采需通过门店桌面端完成。'),stAct('去绑定桌面端','primary push','INSPECT_NAV → /settings/desktop'))
      if(st==='empty')return stFrame(c,stBadge('neutral','无匹配作品'),'<p class="muted">近 30 天未找到符合「细软发烫发」条件的高互动作品，建议放宽关键词重试。</p>',stAct('换个关键词再找','secondary push','AGENT_CONTINUE'))
      const works=[['发根一吹就塌？先换个吹风方向','阿欣的造型笔记 · 1 天前','1.8 万赞 · 6,342 收藏 · 386 评论'],['细软发想烫大卷，先看看发尾','造型师小周 · 2 天前','1.2 万赞 · 3,821 收藏 · 274 评论']]
      const body=cxStack(
        st==='degraded'?stCallout('warn','当前为公开网页降级采集（DEGRADED_OPEN_WEB）','桌面端离线，已降级使用公开搜索摘要；绑定桌面端可获取完整互动与评论。'):'',
        `<div class="st-intel-list">${works.map(([t,a,m])=>`<div class="st-intel-row"><div><b>${t}</b><small>${a} · ${m}</small></div>
          <div class="row st-del-ops">${stAct('深挖','sub','AGENT_CONTINUE → inspect')}${stAct('挖评论线索','sub','AGENT_CONTINUE → comment_mining')}${stAct('一键追爆','sub','AGENT_CONTINUE → viral')}${stAct('盯博主','link','AGENT_CONTINUE → watch_author')}</div></div>`).join('')}</div>`
      )
      const foot=st==='degraded'
        ? stAct('去绑定桌面端','secondary','INSPECT_NAV → /settings/desktop')+stAct('每天自动盯这类爆款','primary push','AGENT_CONTINUE → schedule_watch')
        : stAct('再看看小红书','secondary','AGENT_CONTINUE → switch_platform(xhs)')+stAct('每天自动盯这类爆款','primary push','AGENT_CONTINUE → schedule_watch')
      return stFrame(c,stBadge(st==='degraded'?'amber':'blue',st==='degraded'?'公网降级':'桌面实采 · 抖音'),body,foot)
    }

    // 29 content_inspect_card（4维指标 + 钩子/结构/痛点 + 加入对标监控/复制原文 + UNAVAILABLE）
    case 'content_inspect_card':{
      if(st==='unavailable')return stFrame(c,stBadge('amber','内容不可用'),stCallout('warn','原作品已被删除或设为私密','暂无法抓取正文与评论区，请更换其他对标作品。'))
      const body=cxStack(
        `<div class="row"><b>发根一吹就塌？先换个吹风方向</b><small class="push">抖音 · 阿欣的造型笔记</small></div>`,
        gxStats([['播放','23.6 万'],['点赞','1.8 万'],['收藏','6,342'],['评论','386']]),
        cxFacts([['开头钩子','0–3 秒左右发根对比，直接戳中细软发扁塌痛点'],['结构节奏','痛点展示 → 逆向吹整手法 → 冷却定型对比 → 避坑提醒'],['高频痛点','头发少能吹出效果吗 / 出门半小时就塌 / 烫过也要逆向吹吗']])
      )
      return stFrame(c,stBadge('green','深挖完成'),body,stAct('复制原文','link','LOCAL_UI:copy')+stAct('加入对标监控','sub','AGENT_CONTINUE')+stAct('挖评论线索','secondary','AGENT_CONTINUE')+stAct('一键追爆生成自家稿件','primary push','AGENT_CONTINUE'))
    }

    // 30 geo_realtime_probe_card（头部全引擎总览 + citedDomains + 存证截屏 + FAILED/OFFLINE/QUOTA）
    case 'geo_realtime_probe_card':{
      if(st==='offline')return stFrame(c,stBadge('amber','桌面端离线'),stCallout('warn','无法执行本机真实 AI 搜店实测','「总店前台电脑」当前离线。你可先用云端快检，或上线后再做实机实测。'),stAct('去绑定桌面端','secondary','INSPECT_NAV → /settings/desktop')+stAct('改用云端快检','primary push','AGENT_CONTINUE → geo.cloud_quick_check'))
      if(st==='quota')return stFrame(c,stBadge('amber','本月实测额度已用完'),stCallout('warn','套餐实测配额已达上限','升级套餐即可解锁更多 AI 引擎实测次数。'),stAct('前往升级套餐','primary push','INSPECT_NAV → /settings/billing'))
      const partial=st==='partial_fail'
      const body=cxStack(
        `<div class="row">${stBadge('green','豆包 · 第 2 位')}${stBadge('neutral','DeepSeek · 未提及')}${stBadge(partial?'danger':'neutral',partial?'元宝 · 采集失败':'元宝 · 未提及')}</div>`,
        `<div class="gx-letter"><b>豆包回答摘要：</b>华阳街道的飞扬美发提供到店发束测试，擅长根据细软发发根支撑力选择卷度。</div>`,
        cxFacts([['同屏提及竞品','简禾造型、原木发艺'],['引用信源域名','zhihu.com、dianping.com']]),
        partial?stCallout('error','腾讯元宝实测超时','请确认本机元宝登录态正常，可单独重试。'):''
      )
      return stFrame(c,stBadge(partial?'amber':'green',partial?'部分引擎失败':'实测完成'),body,stAct('查看存证截屏','sub','INSPECT_NAV → image')+stAct('设每周自动实测','secondary','AGENT_CONTINUE → geo.schedule_weekly_probe')+stAct('纳入 GEO 监控并写反超稿','primary push','AGENT_CONTINUE → geo.adopt_and_draft'))
    }

    // 31 geo_diagnosis_card（去臆想圆环图和4格条，补 topCompetitor + 逐词存证 + 托管名片预览 + 升级提示 + 全命中/无有效）
    case 'geo_diagnosis_card':{
      if(st==='no_valid')return stFrame(c,stBadge('amber','暂缺有效结果'),stCallout('warn','本次诊断未获取到有效回答（validCount = 0）','请检查桌面端在线状态后重新发起首诊。'),stAct('重新发起诊断','primary push','AGENT_CONTINUE'))
      if(st==='all_hit')return stFrame(c,stBadge('green','提及率 100%'),stCallout('success','全部核心词均已提及「飞扬美发」','建议保持每周实测与内容更新以巩固占位。'),stAct('预览托管名片页','secondary push','INSPECT_NAV → geo_anchor_preview'))
      const body=cxStack(
        gxMeta('品牌提及率：25%（2 / 8 有效回答）','探测方式：桌面端实测'),
        st==='upgrade'?stCallout('info','当前为体验版收录范围','升级成长版即可开启多引擎全网收录监控与自动纠偏。'):'',
        `<ul class="st-simple-list">
          <li><div class="row"><b>失分词：华阳细软发烫发哪家好</b>${stAct('查看存证','link push','INSPECT_NAV → geo_probe_evidence')}</div><small>当前头部推荐竞品：原木发艺</small></li>
          <li><div class="row"><b>失分词：双流自然蓬松烫发推荐</b>${stAct('查看存证','link push','INSPECT_NAV → geo_probe_evidence')}</div><small>当前头部推荐竞品：简禾造型</small></li>
        </ul>`
      )
      const foot=stAct('预览托管名片页','secondary','INSPECT_NAV → geo_anchor_preview')+(st==='upgrade'?stAct('升级开启全网收录','primary push','INSPECT_NAV → /settings/billing'):stAct('为失分词生成纠偏稿','primary push','AGENT_CONTINUE → geo.generate_fix_draft'))
      return stFrame(c,stBadge('blue','首诊完成 · 25%'),body,foot)
    }

    // 32 geo_anchor_sync_card（真实 publicUrl + 合规不通过禁用 + 3 按钮 + EXPIRED）
    case 'geo_anchor_sync_card':{
      if(st==='converged')return stConverged('门店公开名片已同步上线','https://geo.lingshu.ai/s/feiyang-huayang · 访客已可见最新信息')
      if(st==='expired')return stConverged('名片同步审批已过期（EXPIRED）','未修改线上名片，如需同步请重新发起','',true)
      const bad=st==='compliance_fail'
      const body=cxStack(
        gxMeta('公开链接：https://geo.lingshu.ai/s/feiyang-huayang'),
        cxChange('09:00–20:00','09:00–21:00','营业时间（原）','营业时间（新）'),
        cxChange('成都市双流区','成都市双流区华阳街道佳兆业君汇上品','门店地址（原）','门店地址（新）'),
        bad?stCallout('error','合规待修订','门店简介中含「全城第一」禁用词，修正通过前禁止上线同步。'):gxCheck('公开名片合规通过'),
        st==='no_perm'?stNoPerm():''
      )
      const foot=st==='no_perm'?'':stAct('预览名片页','sub','INSPECT_NAV → geo_anchor_preview')+stAct('暂不更新','secondary','HITL_DECISION → REJECTED')+btn('exState:4','确认上线同步','primary push',bad?'disabled':'')
      return stFrame(c,stBadge(bad?'danger':'blue',bad?'合规拦截':'待上线同步'),body,foot)
    }

    // 33 geo_publish_approval_card（4 渠道差异化 + 原位微调 + WECHAT_MP配额 + MANUAL_PACK回填 + NEED_HUMAN扫码）
    case 'geo_publish_approval_card':{
      if(st==='converged')return stConverged('文章已批准并发布成功','知乎 · 飞扬美发 · 咨询暗号：HY-092')
      if(st==='failed')return stFrame(c,stBadge('danger','发布失败'),stCallout('error','知乎发布超时','草稿内容已保留，可直接重新发起。'),stAct('重新发起','primary push','AGENT_CONTINUE → geo.retry_publish'))
      if(st==='need_human')return stFrame(c,stBadge('amber','需扫码验证 · NEED_HUMAN'),
        cxStack(stCallout('warn','目标平台需要本人扫码验证','请在 120 秒内使用微信扫描短效二维码，验证通过后自动完成发布。'),`<div class="st-qr-box">${icon('ScanLine',34)}<span>短效验证二维码（模拟）</span></div>`),
        stAct('取消发布','secondary','AGENT_CONTINUE → geo.cancel_publish')+stAct('刷新二维码','primary push','DIRECT_API → desktop.refresh_verify_media'))
      if(st==='manual_pack')return stFrame(c,stBadge('blue','手动发布包 · MANUAL_PACK'),
        cxStack(gxWords('上午刚做好的造型，下午就塌了？先看发根支撑力，再做发束测试…'),`<div class="st-form"><label class="stack">外部发布链接回填<input class="st-input" placeholder="粘贴你在平台发布后的文章链接，用于归因追踪…"></label></div>`),
        stAct('复制全文','secondary','LOCAL_UI:copy')+stAct('提交外部链接','primary push','DIRECT_API → geo.submit_backlink'))
      const isWx=st==='wechat_mp'
      const body=cxStack(
        gxMeta(isWx?'微信公众号 · 飞扬美发':'知乎 · 飞扬美发','咨询暗号：HY-092','合规通过'),
        isWx?stCallout('warn','本月正式群发剩余 2 次','选择「仅存草稿」不消耗群发次数；正式群发将消耗 1 次月度配额。'):'',
        `<div class="st-form"><label class="stack">标题（支持原位微调）<input class="st-input" value="细软发怎么烫出自然的蓬松感？"></label><label class="stack">正文摘要<textarea rows="2">上午刚做好的造型下午就塌？在选卷度前先做 15 分钟发束测试，按发根支撑力定制方案。</textarea></label></div>`
      )
      const foot=stAct('取消','sub','HITL_DECISION → REJECTED')+(isWx?stAct('仅存草稿','secondary','HITL_DECISION → DRAFT_ONLY'):'')+btn('exState:5',isWx?'确认正式群发':'确认发布','primary push')
      return stFrame(c,stBadge('blue',isWx?'公众号发布审批':'知乎发布审批'),body,foot)
    }

    // 34 geo_multi_syndicate（逐渠道勾选 + 派发方式下拉 + 离线排队 + 精修 + 错峰延迟 + 拒绝 + 日限额/合规/失败通道）
    case 'geo_multi_syndicate':{
      if(st==='converged')return stConverged('已批准 3 渠道错峰排队分发','间隔 2 小时错峰派发 · 消耗 18 积分')
      const isAlert=st==='alerts',draftOnly=st==='draft_only'
      const rows=[['知乎','问答文章 · 门店实拍 2 张','在线','正式发布',true],['小红书','图文笔记 · 自动信息卡 3 张','离线待领','存草稿',true],['微信公众号','护理指南 · 门店实拍 1 张','在线','存草稿',!isAlert]]
      const body=cxStack(
        gxMeta('信源权重：实时行业权重','总预计消耗：18 积分'),
        isAlert?stCallout('warn','存在预警：1 渠道达日限额 · 1 渠道生成失败','百家号生成失败（可稍后补发）；微信公众号触发合规建议已自动取消勾选。'):'',
        draftOnly?stCallout('info','当前角色仅支持「存草稿」','无正式公开发布权限，已自动锁定为全部存草稿。'):'',
        `<div class="st-syn-list">${rows.map(([p,meta,online,mode,chk])=>`<div class="st-syn-row">
          <label class="st-check"><input type="checkbox" ${chk?'checked':''}><b>${p}</b></label>
          <small class="fill">${meta} · ${online}</small>
          <select class="st-select" ${draftOnly?'disabled':''}><option ${mode==='存草稿'?'selected':''}>存草稿</option><option ${mode==='正式发布'?'selected':''}>正式发布</option><option>仅复制</option></select>
          ${stAct('精修','link','INSPECT_NAV → geo_variant_editor')}
        </div>`).join('')}</div>`,
        `<div class="row"><span>错峰排期延迟</span><select class="st-select push"><option>立即派发</option><option selected>每渠道间隔 2 小时</option><option>间隔 6 小时</option><option>间隔 24 小时</option></select></div>`
      )
      const foot=stAct('拒绝','sub','HITL_DECISION → REJECTED')+stAct('全部存草稿','secondary','HITL_DECISION → ALL_DRAFT')+btn('exState:3',draftOnly?'确认全部存草稿':'确认错峰排队','primary push')
      return stFrame(c,stBadge(isAlert?'amber':'blue','待确认派发'),body,foot)
    }

    // 35 viral_deconstruct_card（去臆想 3 帧缩略图，纯文本 highlights + 标签行 + GENERATED）
    case 'viral_deconstruct_card':{
      if(st==='generated')return stConverged('已按此基因生成门店内容草稿','可在下方分镜草稿卡中审阅或前往追爆中心查看')
      const body=cxStack(
        gxMeta('来源：抖音热门','钩子类型：前后反差痛点','推荐形式：30 秒轻量短视频'),
        `<ul class="st-simple-list"><li><b>前 3 秒钩子：</b>同侧发根吹干前后对比，直接给出视觉结果。</li><li><b>中段示范：</b>技师实拍逆向拨开发缝吹发根，动作可立即跟学。</li><li><b>结尾转化：</b>说明哪类细软发适合到店评估，自然引导预约。</li></ul>`
      )
      return stFrame(c,stBadge('green','拆解完成'),body,stAct('在追爆中心查看','secondary','INSPECT_NAV → /viral')+btn('exState:1','按此基因生成本品牌内容','primary push'))
    }

    // 36 viral_draft_card（3 按钮含退回修改 + 无 approvalId 分支 + 合规/差异不足红标 + 无权）
    case 'viral_draft_card':{
      if(st==='converged')return stConverged('已批准并派发矩阵发布','抖音 · 飞扬美发 · 30 秒竖版短视频')
      const isRisk=st==='risk',noApp=st==='no_approval'
      const body=cxStack(
        `<div class="row">${stBadge(isRisk?'amber':'green',isRisk?'合规建议优化':'合规通过')}${isRisk?stBadge('danger','跨平台差异不足'):''}</div>`,
        `<div class="gx-shots" style="--gx-count:4">${[0,2,3,1].map(n=>`<div>${gxZoom(n,'')}</div>`).join('')}</div>`,
        gxWords('镜头 1–4 纯图预览（不含叠加虚构时间戳）。点击下方「微调分镜与预览」可在居中大弹窗中逐镜调整脚本与画面。'),
        st==='no_perm'?stNoPerm():''
      )
      const foot=st==='no_perm'?'':stAct('微调分镜与预览','sub','INSPECT_NAV → viral_storyboard_editor')+(noApp?stAct('确认发布或送审','primary push','AGENT_CONTINUE → viral.request_publish'):stAct('退回修改','secondary','HITL_DECISION → REJECTED')+btn('exState:4','审批并派发矩阵发布','primary push'))
      return stFrame(c,stBadge('blue',noApp?'草稿就绪':'待发布审批'),body,foot)
    }

    // 37 viral_publish_card（去臆想缩略图，重试移回行内「仅重试此条」，补 NEEDS_RECONCILE「核实状态」）
    case 'viral_publish_card':{
      const rows=st==='all_done'
        ? [['抖音','飞扬美发','green','已发布',''],['视频号','飞扬美发','green','已发布',''],['小红书','飞扬美发华阳店','green','已发布','']]
        : st==='need_human'
        ? [['抖音','飞扬美发','green','已发布',''],['小红书','飞扬美发华阳店','amber','需本机验证','NEED_HUMAN']]
        : [['抖音','飞扬美发','green','已发布',''],['视频号','飞扬美发','amber','待核实状态','RECONCILE'],['小红书','飞扬美发华阳店','danger','发布失败','RETRY']]
      const body=`<div class="st-syn-list">${rows.map(([p,acc,tone,txt,op])=>`<div class="st-syn-row">
        <div class="fill"><b>${p}</b><small> · ${acc}</small></div>${stBadge(tone,txt)}
        ${op==='RETRY'?stAct('仅重试此条','secondary','DIRECT_API → viral.retry_publish'):''}
        ${op==='RECONCILE'?stAct('核实状态','secondary','DIRECT_API → viral.reconcile_publish'):''}
      </div>`).join('')}</div>`
      return stFrame(c,stBadge(st==='all_done'?'green':'amber',st==='all_done'?'全部发布完成':st==='need_human'?'需本机验证':'部分待处理'),body,stAct('查看效果与 ROI','secondary push','INSPECT_NAV → /viral'))
    }

    // 38 wecom_daily_brief
    case 'wecom_daily_brief':{
      const clear=st==='clear'
      const body=cxStack(gxStats([['AI 接待','26 个会话'],['待人工接管',clear?'0 个会话':'3 个会话'],['今日新增线索','8 条']]),
        clear?'<p class="muted">当前所有企微咨询均已妥善回复，无待接管会话。</p>':'<ul class="st-simple-list"><li><b>陈女士（门店名片）：</b>发来漂染后照片，询问能否烫轻盈卷。</li><li><b>张女士（短视频私信）：</b>咨询周六下午 3 点预约空位。</li></ul>')
      return stFrame(c,stBadge(clear?'green':'amber',clear?'全部已处理':'3 位待接管'),body,stAct('打开私域中心','primary push','INSPECT_NAV → /scrm'))
    }

    // 39 wecom_code_confirm（收敛态支持复制入口链接 + EXPIRED）
    case 'wecom_code_confirm':{
      if(st==='converged')return stConverged('已创建企微预约入口 · 华阳店发质评估预约','顾客可从门店名片页直接进入微信客服',stAct('复制入口链接','secondary','LOCAL_UI:copy → 已复制客服入口链接'))
      if(st==='expired')return stConverged('创建确认已过期（EXPIRED）','未创建新入口，如需创建请重新发起','',true)
      const body=cxStack(cxFacts([['入口名称','华阳店发质评估预约'],['所属门店','飞扬美发（总店）'],['来源渠道','门店名片页'],['接待员工','前台小林']]),st==='no_perm'?stNoPerm():'')
      return stFrame(c,stBadge('blue','L2 需确认'),body,st==='no_perm'?'':stAct('取消','secondary','HITL_DECISION → REJECTED')+btn('exState:1','确认创建入口','primary push'))
    }

    // 40 wecom_ops_confirm（新增关键词 + 交回 AI 托管 + EXPIRED）
    case 'wecom_ops_confirm':{
      if(st==='converged')return stConverged('企微接待规则已生效','后续命中条件将自动触发对应流转')
      if(st==='expired')return stConverged('规则确认已过期（EXPIRED）','原接待规则保持不变','',true)
      const ret=st==='return_ai'
      const body=cxStack(ret?cxFacts([['操作类型','交回 AI 托管'],['涉及会话','陈女士 · 烫发咨询'],['托管策略','恢复自动接待，仍保留敏感词转人工']]):cxFacts([['触发关键词','头皮刺痛'],['动作','停止 AI 自动回复并通知员工接手']]),st==='no_perm'?stNoPerm():'')
      return stFrame(c,stBadge('blue','L2 需确认'),body,st==='no_perm'?'':stAct('取消','secondary','HITL_DECISION → REJECTED')+btn('exState:4',ret?'确认交回 AI 托管':'确认添加规则','primary push'))
    }

    // 41 wecom_wakeup_confirm（完整 3 按钮 + 空人群 + 收敛查看详情）
    case 'wecom_wakeup_confirm':{
      if(st==='converged')return stConverged('沉睡老客唤醒任务已批准下发','已推送至 2 位员工企微待办，由员工确认发送',stAct('查看详情','secondary','INSPECT_NAV → wecom_wakeup_detail'))
      if(st==='expired')return stConverged('唤醒任务审批已过期（EXPIRED）','未下发任何回访任务','',true)
      if(st==='empty')return stFrame(c,stBadge('neutral','无可唤醒人群'),'<p class="muted">符合条件的 38 位老客均已排除（近 7 天已联系或已预约），本次无可下发人数。</p>')
      const body=cxStack(gxStats([['可回访','32 人'],['自动跳过','6 人'],['发送后月配额','剩余 4 次']]),`<div class="gx-letter">好久不见！上次烫的卷度最近还好打理吗？如果发尾有些干，可以发张照片给我，我帮你看看。</div>`)
      return stFrame(c,stBadge('blue','待批准'),body,stAct('查看明细','sub','INSPECT_NAV → wecom_wakeup_detail')+stAct('取消','secondary','HITL_DECISION → REJECTED')+btn('exState:3','批准并下发','primary push'))
    }

    // 42 wecom_moments_confirm（完整 3 按钮 + 收敛查看详情）
    case 'wecom_moments_confirm':{
      if(st==='converged')return stConverged('朋友圈发布任务已批准下发','排期：12 月 25 日周五晚间 · 小林、阿岚',stAct('查看详情','secondary','INSPECT_NAV → wecom_moments_detail'))
      if(st==='expired')return stConverged('朋友圈审批已过期（EXPIRED）','未下发朋友圈任务','',true)
      const body=cxStack(cxFacts([['排期','12 月 25 日 · 周五晚间'],['执行员工','小林、阿岚（2 位）'],['配图','3 张门店实拍 · 合规通过']]),`<div class="gx-letter">同一位顾客、同一角度，洗完头先逆着分缝吹，等发根冷却再拨回来，看看蓬松度变化。</div>`,st==='no_perm'?stNoPerm():'')
      return stFrame(c,stBadge('blue','待批准'),body,st==='no_perm'?'':stAct('查看与微调','sub','INSPECT_NAV → wecom_moments_detail')+stAct('取消','secondary','HITL_DECISION → REJECTED')+btn('exState:3','批准并下发','primary push'))
    }

    // 43 wecom_feedback_digest（去臆想 7 天柱状图，补来源区分 + APPLIED / IGNORED 终态）
    case 'wecom_feedback_digest':{
      if(st==='applied')return stConverged('已反哺写入企业知识库（FEEDBACK_APPLIED）','「烫发需要预留多久？」已同步至门店问答库')
      if(st==='ignored')return stConverged('已忽略该条反馈建议（IGNORED）','后续不再重复提醒该问题','',true)
      const body=cxStack(gxMeta('来源：客服盲区（KF_BLIND_SPOT）','近 7 天出现 12 次'),`<div class="gx-letter"><b>未答高频问题：烫发需要预留多久？</b><p>建议补充答复：烫发用时会随发长、发量和发质变化，通常预留 2.5–3.5 小时，到店先做发质评估。</p></div>`)
      return stFrame(c,stBadge('amber','待沉淀'),body,btn('exState:2','忽略','secondary')+btn('exState:1','一键反哺知识库','primary push'))
    }

    // 44 wecom_group_code_confirm（收敛态补「查看活码海报」）
    case 'wecom_group_code_confirm':{
      if(st==='converged')return stConverged('客户群活码已创建 · 护理交流群','满员自动建群已开启',stAct('查看活码海报','secondary','INSPECT_NAV → wecom_group_code_poster'))
      const body=cxStack(cxFacts([['归属门店','飞扬美发（总店）'],['投放位置','前台桌牌'],['关联群聊','护理交流一群、二群（满员自动建新群）']]),st==='no_perm'?stNoPerm():'')
      return stFrame(c,stBadge('blue','L2 需确认'),body,st==='no_perm'?'':stAct('取消','secondary','HITL_DECISION → REJECTED')+btn('exState:1','确认创建活码','primary push'))
    }

    // 45 wecom_group_broadcast_confirm（行内可编辑正文 + 附件预览 + 收敛查看发送回执）
    case 'wecom_group_broadcast_confirm':{
      if(st==='converged')return stConverged('客户群群发已下发给群主确认','3 个客户群 · 2 位群主',stAct('查看发送回执','secondary','INSPECT_NAV → /scrm'))
      const body=cxStack(
        gxStats([['目标群聊','3 个（2 位群主）'],['自动跳过','今日已联系 2 个'],['发送后月配额','剩余 5 次']]),
        `<div class="st-form"><label class="stack">群发正文（支持行内直接编辑）<textarea rows="3">周末好！最近天气干燥，洗完头把发尾轻轻按干再涂护发精油。想了解适合哪种护理，可私信前台小林。</textarea></label></div>`,
        `<div class="row">${gxCheck('合规通过')}${stAct('预览附件（1 张）','link push','INSPECT_NAV → media_preview')}</div>`,
        st==='no_perm'?stNoPerm():''
      )
      return stFrame(c,stBadge('blue','待群发审批'),body,st==='no_perm'?'':stAct('取消群发','secondary','HITL_DECISION → REJECTED')+btn('exState:1','下发给群主确认','primary push'))
    }

    // 46 comment_lead_radar（意向分组 Tab + 单条话术编辑/防吞评复检/桌面预填风险弹窗/标记已回复/忽略 + 额度/演练/零意向）
    case 'comment_lead_radar':{
      if(st==='zero')return stFrame(c,stBadge('neutral','零意向 · ZERO_INTENT'),'<p class="muted">已只读扫描 128 条评论，暂未发现明确到店/询价意向评论。</p>',stAct('优化下期引导话术','primary push','AGENT_CONTINUE'))
      if(st==='quota')return stFrame(c,stBadge('amber','额度锁定 · QUOTA_BLOCKED'),stCallout('warn','发现 5 条高意向评论，当前套餐展示额度已用完','升级套餐即可解锁全部评论者线索与防吞评话术预填。'),stAct('升级套餐解锁','primary push','INSPECT_NAV → /settings/billing'))
      const drill=st==='drill'
      const body=cxStack(
        drill?stCallout('info','当前为演练示例模式（DEMO_DRILL）','绑定桌面端后即可扫描自家视频评论区真实线索。'):'',
        `<div class="seg-filters" style="max-width:300px"><button class="seg-btn" aria-selected="true">全部 3</button><button class="seg-btn" aria-selected="false">高意向 2</button><button class="seg-btn" aria-selected="false">已忽略 0</button></div>`,
        `<div class="st-intel-list">
          <div class="st-intel-row"><div><b>小林 · 同城高意向</b><small>「齐肩发做这种卷大概多少钱？」</small></div>
            <input class="st-input" value="姐妹发长到锁骨的话，到店先免费做发质评估再定方案，周末有空位～">
            <div class="row st-del-ops">${stAct('防吞评复检','sub','DIRECT_API → comment_mining.recheck_reply')}${stAct('桌面预填回复','secondary','INSPECT_NAV → comment_prefill_risk_confirm')}${stAct('标记已回复','link','DIRECT_API → comment_mining.mark_replied')}${stAct('忽略','link','DIRECT_API → comment_mining.ignore_item')}</div></div>
        </div>`
      )
      return stFrame(c,stBadge(drill?'blue':'green',drill?'演练模式':'只读扫描 · 3 条意向'),body,stAct('去线索池查看','sub','INSPECT_NAV → /crm?viewFilter=SOCIAL_COMMENT')+stAct('优化下期引导话术','secondary','AGENT_CONTINUE')+stAct('全部加入线索池','primary push','DIRECT_API → comment_mining.ingest_lead'))
    }

    // 47 map_lead_radar（筛选 Tab + 单店摸底公域号/复制破冰话术 + 批量入池 + 扫街路线 + 额度/空态）
    case 'map_lead_radar':{
      if(st==='empty')return stFrame(c,stBadge('neutral','暂无匹配商户'),'<p class="muted">当前 3 公里内暂未筛出符合条件的新增异业合作商户。</p>')
      if(st==='quota')return stFrame(c,stBadge('amber','本月找客额度已满'),stCallout('warn','还可解锁周边 14 家高匹配合作商户','升级套餐可扩大单月地图找客与批量入池配额。'),stAct('查看升级方案','primary push','INSPECT_NAV → /settings/billing'))
      if(st==='imported')return stConverged('已将 3 家合作商户批量加入线索池','花屿花艺、拾光摄影、白露礼服 · 尚未外呼',stAct('前往线索池跟进','primary','INSPECT_NAV → /crm?viewFilter=MAP_PROSPECT'))
      const body=cxStack(
        `<div class="seg-filters" style="max-width:280px"><button class="seg-btn" aria-selected="true">全部 3</button><button class="seg-btn" aria-selected="false">1 公里内 2</button><button class="seg-btn" aria-selected="false">未联系 3</button></div>`,
        `<div class="st-intel-list">
          <div class="st-intel-row"><div><b>花屿花艺 · 步行 5 分钟（380m）</b><small>异业联名：节日花束与造型互推</small></div>
            <div class="row st-del-ops">${stAct('摸底公域号','sub','AGENT_CONTINUE')}${stAct('复制破冰话术','link','LOCAL_UI:copy')}</div></div>
          <div class="st-intel-row"><div><b>拾光摄影 · 步行 11 分钟（820m）</b><small>异业联名：形象照与妆发合作</small></div>
            <div class="row st-del-ops">${stAct('摸底公域号','sub','AGENT_CONTINUE')}${stAct('复制破冰话术','link','LOCAL_UI:copy')}</div></div>
        </div>`
      )
      return stFrame(c,stBadge('blue','3 公里内 · 3 家'),body,btn('exSecondary','查看扫街路线（3 家）','secondary')+btn('exState:1','加入线索池（3）','primary push'))
    }

    // 48 map_poi_competitor_radar（4 平台 4 态核验 + 写进 GEO 名片 + 桌面端设置）
    case 'map_poi_competitor_radar':{
      if(st==='offline')return stFrame(c,stBadge('amber','需桌面端采集'),stCallout('warn','暂未绑定桌面端，无法核验点评与地图实时差评','前往桌面端设置完成绑定即可开启自动体检。'),stAct('前往桌面端设置','primary push','INSPECT_NAV → /settings/desktop'))
      const body=cxStack(
        `<div class="st-syn-list">
          <div class="st-syn-row"><b class="fill">高德地图</b>${stBadge('amber','有偏差 · MISMATCH')}<small>营业时间少 1 小时</small></div>
          <div class="st-syn-row"><b class="fill">百度地图</b>${stBadge('green','一致 · CONSISTENT')}<small>信息完整</small></div>
          <div class="st-syn-row"><b class="fill">腾讯地图</b>${stBadge('neutral','待核验 · PENDING')}<small>排队校验中</small></div>
          <div class="st-syn-row"><b class="fill">大众点评</b>${stBadge('danger','未收录 · NOT_FOUND')}<small>建议补充门店页</small></div>
        </div>`,
        gxStats([['周边 3 公里竞品','8 家'],['高频痛点','等位久 / 价格不透明'],['建议切入','预约免等位 + 明码标价']])
      )
      return stFrame(c,stBadge('blue','核验完成'),body,stAct('写进我家 GEO 名片','sub','INSPECT_NAV → /geo')+stAct('开启每月巡检','secondary','AGENT_CONTINUE')+stAct('按痛点拍条追爆视频','primary push','AGENT_CONTINUE'))
    }
    default:return ''
  }
}
commands.stNotify=(el,msg)=>notify(decodeURIComponent(msg||'操作已预览'))
