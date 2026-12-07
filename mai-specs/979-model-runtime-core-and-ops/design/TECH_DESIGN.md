# 979: 全模态模型执行底座核心、对话/视觉/Jev 决策引擎与运营台 v1 技术方案

> Feature：979 | 有效需求来源：[spec/PRD.md](../spec/PRD.md)（v4） | Profile：standard | 模板：`mai-specs/_templates/TECH_DESIGN.tmpl.md` | 代码基线：`main@97deb40` | 状态：待复评（已按首轮评审修复 F-01 ~ F-05）

[返回需求简报](../BRIEF.md) | [供评审代码附录](CODE_DESIGN.md)

## 需求依据与验收

本方案严格承接已确认的 [PRD（v4）](../spec/PRD.md)，完整覆盖 **FR-01 ~ FR-18**、**UI-01 ~ UI-02**、**BR-01 ~ BR-13** 与 **NFR-01 ~ NFR-04**，对应 8 项端到端验收标准 **AC-01 ~ AC-08**（详见 PRD §9）：

- **AC-01**：4 大协议归一化、Prompt 缓存透传、985 四维 Token 无双算映射、参数三层合并/静默裁剪、跨协议切换与 `forceCancel: true` 换 Hold 闭环；
- **AC-02**：双调用模式（`profile` / `model`）与全链路 2 档智能分级（`fast` / `pro`）先定模型后 Hold、单向跨档升档兜底（`pro` 禁静默降档）；
- **AC-03**：`chat.invoke` / `chat.stream` 原生可选 `outputSchema`、JSON 三级修复（L1/L2/L3）与 Tool 参数归一化；
- **AC-04**：Jev 轻量决策引擎（`choice` / `noul` / `score`）`logprobs` 概率校准与无 `logprobs` 降级封顶（`≤ 8000 bps`、`calibrated: false`）；
- **AC-05**：渠道一键同步厂商模型（幂等去重 + COPY-09 降级）、1:1 `modelKey === meterKey` 原位配价即生效（`ACTIVE` + 四维缓存进价）、Seed 重建与未配价/能力缺失/引用拦截；
- **AC-06**：全仓统一 `PLATFORM_TENANT_ID = 'tn_platform'`（清除 `PLATFORM_AUDIT_TENANT_ID`）、`COST_ONLY` 归账、三池限流、主动 Abort 三分支兜底清理、观测弱依赖异步落库与 30/180 天分级保留；
- **AC-07**：`packages/compliance` 3 个真实 LLM Port 接通（防递归 `bypass_for_compliance` + 980 词库进化 `calibrated === false` 禁自动替换）；
- **AC-08**：脱敏观测、全仓 L3 防直连逃逸门禁、管理端 `/llm-gateway` 3 Tab 与 `/billing` 共享计价抽屉通过 `@lingshu/ui` v4 规范及 `web-design-guidelines` 离线逐行审计（P0/P1 清零）。

---

## 1. 方案概述

### 1.1 设计目标和设计原则

- **核心目标**：以 MVP 最小必要复杂度建成全平台唯一的模型执行与治理底座 `packages/model-runtime`，在不引入重型框架的前提下，通过「协议驱动 × 供应商预设」正交解耦、6 层纵深可靠性治理、1:1 复接 985/995 计费中心与去研发化管理端运营台，彻底收口全仓模型调用边界。
- **必做范围**：
  1. 新建 `packages/model-runtime` 独立包（仅此包允许引入 `ai` 及 `@ai-sdk/{openai,anthropic,google}`），向上暴露强类型 `chat.invoke` / `chat.stream`、`jev.{choice,noul,score}` 与渠道探活/模型发现能力；
  2. 新增 4 张 PG 数据表（`0013_model_runtime_gateway.sql`，零物理外键、全中文表/列注释）、Redis 分布式熔断/三池限流/版本热缓存、AES-256-GCM 凭证加密；
  3. 一步到位全局重命名 `PLATFORM_AUDIT_TENANT_ID` → `PLATFORM_TENANT_ID`；重建 985 初始 LLM Seed 为 `llm.<providerCode>.<modelSlug>` 三段式；
  4. 接通并扩展 980 `packages/compliance` 3 个真实 LLM Port；在 `apps/job-worker` 注册 30 天正文置空 / 180 天记录清理守护任务；
  5. 在 `apps/api` 提供 `/api/v1/admin/model-gateway/*` 控制面接口；在 `packages/ui` 增量沉淀 `ChartDonut` 与 `Drawer` 宽度变体（560/640/720px）；在 `apps/web-admin` 交付 `/llm-gateway` 3 Tab 运营台并将 `AdminMeterFormDrawer` 抽离升级为跨页共享原位计价抽屉；
  6. 在 `scripts/check-constraints.mjs` 上线全仓 L3 防直连逃逸门禁。
- **不做范围**：Embedding/Reranker/OCR/Moderation（归 978）、异步媒资/语音（归 977）、DSH Agent Worker 挂载、付费小模型智能路由器实现（仅留 `ComplexityRouterPort`）、BYOK、正文信封加密（仅留 `body_encryption_key_id` 字段位）。
- **硬约束与 UI 门禁复用**：
  - 复用 `packages/shared`（Branded ID / `AppError` / `RedisKeys` / `ROLE_PERMISSIONS`）、`packages/db`（`withPlatformAdminTransaction` / `withTenantTransaction`）、`packages/redis`、`apps/api/src/modules/catalog-pricing`（985 `MeteringService` 与 `PricingService`）、`apps/job-worker`（981 BullMQ）；
  - 已核对 `.agents/skills/lingshu-ui-ux/SKILL.md` 与 `docs/design/lingshu-design-v4.html`：严禁紫粉色与硬编码 Hex，`apps/web-admin` 零原生表单控件与视觉原子类，新增 `@lingshu/ui` 导出（`ChartDonut`）须登记画廊 `registry.ts` 并配单测，任务分解已纳入 `web-design-guidelines` 离线逐行审计。

