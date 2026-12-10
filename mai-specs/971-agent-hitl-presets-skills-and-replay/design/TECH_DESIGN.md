# 分级 HITL 挂起恢复、可配置数字员工/技能/偏好记忆与回放观测（W2-5b）技术方案

> Feature：971 | 有效需求来源：[PRD.md](../spec/PRD.md)（v2026-12-10 术语对齐版） | Profile：standard | 模板：`mai-specs/_templates/TECH_DESIGN.tmpl.md` | 代码基线：`HEAD @ 52de146` + 972 H-01~H-15 加固（`@lingshu/agent-runtime`） | 状态：第 5 轮复评通过（已关闭 DR-01 ~ DR-15）

[返回需求简报](../BRIEF.md) | [查看代码设计附录](CODE_DESIGN.md)

---

## 需求依据与验收

本方案唯一有效需求与验收来源为 [PRD.md](../spec/PRD.md)，覆盖全部功能需求 `FR-01` ~ `FR-13`、业务规则 `BR-01` ~ `BR-12`、非功能约束 `NFR-01` ~ `NFR-03` 及验收标准 `AC-01` ~ `AC-09`。

- **必做范围**：
  - 跨无状态实例分级 HITL 挂起/恢复引擎、方案 A+ 同会话同 `actionType` 并发去重、可代批 L2/L3 跳过前置 403 与审批人权限背书、24h 超时双保险清理（`FR-01`, `FR-02`, `AC-01`, `AC-03`）；
  - `APPROVED_WITH_EDITS` 行内改稿 Zod 校验 + 980 按渠道 DFA 二次合规复检 + `before/after` 结构化 diff 落库与“记住偏好”写回（`FR-03`, `AC-02`）；
  - 门店级渐进授权（5 次原样批准触发升级建议、老板/店长按作用域显式确认/撤回、L3 永禁降级）与 LITE 套餐 `agent.temp_hire` 单会话授权流（`FR-04`, `FR-05`, `AC-04`, `AC-05`）；
  - 100% 数据驱动 `agent_presets` + `agent_preset_versions`（11 位官方员工幂等 Seed、草稿/发布/确定性分桶单灰度/回滚、代际保留）及与 985/982 商业化套餐实时双向联动（`FR-06`, `FR-07`, `AC-06`）；
  - 三层 Skill Plane（`agent_skills` 统一 `PLATFORM_TENANT_ID` + `FORCE RLS`、`locked` 防覆写、层 2 目录注入 + `skill_load` 按需加载）（`FR-08`, `AC-07`）；
  - L3 租户偏好记忆（`tenant_agent_memories`、`TENANT`/`STORE` 双作用域权限隔离、Token 预算裁剪与层 3 静态快照注入保持 Prompt Cache 稳定）（`FR-09`, `AC-08`）；
  - 只读 `SessionReplayQueryPort`（COS `JSONL.zstd` 解压脱敏时间轴 + `dryRun=true` 计费归属 `PLATFORM_TENANT_ID` 的 Fork 沙箱）、30 天窗口 4 维观测实时聚合 API 与管理端紧急 Kill Switch（单 Run `ADMIN_KILLED` + 租户/Preset Redis 实时熔断）（`FR-10` ~ `FR-12`, `AC-09`）；
  - `@lingshu/shared`、`@lingshu/db`、`@lingshu/billing` 契约与权限包增量扩展（`FR-13`）。
- **不做范围**：`apps/web-merchant` / `apps/web-admin` / `apps/desktop-agent` 前端页面开发（Wave 3 消费本阶段 API 与 A2UI 契约）；跨 Agent 线索交接编排（W2-6）；L3 记忆离线批量 LLM 提炼（Wave 4）；外部钉钉/企微审批流对接。

---

## 1. 方案概述

### 1.1 设计目标和设计原则

1. **对齐 972 `@lingshu/agent-runtime` 四层架构与零耦合内核**：972 已确立独立多租户四层架构（`core/` 零业务域直接依赖 + `coordination/` + `adapters/` + `ports/`）与标准 `AgentHarnessPlugin` 生命周期管线，并在 `ports/extension-ports.ts` 预留 `HitlGatePort`、`PresetResolverPort`、`SkillCatalogPort`、`MemorySlotPort`，在 `core/context.ts`（`assembleFiveLayerMessages`）预留层 2 `skillCatalogSummary` 与层 3 `memorySlotSummary`。本方案严格遵循 `core/` 零业务耦合与单文件 ≤ 300 行红线（拆出 `core/resume-handler.ts`、`core/hitl-types.ts`、`coordination/circuit-breaker.ts`、`adapters/circuit-breaker.plugin.ts`、`adapters/fork-sandbox.ts`、`adapters/session-replay.ts`），将 4 个生产级 DB Adapter 与熔断插件零侵入装配进 `apps/agent-worker`。
2. **严格无状态与真机中间件**：HITL 挂起态、渐进授权计数、临时雇佣单会话授权全部持久化至 PG（`hitl_approvals` / `tenant_agent_memories` / `agent_sessions`）；紧急熔断与单 Run 强停通过 Redis 实时同步，严禁在进程内存中保存业务会话或审批状态。
3. **四重多租户防线与零物理外键**：所有新增租户表（`hitl_approvals`、`agent_skills`、`tenant_agent_memories`）强制 `tenant_id NOT NULL` + `FORCE RLS` + 显式 `tenantId: TenantId` 入参 + `createTenantScope`；平台/行业共享 Skill 沿用 976 KB 范式统一归属 `PLATFORM_TENANT_ID`，运行时双事务查询合并；平台配置表（`agent_presets`、`agent_preset_versions`）与跨租户观测/回放全部使用 `*Platform` 仓储方法 + `PlatformTx`。
4. **Prompt Cache 字节级稳定不变量**：层 2 Skill 目录按 `skillCode` ASCII 升序稳定输出，层 3 偏好记忆按“当前门店 > 品牌级、静态 `weight` 降序、`id` 升序”确定性裁剪输出，严禁混入时间戳或实时衰减分值。
5. **最小必要复杂度（MVP 减法）**：4 维观测直接基于 `agent_runs`（冗余 `preset_version`）+ `hitl_approvals` 复合索引实时聚合，不引入 ClickHouse/OLAP；Fork 沙箱以同步受控内网调用返回结果，不新建冗余沙箱持久化表，彻底隔离商家数据与账单。

### 1.2 整体架构

```mermaid
flowchart TB
    subgraph Entry["接入层（apps/api 物理双域隔离）"]
        MAPI["/api/v1/merchant/agent/*<br/>审批/裁决 · 可用员工 · 私有Skill · 偏好记忆 · 渐进授权"]
        AAPI["/api/v1/admin/agent/*<br/>Preset版本/灰度 · 平台/行业Skill · 回放/Fork · 4维观测 · Kill Switch"]
    end

    subgraph Core["服务与编排层（apps/api/src/modules/agent）"]
        HitlSvc["AgentHitlService<br/>裁决 · Zod+980复检 · diff · 临时雇佣扣费 · Resume派发"]
        PresetSvc["AgentPresetService<br/>版本状态机 · 确定性灰度 · 套餐实时联动"]
        SkillMemSvc["AgentSkillService & AgentMemoryService<br/>三层覆盖/locked · 双作用域隔离 · 渐进授权"]
        OpsSvc["AgentOpsService<br/>SessionReplayQueryPort · 4维聚合 · Kill Switch"]
    end

    subgraph Worker["无状态执行与守护层"]
        AW["apps/agent-worker<br/>ToolPlane HITL挂起/Resume · Dry-Run Fork · Admin Kill监听"]
        JW["apps/job-worker（981）<br/>agent.hitl-approval-expiry 定时清扫"]
    end

    subgraph Infra["持久化与共享中间件"]
        PG[("PostgreSQL 16 (FORCE RLS)<br/>agent_sessions/runs · hitl_approvals<br/>agent_presets/versions · agent_skills · tenant_agent_memories")]
        Redis[("Redis<br/>写锁/QUEUE_COALESCE · Cancel/AdminKill PubSub<br/>租户/Preset 熔断开关 · Preset 版本缓存")]
        COS[("腾讯云 COS（993）<br/>JSONL.zstd 会话事件归档")]
        Comp["980 @lingshu/compliance DFA"]
        Credit["985/982 计费与套餐权益端口"]
    end

    MAPI --> HitlSvc & PresetSvc & SkillMemSvc
    AAPI --> PresetSvc & SkillMemSvc & OpsSvc
    HitlSvc --> Comp & Credit & PG & Redis
    HitlSvc -- "HTTP 202 Dispatch / QUEUE_COALESCE" --> AW
    OpsSvc -- "HTTP /internal/runs/fork (Dry-Run)" --> AW
    OpsSvc --> PG & Redis & COS
    PresetSvc --> PG & Redis
    SkillMemSvc --> PG
    AW --> PG & Redis & COS & Comp
    JW --> PG
```

### 1.3 关键决策与 Review 索引

