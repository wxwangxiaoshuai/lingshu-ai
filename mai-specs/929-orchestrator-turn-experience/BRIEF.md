# 929: AI 总管家对话体验与审批续跑修复

| 项 | 值 |
|---|---|
| Phase | done |
| Profile | standard |
| 优先级 | P1 |
| 负责人 | wangxing |
| 目标日期 | 待填 |
| 涉及子系统 | web-merchant,ui,shared,agent-runtime,agent-worker,api |

## 追加设计范围

原 FR-01～15 交付记录保留。本次继续在 929 内跟进 [FR-16～20](spec/PRD.md#workbench-polish)，当前为设计阶段。**[定稿 · 液态总管家工作台主稿](design/workbench-liquid.html)**（唯一视觉与交互定稿基线）· 历史提案参考：[总管家整体交互主稿](design/assistant.html) · [流式经营复盘](design/flow.html) · [已选定的工作台方向](design/workbench-director.html) · [输入区交互](design/composer-preview.html) · [全部业务卡片预览](design/a2ui-gallery.html)

## 一句话描述

统一单轮回答、进度与知识引用，修复邀请审批后结果回显、偏好丢失与操作状态错位。

## 背景

同一轮反复显示头像及内部错误，用户难以判断任务是否完成，审批后需刷新才能看到邀请结果。

## 关键决策

已确认方案 B。按用户任务组织对话，默认只展示简短业务进展，详细过程折叠，取消思考字数。深度思考与联网搜索按用户和企业记住，跨菜单、刷新、新会话保留。

2026-12-23 确认：第一批交付门店与有效期、审批恢复、敏感回执、计划卡和审核分流；共享会话脱敏，仅授权人可复制，历史含凭证消息同批保护；内容安全审核按纯文字、纯图片、图文分流，主备不跨模态。建议验收条件已写入 PRD。风险按 L4。未进入实现或独立评审。

2026-12-23 技术方案草案已写入，执行门店钉会话创建门店，邀请期限换算小时，读路径按团队管理权限投影凭证，审核按模态过滤同一策略链。Phase 仍为 draft。方案评审与测试计划未开始。

2026-12-23 首轮方案评审结论为需要修改。同日按评审修订技术方案：读者出口覆盖全部凭证通道，失权后回收本地复制，恢复执行重读实时角色并以审批单幂等创建邀请，Worker 先读会话再装门店，文字审核改为 2000 字窗口，快照核对改为仅连接失活触发。

2026-12-24 结合全系统 17 个能力包与前后端代码深度审计，已补全 PRD（新增 FR-14、FR-15、AC-14、AC-15 与 UI-01 五态控制条/发送模式交互矩阵）、TECH_DESIGN（D10/D11 及 D1 修正）与 CODE_DESIGN：将 1200 字截断扩容、审批/权限绕过修复、4 个业务包 A2UI 协议修复、12 张审批卡统一终态同步、14 个门店级工具审批归属、OAuth/HITL 恢复补卡、双打勾与明文手机号脱敏全部纳入第一批；明确单轮垂直布局与 5 态控制条/输入区重构方案。

2026-12-24 全量三批（Batch 1 T1～T6、Batch 2 T7～T9、Batch 3 T10～T11 / FR-01～FR-15）已全部实施完成并通过 L4 三方独立代码复评（0 未闭环 P0 / 0 未闭环 P1）、`pnpm check:constraints`（30/30 + 双 UI 门禁与 `web-design-guidelines` 离线审计清零）及真机 PG+Redis 集成测试（零残留），按用户指示结项（Phase: done）；真机浏览器/LLM 业务验收（AC-12/AC-13 TC-19/TC-20）保留在测试计划与评审报告作为人工复核边界。

2026-12-26 FR-16～20 PRD 与定稿原型（`design/workbench-liquid.html`）完成首轮评审、修订补齐与二次复评：确认本轮通过改提示词与流式 Markdown 解析支持超轻句内引用泡泡（含无标记降级底部胶囊与零命中/故障态）；本轮不扩展 `lingshu.basic` 图表/滑块原语（仅作未来视觉参考）；保持 FR-19 复用现有 184px 壳层导航；`+` 菜单收敛为已有契约直通的 3 项（上传附件/技能/连接器）并将素材库直选引用拆出登记为 [920](../920-workbench-composer-asset-picker/BRIEF.md)；联网搜索采用三态卡片式 Popover；补齐离屏待确认/待审批/执行/断线/排队/录音一体状态槽、思考摘要去原始推理化与全量 44 种业务卡（16 种审批收敛卡）SSOT 口径及 AC-16～20。

2026-12-26 FR-16～20（T12～T17）完成技术方案与代码设计、独立架构评审修订闭环（3 P0 + 5 P1 全部闭环）、全栈编码落地与独立代码评审/双 UI 审计（6 P1 + 4 P2 全部闭环）：落地液态语义 Token 与 44 卡全量 `LiquidSurfaceFrame` 收口、会话级 `turn.timeline` 跨轮同画布归并与审批双锁防重入、`IntersectionObserver` 离屏任务入口与回位及邀请跨轮收起、`PlanBoardCard` 聚焦下一步/合并计数/按项展开失败/权限门禁/完成可展开、复用 184px 壳层 + 纯白一体输入胶囊 + 3 项 `+` 菜单 + 连接器搜索屏蔽 + 三态联网 Popover，以及后端 `kb_search`/`open-web` 同轮全局稳定编号 + 提示词 `[kb:N]`/`[web:N]` + 前端流式句内引用泡泡防闪现与合规保偏移；全量构建、单测（ui 24/24、web-merchant 47/47、agent-runtime 2/2、agent-worker 4/4）、真机 PG+Redis 集成测试（2/2，零残留）及 `pnpm check:constraints`（30/30 + 双 UI 门禁）全绿通过，结项（Phase: done）。

2026-12-26 补充走查与体验收口（终态结项）：对照 `design/workbench-liquid.html` 完成像素级复刻（三态联网搜索卡片 Popover 仅 `AUTO`/`ON` 蓝底高亮、`+` 级联 3 项菜单、连接器堆叠头像与搜索浮层、纯白一体化输入胶囊与排队条、`WorkbenchTracePill` 与执行控制胶囊），逐张审计并修复全量 44 张 A2UI 业务卡的终态收敛与幽灵样式类；修复历史重试消息暴露 `planId`/`stepId` 技术细节、空闲会话发消息瞬间闪现「排队中 · 1 条」并与上方用户气泡重复、非运行态误展示「排队发送 | 插入补充」、空闲排队超 8 秒无服务异常告警，以及对话粘贴截图自动静默入素材库问题（按方案 A 改为预览弹窗显式「存入素材库」）；放行 `async_hands` 包内只读同步辅助工具注册校验；复跑工作台单测 50/50、`open-desktop.pack.test.ts` 8/8 与 `pnpm check:constraints`（30/30 + 双 UI 门禁）全绿通过。

## 上下文索引

- [产品规格 PRD（有效需求来源）](spec/PRD.md)
- [定稿 · 液态总管家工作台高保真原型](design/workbench-liquid.html)
- [技术方案](design/TECH_DESIGN.md)
- [技术方案审阅版](design/TECH_DESIGN.html)
- [供评审的代码设计](design/CODE_DESIGN.md)
- [代码设计审阅版](design/CODE_DESIGN.html)
- [业务测试计划](test/TEST_PLAN.md)
- [工作台一轮任务静态原型](spec/prototype/index.html)
- [真实环境走查与复测方法](context/WALKTHROUGH.md)
- [素材索引](context/_INDEX.md)
- [原始需求与决策](context/REQUIREMENTS.md)

## 原三批交付归档

全量三批（FR-01～FR-15 / T1～T11）交付闭环：落地 `0060_team_invites_idempotency_key.sql` 迁移（零物理外键/中文注释/部分唯一索引）；实现多店会话执行门店钉死与冻结店 `STORE_FROZEN` fencing 早退、14 个门店级 HITL 工具审批归属与跨店禁渐进授权、邀请期限换算小时与稳定意图幂等、审批/OAuth 恢复补卡与 30s 半开断流看门狗、全通道邀请凭证读者投影脱敏与白名单 `DIRECT_API`（`team.copy_invite_link`）实时鉴权复制、计划卡 `sfc_plan_*` 合法化、知识库入库与切片改正文按纯文字/纯图片/图文联合模态分流审核（2000 字窗口 + 4h 双租约对齐 + 同步 429 快速失败）、全系统 17 个能力包 3200 字静态自省不截断与权限/余额前置门禁、4 个业务包 A2UI v1.0 协议修复、12 张审批卡 SSE+回放终态统一收敛与无昵称手机号脱敏、工作台单轮 `turnId` 唯一身份与可收起进展/一轮一处权威费用汇总/5 态控制条与发送模式重构/偏好与草稿多维隔离/`kb_citations` 知识引用卡与读者权限重投影，以及总管家角色同义词/直出审批卡/加入申请路由与 GEO 单层发布审批及多店门店校验；已通过三批次 L4 三方独立代码复评（0 未闭环 P0/P1）、`pnpm check:constraints`（30/30 + 双 UI 门禁与 `web-design-guidelines` 离线逐行审计清零）及真机 PG+Redis 集成测试（零残留），AC-12/AC-13 真机 LLM 与 390px 浏览器走查保留为人工验收边界，详见[代码评审](review/code_review.md)。
