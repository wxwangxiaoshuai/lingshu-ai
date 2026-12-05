# 商品目录、计价引擎与用量计量中心 技术方案

> Feature：985 | 有效需求来源：[spec/PRD.md](../spec/PRD.md)（2026-12-05 评审修订版） | Profile：`standard` | 模板：`mai-specs/_templates/TECH_DESIGN.tmpl.md` | 代码基线：`main @ e618c98` | 状态：待评审

[返回需求简报](../BRIEF.md)

---

## 需求依据与验收

本技术方案严格以 [spec/PRD.md](../spec/PRD.md) 为唯一需求与验收真源，覆盖以下范围：

- **功能需求**：`FR-01` ~ `FR-09`（版本化商品目录、商家端脱敏查询与算价、双轨计量计价配置、动态 SKU 纯函数算价、双轨计量算分与 COGS 成本核算、改价前毛利试算与红线预警、`MeteringService` 四方法计量门面、Redis 平台级热缓存与主动失效、幂等 Seed）、`FR-CHG-01`（`TenantContext.entitlements` 只读扩展）。
- **业务规则与非功能约束**：`BR-01` ~ `BR-15`、`NFR-01` ~ `NFR-05`；同时遵守项目 `01-architecture.md`（三域路由 `/api/v1/admin/*` 与 `/api/v1/merchant/*`、单向依赖、零 `in-memory` 假中间件）与 `02-database-rls.md`（无物理外键 DDL、全表全字段中文 `COMMENT`、微元/基点整数运算）。
- **验收标准映射**：`AC-01` ~ `AC-13`（逐条映射到第 5 节任务交付物与验证方式）。
- **本期不做范围**：管理端/商家端前端页面、订阅生命周期状态机、独立通讯余额账本（`telecom_ledger`）、事件驱动的营销激励（新注册自动送积分/拉新/兑换码，归属独立 `modules/promotion` 域）、单日异常消耗 5 倍预警限流、未来预约定时调价（`effective_from`）、994 订单中心改造。

> **路由前缀对齐说明**：PRD 正文将双端路由简写为 `/api/admin/*` 与 `/api/merchant/*`。按 `01-architecture.md` §4 及 `apps/api/src/app.ts` 既有三域挂载规范，实际挂载前缀统一为 `/api/v1/admin/*` 与 `/api/v1/merchant/*`，保持全仓协议一致。

---

## 1. 方案概述

### 1.1 设计目标和设计原则

- **核心用户路径**：
  1. 平台管理员（`admin.pricing.manage`）通过 `/api/v1/admin/catalog/*` 与 `/api/v1/admin/pricing/*` 热更新商品 SKU 与计量计价规则，改价前调用毛利试算接口校验红线，保存后 PG 原子递增 `version` 并追加不可变快照，事务提交后主动失效 Redis 平台缓存（≤ 1 秒生效）。
  2. 商家（`billing.view`）通过 `/api/v1/merchant/catalog/*` 查询脱敏在售目录（按 `sortOrder ASC` 排序，含 `badgeText`/`highlight`）并进行周期价、升级补差、Add-on 同日对齐试算；下游订阅中心直接复用 `CatalogService` 与 `packages/billing` 纯函数算价引擎。
  3. AI Agent Runtime / 高耗能 Worker 通过 `MeteringService` 单向串联 995 `CreditService` 完成预冻结（锁费率快照）→ 实耗结算（零用量转释放、超预估补扣）→ 失败免扣释放或轻量同步直扣。
- **核心设计原则**：
  - **严格单向依赖与零反向耦合（BR-11）**：`catalog-pricing` 仅单向依赖 995 `CreditService` 与 `CreditQueryPort`（通过显式工厂注入），零导入 `modules/order`、零查询 `subscriptions` 表；套餐折扣标签仅只读消费 `TenantContext.entitlements?.planCode`。
  - **纯函数零 I/O 内核 + BigInt 零精度漂移（BR-01, NFR-01）**：商品算价、LLM 四维 Token + 峰谷时段 COGS 核算、双轨扣分、毛利试算全部沉淀在 `packages/billing` 纯函数层，关键乘除中间态使用 `BigInt` 整数向上取整，杜绝 JS `Number` 溢出与浮点漂移。
  - **全环境真实中间件与无状态服务（NFR-02, NFR-03）**：严禁在 `apps/api` 进程内存保存目录/费率本地缓存；统一外置 PostgreSQL 16 + Redis 7（5 分钟 TTL 兜底 + 写后主动失效），不新增任何 `in-memory` 假库。
  - **复用既有资产**：复用 `packages/shared` 的 `PlanCode` / `BillingCycle` / `ROLE_PERMISSIONS` / `RedisKeys` / `AppError` / `IdFactory`；复用 `packages/billing` 既有 `PLAN_CATALOG` 作为 Seed 基准源并保持旧函数签名兼容；复用 995 `CreditService` 全部复式账本与桶价值收入归因能力。

### 1.2 整体架构