### 1.2 整体架构

```mermaid
flowchart TB
    subgraph Callers["调用方（严禁直连外部模型 SDK — L3 门禁）"]
        C1["packages/compliance 3 个真实 Adapter"]
        C2["apps/api 管理端模型网关试跑 / 探活"]
        C3["未来 Agent Worker / 业务模块"]
    end

    subgraph Runtime["packages/model-runtime（全平台唯一模型出口）"]
        direction TB
        FAC["能力门面：chat.invoke / chat.stream / jev.{choice,noul,score}"]
        GOV["6 层可靠性治理管线\n路由解析与2档分级 → 三池限流/熔断 → 输入门禁 → 参数合并 → 985 Hold/Commit → 输出修复与脱敏观测"]
        DRV["4 大协议驱动（Vercel AI SDK）\nopenai_responses | openai_chat | anthropic_messages | google_gemini"]
        FAC --> GOV --> DRV
    end

    subgraph Infra["底座依赖（显式 Port 注入，零反向耦合）"]
        PG["PG16：4 张模型网关表\n(providers / assets / profiles / invocation_logs)"]
        RD["Redis 7：热缓存版本 / 分布式熔断 / 三池 ZSET 并发与 RPM/TPM"]
        B985["985 MeteringService & PricingService\n(modelKey === meterKey 1:1 契约)"]
        JOB["apps/job-worker (981)\n30天正文置空 / 180天记录清理"]
    end

    subgraph Admin["管理端 Control Plane"]
        API["apps/api /api/v1/admin/model-gateway/*"]
        WEB["apps/web-admin /llm-gateway (3 Tab)\n+ 共享原位 PricingMeterFormDrawer (/billing 复用)"]
    end

    C1 & C2 & C3 --> FAC
    GOV --> PG & RD & B985
    JOB --> PG
    WEB --> API --> Runtime
    API --> PG & B985
```

### 1.3 关键决策与 Review 索引

| 决策 | 推荐及理由 | 代价与备选 | 待判断事项/确认状态 | 详情 |
|---|---|---|---|---|
| 协议驱动底层选型 | 复用 `ai` + `@ai-sdk/{openai,anthropic,google}` 封装 4 大协议，外层自建归一化与治理管线；仅限 `packages/model-runtime` 依赖，降低协议适配维护成本。 | 备选：全手写 `fetch` 协议解析（工作量大且 SSE/Tool 边角易错）。代价：新增 4 个成熟 npm 依赖。 | 已确认（PRD 决策） | §2.3.1 |
| JSON L2 容错修复实现 | 零新增依赖，采用纯 TS 有限状态机修复常见非法 JSON（尾逗号、单引号、未加引号键、截断括号），L3 失败才走受控二次纠错并累加四维 Token 结算。 | 备选：引入第三方 `jsonrepair` 包。纯 TS 约 120 行、零外部依赖、行为 100% 可控可测。 | 已核准（评审确认） | §2.3.2 |
| 并发限流数据结构 | 使用 Redis ZSET（成员=`invocationId`，分数=`expireAtMs = nowMs + Math.max(totalTimeoutMs + 15_000, 60_000)`）+ 原子 Lua 实现租户并发槽位，取代普通 `INCR/DECR` 计数器。 | 普通计数器在进程崩溃或 OOM 时会永久泄漏并发名额；ZSET 租约自动过期自愈且覆盖长思考总超时，仅多 ~40B/活跃请求内存。 | 已核准（附租约公式） | §2.1.1 / §2.1.2 |
| 渠道 API Key 静态加密 | 使用 Node 原生 `crypto` AES-256-GCM（`v1:<iv>:<tag>:<ct>`）+ `MODEL_CREDENTIAL_SECRET` 环境变量加密落库，列表/详情接口永不返回明文。 | 备选：明文存储（不满足 NFR-03）或接外部 KMS（MVP 过度设计）。`prod` 启动期 Fail-Fast 校验密钥长度 ≥ 32。 | 已核准（评审确认） | §2.2 |
| 管理端环形图与宽抽屉沉淀 | 在 `packages/ui` 新增 `ChartDonut`（复用 `dataviz-1..6` Token）并将 `Drawer` 拆出独立 `DrawerSize = 'sm' \| 'md' \| 'lg'`（`w-full max-w-[560px\|640px\|720px]`），不破坏既有 `Modal` `DialogSize`。 | 备选：仅用 `ChartDistributionBar` 替代环形图（偏离 PRD UI-01 与静态原型）。需同步登记画廊 `registry.ts`。 | 已核准（附拆型约束） | §2.3.6 |
| 全局常量一步到位更名 | 全仓将 `PLATFORM_AUDIT_TENANT_ID` 替换为 `PLATFORM_TENANT_ID`（不留别名），同步更新 `packages/shared` 与 `apps/api/src/modules/compliance`。 | 首期研发零历史兼容，一次性清理语义债务，无双名维护成本。 | 已确认（PRD v4） | §4 |

---

## 2. 详细设计方案

### 2.1 核心结构设计

#### 2.1.1 数据结构设计

新增 Drizzle Schema 文件 `packages/db/src/schema/model-runtime.ts` 与迁移文件 `packages/db/migrations/0013_model_runtime_gateway.sql`。严格遵守 `02-database-rls.md`：**严禁任何 `FOREIGN KEY` / `REFERENCES` 物理外键**，每张表与每个字段必须带中文 `COMMENT`，逻辑外键列均建索引，金额统一 `BIGINT` 微元。

