# 全域合规闸门、词库底座与双轨 A2UI/HITL 契约 技术方案

> Feature：980 | 有效需求来源：[spec/PRD.md](../spec/PRD.md)（v2） | Profile：`standard` | 模板：`mai-specs/_templates/TECH_DESIGN.tmpl.md` | 代码基线：`main @ 9d6f1ba` | 状态：待复评（已按 [design_review.md](../review/design_review.md) 修复 DR-01~DR-08）

[返回需求简报](../BRIEF.md) · [查看产品规格](../spec/PRD.md) · [查看代码设计附录](CODE_DESIGN.md)

## 需求依据与验收

本方案以 [spec/PRD.md](../spec/PRD.md)（v2）为唯一有效需求来源，完整承接 `FR-01` ~ `FR-13`、`CHG-01` ~ `CHG-02`、`BR-01` ~ `BR-10`、`NFR-01` ~ `NFR-05` 与验收标准 `AC-01` ~ `AC-11`。本 Feature 为 Wave 2（W2-2）底座，不涉及 `web-merchant` / `web-admin` 前端页面与 React 渲染器实现，也不引入真实外部 LLM / 轻量决策模型付费 SDK 依赖（留待 W2-3 `llm-runtime` 通过本方案暴露的 Port 统一接入）。

## 1. 方案概述

### 1.1 设计目标和设计原则

- **设计目标**：
  1. 新建零框架耦合的纯领域包 `packages/compliance`，交付高性能抗变体/防误杀多词库 DFA 引擎、结构化多字段检查、触达时段与 AI 标识校验、分层改写与二次 DFA 复检闭环、双层可进化改写候选池及面向 W2-3 的三个标准扩展 Port；
  2. 在 `packages/db` 落地 4 张合规与进化持久化表（`0012_compliance_guard_and_evolution.sql`，零物理外键 + 显式 `ownerScope` + 代码硬编码过滤 + `FORCE RLS` 双保险 + 全量中文 `COMMENT`）与幂等基础 Seed，直接复用现有 `audit_logs` 与 `storage_files`；
  3. 在 `packages/shared` 定稿 **A2UI v1.0** 协议、固定 `catalogId`（`lingshu.basic` / `lingshu.business`）组件目录注册表、`A2UIMixedStreamParser` 交错流式解析器、统一安全黑名单与防篡改护栏、分级 HITL 及生产级跨 Agent Handoff SSOT 契约，并清理旧占位 `a2ui.block`；
  4. 在 `apps/api` 注册合规资质私有文件场景（业务简称 `compliance_qualification`，底层 `FileScenePolicyRegistry` 注册键 `bizDomain: 'compliance', bizScene: 'qualification_doc'`），交付物理隔离的管理端 `/api/v1/admin/compliance/*` 与商家端 `/api/v1/merchant/compliance/*` API；同步更新 `.agents/skills/lingshu-ui-ux/references/a2ui-patterns.md`。
- **复用与硬约束**：
  - 复用 `packages/shared` 的 `TENANT_INDUSTRIES`、`AI_AGENT_CATALOG`、`ApiResult`/`PagedResult`、`AppError`、`RedisKeys`、`TenantContext`、`assertPermission`；
  - 复用 `packages/db` 的 `withTenantTransaction`、`auditRepository.append`（写入现有 `audit_logs`）与 `storage_files`；
  - 复用 `apps/api` 的 `FileScenePolicyRegistry`（993）注册合规资质证件私有直传；
  - 严格遵守无状态服务、全环境真 PG/Redis 中间件（禁 in-memory 假库）、事务外 I/O、零物理外键、零外部品牌词、零紫色语义约束。

### 1.2 整体架构

```mermaid
flowchart TB
    subgraph Shared["packages/shared (SSOT 跨端契约层)"]
        S1["compliance.ts\n合规枚举/DTO/错误码/ID"]
        S2["a2ui.ts + a2ui-catalog.ts\nA2UI v1.0 / Catalog / 黑名单护栏"]
        S3["a2ui-stream-parser.ts\nA2UIMixedStreamParser 状态机"]
        S4["hitl-handoff.ts\n分级 HITL & 生产级 Handoff 契约"]
        S5["realtime.ts / permissions.ts\nSSE a2ui.surface & 权限包"]
    end

    subgraph Compliance["packages/compliance (纯领域引擎与 Port)"]
        C1["domain/normalizer.ts\n抗变体归一化 + 原文区间映射"]
        C2["domain/dfa-engine.ts\n多词库 DFA + 词边界/安全词组防误杀"]
        C3["domain/policy-checks.ts\n触达时段(UTC+8) + AI 标识校验"]
        C4["domain/evolution.ts\n词级准入 + Wilson 采纳率 + 防抖晋升"]
        C5["guard.service.ts\n多字段检查 + 分层改写 + 二次复检闭环"]
        C6["cache/versioned-snapshot.ts\nRedis 版本热刷新 + 本地降级快照"]
        C7["ports/*\nRewrite / SemanticReview / CandidateScorer / AuditSink"]
    end

    subgraph DB["packages/db (持久化层)"]
        D1["schema/compliance.ts\n4 张表 + 0012 迁移 + Seed"]
        D2["repositories/compliance.repository.ts\n显式 ownerScope+tenantId & *Platform"]
        D3["既有复用\naudit_logs + storage_files"]
    end

    subgraph API["apps/api/src/modules/compliance"]
        A1["admin-compliance.routes.ts\n/api/v1/admin/compliance/*"]
        A2["merchant-compliance.routes.ts\n/api/v1/merchant/compliance/*"]
        A3["compliance.service.ts\n编排治理/自检/改写/反馈 + 写 audit_logs"]
    end

    Compliance --> Shared
    DB --> Shared
    API --> Compliance
    API --> DB
    API --> Shared
```

