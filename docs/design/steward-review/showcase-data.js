// 100% 对齐 packages/shared/src/a2ui-catalog.ts（48 业务卡 + 16 基础原语 = 64 项）
// 每张业务卡均标注真实注册的 5 类动作权限（kinds）与真实业务状态机（states），移除虚构的全局断线态
const exBusiness=[
  {id:'step_rail',group:'任务与协作',name:'任务进度',glyph:'ListChecks',fresh:false,
   kinds:['LOCAL_UI'],states:[['running','进行中'],['done','全部完成'],['error','步骤阻断'],['skeleton','骨架屏']],
   question:'帮我核对门店资料，哪些地方还对不上？',title:'门店资料核查',subtitle:'正在比对门店档案和价目表中的营业时间。',
   rows:[['读取门店档案','已完成'],['查阅价目表','已完成'],['核对营业时间','进行中']]},

  {id:'hitl_approval',group:'审批与权限',name:'人工审批',glyph:'ShieldCheck',fresh:false,
   kinds:['HITL_DECISION','INSPECT_NAV','LOCAL_UI'],
   states:[['preview','待确认(L2)'],['editing','行内微调'],['rejecting','填写驳回'],['compliance_err','改稿合规拦截'],['offline','桌面离线'],['no_perm','无权审批'],['l3','L3 强审批'],['converged','已批准收敛'],['skeleton','骨架屏']],
   question:'把春季预约通知发到门店主页，先给我看看。',title:'确认发布春季预约通知',subtitle:'确认后将使用门店账号公开发布，对所有访客可见。',
   detail:'春季预约现已开放，建议提前一天与发型师确认到店时间。'},

  {id:'compliance_rewrite',group:'审批与权限',name:'合规改写',glyph:'ShieldAlert',fresh:false,
   kinds:['DIRECT_API','LOCAL_UI','AGENT_CONTINUE'],
   states:[['blocked','多字段拦截(BLOCK/WARN)'],['pass','全部通过(PASS)'],['error','复检异常'],['skeleton','骨架屏']],
   question:'这段烫发宣传文案有什么风险？',title:'多字段合规审查与改写',subtitle:'发现 1 处拦截项与 1 处建议优化项，合规字段已默认折叠。'},

  {id:'credit_insufficient',group:'审批与权限',name:'积分不足',glyph:'CircleDollarSign',fresh:false,
   kinds:['INSPECT_NAV'],states:[['deficit','缺口明确'],['unknown','所需未知降级'],['skeleton','骨架屏']],
   question:'给我生成一张春季活动封面。',title:'可用积分不足',subtitle:'本次封面生成尚未开始，补足积分后可继续。'},

  {id:'temp_hire_confirm',group:'审批与权限',name:'临时协作',glyph:'UserRoundPlus',fresh:false,
   kinds:['HITL_DECISION','INSPECT_NAV'],
   states:[['pending','待确认雇佣'],['no_perm','无权审批'],['converged','已确认收敛'],['skeleton','骨架屏']],
   question:'这次临时请一位设计专员帮忙做封面。',title:'临时雇佣 · 设计专员',subtitle:'仅本次会话有效，任务结束后常驻团队不变。'},

  {id:'lead_handoff',group:'任务与协作',name:'线索交接',glyph:'UsersRound',fresh:false,
   kinds:['INSPECT_NAV','DIRECT_API','LOCAL_UI'],
   states:[['dispatched','已派发(DISPATCHED)'],['accepted','已接收(ACCEPTED)'],['degraded','降级可重派(DEGRADED)'],['completed','已完成(COMPLETED)'],['skeleton','骨架屏']],
   question:'把刚咨询烫发的顾客转给私域销售专员跟进。',title:'跨员工线索交接',subtitle:'获客官已识别细软发烫发意向，交接至私域销售专员跟进并入 CRM。'},

  {id:'content_preview',group:'经营与内容',name:'图文预览',glyph:'BookOpenText',fresh:false,
   kinds:['LOCAL_UI'],states:[['pass','合规通过(PASS)'],['warn','建议优化(WARN)'],['block','存在拦截(BLOCK)'],['skeleton','骨架屏']],
   question:'给细软发顾客写一篇春日发型笔记。',title:'春日细软发自然蓬松指南',subtitle:'纯文本成稿预览，支持一键复制全文。',
   detail:'细软发如何保持自然蓬松？\n洗发后先逆向吹干发根，再用圆梳轻带发尾。造型前先做发质评估，根据发根支撑力选择卷度。'},

  {id:'connector_auth',group:'审批与权限',name:'MCP 连接器授权',glyph:'FileText',fresh:false,
   kinds:['DIRECT_API','INSPECT_NAV','LOCAL_UI','AGENT_CONTINUE'],
   states:[['pending','授权请求(9 场景)'],['waiting','等待回调'],['readonly','只读回放'],['skeleton','骨架屏']],
   question:'从协作文档里找出本周例会纪要，整理待办。',title:'连接协作文档',subtitle:''},

  {id:'manual_reconcile',group:'任务与协作',name:'执行结果核实',glyph:'FileCheck2',fresh:false,
   kinds:['DIRECT_API','LOCAL_UI'],
   states:[['pending','待人工核实'],['no_perm_self','仅发起人可核实'],['no_perm_mgr','仅店长/老板可核实'],['confirmed','已确认生效'],['expired','已超时自动放弃'],['skeleton','骨架屏']],
   question:'刚才发布的文章成功了吗？别重复发。',title:'核对知乎文章发布结果',subtitle:'平台未返回最终回执，请先在目标账号核对，避免重复发布。'},

  {id:'delegation_task_graph',group:'任务与协作',name:'分工协作图',glyph:'Workflow',fresh:false,
   kinds:['LOCAL_UI','INSPECT_NAV','DIRECT_API','AGENT_CONTINUE'],
   states:[['running','多员工协同(6 态)'],['failed','单步失败可重试'],['async','异步委派(完成后通知)'],['skeleton','骨架屏']],
   question:'把春季获客的文案和素材分头准备起来。',title:'多员工协同任务进度',subtitle:'内容专员与设计专员并行准备，每步可单独查看结果或重试。'},

  {id:'handoff_receipt',group:'任务与协作',name:'交接回执',glyph:'ArrowRightToLine',fresh:false,
   kinds:['INSPECT_NAV','LOCAL_UI'],
   states:[['accepted','已接收'],['created','已创建'],['pending_gate','等待放行'],['dispatched','已派发'],['degraded','转人工'],['rejected','已拒绝'],['failed','交接失败'],['completed','已完成'],['expired','已过期'],['cancelled','已取消'],['skeleton','骨架屏']],
   question:'名片优化已经交给谁了？',title:'跨会话交接回执',subtitle:'经营总管家 → 搜索获客专员 · 第 1 / 5 跳。'},

  {id:'plan_board',group:'任务与协作',name:'执行计划',glyph:'ListOrdered',fresh:false,
   kinds:['LOCAL_UI','AGENT_CONTINUE','INSPECT_NAV'],
   states:[['running','进行中(聚焦下一步)'],['failed','单步失败(重试/跳过)'],['readonly','无权操作只读'],['converged','全部完成收敛'],['skeleton','骨架屏']],
   question:'帮飞扬美发做一轮搜索获客推广。',title:'搜索获客推广计划',subtitle:'已完成 1 / 4 步，当前聚焦第 2 步。'},

  {id:'kb_ingest_summary',group:'知识与来源',name:'入库进度',glyph:'FolderOpen',fresh:false,
   kinds:['AGENT_CONTINUE','INSPECT_NAV'],
   states:[['processing','解析中(PROCESSING)'],['ingested_doc','文档已入库(INGESTED)'],['ingested_qa','问答已入库(QA)'],['skeleton','骨架屏']],
   question:'把刚上传的三份门店资料整理进知识库。',title:'知识库入库回执',subtitle:'已提交至「门店服务与价目库」。'},

  {id:'kb_chunk_edit_confirm',group:'知识与来源',name:'知识修订',glyph:'FilePenLine',fresh:false,
   kinds:['LOCAL_UI','HITL_DECISION'],
   states:[['pending','待确认(L2 Diff)'],['editing','原位微调内容'],['no_perm','无权审批'],['converged','已更新收敛'],['skeleton','骨架屏']],
   question:'把预约须知改成周末烫染要提前一天预约。',title:'知识切片修订确认',subtitle:'仅替换预约时间段落，确认后自动重算向量并生效。'},

  {id:'kb_citations',group:'知识与来源',name:'知识引用',glyph:'BookOpen',fresh:false,
   kinds:['INSPECT_NAV','LOCAL_UI'],
   states:[['cited','已引用(CITED)'],['not_searched','未检索(NOT_SEARCHED)'],['zero_hit','零命中(ZERO_HIT)'],['hit_unused','命中未采用(HIT_UNUSED)'],['error','检索故障(SEARCH_ERROR)'],['skeleton','骨架屏']],
   question:'你说要预留 15 分钟，有什么依据？',title:'企业知识引用',subtitle:'独立折叠胶囊卡本体，明确区分 5 种检索状态与无权片段降级。'},

  {id:'deep_link_nav',group:'经营与内容',name:'功能导航',glyph:'Compass',fresh:false,
   kinds:['INSPECT_NAV'],states:[['default','站内白名单直达'],['skeleton','骨架屏']],
   question:'我在哪里审批新同事的加入申请？',title:'团队管理 · 加入申请',subtitle:'在团队管理页核对新同事的加入申请与角色分配。'},

  {id:'system_op_confirm',group:'审批与权限',name:'系统操作确认',glyph:'Mail',fresh:false,
   kinds:['HITL_DECISION','LOCAL_UI','INSPECT_NAV','DIRECT_API'],
   states:[['l2','L2 变更对比确认'],['l3','L3 危险强审批'],['receipt','回执(复制链接+短信降级)'],['receipt_collapsed','跨轮自动折叠回执'],['no_perm','无权审批'],['skeleton','骨架屏']],
   question:'邀请一个新同事负责总店运营。',title:'系统写操作分级确认',subtitle:'支持 L2 变更 Diff、L3 危险操作红标及执行完成回执模式。'},

  {id:'business_profile_update',group:'经营与内容',name:'门店资料变更',glyph:'Store',fresh:false,
   kinds:['HITL_DECISION','LOCAL_UI'],
   states:[['pending','多维勾选+作用域切换'],['editing','行内微调字段'],['no_perm','无权审批'],['converged','已更新收敛'],['skeleton','骨架屏']],
   question:'以后早上 9 点开门，晚上 9 点打烊，顺便把主营特色补全。',title:'经营画像更新确认',subtitle:'支持逐项勾选、行内微调与多店作用域切换。'},

  {id:'personal_memory_notice',group:'经营与内容',name:'偏好记忆',glyph:'Sparkles',fresh:false,
   kinds:['DIRECT_API','INSPECT_NAV'],
   states:[['active','单行轻提示条'],['undone','已撤销收敛(UNDONE)'],['error','撤销失败']],
   question:'以后帮我写回访话术，语气自然一点，别加表情。',title:'个人偏好 L1 静默记住',subtitle:'紧凑单行轻提示条，支持一键撤销或进入记忆管理。'},

  {id:'routine_config_confirm',group:'经营与内容',name:'定时托管',glyph:'CalendarClock',fresh:false,
   kinds:['HITL_DECISION'],
   states:[['create','新建托管(含静默顺延)'],['update','修改托管(UPDATE)'],['delete','删除托管(DELETE 红钮)'],['no_perm','无权审批'],['converged','已启用收敛'],['skeleton','骨架屏']],
   question:'每个营业日早上八点半，把当天的预约整理给我。',title:'主动托管配置确认',subtitle:'请核对晨报的执行时间和接收范围。'},

  {id:'proactive_brief',group:'经营与内容',name:'主动简报',glyph:'SunMedium',fresh:false,
   kinds:['LOCAL_UI','INSPECT_NAV','DIRECT_API'],
   states:[['digest','晨间简报(MORNING_DIGEST)'],['alert','阈值预警(THRESHOLD_ALERT)'],['credit_skip','积分不足跳过'],['auto_paused','自动暂停(可恢复)'],['perm_paused','权限变更暂停'],['skeleton','骨架屏']],
   question:'今天店里有哪些事情要优先处理？',title:'今日经营简报',subtitle:'6 种播报类型，支持围绕简报深聊（draft_chat）与暂停/恢复任务。'},

  {id:'web_sources',group:'知识与来源',name:'联网引用',glyph:'Globe',fresh:false,
   kinds:['LOCAL_UI'],
   states:[['cited','已引用(CITED)'],['zero_hit','零命中(ZERO_HIT)'],['error','搜索故障(SEARCH_ERROR)'],['skeleton','骨架屏']],
   question:'2026 年中秋节放几天？',title:'联网来源引用',subtitle:'独立折叠胶囊卡本体，展示安全外链、来源站名、摘要与复制链接。'},

  {id:'media_generation',group:'素材与桌面',name:'画面生成',glyph:'Images',fresh:false,
   kinds:['HITL_DECISION','DIRECT_API','INSPECT_NAV','AGENT_CONTINUE'],
   states:[['confirm','待确认(无臆想参考图)'],['generating','生成中(可取消)'],['completed_img','已完成·图片(4动作)'],['completed_vid','已完成·视频/语音'],['failed','生成失败(未扣积分)'],['cancelled','已取消收敛'],['skeleton','骨架屏']],
   question:'给春季轻盈卷做一张竖版封面。',title:'AI 媒资生成',subtitle:'覆盖图片 / 视频 / 语音 3 种媒资与完整 5 态生命周期。'},

  {id:'asset_picker_card',group:'素材与桌面',name:'素材选择',glyph:'Image',fresh:false,
   kinds:['LOCAL_UI','INSPECT_NAV','AGENT_CONTINUE'],
   states:[['default','多模态网格(默认0选)'],['selected','已选 2 项继续'],['skeleton','骨架屏']],
   question:'从素材库挑两张能看出发型变化的照片。',title:'从素材库选择素材',subtitle:'支持图片 / 视频 / 音频，展示规格、历史线索数与单条合规灯。'},

  {id:'asset_understand_card',group:'素材与桌面',name:'素材理解',glyph:'ScanLine',fresh:false,
   kinds:['DIRECT_API','INSPECT_NAV'],
   states:[['stored','仅入库(STORED_ONLY)'],['queued','排队/处理中'],['ready','理解完成(READY)'],['failed','理解失败(可重试)'],['blocked','合规拦截(BLOCKED)'],['skeleton','骨架屏']],
   question:'看看这张照片适合突出什么特点。',title:'轻盈卷 · 发尾弧度特写',subtitle:'极简文本状态卡（无臆想缩略图），覆盖 5 种理解态与 4 种合规灯。'},

  {id:'desktop_execution',group:'素材与桌面',name:'桌面执行',glyph:'Monitor',fresh:false,
   kinds:['HITL_DECISION','DIRECT_API','INSPECT_NAV','AGENT_CONTINUE'],
   states:[['confirm','待确认(存草稿/发布)'],['offline','桌面离线阻断'],['queued_offline','离线排队待领'],['running','执行中(可中止)'],['need_human','需本机扫码验证'],['completed','已完成(含存证截屏)'],['collapsed','完成后单行折叠'],['failed','执行失败'],['skeleton','骨架屏']],
   question:'把文章存进门店电脑的草稿箱，先不发布。',title:'将「细软发怎么烫」存入知乎草稿箱',subtitle:'完整 7 态生命周期 + 离线阻断重检与全页存证截屏。'},

  {id:'desktop_asset_sync_card',group:'素材与桌面',name:'本地素材同步',glyph:'FolderOpen',fresh:true,
   kinds:['LOCAL_UI','DIRECT_API','INSPECT_NAV','AGENT_CONTINUE'],
   states:[['syncing','同步中(SYNCING)'],['completed','同步完成(COMPLETED)'],['partial','部分拦截(PARTIAL_BLOCKED)'],['offline','离线指引(OFFLINE_GUIDANCE)'],['failed','同步失败(FAILED)'],['skeleton','骨架屏']],
   question:'把前台电脑「春季实拍」文件夹的新照片同步到素材库。',title:'本地素材文件夹同步',subtitle:'Feature 922 新增第 48 张卡，完整覆盖 5 态与合规预览资产。'},

  {id:'public_content_intel_card',group:'内容与追爆',name:'公域爆款情报',glyph:'Radio',fresh:true,
   kinds:['LOCAL_UI','INSPECT_NAV','AGENT_CONTINUE'],
   states:[['verified','桌面实采(逐条4动作)'],['degraded','降级公网检索'],['unavailable','不可用(去绑桌面端)'],['empty','空结果态'],['skeleton','骨架屏']],
   question:'找几条最近热门的细软发烫发作品。',title:'「细软发烫发」公域爆款情报',subtitle:'无臆想封面图，每条作品行内自带「深挖 / 挖评论线索 / 一键追爆 / 盯博主」。'},

  {id:'content_inspect_card',group:'内容与追爆',name:'作品深挖',glyph:'Scan',fresh:true,
   kinds:['LOCAL_UI','INSPECT_NAV','AGENT_CONTINUE'],
   states:[['ready','深挖完成(READY)'],['unavailable','不可用(UNAVAILABLE)'],['skeleton','骨架屏']],
   question:'看看发根吹整这条视频为什么受欢迎。',title:'「发根一吹就塌」作品深挖',subtitle:'4 维互动指标、钩子与结构拆解、评论痛点，支持复制原文与加入对标监控。'},

  {id:'geo_realtime_probe_card',group:'搜索获客',name:'AI 搜店实测',glyph:'Search',fresh:true,
   kinds:['LOCAL_UI','INSPECT_NAV','AGENT_CONTINUE'],
   states:[['verified','实测完成(含引用域名与存证)'],['partial_fail','单引擎失败(FAILED)'],['offline','桌面端离线(云端快检)'],['quota','额度超限(QUOTA_EXCEEDED)'],['skeleton','骨架屏']],
   question:'顾客搜索华阳烫发，能找到我们吗？',title:'AI 搜店实测 · 华阳烫发',subtitle:'头部全引擎总览徽章 + 引擎 Tab + 引用信源域名 + 查看存证截屏。'},

  {id:'geo_diagnosis_card',group:'搜索获客',name:'曝光诊断',glyph:'ChartSpline',fresh:false,
   kinds:['INSPECT_NAV','AGENT_CONTINUE'],
   states:[['default','存在失分词(含竞品与存证)'],['upgrade','受限套餐升级提示'],['all_hit','全部命中正面态'],['no_valid','暂缺有效结果(validCount=0)'],['skeleton','骨架屏']],
   question:'帮我分析店铺在哪些问题上容易被推荐。',title:'GEO 曝光首诊报告',subtitle:'无臆想圆环图；展示总提及率、失分词头部竞品、逐词存证与托管名片预览。'},

  {id:'geo_anchor_sync_card',group:'搜索获客',name:'名片同步',glyph:'Store',fresh:false,
   kinds:['INSPECT_NAV','HITL_DECISION'],
   states:[['pending','待上线同步(3按钮)'],['compliance_fail','合规待修订(禁确认)'],['no_perm','无权审批'],['expired','审批已过期(EXPIRED)'],['converged','已上线收敛'],['skeleton','骨架屏']],
   question:'同步最新店址和营业时间，先给我核对。',title:'门店公开名片同步确认',subtitle:'展示真实公开链接 publicUrl 与字段 Diff，含「预览名片页 / 暂不更新 / 确认上线同步」。'},

  {id:'geo_publish_approval_card',group:'搜索获客',name:'内容发布审批',glyph:'ShieldCheck',fresh:false,
   kinds:['LOCAL_UI','HITL_DECISION','DIRECT_API','AGENT_CONTINUE'],
   states:[['zhihu','知乎待审批(含原位微调)'],['wechat_mp','公众号(群发配额+仅存草稿)'],['manual_pack','手动复制包(外链回填)'],['need_human','需扫码验证(刷新二维码)'],['failed','发布失败(可重试)'],['converged','已发布收敛'],['skeleton','骨架屏']],
   question:'把细软发的搜索问答写好，我确认后再发。',title:'细软发怎么烫出自然的蓬松感？',subtitle:'支持 4 类渠道差异化流程、咨询暗号与卡内原位微调。'},

  {id:'geo_multi_syndicate',group:'搜索获客',name:'多渠道分发',glyph:'Send',fresh:false,
   kinds:['LOCAL_UI','INSPECT_NAV','HITL_DECISION','DIRECT_API'],
   states:[['default','多渠道独立配置+错峰延迟'],['alerts','日限额/合规拦截/失败通道'],['draft_only','仅存草稿降级(无正式发布权)'],['converged','已排队收敛'],['skeleton','骨架屏']],
   question:'把烫发指南改成适合三个平台的版本。',title:'多渠道一稿多态分发矩阵',subtitle:'支持逐渠道勾选、派发方式切换、精修弹窗、离线排队与错峰排期延迟。'},

  {id:'viral_deconstruct_card',group:'内容与追爆',name:'爆款拆解',glyph:'Scissors',fresh:false,
   kinds:['INSPECT_NAV','AGENT_CONTINUE'],
   states:[['default','拆解要点(纯文本无臆想图)'],['generated','已生成收敛(GENERATED)'],['skeleton','骨架屏']],
   question:'拆解一下这条视频的开头和节奏。',title:'「一吹就塌」爆款基因拆解',subtitle:'来源 / 钩子类型 / 推荐形式标签 + 拆解要点列表（无臆想分镜缩略图）。'},

  {id:'viral_draft_card',group:'内容与追爆',name:'分镜与草稿',glyph:'FileVideo',fresh:false,
   kinds:['INSPECT_NAV','HITL_DECISION','AGENT_CONTINUE'],
   states:[['approval','待审批(3按钮)'],['no_approval','草稿未送审(确认发布或送审)'],['risk','合规警告+跨平台差异不足'],['no_perm','无权审批'],['converged','已批准收敛'],['skeleton','骨架屏']],
   question:'给门店做一版 30 秒的发根吹整教程。',title:'30 秒，教你把发根吹蓬松',subtitle:'分镜缩略图（纯图）+ 合规与跨平台差异检查 + 退回修改 / 审批派发。'},

  {id:'viral_publish_card',group:'内容与追爆',name:'发布进度',glyph:'RadioTower',fresh:false,
   kinds:['DIRECT_API','INSPECT_NAV'],
   states:[['mixed','部分失败+待核实(行内动作)'],['need_human','需本机验证(NEED_HUMAN)'],['all_done','全部发布完成'],['skeleton','骨架屏']],
   question:'三个平台的教程都发出去了吗？',title:'矩阵发布进度与回执',subtitle:'失败项行内「仅重试此条」、待核实项行内「核实状态」，底栏「查看效果与 ROI」。'},

  {id:'wecom_daily_brief',group:'私域经营',name:'私域日报',glyph:'MessagesSquare',fresh:false,
   kinds:['INSPECT_NAV'],states:[['default','待接管明细'],['clear','零待接管正常态'],['skeleton','骨架屏']],
   question:'今天有多少客户等着人工回复？',title:'企微私域经营日报',subtitle:'AI 接待 / 待人工接管 / 新增线索指标 + 渠道分布与待接管清单。'},

  {id:'wecom_code_confirm',group:'私域经营',name:'预约入口',glyph:'Link',fresh:false,
   kinds:['HITL_DECISION','LOCAL_UI'],
   states:[['pending','待确认创建'],['converged','已创建(可复制入口链接)'],['expired','已过期(EXPIRED)'],['no_perm','无权审批'],['skeleton','骨架屏']],
   question:'在门店名片上放一个预约入口。',title:'创建企微客服预约入口',subtitle:'创建收敛后支持一键复制入口链接（LOCAL_UI:copy）。'},

  {id:'wecom_ops_confirm',group:'私域经营',name:'接待规则',glyph:'Settings2',fresh:false,
   kinds:['HITL_DECISION'],
   states:[['keyword','新增转人工关键词'],['return_ai','交回 AI 托管确认'],['expired','已过期'],['no_perm','无权审批'],['converged','已生效收敛'],['skeleton','骨架屏']],
   question:'客户提到头皮刺痛时，立即转人工。',title:'企微接待规则确认',subtitle:'覆盖新增转人工关键词与交回 AI 托管两类操作。'},

  {id:'wecom_wakeup_confirm',group:'私域经营',name:'沉睡客户唤醒',glyph:'Users',fresh:false,
   kinds:['HITL_DECISION','INSPECT_NAV'],
   states:[['pending','待批准(3按钮)'],['empty','无可唤醒人群'],['expired','已过期'],['converged','已批准(查看详情)'],['skeleton','骨架屏']],
   question:'给上月烫发后没回来的老客写一条回访。',title:'沉睡老客唤醒任务确认',subtitle:'底栏完整 3 按钮：查看明细 / 取消 / 批准并下发，收敛后可查看详情。'},

  {id:'wecom_moments_confirm',group:'私域经营',name:'朋友圈发布',glyph:'Image',fresh:false,
   kinds:['HITL_DECISION','INSPECT_NAV'],
   states:[['pending','待批准(3按钮)'],['expired','已过期'],['no_perm','无权审批'],['converged','已批准(查看详情)'],['skeleton','骨架屏']],
   question:'周五发条细软发吹整技巧的朋友圈。',title:'企微朋友圈发布确认',subtitle:'底栏完整 3 按钮：查看与微调 / 取消 / 批准并下发，收敛后可查看详情。'},

  {id:'wecom_feedback_digest',group:'私域经营',name:'反馈沉淀',glyph:'TextQuote',fresh:false,
   kinds:['INSPECT_NAV','DIRECT_API'],
   states:[['pending','待处理(无臆想柱图)'],['applied','已反哺收敛(FEEDBACK_APPLIED)'],['ignored','已忽略收敛(IGNORED)'],['skeleton','骨架屏']],
   question:'整理这周顾客问得最多的问题。',title:'高频未答问题沉淀',subtitle:'区分客服盲区 / 侧边栏问答候选来源，支持一键反哺知识库或忽略。'},

  {id:'wecom_group_code_confirm',group:'私域经营',name:'客户群活码',glyph:'ScanLine',fresh:false,
   kinds:['HITL_DECISION','INSPECT_NAV'],
   states:[['pending','待确认创建'],['converged','已创建(查看活码海报)'],['no_perm','无权审批'],['skeleton','骨架屏']],
   question:'做一个店内扫码加入护理交流群的入口。',title:'创建护理交流群活码',subtitle:'创建收敛后提供「查看活码海报（wecom_group_code_poster）」居中弹窗。'},

  {id:'wecom_group_broadcast_confirm',group:'私域经营',name:'客户群群发',glyph:'Megaphone',fresh:false,
   kinds:['HITL_DECISION','LOCAL_UI'],
   states:[['pending','待群发(支持原位改稿)'],['converged','已批准(查看发送回执)'],['no_perm','无权审批'],['skeleton','骨架屏']],
   question:'把周末护理提醒交给三个群的群主确认。',title:'客户群群发任务确认',subtitle:'支持群发正文行内直接编辑、附件预览与收敛态查看发送回执。'},

  {id:'comment_lead_radar',group:'线索与商圈',name:'评论线索',glyph:'MessageSquarePlus',fresh:true,
   kinds:['LOCAL_UI','INSPECT_NAV','AGENT_CONTINUE','DIRECT_API'],
   states:[['real','真实扫描(意向Tab+单条动作)'],['quota','额度锁定(升级解锁)'],['drill','演练模式(DEMO_DRILL)'],['zero','零意向空态(ZERO_INTENT)'],['skeleton','骨架屏']],
   question:'视频评论里有想来门店的顾客吗？',title:'评论区到店意向雷达',subtitle:'意向分组 Tab + 单条话术编辑、防吞评复检、桌面预填（风险确认弹窗）与入池。'},

  {id:'map_lead_radar',group:'线索与商圈',name:'地图找客',glyph:'Compass',fresh:true,
   kinds:['LOCAL_UI','INSPECT_NAV','DIRECT_API'],
   states:[['default','筛选Tab+单店动作+扫街路线'],['imported','已入池(前往线索池跟进)'],['quota','额度受限(升级方案)'],['empty','空态'],['skeleton','骨架屏']],
   question:'帮我排一条附近异业合作的拜访路线。',title:'华阳 · 周边合作商户雷达',subtitle:'商户筛选 Tab + 单店「摸底公域号 / 复制破冰话术」+ 批量入池与扫街路线弹窗。'},

  {id:'map_poi_competitor_radar',group:'线索与商圈',name:'商圈竞品体检',glyph:'Activity',fresh:true,
   kinds:['LOCAL_UI','INSPECT_NAV','AGENT_CONTINUE'],
   states:[['default','4平台核验(4态齐全)'],['offline','需绑定桌面端采集'],['skeleton','骨架屏']],
   question:'查一下门店地图信息，也看看附近的竞品。',title:'门店 POI 与商圈竞品体检',subtitle:'覆盖一致 / 有偏差 / 未收录 / 待核验 4 态，含「写进我家 GEO 名片」与「开启每月巡检」。'}
]
const exBasicIds=['Column','Row','Card','Divider','Tabs','Text','Heading','Badge','Metric','Table','List','Callout','Button','TextField','Select','Checkbox']
