# 971: 分级 HITL 挂起恢复、可配置数字员工/技能/偏好记忆与回放观测（W2-5b）

| 项 | 值 |
|---|---|
| Phase | done |
| Profile | standard |
| 优先级 | P1 |
| 负责人 | wangxing |
| 目标日期 | 待填 |
| 涉及子系统 | apps/agent-worker,packages/agent-runtime,apps/api,packages/db,packages/shared |

## 一句话描述

Wave 2（W2-5b）承接 972（W2-5a）DSH 多租户 Runtime 核心：落库 hitl_approvals（含行内改稿 diff）、agent_presets/agent_preset_versions（100% 数据驱动支持管理端新建/灰度/回滚与代际保留 + 11 位官方员工 Seed）、agent_skills（平台/行业/租户三层 + DSH ctx.skills 按需加载）与 tenant_agent_memories（L3 偏好记忆与渐进授权）；交付 hitl-guard 跨实例无状态挂起/恢复（APPROVED / APPROVED_WITH_EDITS / REJECTED 及 LITE 临时雇佣流）、SessionReplayQueryPort（COS 时间轴回放 + DSH Fork 沙箱复现）、4 维观测聚合 API 与管理端紧急 Kill Switch。

## 背景

在 972（W2-5a）完成 DSH 多租户执行内核、PG+COS 会话持久化与 SSE 续流网关之后，本阶段补齐 AI-Native 平台的核心治理与进化能力：弥补 DSH 原生审批仅限同进程二元裁决的缺口实现跨无状态实例挂起与行内改稿恢复，去硬编码 Manifest 支持管理端自由创建数字员工与三层技能热加载，建立可溯源可编辑的 L3 租户偏好记忆，并向上提供完整的观测指标与 COS 时间轴回放/Fork 端口，全面支撑 W2-6 与 Wave 3 双端工作台。

## 关键决策

