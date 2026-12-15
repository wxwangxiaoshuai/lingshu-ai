# 模型运行时治理、会话粘滞与精细观测大盘 技术方案

> Feature：955 | 有效需求来源：[spec/PRD.md](../spec/PRD.md)（2026-12-15 复审版）及 [spec/prototype/index.html](../spec/prototype/index.html) | Profile：standard | 模板：[TECH_DESIGN.tmpl.md](../../_templates/TECH_DESIGN.tmpl.md) | 代码基线：`main` @ `fd3c249` | 状态：待复评（已按 design_review.md 修订全部 P0/P1）

[返回需求简报](../BRIEF.md) · [查看产品需求规格（PRD）](../spec/PRD.md) · [查看代码设计附录（CODE_DESIGN.md）](CODE_DESIGN.md)

## 需求依据与验收

本技术方案唯一需求维护源为 [spec/PRD.md](../spec/PRD.md)，对应覆盖：

- **功能需求**：`FR-01`（会话粘滞路由）、`FR-02`（策略级轻量灰度分流）、`FR-03`（上游模型漂移定时与手动巡检）、`FR-04`（`auto_tier` 可选 JEV 语义复杂度分流）、`FR-05`（管理端 3 层精细观测大盘）、`FR-06`（Canary 按档位对比与一键切主/停止灰度）、`FR-07`（漂移穿透标黄与忽略降噪）、`FR-08`（调用明细按会话/轮次检索对账）。
- **存量变更**：`CHG-01`（策略配置弹窗升级为居中大弹窗 `Modal size="xl"`）、`CHG-02`（顶部就绪条新增上游下线汇总）、`CHG-03`（958 反向依赖保护扩展至灰度引用）。
- **核心验收标准**：`AC-01`～`AC-06`（会话粘滞与熔断/升档边界、Canary 确定性分桶与自动回退、漂移巡检防误报与忽略收敛、JEV 分流与 800ms 静默降级、大盘 PG SQL 聚合与安全切主审计、调用明细会话对账与双 UI 门禁）。
- **与真实代码基线的命名对齐及评审确认决策**：
  1. 真实管理端网关 API 前缀为 `/api/v1/admin/model-gateway/*`（PRD 文本中部分写为 `/api/v1/admin/llm-gateway/*`），本方案沿用真实路由前缀，前端页面路由仍为 `/llm-gateway`；
  2. 真实只读权限码为 `admin.model_gateway.read`（`packages/shared/src/permissions.ts`，PRD 文本写为 `admin.model_gateway.view`），写权限码为 `admin.model_gateway.manage`，本方案严格使用真实权限常量；
  3. **已确认决策（P0-3 方案 A，收紧 BR-03）**：经设计评审确认，启用灰度时**所有选定的灰度目标模型（含纯白名单灰度）均须已完成配价**（测试商家同样按实际执行模型结算，取消原「未配价模型允许用于白名单灰度」例外），与 `runtime-pipeline.ts` / `stream-pipeline.ts` 运行期未配价跳过保护（`SKIPPED_UNPRICED`）完全一致，避免白名单灰度 100% 回退主链。

---

## 1. 方案概述

### 1.1 设计目标和设计原则

以最小必要复杂度承接 Feature 958（多能力发现与策略强一致契约）、956（`agent-runtime` 透传 `affinityKey=sessionId` 与 `agentTrace`）与 959（`jev.default` 轻量裁决协议），交付模型网关在生产长跑阶段的**成本护航、安全灰度、漂移预警与体验观测**闭环：

1. **热路径零慢 I/O 与 Fail-Open 优先**：会话粘滞 Redis 查表增加延迟 P95 ≤ 3ms，超 50ms 或 Redis 不可用时静默降级跳过；JEV 语义分流默认关闭，开启时硬超时 800ms（可配 300～2000ms），异常/超时静默回退 `fast` 档并记录 `custom_router_fallback`。
2. **复用优先、契约单一真源（SSOT）**：所有新增枚举、Schema、校验与反向依赖逻辑沉淀在 `packages/shared`；漂移巡检直接复用 `packages/model-runtime/src/protocols/unified-discovery.ts` 与 `open-catalog.ts`；JEV 分流复用 `client.jev.choice`（`PLATFORM_TENANT_ID` + `COST_ONLY`，绝不扣商家积分）；大盘聚合改造为 PG SQL 原生聚合，消除原 `listMetricsWindowPlatform` 拉 10,000 行进 Node 内存的瓶颈。
3. **原型 1:1 复刻与极简高质感体验**：严格遵循 `.agents/skills/lingshu-ui-ux/SKILL.md` 与 `docs/design/lingshu-design-v4.html`（三层语义 Token、彻底零紫色、`apps/web-admin` 零颜色/字阶/圆角/阴影类与零原生表单控件、全局非必要零抽屉使用 `Modal size="xl"`、表格操作列 `sticky: 'right'` + 文字按钮、业务对象可读名称为主行、无样本项诚实展示 `—`），完整复刻 [prototype/index.html](../spec/prototype/index.html) 的 3 层大盘、原地策略大弹窗、按档位灰度对比、一键下钻对账与漂移核对交互，并在任务分解中纳入 `web-design-guidelines` 离线逐行审计。
4. **不做范围（严格收敛）**：不做 MAB 自动放量、不改商家端前台 UI、不接钉钉/企微外部告警推送、不对 `model_async_jobs` 做会话粘滞。

### 1.2 整体架构

```mermaid
flowchart LR
    subgraph Caller["调用方 (已就绪)"]
        AR["agent-runtime\n透传 affinityKey=sessionId & agentTrace"]
    end

    subgraph MR["packages/model-runtime"]
        TR["tier-router\n规则引擎 + 可选 JEV 裁决 (800ms 降级)"]
        CN["canary-router (新增)\n白名单优先 + 确定性哈希分桶"]
        ST["redis-sticky-store (新增)\nls:{tenantId}:model_sticky:{profile}:{tier}:{affinity}"]
        CP["candidate-planner (升级)\n先灰度分桶 -> 主链再查粘滞 -> 熔断过滤"]
        PL["runtime/stream-pipeline (升级)\n执行/自动回退主链 + 成功后写入粘滞 + 落盘观测字段"]
        DR["drift-detector + drift-sweep (新增)\n按域隔离比对 /models 与 L2 字典\n暴露于 adminOps.sweepModelDrifts"]
    end

    subgraph Storage["持久化与缓存"]
        PG[("PostgreSQL 16\nprofiles / assets / providers / invocation_logs")]
        RD[("Redis\n粘滞键 + 熔断键 + 巡检防重锁")]
    end

    subgraph Control["控制面与守护任务"]
        JW["apps/job-worker\n每日 04:00 (Asia/Shanghai) 薄封装调用 sweepModelDrifts"]
        API["apps/api\nSQL 聚合大盘 / 灰度切主 / 薄封装巡检 / 会话对账"]
        WA["apps/web-admin + packages/ui\n/llm-gateway 3层大盘 + XL策略大弹窗 + 增强 Combobox"]
    end

    AR --> CP
    TR --> CP
    CN --> CP
    ST <--> RD
    CP --> ST
    CP --> PL
    PL --> PG
    JW --> DR
    JW --> RD
    JW --> PG
    API --> DR
    API --> PG
    API --> RD
    WA <--> API
```

**分层变更边界**：
- `packages/shared`：扩展枚举/Schema（`ModelTrafficLane`、`ModelDriftStatus`、`CanaryConfig`、`AutoTierRules`、`TierDecisionSource`）、Redis Key 构造器、`MAINTENANCE_JOB_NAMES.MODEL_DRIFT_SWEEP`、958 契约与反向依赖评估（纳入灰度模型引用）。
- `packages/db`：增量迁移 `0029_model_runtime_governance.sql`（零物理外键、全中文注释，含 `tier_decision_latency_ms`）；Repository 改造大盘为 PG SQL 聚合、新增 Canary 对比聚合、会话/轮次过滤与聚合摘要、漂移状态读写。
- `packages/model-runtime`：新增 `redis-sticky-store.ts`、`canary-router.ts`、`jev-complexity-router.ts`、`drift-detector.ts`、`drift-sweep.ts`；升级 `unified-discovery.ts`（结构化状态码 + 超时参数 + `contextWindowTokens`）、`index.ts`（默认装配 `stickyStore` 与 `jevComplexityRouter`，暴露 `adminOps.sweepModelDrifts`）、`tier-router.ts`、`candidate-planner.ts`、`runtime-pipeline.ts`、`stream-pipeline.ts`、`chat.ts`、`jev.ts`（顺带补齐 `agentTrace` 透传）。
- `packages/ui`：扩展 `SelectOption` 支持 `description` 次行等宽展示，扩展 `Combobox` 支持远程搜索（`onSearchChange`、`shouldFilter`），同步更新画廊 `registry.ts` 与组件单测（门禁 U4/U5）。
- `apps/job-worker`：注册每日 04:00（东八区）`model_drift_sweep` 守护任务，薄封装调用 `modelRuntime.adminOps.sweepModelDrifts()`，严禁引用 `apps/api`。
- `apps/api`：升级 `overview/metrics`、`readiness`、`invocations`、`profiles`、`models`、`providers` 接口，新增 `canary/compare`、`canary/promote`、`canary/stop`、`drift/sweep`（薄封装调用 `modelRuntime.adminOps.sweepModelDrifts`）、`models/:id/ignore-drift` 及租户候选搜索接口。
- `apps/web-admin`：按静态原型与 `lingshu-ui-ux` v4 规范升级 `OverviewTab`、`RoutingProfileFormModal`（`size="xl"`）、`ProvidersAndModelsTab`、`ModelAssetFormModal`、`RoutingProfilesTab`、`InvocationsTab`、`GatewayReadinessBar`、`AssetImpactGuardModal`。