| 表名 | 归属与隔离 | 核心字段与索引 | 业务说明 |
|---|---|---|---|
| `model_providers` | 平台级配置表（`withPlatformAdminTransaction`） | `id` (`mprv_*` PK)、`provider_code` (部分唯一索引 `WHERE deleted_at IS NULL`)、`display_name`、`preset`、`protocol`、`base_url`、`encrypted_api_key`、`api_key_mask`、`custom_headers_json` (JSONB)、`default_timeout_ms`、`status` (`ACTIVE`/`DISABLED`)、`last_probe_at`、`last_probe_status`、`last_probe_latency_ms`、`created_by`、`updated_by`、`created_at`、`updated_at`、`deleted_at` | 存储上游渠道接入信息与加密凭证；删除/停用前校验旗下模型是否被生效策略引用。 |
| `model_assets` | 平台级配置表 | `id` (`mmod_*` PK)、`provider_id` (逻辑外键，索引 `idx_mmod_provider`)、`model_key` (全局唯一 `llm.<providerCode>.<modelSlug>`，≤64 字符，创建后只读锁定)、`provider_model_id` (联合部分唯一索引 `(provider_id, provider_model_id) WHERE deleted_at IS NULL` 支撑一键同步幂等去重)、`model_slug`、`display_name`、`capabilities` (JSONB `ModelCapability[]`)、`context_window_tokens`、`max_output_tokens`、`status`、`created_by`、`updated_by`、`created_at`、`updated_at`、`deleted_at` | 1:1 对齐 985 `pricing_meters.meter_key`；列表查询通过 985 `PricingService` 批量拼装 `meterStatus`。 |
| `model_routing_profiles` | 平台级配置表 | `id` (`mprf_*` PK)、`profile_key` (部分唯一索引 `WHERE deleted_at IS NULL`)、`display_name`、`description`、`profile_type` (`system`/`custom`)、`owner_module`、`trigger_description`、`required_capabilities` (JSONB)、`routing_mode` (`fixed`/`auto_tier`)、`fixed_chain_json` (JSONB `string[]`)、`fast_chain_json` (JSONB `string[]`)、`pro_chain_json` (JSONB `string[]`)、`auto_tier_rules_json` (JSONB)、`default_max_output_tokens`、`attempt_timeout_ms`、`total_timeout_ms`、`circuit_failure_threshold`、`circuit_cooldown_seconds`、`pool_override`、`tenant_max_concurrency`、`tenant_rpm_limit`、`tenant_tpm_limit`、`status`、`created_by`、`updated_by`、`created_at`、`updated_at`、`deleted_at` | 承载系统内置策略（4 条 Seed 不可删）与自定义策略（供 AI 员工挂载）；保存时强校验 985 `ACTIVE` 计价与能力要求。 |
| `model_invocation_logs` | 多租户业务观测表（强制 `tenant_id` 显式过滤 + 管理端 `*Platform` + 可选 RLS） | `id` (`minv_*` PK)、`trace_id` (索引)、`idempotency_key`、`tenant_id` (`tn_*` 或 `tn_platform`)、`user_id`、`call_mode` (`profile`/`model`)、`profile_key`、`routing_mode`、`resolved_tier` (`fast`/`pro`)、`tier_decision_source`、`capability_family`、`resource_pool`、`provider_id`、`model_key`、`protocol`、`fallback_trace_json` (JSONB)、`input_uncached_tokens`、`input_cached_tokens`、`cache_write_tokens`、`output_tokens`、`reasoning_tokens`、`ttft_ms`、`total_latency_ms`、`status`、`error_code`、`billing_mode` (`CREDIT_HOLD_COMMIT`/`COST_ONLY`)、`hold_id`、`ledger_id`、`charged_points`、`cost_cny_micros` (BIGINT)、`cost_unpriced` (BOOLEAN)、`json_repair_level`、`jev_calibrated` (BOOLEAN)、`redacted_request_body` (TEXT nullable)、`redacted_response_body` (TEXT nullable)、`body_encryption_key_id` (TEXT nullable 预留)、`body_purged_at` (TIMESTAMPTZ nullable)、`created_at` (索引 `(created_at DESC)`、`(tenant_id, created_at DESC)`、`(model_key, created_at DESC)`、`(profile_key, created_at DESC)`) | 列表与大盘聚合查询严禁 SELECT `redacted_*_body` 大字段；30 天定时任务置空正文大字段，180 天后清理整行。 |

**Redis Key 设计（统一追加至 `packages/shared/src/tenant.ts` `RedisKeys`）**：
- `ls:sys:model_runtime:config_ver`：全局配置版本号（渠道/模型/策略任何写操作 `INCR`，驱动所有进程 L1 缓存 5 秒内热失效）；
- `ls:sys:model_runtime:cb:{modelKey}`：分布式熔断器 Hash（`state` / `failures` / `openedAtMs` / `halfOpenProbeUntilMs`）；
- `ls:{tenantId}:model_runtime:rpm:{pool}:{yyyyMMddHHmm}`：租户分钟请求数计数（TTL 120s）；
- `ls:{tenantId}:model_runtime:tpm:{pool}:{yyyyMMddHHmm}`：租户分钟 Token 数计数（TTL 120s）；
- `ls:{tenantId}:model_runtime:conc:{pool}`：租户活跃并发 ZSET（member=`invocationId`，单成员租约分数 `expireAtMs = nowMs + Math.max(totalTimeoutMs + 15_000, 60_000)` 以覆盖长思考推理硬顶，Key 级兜底 TTL 300s）。

#### 2.1.2 数据流设计