### 1.3 关键决策与 Review 索引

| 决策 | 推荐及理由 | 代价与备选 | 确认状态 | 详情 |
|---|---|---|---|---|
| 词库归属区分方式 | 显式 `owner_scope`（`PLATFORM` / `TENANT`）+ 代码硬编码 `WHERE` 过滤 + PG `FORCE RLS` 双保险，杜绝 `tenant_id IS NULL` 语义歧义与中间件单点依赖 | 表多 1 列枚举与 1 条 CHECK 约束；备选仅靠 `tenant_id IS NULL` 易在复杂联查漏判 | 已确认 | §2.1.1 / [CODE_DESIGN.md §2](CODE_DESIGN.md) |
| DFA 抗变体与防误杀 | 归一化阶段同步构建 `normToOrigStart[]` / `normToOrigEnd[]` 索引表；词条支持 `CONTAINS`/`WORD_BOUNDARY` 及 `safe_phrases` 排除列表 | 每次检查多一次线性扫描映射数组（2,000 字 < 1ms）；备选正则回溯易 ReDoS 且难映射原文区间 | 已确认 | §2.3.2 / [CODE_DESIGN.md §3](CODE_DESIGN.md) |
| 静态库自进化机制 | 词级短语准入 + 租户/平台双层候选池 + Wilson 采纳率反馈 + 达阈值异步调 `RewriteCandidateScorerPort`（支持 `Choice/Noul/Score` 校准概率原语）+ `+10%` 防抖晋升 + 租户 `ACTIVE` 通用词同步 upsert 平台候选池 | 新增 1 张候选表与 1 个反馈接口；备选无门槛直接入全局库会导致跨租户语境污染 | 已确认 | §2.1.1 / §2.3.2 |
| A2UI v1.0 交错流式渲染 | 固定 `catalogId`（`lingshu.basic` / `lingshu.business`）+ 向下兼容 `catalogVersion`；沉淀 `A2UIMixedStreamParser` 消费文本+`<a2ui>` JSONL 混合流，逐行护栏后推 SSE `a2ui.surface` | LLM 需遵循 `<a2ui>` 围栏提示词；备选等整段生成完再解析会丧失液态流式体验 | 已确认 | §2.3.1 / [CODE_DESIGN.md §1](CODE_DESIGN.md) |
| 液态 UI 动作安全边界 | 开放任意语义 `actionName` + 统一高危写域黑名单拦截升轨 `lingshu.business` + `A2UIUserAction` 防前端篡改（仅传引用 ID 与幂等键） | 服务端需维护一份统一高危域前缀表；备选写死 4 个按钮白名单会锁死液态 UI 演进 | 已确认 | §2.3.1 / [CODE_DESIGN.md §1](CODE_DESIGN.md) |
| 审计与资质证件存储 | 直接复用现有 `audit_logs` 与 993 `storage_files`（注册 `compliance_qualification` 场景），零重复造轮子 | 需在 `app.ts` 注册 1 个文件场景并桥接 `auditRepository.append`；备选另建审计/证件表违背最小复杂度 | 已确认 | §2.3.4 |

## 2. 详细设计方案

### 2.1 核心结构设计

#### 2.1.1 数据结构设计（`packages/db/src/schema/compliance.ts` + `0012_compliance_guard_and_evolution.sql`）

全部 4 张表严格遵守：**零物理外键（严禁 `FOREIGN KEY`/`REFERENCES`）**、逻辑外键建复合索引、全表/全列中文 `COMMENT`、`TIMESTAMPTZ` UTC 存储、Branded ID 主键、`FORCE RLS`（全部读写策略统一放行 `current_setting('app.is_platform_admin', true) = 'true'` 兼容 `withPlatformAdminTransaction`；商家事务 `SELECT` 放行 `owner_scope = 'PLATFORM'` 或本租户，写策略显式拆分为 `FOR INSERT / FOR UPDATE / FOR DELETE` 且仅放行 `owner_scope = 'TENANT'` 本租户记录；`compliance_tenant_policies` 为纯租户表，放行平台管理员或本租户）。