### 1.3 关键决策与 Review 索引

| 决策 | 推荐及理由 | 代价与备选 | 待判断事项/确认状态 | 详情 |
| ---- | ---------- | ---------- | ------------------- | ---- |
| 1. 缓存净节省估算方式（BR-08） | PG SQL 按 `model_key` 分组汇总 `SUM(input_cached_tokens)` 与 `SUM(cache_write_tokens)`（最多几十行），再在 Service 层按有效 `pricing_meters` 进价表做 `BigInt` 微元精算 | 备选：在日志表冗余写入 `cache_savings_micros` 字段（历史数据无法回溯、进价调整难重算）；或在 SQL 里解析 `pricing_meters.cost_config` JSONB（耦合计价结构）。当前方案零浮点、不拉明细行、天然复用 985 计价 | 已定型 | [2.3.4](#234-appsapi控制面聚合切主与漂移闭环) / [CODE_DESIGN §4](CODE_DESIGN.md#4-pg-sql-精细聚合与缓存净节省精算) |
| 2. 粘滞键查询超时保护（NFR-01） | 使用 `Promise.race([redis.get(key), timeout(50ms)])` 包裹单次粘滞读取，超时或异常立即 fail-open 跳过粘滞并记警告日志；写入采用异步 fire-and-forget（`setEx`），不阻塞主响应返回 | 备选：依赖 ioredis 全局 `commandTimeout`（会放大全局超时阈值至数秒，拖慢热路径）。单点 50ms 竞态保护隔离了 Redis 抖动，且代码不足 20 行 | 已定型 | [2.3.3](#233-packagesmodel-runtime核心治理链路) / [CODE_DESIGN §2](CODE_DESIGN.md#2-会话粘滞与-canary-灰度路由) |
| 3. `sessionId` / `turnId` 检索索引（BR-09） | 在 `model_invocation_logs` 新增两张 PG 部分表达式 B-Tree 索引：`((agent_trace_json->>'sessionId')) WHERE agent_trace_json IS NOT NULL` 与 `((agent_trace_json->>'turnId')) WHERE agent_trace_json IS NOT NULL` | 备选：新增冗余列 `session_id` / `turn_id`（需双写与回填存量行）。表达式索引零双写、自动覆盖 956 已有历史日志，且 `WHERE agent_trace_json IS NOT NULL` 显著压缩索引体积 | 已定型 | [2.1.1](#211-数据结构设计) |
| 4. JEV 语义分流自循环防护（BR-05） | 当 `profileKey === 'jev.default'` 或 `billingMode === 'COST_ONLY'` 的内部裁决调用自身进入路由时，强制跳过 `customRouter`，绝不递归调用自身；并复用 `AbortSignal.timeout(jevTimeoutMs)` 实现 800ms 硬超时 | 备选：依赖配置层禁止给 `jev.default` 开启 `auto_tier`（防御纵深不足）。运行时双重防护确保零死循环风险 | 已定型 | [2.3.3](#233-packagesmodel-runtime核心治理链路) / [CODE_DESIGN §3](CODE_DESIGN.md#3-jev-语义复杂度分流与静默降级) |
| 5. 巡检防重与共享执行器（FR-03/BR-06） | 将巡检执行器下沉至 `packages/model-runtime/src/core/drift-sweep.ts`，通过 `modelRuntime.adminOps.sweepModelDrifts(options)` 暴露（与 `discoverUnifiedProvider` / `probeCapabilities` 同构）；`apps/api` 与 `apps/job-worker` 仅做薄封装调用，共享 Redis 锁 `ls:sys:model_runtime:drift_sweep_lock`（TTL 120s，有界并发 4、单渠道 8s 超时）并按 `modelType` 能力域隔离比对 | 备选：放于 `apps/api` 被 `job-worker` 引用（违背 Monorepo 禁止 `apps/*` 互引铁律）；或手动巡检走 BullMQ 异步队列（无法即时返回汇总 Toast）。下沉至 `packages/model-runtime` 兼顾零重复、零跨应用耦合与即时反馈 | 已定型 | [2.3.3](#233-packagesmodel-runtime核心治理链路) / [CODE_DESIGN §5](CODE_DESIGN.md#5-上游模型漂移比对纯函数与按域隔离巡检执行器) |
| 6. 策略配置容器与大盘原地编辑（UI-01/UI-02） | 将现有 `RoutingProfileFormModal` 升级为居中大弹窗 `Modal size="xl"`（1040px，分区卡片布局），支持 `allowProfileSwitch` 模式（从大盘未选具体策略打开时顶部展示策略选择器，原地切换不跳 Tab）；绝不使用右侧抽屉；白名单选择器前置扩展 `@lingshu/ui` `Combobox` 远程搜索与双行渲染 | 备选：跳转至「路由策略」Tab 再打开弹窗（打断大盘分析心流）；或在业务层自写搜索框（违反门禁 U4/U5）。原地大弹窗 + 公共组件增强完全复刻静态原型且满足零抽屉与门禁要求 | 已定型 | [2.3.6](#236-packagesui--appsweb-admin管理端-ui-与原型复刻) |
| 7. 灰度目标模型配价门槛（P0-3 方案 A） | 启用灰度时，所有选定的灰度目标模型（含纯白名单灰度）均须已完成配价，测试商家同样按实际执行模型结算 | 备选（方案 B）：在运行期管线增加「白名单灰度免配价按 `COST_ONLY` 平台承担」特例（引入计费旁路复杂度）。方案 A 最简且与现有 `SKIPPED_UNPRICED` 逻辑完全自洽 | 已确认（方案 A） | [CODE_DESIGN §1](CODE_DESIGN.md#1-共享契约与反向依赖保护-packagesshared) |
| 8. JEV 裁决 P95 延迟口径（P1-1） | 在 `model_invocation_logs` 新增可空列 `tier_decision_latency_ms INTEGER`（仅调用 `customRouter` 时记录裁决耗时 ms），在大盘同一条 SQL 中用 `percentile_cont(0.95) FILTER (WHERE tier_decision_latency_ms IS NOT NULL)` 聚合 | 备选：单独查询全局 `jev.default` 子调用行的 P95（无法随 `trafficSource` / `profileKey` 筛选联动）。独立列单表聚合口径精确、零额外查询 | 已定型 | [2.1.1](#211-数据结构设计) / [CODE_DESIGN §4](CODE_DESIGN.md#4-pg-sql-精细聚合与缓存净节省精算-packagesdb--appsapi) |

---

## 2. 详细设计方案

### 2.1 核心结构设计

#### 2.1.1 数据结构设计

本次仅做**增量列与索引迁移**，不新建表，严格遵循零物理外键、全中文注释与多租户隔离规范。迁移文件：`packages/db/migrations/0029_model_runtime_governance.sql`。

```mermaid
erDiagram
    model_providers ||--o{ model_assets : "provider_id (逻辑外键)"
    model_assets ||--o{ model_routing_profiles : "fixed/fast/pro/canary 引用 (逻辑外键)"
    model_routing_profiles ||--o{ model_invocation_logs : "profile_key (逻辑外键)"

    model_providers {
        text id PK
        timestamptz last_drift_checked_at "新增: 最近上游漂移巡检时间"
        text last_drift_check_status "新增: OK|SKIPPED_UNSUPPORTED|FAILED_TIMEOUT|FAILED_ERROR"
        text last_drift_check_message "新增: 跳过或失败原因说明"
    }

    model_assets {
        text id PK
        text drift_status "新增: NORMAL|UPSTREAM_MISSING|CAPABILITY_DRIFT"
        text drift_fingerprint "新增: 确定性漂移指纹"
        jsonb drift_details_json "新增: 漂移差异结构化详情"
        timestamptz drift_detected_at "新增: 最近检测到漂移时间"
        text ignored_drift_fingerprint "新增: 运维已忽略的漂移指纹"
        timestamptz ignored_drift_at "新增: 忽略时间"
        text ignored_drift_by "新增: 忽略操作人用户 ID"
    }

    model_routing_profiles {
        text id PK
        integer sticky_ttl_seconds "新增: 会话粘滞热窗秒数(0关闭,默认900)"
        jsonb canary_config_json "新增: 策略级轻量灰度配置"
        jsonb auto_tier_rules_json "扩展: 支持 upgradeOnToolsMinCount=0、enableJevRouter、jevTimeoutMs"
    }

    model_invocation_logs {
        text id PK
        text tenant_id "已有: 强租户隔离列"
        text traffic_lane "新增: primary|canary (默认 primary)"
        boolean sticky_hit "新增: 会话粘滞是否命中 (灰度泳道恒为 null)"
        boolean canary_fallback "新增: 灰度候选失败后是否回退主链 (默认 false)"
        integer tier_decision_latency_ms "新增: 可空, 自定义语义路由(JEV)裁决耗时 ms"
        jsonb agent_trace_json "已有: 新增 sessionId/turnId 部分表达式索引"
    }
```

**字段约束与索引清单**：

1. **`model_providers`（平台级配置表）**：
   - `last_drift_checked_at TIMESTAMPTZ`：最近上游漂移巡检时间。
   - `last_drift_check_status TEXT`：最近巡检结果状态（`OK` / `SKIPPED_UNSUPPORTED` / `FAILED_TIMEOUT` / `FAILED_ERROR`）。
   - `last_drift_check_message TEXT`：跳过或失败的人类可读原因说明（如「无 `/models` 接口」「探测超时 8s」）。
2. **`model_assets`（平台级配置表）**：
   - `drift_status TEXT NOT NULL DEFAULT 'NORMAL'`：上游模型漂移状态（`NORMAL` 正常 / `UPSTREAM_MISSING` 上游已下线 / `CAPABILITY_DRIFT` 能力待核对）。
   - `drift_fingerprint TEXT`：确定性漂移指纹（`missing:{providerModelId}` 或 `cap:{sha256前16位}`），正常时为 `NULL`。
   - `drift_details_json JSONB`：结构化漂移差异（`{ checkedAt, diffs: Array<{ field, label, localValue, upstreamValue }> }`），供「核对并编辑」弹窗顶部渲染差异说明。
   - `drift_detected_at TIMESTAMPTZ`：最近检测到当前漂移的时间。
   - `ignored_drift_fingerprint TEXT`、`ignored_drift_at TIMESTAMPTZ`、`ignored_drift_by TEXT`：忽略降噪快照；仅当 `drift_fingerprint IS NOT NULL AND drift_fingerprint = ignored_drift_fingerprint` 时视为已忽略。
   - 新增部分索引：`idx_mmod_drift_status ON model_assets (drift_status) WHERE deleted_at IS NULL AND drift_status <> 'NORMAL'`。
3. **`model_routing_profiles`（平台级配置表）**：
   - `sticky_ttl_seconds INTEGER NOT NULL DEFAULT 900`：会话粘滞滑动热窗秒数，`0` 表示关闭，开启范围 `60..7200`（应用层 Zod + DB `CHECK (sticky_ttl_seconds = 0 OR (sticky_ttl_seconds >= 60 AND sticky_ttl_seconds <= 7200))`）。存量策略平滑默认启用 900s（15 分钟）。
   - `canary_config_json JSONB`：结构为 `CanaryConfig | null`：
     ```ts
     {
       enabled: boolean;
       percent: number;                // 0..50 整数
       whitelistTenantIds: string[];   // 最多 20 家
       fixedModelKey?: string | null;  // routingMode='fixed' 使用
       fastModelKey?: string | null;   // routingMode='auto_tier' 极速档使用
       proModelKey?: string | null;    // routingMode='auto_tier' 旗舰档使用
       startedAt?: string | null;      // ISO-8601，开启或更换灰度模型时刷新，用于大盘本轮隔离
     }
     ```
4. **`model_invocation_logs`（多租户业务日志表）**：
   - `traffic_lane TEXT NOT NULL DEFAULT 'primary'`：流量泳道（`primary` 主链 / `canary` 灰度）。
   - `sticky_hit BOOLEAN`：会话粘滞命中标记（`true` 命中 / `false` 未命中或打破 / `NULL` 未启用、未传 `affinityKey` 或灰度泳道）。
   - `canary_fallback BOOLEAN NOT NULL DEFAULT false`：灰度泳道候选失败/熔断后自动回退主链标记。
   - `tier_decision_latency_ms INTEGER`：智能分级自定义路由（JEV）单次裁决耗时（毫秒，可空；仅当调用 `customRouter` 时记录，含成功与超时降级，用于大盘精确统计 `jevObservability.p95LatencyMs`）。
   - 新增索引（支撑 NFR-02 大盘 30 天 ≤ 500ms 及 FR-08 会话检索）：
     - `idx_minv_session_id ON model_invocation_logs ((agent_trace_json->>'sessionId')) WHERE agent_trace_json IS NOT NULL`
     - `idx_minv_turn_id ON model_invocation_logs ((agent_trace_json->>'turnId')) WHERE agent_trace_json IS NOT NULL`
     - `idx_minv_lane_created ON model_invocation_logs (traffic_lane, created_at DESC) WHERE traffic_lane = 'canary'`（极小部分索引，专供 Canary 对比与灰度明细快速定位）

**Redis Key 新增规范（`packages/shared/src/tenant.ts` -> `RedisKeys`）**：
- `RedisKeys.modelRuntimeSticky(tenantId, profileKey, tier, affinityKey)` → `ls:{tenantId}:model_sticky:{profileKey}:{tier}:{affinityKey}`（值存 `modelKey`，滑动 TTL = `stickyTtlSeconds`）
- `RedisKeys.modelRuntimeDriftSweepLock()` → `ls:sys:model_runtime:drift_sweep_lock`（分布式防重锁，TTL 120s）

#### 2.1.2 数据流设计

**核心链路 1：带灰度、粘滞与 JEV 分流的同步/流式路由执行**

```mermaid
sequenceDiagram
    participant Caller as 调用方 (agent-runtime)
    participant CP as candidate-planner
    participant JEV as jev-complexity-router
    participant RD as Redis (粘滞/熔断)
    participant PL as runtime/stream-pipeline
    participant PG as PostgreSQL (invocation_logs)

    Caller->>CP: resolveCandidatePlan(target, affinityKey, messages, tools)
    alt routingMode === 'auto_tier'
        CP->>CP: 958 硬能力(proRequiredCapabilities/thinking) -> explicitHint -> 规则引擎
        opt 未直接判 pro 且 enableJevRouter=true 且非 jev.default 自身
            CP->>JEV: classify(signals, timeout=jevTimeoutMs)
            alt 800ms 内成功返回 fast/pro
                JEV-->>CP: tier, source='custom_router'
            else 超时/未绑定/异常
                JEV-->>CP: fallback='fast', source='custom_router_fallback'
            end
        end
    end
    CP->>CP: Canary 判定(白名单优先 -> 确定性哈希分桶)
    alt 命中灰度 且 对应档位配了灰度模型
        CP->>RD: 过滤熔断态(灰度模型置首 + 主链候选作回退)
        Note over CP: trafficLane='canary', stickyHit=null
    else 主链流量
        opt stickyTtlSeconds > 0 且传入 affinityKey
            CP->>RD: getSticky(50ms超时保护)
            alt 命中且在有效健康链内
                CP->>CP: 粘滞模型提至候选队首 (stickyHit=true)
            end
        end
    end
    CP-->>PL: CandidateResolutionPlan
    PL->>PL: 依次尝试候选 (含 958 能力/配价/熔断容灾)
    alt 主链成功 且 stickyTtlSeconds > 0 且有 affinityKey
        PL--)RD: 异步 setSticky(成功 modelKey, stickyTtlSeconds)
    end
    PL--)PG: 异步写入 invocation_logs (trafficLane, stickyHit, canaryFallback, tierDecisionSource, tierDecisionLatencyMs)
```

**核心链路 2：失败与降级边界**
- **灰度候选全失败或熔断**：因为候选列表已构造为 `[canaryCandidate, ...primaryCandidates]`，执行循环自动无缝降级到下一个候选（原主链首模型），命中主链后置 `canaryFallback = true`，商家侧零报错，且按实际成功执行的模型计费。
- **粘滞模型被移除策略链 / 熔断 / 不满足当次能力要求**：`candidate-planner` 在构建有效候选集合后才检查 `stickyModelKey` 是否存在于 `availableCandidates` 中；不在则自动忽略旧粘滞（`stickyHit = false`），本次调用成功后用新成功模型覆盖并续期 Redis 粘滞键。
- **`auto_tier` 升档与降级**：`fast` 与 `pro` 档位使用独立的粘滞键（`tier` 段不同），从 `fast` 升档 `pro` 不会污染原 `fast` 粘滞；`fast` 全熔断自动单向升档 `pro` 时，同样按 `pro` 档位处理并写入 `pro` 粘滞键。

#### 2.1.3 接口设计

所有管理端接口统一挂载在 `/api/v1/admin/model-gateway` 前缀下，遵循 `ApiResult<T>` 包装与 `admin.model_gateway.read` / `admin.model_gateway.manage` 鉴权。

| 方法与路径 | 权限 | 变更类型 | 核心输入 / 输出契约 | 错误与审计 |
| --- | --- | --- | --- | --- |
| `GET /overview/metrics` | `read` | 升级 | Query：`window`、`trafficSource`、新增可选 `profileKey`、`modelKey`。<br/>Response：保留原 `kpis` / `trend` / `modelDistribution` / `capabilityCostBreakdown`，新增：<br/>① `experienceKpis`：`{ ttftP50Ms, ttftP95Ms, tpotP50TokensPerSec, cacheHitRateBps, cacheNetSavingsMicros, cacheSavingsPricedCalls, stickyHitRateBps, stickyHitCalls, stickyEligibleCalls }`（无样本为 `null`，前端展示 `—`）；<br/>② `governance`：`{ tierBreakdown: { fastCalls, proCalls, jevDecidedCalls, totalAutoTierCalls }, jevObservability: { totalCalls, fastCalls, proCalls, fallbackCalls, fallbackRateBps, p95LatencyMs }, failover: { primaryFallbackCalls, primaryFallbackRateBps, canaryFallbackCalls, canaryFallbackRateBps }, jsonRepair: { totalEligibleCalls, totalRepairedCalls, totalRateBps, l1RateBps, l2RateBps, l3RateBps } }`；<br/>③ `profileRanking` 扩展 `ttftP95Ms`、`cacheHitRateBps`、`routingMode`；<br/>④ `activeCanaryProfiles`：当前启用灰度或窗内有灰度流量的策略摘要列表（含 `canaryStartedAt`、`percent`、`whitelistCount`、各档位是否配置灰度） | PG SQL 聚合，零内存全表扫描 |
| `GET /overview/canary-compare` | `read` | 新增 | Query：`profileKey`（必填）、`tier`（`'fixed' \| 'fast' \| 'pro'`，必填）、`window`、`trafficSource`。<br/>Response：`{ profileKey, profileDisplayName, tier, startedAt, ruleSummary, primaryModel, canaryModel, primary: LaneStats, canary: LaneStats, lowSampleWarning: boolean, highFallbackWarning: boolean }`，其中 `LaneStats = { calls, successRateBps, ttftP95Ms, tpotP50TokensPerSec, cacheHitRateBps, jsonRepairRateBps, avgCostCnyMicros, fallbackCalls }` | 按 `createdAt >= GREATEST(since, canaryStartedAt)` 隔离本轮数据 |
| `POST /profiles/:profileKey/canary/promote` | `manage` | 新增 | Body：`{ tier: 'fixed' \| 'fast' \| 'pro' }`。<br/>行为：事务内获取 `pg_advisory_xact_lock` → 校验灰度模型为 `ACTIVE` 且存在 → 将其提至对应链首位（去重，原主模型自动顺延为第二位即第一备选）→ 清空该档灰度配置（若策略无其他档灰度则 `enabled=false`）→ 递增 Redis `config_ver` → 写 `audit_logs`（`action: 'model_gateway.canary.promote'`） | 400 未配置该档灰度；409 契约失效 |
| `POST /profiles/:profileKey/canary/stop` | `manage` | 新增 | Body：`{ tier?: 'fixed' \| 'fast' \| 'pro' }`（缺省关闭整条策略灰度）。<br/>行为：同锁事务内关闭灰度配置 → 递增 `config_ver` → 写 `audit_logs`（`action: 'model_gateway.canary.stop'`） | 写审计含操作前后快照 |
| `PUT /profiles/:profileKey` | `manage` | 升级 | Body 新增 `stickyTtlSeconds`、`canaryConfig`，`autoTierRules` 允许 `upgradeOnToolsMinCount: 0` 及新增 `enableJevRouter`、`jevTimeoutMs`。校验规则见 BR-03/BR-05；若开启或变更灰度目标模型，自动刷新 `canaryConfig.startedAt = new Date().toISOString()` | 400 校验拦截（含文案 COPY-04/05、未配价拦截）；409 契约冲突 |
| `GET /readiness` | `read` | 升级 | Response 新增 `upstreamMissingModelsCount`、`upstreamMissingAffectedProfilesCount`（仅计未忽略的 `UPSTREAM_MISSING` 资产及引用它们的 `ACTIVE` 策略） | 无 |
| `POST /drift/sweep` | `manage` | 新增 | Body：`{ providerId?: string }`（不传则巡检全部 `ACTIVE` 渠道）。<br/>行为：尝试获取分布式锁 `modelRuntimeDriftSweepLock` → 并发上限 4、单渠道 8s 超时拉取 `/models` 并比对 → 返回 `{ scannedProviders, skippedProviders, failedProviders, missingCount, capabilityDriftCount, newlyDetectedCount, checkedAt }` | 409 若已有巡检任务正在执行（提示「巡检正在进行中，请稍候」） |
| `POST /models/:id/ignore-drift` | `manage` | 新增 | Body：无。<br/>行为：将当前 `driftFingerprint` 写入 `ignoredDriftFingerprint`，记录操作人与时间，写 `audit_logs`（`action: 'model_gateway.model.ignore_drift'`） | 404 模型不存在；400 当前无漂移 |
| `GET /invocations` | `read` | 升级 | Query 新增 `keyword`（统一精确匹配 `traceId` / `sessionId` / `turnId`，兼容旧 `traceId` 参数）、`trafficLane`（`'all' \| 'primary' \| 'canary' \| 'canary_fallback' \| 'jev_fallback'`）。<br/>Response 新增可选 `sessionSummary`（当 `keyword` 命中 `sessionId` 或 `turnId` 时返回：`{ matchType: 'session' \| 'turn', matchValue, totalCalls, cacheHitRateBps, totalInputTokens, totalOutputTokens, totalCostCnyMicros, totalChargedPoints }`） | 无 |
| `GET /tenants/options` | `read` | 新增 | Query：`q?: string`（按商家名称或 `tenantId` 模糊搜，限返回 20 条）、`ids?: string[]`（回显已选白名单租户名称）。<br/>Response：`Array<{ tenantId, tenantName, status }>`（满足白名单选择器「主行商家名 + 次行等宽 ID」规范） | 仅返回非敏感展示字段 |

---

### 2.2 配置变更

| 配置项 | 当前用途与来源 | 默认值/缺失行为 | 生效时机 |
| ------ | -------------- | --------------- | -------- |
| `MODEL_DRIFT_SWEEP_CRON` | `packages/shared/src/jobs.ts` 中 `MAINTENANCE_JOB_DEFINITIONS` 新增 `MODEL_DRIFT_SWEEP` 调度定义 | `0 4 * * *`（`tz: 'Asia/Shanghai'`，每日 04:00） | `job-worker` 启动自动 `upsertScheduler` |
| `MODEL_DRIFT_PROVIDER_TIMEOUT_MS` | 单渠道 `/models` 巡检超时常量（定义于 `drift-sweep` 服务常量，无需新增环境变量） | `8000`（8 秒） | 立即生效 |
| `MODEL_STICKY_READ_TIMEOUT_MS` | 热路径 Redis 粘滞读取保护超时常量（定义于 `redis-sticky-store.ts`） | `50`（50ms，超时 fail-open） | 立即生效 |

---

### 2.3 分模块详细设计

#### 2.3.1 `packages/shared`（契约与反向依赖保护）

- **`packages/shared/src/model-runtime.ts`**：
  - 新增 `MODEL_TRAFFIC_LANES = ['primary', 'canary']`、`ModelTrafficLaneSchema`、`MODEL_DRIFT_STATUSES = ['NORMAL', 'UPSTREAM_MISSING', 'CAPABILITY_DRIFT']`、`ModelDriftStatusSchema`、`MODEL_DRIFT_CHECK_STATUSES = ['OK', 'SKIPPED_UNSUPPORTED', 'FAILED_TIMEOUT', 'FAILED_ERROR']`。
  - `TierDecisionSourceSchema` 追加 `'custom_router_fallback'`。
  - `AutoTierRulesSchema` 变更：`upgradeOnToolsMinCount` 改为 `z.number().int().min(0).max(50)`（原 `min(1)`）；新增 `enableJevRouter: z.boolean().default(false)`、`jevTimeoutMs: z.number().int().min(300).max(2000).default(800)`。`DEFAULT_AUTO_TIER_RULES` 补充这两个默认值，兼容存量 JSON 反序列化。
  - 新增 `CanaryConfigSchema` 及配置校验纯函数 `validateCanaryBusinessRules(input)`：校验 `percent ∈ [0, 50]`、`whitelistTenantIds.length ≤ 20`、开启时至少有占比或白名单、至少选 1 个目标模型、不与对应主链首模型相同、且**所有选定的灰度目标模型（含纯白名单灰度，P0-3 方案 A）均已完成配价**。
- **`packages/shared/src/model-policy-contract.ts` & `model-policy-impact.ts`**：
  - `PolicyContractProfileRef` 扩展可选 `canaryConfig?: CanaryConfig | null`。
  - `evaluateRoutingProfileContract`：若 `canaryConfig?.enabled` 为真，逐一校验 `fixedModelKey`/`fastModelKey`/`proModelKey` 是否为 `ACTIVE` 且满足对应档位 958 能力强一致契约（含 `thinkingPolicy`、多模态与 `proRequiredCapabilities`）。
  - `evaluateAssetChangeImpact`（CHG-03）：`affectedChains` 类型扩展为 `('fixed' | 'fast' | 'pro' | 'canary_fixed' | 'canary_fast' | 'canary_pro')[]`；若某模型仅被灰度配置引用，删除/停用时返回 `verdict: 'CONFIRM_REMOVE_BACKUP'`，并在 `executeModelRemovalInTx` 确认后自动清空对应灰度目标模型字段（若整条策略已无灰度目标则自动关闭 `canaryConfig.enabled = false`）。
- **`packages/shared/src/tenant.ts` & `jobs.ts`**：
  - `RedisKeys` 新增 `modelRuntimeSticky` 与 `modelRuntimeDriftSweepLock`。
  - `MAINTENANCE_JOB_NAMES` 新增 `MODEL_DRIFT_SWEEP: 'model.drift.sweep'`，在 `MAINTENANCE_JOB_DEFINITIONS` 注册每日 04:00（`Asia/Shanghai`）。

#### 2.3.2 `packages/db`（增量迁移与 SQL 精细聚合）

- **Schema & 迁移**：
  - 修改 `packages/db/src/schema/model-runtime.ts`，补齐 4 张表的新增字段定义（带中文注释）。
  - 新增 `packages/db/migrations/0029_model_runtime_governance.sql`，包含全部 `ALTER TABLE ... ADD COLUMN`、`CHECK` 约束、部分索引与 `COMMENT ON COLUMN`。
- **Repository（`packages/db/src/repositories/model-runtime.repository.ts`）**：
  - **废弃应用层遍历聚合**：新增 `modelInvocationLogRepository.getOverviewAggregatePlatform(tx, filter)`，通过 5 条轻量 PG SQL 并行聚合（共用同一 `WHERE` 条件：`created_at >= since` + `trafficSource` + 可选 `profileKey` + 可选 `modelKey`）：
    1. 总览 + 体验 + 治理 + JSON 修复单表条件聚合（`FILTER (WHERE ...)` + `percentile_cont(0.5 / 0.95) WITHIN GROUP (ORDER BY ...)`），精确落实 BR-08（TTFT 仅计 `ttft_ms > 0`；TPOT 仅计 `output_tokens + COALESCE(reasoning_tokens, 0) >= 2 AND total_latency_ms - ttft_ms >= 50` 且取 `percentile_cont(0.5)`；`jev_p95_latency_ms` 取 `percentile_cont(0.95) WITHIN GROUP (ORDER BY tier_decision_latency_ms) FILTER (WHERE tier_decision_latency_ms IS NOT NULL)`）；
    2. 按 `model_key` 分组聚合（calls、costMicros、tokens、cachedTokens、cacheWriteTokens），同时支撑「模型使用分布」与「缓存净节省微元精算」；
    3. 按 `profile_key` 分组聚合（calls、costMicros、points、ttftP95Ms、cacheHitRate），支撑「策略体验排行」；
    4. 按时间桶（`date_trunc('hour' | 'day', created_at AT TIME ZONE 'Asia/Shanghai')`）聚合 `calls` 与 `fallbacks`；
    5. 按 `capability_family` 分组聚合成本分布。
  - 新增 `modelInvocationLogRepository.getCanaryComparePlatform(tx, { profileKey, tier, since, trafficSource })`：单条 SQL 按 `traffic_lane` 分组聚合 7 项对比指标与 `canary_fallback` 次数。
  - 升级 `modelInvocationLogRepository.listPlatform(tx, filter)`：支持 `keyword`（精确匹配 `trace_id` / `agent_trace_json->>'sessionId'` / `agent_trace_json->>'turnId'`）与 `trafficLane`（`primary` / `canary` / `canary_fallback` / `jev_fallback`）；新增 `getSessionSummaryPlatform(tx, { matchType, matchValue, since, trafficSource })` 返回单行会话/轮次聚合摘要。
  - `modelAssetRepository` & `modelProviderRepository` 新增漂移状态批量更新与单模型忽略漂移方法（`*Platform`，强制 `PlatformTx`）。

#### 2.3.3 `packages/model-runtime`（核心治理链路与共享巡检执行器）

- **默认工厂装配（`src/index.ts` -> `createModelRuntime`）**：
  - 在 `createModelRuntime(deps)` 内部默认构造并装配以下两项能力，一次性覆盖 `apps/api`、`apps/agent-worker`、`apps/job-worker` 全部实例化入口（不依赖外层调用方重复装配）：
    1. 默认构造 `stickyStore = createRedisStickyStore(deps.redis, logger)` 并注入 `pipelineDeps`；
    2. 先以不含 `customRouter` 的 `basePipelineDeps` 构造 `jevCap = createJevCapability(basePipelineDeps, executor, jevDriver)`，再构造默认语义分流器 `defaultCustomRouter = createJevComplexityRouter({ logger, isJevProfileBound, invokeJevChoice })`（其中 `isJevProfileBound` 异步读取 `configCache.getSnapshot()` 核对 `jev.default` 策略及有效链是否存在，`invokeJevChoice` 调用 `jevCap.choice` 并继承父请求 `traceId`）；将 `customRouter: deps.customRouter ?? defaultCustomRouter` 注入 `chatPipelineDeps`（保留 `deps.customRouter` 覆写入口以便单测注入）。
  - 在 `client.adminOps` 中新增 `sweepModelDrifts(options?: { readonly providerId?: string }): Promise<ModelDriftSweepResult>`，与既有 `discoverUnifiedProvider` / `probeCapabilities` 同构。
- **会话粘滞（`src/infra/redis-sticky-store.ts`）**：
  - 封装 `createRedisStickyStore(redis, logger)`，暴露 `getStickyModel(tenantId, profileKey, tier, affinityKey)`（带 50ms `Promise.race` 超时保护与 fail-open）和 `setStickyModel(tenantId, profileKey, tier, affinityKey, modelKey, ttlSeconds)`（`SET key val EX ttl`，异常仅记 warn 不抛错）。
- **Canary 分流纯函数（`src/domain/canary-router.ts`）**：
  - `decideCanaryLane({ tenantId, profileKey, tier, affinityKey, canaryConfig })`：
    1. 未启用或对应档位未配灰度模型 → `{ lane: 'primary', canaryModelKey: null }`；
    2. `whitelistTenantIds.includes(tenantId)` → 100% `{ lane: 'canary', canaryModelKey }`；
    3. `percent > 0`：有 `affinityKey` 时用 FNV-1a 32-bit 哈希 `fnv1a32(profileKey + ':' + affinityKey) % 100 < percent`；无 `affinityKey` 时 `Math.floor(Math.random() * 100) < percent`。
- **JEV 语义复杂度分流器（`src/domain/jev-complexity-router.ts`）**：
  - 实现 `ComplexityRouterPort`：`createJevComplexityRouter({ logger, isJevProfileBound, invokeJevChoice })`。
  - 从最新用户消息提取前 600 字摘要 + 工具数/输入长度摘要，继承父请求 `traceId`，使用 `AbortSignal.timeout(jevTimeoutMs)` 调用 `jevCap.choice<'fast' | 'pro'>`（`target: { mode: 'profile', profileKey: 'jev.default' }`、`PLATFORM_TENANT_ID` + `COST_ONLY`、唯一 `idempotencyKey`、选项 `[{ key: 'fast', ... }, { key: 'pro', ... }]`），读取 `res.winnerKey`。
  - `tier-router.ts` 围绕 `customRouter.classify` 记录 `tierDecisionLatencyMs = Date.now() - startedAt` 并写入 `CandidateResolutionPlan`；任何未绑定、超时、熔断或异常均捕获并静默返回 `fast` + `custom_router_fallback` + 实际耗时 + 结构化 warn 日志。
- **候选规划与管线升级（`candidate-planner.ts` / `runtime-pipeline.ts` / `stream-pipeline.ts` / `chat.ts` / `jev.ts`）**：
  - `CandidateResolutionPlan` 新增 `trafficLane: ModelTrafficLane`、`stickyHit: boolean | null`、`stickyConfig?: { profileKey, tier, affinityKey, ttlSeconds } | null`、`canaryModelKey?: string | null`、`tierDecisionLatencyMs?: number | null`。
  - 候选查找均使用 `ResolvedModelCandidate` 真实字段 `c.modelKey`。
  - `chat.ts` 将 `req.affinityKey` 与 `ctx.traceId` 透传给 `resolveCandidatePlan`；`jev.ts` 顺带补齐 `agentTrace: req.agentTrace` 透传。
  - `runtime-pipeline.ts` 与 `stream-pipeline.ts` 在调用成功后：
    - 若 `plan.trafficLane === 'canary'` 且实际成功模型 !== `plan.canaryModelKey`，置 `canaryFallback = true`；
    - 若 `plan.trafficLane === 'primary'` 且 `plan.stickyConfig` 存在，异步写入/续期粘滞键；
    - 将 `trafficLane`、`stickyHit`、`canaryFallback`、`tierDecisionLatencyMs` 一并写入 `model_invocation_logs`。
- **统一发现扩展（`src/protocols/unified-discovery.ts`）**：
  - `fetchRawItems(provider, timeoutMs)` 支持传入超时毫秒数（默认沿用 `DISCOVERY_TIMEOUT_MS`，巡检传 `8000`），不再吞没状态码和超时异常，返回结构化结果码：`OK` / `SKIPPED_UNSUPPORTED`（404/405/501）/ `FAILED_TIMEOUT`（`TimeoutError`/`AbortError`）/ `FAILED_ERROR`（其他非 2xx 或网络异常）；
  - `DiscoveredUnifiedDomainStatus` 新增 `checkStatus: ModelDriftCheckStatus`，保持既有 `ok` / `modelCount` / `message` 字段向后兼容；
  - `parseNativeMetadata` 提取上游原生上下文窗口（`context_length` / `input_token_limit` / `max_context_length`），与 L2 `lookupOpenCatalog` 的 `contextWindowTokens` 合并（原生优先于 L2 字典），在 `DiscoveredUnifiedModel` 附带 `contextWindowTokens?: number`。
- **漂移比对纯函数（`src/domain/drift-detector.ts`）与共享巡检执行器（`src/core/drift-sweep.ts`）**：
  - `evaluateProviderAssetDrifts` **按 `modelType`（能力域）隔离判定**：仅接收单个能力域且该域 `checkStatus === 'OK'` 与上游列表非空时的资产集合与上游模型映射；失败、超时或跳过域下的任何本地模型严禁进入比对或改写 `drift_status`（彻底消除多域渠道中 `llm` 失败而 `moderation_aliyun` 成功导致 `llm` 模型误报 `UPSTREAM_MISSING` 的风险）；
  - `sweepModelDrifts(deps, options)`：获取 `RedisKeys.modelRuntimeDriftSweepLock()`（TTL 120s，冲突抛 `AppError.conflict`）→ 加载 `ACTIVE` 渠道与 `ACTIVE` 资产，拉取 L2 `getOpenCatalog` → 有界并发（并发度 4）逐渠道调用 `discoverUnifiedProviderModels(account, { catalog, timeoutMs: 8000 })` → 按域隔离调用 `evaluateProviderAssetDrifts` → 汇总渠道 `last_drift_check_status`（优先级：`FAILED_TIMEOUT` / `FAILED_ERROR` > `SKIPPED_UNSUPPORTED` > `OK`）与 `last_drift_check_message` → 事务批量写回 `model_providers` 与 `model_assets` 漂移状态并返回汇总计数。

#### 2.3.4 `apps/api`（控制面聚合、切主与薄封装巡检）

- **`model-gateway-observability.helpers.ts`**：
  - 重写 `getOverviewMetrics` 调用 `modelInvocationLogRepository.getOverviewAggregatePlatform`；结合 `pricingMeterRepository`（按 `modelKey` 批量查有效进价，最多几十条）用 `BigInt` 精算 `cacheNetSavingsMicros`（扣除显式 `cacheWrite` 溢价，未配价模型不计入）；同时返回 `activeCanaryProfiles` 与精确聚合的 `jevObservability.p95LatencyMs`。
  - 新增 `getCanaryCompare`、`promoteCanary`、`stopCanary`。
  - 升级 `listInvocations`：当 `keyword` 精确匹配出 `sessionId` 或 `turnId` 时并行查 `getSessionSummaryPlatform`，返回顶部聚合摘要条数据。
- **漂移巡检与忽略接口（`model-gateway.service.ts` / `model-gateway.routes.ts`）**：
  - `POST /drift/sweep` 薄封装调用 `modelRuntime.adminOps.sweepModelDrifts({ providerId })`，无重复巡检编排代码；锁冲突返回 HTTP 409。
  - `POST /models/:id/ignore-drift` 写入 `ignoredDriftFingerprint` 与审计日志。
- **`model-gateway-bff.helpers.ts`**：
  - `computeGatewayReadiness` 扩展统计未忽略的 `UPSTREAM_MISSING` 模型数与受影响 `ACTIVE` 策略数（检查 `fixed`/`fast`/`pro` 链及已启用的 `canaryConfig`）。
  - `toRoutingProfileDto` 附带 `driftedModels: Array<{ modelKey, displayName }>`（仅未忽略的 `UPSTREAM_MISSING`），支撑策略列表穿透标黄。

#### 2.3.5 `apps/job-worker`（每日漂移巡检守护任务）

- 在 `apps/job-worker/src/jobs/model-drift-sweep.job.ts` 注册 `MAINTENANCE_JOB_NAMES.MODEL_DRIFT_SWEEP` 处理器，**直接调用 `modelRuntime.adminOps.sweepModelDrifts()`**（严禁引用 `apps/api`），若遇到人工触发持锁冲突则记 info 日志正常跳过，记录结构化汇总日志（扫描/跳过/失败/新增漂移计数）。
- 在 `apps/job-worker/src/worker-app.ts` 的 `maintenanceHandlers` Map 中挂载该处理器，启动时随 `MAINTENANCE_JOB_DEFINITIONS` 自动完成每日 `04:00 (Asia/Shanghai)` 调度注册。

#### 2.3.6 `packages/ui` & `apps/web-admin`（公共组件增强与管理端原型复刻）

严格遵循 `lingshu-ui-ux` v4 规范与 [prototype/index.html](../spec/prototype/index.html)，**100% 复用 `@lingshu/ui` 语义原语与组件，业务层仅写布局类，零硬编码 Hex、零紫色、零原生表单控件、零抽屉**：

**前置公共组件增强（`packages/ui`，满足门禁 U4/U5）**：
- `packages/ui/src/select.tsx`：`SelectOption` 新增可选字段 `description?: string`（向后兼容）。
- `packages/ui/src/combobox.tsx`：`ComboboxProps` 新增可选 `onSearchChange?: (query: string) => void`（受控远程搜索回调）与 `shouldFilter?: boolean`（远程搜索时传 `false` 传递给 `Cmdk`，禁用前端二次过滤）；当 `opt.description` 存在时渲染双行选项（主行 `opt.label`，次行等宽弱化 `opt.description`）。
- 同步更新 `packages/ui/src/gallery/registry.ts` 画廊示例与 `Combobox` 单元测试。

| 目标文件 | 复刻原型功能与关键体验设计 | 复用 `@lingshu/ui` 组件 |
| --- | --- | --- |
| `GatewayReadinessBar.tsx` | 新增第 5 项按钮 `{N} 个模型上游已下线（影响 {M} 条策略）`，点击回调 `LlmGatewayPage` 切至「渠道与模型」Tab 并预设 `subTab='models'` + `modelFilter='drift'` | `Button(variant="link")`、`StatusBadge` |
| `OverviewTab.tsx` | **3 层克制大盘**：<br/>• 顶部筛选栏：时间窗 + 流量来源 + 策略可读名下拉 + 模型可读名下拉 + 右侧「配置策略灰度与粘滞 / 编辑该策略」（**原地打开 `RoutingProfileFormModal` 不跳 Tab**）+「刷新数据」；<br/>• 第一层 A（5 格 `StatCard`）：总调用、成功率、P95 总耗时、采购成本、在途异步；<br/>• 第一层 B（4 格 `Surface(tone="subtle")` 体验护航条）：TTFT P50/P95、输出吞吐中位数、缓存命中率与净节省、会话粘滞命中率（全等宽数字，无样本展示 `—`）；<br/>• 第二层：保留 `ChartTrend` + `ChartDonut` 双栏；新增「路由治理与软故障」卡片（智能分级占比条用 `ChartDistributionBar` 遵循 `dataviz-1/2/4`、JEV 专项观测行+下钻按钮、容灾切备与灰度回退行+下钻按钮、JSON 修复率 L1/L2/L3 行）与「策略体验排行」`LightTable`（新增 TTFT P95、缓存命中率列，**点击行下钻调用明细**）；<br/>• 第三层（按需显隐）：独立拆分为 `CanaryCompareCard.tsx` | `SelectInput`、`Button`、`StatCard`、`Surface`、`Text(mono)`、`ChartTrend`、`ChartDonut`、`ChartDistributionBar`、`LightTable`、`InlineCallout`、`StatusBadge` |
| `CanaryCompareCard.tsx`（新增） | **灰度效果对比区**：顶部策略选择器 + `auto_tier` 档位 `SegmentedControl`（极速档/旗舰档）+ 本轮起始时间与分流规则 `Tag` +「调整灰度」「停止灰度」「{档位}全量切主」(`variant="primary"`)；双列对比「主链」与「灰度」（灰度侧使用柔和品牌浅底 `Surface`，右上角可点击「灰度 · 回退 N 次 →」下钻明细）；切主/停止走 `AlertDialog` 二次确认，低样本（`<50`）或高回退（`>5%`）时弹窗内叠加 `InlineCallout(tone="warning")`；无 `manage` 权限隐藏/禁用写按钮 | `Card`、`Surface`、`SelectInput`、`SegmentedControl`、`Tag`、`Button`、`AlertDialog`、`InlineCallout`、`Text(mono)` |
| `RoutingProfileFormModal.tsx` | 升级为 `Modal size="xl"`（居中大弹窗，零抽屉）；支持 `allowProfileSwitch`（从大盘未预选策略打开时顶部展示目标策略 `SelectInput` 原地切换）；新增 3 个分区卡片：①「会话粘滞路由」（`Switch` + 热窗分钟输入 1～120）；②「智能分级规则」增强（工具数阈值允许填 `0` + 轻量语义分流 `Switch` + 超时上限 300～2000ms + `proRequiredCapabilities` 含 `tool_use` 时行内 `InlineCallout` 提示）；③「轻量灰度分流」浅蓝分区（`Switch` + 占比 0～50% + 按模式/档位选模型 + 未配价统一拦截 + 单价高于主模型 `InlineCallout(tone="warning")` + 白名单租户采用「增强 `Combobox`（`shouldFilter={false}` + `onSearchChange` 远程查 `/tenants/options` + 双行展示主行商家名/次行等宽 ID）选中即追加至已选 `Tag` 列表」组合模式） | `Modal(size="xl")`、`ModalFormFooter`、`Surface`、`Switch`、`FormField`、`TextInput`、`SelectInput`、`Combobox`、`Tag`、`InlineCallout` |
| `ProvidersAndModelsTab.tsx` + `ModelAssetFormModal.tsx` | 渠道视图新增「最近巡检时间」「上游巡检状态」列与「重试巡检 / 刷新 /models」文字按钮；模型目录顶部新增 `SegmentedControl`（`全部模型` / `待配价` / `上游漂移 (N)`）+ 右侧「最近巡检时间」+「立即巡检漂移」按钮（Toast 反馈汇总）；模型表新增「上游状态」列，操作列 `sticky: 'right'` + 文字按钮（`variant="text"` / `danger-outline`）；`CAPABILITY_DRIFT` 点「核对并编辑」复用 `ModelAssetFormModal`，顶部展示 `InlineCallout(tone="info")` 差异摘要并保留人工锁定字段 | `SegmentedControl`、`DataTable`、`StatusBadge`、`Button(variant="text")`、`InlineCallout`、`toast` |
| `RoutingProfilesTab.tsx` + `AssetImpactGuardModal.tsx` | 策略卡片标题区新增轻标签（`粘滞 {N}m`、`灰度 {P}%` / `白名单灰度`）；受 `UPSTREAM_MISSING` 影响的策略渲染穿透标黄 `InlineCallout(tone="warning")` +「去替换」按钮；`AssetImpactGuardModal` 支持展示灰度模型引用并一键移出 | `Tag`、`InlineCallout`、`Button`、`Modal` |
| `InvocationsTab.tsx` + `InvocationDetailModal.tsx` | 原 `traceId` 输入升级为统一标识检索框（支持 `traceId`/`sessionId`/`turnId`），新增「流量泳道」`SelectInput`（全部/主链/灰度/灰度回退/语义分流降级）；命中会话/轮次时表格上方展示单行 `Surface` 聚合摘要条；列表展示泳道与粘滞标签（灰度不打粘滞标）、次行等宽 `turnId · stepSeq`、`TTFT / 总耗时`；详情弹窗展示泳道、档位决策来源、粘滞/回退状态与链路 ID 一键复制 | `TextInput`、`SelectInput`、`Surface`、`DataTable`、`Tag`、`Modal`、`Button`、`toast` |

---

### 2.4 供评审的代码设计（for review check）

因涉及跨 6 个子系统的关键路由算法、PG SQL 聚合、并发锁切主事务与漂移比对纯函数，完整代码骨架、签名、不变量与 Review 检查清单已拆分至同目录附录 **[CODE_DESIGN.md](CODE_DESIGN.md)**（单一维护源，不重复粘贴）。评审重点索引如下：

1. **共享契约与反向依赖保护** → [CODE_DESIGN.md §1](CODE_DESIGN.md#1-共享契约与反向依赖保护-packagesshared)（`CanaryConfigSchema`、P0-3 方案 A 统一配价与重复模型校验、`evaluateAssetChangeImpact` 灰度引用裁剪）
2. **会话粘滞与 Canary 灰度路由** → [CODE_DESIGN.md §2](CODE_DESIGN.md#2-会话粘滞与-canary-灰度路由-packagesmodel-runtime)（50ms 超时 fail-open、FNV-1a 确定性分桶、`resolveCandidatePlan` 灰度优先于粘滞与 `c.modelKey` 对齐、`runtime/stream-pipeline` 成功后回写与回退标记）
3. **JEV 语义复杂度分流与静默降级** → [CODE_DESIGN.md §3](CODE_DESIGN.md#3-jev-语义复杂度分流与静默降级-packagesmodel-runtime)（`createModelRuntime` 默认装配、`jev.default` 自循环防护、`jevCap.choice` 真实签名与 `winnerKey`、`AbortSignal.timeout(800ms)`、`tierDecisionLatencyMs` 计时、`COST_ONLY` + `PLATFORM_TENANT_ID`、`custom_router_fallback` 记录）
4. **PG SQL 精细聚合与缓存净节省精算** → [CODE_DESIGN.md §4](CODE_DESIGN.md#4-pg-sql-精细聚合与缓存净节省精算-packagesdb--appsapi)（BR-08 精确口径、`percentile_cont`、TPOT 极值保护、`tier_decision_latency_ms` P95 聚合、`BigInt` 扣写入溢价精算、Canary 按 `canaryStartedAt` 隔离对比）
5. **上游模型漂移比对纯函数与按域隔离巡检执行器** → [CODE_DESIGN.md §5](CODE_DESIGN.md#5-上游模型漂移比对纯函数与按域隔离巡检执行器)（`unified-discovery.ts` 结构化错误码与 `contextWindowTokens`、按 `modelType` 域隔离判定防多域误报、指纹生成与忽略收敛、`adminOps.sweepModelDrifts` 分布式锁与并发度 4 控制）
6. **Canary 全量切主事务与审计** → [CODE_DESIGN.md §6](CODE_DESIGN.md#6-canary-全量切主事务与审计-appsapi)（`pg_advisory_xact_lock`、原主顺延第一备选去重算法、`config_ver` 失效与双快照审计）

---

## 3. 风险评估

| 风险与触发条件 | 影响 | 缓解措施 | 验证方式 |
| --- | --- | --- | --- |
| Redis 粘滞查表在抖动期超时（NFR-01） | 拖慢模型调用首字延迟 TTFT | `getStickyModel` 施加 50ms `Promise.race` 硬保护，超时或异常立即 fail-open 跳过粘滞；写入采用异步 fire-and-forget | 故障注入单测（模拟 200ms Redis 延迟与断连） |
| JEV 语义分流导致递归调用或耗时飙升（BR-05） | 请求死循环或首字延迟显著增加 | 运行时对 `jev.default` 及 `COST_ONLY` 调用硬拦截跳过 `customRouter`；硬超时 800ms（`AbortSignal.timeout`）静默回退 `fast` 并记录 `custom_router_fallback` 供大盘监控 | `@lingshu/model-runtime` 单测（含超时、未绑定、自调用场景） |
| 上游自定义网关无 `/models`、网络抖动或多域渠道单域失败（BR-06） | 误将线上健康模型标黄为 `UPSTREAM_MISSING` 造成告警风暴 | `unified-discovery.ts` 返回结构化域级状态码（`OK`/`SKIPPED_UNSUPPORTED`/`FAILED_TIMEOUT`/`FAILED_ERROR`），`evaluateProviderAssetDrifts` 按 `modelType` 域隔离判定：仅 `checkStatus === 'OK'` 且该域上游非空时才比对，失败/跳过域严禁改写模型 `drift_status` | `unified-discovery` 与 `drift-detector` 单测（含多域单域失败场景）+ `drift-sweep` 集成测试 |
| 30 天大盘聚合在 10 万级日志下慢查询（NFR-02） | 管理端大盘加载超时或拖垮 PG | 全面改写为 PG SQL 条件聚合 + 复用 `idx_minv_created_at` / 新增 `idx_minv_session_id` / `idx_minv_lane_created`；并行执行 5 条窄聚合 | 真机 PG `EXPLAIN ANALYZE` 与集成测试 |
| 灰度切主与策略编辑并发写冲突 | 覆盖他人配置或丢失备选链 | 与 958 一致，在 `withPlatformAdminTransaction` 内先取 `acquireConfigWriteLockPlatform(tx)` 串行化写入，并校验 958 契约 | 真机 PG 事务集成测试 |
| 前端引入违规样式或原生表单控件（NFR-04） | 破坏零紫色设计体系与可访问性 | 全量复用 `@lingshu/ui` 原语与组件，任务末尾强制执行 `pnpm check:constraints`（U1–U5/L3/T1–T2）与 `web-design-guidelines` 离线逐行审计 | 静态门禁 + 离线逐行审计报告 |

---

## 4. 兼容性考量

| 端与版本/协议组合 | 是否兼容及依据 | breaking change / 旧端行为 | 是否需配套发版与上线顺序 |
| --- | --- | --- | --- |
| `agent-runtime` → `model-runtime` | 完全兼容：`agent-runtime` 已在 956 中透传 `affinityKey` 与 `agentTrace` | 无；不传 `affinityKey` 的其他调用方自动跳过粘滞，灰度退化为随机百分比分桶 | 无需同步改 `agent-runtime` |
| 存量 `model_routing_profiles` 数据 | 完全兼容：新列 `sticky_ttl_seconds` 默认 `900`，`canary_config_json` 默认 `NULL`；`autoTierRules` 新增字段均带默认值（`enableJevRouter: false`、`jevTimeoutMs: 800`） | 无；存量策略自动获得 15 分钟粘滞护航，JEV 分流默认关闭不改变存量分级行为 | 先执行 DB 迁移 `0029`，再发布 `api` / `job-worker` / `web-admin` |
| 存量 `model_invocation_logs` 数据 | 完全兼容：`traffic_lane` 默认 `'primary'`、`sticky_hit` 默认 `NULL`、`canary_fallback` 默认 `false`、`tier_decision_latency_ms` 默认 `NULL` | 历史日志大盘统计中粘滞分母仅计 `sticky_hit IS NOT NULL`，JEV P95 仅计 `tier_decision_latency_ms IS NOT NULL`，均不会因存量 `NULL` 失真 | 同上 |
| 管理端 `OverviewMetrics` API 响应 | 向后兼容：保留原有 `kpis` / `trend` / `modelDistribution` / `profileRanking` / `capabilityCostBreakdown` 字段，新增字段全部为增量扩展 | 无破坏性字段删除 | `api` 先于或同步于 `web-admin` 发布 |

---

## 5. 任务分解

| 任务 | 关联模块/决策 | 变更文件（新增/修改/删除） | 前置依赖 | 交付物与验收条件 |
| ---- | ------------- | -------------------------- | -------- | ---------------- |
| T1：扩展共享契约、Redis Key、任务定义与反向依赖保护 | `packages/shared`（FR-01～08、CHG-03） | 修改：`packages/shared/src/model-runtime.ts`、`model-policy-contract.ts`、`model-policy-impact.ts`、`tenant.ts`、`jobs.ts`<br/>新增单测：`model-policy-impact.test.ts`（灰度引用用例） | 无 | 枚举/Schema/校验/灰度影响评估单测全绿，`pnpm --filter @lingshu/shared typecheck` 通过 |
| T2：数据库增量迁移与 PG SQL 精细聚合仓储 | `packages/db`（BR-08、BR-09、NFR-02） | 新增：`packages/db/migrations/0029_model_runtime_governance.sql`<br/>修改：`packages/db/src/schema/model-runtime.ts`、`packages/db/src/repositories/model-runtime.repository.ts` | T1 | 真机 PG 迁移成功（零物理外键、全中文注释）；SQL 聚合、Canary 对比、会话检索与摘要真机集成测试通过 |
| T3：模型运行时粘滞、Canary 分流、JEV 语义分流、统一发现扩展与共享漂移巡检 | `packages/model-runtime`（FR-01～04、AC-01/02/03/04） | 新增：`src/infra/redis-sticky-store.ts`、`src/domain/canary-router.ts`、`src/domain/jev-complexity-router.ts`、`src/domain/drift-detector.ts`、`src/core/drift-sweep.ts` 及对应单测<br/>修改：`src/types.ts`、`src/index.ts`（默认装配 `stickyStore`/`jevComplexityRouter` 并暴露 `adminOps.sweepModelDrifts`）、`src/protocols/unified-discovery.ts`、`src/domain/tier-router.ts`、`src/core/candidate-planner.ts`、`src/core/runtime-pipeline.ts`、`src/core/stream-pipeline.ts`、`src/capabilities/chat.ts`、`src/capabilities/jev.ts` | T1、T2 | 粘滞命中/续期/打破/50ms超时、Canary 白名单+哈希分桶+自动回退、JEV 800ms降级+耗时计时+防自循环、多域单域失败不误报与 `sweepModelDrifts` 单测及真机 Redis 集成测试全绿 |
| T4：控制面 API 聚合、Canary 切主/停止、薄封装漂移巡检与守护任务 | `apps/api` + `apps/job-worker`（FR-03/05/06/07/08、AC-03/05/06） | 新增：`apps/job-worker/src/jobs/model-drift-sweep.job.ts` 及测试<br/>修改：`apps/api/src/modules/model-gateway/model-gateway.{routes,service}.ts`、`model-gateway-{observability,bff,contract}.helpers.ts`、`apps/job-worker/src/worker-app.ts`（均薄封装调用 `modelRuntime.adminOps.sweepModelDrifts`，零跨 `apps/*` 引用） | T2、T3 | 真机 PG+Redis 集成测试覆盖大盘指标口径（含 `jevObservability.p95LatencyMs`）、缓存净节省精算、切主顺延备选+审计、漂移巡检防重与忽略降噪、会话对账与权限校验，且测试数据零残留 |
| T5：公共 `Combobox` 远程双行增强与管理端 `/llm-gateway` 原型复刻 | `packages/ui` + `apps/web-admin`（UI-01～04、CHG-01～03） | 修改（前置）：`packages/ui/src/select.tsx`、`packages/ui/src/combobox.tsx`、`packages/ui/src/gallery/registry.ts` 及 `Combobox` 单测<br/>新增：`apps/web-admin/src/pages/llm-gateway/CanaryCompareCard.tsx`<br/>修改：`apps/web-admin/src/api/model-gateway-api.ts`、`LlmGatewayPage.tsx`、`GatewayReadinessBar.tsx`、`OverviewTab.tsx`、`RoutingProfileFormModal.tsx`、`ProvidersAndModelsTab.tsx`、`ModelAssetFormModal.tsx`、`RoutingProfilesTab.tsx`、`InvocationsTab.tsx`、`InvocationDetailModal.tsx`、`AssetImpactGuardModal.tsx` | T4 | `Combobox` 远程搜索与双行渲染单测及画廊更新通过；1:1 复刻静态原型全部交互（3 层大盘、原地 XL 大弹窗、按档位灰度对比与风险预警、下钻明细、漂移筛选与核对编辑、会话对账摘要）；前端类型检查与组件测试通过 |
| T6：全仓约束门禁、UI 离线逐行审计与端到端核验 | 全仓（NFR-03、NFR-04、AC-06） | 无业务代码新增（按需修复审计项） | T5 | `pnpm check:constraints`（L3/U1–U5/T1–T2）0 违例；按 `.agents/skills/web-design-guidelines/references/command.md` 完成离线逐行审计且 P0/P1 清零；真机浏览器端到端走查 AC-01～AC-06 |

> **测试计划缺口说明**：本 Feature 在 `mai-specs/955-.../` 尚无独立业务测试计划（`test/`）。上述 T1～T6 覆盖单元与真机集成验证；建议在方案评审通过后按需补充 `my-create-test-plan` 以沉淀端到端验收清单（含多轮 Agent 粘滞实测与管理端只读/写权限矩阵走查）。