主链路与异常/换 Hold/Abort 分支核心逻辑见 [CODE_DESIGN.md §模块三](CODE_DESIGN.md#模块三6-层可靠性治理编排与跨模型换-holdpackagesmodel-runtimesrccore)，关键不变量如下：
1. **先定模型后 Hold（BR-13）**：`auto_tier` 策略在 `estimateAndHold` 前完成 `fast`/`pro` 判定；若 `fast` 档全部候选处于熔断 `open` 态，自动升档拼接 `pro` 档可用候选并标记 `tier_decision_source = 'tier_escalation'`；若 `pro` 档全部不可用，**直接抛出 `MODEL_CIRCUIT_OPEN`**，严禁静默降档。
2. **双层超时总预算联动**：治理入口基于 `totalTimeoutMs` 与调用方 `AbortSignal` 构造组合信号 `AbortSignal.any([callerSignal, AbortSignal.timeout(totalTimeoutMs)])`；每次候选尝试取 `Math.min(attemptTimeoutMs, remainingMs)`，剩余预算 `< 500ms` 时终止切换，杜绝多备模型叠加突破总超时硬顶。
3. **985 真实契约对齐与换模型重 Hold（BR-03）**：`ModelBillingPort` 通过 `getActiveMeterPolicy(meterKey)` 复用 985 `pricingService.getActiveMeterByKey`（Redis 缓存）一次性返回 `{ active, freeOnFailure }`（不假定 `MeteringService.estimateAndHold` 返回 `freeOnFailure`）；预估输出 Token 强制取 `Math.max(128, mergedMaxOutputTokens)`；主模型无输出失败切换至不同 `modelKey` 的备模型时，先调用 `meteringService.releaseHold(ctx, { holdId, failureReason: 'FALLBACK_MODEL_SWITCH', forceCancel: true })`，再以派生子幂等键 `${idempotencyKey}:a${attempt}:${modelKey}` 发起新 Hold；若新 Hold 抛出 `BILLING_INSUFFICIENT_CREDITS`，立即终止切换并透传该错误。`tn_platform` 的 `calculatePlatformCost` 仅匹配 985 `ACTIVE` 规则并复用 `@lingshu/billing` `calculateUsageMetering`（`DRAFT`/`DISABLED` 一律返回 `null` 记 `0` 并标 `cost_unpriced = true`）。
4. **JSON L3 累加计费与流式首字后禁切备模型（BR-06）**：① 同步结构化触发 JSON L3 时在同一次 `attempt` 内执行，累加首次与 L3 两次调用的四维 `NormalizedTokenUsage`；若 L3 仍失败，抛出 `MODEL_STRUCTURED_OUTPUT_FAILED` 前按真实累加 `usage` 依据 `freeOnFailure` 结算（`false` → `settleCommit`；`true` → `releaseHold(forceCancel: false)`）并记入同一观测记录；② `chat.stream` 一旦向调用方吐出首个内容分片（`hasYieldedOutput === true`），**严禁 Fallback 切换备模型**；③ `try/finally` 保证释放 Redis ZSET 并发槽，未结算 Hold 按三分支处理：① 零输出且无真实 `usage` → `releaseHold(..., forceCancel: true)`；② 有真实 `usage`（含 L3 失败累加）→ 仅当 `freeOnFailure` 为 `true` 且异常失败时 `releaseHold(forceCancel: false)`，否则按真实 `usage` `settleCommit`；③ 有输出无 `usage` → `freeOnFailure === true` 则 `releaseHold(forceCancel: false)`，否则按 `Math.ceil(outputChars / 2)` 保守估算 `settleCommit`。
5. **观测弱依赖解耦（BR-08）**：`model_invocation_logs` 写入采用 `void repo.insert(...).catch(warn)` 异步非阻塞执行，DB 短暂抖动绝不反向导致主推理失败。

#### 2.1.3 接口设计

**A. `packages/model-runtime` 对外编程契约（唯一入口）**

```ts
export interface ModelRuntimeClient {
  readonly chat: {
    invoke<T = string>(ctx: TenantContext, req: ChatInvokeRequest<T>): Promise<ChatInvokeResult<T>>;
    stream<T = string>(ctx: TenantContext, req: ChatStreamRequest<T>): AsyncIterable<ChatStreamChunk<T>>;
  };
  readonly jev: {
    choice<K extends string>(ctx: TenantContext, req: JevChoiceRequest<K>): Promise<JevChoiceResult<K>>;
    noul(ctx: TenantContext, req: JevNoulRequest): Promise<JevNoulResult>;
    score(ctx: TenantContext, req: JevScoreRequest): Promise<JevScoreResult>;
  };
  readonly adminOps: {
    probeProvider(provider: DecryptedProviderConfig): Promise<{ ok: boolean; latencyMs: number; errorReason?: string }>;
    discoverVendorModels(provider: DecryptedProviderConfig): Promise<DiscoveredVendorModelsResult>;
  };
}
```

**B. 管理端 HTTP API（物理隔离于 `/api/v1/admin/model-gateway/*`）**

| 方法与路径 | 权限码 | 职责与核心校验 |
|---|---|---|
| `GET /overview/metrics` | `admin.model_gateway.read` | 查询时间窗（`24h`/`7d`/`30d`）与流量来源（`all`/`merchant`/`platform`）的 4 项 KPI、模型使用分布（按调用量/成本）、各策略用量成本排行、24h 调用与切换趋势。 |
| `GET /invocations` | `admin.model_gateway.read` | 分页查询调用明细（严禁返回 `redacted_*_body` 大字段），支持时间、来源、策略、模型、状态、`traceId` 筛选。 |
| `GET /invocations/:id` | `admin.model_gateway.read` | 返回单条调用详情（含中文路由切换轨、四维 Token 与脱敏正文摘要）。 |
| `GET /providers` / `POST /providers` / `PATCH /providers/:id` / `DELETE /providers/:id` | `read` / `manage` | 渠道列表与 CRUD；响应仅返 `apiKeyMask`；停用/删除校验旗下模型未被生效策略引用；写 `audit_logs` 并 `INCR` 配置版本号。 |
| `POST /providers/:id/probe` | `admin.model_gateway.manage` | 真实探活并更新 `last_probe_*` 字段，返回耗时或归一化中文错误。 |
| `POST /providers/:id/discover-models` | `admin.model_gateway.manage` | 按 4 大协议标准 `/models` 拉取厂商可用模型并标注同渠道已存在的 `alreadyImported: true`；不支持时返回 `supported: false` 供前端展示 COPY-09。 |
| `POST /providers/:id/import-models` | `admin.model_gateway.manage` | 幂等批量导入选中厂商模型（冲突 `(provider_id, provider_model_id)` 跳过不覆盖人工名），生成只读 `modelKey`。 |
| `GET /models` / `POST /models` / `PATCH /models/:id` | `read` / `manage` | 模型目录查询（联查 985 返回 `meterStatus` 与四维单价摘要）、手动注册与编辑（禁止修改 `modelKey`）；停用前校验策略引用。 |
| `GET /profiles` / `POST /profiles` / `PATCH /profiles/:profileKey` / `DELETE /profiles/:profileKey` | `read` / `manage` | 路由策略列表（区分 `system`/`custom` + 实时熔断态）与 CRUD；保存校验 985 `ACTIVE` 计价、能力匹配（缺 `vision`/`tool_use` 拦截；Jev 无 `logprobs` 返回 `warnings`）；系统策略禁止删除。 |
| `POST /profiles/:profileKey/reset-circuit` | `admin.model_gateway.manage` | 人工一键清除该策略下所有模型的 Redis 熔断 `open` 状态并记审计日志。 |
| `POST /playground/invoke` / `POST /playground/stream` (SSE) / `POST /playground/jev` | `admin.model_gateway.manage` | 720px 上下文试跑后端，强制以 `PLATFORM_TENANT_ID` (`COST_ONLY`) 执行，SSE 监听 `req.raw.on('close')` 联动 `AbortController.abort()`。 |

### 2.2 配置变更

| 配置项 | 当前用途与来源 | 默认值/缺失行为 | 生效时机 |
|---|---|---|---|
| `MODEL_CREDENTIAL_SECRET` | `apps/api/src/config/env.ts`：用于 `model_providers.encrypted_api_key` 的 AES-256-GCM 加解密主密钥。 | `development`/`test` 使用内置 dev 常量；`NODE_ENV=production` 缺失或长度 < 32 启动期 Fail-Fast 阻断启动。 | 进程启动 |
| `MODEL_RUNTIME_L1_TTL_MS` | `packages/model-runtime` 进程内只读配置缓存短 TTL。 | `5000`（ms），配合 Redis `config_ver` 校验实现 ≤ 5 秒全实例热生效。 | 进程启动 |

### 2.3 分模块详细设计

#### 2.3.1 多协议驱动、模型发现与缓存透传（`packages/model-runtime/src/protocols/`）

- 封装 4 个协议驱动（`openai_responses` / `openai_chat` / `anthropic_messages` / `google_gemini`）与 6 个供应商预设模板（DeepSeek、阿里云百炼、火山方舟、月之暗面 Kimi、智谱 GLM、自定义，仅提供默认 `protocol`、`baseUrl` 与能力推断启发式，运营可覆写）。
- **Prompt 缓存提示透传**：调用方在消息块标注 `cacheable: true` 时，`anthropic_messages` 驱动自动映射为 `providerOptions: { anthropic: { cacheControl: { type: 'ephemeral' } } }`；`openai_*` 与 DeepSeek 自动复用前缀缓存。
- **厂商模型发现**：OpenAI/Anthropic 调 `GET {baseUrl}/models`（携带对应鉴权头），Gemini 调 `GET {baseUrl}/v1beta/models?key=...`；超时 10s，404/405/501 统一归一化为 `{ supported: false, reasonCode: 'DISCOVERY_NOT_SUPPORTED' }` 触发 COPY-09。

#### 2.3.2 Chat 正交原语、JSON 三级修复与 Tool 参数归一化（`packages/model-runtime/src/capabilities/chat.ts`）

- `chat.invoke` / `chat.stream` 均原生支持可选 Zod `outputSchema` 与 `tools`：
  - **JSON 三级修复（同步）**：原始文本直接 `JSON.parse` + `outputSchema.safeParse`；失败进 **L1**（剥离 ` ```json ` 围栏与首尾非 JSON 噪声）；仍失败进 **L2**（纯 TS 容错修复尾逗号/单引号/未闭合括号）；仍失败进 **L3**（在同一次 `attempt` 内携带 Zod 格式化错误发起 1 次受控纠错调用，将两次调用的四维 `NormalizedTokenUsage` 累加并记入同一观测记录的 `json_repair_level = 'L3'`），再失败按真实累加 `usage` 依据 `freeOnFailure` 结算/释放后抛 `MODEL_STRUCTURED_OUTPUT_FAILED`。
  - **流式结构化（`chat.stream`）**：消费 Vercel AI SDK 流式分片，持续对增量缓冲区尝试 L2 补全解析产出 `partialObject`，流尾执行完整校验 + L1/L2 修复产出最终强类型 `object`（流式不做 L3 二次上游调用，且**一旦吐出首个内容分片即锁定当前候选模型，严禁 Fallback 切换备模型**）。
  - **Tool 参数归一化**：对 `toolCalls` 递归清洗 `undefined`/空字符串可选键、按目标 Zod Schema 尝试安全弱类型转换（如 `"42"` → `42`、`"true"` → `true`）后再 `safeParse`。

#### 2.3.3 Jev 轻量决策引擎（`packages/model-runtime/src/capabilities/jev.ts`）

- 提供 `jev.choice`、`jev.noul`、`jev.score` 三大原语：
  - 命中具备 `logprobs` 能力的模型时：以单字符字母标签（`A`/`B`/`C`...）约束输出 `maxOutputTokens: 1` + `logprobs: true, topLogprobs: 20`，经 `calibrateFromLogprobs` 计算归一化 bps 分布（和为 `10000`）与 `calibrated: true`；
  - 命中或切换到不支持 `logprobs` 的模型（或上游未返回有效 `topLogprobs`）时：自动降级为 `chat.invoke` + `outputSchema` 结构化自评，置信度通过 `capUncalibratedConfidence` 强制封顶 `≤ 8000 bps`，返回 `calibrated: false` 与 `degradedReason`。

#### 2.3.4 980 合规端口接通与 981 定时清理任务

- **980 三个真实 Adapter**（`apps/api/src/modules/compliance/adapters/model-runtime-compliance.adapters.ts`）：
  - `ComplianceRewritePort` → 调用 `chat.invoke`（`target: { mode: 'profile', profileKey: 'compliance.rewrite' }`、`guardMode: 'bypass_for_compliance'`、`outputSchema` 提取改写文本与词级替换对）；
  - `ComplianceSemanticReviewPort` → 调用 `chat.invoke`（`profileKey: 'compliance.semantic_review'`、`guardMode: 'bypass_for_compliance'`）；
  - `RewriteCandidateScorerPort` → 使用 `PLATFORM_TENANT_ID` 调用 `jev.choice` + `jev.noul` + `jev.score`（`profileKey: 'compliance.candidate_scorer'`），透传 `calibrated` 标记给 980 裁决器（`calibrated === false` 时阻断自动替换现役静态词）。
- **981 观测清理守护任务**（`packages/shared/src/jobs.ts` + `apps/job-worker/src/worker-app.ts`）：新增 `model.invocation-body-purge`（`30 3 * * *` Asia/Shanghai），分批（每批 1000 条）将 `created_at < NOW() - INTERVAL '30 days' AND body_purged_at IS NULL` 的行置空 `redacted_request_body`/`redacted_response_body` 并写 `body_purged_at`，同时清理 `created_at < NOW() - INTERVAL '180 days'` 的过期记录。

#### 2.3.5 985 Seed 重建与 `/tenants`、`/overview` 口径核验

- **Seed 重建**：更新 `packages/billing/src/domain/catalog-seed-data.ts`（及关联测试 `usage-metering.test.ts`、`catalog-pricing.routes.integration.test.ts`、`AdminMarginSimulatorPanel.test.tsx`、`credit-labels.ts`），删除旧两段式 `llm.deepseek-chat`，新建 `llm.deepseek.deepseek-chat`、`llm.aliyun_bailian.qwen-max` 等三段式初始 Seed；同时提供 4 条系统内置路由策略幂等 Seed（`compliance.rewrite`、`compliance.semantic_review`、`compliance.candidate_scorer`、`chat.general`）。
- **商业统计核验**：已核查 `packages/db/src/repositories/tenant.repository.ts` 第 59 行 `ne(tenants.id, 'tn_platform')` 与 `tenant.store.ts` 第 104 行，补充核验 `countActiveTenants()` 与 `/overview` 聚合逻辑，统一改用 `PLATFORM_TENANT_ID` 常量消除硬编码字符串并补单测覆盖。

#### 2.3.6 UI 组件沉淀与管理端 3 Tab 运营台（`packages/ui` & `apps/web-admin`）

- **`packages/ui` 增量沉淀（严格对齐 `lingshu-ui-ux` v4）**：
  - `packages/ui/src/chart.tsx`：新增 `ChartDonut`（纯 SVG 环形图，仅用 `var(--color-dataviz-1..6)`，中心展示总量/总成本，支持键盘与鼠标悬停焦点提示及图例），登记至画廊 `registry.ts` 并补键盘焦点与空态单测；
  - `packages/ui/src/dialog.tsx`：拆分 `ModalSize = 'md' | 'lg' | 'xl'` 与 `DrawerSize = 'sm' | 'md' | 'lg'`（避免与既有 `Modal size="xl"` 冲突），`Drawer` 使用 `w-full max-w-[560px]` / `max-w-[640px]`（默认） / `max-w-[720px]` 保障小视口自适应满宽降级；高危删除二次确认使用 `@lingshu/ui` `AlertDialog`（禁 `window.confirm`）。
- **共享原位计价抽屉（FR-16 / UI-02）**：
  - 将 `apps/web-admin/src/pages/billing/AdminMeterFormDrawer.tsx` 抽离升级为 `apps/web-admin/src/components/pricing/PricingMeterFormDrawer.tsx`：
    1. 补齐 `LLM_TOKEN` 缓存命中单价（`inputCachedPricePerMillionMicros`）与缓存写入单价（`cacheWritePricePerMillionMicros`）输入项；
    2. 支持 `lockedModel?: { modelKey: string; displayName: string }` 与 `activateImmediately?: boolean`（在 `/llm-gateway` 原位打开时锁定当前模型：① 新建规则直接传 `status: 'ACTIVE'` 调 `POST /api/v1/admin/pricing/meters`；② 若已存在 `DRAFT`/`DISABLED` 规则，因 985 后端 `updateMeterAdmin` 不修改状态，顺序调用 `PUT /pricing/meters/:meterKey` 保存单价后再调 `PATCH /pricing/meters/:meterKey/status` 切为 `ACTIVE`，两步幂等且第二步失败保留错误提示允许重试）；
    3. 在 `/billing` 新建 `LLM_TOKEN` 规则时调用 `GET /api/v1/admin/model-gateway/models` 渲染「关联模型资产」下拉选择器（已配价置灰），`FLAT_UNIT` 保持原手工填写不变；
    4. 前端按 `admin.pricing.manage` 控制入口可用性，无权限置灰并提示联系定价管理员。
- **`apps/web-admin/src/pages/llm-gateway/`（严格对齐原型 `spec/prototype/index.html`）**：
  - `LlmGatewayPage.tsx`（3 个一级 Tab：运行纵览 / 路由策略 / 渠道与模型）
  - `OverviewTab.tsx` + `InvocationDetailDrawer.tsx`（4 格指标胶囊 + `ChartDonut` + 水平排行 + `ChartTrend` + 轻表格 + 640px 详情抽屉）
  - `RoutingProfilesTab.tsx` + `RoutingProfileFormDrawer.tsx`（系统内置/自定义分区 + 560px 固定主备/智能分级编排抽屉 + 一键恢复主通道）
  - `ProvidersAndModelsTab.tsx` + `ProviderDetailDrawer.tsx`（二级切换：模型渠道/全部模型 + 渠道详情一键同步厂商模型 + 原位唤起 `PricingMeterFormDrawer`）
  - `ModelPlaygroundDrawer.tsx`（720px 全高宽抽屉，上下文锁定对象 + SSE 流式展示 + 停止生成 `AbortController` + 校准徽标）
  - 更新 `apps/web-admin/src/router/routes.tsx`：`/llm-gateway` 绑定 `['admin.model_gateway.read']`，文案改为「管理模型渠道、智能路由策略、原位配价与运行大盘。」，置 `implemented: true`。

### 2.4 供评审的代码设计（for review check）

核心跨模块契约、纯领域算法（智能分级、参数三层合并、四维 Token 归一化、Jev Logprobs 校准）、6 层可靠性治理管线（含换模型 `forceCancel: true` 重 Hold 与 `try/finally` 清理）、980 裁决护栏及 L3 门禁正则均已完整沉淀至同目录代码附录：[CODE_DESIGN.md](CODE_DESIGN.md)。

---

## 3. 风险评估

| 风险与触发条件 | 影响 | 缓解措施 | 验证方式 |
|---|---|---|---|
| **Redis 瞬时抖动或不可用** | 路由热缓存、熔断器或限流器读取失败导致全平台推理中断 | 配置缓存降级直查 PG；熔断器读取异常 fail-open（按 `closed` 放行并打告警）；限流器读取异常按配置策略短时降级放行并告警。 | Redis 断连故障注入集成测试 |
| **SSE 流式中断导致并发槽或 Hold 悬挂** | 租户并发额被占满或积分被长时间冻结至过期 | ZSET 并发槽自带租约 TTL 自动过期；Fastify SSE 监听 `req.raw.on('close')` 触发 `AbortController.abort()`；生成器 `try/finally` 强制清理并按 BR-06 结算/释放；995 已有 2 分钟僵尸 Hold 回收兜底。 | 流式中断三分支（零输出/有输出有 usage/有输出无 usage）真库集成测试 |
| **不同厂商 `usage` 字段语义差异导致双算或漏算** | 商家积分多扣/少扣或毛利统计失真 | `normalizeTokenUsage` 按协议显式区分 Anthropic（`input_tokens` 不含缓存）与 OpenAI/DeepSeek/Gemini（`prompt_tokens` 含缓存），并校验 `reasoningTokens` 不重复加总。 | 4 大协议真实响应 Fixture 单元测试 |
| **厂商私有网关不兼容标准 `/models` 接口** | 一键同步报错卡死运营流程 | 协议发现器捕获 404/405/501/非标准体归一化为 `supported: false`，前端展示 COPY-09 引导一键切换「手动注册模型」。 | 协议发现单测 + 管理端交互走查 |
| **观测正文意外泄漏 API Key 或高敏 PII** | 合规与安全风险 | 强制同步调用 `redactPayload` 清洗密钥/Bearer/手机号/证件号，VLM Base64 图像替换为 COS 引用/摘要；正文大字段 30 天定时置空。 | 脱敏单测（覆盖多类密钥/PII/Base64）+ 安全验收 |

---

## 4. 兼容性考量

| 端与版本/协议组合 | 是否兼容及依据 | breaking change / 旧端行为 | 是否需配套发版与上线顺序 |
|---|---|---|---|
| 全仓 `PLATFORM_AUDIT_TENANT_ID` → `PLATFORM_TENANT_ID` | 首期研发零历史兼容，全仓一次性替换（共涉及 `packages/shared` 与 `apps/api/src/modules/compliance`）。 | 旧符号移除，同仓 TS 编译期即校验零残留。 | 同一 PR/发布原子提交，无分步顺序要求。 |
| 985 初始 LLM Seed `llm.deepseek-chat` → `llm.deepseek.deepseek-chat` | 替换 Seed 与关联单测/展示标签；既有 `pricing_meters` 表结构不变。 | 旧 Seed 标识移除；本地/测试库重跑迁移与 Seed 即可。 | 先执行 `0013` 迁移与新 Seed，再启 `apps/api`。 |
| `packages/compliance` `RewriteCandidateScorerPort.compare` | 返回值新增可选字段 `calibrated?: boolean`（缺省按 `true` 处理）。 | 完全向后兼容既有 Wilson 默认实现与单测。 | 无需分步。 |

---

## 5. 任务分解

| 任务 | 关联模块/决策 | 变更文件（新增/修改/删除） | 前置依赖 | 交付物与验收条件 |
|---|---|---|---|---|
| **T1：共享契约、常量统一与 L3 门禁** | `packages/shared`、`scripts/check-constraints.mjs` | 修改：`ids.ts`、`errors.ts`、`permissions.ts`、`tenant.ts`、`jobs.ts`、`packages/shared/src/a2ui-hitl-handoff.test.ts`、`compliance-admin.service.ts`、`compliance.pg-redis.integration.test.ts`、`check-constraints.mjs`；新增：`packages/shared/src/model-runtime.ts` | 无 | `PLATFORM_TENANT_ID` 全仓替换零残留（含上述 2 处测试）；8 个 `MODEL_*` 错误码、2 个权限码与 `RedisKeys` 就绪；`pnpm check:constraints` 准确拦截源码逃逸与非 `model-runtime` 包的 `package.json` 模型 SDK 依赖声明（AC-06, AC-08）。 |
| **T2：DB Schema、迁移与 Seed 重建** | `packages/db`、`packages/billing` | 新增：`packages/db/src/schema/model-runtime.ts`、`packages/db/migrations/0013_model_runtime_gateway.sql`、`packages/db/src/repositories/model-runtime.repository.ts`、`packages/db/src/seeds/model-runtime-seed.ts`；修改：`packages/billing/src/domain/catalog-seed-data.ts` 及关联测试/标签 | T1 | 4 表迁移通过且满足零物理外键与全中文注释；旧 `llm.deepseek-chat` 清理并重建三段式 Seed；4 条系统路由策略幂等 Seed 就绪（AC-05, NFR-03）。 |
| **T3：`packages/model-runtime` 纯领域层与加密/脱敏** | `packages/model-runtime` | 新增：`package.json`、`tsconfig.json`、`src/domain/{tier-router,param-merger,token-normalizer,json-repair,jev-calibrator,redactor,error-classifier}.ts`、`src/security/credential-cipher.ts` 及对应单元测试 | T1 | 零 I/O 纯函数 100% 单元测试通过，覆盖 2 档分级、参数裁剪、4 协议四维 Token、JSON L1/L2 修复、Logprobs 校准与降级封顶、PII/密钥脱敏与 AES-GCM 往返（AC-01~04, AC-08）。 |
| **T4：`packages/model-runtime` 协议驱动、治理管线与能力门面** | `packages/model-runtime` | 新增：`src/protocols/{openai-responses,openai-chat,anthropic-messages,google-gemini,discovery,presets}.ts`、`src/infra/{redis-rate-limiter,redis-circuit-breaker,config-cache}.ts`、`src/core/runtime-pipeline.ts`、`src/capabilities/{chat,jev}.ts`、`src/index.ts` 及 PG+Redis 集成测试 | T2, T3 | 通过 Mock 上游 + 真 PG/Redis 集成测试，验证跨协议切换、双层超时总预算截断、换模型 `forceCancel: true` 重 Hold、余额不足终止、`fast→pro` 单向升档、JSON L3 累加计费与失败结算、流式首字后禁切备模型与 Abort 三分支、观测异常不阻塞主链路及 P95 ≤ 30ms（AC-01~04, AC-06, NFR-01~02）。 |
| **T5：980 合规端口接通、981 清理任务与管理端 API** | `packages/compliance`、`apps/api`、`apps/job-worker` | 修改：`packages/compliance/src/ports/index.ts`、`compliance-merchant.service.ts`、`apps/api/src/config/env.ts`、`apps/api/src/app.ts`、`apps/job-worker/src/worker-app.ts`、`tenant.repository.ts`；新增：`apps/api/src/modules/compliance/adapters/model-runtime-compliance.adapters.ts`、`apps/api/src/modules/model-gateway/{model-gateway.routes.ts,model-gateway.service.ts,model-gateway.store.ts}` 及集成测试 | T4 | 980×979 跨模块集成测试验证防递归与 `calibrated: false` 阻断自动替换；981 30/180 天清理任务真库验证；管理端全部 API 权限/审计/脱敏/原位配价联调通过；`/tenants` & `/overview` 排除 `tn_platform`（AC-05~07）。 |
| **T6：`@lingshu/ui` 增量组件与管理端 `/llm-gateway` + `/billing` 联动** | `packages/ui`、`apps/web-admin` | 修改：`packages/ui/src/{chart.tsx,dialog.tsx,index.tsx}`、画廊 `registry.ts`、`apps/web-admin/src/router/routes.tsx`、`AdminBillingPage.tsx`；新增：`apps/web-admin/src/components/pricing/PricingMeterFormDrawer.tsx`、`apps/web-admin/src/api/model-gateway-api.ts`、`apps/web-admin/src/pages/llm-gateway/*` | T5 | 3 Tab 运营台、渠道一键同步、原位即生效计价抽屉（含四维缓存进价与 `admin.pricing.manage` 守卫）、智能分级编排抽屉与 720px SSE 试跑抽屉全流程走查通过；`pnpm check:constraints` 全绿；执行 `web-design-guidelines` 离线逐行审计并清零 P0/P1（AC-05, AC-08, NFR-04）。 |

> **业务测试缺口回传**：本设计新增了多协议故障切换换 Hold、2 档智能分级跨档兜底、流式 Abort 结算三分支、渠道一键同步幂等去重、原位即生效计价联动与 980 未校准防误替换 6 条跨模块端到端业务链路，当前尚无 `mai-specs/979-model-runtime-core-and-ops/test/TEST_PLAN.md`。建议在方案评审通过后由编排者安排 `my-create-test-plan` 补齐业务验收用例。