1. **`compliance_dictionaries`（合规词库主表）**
   - 主键：`id`（`cdict_`）
   - 归属隔离：`owner_scope`（`PLATFORM` | `TENANT`，必填）、`tenant_id`（逻辑外键，`PLATFORM` 必为 `NULL`，`TENANT` 必非空，附 `CHECK` 约束）
   - 维度字段：`layer`（五层枚举）、`code`（平台词库稳定编码，供幂等 Seed）、`name`（中文名）、`industry`（匹配 `TENANT_INDUSTRIES`，可选）、`channel`（匹配 `COMPLIANCE_CHANNELS`，默认 `GENERAL`）、`is_active`（布尔）、`description`、`created_at`、`updated_at`、`deleted_at`
   - 索引：`uq_cdict_platform_code`（部分唯一索引 `WHERE owner_scope = 'PLATFORM' AND deleted_at IS NULL`）、`idx_cdict_tenant_layer`（`(owner_scope, tenant_id, layer)`）

2. **`compliance_word_entries`（合规词条明细表）**
   - 主键：`id`（`cword_`）
   - 归属隔离：`dictionary_id`（逻辑引用 `compliance_dictionaries.id`）、`owner_scope`、`tenant_id`（冗余落列以支撑单表显式过滤与 RLS，免联表）
   - 匹配规则：`word`（原始词条）、`normalized_word`（抗变体归一化词条，用于去重与 DFA 建树）、`match_mode`（`CONTAINS` | `WORD_BOUNDARY`，默认 `CONTAINS`）、`safe_phrases`（`JSONB string[]`，排除误杀词组）、`severity`（`BLOCK` | `WARN`）、`allow_tenant_whitelist`（布尔，默认 `false`，仅平台词有效）
   - 业务说明：`category`（如广告法极限词/引流词）、`legal_basis`（中文法规/平台依据）、`suggested_replacement`（默认建议替换词，可空）
   - 持证白名单专属：`qualification_note`（资质说明，白名单必填）、`qualification_file_id`（逻辑引用 `storage_files.id`，可空）、`expires_at`（资质有效期，过期后 DFA 自动忽略）
   - 通用：`is_active`、`created_by`、`created_at`、`updated_at`、`deleted_at`
   - 索引：`uq_cword_dict_norm`（`(dictionary_id, normalized_word) WHERE deleted_at IS NULL`）、`idx_cword_scope_tenant_active`（`(owner_scope, tenant_id, is_active)`）、`idx_cword_dict_id`

3. **`compliance_tenant_policies`（租户合规策略配置表，单租户 1:1）**
   - 主键：`id`（`cpol_`），唯一逻辑键：`tenant_id`（`uq_cpol_tenant_id`）
   - 时段配置：`reach_start_minute`（东八区自 00:00 起分钟数，默认 `510` 即 08:30，约束 `>= 480` 即 08:00）、`reach_end_minute`（默认 `1200` 即 20:00，约束 `<= 1260` 即 21:00，且 `start < end`）
   - 通用：`updated_by`、`created_at`、`updated_at`

4. **`compliance_rewrite_candidates`（双层可进化静态改写候选表）**
   - 主键：`id`（`crwc_`）
   - 归属隔离：`owner_scope`（`PLATFORM` | `TENANT`）、`tenant_id`（`PLATFORM` 为 `NULL`，`TENANT` 必填）
   - 候选内容：`normalized_word`（对应违禁词归一化形式）、`candidate_replacement`（候选替换短语）、`status`（`CANDIDATE` | `ACTIVE` | `ARCHIVED` | `REJECTED`）、`source`（`LLM_EVOLVED` | `ADMIN_CURATED` | `MERCHANT_EDITED`）
   - 反馈与裁决统计：`accepted_count`（整型）、`rejected_count`（整型）、`wilson_score_bps`（整型万分比 `0..10000`，避免浮点）、`decision_confidence_bps`（最近一次决策模型置信度万分比，可空）、`decision_reason`（最近裁决说明，可空）、`distinct_tenant_count`（平台级候选聚合的不同采纳租户数，默认 1）
   - 索引：`uq_crwc_scope_word_cand`（`(owner_scope, COALESCE(tenant_id, ''), normalized_word, candidate_replacement)`）、`uq_crwc_active_per_word`（部分唯一索引，确保同一 `(owner_scope, tenant_id, normalized_word)` 最多 1 条 `ACTIVE` 现役最优词）、`idx_crwc_scope_tenant_status`

#### 2.1.2 数据流设计

1. **检查与热刷新主链路**：
   - `GuardService.checkFields(ctx, input)` → `VersionedSnapshotCache.getSnapshot(tenantId, industry, channel)`：
     - 读 Redis `MGET ls:sys:compliance:dict_ver ls:{tenantId}:compliance:dict_ver`（平台级全局 Key 严格遵循 `05-saas-security-billing.md` 与 `RedisKeys.system('compliance', 'dict_ver')` 约定，以 `ls:sys:` 为唯一标准，取代 PRD BR-04 中的 `ls:platform:` 旧写法）；
     - 版本一致直接命中内存编译态 `CompiledComplianceSnapshot`（内含 `platformBase/Industry/Channel` DFA、`tenantBlacklist` DFA、`activeWhitelistSet`（自动剔除 `expiresAt <= now`）、`activeEvolvedReplacements` Map）；
     - 版本落后时按 `(tenantId, industry, channel)` key 做进程内单飞去重（in-flight Promise 防击穿）重查 PG 并重建快照；
     - Redis 抛错/超时（500ms 超时保护）时记录 `logger.warn` 并降级返回本地上一份有效快照（若冷启动且本地无快照则直查 PG 编译一次，保证可用性）。