```mermaid
flowchart TB
    subgraph Entry["接入层（apps/api 三域物理隔离路由）"]
        AdminCat["/api/v1/admin/catalog/*<br/>admin.pricing.manage"]
        AdminPri["/api/v1/admin/pricing/*<br/>admin.pricing.manage"]
        MerchCat["/api/v1/merchant/catalog/*<br/>billing.view"]
        InternalCaller["DSH Agent / Worker / 下游订阅中心<br/>进程内 Service 调用"]
    end

    subgraph Module985["apps/api/src/modules/catalog-pricing（985 核心域）"]
        CatSvc["CatalogService<br/>SKU 生命周期与算价编排"]
        PriSvc["PricingService<br/>计价规则管理与毛利试算"]
        MetSvc["MeteringService<br/>四方法计量扣费门面"]
        Store["PgCatalogPricingStore<br/>事务版本递增 + 快照落库"]
        Cache["RedisCatalogPricingCache<br/>ls:sys:catalog/pricing:* 5m TTL"]
    end

    subgraph PureKernel["packages/billing（零 I/O 纯函数内核）"]
        SkuEngine["catalog-pricing.ts<br/>周期价 / 升级 Proration / Add-on / 加油包单点价值"]
        UsageEngine["usage-metering.ts<br/>LLM四维 + 峰谷COGS + 双轨扣分 + 毛利试算"]
        SeedData["catalog-seed-data.ts<br/>11个SKU + 4条主力规则 Seed 基线"]
    end

    subgraph Credit995["apps/api/src/modules/credit（995 独立积分中心）"]
        CreditSvc["CreditService<br/>holdCredits / commitHold / releaseHold / consumeDirect"]
        CreditQry["CreditQueryPort<br/>+ getHoldById（最小只读扩展）"]
    end

    subgraph Infra["真实基础设施"]
        PG[("PostgreSQL 16<br/>4张新表（清除 pricing_rate_cards）")]
        Redis[("Redis 7<br/>平台级只读热缓存")]
    end

    AdminCat --> CatSvc
    MerchCat --> CatSvc
    AdminPri --> PriSvc
    InternalCaller --> CatSvc
    InternalCaller --> MetSvc

    CatSvc --> SkuEngine
    CatSvc --> Store
    CatSvc --> Cache
    PriSvc --> UsageEngine
    PriSvc --> Store
    PriSvc --> Cache

    MetSvc --> PriSvc
    MetSvc --> UsageEngine
    MetSvc -->|单向注入| CreditSvc
    MetSvc -->|单向只读查 Hold.meta| CreditQry

    Store --> PG
    Cache --> Redis
```

### 1.3 关键决策与 Review 索引

