# 经营总管家 4.5 设计核对记录

顶栏将管家播报与管家设置并列。生成中再次发送默认排队，编辑回填主输入框。已引用的资料在正文标记处查看，缺少标记时保留来源入口。

对照 packages/ui/src/ai/a2ui-business-cards.tsx 和 a2ui-card-glyphs.tsx 检查业务组件标识、允许的动作类型与标题图标。动作列是注册上限，具体操作由服务端下发及用户权限决定。状态列列出设计稿场景，含骨架等界面状态，不代表已在线执行这些业务。

另有 16 种基础原语，由工作台 SSE 回放测试核对集合。

| 业务 | 组件 | 图标 | 允许的动作 | 设计稿状态 |
|---|---|---|---|---|
| 任务进度 | step_rail | ListChecks | LOCAL_UI | 进行中、全部完成、步骤阻断、骨架屏 |
| 人工审批 | hitl_approval | ShieldCheck | HITL_DECISION · INSPECT_NAV · LOCAL_UI | 待确认(L2)、行内微调、填写驳回、改稿合规拦截、桌面离线、无权审批、L3 强审批、已批准收敛、骨架屏 |
| 合规改写 | compliance_rewrite | ShieldAlert | DIRECT_API · LOCAL_UI · AGENT_CONTINUE | 多字段拦截(BLOCK/WARN)、全部通过(PASS)、复检异常、骨架屏 |
| 积分不足 | credit_insufficient | CircleDollarSign | INSPECT_NAV | 缺口明确、所需未知降级、骨架屏 |
| 临时协作 | temp_hire_confirm | UserRoundPlus | HITL_DECISION · INSPECT_NAV | 待确认雇佣、无权审批、已确认收敛、骨架屏 |
| 线索交接 | lead_handoff | UsersRound | INSPECT_NAV · DIRECT_API · LOCAL_UI | 已派发(DISPATCHED)、已接收(ACCEPTED)、降级可重派(DEGRADED)、已完成(COMPLETED)、骨架屏 |
| 图文预览 | content_preview | BookOpenText | LOCAL_UI | 合规通过(PASS)、建议优化(WARN)、存在拦截(BLOCK)、骨架屏 |
| MCP 连接器授权 | connector_auth | FileText | DIRECT_API · INSPECT_NAV · LOCAL_UI · AGENT_CONTINUE | 授权请求(9 场景)、等待回调、只读回放、骨架屏 |
| 执行结果核实 | manual_reconcile | FileCheck2 | DIRECT_API · LOCAL_UI | 待人工核实、仅发起人可核实、仅店长/老板可核实、已确认生效、已超时自动放弃、骨架屏 |
| 分工协作图 | delegation_task_graph | Workflow | LOCAL_UI · INSPECT_NAV · DIRECT_API · AGENT_CONTINUE | 多员工协同(6 态)、单步失败可重试、异步委派(完成后通知)、骨架屏 |
| 交接回执 | handoff_receipt | ArrowRightToLine | INSPECT_NAV · LOCAL_UI | 已接收、已创建、等待放行、已派发、转人工、已拒绝、交接失败、已完成、已过期、已取消、骨架屏 |
| 执行计划 | plan_board | ListOrdered | LOCAL_UI · AGENT_CONTINUE · INSPECT_NAV | 进行中(聚焦下一步)、单步失败(重试/跳过)、无权操作只读、全部完成收敛、骨架屏 |
| 入库进度 | kb_ingest_summary | FolderOpen | AGENT_CONTINUE · INSPECT_NAV | 解析中(PROCESSING)、文档已入库(INGESTED)、问答已入库(QA)、骨架屏 |
| 知识修订 | kb_chunk_edit_confirm | FilePenLine | LOCAL_UI · HITL_DECISION | 待确认(L2 Diff)、原位微调内容、无权审批、已更新收敛、骨架屏 |
| 知识引用 | kb_citations | BookOpen | INSPECT_NAV · LOCAL_UI | 已引用(CITED)、未检索(NOT_SEARCHED)、零命中(ZERO_HIT)、命中未采用(HIT_UNUSED)、检索故障(SEARCH_ERROR)、骨架屏 |
| 功能导航 | deep_link_nav | Compass | INSPECT_NAV | 站内白名单直达、骨架屏 |
| 系统操作确认 | system_op_confirm | Mail | HITL_DECISION · LOCAL_UI · INSPECT_NAV · DIRECT_API | L2 变更对比确认、L3 危险强审批、回执(复制链接+短信降级)、跨轮自动折叠回执、无权审批、骨架屏 |
| 门店资料变更 | business_profile_update | Store | HITL_DECISION · LOCAL_UI | 多维勾选+作用域切换、行内微调字段、无权审批、已更新收敛、骨架屏 |
| 偏好记忆 | personal_memory_notice | Sparkles | DIRECT_API · INSPECT_NAV | 单行轻提示条、已撤销收敛(UNDONE)、撤销失败 |
| 定时托管 | routine_config_confirm | CalendarClock | HITL_DECISION | 新建托管(含静默顺延)、修改托管(UPDATE)、删除托管(DELETE 红钮)、无权审批、已启用收敛、骨架屏 |
| 主动简报 | proactive_brief | SunMedium | LOCAL_UI · INSPECT_NAV · DIRECT_API | 晨间简报(MORNING_DIGEST)、阈值预警(THRESHOLD_ALERT)、积分不足跳过、自动暂停(可恢复)、权限变更暂停、骨架屏 |
| 联网引用 | web_sources | Globe | LOCAL_UI | 已引用(CITED)、零命中(ZERO_HIT)、搜索故障(SEARCH_ERROR)、骨架屏 |
| 画面生成 | media_generation | Images | HITL_DECISION · DIRECT_API · INSPECT_NAV · AGENT_CONTINUE | 待确认(无臆想参考图)、生成中(可取消)、已完成·图片(4动作)、已完成·视频/语音、生成失败(未扣积分)、已取消收敛、骨架屏 |
| 素材选择 | asset_picker_card | Image | LOCAL_UI · INSPECT_NAV · AGENT_CONTINUE | 多模态网格(默认0选)、已选 2 项继续、骨架屏 |
| 素材理解 | asset_understand_card | ScanLine | DIRECT_API · INSPECT_NAV | 仅入库(STORED_ONLY)、排队/处理中、理解完成(READY)、理解失败(可重试)、合规拦截(BLOCKED)、骨架屏 |
| 桌面执行 | desktop_execution | Monitor | HITL_DECISION · DIRECT_API · INSPECT_NAV · AGENT_CONTINUE | 待确认(存草稿/发布)、桌面离线阻断、离线排队待领、执行中(可中止)、需本机扫码验证、已完成(含存证截屏)、完成后单行折叠、执行失败、骨架屏 |
| 本地素材同步 | desktop_asset_sync_card | FolderOpen | LOCAL_UI · DIRECT_API · INSPECT_NAV · AGENT_CONTINUE | 同步中(SYNCING)、同步完成(COMPLETED)、部分拦截(PARTIAL_BLOCKED)、离线指引(OFFLINE_GUIDANCE)、同步失败(FAILED)、骨架屏 |
| 公域爆款情报 | public_content_intel_card | Radio | LOCAL_UI · INSPECT_NAV · AGENT_CONTINUE | 桌面实采(逐条4动作)、降级公网检索、不可用(去绑桌面端)、空结果态、骨架屏 |
| 作品深挖 | content_inspect_card | Scan | LOCAL_UI · INSPECT_NAV · AGENT_CONTINUE | 深挖完成(READY)、不可用(UNAVAILABLE)、骨架屏 |
| AI 搜店实测 | geo_realtime_probe_card | Search | LOCAL_UI · INSPECT_NAV · AGENT_CONTINUE | 实测完成(含引用域名与存证)、单引擎失败(FAILED)、桌面端离线(云端快检)、额度超限(QUOTA_EXCEEDED)、骨架屏 |
| 曝光诊断 | geo_diagnosis_card | ChartSpline | INSPECT_NAV · AGENT_CONTINUE | 存在失分词(含竞品与存证)、受限套餐升级提示、全部命中正面态、暂缺有效结果(validCount=0)、骨架屏 |
| 名片同步 | geo_anchor_sync_card | Store | INSPECT_NAV · HITL_DECISION | 待上线同步(3按钮)、合规待修订(禁确认)、无权审批、审批已过期(EXPIRED)、已上线收敛、骨架屏 |
| 内容发布审批 | geo_publish_approval_card | ShieldCheck | LOCAL_UI · HITL_DECISION · DIRECT_API · AGENT_CONTINUE | 知乎待审批(含原位微调)、公众号(群发配额+仅存草稿)、手动复制包(外链回填)、需扫码验证(刷新二维码)、发布失败(可重试)、已发布收敛、骨架屏 |
| 多渠道分发 | geo_multi_syndicate | Send | LOCAL_UI · INSPECT_NAV · HITL_DECISION · DIRECT_API | 多渠道独立配置+错峰延迟、日限额/合规拦截/失败通道、仅存草稿降级(无正式发布权)、已排队收敛、骨架屏 |
| 爆款拆解 | viral_deconstruct_card | Scissors | INSPECT_NAV · AGENT_CONTINUE | 拆解要点(纯文本无臆想图)、已生成收敛(GENERATED)、骨架屏 |
| 分镜与草稿 | viral_draft_card | FileVideo | INSPECT_NAV · HITL_DECISION · AGENT_CONTINUE | 待审批(3按钮)、草稿未送审(确认发布或送审)、合规警告+跨平台差异不足、无权审批、已批准收敛、骨架屏 |
| 发布进度 | viral_publish_card | RadioTower | DIRECT_API · INSPECT_NAV | 部分失败+待核实(行内动作)、需本机验证(NEED_HUMAN)、全部发布完成、骨架屏 |
| 私域日报 | wecom_daily_brief | MessagesSquare | INSPECT_NAV | 待接管明细、零待接管正常态、骨架屏 |
| 预约入口 | wecom_code_confirm | Link | HITL_DECISION · LOCAL_UI | 待确认创建、已创建(可复制入口链接)、已过期(EXPIRED)、无权审批、骨架屏 |
| 接待规则 | wecom_ops_confirm | Settings2 | HITL_DECISION | 新增转人工关键词、交回 AI 托管确认、已过期、无权审批、已生效收敛、骨架屏 |
| 沉睡客户唤醒 | wecom_wakeup_confirm | Users | HITL_DECISION · INSPECT_NAV | 待批准(3按钮)、无可唤醒人群、已过期、已批准(查看详情)、骨架屏 |
| 朋友圈发布 | wecom_moments_confirm | Image | HITL_DECISION · INSPECT_NAV | 待批准(3按钮)、已过期、无权审批、已批准(查看详情)、骨架屏 |
| 反馈沉淀 | wecom_feedback_digest | TextQuote | INSPECT_NAV · DIRECT_API | 待处理(无臆想柱图)、已反哺收敛(FEEDBACK_APPLIED)、已忽略收敛(IGNORED)、骨架屏 |
| 客户群活码 | wecom_group_code_confirm | ScanLine | HITL_DECISION · INSPECT_NAV | 待确认创建、已创建(查看活码海报)、无权审批、骨架屏 |
| 客户群群发 | wecom_group_broadcast_confirm | Megaphone | HITL_DECISION · LOCAL_UI | 待群发(支持原位改稿)、已批准(查看发送回执)、无权审批、骨架屏 |
| 评论线索 | comment_lead_radar | MessageSquarePlus | LOCAL_UI · INSPECT_NAV · AGENT_CONTINUE · DIRECT_API | 真实扫描(意向Tab+单条动作)、额度锁定(升级解锁)、演练模式(DEMO_DRILL)、零意向空态(ZERO_INTENT)、骨架屏 |
| 地图找客 | map_lead_radar | Compass | LOCAL_UI · INSPECT_NAV · DIRECT_API | 筛选Tab+单店动作+扫街路线、已入池(前往线索池跟进)、额度受限(升级方案)、空态、骨架屏 |
| 商圈竞品体检 | map_poi_competitor_radar | Activity | LOCAL_UI · INSPECT_NAV · AGENT_CONTINUE | 4平台核验(4态齐全)、需绑定桌面端采集、骨架屏 |