2. **分层改写与进化主链路**：
   - `GuardService.rewriteFields(ctx, input)`：
     - 先执行一次 `checkFields` 获取命中项；若无 `BLOCK`/`WARN` 直接返回 `providerMode: 'none'`；
     - 判断所有待改写命中项是否均有静态替换词（查询优先级：**本租户 `ACTIVE` 进化词 > 平台 `ACTIVE` 进化词 > 词条 `suggestedReplacement`**）；
     - 全命中且 `mode === 'auto'` → Tier 1 倒序原地静态替换 → 强制二次 `checkFields`；若二次复检仍未通过 → 自动升至 Tier 2；
     - Tier 2 调用 `ComplianceRewritePort.rewrite(...)`（事务外执行，不占 DB 连接）→ 强制二次 `checkFields`（若二次复检仍命中，最多带剩余违规说明重试 1 次）；
     - 若 Tier 2 改写二次复检通过，对抽取出的词级短语替换对执行 `isEligibleWordLevelCandidate` 纯函数过滤，合法候选异步写入本租户 `compliance_rewrite_candidates`（`status = 'CANDIDATE'`）。
3. **商家反馈与轻量决策打分晋升链路**：
   - 商家调用 `POST /api/v1/merchant/compliance/rewrite-feedback` → 原子递增 `accepted_count` / `rejected_count` 并重算 `wilson_score_bps`；
   - 当某 `CANDIDATE` 达到晋升门槛（`accepted_count >= 3` 且 `wilson_score_bps >= 6000`）：
     - 若当前无现役 `ACTIVE` 词 → 直接晋升为 `ACTIVE` 并递增租户 Redis 版本 Key；
     - 若已有现役 `ACTIVE` 词 → 在事务外调用 `RewriteCandidateScorerPort.compare(...)`（支持 `Choice/Noul/Score` 校准概率原语），若新候选胜出且综合分领先超过 `+10%`（`+1000 bps`）防抖阈值，则事务内将旧 `ACTIVE` 置为 `ARCHIVED`、新候选置为 `ACTIVE`，递增租户 Redis 版本 Key；若模型端口超时/报错，自动降级为纯 Wilson 采纳率规则评估，不阻塞反馈接口。
   - **平台级候选池最小同步聚合路径（DR-08）**：每当某租户候选词晋升为 `ACTIVE` 且满足通用性校验（`isGenericEnough === true`，或默认规则校验通过无强门店专有词）时，在同一流程中按 `(normalized_word, candidate_replacement)` 同步 upsert 一条 `owner_scope = 'PLATFORM'`、`tenant_id = NULL` 的 `CANDIDATE` 记录，并基于已晋升租户记录重算 `distinct_tenant_count` 与聚合采纳统计（不引入额外异步定时聚合 Job），确保管理端 `GET /api/v1/admin/compliance/evolution-candidates` 与 `decision` 闭环在 980 内可端到端验收。

#### 2.1.3 接口设计

**1. 管理端 API（`/api/v1/admin/compliance/*`，校验 `platform_admin` + `admin.compliance.manage`；平台级 `owner_scope='PLATFORM'` 变更在 `withPlatformAdminTransaction` 内写 `audit_logs` 时统一传入 `PLATFORM_AUDIT_TENANT_ID = 'tn_platform' as TenantId`，跨租户撤回白名单传入目标 `tenantId`）**

| 方法与路径 | 用途 | 关键约束与响应 |
|---|---|---|
| `GET /api/v1/admin/compliance/dictionaries` | 分页查询平台词库列表 | 仅查 `ownerScope='PLATFORM'`，`PagedResult` |
| `POST /api/v1/admin/compliance/dictionaries` | 创建平台词库 | 校验 `layer` 必为 `PLATFORM_*`，写 `audit_logs` + 递增平台版本 |
| `PATCH /api/v1/admin/compliance/dictionaries/:dictId` | 更新/启停平台词库 | 同上 |
| `GET /api/v1/admin/compliance/dictionaries/:dictId/entries` | 分页查询词条 | 支持关键词/级别/启用态筛选 |
| `POST /api/v1/admin/compliance/dictionaries/:dictId/entries` | 新增单条平台词条 | 自动生成 `normalizedWord`，校验 `matchMode`/`safePhrases` |
| `POST /api/v1/admin/compliance/dictionaries/:dictId/entries/batch-import` | JSON 数组批量导入 | 单批 `1..1000` 条（超限 422），按 `(dictId, normalizedWord)` 幂等 upsert，返回 `{ created, updated, skipped }` |
| `PATCH /api/v1/admin/compliance/entries/:entryId` | 编辑/启停平台词条 | 含 `allowTenantWhitelist` 变更，写 `audit_logs` + 刷平台版本 |
| `DELETE /api/v1/admin/compliance/entries/:entryId` | 软删除平台词条 | `deleted_at = now()`，写 `audit_logs` + 刷平台版本 |
| `GET /api/v1/admin/compliance/tenant-whitelists` | 跨租户巡检持证白名单 | 调用 `*Platform` 方法，支持按 `tenantId`/过期态筛选，返回 `qualificationFileId` |
| `POST /api/v1/admin/compliance/tenant-whitelists/:entryId/revoke` | 强制禁用/撤回租户白名单 | 必填 `reason`，写 `audit_logs` + 递增对应租户版本 |
| `GET /api/v1/admin/compliance/evolution-candidates` | 查看平台级进化替换候选池 | 按 `wilsonScoreBps` 与 `distinctTenantCount` 排序 |
| `POST /api/v1/admin/compliance/evolution-candidates/:candidateId/decision` | 采纳晋升或驳回平台候选词 | `action: 'PROMOTE' | 'REJECT'`，晋升时旧 `ACTIVE` 归档并刷平台版本 |