| 决策 | 推荐及理由 | 代价与备选 | 待判断事项/确认状态 | 详情 |
| ---- | ---------- | ---------- | ------------------- | ---- |
| D-01：985 读取 `credit_holds.meta` 边界 | 在 995 `CreditQueryPort` 新增最小只读方法 `getHoldById(ctx, holdId)`，由 `MeteringService` 单向调用 | 备选：985 直接查 `credit_holds` 表（违反 `01-architecture` 严禁跨模块查表铁律）；或在 985 另建镜像表（冗余状态易漂移）。新增 5 行只读暴露代价最小且守住模块边界 | 已确认（遵循 01-architecture） | §2.3.1、[CODE_DESIGN.md](CODE_DESIGN.md#模块-5995-creditqueryport-最小只读扩展与-985-meteringservice) |
| D-02：同一 `planCode` 生效唯一性保障（BR-13） | Service 层前置校验 + PG 部分唯一索引 `uq_catalog_skus_active_plan_code`（`WHERE status = 'ACTIVE' AND plan_code IS NOT NULL AND sku_type IN ('PLAN', 'TRIAL_PACK')`）双层兜底 | 备选：仅靠 Service 层 `SELECT` 校验（并发新建/启用同 `planCode` 会出现竞态脏数据）。PG 部分唯一索引零运行开销且彻底防并发竞态 | 已确认 | §2.1.1、[CODE_DESIGN.md](CODE_DESIGN.md#模块-2数据库-schema-与迁移packagesdb) |
| D-03：纯函数大整数防溢出（BR-01） | `packages/billing` 中 `tokens * pricePerMillionMicros * markupBps * planDiscountBps` 等多因子乘除中间态统一转 `BigInt` 并通过 `ceilDivBigInt` 向上取整，最终结果转回安全整数 `number` | 备选：直接用 JS `number` 连乘（例如 `10_000_000 tokens * 8_000_000 micros * 25_000 bps = 2e18`，已超过 `Number.MAX_SAFE_INTEGER ≈ 9e15` 会发生静默精度丢失）。`BigInt` 开销微乎其微且 100% 杜绝精度漂移 | 已确认 | §2.3.2、[CODE_DESIGN.md](CODE_DESIGN.md#模块-3纯函数算价与双轨计量内核packagesbilling) |
| D-04：路由前缀与版本化对齐 | 挂载在 `apps/api/src/app.ts` 现有 `/api/v1/admin` 与 `/api/v1/merchant` 前缀下，路径为 `/api/v1/admin/catalog/*`、`/api/v1/admin/pricing/*`、`/api/v1/merchant/catalog/*` | 备选：新开无版本号 `/api/admin/*`（违反 `01-architecture.md` §4 三域物理隔离铁律且与 `credit`/`order`/`kyb` 不一致） | 已确认 | §2.1.3 |
| D-05：Redis 缓存失效容错策略（NFR-02） | 采用 Cache-Aside（5 分钟 TTL）+ PG 事务提交后 `DEL` 失效单条 Key 与列表 Key；Redis 读写或删除失败时记录 `warn` 日志并降级直连 PG / 依赖 TTL 收敛，绝不回滚已提交 PG 事务 | 备选：PG 事务内删缓存或双删队列（增加复杂度且事务内执行网络 I/O 违反 `01-architecture` 铁律）；进程内 LRU 缓存（违反 `NFR-03` 无状态约束） | 已确认 | §2.1.2、[CODE_DESIGN.md](CODE_DESIGN.md#模块-4pg-仓储与-redis-热缓存appsapisrcmodulescatalog-pricing) |
| D-06：峰谷时区判定实现（BR-05） | 峰谷时段支持 IANA 时区配置（默认 `Asia/Shanghai`）；对 `Asia/Shanghai` 走固定 `UTC+8` 整数偏移快路径，其余 IANA 时区回退 `Intl.DateTimeFormat`，零新增三方日期库依赖 | 备选：引入 `luxon`/`dayjs-timezone`（违反 AGENTS.md 铁律 10 克制新增 npm 依赖）。Node 24 原生 `Intl` 已内置完整 ICU 时区数据 | 已确认 | §2.3.2、[CODE_DESIGN.md](CODE_DESIGN.md#模块-3纯函数算价与双轨计量内核packagesbilling) |

---

## 2. 详细设计方案

### 2.1 核心结构设计

#### 2.1.1 数据结构设计

本次在 `packages/db/migrations/0009_catalog_pricing_metering.sql` 中彻底移除初版占位表 `pricing_rate_cards`（BR-04），新增 4 张平台级全局表（无 `tenant_id`，不启用租户 RLS，无任何 `FOREIGN KEY` / `REFERENCES` DDL，全表全字段带中文 `COMMENT`）：

```mermaid
erDiagram
    catalog_skus ||--o{ catalog_sku_versions : "逻辑关联 sku_id / sku_code（无物理 FK）"
    pricing_meters ||--o{ pricing_meter_versions : "逻辑关联 meter_id / meter_key（无物理 FK）"

    catalog_skus {
        text id PK "sku_前缀主键"
        text sku_code UK "全局唯一商品编码"
        text sku_type "PLAN/TRIAL_PACK/CREDIT_PACK/ADDON"
        text plan_code "绑定套餐编码（仅PLAN/TRIAL_PACK，部分唯一约束）"
        text display_name "对外展示名称"
        text description "商品简述"
        text badge_text "主推短角标（<=8字，可空）"
        boolean highlight "是否主推高亮"
        integer sort_order "展示排序权重（ASC）"
        text status "DRAFT/ACTIVE/ARCHIVED"
        integer version "当前生效版本号（>=1）"
        bigint base_price_micros "基础标价（微元，>=0支持0元体验包）"
        jsonb cycle_discounts "周期折扣与年付赠分配置"
        jsonb payload "按sku_type区分的权益/积分配置"
        jsonb eligibility_rule "可选声明式购买资格规则（可空）"
        text updated_by "最后操作人ID"
        text change_note "最近变更说明"
        timestamptz created_at "创建时间(UTC)"
        timestamptz updated_at "更新时间(UTC)"
    }

    catalog_sku_versions {
        text id PK "skuv_前缀主键"
        text sku_id "逻辑关联 catalog_skus.id（建索引）"
        text sku_code "商品编码（与version复合唯一）"
        integer version "快照版本号"
        jsonb snapshot "不可变完整SKU快照"
        text change_note "版本变更说明"
        text created_by "创建操作人ID"
        timestamptz created_at "快照创建时间(UTC)"
    }

    pricing_meters {
        text id PK "mtr_前缀主键"
        text meter_key UK "全局唯一计量项标识"
        text display_name "管理端与账单展示名"
        text mode "LLM_TOKEN / FLAT_UNIT"
        text status "DRAFT/ACTIVE/ARCHIVED"
        integer version "当前生效版本号（>=1）"
        jsonb cost_config "COGS进价成本配置（四维Token+峰谷 或 单位进价）"
        jsonb charge_config "对外扣分策略（COST_MARKUP 或 FIXED_POINTS）"
        boolean free_on_failure "调用失败是否免扣"
        jsonb plan_discount_bps "按PlanCode映射折扣基点（默认全10000）"
        text updated_by "最后操作人ID"
        text change_note "最近变更说明"
        timestamptz created_at "创建时间(UTC)"
        timestamptz updated_at "更新时间(UTC)"
    }

    pricing_meter_versions {
        text id PK "mtrv_前缀主键"
        text meter_id "逻辑关联 pricing_meters.id（建索引）"
        text meter_key "计量项标识（与version复合唯一）"
        integer version "快照版本号"
        jsonb snapshot "不可变完整计量规则快照"
        text change_note "版本变更说明"
        text created_by "创建操作人ID"
        timestamptz created_at "快照创建时间(UTC)"
    }
```

**关键索引与约束**：
- `catalog_skus`：
  - `uq_catalog_skus_code`：`UNIQUE (sku_code)`
  - `uq_catalog_skus_active_plan_code`：`UNIQUE (plan_code) WHERE status = 'ACTIVE' AND plan_code IS NOT NULL AND sku_type IN ('PLAN', 'TRIAL_PACK')`（强保障 BR-13）
  - `idx_catalog_skus_type_status_sort`：`(sku_type, status, sort_order)`（支撑商家端在售目录按类与排序查询）
- `catalog_sku_versions`：
  - `uq_catalog_sku_versions_code_ver`：`UNIQUE (sku_code, version)`
  - `idx_catalog_sku_versions_sku_id`：`(sku_id, version DESC)`
- `pricing_meters`：
  - `uq_pricing_meters_key`：`UNIQUE (meter_key)`
  - `idx_pricing_meters_status`：`(status)`
- `pricing_meter_versions`：
  - `uq_pricing_meter_versions_key_ver`：`UNIQUE (meter_key, version)`
  - `idx_pricing_meter_versions_meter_id`：`(meter_id, version DESC)`

**`credit_holds.meta` 锁定快照约定（BR-08，复用 995 既有 `jsonb` 字段，不改 995 表结构）**：
```json
{
  "metering": {
    "meterKey": "llm.deepseek-chat",
    "rateCardVersion": 1,
    "pricingSnapshot": { "...不可变 PricingMeterRule 对象..." },
    "estimatedUsage": { "mode": "LLM_TOKEN", "inputUncachedTokens": 10000, "outputTokens": 2000 }
  }
}
```

#### 2.1.2 数据流设计

##### 流 1：管理端热更新 + Redis 缓存主动失效（BF-01, FR-08, NFR-02）

1. 管理端路由通过 `guards.requireAdminAuth({ permission: 'admin.pricing.manage' })` 校验身份与权限，Zod 严格校验入参（含 `badgeText.length <= 8`、金额/基点整数范围、峰谷时段 `HH:mm` 格式与 `start < end`）。
2. `CatalogService` / `PricingService` 开启 PG 事务：
   - 对目标主表执行行锁读取（`FOR UPDATE`），更新业务字段并将 `version = version + 1`；
   - 若为 `PLAN`/`TRIAL_PACK` 创建或切为 `ACTIVE`，前置校验同 `planCode` 无其他 `ACTIVE` 记录（PG 部分唯一索引兜底拦截并映射为 `CATALOG_PLAN_ACTIVE_CONFLICT` 409）；
   - 向 `*_versions` 快照表追加不可变快照记录（`version` 与主表一致）。
3. **PG 事务提交成功后**（事务外执行网络 I/O）：
   - 调用 `cache.invalidateCatalog(skuCode)` 删除 `ls:sys:catalog:sku:{skuCode}` 与 `ls:sys:catalog:active_list`；或 `cache.invalidatePricing(meterKey)` 删除 `ls:sys:pricing:meter:{meterKey}` 与 `ls:sys:pricing:active_list`。
   - 若 Redis 删除异常，捕获并输出 `logger.warn`，不回滚 PG 事务，依赖 5 分钟 TTL 兜底收敛。
4. 写入结构化审计日志（`traceId`、`actorId`、`skuCode`/`meterKey`、`fromVersion`、`toVersion`、`changeNote`）。

##### 流 2：`MeteringService` 两阶段计量与异常分支（BF-03, FR-07, BR-08, BR-14）

```mermaid
sequenceDiagram
    participant Caller as Agent / Worker
    participant Met as MeteringService
    participant Pri as PricingService(Redis->PG)
    participant Eng as usage-metering 纯函数
    participant Crd as 995 CreditService / QueryPort

    Caller->>Met: estimateAndHold(ctx, { meterKey, estimatedUsage, idempotencyKey })
    Met->>Pri: getActiveMeterByKey(meterKey)
    Pri-->>Met: activeRule (含 version)
    Note over Met: LLM未传inputCachedTokens时默认0（保守估算）
    Met->>Eng: calculateUsageMetering(activeRule, conservativeUsage, now, ctx.entitlements?.planCode)
    Eng-->>Met: { points: estimatedPoints }
    alt estimatedPoints <= 0
        Met-->>Caller: 抛出 422 VALIDATION_FAILED
    else estimatedPoints >= 1
        Met->>Crd: creditService.holdCredits(ctx, { estimatedPoints, meta: { metering: { rateCardVersion, pricingSnapshot } } })
        Crd-->>Met: HoldCreditsResult（余额不足则透传 402 INSUFFICIENT_CREDITS）
        Met-->>Caller: 返回 holdId + estimatedPoints + rateCardVersion
    end

    Note over Caller: 执行真实 LLM 推理 / 工具调用

    alt 执行成功：settleCommit
        Caller->>Met: settleCommit(ctx, { holdId, actualUsage, occurredAt })
        Met->>Crd: creditQueryPort.getHoldById(ctx, holdId)
        Crd-->>Met: hold（含 meta.metering.pricingSnapshot）
        Note over Met: 优先取 hold.meta 锁定快照；缺失时兜底读当前生效规则
        Met->>Eng: calculateUsageMetering(lockedRule, actualUsage, occurredAt, ctx.entitlements?.planCode)
        Eng-->>Met: { points: actualPoints, costCnyMicros, isOffPeak, breakdown }
        alt actualPoints === 0
            Met->>Crd: creditService.releaseHold(ctx, { holdId, reason: 'ZERO_USAGE' })
            Crd-->>Met: ReleaseHoldResult
            Met-->>Caller: { settledMode: 'RELEASED_ZERO_USAGE', actualPoints: 0, costCnyMicros: 0 }
        else actualPoints > 0（含超预估）
            Met->>Crd: creditService.commitHold(ctx, { holdId, actualPoints, costCnyMicros, meta })
            Crd-->>Met: CommitHoldResult（含 995 归因 revenueCnyMicros）
            Met-->>Caller: { settledMode: 'COMMITTED', ledgerId, actualPoints, costCnyMicros, revenueCnyMicros, ... }
        end
    else 执行失败：releaseHold
        Caller->>Met: releaseHold(ctx, { holdId, failureReason, forceCancel? })
        Met->>Crd: creditQueryPort.getHoldById(ctx, holdId)
        alt hold不存在 或 已RELEASED
            Met->>Crd: 直接透传 creditService.releaseHold（保持404/幂等重放语义）
        else 校验 freeOnFailure
            alt !lockedRule.freeOnFailure && !forceCancel
                Met-->>Caller: 抛出 409 METERING_HOLD_RELEASE_NOT_ALLOWED
            else 允许释放
                Met->>Crd: creditService.releaseHold(ctx, { holdId, reason: failureReason })
                Crd-->>Met: ReleaseHoldResult
                Met-->>Caller: 返回释放结果
            end
        end
    end
```

#### 2.1.3 接口设计

##### A. 管理端商品目录 API（前缀 `/api/v1/admin`，鉴权 `admin.pricing.manage`）

| 方法与路径 | 用途 | 关键入参 | 关键返回 / 错误 |
|---|---|---|---|
| `GET /catalog/skus` | 查询全部商品（含草稿/归档） | Query: `skuType?`, `status?`, `page`, `pageSize` | `PagedResult<CatalogSkuEntity>` |
| `POST /catalog/skus` | 新增商品 SKU（初始 `version = 1` + 快照） | Body: `CreateCatalogSkuInput` | `CatalogSkuEntity`；冲突 `409 CATALOG_SKU_CODE_CONFLICT` / `CATALOG_PLAN_ACTIVE_CONFLICT` |
| `GET /catalog/skus/:skuCode` | 查询商品当前态 | Params: `skuCode` | `CatalogSkuEntity`；`404 CATALOG_SKU_NOT_FOUND` |
| `PUT /catalog/skus/:skuCode` | 更新商品配置（`version + 1` + 追加快照 + 删缓存） | Params: `skuCode`, Body: `UpdateCatalogSkuInput` | `CatalogSkuEntity` |
| `PATCH /catalog/skus/:skuCode/status` | 切换上下架状态（`DRAFT/ACTIVE/ARCHIVED`，`version + 1`） | Body: `{ status, changeNote }` | `CatalogSkuEntity`；同 `planCode` 重复启用返回 `409 CATALOG_PLAN_ACTIVE_CONFLICT` |
| `GET /catalog/skus/:skuCode/versions` | 查询历史版本列表（按 `version DESC`） | Query: `page`, `pageSize` | `PagedResult<CatalogSkuVersionEntity>` |
| `GET /catalog/skus/:skuCode/versions/:version` | 按 `(skuCode, version)` 查不可变快照 | Params: `skuCode`, `version`（正整数） | `CatalogSkuVersionEntity` |

##### B. 管理端计量计价与毛利试算 API（前缀 `/api/v1/admin`，鉴权 `admin.pricing.manage`）

| 方法与路径 | 用途 | 关键入参 | 关键返回 / 错误 |
|---|---|---|---|
| `GET /pricing/meters` | 查询全部计量计价规则 | Query: `mode?`, `status?`, `page`, `pageSize` | `PagedResult<PricingMeterEntity>` |
| `POST /pricing/meters` | 新增计量规则（初始 `version = 1` + 快照） | Body: `CreatePricingMeterInput` | `PricingMeterEntity`；`409 PRICING_METER_KEY_CONFLICT` |
| `GET /pricing/meters/:meterKey` | 查询计量规则当前态 | Params: `meterKey` | `PricingMeterEntity`；`404 PRICING_METER_NOT_FOUND` |
| `PUT /pricing/meters/:meterKey` | 更新计量规则（`version + 1` + 追加快照 + 删缓存） | Body: `UpdatePricingMeterInput` | `PricingMeterEntity` |
| `PATCH /pricing/meters/:meterKey/status` | 启停/归档计量规则（`version + 1`） | Body: `{ status, changeNote }` | `PricingMeterEntity` |
| `GET /pricing/meters/:meterKey/versions` | 查询历史版本列表 | Query: `page`, `pageSize` | `PagedResult<PricingMeterVersionEntity>` |
| `GET /pricing/meters/:meterKey/versions/:version` | 按 `(meterKey, version)` 查不可变快照 | Params: `meterKey`, `version` | `PricingMeterVersionEntity` |
| `POST /pricing/simulate-margin` | 改价前高峰/低谷毛利试算与红线预警 | Body: `{ meterKey? \| draftRule?, sampleUsage, revenuePerPointMicros?, minGrossMarginBps?, planCode? }` | `{ peak, offPeak, minGrossMarginBps, belowThreshold, warnings }` |

##### C. 商家端商品目录与试算 API（前缀 `/api/v1/merchant`，鉴权 `billing.view`）

| 方法与路径 | 用途 | 关键入参 | 关键返回 / 错误 |
|---|---|---|---|
| `GET /catalog/skus` | 查询在售商品列表（仅 `ACTIVE`，按 `sortOrder ASC`） | Query: `skuType?` | `PublicCatalogSkuDto[]`（严格剔除内部管理字段与任何进价成本） |
| `GET /catalog/skus/:skuCode` | 查询单个在售商品详情 | Params: `skuCode` | `PublicCatalogSkuDto`；非 `ACTIVE` 返回 `404 CATALOG_SKU_NOT_FOUND` |
| `POST /catalog/quote` | 动态商业化价格试算（只读，不设 `isWriteAction: true`，允许欠费只读租户试算续费） | Body 区分 `quoteType`: `CYCLE`（`skuCode, cycle`）/ `UPGRADE_PRORATION`（`fromSkuCode, toSkuCode, cycle, remainingDays, totalDays`）/ `ADDON_COTERMINATION`（`addonSkuCode, quantity, remainingDays, cycleDays?`） | 整数微元实付价、折算明细、应赠/补发积分、`effectiveUnitValueMicros` |

##### D. 进程内服务与门面接口（供下游订阅中心与 DSH Agent / Worker 调用）

- `app.catalogPricingCenter`:
  - `catalogService`: 除管理端/商家端方法外，提供 `getActiveSkuByCode(skuCode)`、`getActiveSkuByPlanCode(planCode)`、`getSkuVersionSnapshot(skuCode, version)`、`quotePrice(input)` 供未来订阅中心直调。
  - `pricingService`: 提供 `getActiveMeterByKey(meterKey)`、`getMeterVersionSnapshot(meterKey, version)`。
  - `meteringService`: 提供 `estimateAndHold`、`settleCommit`、`releaseHold`、`meterAndConsume` 四方法（详细签名见 [CODE_DESIGN.md](CODE_DESIGN.md#模块-5995-creditqueryport-最小只读扩展与-985-meteringservice)）。

### 2.2 配置变更

本期无新增必填环境变量，平台级缓存 TTL（`300` 秒）与毛利试算默认参数（单点基准收入 `10_000` 微元、毛利预警红线 `5_000 bps`）作为模块合理常量维护；直接复用现有 `DATABASE_URL`、`REDIS_URL` 与 `LOG_LEVEL`。

### 2.3 分模块详细设计

#### 2.3.1 `packages/shared` 与 995 `CreditQueryPort` 契约扩展

- `packages/shared/src/tenant.ts`：为 `TenantContext` 新增可选只读属性 `readonly entitlements?: TenantEntitlements`（`{ readonly planCode?: PlanCode }`），完全向后兼容所有既有调用方（FR-CHG-01）；在 `RedisKeys` 新增 `catalogSku` / `catalogActiveList` / `pricingMeter` / `pricingActiveList` 四个 `ls:sys:*` 构造器。
- `packages/shared/src/enums.ts`、`ids.ts`、`errors.ts`、`catalog-pricing.ts`：统一沉淀 985 全部枚举、Branded ID（`sku_`/`skuv_`/`mtr_`/`mtrv_`）、错误码与 Zod Payload 校验 Schema（含 `badgeText` ≤ 8 字、`planDiscountBps` 范围 `1 ~ 100000`、`markupBps` 范围 `10000 ~ 1000000`、峰谷时间窗 `HH:mm` 校验）。
- `apps/api/src/modules/credit/credit-query.port.ts`：仅新增一个只读方法 `getHoldById(ctx: TenantContext, holdId: HoldId): Promise<CreditHoldEntity | null>`，复用 `credit.store.ts` 既有 `findHoldById(tx, ctx.tenantId, holdId)`，不触碰 995 任何写链路。

#### 2.3.2 `packages/billing` 纯函数算价与双轨计量内核

- **商业化动态算价（`src/domain/catalog-pricing.ts`）**：
  - `calculateSkuCycleQuote(sku, cycle)`：
    - `TRIAL_PACK` 与 `CREDIT_PACK` 均为一次性标价（忽略 `cycle` 折扣）；`CREDIT_PACK` 额外计算 `effectiveUnitValueMicros = Math.floor(payAmountMicros / totalPoints)`（AC-12：`500_000_000 / 55_000 = 9090`）。
    - `PLAN`：按 `MONTHLY`（1 月 × `10000 bps`）、`QUARTERLY`（3 月 × `quarterlyDiscountBps`）、`YEARLY`（12 月 × `yearlyDiscountBps` + 额外加赠 `yearlyBonusMonths * monthlyGrantPoints`）计算。
  - `calculateDynamicUpgradeProration({ fromSku, toSku, cycle, remainingDays, totalDays })`：
    - 校验两者均为 `PLAN`/`TRIAL_PACK` 且 `PLAN_CODE_RANKS[toPlan] > PLAN_CODE_RANKS[fromPlan]`（非法方向抛 `VALIDATION_FAILED`）；
    - 按 `BigInt` 计算 `oldResidual = (oldCyclePrice * remain) / total`、`newProrated = (newCyclePrice * remain) / total`，`payDeltaMicros = max(0, newProrated - oldResidual)`；`bonusGrantPoints = trunc(max(0, toMonthlyGrant - fromMonthlyGrant) * remain / total)`。
  - `calculateDynamicAddonQuote({ addonSku, quantity, remainingDays, cycleDays = 30 })`：校验 `skuType === 'ADDON'`、`quantity >= 1`，按 `BigInt` 计算 `trunc(basePriceMicros * quantity * remain / cycleDays)`。
  - `evaluateSkuEligibility(rule, facts, now)`（BR-15）：零 I/O 纯函数，按 `maxDaysSinceRegistration`、`maxPurchasesPerTenant`、`requireNeverPaid`、`requireKybApproved` 依次校验并返回 `{ eligible, reasonCode? }`；985 不反查租户/订单表，由下游订阅/商业化编排层注入租户事实调用。
- **双轨用量计量与毛利试算（`src/domain/usage-metering.ts`）**：
  - **峰谷判定 `isOffPeakTimestamp(occurredAt, schedule)`**：若未启用峰谷或未配置规则，返回 `false`；否则将 `occurredAt` 转为目标时区（默认 `Asia/Shanghai`）的 `weekday`（1..7）与 `minuteOfDay`（0..1439），若落在任一 `peakWindows`（匹配 `weekdays` 且 `startMinute <= minuteOfDay < endMinute`）则为高峰（返回 `false`），否则为低谷（返回 `true`）。
  - **COGS 进价轨道（全局单次向上取整，防小用量叠加放大）**：
    - `LLM_TOKEN`：四维保留未除缩放分子 `rawPeakCostScaled = sum(tokens_i * pricePerMillionMicros_i)`，再经单次 `ceilDivBigInt(rawPeakCostScaled * offPeakBps, 1_000_000n * 10_000n)` 精确算出 `costCnyMicros`。
    - `FLAT_UNIT`：`billableUnits = roundingMode === 'CEIL' ? ceilDivBigInt(quantity, unitStep) : quantity / unitStep`，`costCnyMicros = billableUnits * unitCostMicros`。
  - **积分扣减轨道（双轨红利归属 + 单次向上取整 + 最低 1 点）**：
    - `COST_MARKUP`：对每个维度独立决定“对外计价基准缩放分子”——缓存命中维在 `cacheBenefitMode === 'PLATFORM_ARBITRAGE'` 时改按 `inputUncachedPricePerMillionMicros` 核算；汇总 `rawBasisPeakScaled` 后，按 `ceilDivBigInt(rawBasisPeakScaled * chargeOffPeakBps * markupBps * planDiscountBps, 1_000_000n * pointFaceValueMicros * 10_000n * 10_000n * 10_000n)` 一次精确向上取整，杜绝多维分步取整叠加误差。
    - `FIXED_POINTS`：`FLAT_UNIT` 按 `ceilDivBigInt(billableUnits * pointsPerUnit * planDiscountBps, 10_000n)`；`LLM_TOKEN` 按四维每百万 Token 固定点数（支持同等红利归属口径）汇总后 `ceilDivBigInt`。
    - 防白嫖兜底：有任一正向物理用量时 `points = Math.max(1, computedPoints)`；全零用量时 `points = 0, costCnyMicros = 0`。
  - **毛利试算 `simulatePricingMargin`**：构造同一组 `sampleUsage` 在固定工作日高峰（`2026-01-07T10:00:00+08:00`）与低谷（`2026-01-07T23:00:00+08:00`）的两次计量结果，对比 `grossMarginBps` 与 `minGrossMarginBps`（默认 `5000`），输出告警标志与可读告警文案。

#### 2.3.3 `apps/api/src/modules/catalog-pricing/` 服务、缓存与 Seed

- **Redis 热缓存策略（`catalog-pricing.cache.ts`）**：
  - 缓存 4 类 Key：`ls:sys:catalog:sku:{skuCode}`、`ls:sys:catalog:active_list`、`ls:sys:pricing:meter:{meterKey}`、`ls:sys:pricing:active_list`，统一 TTL = `300s`。
  - 只缓存已从 PG 查出的完整实体（含 `status`、`version`）；商家端过滤脱敏在 Service 层执行，避免同一商品多套缓存不一致。
  - 写操作在 PG 事务提交后调用 `redis.del(...)` 一次性删除目标单条 Key + 对应列表 Key。
- **幂等 Seed（`catalog-pricing.seed.ts`）**：
  - 导出 `seedCatalogAndPricing(db, logger)` 置于 `apps/api/src/modules/catalog-pricing/catalog-pricing.seed.ts`（同时提供 `apps/api` CLI 入口 `pnpm --filter @lingshu/api seed:catalog`，复用 `@lingshu/billing` 导出的 `DEFAULT_CATALOG_SKUS` / `DEFAULT_PRICING_METERS`，确保包依赖单向合规）。
  - 逐条检查 `skuCode` / `meterKey` 是否已存在；不存在则在单事务内插入主表（`version = 1`）+ `*_versions` 快照；已存在则跳过（`skippedCount++`），绝不覆盖管理端已修改的线上配置（FR-09, AC-10）。

### 2.4 供评审的代码设计（for review check）

本次涉及核心领域双轨算价内核（BigInt 精确防溢出）、4 张版本化数据表（含部分唯一索引）、Redis 缓存失效边界与 `MeteringService` 四方法串联 995 账本。为保持主文清晰，完整代码骨架、关键类型/接口定义及待评审问题已拆分至同目录代码附录 **[CODE_DESIGN.md](CODE_DESIGN.md)**：

- **模块 1**：`packages/shared` 枚举、`PLAN_CODE_RANKS`、`TenantContext.entitlements` 与 `RedisKeys` 扩展 — [查看代码设计](CODE_DESIGN.md#模块-1共享契约与上下文扩展packagesshared)
- **模块 2**：`packages/db` 4 张新表 Schema、部分唯一索引与迁移 SQL 骨架 — [查看代码设计](CODE_DESIGN.md#模块-2数据库-schema-与迁移packagesdb)
- **模块 3**：`packages/billing` BigInt 商业化动态算价 + 双轨计量引擎与峰谷判定核心逻辑 — [查看代码设计](CODE_DESIGN.md#模块-3纯函数算价与双轨计量内核packagesbilling)
- **模块 4**：`apps/api` PG 事务版本化仓储与 Redis Cache-Aside 主动失效 — [查看代码设计](CODE_DESIGN.md#模块-4pg-仓储与-redis-热缓存appsapisrcmodulescatalog-pricing)
- **模块 5**：995 `CreditQueryPort.getHoldById` 最小扩展与 `MeteringService` 四方法完整分支 — [查看代码设计](CODE_DESIGN.md#模块-5995-creditqueryport-最小只读扩展与-985-meteringservice)

---

## 3. 风险评估

| 风险与触发条件 | 影响 | 缓解措施 | 验证方式 |
| -------------- | ---- | -------- | -------- |
| **大 Token × 微元 × 基点连乘超出 JS `Number.MAX_SAFE_INTEGER`**（如 10M Token × 8M 微元 × 25000 bps） | 算分或 COGS 成本出现静默精度漂移，违背 BR-01 | `packages/billing` 所有多因子算术中间态强制使用 `BigInt` 与 `ceilDivBigInt`，仅最终结果安全转回 `number` | 单元测试覆盖超大 Token（1 亿 Token）与极小 Token（1 Token）边界 |
| **并发启用同 `planCode` 的两个 SKU**（两位管理员同时点启用） | 同一套餐存在两个 `ACTIVE` SKU，导致新购查价歧义 | Service 层前置校验 + PG 部分唯一索引 `uq_catalog_skus_active_plan_code` 双重防线，捕获 PG `23505` 映射为 `409 CATALOG_PLAN_ACTIVE_CONFLICT` | 真实 PG 集成测试验证重复创建/启用被拦截（AC-12） |
| **PG 事务提交后 Redis 失效删除失败**（网络瞬断） | 管理端改价后最长 5 分钟内可能读到旧缓存 | 缓存统一设 5 分钟 TTL 兜底；删除失败记录 `warn` 日志并带 `key` 与 `err`，不回滚已提交 PG 事务 | 单元测试/集成测试验证 Redis 异常时写事务仍成功且不崩溃 |
| **985 与 995 之间出现循环依赖或跨表直查** | 破坏独立底座架构边界，违背 BR-11 | 985 仅通过构造参数注入 `CreditService` 与 `CreditQueryPort`（新增 `getHoldById`），不导入 `credit.store.ts`、`modules/order` 或 `subscriptions` | 源码导入静态检查断言 + 架构评审（AC-11） |
| **清除 `pricing_rate_cards` 影响存量未清理引用** | 编译或迁移失败 | 已全仓 `git grep` 核实仅 `0001_m1_core_tables.sql` 与 `packages/db/src/schema/billing.ts` 存在定义，无任何业务代码引用；`0009` 迁移显式 `DROP TABLE IF EXISTS pricing_rate_cards` | 全仓 `pnpm typecheck` + 迁移集成测试（AC-10） |

---

## 4. 兼容性考量

| 端与版本/协议组合 | 是否兼容及依据 | breaking change / 旧端行为 | 是否需配套发版与上线顺序 |
| ----------------- | -------------- | -------------------------- | ------------------------ |
| `packages/shared` `TenantContext` | 完全向后兼容（`entitlements?` 为可选字段） | 无 breaking change；旧调用方不传 `entitlements` 时按无套餐折扣（`10000 bps`）兜底 | 无需配套改造其他模块 |
| `packages/billing` 既有函数（`PLAN_CATALOG`、`calculateCyclePriceMicros`、`calculateUpgradeProration`、`calculateCoterminatedAddonPriceMicros`） | 完全向后兼容（保留原函数与常量签名，新增动态 SKU 算价函数） | 无 breaking change；既有 `billing.test.ts` 与 `quota.ts` 零改动通过 | 无需配套改造 |
| `packages/db` 移除 `pricing_rate_cards` | 无现网引用（全仓静态检索确认零消费方） | 迁移 `0009` 执行 `DROP TABLE IF EXISTS pricing_rate_cards` | 先执行 `pnpm --filter @lingshu/db migrate` 再执行幂等 Seed，最后启动 `apps/api` |

---

## 5. 任务分解

| 任务 | 关联模块/决策 | 变更文件（新增/修改/删除） | 前置依赖 | 交付物与验收条件 |
| ---- | ------------- | -------------------------- | -------- | ---------------- |
| T-01：共享契约、枚举、ID、错误码与 `TenantContext` 扩展 | `packages/shared` / FR-CHG-01 | 修改 `packages/shared/src/enums.ts`、`ids.ts`、`errors.ts`、`tenant.ts`、`index.ts`；新增 `packages/shared/src/catalog-pricing.ts` | 无 | 新增枚举/Branded ID/错误码/Zod Schema/`PLAN_CODE_RANKS`/`TenantContext.entitlements`/`RedisKeys`；`pnpm --filter @lingshu/shared typecheck` 通过 |
| T-02：数据库 Schema、迁移 SQL（清除旧占位表）与仓储 | `packages/db` / BR-04, BR-12, D-02 | 修改 `packages/db/src/schema/billing.ts`（删除 `pricingRateCards`）、`client.ts`、`index.ts`；新增 `packages/db/src/schema/catalog-pricing.ts`、`repositories/catalog-pricing.repository.ts`、`migrations/0009_catalog_pricing_metering.sql` | T-01 | 4 张新表 + 部分唯一索引 + 全表全字段中文 `COMMENT` + 零物理外键 DDL；迁移测试与 SQL 静态检查通过（AC-10） |
| T-03：纯函数动态算价、双轨计量与毛利试算内核 | `packages/billing` / FR-04, FR-05, FR-06, BR-15, D-03, D-06 | 新增 `packages/billing/src/domain/catalog-pricing.ts`、`usage-metering.ts`、`catalog-seed-data.ts`、`catalog-pricing.test.ts`、`usage-metering.test.ts`；修改 `packages/billing/src/index.ts` | T-01 | 零 I/O 纯函数 + 单次 `ceilDivBigInt` 防溢出 + `evaluateSkuEligibility`；单测 100% 覆盖 AC-03、AC-04、AC-05、AC-06、AC-12、AC-13 |
| T-04：995 `CreditQueryPort` 最小只读扩展 | `apps/api/src/modules/credit` / D-01 | 修改 `apps/api/src/modules/credit/credit-query.port.ts` | 无 | 新增 `getHoldById(ctx, holdId)`；既有 995 集成测试全绿 |
| T-05：`catalog-pricing` 仓储适配、Redis 热缓存、三服务与幂等 Seed | `apps/api/src/modules/catalog-pricing` / FR-01, FR-03, FR-07, FR-08, FR-09, D-05 | 新增 `apps/api/src/modules/catalog-pricing/domain/catalog-pricing.types.ts`、`catalog-pricing.store.ts`、`catalog-pricing.cache.ts`、`catalog.service.ts`、`pricing.service.ts`、`metering.service.ts`、`catalog-pricing.seed.ts` | T-02, T-03, T-04 | 完成版本化 CRUD、Redis 5m 缓存与写后失效、毛利试算、`MeteringService` 四方法（锁快照/零用量转释放/超预估补扣/失败免扣）、幂等 Seed |
| T-06：管理端/商家端三域隔离路由与 `app.ts` 装配 | `apps/api` / FR-01, FR-02, FR-03, FR-06, BR-10, D-04 | 新增 `apps/api/src/modules/catalog-pricing/admin-catalog.routes.ts`、`admin-pricing.routes.ts`、`merchant-catalog.routes.ts`；修改 `apps/api/src/app.ts` | T-05 | 路由按 `/api/v1/admin/*` 与 `/api/v1/merchant/*` 物理隔离，权限守卫与 DTO 脱敏严格生效 |
| T-07：全链路真实 PG + Redis 集成测试与静态边界验证 | `apps/api` / AC-01 ~ AC-12 | 新增 `apps/api/src/modules/catalog-pricing/catalog-pricing.pg-redis.integration.test.ts`、`apps/api/test/catalog-pricing.routes.integration.test.ts` | T-06 | 真实 PG16 + Redis7 跑通 AC-01、AC-02、AC-06 ~ AC-12，静态检查零导入 `modules/order` 与 `subscriptions`、零 `console.log`、零 `in-memory` 假库 |