- **HITL 挂起恢复、并发与改稿复检**：`hitl-guard` 拦截 L2/L3 工具后落库 `hitl_approvals`、下发 A2UI 审批卡并优雅结束当前 Turn（`HITL_SUSPENDED`）释放写锁与并发槽；可代批 L2/L3 工具对无执行权限的发起人（如 `store_operator`）不直接 403 而是放行至 HITL 挂起，由同租户/同门店有权限上级（老板/店长）跨角色代批并以审批人授权背书恢复执行（双审计留痕）；单步并发多工具时先完成 L1 并持久化，遇首个 L2/L3 即挂起；挂起期间采用 **方案 A+**（允许同会话继续对话，同会话触发同 `actionType` 新审批卡时自动作废旧 `PENDING` 卡，Resume 遇会话写锁忙则复用 `QUEUE_COALESCE` 排队）；`APPROVED_WITH_EDITS` 行内改稿必须过原工具参数 Zod 校验及 980 DFA 二次合规复检（按工具声明的 `complianceChannel` 缺省 `GENERAL`）并落库 `before/after` diff；拒绝且附带原因时自动注入原因 Resume 重试，无原因拒绝则静默结束；审批超时默认 24h（惰性判定 + 981 Job Worker 定时清扫兜底）；契约增量扩展 `APPROVED_WITH_EDITS` 及 `hitl_approval`/`temp_hire_confirm` A2UI 卡片字段。
- **渐进授权（Progressive Trust）与 LITE 临时雇佣**：按门店粒度 `(tenantId, storeId, agentCode, actionType)` 维护连续原样批准计数（仅 `APPROVED`，改稿不累加、`REJECTED` 归零），达 5 次后在回执中发出升级建议信号，须由有权限的老板（全租户/指定门店）或店长（仅本门店）显式确认才降级为 L1 自动（可随时撤回），`L3_STRONG_APPROVAL` 永久禁止降级为 L1；LITE 套餐调用非自带员工走 L2 `agent.temp_hire` 确认扣费，放行粒度为**单会话有效**。
- **100% 数据驱动数字员工与商业化套餐正向单向联动**：以 `agent_presets`（纯底层能力资产，含可选 `icon`，零商业化字段）+ `agent_preset_versions` 为数字员工唯一真源，支持草稿/发布/单灰度版（按 `hash(tenantId, agentCode)` 确定性分桶）/回滚与老会话 `presetVersion` 代际保留（同步冗余至 `agent_runs.preset_version`）；11 位官方员工仅作初始幂等 Seed，与管理端自建员工完全平等、后续均可自由增删改；放宽 `AiAgentCodeSchema` 去硬编码（保留 `OfficialAiAgentCode`）。**商业化套餐正向关联数字员工**：套餐内置员工列表 `enabledAgents` 与允许按次临时雇佣列表 `tempHireableAgents` 归属 985 `catalog_skus.payload`（而非反向挂在 `agent_presets`），套餐配置变更对对应套餐在役老租户实时生效（仅当企业版单租户显式定制 `enabledAgents` 即 `_customEnabledAgentsOverride=true` 时定制覆写优先），`checkAgentAccess` 同步升级为读取 985 套餐配置 + 租户权益。
- **三层 Skill Plane（平台/行业/租户）**：落库 `agent_skills`（强制 `tenant_id NOT NULL` + `FORCE RLS`，`PLATFORM`/`INDUSTRY` 行统一归属 `PLATFORM_TENANT_ID`，与 976 KB 隔离范式一致），同 `skillCode` 按 租户 > 行业 > 平台 生效，平台级支持 `locked=true` 防覆写；经 DSH `ctx.skills` 渐进披露按需加载；租户私有 Skill 仅老板/店长可维护并做长度上限控制。
- **L3 偏好记忆（`tenant_agent_memories`）**：严守与 976 `@lingshu/kb` 边界，支持 `TENANT`（品牌级，仅老板可写）与 `STORE`（门店级，店长仅可写本店，单店自动折叠）双作用域，W2-5b 覆盖人工维护、HITL 显式“记住偏好”写回与渐进授权状态记录，按“当前门店 > 品牌级”与确定性权重排序裁剪至 Token 预算（默认上限 1000 Tokens），沿用 972 层 3 `memorySlotSummary` 静态快照注入（不含时间戳/实时衰减分值，保持前 3 层 Prompt Cache 前缀字节级稳定；离线批量自动提炼留给 Wave 4）。
- **回放/Fork 沙箱、4 维观测与紧急 Kill Switch**：`SessionReplayQueryPort` 基于 COS `JSONL.zstd` 提供时间轴回放与任意步 Fork 沙箱复现（强制 Dry-Run 禁写外部工具、计费归属 `PLATFORM_TENANT_ID`、不污染商家会话列表）；4 维观测聚合基于 `agent_runs`（含 `preset_version` 冗余列）+ `hitl_approvals` 复合索引实时聚合（时间窗 ≤ 30 天，`HITL_SUSPENDED` 计有效消耗、`ADMIN_KILLED` 计无效消耗）；管理端 Kill Switch 覆盖「单 Run 强停（`ADMIN_KILLED`）」与「单租户/单 Preset Redis 实时熔断」。
- **与 972 独立多租户 Agent Runtime 底座对齐（2026-12-10 同步）**：972 已定调为灵枢自研独立可演进的多租户 Agent Runtime（兼容 DSH Session Format v4，脱钩 `@deepseek-ai/*` alpha 运行时包）；本需求（971）的 HITL 挂起恢复、三层 Skill 按需披露、L3 记忆、Kill Switch 与回放/Fork 沙箱均直接基于 972 加固后的 `AgentHarnessPlugin` 生命周期钩子、`ToolPlane`、`SessionArchive Format v4` 与升级后的 `Extension Ports`（详见 [972 HARDENING_PLAN](../972-agent-runtime-core-and-sse/design/HARDENING_PLAN.md)）插拔接入。

## 上下文索引

- [素材索引](context/_INDEX.md)
- [产品规格 PRD](spec/PRD.md)（有效需求与 AC 维护源；当前状态 `done`）
- [技术方案 TECH_DESIGN](design/TECH_DESIGN.md)（[代码设计附录](design/CODE_DESIGN.md) | [审阅版 HTML](design/TECH_DESIGN.html)；第 5 轮评审通过）
- [方案评审报告](review/design_review.md)
- [代码评审报告](review/code_review.md)（第 2 轮复评通过，CR-01 ~ CR-07 全闭环）