**2. 商家端 API（`/api/v1/merchant/compliance/*`，显式绑定 `TenantContext.tenantId`）**

| 方法与路径 | 权限要求 | 用途与关键约束 |
|---|---|---|
| `GET /api/v1/merchant/compliance/entries` | `compliance.manage` | 分页查询本租户黑名单/白名单（支持 `layer` 筛选），强制 `ownerScope='TENANT' AND tenantId=ctx.tenantId` |
| `POST /api/v1/merchant/compliance/entries` | `compliance.manage` | 新增黑名单（≤ 500 条）或持证白名单（≤ 200 条）；加白强校验平台存在 `allowTenantWhitelist=true` 词条、必填 `qualificationNote`、可选 `qualificationFileId`（校验文件归属本租户且 `CONFIRMED`）与 `expiresAt` |
| `PATCH /api/v1/merchant/compliance/entries/:entryId` | `compliance.manage` | 更新本租户词条/续期证件（严禁触碰 `PLATFORM`） |
| `DELETE /api/v1/merchant/compliance/entries/:entryId` | `compliance.manage` | 软删除本租户词条 + 递增本租户版本 |
| `GET /api/v1/merchant/compliance/policy` | `compliance.manage` | 查询本租户触达时段策略（无记录返回默认 `08:30–20:00`） |
| `PUT /api/v1/merchant/compliance/policy` | `compliance.manage` | 更新触达时段，强制钳制在 `08:00–21:00`（`480..1260`）且 `start < end` |
| `POST /api/v1/merchant/compliance/check` | `workspace.chat` 或 `content.generate` | 单文本或结构化多字段合规自检（含时段与 AI 标识校验），脱敏写入 `audit_logs` |
| `POST /api/v1/merchant/compliance/rewrite` | `workspace.chat` 或 `content.generate` | 分层改写 + 强制二次 DFA 复检，返回 `providerMode`、变更摘要与剩余高亮 |
| `POST /api/v1/merchant/compliance/rewrite-feedback` | `workspace.chat` 或 `content.generate` | 上报改写采纳/拒绝/手动修改反馈，驱动候选池统计与晋升 |

### 2.2 配置变更

本 Feature 复用既有 `DATABASE_URL`、`REDIS_URL` 与腾讯云 COS 配置，**无新增强制环境变量**；合规引擎常量（默认时段 `08:30–20:00`、法定边界 `08:00–21:00`、Redis 版本读取超时 `500ms`、候选晋升最小采纳数 `3`、防抖领先阈值 `1000 bps`）均作为可注入选项收敛在 `packages/compliance` 工厂函数中，支持测试按需覆盖。

### 2.3 分模块详细设计

#### 2.3.1 `packages/shared`（A2UI v1.0、混合流式解析器、HITL & Handoff、Compliance SSOT）