| 决策 | 推荐及理由 | 代价与备选 | 待判断事项/确认状态 | 详情 |
|---|---|---|---|---|
| **D1：HITL 挂起态、审批卡持久化与 Resume 协议** | 对齐 972 `HitlGatePort.evaluateBeforeTool` 契约（门禁内完成渐进授权判定、方案 A+ 去重、`hitl_approvals` 落库与 A2UI 卡片构建并返回 `SUSPEND_HITL`）；挂起前由 `core/step-loop-tools.ts` 为被拦截工具与同 step 剩余候选工具补齐闭合 `tool/result` 并写 `plugin:lingshu/hitl-suspended`（含 `a2uiCard`，由 `core/session-format.ts` `projectDisplayMessages` 还原防止刷新丢卡）；Resume 由 `core/engine-prepare.ts` + `core/resume-handler.ts` 走独立分支（不写空 `user/message`，将审批结果或拒绝原因作为 `effectiveUserText` 并由 `eventToChatMessage` 投影 `plugin:lingshu/hitl-resumed` 保证跨轮记忆连续）；`coordination/lua-scripts.ts` 分段出队隔离 `HITL_RESUME`，`apps/agent-worker/src/run-scheduler.ts` **移除 `HITL_SUSPENDED` 的 `skipDequeue`**（防止误删方案 A+ 排队消息）并透传审批人 `role`、`presetVersion` 与 `resumedFromApprovalId`。 | 备选：挂起时保留 Worker 进程内 Promise（违反无状态铁律且占死并发槽）。代价：需在 `lua-scripts.ts` 与 `coalesce.ts` 区分 `USER_MESSAGE` 与 `HITL_RESUME`。 | 已对齐 PRD（BR-01/02）与 DR-01/02/10/12/14 | [§2.1.2](#212-数据流设计) / [CODE_DESIGN §2](CODE_DESIGN.md#2-toolplane-与-hitl-挂起恢复引擎) |
| **D2：单步并发多工具遇 HITL 策略与可代批顺序** | `core/tool-plane.ts` 调整前置顺序为「`dryRun && isWriteExternal` 拦截 → Zod 校验 → 非可代批工具前置 RBAC → 合规前置检查 → `hitlGate.evaluateBeforeTool` → 返回 `ALLOW` 时对可代批工具补执行 `assertPermission`」；`core/step-loop-tools.ts` 按 L1 / 候选 HITL 分组先完成全部 L1 工具，遇首个 `SUSPEND_HITL` 即写入 `PENDING_HITL_APPROVAL` 并为同 step 剩余未执行候选写入 `DEFERRED_BY_HITL` 闭合回执。 | 备选：同一步并发挂起多张审批卡（前端交互与并发写锁状态机复杂度剧增）。 | 已对齐 PRD（BR-01/02）与 DR-01/10 | [§2.3.1](#231-hitl-挂起恢复与行内改稿引擎) |
| **D3：LITE 临时雇佣单会话授权与入口** | 在 `agent_sessions` 新增 `temp_hired_agents JSONB` 记录本会话已付费放行员工；`apps/api/src/modules/agent/agent-session.service.ts` 的 `createSession` 允许 `TEMP_HIRE_ALLOWED` 建会话（同步扩展 `@lingshu/shared` `AgentSessionDto`），实际 `temp_hire_confirm` 卡在 `core/resume-handler.ts`（Run 入口门禁）下发并挂起；`agent.temp_hire` 审批权限设为 `workspace.chat`、禁止 `APPROVED_WITH_EDITS`，裁决外层加分布式锁并经 `pricing_meters('agent.temp_hire')` + `creditService.consumeDirect` 扣费。 | 备选：新建 `agent_session_temp_hires` 独立表或挂在无 SSE 流的 `createSession`（无法下发 A2UI 卡且增加迁移成本）。 | 已对齐 PRD（BR-05）、用户确认与 DR-04/05/11 | [§2.1.2](#212-数据流设计) / [§2.3.1](#231-hitl-挂起恢复与行内改稿引擎) |
| **D4：管理端单 Run 强停复用 Cancel 通道与熔断插件化** | 复用 `RedisKeys.agentRunCancelKey`（扩展值 `'USER_ABORTED' \| 'ADMIN_KILLED'`）与 `agentRunCancelChannel`，全链路补齐 5 处断层：`core/types.ts` & `core/run-scope.ts`（扩展 `'ADMIN_KILLED'` 与 `onParentAbort` 透传）、`RunCoordinationPort.getCancelReason`（`engine.ts` + Watchdog 改用）、`core/engine-helpers.ts`（`resolveScopeAbortReason`、`finalizeTurnOutput` 标废积分、`resolveRunTerminalAppError` 映射 `AGENT_ADMIN_KILLED` 经 H-07 `SseEvent.error` 下发）、`apps/agent-worker/src/run-scheduler.ts`（`onPubSubMessage` 读消息 + `skipDequeue` 仅含 `USER_ABORTED \| ADMIN_KILLED`）。租户/Preset 熔断经 `adapters/circuit-breaker.plugin.ts` 实现 `AgentHarnessPlugin`（`beforeRun` + `beforeStep`）零侵入接入，不修改 `core/step-loop.ts`。 | 备选：新增独立 `admin_kill` Pub/Sub 频道（翻倍 Redis 订阅句柄）或在 `core/step-loop.ts` 硬编码熔断逻辑（破坏 `core/` 零耦合）。 | 已对齐 DR-06/12/13 | [§2.3.5](#235-回放fork-沙箱4-维观测与-kill-switch) |
| **D5：Fork 沙箱同步受控执行、隔离 H-13 COS 清理** | 管理端 `POST /admin/agent/sessions/:sessionId/fork` 调用 `agent-worker` 内网 `POST /internal/runs/fork`（核心实现位于 `adapters/fork-sandbox.ts`），强制注入**只读 `ArchiveStorePort`**（`saveSessionCheckpoint` 为纯 no-op，从架构上 100% 阻断触碰生产 PG/COS 与 972 H-13 旧检查点异步删除逻辑）+ `NoopMetricsRecorderPort` + `dryRun=true` + `billingTenantId=PLATFORM_TENANT_ID` + `skipLockCheck=true` + `publishToStream=false`，同步返回事件流与拦截回执。 | 备选：复用生产 `session-pg-cos.adapter.ts` 或异步落库独立 `sandbox_runs` 表（前者存在 H-13 误删生产 COS 对象高危风险，后者增加 MVP 表与轮询复杂度；单次耗时普遍 > 60s 时再异步化）。 | 已对齐 PRD（BR-10）与 DR-13/14 | [§2.3.5](#235-回放fork-沙箱4-维观测与-kill-switch) |
| **D6：三层 Skill 沿用 976 KB 双事务 `PLATFORM_TENANT_ID` 范式** | `agent_skills` 强制 `tenant_id NOT NULL` + `FORCE RLS`，`PLATFORM`/`INDUSTRY` 行归属 `PLATFORM_TENANT_ID`；`adapters/db-skill-catalog.ts` 双事务查询后在纯函数 `resolveEffectiveSkills` 中按 `TENANT > INDUSTRY > PLATFORM`（受 `locked` 保护，且 `boundSkillCodes: []` 严格表示不加载平台/行业 Skill）合并，由 `SkillCatalogPort.buildCatalogSummary(ctx, agentCode, { boundSkillCodes })` 注入层 2。 | 备选：`tenant_id NULL` 混合表放宽 RLS（违反项目 976 确立的强隔离范式，增加 SQL 守卫风险）。 | 已对齐 PRD（BR-08）与 DR-08/11 | [§2.3.3](#233-三层-skill-plane-与按需披露) |
| **D7：底层资产纯净化 + 商业化套餐正向关联 + `PresetResolverPort` 对齐** | `agent_presets` 保持纯粹底层能力资产（可选 `icon`，零商业化字段）；统一 `ResolvedAgentPreset.presetVersion` 与 `opts.pinnedVersion` 为 `number`（同步对齐 972 `extension-ports.ts` 默认实现为 `1`），补齐 `boundSkillCodes` 与 `hitlActionOverrides`；11 位官方员工 Seed `allowedTools` 显式包含 972 H-09 `'read_attachment'` 与 `'skill_load'`；套餐 `enabledAgents`/`tempHireableAgents` 正向归位 985 `catalog_skus.payload` 并透传 `_customEnabledAgentsOverride`。 | 备选：保留 `presetVersion: string` 与 DB `int` 做双轨转换（增加无谓解析分支且易出错）。 | 已对齐架构评审与 DR-03/07/11 | [§2.3.2](#232-数据驱动数字员工与商业化套餐联动) |

---

## 2. 详细设计方案

### 2.1 核心结构设计

#### 2.1.1 数据结构设计

迁移脚本：`packages/db/migrations/0018_agent_hitl_presets_skills_memories.sql`（承接 `0017_agent_runtime_core.sql`）。**严禁物理外键 DDL，全表全列中文 `COMMENT`，租户表统一启用 `FORCE RLS` 与 `lingshu_app` 授权。**

```mermaid
erDiagram
    agent_sessions ||--o{ agent_runs : "session_id (逻辑外键)"
    agent_sessions ||--o{ hitl_approvals : "session_id (逻辑外键)"
    agent_runs ||--o{ hitl_approvals : "run_id / resume_run_id (逻辑外键)"
    agent_presets ||--o{ agent_preset_versions : "preset_id (逻辑外键)"
    agent_presets ||--o{ agent_sessions : "agent_code + preset_version (逻辑关联)"
    hitl_approvals ||--o{ tenant_agent_memories : "source_ref_id (溯源关联)"

    agent_sessions {
        text id PK "ses_*"
        text tenant_id "NOT NULL FORCE RLS"
        text agent_code "员工编码"
        int preset_version "新增: 锁定模板版本号(代际保留)"
        jsonb temp_hired_agents "新增: 本会话临时雇佣放行清单"
    }

    agent_runs {
        text id PK "arun_*"
        text tenant_id "NOT NULL FORCE RLS"
        text session_id "会话ID"
        text agent_code "员工编码"
        int preset_version "新增: 冗余模板版本号(无JOIN聚合)"
        text resumed_from_approval_id "新增: 触发恢复的审批单ID"
        text turn_end_reason "扩展: 新增 ADMIN_KILLED"
    }

    hitl_approvals {
        text id PK "hitl_*"
        text tenant_id "NOT NULL FORCE RLS"
        text store_id "归属门店ID"
        text session_id "所属会话ID"
        text run_id "挂起RunID"
        text resume_run_id "恢复RunID"
        text agent_code "数字员工编码"
        text action_type "动作类型(如content.publish/agent.temp_hire)"
        text tool_name "被拦截工具名"
        text tool_call_id "模型toolCallId"
        text level "L2_INLINE_CONFIRM | L3_STRONG_APPROVAL"
        text required_permission "所需审批权限码"
        text status "PENDING|APPROVED|APPROVED_WITH_EDITS|REJECTED|EXPIRED|CANCELLED"
        jsonb original_args "原始工具参数"
        jsonb edited_args "改稿后参数"
        jsonb edit_diff "结构化before/after diff"
        int edit_distance_bps "改稿幅度万分比(0..10000)"
        jsonb checkpoint_ref "挂起检查点引用"
        text requested_by "发起人userId(双审计)"
        text decided_by "审批人userId(代批背书)"
        text decided_by_role "审批人角色快照"
        text decision_idempotency_key "裁决幂等键"
        timestamptz expires_at "过期时间(默认+24h)"
    }

    agent_presets {
        text id PK "aprs_*"
        text agent_code UK "唯一slug"
        text name "显示名"
        text icon "可选员工图标(为空时前端按名称首字兜底)"
        text category "业务分类"
        bool is_official "是否官方11员Seed"
        bool is_protected "是否受保护禁删(orchestrator)"
        text status "ACTIVE | DISABLED"
        int published_version "当前正式版本号"
        int canary_version "当前唯一灰度版本号"
        int canary_percent "灰度比例(0..100)"
        jsonb canary_tenant_ids "灰度白名单租户"
    }

    agent_preset_versions {
        text id PK "aprsv_*"
        text preset_id "所属Preset ID"
        text agent_code "冗余员工编码"
        int version "单调递增版本号"
        text status "DRAFT|PUBLISHED|CANARY|ARCHIVED"
        text system_prompt "人设系统提示词"
        text model_profile_key "模型路由Profile"
        jsonb allowed_tools "工具白名单"
        jsonb bound_skill_codes "绑定Skill编码"
        jsonb harness_policy "Harness策略(受硬天花板钳制)"
        jsonb hitl_action_overrides "动作级HITL覆写"
    }

    agent_skills {
        text id PK "askl_*"
        text tenant_id "NOT NULL FORCE RLS(平台/行业=PLATFORM_TENANT_ID)"
        text skill_code "技能编码slug"
        text scope "PLATFORM | INDUSTRY | TENANT"
        text industry_code "行业码(INDUSTRY必填)"
        text title "技能标题"
        text summary "层2目录摘要(<=300字)"
        text content "完整方法论正文(租户<=8000字)"
        bool locked "平台锁定防覆写"
        bool enabled "是否启用"
    }

    tenant_agent_memories {
        text id PK "amem_*"
        text tenant_id "NOT NULL FORCE RLS"
        text store_id "门店ID(TENANT级为NULL)"
        text scope "TENANT | STORE"
        text category "TONE|TABOO|HABIT|PROFILE|PROGRESSIVE_TRUST"
        text agent_code "限定员工(可空)"
        text memory_key "作用域内唯一业务键"
        text content "静态偏好文本(禁含时间戳)"
        int weight "静态优先级权重(0..1000)"
        jsonb trust_state "渐进授权状态JSON"
        text source_type "MANUAL|HITL_EDIT|PROGRESSIVE_TRUST"
        text source_ref_id "来源溯源ID(如hitl_*)"
        bool enabled "是否启用"
    }
```

**关键索引设计（满足 `NFR-02` 4 维观测 ≤ 500ms 及方案 A+ 原子唯一性）**：
- `hitl_approvals`：
  - `uq_hitl_approvals_session_action_pending (tenant_id, session_id, action_type) WHERE status = 'PENDING'` — 数据库层兜底方案 A+ 同会话同 `actionType` 仅 1 条活跃 `PENDING`；
  - `uq_hitl_approvals_decision_idem (tenant_id, decision_idempotency_key) WHERE decision_idempotency_key IS NOT NULL` — 裁决幂等唯一索引；
  - `idx_hitl_approvals_pending_expires (expires_at ASC) WHERE status = 'PENDING'` — 981 定时清扫任务走部分索引，零全表扫描；
  - `idx_hitl_approvals_obs_created (created_at DESC, tenant_id, agent_code, status)` — 4 维观测质量与 HITL 维聚合索引。
- `agent_runs`（增量索引）：
  - `idx_agent_runs_obs_created (created_at DESC, tenant_id, agent_code, preset_version)` — 管理端 30 天跨租户 4 维观测覆盖索引；
  - `idx_agent_runs_tenant_obs_created (tenant_id, created_at DESC, agent_code, preset_version)` — 按租户筛选观测索引。
- `agent_preset_versions`：
  - `uq_agent_preset_versions_code_ver (agent_code, version)`；
  - `uq_agent_preset_versions_published (agent_code) WHERE status = 'PUBLISHED'`（保证单员工最多 1 个正式版）；
  - `uq_agent_preset_versions_canary (agent_code) WHERE status = 'CANARY'`（保证单员工最多 1 个灰度版）。
- `agent_skills`：
  - `uq_agent_skills_scope_code (tenant_id, scope, COALESCE(industry_code, ''), skill_code) WHERE deleted_at IS NULL`。
- `tenant_agent_memories`：
  - `uq_tenant_agent_memories_key (tenant_id, scope, COALESCE(store_id, ''), category, COALESCE(agent_code, ''), memory_key) WHERE deleted_at IS NULL`；
  - `idx_tenant_agent_memories_inject (tenant_id, enabled, scope, store_id, weight DESC, id ASC) WHERE deleted_at IS NULL AND category <> 'PROGRESSIVE_TRUST'`。

#### 2.1.2 数据流设计

##### 主链路 1：HITL 挂起、行内改稿复检与跨实例 Resume（含写锁排队）

```mermaid
sequenceDiagram
    participant U as 发起人/审批人
    participant API as apps/api
    participant PG as PostgreSQL (RLS)
    participant Comp as 980 Compliance DFA
    participant Redis as Redis (锁/队列/Stream)
    participant W1 as agent-worker 实例 A
    participant W2 as agent-worker 实例 B

    W1->>W1: core/tool-plane 校验顺序: DryRun->Zod->非可代批RBAC->合规->HitlGatePort
    W1->>W1: core/step-loop-tools 先完成同 step 全部 L1 工具并写 tool/result
    W1->>PG: DbHitlGateAdapter 事务: 方案 A+ 去重 + INSERT hitl_approvals + 构建 A2UI 卡
    W1->>W1: 闭合 PENDING_HITL_APPROVAL 与 DEFERRED_BY_HITL + 写 plugin:lingshu/hitl-suspended(含a2uiCard)
    W1->>Redis: XADD a2ui.surface(hitl_approval) + done(HITL_SUSPENDED)
    W1->>Redis: run-scheduler finishOrDequeue(skipDequeue仅含USER_ABORTED|ADMIN_KILLED) 释放锁不删排队消息

    Note over U,W1: 挂起期间用户可在同会话继续普通对话（COS 消息闭合合法且刷新详情页不丢审批卡）

    U->>API: POST /merchant/agent/approvals/:id/decide (APPROVED_WITH_EDITS + editedArgs + idempotencyKey)
    API->>Redis: withLock(ls:{tenantId}:hitl:decide:{approvalId}) 串行化单审批单裁决
    API->>PG: 校验租户/门店/requiredPermission + 惰性检查 expiresAt
    API->>API: 查共享 AgentToolGovernanceRegistry 执行 Zod Schema 校验 editedArgs
    API->>Comp: 按工具 complianceChannel 执行 DFA 二次复检
    alt 校验失败或命中 BLOCK
        API-->>U: 422 (命中词+改写建议), 审批单保持 PENDING
    else 复检通过
        API->>PG: 事务: 乐观更新 status=APPROVED_WITH_EDITS, 写 edit_diff/edit_distance_bps, 可选写回 L3 偏好记忆
        API->>Redis: acquireOrEnqueue(kind='HITL_RESUME', role=ctx.role, resumeContext) 申请写锁或入队
        alt 立即拿到写锁
            API->>W2: POST /internal/runs/dispatch (携带 resumeContext + 审批人 role 背书)
            W2->>W2: engine-prepare + resume-handler 独立分支 -> 执行工具(双审计) -> 写 hitl-resumed -> 注入 effectiveUserText 续跑
        else 会话写锁被普通对话占用
            API-->>U: 200 { approval, resumeMode: 'QUEUED', activeRunId }
            Note over Redis,W2: 当前对话结束时 lua-scripts 独占弹出单条 HITL_RESUME，run-scheduler 写 presetVersion/resumedFromApprovalId 并回填 hitl_approvals.resume_run_id
        end
    end
```

##### 主链路 2：LITE 临时雇佣确认流（`agent.temp_hire`）

1. **建会话准入**：`apps/api/src/modules/agent/agent-session.service.ts`（972 H-15 已从 `agent.service.ts` 拆分）处理 `POST /api/v1/merchant/agent/sessions`，先经 `presetResolver.exists`（H-12）校验底层资产 `agent_presets.status === 'ACTIVE'`，再调用 `checkAgentAccess(ctx.entitlements, agentCode, planAgentPolicy)`（`planAgentPolicy` 读取自 985 `catalog_skus.payload`）：返回 `DENIED` 直接抛 `403`；返回 `INCLUDED` 或 `TEMP_HIRE_ALLOWED` 均允许创建会话，按确定性灰度规则写入 `preset_version` 并返回扩展后的 `AgentSessionDto`（`packages/shared/src/agent.ts`，附带 `presetVersion` 与 `tempHireRequired: decision === 'TEMP_HIRE_ALLOWED'`）；
2. **首轮对话触发确认卡（有活跃 Run 与 Redis Stream）**：在 `core/resume-handler.ts`（由 `core/engine-prepare.ts` 入口调用）检测到 `TEMP_HIRE_ALLOWED` 且 `agent_sessions.temp_hired_agents` 尚未包含该 `agentCode` 时，事务内按方案 A+ 落库 `actionType = 'agent.temp_hire'`、`level = 'L2_INLINE_CONFIRM'`、`requiredPermission = 'workspace.chat'` 审批单（`originalArgs` 保存 `{ agentCode, userText, fileIds }`），向该 Run 的 Redis Stream 下发 `temp_hire_confirm` A2UI 卡并持久化 `plugin:lingshu/hitl-suspended`（含 `a2uiCard`），随即以 `status='COMPLETED'`、`turnEndReason='HITL_SUSPENDED'`、`wastedCredits=0` 优雅结束并释放写锁；
3. **裁决与防竞态扣费**：`decideApproval` 外层加 `withLock(redis, ls:{tenantId}:hitl:decide:${approvalId}, ...)` 串行锁：
   - 对 `actionType === 'agent.temp_hire'` **禁止 `APPROVED_WITH_EDITS`**（直接返回 `422 HITL_EDIT_NOT_SUPPORTED`），防止绕过扣费逻辑；
   - `APPROVED` 时锁内先校验状态仍为 `PENDING` 且未超期，再查 985 定价目录 `pricing_meters('agent.temp_hire')` 获取当前积分单价 `points`，调用 `creditService.consumeDirect(ctx, { points, meterKey: 'agent.temp_hire', idempotencyKey: 'hitl_temp_hire:' + approvalId, bizRefId: approvalId, allowOverdraft: false })` 一次性扣除门禁费；若抛 `BILLING_INSUFFICIENT_CREDITS` 则**保持审批单 `PENDING`** 并透传 `402` 引导充值；
4. **放行与唤醒**：扣费成功后在 PG 事务内更新审批单为 `APPROVED` 并将 `{ agentCode, approvalId, grantedAt }` 追加至 `agent_sessions.temp_hired_agents`，随后派发携带 `resumeContext`（含 `originalArgs.userText`、`fileIds`）的 Resume Run，由 Worker 写入 `plugin:lingshu/hitl-resumed` 并以原始提问唤醒该员工完成推理。

#### 2.1.3 接口设计

严格遵守三域物理前缀隔离（`/api/v1/merchant/*` 与 `/api/v1/admin/*`）。

##### 1. 商家端 API（`/api/v1/merchant/agent/*`）

| 方法与路径 | 权限要求 | 核心输入 / 输出 | 关键约束与错误码 |
|---|---|---|---|
| `GET /agent/presets` | `workspace.chat` | 返回当前租户可见数字员工列表（含 `agentCode`, `name`, `icon`, `description`, `category`, `accessDecision: INCLUDED \| TEMP_HIRE_ALLOWED`） | 实时读取 `agent_presets`(ACTIVE) + 985 `catalog_skus.payload` 套餐正向配置与租户权益 |
| `GET /agent/approvals` | `workspace.chat` | Query: `status?`, `sessionId?`, `cursor?`, `limit?`；按角色/门店可见范围返回审批单列表 | 惰性过滤/标记已超期 `PENDING` 单；**详情页刷新口径（DR-15）**：保持 972 H-08 `GET /sessions/:sessionId` 单一职责，前端刷新详情页时并行调用 `GET /sessions/:sessionId`（由 `projectDisplayMessages` 还原历史审批卡 `a2uiSurfaces`）与 `GET /agent/approvals?sessionId=...&status=PENDING` 拉取实时可操作审批单 |
| `GET /agent/approvals/:approvalId` | `workspace.chat` | 返回审批单详情（含 `originalArgs`、`editedArgs`、`editDiff`、`progressiveTrust`） | 404 `HITL_APPROVAL_NOT_FOUND` |
| `POST /agent/approvals/:approvalId/decide` | 动态校验 `approval.requiredPermission`（`agent.temp_hire` 固定为 `workspace.chat`） | Body: `{ decision, editedArgs?, reason?, rememberPreference?, preferenceSummary?, preferenceScope?, idempotencyKey }`；返回 `{ approval, progressiveTrust?, resume: { mode: 'DISPATCHED' \| 'QUEUED' \| 'NONE', runId?, activeRunId? } }` | 外层加 `withLock` 串行锁；幂等重放返回原结果；超期返回 409 `HITL_APPROVAL_EXPIRED`；终态冲突 409；`agent.temp_hire` 提交 `APPROVED_WITH_EDITS` 返回 422 `HITL_EDIT_NOT_SUPPORTED`；Zod/DFA 拦截 422 保持 `PENDING`；临时雇佣余额不足 402 保持 `PENDING` |
| `GET /agent/progressive-trust` | `agent.config.manage` | Query: `storeId?`；列出当前可见门店的渐进授权计数与降级状态 | `store_manager` 仅见本门店，`tenant_owner` 可见全租户 |
| `PUT /agent/progressive-trust` | `agent.config.manage` | Body: `{ storeId?, agentCode, actionType, upgradedToAuto: boolean }` | `store_manager` 越权改他店返回 403；尝试降级 `L3_STRONG_APPROVAL` 返回 422 `HITL_PROGRESSIVE_TRUST_FORBIDDEN` |
| `GET/POST/PATCH/DELETE /agent/skills` | 读 `workspace.chat`；写 `agent.config.manage` | 租户私有 `TENANT` Skill CRUD（`skillCode`, `title`, `summary`, `content`, `enabled`） | 平台 `locked=true` 同码返回 403 `AGENT_SKILL_LOCKED`；长度 > 8,000 字或数量 > 50 条返回 422 `AGENT_SKILL_LIMIT_EXCEEDED` |
| `GET/POST/PATCH/DELETE /agent/memories` | 读 `workspace.chat`；写按 `scope` 校验 | L3 偏好记忆 CRUD + 启停（`scope: TENANT \| STORE`, `storeId?`, `category`, `memoryKey`, `content`, `weight`, `enabled`） | `TENANT` 仅 `tenant_owner` 可写；`STORE` 仅老板与本店店长可写，越权 403 |

##### 2. 管理端 API（`/api/v1/admin/agent/*`）

| 方法与路径 | 权限要求 | 核心输入 / 输出 | 关键约束与错误码 |
|---|---|---|---|
| `GET /agent/presets` & `POST /agent/presets` | `admin.agent.read` / `admin.agent.manage` | 列表查询 / 新建数字员工主记录 + 初始 v1 草稿 | `agentCode` 冲突 409 `AGENT_PRESET_CODE_CONFLICT` |
| `PATCH /agent/presets/:agentCode` & `DELETE /agent/presets/:agentCode` | `admin.agent.manage` | 更新纯员工基础信息（`name`, `description`, `icon`, `category`, `status`）；软删除员工 | 仅管底层员工资产，不含商业套餐字段；删除 `orchestrator` 返回 422 `AGENT_PRESET_PROTECTED` |
| `POST /agent/presets/:agentCode/versions` | `admin.agent.manage` | 创建新 `DRAFT` 版本（`systemPrompt`, `modelProfileKey`, `allowedTools`, `boundSkillCodes`, `harnessPolicy`, `hitlActionOverrides`） | `harnessPolicy` 入库前经 `resolveHarnessRunPolicy` 钳制 |
| `POST /agent/presets/:agentCode/versions/:version/publish` | `admin.agent.manage` | 正式发布或一键回滚（将目标版本置为 `PUBLISHED`，旧 `PUBLISHED` 置为 `ARCHIVED`） | 已发布版本内容不可变；全量写管理端审计日志 |
| `POST /agent/presets/:agentCode/versions/:version/canary` | `admin.agent.manage` | 激活/更新唯一灰度版（`canaryPercent: 0..100`, `canaryTenantIds?: TenantId[]`）或下线灰度 | 事务内原子切换确保单员工最多 1 个 `CANARY` |
| `GET/POST/PATCH/DELETE /agent/skills` | `admin.agent.read` / `admin.agent.manage` | 维护 `PLATFORM` / `INDUSTRY` Skill（含 `locked` 开关） | 写入 `tenant_id = PLATFORM_TENANT_ID` |
| `GET /agent/sessions/:sessionId/replay` | `admin.agent.read` | Query: `tenantId`（必填定位目标租户）；返回脱敏后的完整时间轴事件、Run 摘要与 HITL diff | 自动执行手机号/证件/密钥脱敏；绝不暴露原文 |
| `POST /agent/sessions/:sessionId/fork` | `admin.agent.manage` | Body: `{ tenantId, fromStepIndex, presetVersion?, thinkingMode?, overrideUserText? }`；返回沙箱复现结果 | 强制 `dryRun=true` + 计费归属 `PLATFORM_TENANT_ID`，不写商家表 |
| `GET /agent/observability` | `admin.agent.read` | Query: `from`, `to`, `granularity: hour \| day`, `tenantId?`, `agentCode?`, `presetVersion?`, `storeId?`；返回 `{ summary, series }`（4 维总览指标 + 按 `Asia/Shanghai` 时区分桶趋势序列） | `to - from > 30 天` 返回 422 |
| `POST /agent/runs/:runId/kill` | `admin.agent.manage` | Body: `{ tenantId, reason }`；触发单 Run 强停 | 写 `ADMIN_KILLED` + Pub/Sub 广播，2s 内中止并写审计日志 |
| `GET/PUT /agent/circuit-breaker` | `admin.agent.read` / `admin.agent.manage` | 查询/配置 `TENANT` 或 `AGENT_PRESET` Redis 实时熔断开关（`targetType`, `targetId`, `enabled`, `reason`, `ttlSeconds?`） | 写 Redis 后 ≤ 100ms 全节点生效，全量写审计日志 |

##### 3. 内网协议扩展（`apps/api` → `apps/agent-worker`）

- `POST /internal/runs/dispatch`：`RunDispatchPayloadSchema` 增量新增可选字段 `presetVersion?: number` 与 `resumeContext?: HitlResumeContext`；当 `resumeContext` 存在时放宽 `userText` 允许为空串（`superRefine` 校验无 `resumeContext` 时 `userText.trim().length >= 1`）。
- `POST /internal/runs/fork`（新增）：鉴权沿用 `X-Internal-Token` 常量时间校验，接收 `{ traceId, adminUserId, sourceTenantId, sessionId, fromStepIndex, presetVersion?, thinkingMode?, overrideUserText? }`，在 Worker 内执行受控 Dry-Run 沙箱（超时上限 60s）并同步返回 `{ forkRunId, status, turnEndReason, finalText, events, dryRunIntercepts, usage }`。

---

### 2.2 配置变更

无新增外部密钥或第三方基础设施依赖，仅新增以下合理常量与可选环境变量：

| 配置项 | 当前用途与来源 | 默认值/缺失行为 | 生效时机 |
|---|---|---|---|
| `HITL_DEFAULT_TTL_MS` | 审批单默认有效期（`packages/shared/src/hitl-handoff.ts` 常量） | `24 * 60 * 60 * 1000`（24h） | 编译期常量 |
| `HITL_PROGRESSIVE_TRUST_THRESHOLD` | 触发渐进授权建议的连续原样批准次数 | `5` | 编译期常量 |
| `AGENT_MEMORY_TOKEN_BUDGET` | L3 偏好记忆层 3 注入 Token 预算硬上限 | `1000` | 编译期常量 |
| `AGENT_PRIVATE_SKILL_MAX_CHARS` / `MAX_COUNT` | 租户私有 Skill 单条字数与单租户数量上限 | `8000` / `50` | 编译期常量 |
| `AGENT_OBSERVABILITY_MAX_WINDOW_DAYS` | 4 维观测单次查询最大时间窗 | `30` | 编译期常量 |

---

### 2.3 分模块详细设计

#### 2.3.1 HITL 挂起恢复与行内改稿引擎

- **文件定位（严格对齐 `@lingshu/agent-runtime` 四层架构与 ≤ 300 行拆文件边界，DR-10/12/13/14）**：
  - `packages/agent-runtime/src/core/hitl-types.ts`（新增：独立承载 `HitlResumeContext`、`AgentToolGovernanceSpec`、`HitlCheckpointRef` 等零业务耦合核心类型，避免撑爆已达 299 行的 `core/types.ts`）
  - `packages/agent-runtime/src/core/tool-governance-registry.ts`（新增：零执行依赖的共享声明式 `AgentToolGovernanceRegistry`，供 `apps/api` 与 `apps/agent-worker` 共用，统一托管 `parameters` Zod Schema、`hitlLevel`、`actionType`、`requiredPermission`、`delegatable`、`complianceChannel`、`extractComplianceText`、`editableFieldDefs`、`isWriteExternal` 与可选 `meterKey`）
  - `packages/agent-runtime/src/core/tool-plane.ts`（修改：在 `ToolSpec` 扩展零业务依赖治理字段 `delegatable?`/`hitlLevel?`/`actionType?`/`isWriteExternal?`；调整前置校验顺序为 **`dryRun && spec.isWriteExternal` 拦截 → Zod 校验 → 非可代批工具前置 RBAC → 合规前置检查 → `hitlGate.evaluateBeforeTool` → 返回 `ALLOW` 后对可代批工具补执行 `assertPermission`**；新增 `executeApprovedTool` 与 `isPotentialHitlTool`）
  - `packages/agent-runtime/src/core/step-loop-tools.ts`（修改：按 L1 / 候选 HITL 分组先完成全部 L1 工具并写 `tool/result`；遇首个 `SUSPEND_HITL` 时除写入当前 `tc` 的 `PENDING_HITL_APPROVAL` 外，遍历同 step 剩余未执行候选工具补写 `DEFERRED_BY_HITL` `tool/result`；同步写入 `plugin:lingshu/hitl-suspended`（含 `approvalId`、`a2uiCard`）确保持久化不丢卡）
  - `packages/agent-runtime/src/core/resume-handler.ts`（新增：承接 `resumeContext` 恢复执行与 LITE 临时雇佣入口门禁，避免撑爆已达 298 行的 `core/engine.ts`）
  - `packages/agent-runtime/src/core/engine-prepare.ts` & `core/session-format.ts`（修改：`core/types.ts` 补齐 `'plugin:lingshu/hitl-suspended'` 与 `'plugin:lingshu/hitl-resumed'`；`engine-prepare.ts` 对 `resumeContext` 走独立分支——不写空 `user/message`，将审批执行结果或拒绝原因作为 `effectiveUserText` 传给 `assembleFiveLayerMessages`；`session-format.ts` 的 `eventToChatMessage` 将 `plugin:lingshu/hitl-resumed` 投影为结构化上下文消息保证跨轮记忆连续，`projectDisplayMessages` 将 `plugin:lingshu/hitl-suspended` 还原为 `a2uiSurfaces` 并投影审批结果）
  - `packages/agent-runtime/src/ports/extension-ports.ts` & `adapters/db-hitl-gate.ts`（修改/新增：保持 972 `HitlGatePort.evaluateBeforeTool` 直接返回 `{ decision: 'SUSPEND_HITL', approvalId, a2uiCard, summary }` 契约，在 `HitlEvaluateInput` 补充可选 `hitlActionOverrides` 与 `checkpointRef`；`DbHitlGateAdapter` 内完成渐进授权判定 + 方案 A+ 去重 + `hitl_approvals` 落库 + A2UI 卡片构建）
  - `packages/agent-runtime/src/coordination/coalesce.ts`、`lua-scripts.ts` & `redis-coordinator.ts`（修改：`QueuedMessagePayload` 新增 `kind` / `role` / `resumeContext` / `presetVersion`；`lua-scripts.ts` 的 `LUA_FINISH_OR_DEQUEUE` 分段出队隔离 `HITL_RESUME` 与普通消息）
  - `apps/agent-worker/src/run-scheduler.ts`（修改：**移除 `HITL_SUSPENDED` 的 `skipDequeue`**，修正为 `skipDequeue: result.turnEndReason === 'USER_ABORTED' || result.turnEndReason === 'ADMIN_KILLED'`；`COALESCE_NEXT` 接力 `HITL_RESUME` 时透传审批人 `role`、写入 `presetVersion` 与 `resumedFromApprovalId` 并回填 `hitl_approvals.resume_run_id`；H-12 积分预检拦截排队 Resume 时推送清晰错误并保留审批单已批终态不重复扣费）
  - `apps/api/src/modules/agent/agent-hitl.service.ts`（新增：审批查询、`withLock` 串行裁决状态机、共享注册表 Zod + 980 复检、diff 计算、渐进授权计数、`pricing_meters` + `creditService.consumeDirect` 临时雇佣扣费、Resume 派发）
  - `apps/job-worker/src/handlers/hitl-approval-expiry.handler.ts`（新增：定时清扫超期 `PENDING` 审批单）
- **核心不变量与异常处理**：
  1. **门禁契约对称与可代批顺序（BR-02 / DR-10）**：`DbHitlGateAdapter.evaluateBeforeTool` 在门禁内部原子完成渐进授权检查、方案 A+ 去重、`hitl_approvals` 落库与 A2UI 卡片构建并返回 `{ decision: 'SUSPEND_HITL', approvalId, a2uiCard, summary }`。`core/tool-plane.ts` 先做 `dryRun` 与 Zod 校验，仅对 `!spec.delegatable` 工具前置执行 `assertPermission`，可代批工具（`delegatable: true`）放行至 `hitlGate.evaluateBeforeTool`：若返回 `ALLOW`（含渐进授权降级 L1）再补执行 `assertPermission`；若返回 `SUSPEND_HITL` 则直接挂起等待同租户/同门店上级代批，彻底消除 `store_operator` 触发可代批工具被前置 403 拦截的缺陷。
  2. **挂起必闭合 `tool_calls` 与审批卡持久化（BR-01 / DR-01 / DR-10）**：`core/step-loop-tools.ts` 先执行同 step 所有 L1 工具并写 `tool/result`；遇首个 `SUSPEND_HITL` 时除写当前 `tc` 的 `PENDING_HITL_APPROVAL` 外，遍历同 step 剩余未执行候选工具补写 `DEFERRED_BY_HITL` `tool/result`（100% 闭合，杜绝下轮 LLM 400）；同时写入 `plugin:lingshu/hitl-suspended`（含 `approvalId`、`a2uiCard`）并由 `projectDisplayMessages` 还原为展示消息的 `a2uiSurfaces`，确保刷新页面不丢审批卡。
  3. **Resume 独立上下文装配与跨轮记忆投影（DR-14）**：`core/engine-prepare.ts` 识别 `input.resumeContext` 后委托 `core/resume-handler.ts` 走独立分支：不写入空 `user/message`，直接将批准执行结果或拒绝原因作为 `effectiveUserText` 传入 `assembleFiveLayerMessages`（杜绝第 5 层残留空 `user` 消息报 LLM 400），并写入 `plugin:lingshu/hitl-resumed`；`core/session-format.ts` 的 `eventToChatMessage` 将 `plugin:lingshu/hitl-resumed` 投影为结构化上下文消息，确保 Resume 完成后的后续普通对话依然完整记住审批执行结果（不失忆）。
  4. **方案 A+ 并发去重与队列零误删（BR-01 / DR-02 / DR-12 / DR-14）**：挂起写库在 `withTenantTransaction` 内先作废同会话同 `actionType` 旧 `PENDING` 再 `INSERT` 新单（配合部分唯一索引）。`run-scheduler.ts` 移除 `HITL_SUSPENDED` 的 `skipDequeue`，保证挂起收尾瞬间已排队的普通消息不被 `DEL` 误删；`COALESCE_NEXT` 接力 `HITL_RESUME` 时透传审批人 `role`、`presetVersion` 与 `resumedFromApprovalId` 并回填 `hitl_approvals.resume_run_id`；若 972 H-12 续跑前积分预检发现余额耗尽/冻结，则释放锁/槽并向 SSE 推送清晰错误（`CREDIT_ACCOUNT_FROZEN` / `BILLING_INSUFFICIENT_CREDITS`），同时保留 `hitl_approvals` 已批状态与已付临时雇佣授权不回滚、不重复扣费。
  5. **行内改稿复检与防竞态扣费（BR-03 / BR-05 / DR-04 / DR-05）**：`decideApproval` 外层使用 `@lingshu/redis` `withLock(redis, ls:{tenantId}:hitl:decide:${approvalId}, ...)` 串行化单审批单裁决；`agent.temp_hire` 禁止 `APPROVED_WITH_EDITS`（422）；Zod 校验失败或 980 DFA（按工具 `complianceChannel ?? 'GENERAL'`）命中 `BLOCK` 时返回 422 且保持 `PENDING`；临时雇佣余额不足返回 402 且保持 `PENDING`。

#### 2.3.2 数据驱动数字员工与商业化套餐联动

- **文件定位（DR-11 / DR-13）**：
  - `packages/db/src/schema/agent.ts` & `packages/db/src/repositories/agent-preset.repo.ts`（新增，`*Platform` 跨租户读写 + 只读查询；`agent_presets` 含可选 `icon`，零商业化字段）
  - `packages/db/src/seeds/agent-presets.seed.ts`（新增：11 位官方员工幂等 Seed，**默认 `allowedTools` 显式包含 `'read_attachment'`（972 H-09）与 `'skill_load'`**，严禁回归破坏附件与 Spill 读取能力）
  - `packages/shared/src/agent.ts`（修改：972 H-14 已收口 `AgentSessionDto` 至 shared，增量扩展可选 `presetVersion?: number | null` 与 `tempHireRequired?: boolean`）
  - `packages/shared/src/catalog-pricing.ts`（`CatalogSkuPayloadSchema` 增量显式声明 `enabledAgents?: string[]`、`tempHireableAgents?: string[]`）
  - `packages/billing/src/domain/quota.ts`（`TenantEntitlementsSnapshot` & `buildTenantEntitlementsSnapshot` 增加 `customEnabledAgentsOverride?: boolean`；升级 `checkAgentAccess` 接收商业化域 `PlanAgentAccessPolicy`）
  - `packages/core-domains/src/subscription/domain/subscription.types.ts`（`extractPlanQuotaOverride` 提取 `_customEnabledAgentsOverride`）
  - `packages/shared/src/tenant.ts` & `apps/api/src/plugins/auth-guard.ts`（扩展 `TenantEntitlements` 透传 `canExecuteActiveAiTasks`、`allowTempHire`、`enabledAgents`、`customEnabledAgentsOverride`）
  - `apps/api/src/modules/subscription/subscription-manual.service.ts`（仅在显式定制 `enabledAgents` 时写入 `_customEnabledAgentsOverride: true`）
  - `apps/api/src/modules/agent/agent-session.service.ts`（修改：972 H-15 已拆出独立会话服务，`createSession` 接入 `presetResolver.exists` + `checkAgentAccess` + 确定性灰度选版写入 `preset_version`）
  - `apps/api/src/modules/agent/agent-preset.service.ts`（新增：管理端纯员工资产 CRUD/发布/灰度/回滚 + 商家端可用员工查询）
  - `packages/agent-runtime/src/ports/extension-ports.ts`、`core/types.ts`、`core/engine.ts` & `adapters/db-preset-resolver.ts`（修改/新增：统一 `ResolvedAgentPreset.presetVersion` 与 `opts.pinnedVersion` 为 `number`，同步更新 `createDefaultPresetResolverPort` 返回 `presetVersion: 1`，补齐 `boundSkillCodes?: readonly string[]` 与 `hitlActionOverrides?: Readonly<Record<string, HitlLevel>>`；`ExecuteAgentRunInput` 增加 `presetVersion?: number`，`core/engine.ts` 透传 `{ pinnedVersion: input.presetVersion }` 并向 `skillCatalog` 与 `pluginCtx` 注入 `boundSkillCodes` / `hitlActionOverrides`）
- **核心逻辑**：
  1. **确定性灰度分桶**：`selectPresetVersion(preset, tenantId)` 逻辑：若 `canaryVersion` 存在且（`canaryTenantIds.includes(tenantId)` 或 `computeCanaryBucket(tenantId, preset.agentCode) < preset.canaryPercent`）则选 `canaryVersion`，否则选 `publishedVersion`。
  2. **代际保留与执行器装配（DR-07 / DR-11）**：`agent-session.service.ts` 的 `createSession` 解析并锁定 `presetVersion` 写入 `agent_sessions.preset_version`；每轮 `agent_runs` 同步冗余写入 `preset_version`；`core/engine.ts` 调 `presetResolver.resolve(input.ctx, agentCode, { pinnedVersion: input.presetVersion })` 返回完整 `ResolvedAgentPreset`（`presetVersion: number`），驱动 `pluginCtx.modelProfileKey`（缺省 `'chat.default'`）、`skillCatalog.buildCatalogSummary(ctx, agentCode, { boundSkillCodes: preset.boundSkillCodes })`、`resolveHarnessRunPolicy({ ...preset.harnessPolicy, ...input.policy })` 及 `pluginCtx.state` 中的 `hitlActionOverrides`。
  3. **商业化套餐正向关联与全链路透传（D7 / DR-03）**：`agent_presets` 仅维护纯员工能力资产；商业化域 985 `catalog_skus.payload` 正向维护 `enabledAgents` / `tempHireableAgents`，管理端更新后原子 `INCR ls:sys:catalog:plan_agents_ver` 秒级生效；企业版仅显式定制 `enabledAgents` 时写入 `_customEnabledAgentsOverride: true` 并全链路透传。

#### 2.3.3 三层 Skill Plane 与按需披露

- **文件定位（DR-11 / DR-13）**：
  - `packages/db/src/repositories/agent-skill.repo.ts`（新增：租户 `TenantTx` + 平台 `PlatformTx` 仓储）
  - `packages/agent-runtime/src/ports/extension-ports.ts`（修改：`SkillCatalogPort.buildCatalogSummary(ctx, agentCode, opts?: { readonly boundSkillCodes?: readonly string[] })`）
  - `packages/agent-runtime/src/adapters/db-skill-catalog.ts`（新增：`SkillCatalogPort` 生产实现 + 纯函数 `resolveEffectiveSkills`）
  - `packages/agent-runtime/src/adapters/builtin-tools.ts`（修改：新增内置 `skill_load` 工具，与 972 H-09 `read_attachment` 并列装配）
  - `apps/api/src/modules/agent/agent-skill.service.ts`（新增：管理端平台/行业 Skill + 商家端私有 Skill CRUD）
- **核心逻辑**：
  1. **双事务强隔离查询**：运行时分别在 `withTenantTransaction(db, PLATFORM_TENANT_ID, ...)` 与 `withTenantTransaction(db, ctx.tenantId, ...)` 查询有效 Skill，经 `resolveEffectiveSkills` 按 `TENANT > INDUSTRY > PLATFORM` 合并（若 `PLATFORM` 行 `locked=true` 则忽略下层覆写；写入接口前置拒绝返回 403 `AGENT_SKILL_LOCKED`）。当 `opts?.boundSkillCodes` 显式配置为 `[]` 时，严格过滤不加载任何平台/行业 Skill（仅保留租户私有 Skill），仅在 `undefined` 时不限制（DR-08）。
  2. **渐进式披露**：`buildCatalogSummary` 仅输出按 `skillCode` ASCII 升序排列的 `skillCode | title | summary` 目录摘要注入 `core/context.ts` 层 2；模型推理需要具体方法论时调用内置 `skill_load({ skillCode })` 加载完整 `content`。

#### 2.3.4 L3 租户偏好记忆与渐进授权状态

- **文件定位（DR-13）**：
  - `packages/db/src/repositories/tenant-agent-memory.repo.ts`（新增：`TenantTx` 显式 `tenantId` 仓储）
  - `packages/agent-runtime/src/adapters/db-memory-slot.ts`（新增：`MemorySlotPort` 生产实现 + 确定性裁剪纯函数）
  - `apps/api/src/modules/agent/agent-memory.service.ts`（新增：偏好记忆 CRUD + 渐进授权配置 API）
- **核心逻辑**：
  1. **双作用域权限收口**：写入 `TENANT` 级记忆强制校验 `ctx.role === 'tenant_owner'`；写入 `STORE` 级记忆校验 `tenant_owner` 或（`store_manager` 且 `input.storeId === ctx.storeId`），单店租户下前端可省略 `storeId` 默认落 `TENANT`。
  2. **混合模型与层 3 静态快照注入**：`tenant_agent_memories` 采用“**默认全局共享 + 可选单员工限定**”混合模型——普通偏好记忆（`TONE`/`TABOO`/`HABIT`/`PROFILE`）默认 `agent_code = NULL`，支持按需指定 `agent_code`；`buildMemorySummary(ctx, agentCode)` 过滤 `enabled = true` 且 `category !== 'PROGRESSIVE_TRUST'`，按 `(scope === 'STORE' ? 0 : 1)` ASC、`(agentCode ? 0 : 1)` ASC、`weight` DESC、`id` ASC 确定性排序并严格裁剪在 `1000` Tokens 预算内（不含时间戳或动态衰减分值），保障 `core/context.ts` 的 `stablePrefixHash` 多轮 100% 稳定。
  3. **渐进授权状态机**：复存在 `tenant_agent_memories`（`category = 'PROGRESSIVE_TRUST'`、`scope = 'STORE'`、`agent_code` 必填、`memoryKey = actionType`），由 `AgentHitlService` 在审批事务内原子更新计数；显式确认 API 严禁 `L3_STRONG_APPROVAL` 降级（返回 422）。

#### 2.3.5 回放/Fork 沙箱、4 维观测与 Kill Switch

- **文件定位（DR-12 / DR-13 / DR-14）**：
  - `packages/agent-runtime/src/adapters/session-replay.ts`（新增：只读 `SessionReplayQueryPort` + `redactSensitiveData` 脱敏纯函数）
  - `packages/agent-runtime/src/adapters/fork-sandbox.ts`（新增：Dry-Run Fork 沙箱执行器，独立文件控制 ≤ 300 行，显式注入只读 `ArchiveStorePort` 隔离 972 H-13 COS 清理）
  - `packages/agent-runtime/src/coordination/circuit-breaker.ts`（新增：租户/Preset Redis 实时熔断读写与 `assertNotCircuitOpen`，避免撑爆已达 292 行的 `coordination/redis-coordinator.ts`）
  - `packages/agent-runtime/src/adapters/circuit-breaker.plugin.ts`（新增：实现 `AgentHarnessPlugin` 的 `beforeRun` + `beforeStep`，零侵入接入熔断校验，不修改 `core/step-loop.ts`）
  - `packages/agent-runtime/src/core/types.ts`、`core/run-scope.ts`、`core/engine.ts`、`core/engine-helpers.ts` & `coordination/redis-coordinator.ts`（修改：全链路补齐 `ADMIN_KILLED` 5 处断层）
  - `apps/agent-worker/src/internal-server.ts`、`run-scheduler.ts` & `worker-app.ts`（修改：新增 `POST /internal/runs/fork`、`run-scheduler.ts` 修复 `onPubSubMessage` / `skipDequeue` / `COALESCE_NEXT`、`worker-app.ts` 装配 DB Adapters 与 `createCircuitBreakerPlugin`）
  - `packages/db/src/repositories/agent-observability.repo.ts`（新增：`*Platform` 4 维实时聚合 SQL 仓储）
  - `apps/api/src/modules/agent/agent-ops.service.ts` & `admin-agent.routes.ts`（新增：回放/Fork、4 维观测、Kill Switch、Preset/Skill 管理端路由）
- **核心逻辑**：
  1. **脱敏回放**：`SessionReplayQueryPort.getReplayTimeline(tenantId, sessionId)` 拉取 PG 会话/Run/审批记录与 COS `JSONL.zstd` 解压事件，经 `redactSensitiveData` 递归脱敏大陆手机号、身份证号、Bearer/sk- 密钥与敏感键名。
  2. **Dry-Run Fork 沙箱与 H-13 COS 清理隔离（DR-14）**：`adapters/fork-sandbox.ts` 切片 `events.slice(0, fromStepIndex)` 作为历史上下文，调用 `createAgentRuntimeEngine` 时**强制注入只读 `ArchiveStorePort`**（`loadSessionArchive` 返回切片后的内存归档，`saveSessionCheckpoint` 为纯 no-op 返回 `{ saved: false, nextVersion: expectedVersion }`）+ `NoopMetricsRecorderPort` + `skipLockCheck: true` + `publishToStream: false` + `dryRun: true` + `billingTenantId: PLATFORM_TENANT_ID`，从架构层面 100% 阻断写入生产 PG/COS 或触发 972 H-13 旧检查点异步删除逻辑；`core/tool-plane.ts` 拦截全部 `isWriteExternal=true` 工具返回模拟回执并汇总 `dryRunIntercepts`。
  3. **4 维观测实时聚合（DR-09）**：单次查询强制校验 `to - from <= 30 天`（否则 422）；通过两组复合索引聚合查询分别产出 `summary` 与 `series`（按 `granularity: hour | day` 经 `date_trunc($granularity, created_at AT TIME ZONE 'Asia/Shanghai')` 分桶），在应用层按桶键对齐合并返回，零大表 JOIN。
  4. **两级 Kill Switch 与 5 处 `ADMIN_KILLED` 断层修复（DR-06 / DR-12 / DR-13）**：
     - 单 Run 强停：`coordinator.requestAdminKill({ tenantId, sessionId, runId })` 写 `'ADMIN_KILLED'` 到 `agentRunCancelKey` 并广播至 `agentRunCancelChannel`；同步补齐 5 处真实代码断层：
       1. `core/types.ts` & `core/run-scope.ts`：`abortWithReason` 扩展 `'ADMIN_KILLED'`，新增 `isAdminKilled()`，`onParentAbort` 显式透传 `'ADMIN_KILLED'`（防止落入 `'PARENT_ABORTED'` 被误判为 `TIMEOUT`）；
       2. `core/types.ts`（`RunCoordinationPort`）& `coordination/redis-coordinator.ts`：新增 `getCancelReason(tenantId, runId): Promise<'USER_ABORTED' | 'ADMIN_KILLED' | null>`（兼容旧值 `'1'` → `'USER_ABORTED'`），`core/engine.ts` 入口取消检查与 `core/engine-helpers.ts` Watchdog 改用 `getCancelReason()` 精确触发 `scope.abortWithReason(reason)`；
       3. `core/engine-helpers.ts`：`resolveScopeAbortReason` 增加 `scope.isAdminKilled()` 分支返回 `{ turnEndReason: 'ADMIN_KILLED', abortTiming: guard.currentAbortTiming() }`；`finalizeTurnOutput` 对 `ADMIN_KILLED` 调用 `guard.markRemainingAsWasted()` 将本次消耗全部计为 `wastedCredits`；`resolveRunTerminalAppError` 新增 `ADMIN_KILLED` 映射为 `AppError('AGENT_ADMIN_KILLED', 499/503)` 经 972 H-07 `SseEvent.error` 下发；
       4. `core/engine.ts`：`finalStatus` 映射包含 `turnEndReason === 'ADMIN_KILLED' ? 'ABORTED'`；
       5. `apps/agent-worker/src/run-scheduler.ts`：`onPubSubMessage(channel, message)` 读取 `message` 区分 `'ADMIN_KILLED'` 与 `'USER_ABORTED'`；`skipDequeue` 修正为 `result.turnEndReason === 'USER_ABORTED' || result.turnEndReason === 'ADMIN_KILLED'`（**移除 `HITL_SUSPENDED`**）。
     - 租户/Preset 熔断：`coordination/circuit-breaker.ts` 读写 Redis 熔断开关（支持可选 `EX ttlSeconds`）；`apps/api` 入口（`sendMessage`/`decideApproval`）直接校验；`apps/agent-worker` 通过 `adapters/circuit-breaker.plugin.ts`（`AgentHarnessPlugin` 的 `beforeRun` + `beforeStep`）零侵入校验，命中即抛 503 `AGENT_CIRCUIT_OPEN`。

---

### 2.4 供评审的代码设计（for review check）

因本 Feature 涉及 5 个核心模块的契约扩展、DDL/Schema、状态机与并发控制骨架，完整代码设计已独立沉淀至同目录附录 [**CODE_DESIGN.md**](CODE_DESIGN.md)，正文仅列出评审重点索引：

| 模块 | 评审重点与核心不变量 | 附录定位 |
|---|---|---|
| **1. 共享契约与计费权益** | `AiAgentCodeSchema` 去硬编码与 `OfficialAiAgentCode` 分离、`hitl_approval`/`temp_hire_confirm` A2UI 扩展、`checkAgentAccess` 套餐动态联动与 `_customEnabledAgentsOverride` 精准覆写 | [CODE_DESIGN.md §1](CODE_DESIGN.md#1-共享契约与商业化套餐联动) |
| **2. ToolPlane 与 HITL 挂起/恢复** | 可代批跳过前置 403、并行工具 L1 优先执行与首个 L2/L3 挂起、方案 A+ 去重、`APPROVED_WITH_EDITS` Zod + 980 按渠道复检与 `PENDING` 保护、Resume 写锁 `QUEUE_COALESCE` 排队与双审计 | [CODE_DESIGN.md §2](CODE_DESIGN.md#2-toolplane-与-hitl-挂起恢复引擎) |
| **3. Preset 灰度/代际与三层 Skill/L3 记忆** | 确定性灰度分桶算法、`agent_skills` 双事务 `PLATFORM_TENANT_ID` + `locked` 合并纯函数、`tenant_agent_memories` 确定性排序 + 1000 Token 预算裁剪（零时间戳保 Cache） | [CODE_DESIGN.md §3](CODE_DESIGN.md#3-preset-灰度三层-skill-与-l3-记忆) |
| **4. 回放脱敏、Dry-Run Fork 与 Kill Switch** | `SessionReplayQueryPort` 脱敏与 Dry-Run 拦截器、`ADMIN_KILLED` 复用 Cancel 通道、租户/Preset 实时熔断与 4 维聚合 SQL 骨架 | [CODE_DESIGN.md §4](CODE_DESIGN.md#4-回放-fork-沙箱4-维观测与-kill-switch) |

---

## 3. 风险评估

| 风险与触发条件 | 影响 | 缓解措施 | 验证方式 |
|---|---|---|---|
| **审批并发点击 / 审批瞬间会话写锁被普通对话占用** | 可能重复执行外部工具、重复扣临时雇佣费或无谓报 409 | 裁决接口强制 `decision_idempotency_key` 唯一索引 + 乐观更新 `WHERE status='PENDING'`；写锁忙时走 `QUEUE_COALESCE` 排队等待并由 `LUA_FINISH_OR_DEQUEUE` 原子接力 | 真机 PG + Redis 并发竞态集成测试（AC-01/02） |
| **行内改稿绕过合规或破坏工具入参结构** | 改稿文案含违禁词外发或工具执行崩溃 | 裁决服务强制串联「原工具 Zod 校验 → 980 按渠道 DFA 复检」，任一失败保持 `PENDING` 返回 422 | 真实 PG + 980 Compliance 集成测试（AC-02） |
| **多租户隔离泄漏（平台/行业 Skill 或管理端回放）** | 跨租户数据越权访问或触发运行时 SQL 守卫熔断 | `agent_skills` 沿用 976 `PLATFORM_TENANT_ID` + `FORCE RLS` 双事务合并；管理端全用 `*Platform` + `PlatformTx`；执行 `pnpm check:constraints` 静态门禁 | `pnpm check:constraints` + RLS 跨租户隔离集成测试（AC-07/08/09） |
| **4 维观测大时间窗全表扫描拖垮主库** | 管理端查询超时影响线上商家对话 | 接口硬校验 `to - from <= 30 天`（超限 422）；`agent_runs` 冗余 `preset_version` + 建复合索引消除 JOIN | SQL `EXPLAIN` 索引覆盖验证 + 边界测试（AC-09） |
| **Fork 沙箱误触发外部写工具、误删生产 COS 归档或扣商家积分** | 生产外部渠道误发、触发 972 H-13 删除生产 COS 检查点或污染商家账单 | `core/tool-plane.ts` 对 `dryRun=true && isWriteExternal=true` 硬拦截；`adapters/fork-sandbox.ts` 强制注入只读 `ArchiveStorePort`（`saveSessionCheckpoint` 为 no-op）+ `NoopMetricsRecorderPort` + `skipLockCheck: true` + `publishToStream: false` + `PLATFORM_TENANT_ID` 计费 | Fork 沙箱隔离集成测试断言生产 `archiveVersion` 与 COS 对象未被修改/删除（AC-09） |

---

## 4. 兼容性考量

| 端与版本/协议组合 | 是否兼容及依据 | breaking change / 旧端行为 | 是否需配套发版与上线顺序 |
|---|---|---|---|
| **972 既有 `agent_sessions` / `agent_runs` 历史数据** | 向后兼容：新增 `preset_version`、`resumed_from_approval_id` 均为可空列，`temp_hired_agents` 默认 `'[]'::jsonb` | 无 breaking change；历史会话 `preset_version=NULL` 时默认读取当前 `PUBLISHED` 版本 | 先执行迁移 `0018` 与 11 位官方员工幂等 Seed，再发布 `agent-worker`、`job-worker`、`api` |
| **既有 `checkAgentAccess` 与企业定制快照** | 向后兼容：`planAgentPolicy` 为可选参数，缺失时沿用旧逻辑；旧快照缺 `_customEnabledAgentsOverride` 时按 985 套餐配置实时联动 | 无 breaking change | 同步更新 `@lingshu/shared`、`@lingshu/billing`、`apps/api` |
| **980 `a2ui-catalog.ts` 既有业务卡校验测试** | `hitl_approval` 新增字段均为可选；`temp_hire_confirm` 将 `handoffId` 改为可选并新增 `approvalId`（首期研发一步到位更新单测） | 需同步更新 `packages/shared/src/a2ui-hitl-handoff.test.ts` 中 `temp_hire_confirm` 用例 | 同仓一步到位更新，无旧端兼容包袱 |

---

## 5. 任务分解

| 任务 | 关联模块/决策 | 变更文件（新增/修改/删除） | 前置依赖 | 交付物与验收条件 |
|---|---|---|---|---|
| **T1：共享契约、权限包与计费全链路透传** | FR-13, D7, DR-03/11/12 | 修改：`packages/shared/src/ids.ts`, `hitl-handoff.ts`, `agent.ts`（扩展 `AgentSessionDto` 含 `presetVersion`/`tempHireRequired`、`ADMIN_KILLED`）, `permissions.ts`, `a2ui-catalog.ts`, `errors.ts`（含 `AGENT_ADMIN_KILLED`）, `tenant.ts`, `jobs.ts`, `subscription-views.ts`, `catalog-pricing.ts`；`packages/billing/src/domain/quota.ts`；`packages/core-domains/src/subscription/domain/subscription.types.ts`；`apps/api/src/modules/subscription/subscription-manual.service.ts`, `apps/api/src/plugins/auth-guard.ts` | 无 | 新增枚举/ID/错误码/权限码/RedisKeys/JobName；`CatalogSkuPayloadSchema` 正向声明 `enabledAgents`/`tempHireableAgents`；补齐 `_customEnabledAgentsOverride` 与 `TenantEntitlements` 全链路透传；`checkAgentAccess` 单测与既有 `shared`/`billing` 单测全绿 |
| **T2：数据库迁移 0018、Drizzle Schema、仓储与官方员工 Seed** | FR-01/06/08/09/11, D3, D6, DR-11 | 新增：`packages/db/migrations/0018_agent_hitl_presets_skills_memories.sql`, `packages/db/src/repositories/hitl-approval.repo.ts`, `agent-preset.repo.ts`, `agent-skill.repo.ts`, `tenant-agent-memory.repo.ts`, `agent-observability.repo.ts`, `packages/db/src/seeds/agent-presets.seed.ts`（11 位官方员工默认 `allowedTools` 显式包含 `'read_attachment'` 与 `'skill_load'`）；修改：`packages/db/src/schema/agent.ts`, `packages/db/src/repositories/agent-session.repo.ts`, `agent-run.repo.ts`, `packages/db/src/index.ts` | T1 | 真机执行迁移 0018 与幂等 Seed 通过；验证 972 H-09 `read_attachment` 能力无回归；`pnpm check:constraints`（T1/T2/零物理外键/全中文 COMMENT）全绿 |
| **T3：`@lingshu/agent-runtime` 内核、协调层与生产级 Adapter 升级** | FR-01~04, FR-08~10, FR-12, D1~D6, DR-10~14 | 新增：`packages/agent-runtime/src/core/hitl-types.ts`, `core/resume-handler.ts`, `core/tool-governance-registry.ts`, `coordination/circuit-breaker.ts`, `adapters/db-hitl-gate.ts`, `adapters/db-preset-resolver.ts`, `adapters/db-skill-catalog.ts`, `adapters/db-memory-slot.ts`, `adapters/circuit-breaker.plugin.ts`, `adapters/session-replay.ts`, `adapters/fork-sandbox.ts`；修改：`ports/extension-ports.ts`（`presetVersion: number` + `opts.pinnedVersion: number` + `boundSkillCodes`/`hitlActionOverrides` + `HitlEvaluateInput`）, `core/types.ts`, `core/run-scope.ts`, `core/tool-plane.ts`, `core/step-loop-tools.ts`, `core/engine.ts`, `core/engine-prepare.ts`, `core/engine-helpers.ts`, `core/session-format.ts`, `coordination/lua-scripts.ts`, `coordination/coalesce.ts`, `coordination/redis-coordinator.ts`, `adapters/builtin-tools.ts`, `adapters/executor-facade.ts`, `index.ts` | T1, T2 | 所有文件 ≤ 300 行且 `core/` 零业务域直接依赖；`ToolPlane` 可代批跳过前置 403、`step-loop-tools.ts` 多工具 L1 优先+全闭合+审批卡持久化、`engine-prepare.ts` Resume 独立分支 + `session-format.ts` 投影、`ADMIN_KILLED` 5 处断层全闭环、Fork 沙箱只读 `ArchiveStorePort` 隔离 H-13、`circuit-breaker.plugin.ts` 经 `AgentHarnessPlugin` 接入；纯函数与真机集成测试全绿 |
| **T4：`agent-worker` 与 `job-worker` 宿主装配** | FR-01/02/10/12, D1/D4/D5, DR-12/13/14 | 新增：`apps/job-worker/src/handlers/hitl-approval-expiry.handler.ts`；修改：`apps/agent-worker/src/internal-server.ts`, `run-scheduler.ts`, `worker-app.ts`；`apps/job-worker/src/worker-app.ts` | T2, T3 | `worker-app.ts` 装配 DB Preset/Skill/Memory/HITL Adapter 与 `createCircuitBreakerPlugin`；`RunDispatchPayloadSchema` 放宽 `resumeContext` 场景 `userText`；`run-scheduler.ts` 移除 `HITL_SUSPENDED` 的 `skipDequeue` + `onPubSubMessage` 区分 `ADMIN_KILLED` + `COALESCE_NEXT` 透传审批人 `role`/`presetVersion`/`resumedFromApprovalId` 并回填 `hitl_approvals.resume_run_id` + H-12 积分预检拦截处理；`POST /internal/runs/fork` 就绪；Job Worker 注册超时审批清扫任务 |
| **T5：`apps/api` 商家端与管理端服务及双域路由** | FR-02~12, D1/D3/D5/D7, DR-11/15 | 新增：`apps/api/src/modules/agent/agent-hitl.service.ts`, `agent-preset.service.ts`, `agent-skill.service.ts`, `agent-memory.service.ts`, `agent-ops.service.ts`, `admin-agent.routes.ts`；修改：`apps/api/src/modules/agent/agent-session.service.ts`（接入 `presetResolver.exists` + `checkAgentAccess` + 确定性灰度写 `preset_version`）, `agent.service.ts`, `agent-worker.client.ts`, `merchant-agent.routes.ts`, `apps/api/src/app.ts` | T2, T3, T4 | 商家端 `/api/v1/merchant/agent/*` 与管理端 `/api/v1/admin/agent/*` 全量路由就绪；`decideApproval` 加 `withLock`、复用 `AgentToolGovernanceRegistry`、`agent.temp_hire` 权限定 `workspace.chat` 且禁改稿并接 `pricing_meters` + `consumeDirect`；观测接口返回 `summary + series` |
| **T6：真机 PG+Redis 全链路集成验证与清理** | AC-01 ~ AC-09, NFR-01 ~ NFR-03, DR-10~15 | 新增：`apps/api/test/agent-hitl-presets-skills-replay.pg-redis.integration.test.ts`（通过共享 `AgentToolGovernanceRegistry` 注册受控测试级 L2/L3 工具桩）；更新：`packages/shared/src/a2ui-hitl-handoff.test.ts` | T1~T5 | 传入本地真机 PG + Redis 连接串跑通 AC-01 ~ AC-09，并显式覆盖 972 加固回归断言：(1) 单步并发 `[L1, L2, L1]` 挂起后 `tool/result` 100% 闭合且下轮不报 LLM 400；(2) `store_operator` 触发可代批 L2 不被前置 403 拦截且刷新 `GET /sessions/:id` 审批卡不丢失；(3) 挂起收尾期间排队消息不被 `run-scheduler.ts` 清空；(4) `ADMIN_KILLED` 准确落库 `wastedCredits=consumedCredits` 并经 H-11 `AgentSseStreamHub` 下发 `SseEvent.error`（同步断言 `hitl_approval` + `done(HITL_SUSPENDED)` 实时帧）；(5) 官方员工 Seed 启用后仍可调用 H-09 `read_attachment`；(6) Fork 沙箱执行后生产 `archiveVersion` 与 COS 对象零修改/零删除；`afterAll` 零残留清理、`pnpm check:constraints` 与 `pnpm typecheck` 全绿 |