- **新增文件**：
  - `src/compliance.ts`：合规领域枚举（`COMPLIANCE_OWNER_SCOPES`、`COMPLIANCE_DICT_LAYERS`、`COMPLIANCE_MATCH_MODES`、`COMPLIANCE_CHANNELS`、`COMPLIANCE_AI_SCENES`、`REWRITE_CANDIDATE_STATUSES`）、请求/响应 Zod Schema 及错误码工厂方法。
  - `src/a2ui.ts`：A2UI v1.0 核心消息联合 Schema（`"version": "1.0"`、`createSurface`、`updateComponents`、`updateDataModel`、`deleteSurface`）、JSON Pointer 数据绑定 Schema（`{ path: string }`）、客户端 `A2UIUserAction` 防篡改 Schema（禁止携带 `approved`/`amount`/`credits`/`role` 等特权裁决键）。
  - `src/a2ui-catalog.ts`：固定 `catalogId`（`lingshu.basic` / `lingshu.business`）与 `catalogVersion`（`1.0`）注册表、16 个基础液态组件 + 7 张 `server_only` 强事务业务卡完整 Zod Props Schema、`exportBasicCatalogManifest()`（供 LLM Prompt 注入）、统一护栏 `validateA2UIMessage()`（组件白名单、零紫色语义色检查、≤ 60 节点、深 ≤ 6、DataModel ≤ 64KB、向下兼容与降级指示）及 `evaluateA2UIActionGuard()`（开放语义 + 脚本/外链/直调写 API 阻断 + 高危写域多分隔符边界正则 `/^(billing|order|credit|publish|outbound|kyb|team|tenant)([.:/_-]|$)/` 命中返回 `ESCALATE_TO_TRACK_A` + 对 `payload` 含 `formValues` 及嵌套对象/数组做大小写不敏感递归扫描，阻断 `approved`/`amount`/`amountmicros`/`credits`/`role`/`hitllevel`/`compliancepassed` 等特权裁决键）。
  - `src/a2ui-stream-parser.ts`：`A2UIMixedStreamParser` 增量流式状态机，处理任意分片边界（包括 `<a2ui>` / `</a2ui>` 标签被截断跨 chunk 的极端情况），围栏外输出 `text.delta`，围栏内逐行解析 JSONL 并调用 `validateA2UIMessage()` 输出 `a2ui.surface` 或安全降级文本。
  - `src/hitl-handoff.ts`：分级 HITL（`L1_AUTO` / `L2_INLINE_CONFIRM` / `L3_STRONG_APPROVAL`）与生产级 Handoff（4 类 `HandoffType`、**9 态** `HandoffStatus`（4 非终态 + 5 终态）+ 合法状态跃迁校验函数 `assertValidHandoffTransition`、防环/超跳校验函数 `validateHandoffGuard`（`hopCount` 为 1-based 当前跳数，允许 `1..5`，`> 5` 拦截）、4 段式脱敏交接包与 `HandoffOutcome` Schema）。
- **修改文件**：
  - `src/ids.ts`：新增 `ComplianceDictId`（`cdict_`）、`ComplianceWordId`（`cword_`）、`CompliancePolicyId`（`cpol_`）、`RewriteCandidateId`（`crwc_`）、`SurfaceId`（`sfc_`，避让存量 `SubscriptionRefundRecordId` 已占用的 `srf_`）、`HitlApprovalId`（`hitl_`）、`HandoffId`（`hnd_`）、`SessionId`（`ses_`）及平台审计租户常量 `PLATFORM_AUDIT_TENANT_ID = 'tn_platform' as TenantId`。
  - `src/permissions.ts`：新增 `admin.compliance.manage`、`compliance.manage`。
  - `src/errors.ts`：补充 `COMPLIANCE_DICT_NOT_FOUND`、`COMPLIANCE_WORD_NOT_FOUND`、`COMPLIANCE_WHITELIST_NOT_ALLOWED`、`COMPLIANCE_QUOTA_EXCEEDED`、`COMPLIANCE_POLICY_OUT_OF_RANGE`、`A2UI_GUARD_VIOLATION`、`HANDOFF_LOOP_DETECTED` 等细分错误码。
  - `src/tenant.ts`：`RedisKeys` 新增 `compliancePlatformDictVersion()` 与 `complianceTenantDictVersion(tenantId)`。
  - `src/realtime.ts`：删除 `a2ui.block` / `SseEvent.a2uiBlock`，新增强类型 `a2ui.surface` / `SseEvent.a2uiSurface`。

#### 2.3.2 `packages/compliance`（全新纯领域引擎包）

- **目录布局**：
  - `src/domain/normalizer.ts`：全角转半角、ASCII 转小写、剔除零宽字符（`\u200B-\u200D\uFEFF`）与插空干扰符（空格、中英文标点、星号、横杠、下划线、点号等），同步生成 `normToOrigStart[]` / `normToOrigEnd[]`，保证 `original.slice(start, end)` 精准覆盖变体片段。
  - `src/domain/dfa-engine.ts`：Trie/DFA 编译与线性扫描匹配；`WORD_BOUNDARY` 模式检查命中前后原文字符是否为 ASCII 字母/数字，防止 `vx` 误杀 `avx`；`safePhrases` 先扫描原文标记安全区间，若某命中区间完全落入安全词组区间内则自动跳过；合并同区间命中取 `BLOCK > WARN`，并过滤租户有效期内持证白名单（仅对 `allowTenantWhitelist=true` 词条生效）；在进入 Tier 1 `applyStaticReplacementsReverse` 前执行非重叠区间归并（`BLOCK > WARN`，同级取更长跨度、再按起点靠前，确保相邻替换区间严格满足 `prev.end <= next.start`，杜绝嵌套/部分重叠命中倒序替换撕裂原文）。
  - `src/domain/policy-checks.ts`：东八区触达时段校验（计算 `Asia/Shanghai` 当日分钟数 + 越界时推算下一允许 ISO 时间）与 AI 标识分级校验（返回各场景标准中文声明文案）。
  - `src/domain/evolution.ts`：词级准入纯函数（长度比 ≤ 3、非空、去重、单短语 ≤ 24 字符）、Wilson 置信下界万分比纯函数 `computeWilsonScoreBps(accepted, rejected)`、晋升裁决纯函数（含 `+1000 bps` 防抖阈值）。
  - `src/ports/`：`ComplianceRewritePort`、`ComplianceSemanticReviewPort`、`RewriteCandidateScorerPort`（返回 `{ winner, confidenceBps, isGenericEnough, scoreDeltaBps, reason }` 对齐轻量决策模型 `Choice/Noul/Score` 校准概率原语）、`ComplianceAuditSinkPort`（极轻脱敏回调，零依赖 `apps/api`）、`ComplianceSnapshotLoaderPort`。
  - `src/adapters/defaults.ts`：确定性规则替换适配器、Noop 语义复核适配器、规则+Wilson 采纳率默认打分适配器。
  - `src/cache/versioned-snapshot.ts`：Redis 版本比对 + 进程内单飞防击穿 + 500ms 超时与故障降级本地快照管理。
  - `src/guard.service.ts`：组合上述纯领域函数与 Port 的主门面 `createComplianceGuardService(deps)`。

#### 2.3.3 `packages/db`（Schema、0012 迁移、Repository 与 Seed）

- 新增 `src/schema/compliance.ts`、`migrations/0012_compliance_guard_and_evolution.sql`、`src/repositories/compliance.repository.ts`、`src/seeds/compliance.seed.ts`。
- 预置幂等 Seed 覆盖：广告法通用红线词（`PLATFORM_BASE`，`allowTenantWhitelist=false`）、医美/教育可持证行业词（`PLATFORM_INDUSTRY`，`allowTenantWhitelist=true`）、小红书/抖音引流渠道词（`PLATFORM_CHANNEL`），含典型 `safePhrases`（如“第一时间”）与 `WORD_BOUNDARY`（如 `vx`）样本。

#### 2.3.4 `apps/api/src/modules/compliance` & `lingshu-ui-ux`

- 在 `apps/api/src/app.ts`：
  1. 向 `filePolicyRegistry` 注册合规资质证件私有上传场景（对外业务简称 `compliance_qualification`，底层注册双键 `bizDomain: 'compliance', bizScene: 'qualification_doc'`，允许 `image/jpeg`, `image/png`, `application/pdf`，`10MB`，`PRIVATE`，`requiredPermission: 'compliance.manage'`）；
  2. 显式工厂装配 `complianceRepository`、`auditRepository`（桥接 `ComplianceAuditSinkPort` 直接写 `audit_logs`）、`versionedSnapshotCache`、`complianceGuardService` 与 `complianceAppService`；
  3. 物理分端挂载 `/api/v1/admin/compliance/*` 与 `/api/v1/merchant/compliance/*`。
- 同步更新 `.agents/skills/lingshu-ui-ux/references/a2ui-patterns.md`（沉淀多字段合规单卡交互规范与 A2UI v1.0 交错流式生长规范）。

### 2.4 供评审的代码设计（for review check）

本次涉及跨 4 个包的核心架构、DFA 抗变体区间映射算法、A2UI v1.0 混合流式状态机与黑名单护栏、生产级 Handoff 状态机及多租户双保险 SQL 约束，已将完整可评审的代码骨架、类型接口与关键分支拆分至同目录代码附录：[CODE_DESIGN.md](CODE_DESIGN.md)。

**重点审查清单（Review Focus）**：
1. [CODE_DESIGN.md §1](CODE_DESIGN.md#1-packages-shared-a2ui-v10-流式解析器与统一黑名单护栏)：`A2UIMixedStreamParser` 跨 chunk 围栏截断处理、`evaluateA2UIActionGuard` 黑名单升轨逻辑、`A2UIUserAction` 防篡改校验；
2. [CODE_DESIGN.md §2](CODE_DESIGN.md#2-packages-shared-生产级-handoff-状态机与防环护栏)：9 态跃迁矩阵与 `hopCount`（1-based `> 5` 拦截）/`visitedAgents` 防环；
3. [CODE_DESIGN.md §3](CODE_DESIGN.md#3-packages-compliance-抗变体归一化防误杀-dfa-与分层改写闭环)：`normalizeWithIndexMap` 原文映射不变量、`safePhrases` 与 `WORD_BOUNDARY` 防误杀、Tier 1 → Tier 2 → 二次 DFA 复检闭环及 `RewriteCandidateScorerPort` 契约；
4. [CODE_DESIGN.md §4](CODE_DESIGN.md#4-packages-db-显式-ownerscope--tenantid-双保险仓储与-rls)：`ownerScope + tenantId` 显式过滤与 PG `FORCE RLS` 读写分离策略。

## 3. 风险评估

| 风险与触发条件 | 影响 | 缓解措施 | 验证方式 |
|---|---|---|---|
| LLM 输出 `<a2ui>` 围栏被分片截断或夹带非法 JSON 行 | 原始 JSON 泄露到聊天气泡或中断整条 SSE 流 | `A2UIMixedStreamParser` 维护尾部前缀缓冲（保留可能构成 `<a2ui>`/`</a2ui>` 的尾部字符），单行解析失败仅隔离降级该行 | 逐字符/随机分片流式单元测试（AC-08） |
| `owner_scope = 'PLATFORM'` 与 `TENANT` 同表导致商家查询漏读平台词或越权写平台词 | 平台红线失效或越权污染全局词库 | 表级 `CHECK` 约束 + 代码层显式 `ownerScope + tenantId` 过滤 + PG `FORCE RLS` 读写分策略三层防护 | 跨租户与越权写平台库真库集成测试（AC-01/AC-07） |
| 词库频繁写入引发高并发实例同时重建 DFA（缓存击穿） | PG 连接与 CPU 瞬时抖动 | 进程内按快照键单飞 Promise 去重 + Redis 500ms 超时降级本地有效快照 | 双实例热刷新与 Redis 断连故障注入测试（AC-06） |
| 静态改写候选被恶意或低质样本污染 | 误替换正常文案引发商家投诉 | 词级长度比过滤 + 租户池隔离 + Wilson 下界 + 最小 3 次采纳 + `+10%` 防抖阈值 + 旧版归档可回滚 | 进化闭环与跨租户隔离测试（AC-05） |
| 历史会话回放时遇到未来版本或未知组件 | 前端白屏或渲染报错 | 固定 `catalogId` + 向下兼容 `catalogVersion`；校验器对未知组件返回结构化降级标记供只读纯文本展示 | 兼容与降级单元测试（AC-08/AC-09） |

## 4. 兼容性考量

| 端与版本/协议组合 | 是否兼容及依据 | breaking change / 旧端行为 | 是否需配套发版与上线顺序 |
|---|---|---|---|
| `packages/shared` `SseEvent.a2uiBlock` → `a2uiSurface` | 全仓检索确认 `a2ui.block` / `a2uiBlock` 零外部引用，直接清理升级符合首期零历史兼容原则 | 移除 `a2ui.block` | 无需过渡双轨，随本 Feature 一步到位 |
| `packages/db` 新增 `0012` 迁移 | 纯增量建表与 RLS 策略，不改动任何既有表结构 | 无 breaking change | 部署前按标准流程执行 `migrate` 与幂等 Seed |
| `apps/api` `FileScenePolicyRegistry` | 纯增量注册 `compliance / qualification_doc` 场景，不影响既有 KYB 场景 | 无 breaking change | 随 API 进程启动自动注册 |

## 5. 任务分解

| 任务 | 关联模块/决策 | 变更文件（新增/修改/删除） | 前置依赖 | 交付物与验收条件 |
|---|---|---|---|---|
| T1 | `packages/shared` 合规、权限、错误码、ID 与 RedisKeys | 修改 `ids.ts`、`permissions.ts`、`errors.ts`、`tenant.ts`、`index.ts`；新增 `compliance.ts` | 无 | 通过类型检查与契约单元测试（支撑 AC-01~AC-07） |
| T2 | `packages/shared` A2UI v1.0、Catalog、混合流式解析器、HITL & Handoff | 新增 `a2ui.ts`、`a2ui-catalog.ts`、`a2ui-stream-parser.ts`、`hitl-handoff.ts`；修改 `realtime.ts`（清理 `a2ui.block`）；新增单测 | T1 | 覆盖 AC-08、AC-09、AC-10 全部正反例与分片流式单测 |
| T3 | `packages/db` 合规 4 表、0012 迁移、仓储与 Seed | 新增 `schema/compliance.ts`、`migrations/0012_compliance_guard_and_evolution.sql`、`repositories/compliance.repository.ts`、`seeds/compliance.seed.ts`；修改 `src/index.ts` | T1 | 真库 PG16/17 迁移、幂等 Seed、`ownerScope` + RLS 隔离测试通过（AC-01/AC-07） |
| T4 | `packages/compliance` 纯领域引擎、进化飞轮、Port 与热刷新缓存 | 新建 `packages/compliance/`（`package.json`、`tsconfig.json`、`src/domain/*`、`src/ports/*`、`src/adapters/*`、`src/cache/*`、`src/guard.service.ts` + 完整单测与性能基准） | T1, T3 | 抗变体/防误杀/多字段/时段/AI 标识/分层改写二次复检/进化打分单测与 P95 ≤ 15ms 基准全绿（AC-01~AC-06） |
| T5 | `apps/api` 双端物理隔离 API、文件场景注册与真库集成测试 | 新增 `apps/api/src/modules/compliance/*`（service、admin/merchant routes、真库 PG+Redis 集成测试）；修改 `apps/api/src/app.ts` 与 `package.json` | T2, T3, T4 | 覆盖双端隔离、资质文件闭环、双实例热刷新、Redis 故障降级、复用 `audit_logs` 真库集成验收（AC-01~AC-07） |
| T6 | UI 规范沉淀与全仓门禁回归 | 修改 `.agents/skills/lingshu-ui-ux/references/a2ui-patterns.md` | T2, T5 | 规范与契约一致；全仓 `pnpm typecheck && pnpm test && pnpm build && pnpm check:constraints` 全绿（AC-11） |
