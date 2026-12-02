# 独立积分中心（Credit Center）技术方案

> Feature：995 | 有效需求来源：[PRD.md](../spec/PRD.md) | Profile：standard | 模板：[TECH_DESIGN.tmpl.md](../../_templates/TECH_DESIGN.tmpl.md) | 代码基线：`main@70db580` | 状态：已修订待复评

[返回需求简报](../BRIEF.md) | [查看产品需求规格（PRD）](../spec/PRD.md) | [查看代码设计附录（CODE_DESIGN）](./CODE_DESIGN.md) | [查看评审报告](../review/design_review.md)

---

## 需求依据与验收

本方案唯一需求与验收真源为 [PRD.md](../spec/PRD.md)（FR-01 ~ FR-10、CHG-01 ~ CHG-02、BR-01 ~ BR-10、NFR-01 ~ NFR-05、AC-01 ~ AC-07）。

- **核心业务闭环**：
  1. **五表复式账本与契约重构**（FR-01, CHG-01, AC-01, AC-07）：落地 `credit_accounts`、`credit_buckets`、`credit_holds`、`credit_ledger`、`credit_ledger_allocations` 五张 PG 表（全 `BIGINT` 整数、无物理外键、`ENABLE + FORCE RLS`、全中文注释）；从 `packages/db/src/schema/billing.ts` 移除旧版 `creditBuckets`/`creditLedger` 并迁入独立 `credit.ts`；在 `packages/shared` 升级积分中心枚举与错误码并新增 `admin.billing.adjust` 权限。
  2. **属性驱动发分、自动还债与外部事务协作**（FR-02, AC-01）：`grantCredits` 支持接收可选外部 PG 事务 `tx` 与返回 `afterCommit` 钩子（无缝接入 `994` 履约）；账户行锁内先以 `${idempotencyKey}:repay` 冲抵 `overdraftPoints`，余量以 `${idempotencyKey}:grant` 按属性建桶并写 `credit_ledger_allocations`。
  3. **高并发双层预冻结与冷启动自愈**（FR-03, CHG-02, AC-02）：Redis Lua 原子热闸门以 Hash `{ avail, ver }` 存带符号净可用额与单调版本号；缺失时加租户短锁通过 `seedIfAbsent`（Lua `EXISTS == 0`）从 PG 回填真实值（允许为负，严禁 `MAX(0)` 截断）；短事务持久化 `credit_holds(HELD)` 并更新 `heldPoints` + `version`，提交后以版本守卫版 `syncAvailable` 对齐，失败/重放按版本守卫回补；单租户并发在途 Hold 上限（默认 100）与单笔上限防死循环刷爆。
  4. **跨桶优先级/FEFO 分摊结算、实耗超预估与迟到结算**（FR-04, FR-10, AC-03）：`commitHold` 与 `consumeDirect` 在账户行锁内先执行到期桶懒核销，再按 `priority ASC → expiresAt ASC(NULL 排最后) → createdAt ASC` 跨桶扣减、写 1:N 分摊并按纯整数公式汇总 `revenueCnyMicros`；实耗超余额扣尽可用桶并将差额记入 `overdraftPoints` + `HIGH` 告警；支持已 `EXPIRED` Hold 的迟到结算（Late Commit，不重复减 `heldPoints`）；提交后触发 `CreditEventHooks.onLowBalance`。
  5. **双向可逆回冲与来源批次双模式回收**（FR-05, FR-06, AC-04, AC-05）：`refundConsumption` 按确定性排序（`ORDER BY id ASC`）的原分摊明细优先退回未过期原桶、透支部分优先冲减当前 `overdraftPoints`，过期/已回收原桶与已还清透支余量统一归集退入 7 天 `COMPENSATION` 补偿桶；`revokeBySource` 显式区分 `STRICT_FULL`（要求未消耗且未用于还透支债）与 `REVOKE_REMAINING`（仅回收未过期且不超过净可用额的剩余部分，部分回收桶保持 `ACTIVE` 仅扣减 `remainingPoints`，归零才置 `REVOKED`，0 点回收亦留痕保幂等）。
  6. **三大后台守护任务与双端控制面**（FR-07, FR-08, FR-09, AC-06, AC-07）：`HoldExpirySweepJob`、`BucketExpirySweepJob`、`CreditReconciliationJob` 彻底消灭幽灵冻结、过期桶黑洞与 PG↔Redis 漂移；提供跨模块只读 `CreditQueryPort`、商家端只读接口（`/api/v1/merchant/credits/*`）与管理端防穿仓调账/风控冻结/对账重建控制面（`/api/v1/admin/credits/*`）。
- **不做范围**：支付渠道与订单三表（归属 `994`）、企业 KYB 与 COS 直传（归属 `993`）、订阅套餐生命周期/计价倍率/独立通讯余额（拆出为消费 `994`+`995` 的下游商业化域）、商家端与管理端前端 UI。

---

## 1. 方案概述

### 1.1 设计目标和设计原则

1. **PG 唯一事实源 + Redis 版本守卫热闸门**：
   - PostgreSQL 五表复式账本是绝对事实源；任何时刻删空 Redis 均可通过 `seedIfAbsent` 冷启动回填与 `CreditReconciliationJob` 无损自愈。
   - 废弃既有 `RedisLuaCreditHoldAdapter` 中依赖 `holdKey` TTL 释放额度的缺陷设计；Redis 仅维护带 6 小时兜底 TTL 的 Hash `ls:{tenantId}:credit:avail`（含 `avail` 带符号净可用额与 `ver` 单调版本号，对齐 `credit_accounts.version`），彻底根除乱序覆写致 402 误拒、冷启动覆写新入账与幽灵冻结。
2. **账户行锁串行化 + 数学会计恒等式**：
   - 每个租户在 `credit_accounts` 表拥有唯一行（PK 为 `tenant_id`），所有积分变更操作均在租户 RLS 事务内对 `credit_accounts` 执行 `SELECT ... FOR UPDATE` 串行化，根除跨桶扣减、透支还债、来源回收与人工调账间的并发竞态。
   - 所有变更严格维护三项会计恒等式（见 §2.1.1），并在写前/对账前对已到点 `ACTIVE` 桶执行幂等懒核销，保证双口径精确对齐。
3. **彻底业务无关与显式工厂装配**：
   - 积分中心内核不引用、不枚举任何上层套餐名或营销活动名；通过 `(sourceDomain, sourceType, sourceRefId)`、`(storeId, actorId)` 与桶属性 `(bucketCategory, priority, expiresAt, refundable, unitValueMicros)` 驱动全部行为。
   - 沿用 `994` 订单中心成熟范式：显式工厂注入、支持可选外部 `tx` + `afterCommit` 协作、在 `apps/api/src/app.ts` 挂载 `app.creditCenter` 与物理隔离的 `/api/v1/merchant/credits/*`、`/api/v1/admin/credits/*` 路由。
4. **复用既有资产，零新增第三方依赖**：
   - 复用 `@lingshu/shared`、`@lingshu/db`、`@lingshu/redis`、`apps/api/src/plugins/auth-guard.ts`；严格执行首期零历史兼容原则，一步到位替换旧版 `credit_buckets`/`credit_ledger`、`CreditBucketType`、`BillingService` 与 `RedisLuaCreditHoldAdapter`，同步修正 `tenant.repository.ts` 两处查询与 `rls.integration.test.ts`。

### 1.2 整体架构

```mermaid
flowchart TB
    subgraph Callers["调用方与双端隔离入口"]
        Biz["上层商业化 / 994 履约处理器\n(可透传 PG tx + afterCommit)"]
        Runtime["AI Runtime / LLM 网关\n(hold / commit / release / consumeDirect)"]
        MerchantAPI["/api/v1/merchant/credits/*\n(billing.view)"]
        AdminAPI["/api/v1/admin/credits/*\n(admin.overview.read / admin.billing.adjust)"]
        ReadConsumers["其他模块只读消费方\n(退款校验 / 驾驶舱)"]
        Jobs["三大守护任务\nHoldExpiry / BucketExpiry / Reconciliation"]
    end

    subgraph CreditModule["apps/api/src/modules/credit/ (独立积分中心业务域)"]
        CreditSvc["credit.service.ts\n发分还债 · 双层预冻结 · 跨桶结算 · 回冲 · 来源回收 · 调账冻结"]
        QueryPort["credit-query.port.ts\nCreditQueryPort (通用只读 + 批次消耗查询)"]
        MaintJobs["credit-maintenance.jobs.ts\n超时 Hold 回收 · 过期桶核销 · 恒等式与缓存对账"]
        CreditStore["credit.store.ts\nPgCreditStore / InMemoryCreditStore"]
        EventHooks["CreditEventHooks\nonLowBalance 低余额预警扩展点"]
    end

    subgraph BillingPkg["packages/billing/ (纯领域引擎与热闸门适配器)"]
        Domain["domain/buckets.ts\nPRIORITY_THEN_FEFO · 整数毛利 · 回冲规划 · 回收校验 · 恒等式验算"]
        Gate["adapters/redis-lua-hold.adapter.ts\nCreditGatePort (Redis Lua {avail, ver} + InMemory)"]
    end

    subgraph Infra["横切基础设施 (packages/*)"]
        Lock["@lingshu/redis\nDistributedLockPort (冷启动回填短锁)"]
        DB["@lingshu/db\ncredit_accounts / credit_buckets / credit_holds\ncredit_ledger / credit_ledger_allocations + auditRepository + FORCE RLS"]
    end

    Biz --> CreditSvc
    Runtime --> CreditSvc
    MerchantAPI --> QueryPort
    AdminAPI --> CreditSvc
    AdminAPI --> QueryPort
    AdminAPI --> MaintJobs
    ReadConsumers --> QueryPort
    Jobs --> MaintJobs

    CreditSvc --> Domain
    CreditSvc --> Gate
    CreditSvc --> CreditStore
    CreditSvc --> Lock
    CreditSvc --> EventHooks
    MaintJobs --> CreditSvc
    MaintJobs --> CreditStore
    MaintJobs --> Gate
    QueryPort --> CreditStore
    CreditStore --> DB
```

### 1.3 关键决策与 Review 索引

| 决策 | 推荐及理由 | 代价与备选 | 待判断事项/确认状态 | 详情 |
| ---- | ---------- | ---------- | ------------------- | ---- |
| **D-01：Redis 热闸门去 `holdKey` 化 + `{ avail, ver }` 单调版本守卫** | Redis 存带 6h TTL 的 Hash `{ avail, ver }`（`ver` 对齐 `credit_accounts.version`）：`syncAvailable` 仅当 `newVer >= curVer` 时覆写，消灭并发乱序覆写致 402 误拒；冷启动用 `seedIfAbsent`（仅 `EXISTS == 0` 写入），消灭回填覆盖新充值；`holdCredits` 失败/重放仅当 `curVer == gateVer` 才增量回补，杜绝虚高漂移。 | 每次 `holdCredits` 需一次短 PG 事务落库 `credit_holds`，行锁仅 2 条索引写入，热路径满足 P99 < 20ms。同时活化了 `credit_accounts.version`，零额外列成本。 | 已确认（回应 P0-1, P0-2） | [§2.3.1](#231-redis-热闸门与冷启动自愈packagesbilling) / [CODE_DESIGN](./CODE_DESIGN.md#2-redis-lua-热闸门与冷启动自愈) |
| **D-02：`credit_accounts` 以 `tenant_id` 为自然主键，兼任行锁锚点与单调版本源** | 租户与积分账户严格 1:1，PK=`tenant_id` 免去多余合成 ID；所有写操作统一 `INSERT ... ON CONFLICT DO NOTHING` + `SELECT ... FOR UPDATE` 锁定，单点串行无死锁，每次实质变更 `version += 1`。 | 无额外代价。 | 已确认（对齐 FR-01, BR-09） | [§2.1.1](#211-数据结构设计) / [CODE_DESIGN](./CODE_DESIGN.md#1-pg-五表-schema-与索引) |
| **D-03：幂等键参数冲突校验采用 `request_fingerprint` + 派生幂等键** | `credit_ledger` 与 `credit_holds` 均持久化 `request_fingerprint`（SHA-256 规范化摘要）；重放比对指纹一致返回原记录快照（含 `bucketId`/`allocations`），不一致抛 `409 BILLING_IDEMPOTENCY_CONFLICT`。`grantCredits` 派生 `:repay`/`:grant`，正向 `adjustCredits` 派生 `:repay`/`:adjust`（确保财务按 `entryType='ADJUST'` 准确统计）。`revokeBySource` 0 点回收亦写 0 点 `REVOKE` 流水留痕保幂等。 | 多存 1 个 64 字符文本列，免去独立幂等表。 | 已确认（回应 P1-1, P1-2, P1-4） | [§2.1.1](#211-数据结构设计) / [CODE_DESIGN](./CODE_DESIGN.md#4-creditservice-核心事务编排) |
| **D-04：写前/对账前同事务懒核销 + `REVOKE_REMAINING` 部分回收保 `ACTIVE`** | 写前与对账前在行锁内先以 `sys:expire:{bucketId}` 幂等懒核销到期桶；`REVOKE_REMAINING` 受在途 `heldPoints` 约束发生部分回收时，桶保持 `ACTIVE` 仅扣减 `remainingPoints`（归零才置 `REVOKED`），严格守恒会计恒等式。 | 无额外代价，彻底消除恒等式破裂与虚假透支。 | 已确认（回应 P0-3, BR-09） | [§2.3.2](#232-核心账本服务appsapisrcmodulescredit) / [CODE_DESIGN](./CODE_DESIGN.md#3-纯领域核心规则buckets) |
| **D-05：MVP 减法与零历史兼容替换** | 删去冗余列 `credit_buckets.granted_total_points`（以 `credit_buckets.total_points + OVERDRAFT_REPAY` 为唯一真源）、延后 `idx_credit_alloc_tenant_bucket`、移除 `revokeBySource` 可选 `bucketIds?`；迁移 `0007` 一步替换旧双表，同步清理旧 `billing.service.ts`。 | 需同步更新 `tenant.repository.ts` 两处查询与 `rls.integration.test.ts` 五表测试。 | 已确认（用户拍板 + P1-5, P2） | [§4 兼容性考量](#4-兼容性考量) |

---

## 2. 详细设计方案

### 2.1 核心结构设计

#### 2.1.1 数据结构设计

新增独立 Schema 文件 `packages/db/src/schema/credit.ts` 与迁移脚本 `packages/db/migrations/0007_credit_center.sql`。全部 5 张表均满足：**无物理外键 DDL、全 `BIGINT` 整数（`mode: 'number'`）、`TIMESTAMPTZ` UTC 时间、全中文表/字段 `COMMENT`（注意中文注释中严禁混入英文 `REFERENCES xxx` 字样以免触发 `check-constraints.mjs` 正则）、`ENABLE + FORCE ROW LEVEL SECURITY` 并授权 `lingshu_app`**。

```mermaid
erDiagram
    credit_accounts ||--o{ credit_buckets : "1:N tenant_id"
    credit_accounts ||--o{ credit_holds : "1:N tenant_id"
    credit_accounts ||--o{ credit_ledger : "1:N tenant_id"
    credit_ledger ||--o{ credit_ledger_allocations : "1:N ledger_id"
    credit_buckets ||--o{ credit_ledger_allocations : "1:N bucket_id"
    credit_holds |o--o| credit_ledger : "0..1 ledger_id"

    credit_accounts {
        text tenant_id PK "所属租户 ID（行锁锚点）"
        text status "ACTIVE / FROZEN"
        bigint total_remaining_points "ACTIVE 桶剩余点数汇总快照"
        bigint held_points "HELD 在途冻结汇总快照"
        bigint overdraft_points "当前应急透支负债点数 >= 0"
        bigint version "单调递增版本号（驱动 Redis 版本守卫）"
        text frozen_reason "风控冻结原因"
        timestamptz frozen_at "冻结时间"
        timestamptz created_at "创建时间"
        timestamptz updated_at "更新时间"
    }

    credit_buckets {
        text id PK "bkt_ 前缀"
        text tenant_id "租户 ID（RLS）"
        text bucket_category "GIFT/SUBSCRIPTION/TOPUP/COMPENSATION/CUSTOM"
        integer priority "扣减优先级（越小越先扣）"
        bigint total_points "本桶实际入桶总额"
        bigint remaining_points "本桶当前剩余点数"
        text status "ACTIVE/DEPLETED/EXPIRED/REVOKED"
        timestamptz expires_at "过期时间（NULL 永不过期）"
        boolean refundable "是否允许来源回收"
        bigint unit_value_micros "单点折算微元（BIGINT >= 0）"
        text source_domain "来源业务域"
        text source_type "来源动作类型"
        text source_ref_id "来源业务单号"
        text store_id "归属门店 ID（可选）"
        text actor_id "触发操作人 ID（可选）"
        jsonb meta "扩展元数据"
        timestamptz created_at "创建时间"
        timestamptz updated_at "更新时间"
    }

    credit_holds {
        text id PK "hld_ 前缀"
        text tenant_id "租户 ID（RLS）"
        text idempotency_key UK "同租户幂等键"
        text request_fingerprint "参数规范化 SHA-256 指纹"
        text meter_key "计量项标识"
        bigint estimated_points "预冻结估算点数 > 0"
        bigint actual_points "结算实耗点数（COMMITTED 后填充）"
        text status "HELD/COMMITTED/RELEASED/EXPIRED"
        boolean late_committed "是否超时后迟到结算"
        boolean allow_overdraft "预冻结策略快照：是否允许透支"
        bigint overdraft_limit_points "预冻结策略快照：透支上限点数（默认 50）"
        timestamptz expires_at "冻结超时截止时间"
        text ledger_id "关联 CONSUME 流水 ID"
        text store_id "归属门店 ID（可选）"
        text actor_id "触发操作人 ID（可选）"
        text biz_ref_id "关联业务单号（可选）"
        text release_reason "释放或超时原因"
        jsonb meta "扩展元数据"
        timestamptz created_at "创建时间"
        timestamptz updated_at "更新时间"
        timestamptz settled_at "终态落定时间"
    }

    credit_ledger {
        text id PK "ldg_ 前缀"
        text tenant_id "租户 ID（RLS）"
        text idempotency_key UK "同租户幂等键（支持 :repay/:grant/:adjust 派生）"
        text request_fingerprint "参数规范化 SHA-256 指纹"
        text entry_type "GRANT/CONSUME/REFUND/REVOKE/EXPIRE/ADJUST/OVERDRAFT_REPAY"
        text meter_key "计量项标识"
        bigint delta_points "本次变动点数（正入负出）"
        bigint overdraft_delta "本次透支负债变化量（正增负减）"
        bigint balance_after_points "记账后 total_remaining_points 快照"
        bigint overdraft_after_points "记账后 overdraft_points 快照"
        bigint cost_cny_micros "平台采购成本（微元）"
        bigint revenue_cny_micros "平台折算递延收入（微元，纯整数汇总）"
        text hold_id "关联预冻结 ID（可选）"
        text related_ledger_id "关联原流水 ID（REFUND 指向原 CONSUME）"
        text source_domain "来源业务域（可选）"
        text source_type "来源动作类型（可选）"
        text source_ref_id "来源业务单号（可选）"
        text store_id "归属门店 ID（可选）"
        text actor_id "操作人 ID（可选）"
        jsonb meta "扩展审计元数据"
        timestamptz created_at "记账时间"
    }

    credit_ledger_allocations {
        text id PK "alc_ 前缀"
        text tenant_id "租户 ID（RLS）"
        text ledger_id "关联流水 ID"
        text bucket_id "关联积分桶 ID"
        bigint delta_points "该桶变动点数（正入负出）"
        bigint unit_value_micros "当时桶单点折算微元快照"
        bigint revenue_cny_micros "该分摊行折算收入 = abs(delta)*unitValue"
        timestamptz created_at "创建时间"
    }
```

**关键索引设计（对应真实查询与守护路径，延后无当前路径的 `idx_credit_alloc_tenant_bucket`）**：

| 表名 | 索引名 | 定义 | 服务路径 |
| ---- | ------ | ---- | -------- |
| `credit_buckets` | `idx_credit_buckets_deduct` | `(tenant_id, status, priority, expires_at, created_at)` | `PRIORITY_THEN_FEFO` 扣减与有效桶汇总 |
| `credit_buckets` | `idx_credit_buckets_source` | `(tenant_id, source_domain, source_ref_id)` | `revokeBySource` 与 `getSourceBatchUsage` |
| `credit_buckets` | `idx_credit_buckets_active_expires` | `(expires_at) WHERE status = 'ACTIVE' AND expires_at IS NOT NULL` | `BucketExpirySweepJob` 扫表 |
| `credit_holds` | `uq_credit_holds_tenant_idem` | `UNIQUE (tenant_id, idempotency_key)` | `holdCredits` 幂等防重 |
| `credit_holds` | `idx_credit_holds_tenant_status` | `(tenant_id, status, created_at DESC)` | 单租户并发在途 Hold 数量校验、管理端检索 |
| `credit_holds` | `idx_credit_holds_held_expires` | `(expires_at) WHERE status = 'HELD'` | `HoldExpirySweepJob` 扫表 |
| `credit_ledger` | `uq_credit_ledger_tenant_idem` | `UNIQUE (tenant_id, idempotency_key)` | 全部流水防重放（含 `:repay`/`:grant`/`:adjust`/`sys:expire:`） |
| `credit_ledger` | `idx_credit_ledger_tenant_time` | `(tenant_id, created_at DESC)` | 商家端/管理端流水分页查询 |
| `credit_ledger` | `idx_credit_ledger_related` | `(tenant_id, related_ledger_id) WHERE related_ledger_id IS NOT NULL` | `refundConsumption` 累计已退总额校验 |
| `credit_ledger` | `idx_credit_ledger_source` | `(tenant_id, source_domain, source_ref_id) WHERE source_domain IS NOT NULL AND source_ref_id IS NOT NULL` | `revokeBySource` 与 `getSourceBatchUsage` 聚合 `OVERDRAFT_REPAY` 还债额 |
| `credit_ledger_allocations` | `idx_credit_alloc_tenant_ledger` | `(tenant_id, ledger_id, id)` | 查询流水 1:N 分摊明细与 `refundConsumption` 确定性 `ORDER BY id ASC` |

**三项会计恒等式（对账口径，须在懒核销到期桶后恒成立）**：
1. `credit_accounts.total_remaining_points === Σ(credit_buckets.remaining_points WHERE status = 'ACTIVE')`
2. `credit_accounts.held_points === Σ(credit_holds.estimated_points WHERE status = 'HELD')`
3. `credit_accounts.total_remaining_points - credit_accounts.overdraft_points === Σ(credit_ledger.delta_points)`

**带符号真实净可用额（扣费/查询/Redis 回填口径）**：
- `signedNetAvailable = Σ(ACTIVE 且 (expiresAt IS NULL OR expiresAt > now) 桶 remaining_points) - held_points - overdraft_points`（允许为负，严禁 `Math.max(0, ...)` 截断）。

#### 2.1.2 数据流设计

**1. 高并发双层预冻结（`holdCredits`）与冷启动自愈链路**：

```mermaid
sequenceDiagram
    autonumber
    participant Caller as AI Runtime / 消费方
    participant Svc as CreditService
    participant Gate as RedisCreditGate (Lua {avail, ver})
    participant Lock as DistributedLockPort
    participant PG as PostgreSQL (RLS)

    Caller->>Svc: holdCredits(ctx, { estimatedPoints, idempotencyKey, allowOverdraft })
    Svc->>Gate: tryHold(tenantId, estimatedPoints, minAllowedBal)
    alt Redis availKey 缺失 (返回 CACHE_MISS)
        Gate-->>Svc: CACHE_MISS
        Svc->>Lock: withLock(tenant:credit:backfill, ttl=5s, wait=3s)
        Lock->>PG: 只读计算带符号净可用额 + 当前 account.version
        PG-->>Lock: (signedNetAvailable, version)
        Lock->>Gate: seedIfAbsent(tenantId, signedNetAvailable, version, ttl=6h)
        Svc->>Gate: 重试 tryHold(tenantId, estimatedPoints, minAllowedBal)
    end
    alt 余额不足 (cur - est < minAllowedBal)
        Gate-->>Svc: INSUFFICIENT
        Svc-->>Caller: 402 BILLING_INSUFFICIENT_CREDITS
    else Redis 预扣通过 (返回 gateVer)
        Gate-->>Svc: OK (nextAvail, gateVer)
        Svc->>PG: withTenantTransaction + FOR UPDATE credit_accounts
        Note over Svc,PG: 校验幂等键 / 非 FROZEN / 并发 HELD 上限(100) / PG 二次净可用额
        alt 命中幂等重放
            PG-->>Svc: 原 Hold 记录（校验 fingerprint 一致）
            Svc->>Gate: adjustDeltaIfVersion(tenantId, +est, gateVer)
            Svc-->>Caller: 返回原 Hold 结果 (replayed=true)
        else PG 校验失败 (冻结/超上限/余额不足)
            PG-->>Svc: 回滚并抛错
            Svc->>Gate: adjustDeltaIfVersion(tenantId, +est, gateVer)
            Svc-->>Caller: 返回 403 / 429 / 402
        else 校验通过
            PG-->>Svc: INSERT credit_holds(HELD) + held_points += est, version += 1
            Svc->>Gate: syncAvailable(tenantId, signedNetAfter, nextVersion)
            Svc-->>Caller: 返回 Hold 结果
        end
    end
```

**2. 两阶段结算（`commitHold`）核心状态机与分摊链路**：

```mermaid
stateDiagram-v2
    [*] --> HELD: holdCredits 成功落库
    HELD --> COMMITTED: commitHold (释放 heldPoints + 跨桶扣减/超额入透支)
    HELD --> RELEASED: releaseHold (释放 heldPoints + syncAvailable)
    HELD --> EXPIRED: HoldExpirySweepJob (超时回收释放 heldPoints)
    EXPIRED --> COMMITTED: commitHold 迟到结算 (lateCommitted=true, 不重复减 heldPoints)
    RELEASED --> RELEASED: releaseHold 幂等返回 / commitHold 报 409 HOLD_ALREADY_RELEASED
    COMMITTED --> COMMITTED: commitHold 校验 actualPoints 一致后幂等返回 (含 allocations)
```

**3. 外部 PG 事务协作协议（`grantCredits` / `revokeBySource`）**：
- 若调用方传入 `tx`（如 `994` 的 `OrderFulfillmentHandler.onOrderPaid(tx, order)`），`CreditService` 直接在该 `tx` 内完成行锁、账本写入并返回 `afterCommit: () => Promise<void>`（内部调用版本守卫版 `syncAvailable(tenantId, signedNetAfter, nextVersion)`），**绝不在 `tx` 内触碰 Redis**；调用方在外部事务提交成功后执行 `afterCommit()`；若外部事务回滚则 PG 与 Redis 均零脏数据。
- 若调用方未传入 `tx`，`CreditService` 自行开启 `withTenantTransaction`，提交后立即内部执行 `afterCommit()`（刷新 Redis 异常记 `warn` 不回滚已提交账本，由 `CreditReconciliationJob` 兜底自愈）。

#### 2.1.3 接口设计

**A. 跨模块领域服务契约（`CreditService` & `CreditQueryPort`）**

| 接口/方法 | 关键入参 | 返回值 | 关键错误与约束 |
| --------- | -------- | ------ | -------------- |
| `CreditService.grantCredits(ctx, input)` | `points (>0)`, `bucketCategory`, `priority (>=1)`, `expiresAt?`, `refundable=true`, `unitValueMicros (>=0)`, `sourceDomain`, `sourceType`, `sourceRefId`, `idempotencyKey`, `storeId?`, `actorId?`, `meta?`, `tx?` | `{ repaidOverdraftPoints, grantedBucketPoints, bucketId?, repayLedgerId?, grantLedgerId?, balanceAfterPoints, overdraftAfterPoints, replayed, afterCommit }` | `409 BILLING_IDEMPOTENCY_CONFLICT`；派生键 `${key}:repay` / `${key}:grant`；重放完整返回原 `bucketId` 与原记账快照；`FROZEN` 态放行 |
| `CreditService.holdCredits(ctx, input)` | `estimatedPoints (>0)`, `meterKey`, `idempotencyKey`, `holdId?`, `ttlSeconds=900 (<=86400)`, `allowOverdraft=false`, `overdraftLimitPoints=50`, `storeId?`, `actorId?`, `bizRefId?`, `meta?` | `{ holdId, estimatedPoints, expiresAt, netAvailableAfterHold, replayed }` | `402 BILLING_INSUFFICIENT_CREDITS`、`403 CREDIT_ACCOUNT_FROZEN`、`429 CREDIT_HOLD_LIMIT_EXCEEDED`、`409 BILLING_IDEMPOTENCY_CONFLICT` |
| `CreditService.commitHold(ctx, input)` | `holdId`, `actualPoints (>=0)`, `costCnyMicros (>=0)`, `meterKey?`, `meta?` | `{ holdId, ledgerId, actualPoints, revenueCnyMicros, overdraftDelta, allocations, lateCommitted, replayed }` | `404 CREDIT_HOLD_NOT_FOUND`、`409 CREDIT_HOLD_ALREADY_RELEASED`、`409 BILLING_IDEMPOTENCY_CONFLICT`（重放 `actualPoints` 不一致）；`FROZEN` 态放行；超余额入透支 + `HIGH` 告警 |
| `CreditService.releaseHold(ctx, input)` | `holdId`, `reason` | `{ holdId, releasedPoints, status, replayed }` | `404 CREDIT_HOLD_NOT_FOUND`；对 `COMMITTED`/`RELEASED`/`EXPIRED` 幂等返回；`FROZEN` 态放行 |
| `CreditService.consumeDirect(ctx, input)` | `points (>0)`, `meterKey`, `idempotencyKey`, `costCnyMicros (>=0)`, `allowOverdraft=false`, `overdraftLimitPoints=50`, `storeId?`, `actorId?`, `bizRefId?`, `meta?` | `{ ledgerId, consumedPoints, revenueCnyMicros, overdraftDelta, allocations, replayed }` | `402 BILLING_INSUFFICIENT_CREDITS`、`403 CREDIT_ACCOUNT_FROZEN`、`409 BILLING_IDEMPOTENCY_CONFLICT` |
| `CreditService.refundConsumption(ctx, input)` | `originalLedgerId`, `refundPoints?`, `reason`, `idempotencyKey`, `compensationTtlDays=7`, `meta?` | `{ ledgerId, refundedPoints, restoredToOriginalPoints, reducedOverdraftPoints, compensationBucketId?, compensationPoints, allocations, replayed }` | `404 RESOURCE_NOT_FOUND`、`409 CREDIT_REFUND_EXCEEDS_CONSUMED`（含原消耗为 0 或剩余可退为 0）、`409 BILLING_IDEMPOTENCY_CONFLICT` |
| `CreditService.revokeBySource(ctx, input)` | `sourceDomain`, `sourceRefId`, `mode ('STRICT_FULL' \| 'REVOKE_REMAINING')`, `reason`, `idempotencyKey`, `tx?`, `meta?` | `{ ledgerId, revokedPoints, unrecoverablePoints, revokedBucketIds, partialRevokedBucketIds, replayed, afterCommit }` | `409 CREDIT_BUCKET_ALREADY_CONSUMED`、`409 CREDIT_INSUFFICIENT_AVAILABLE_FOR_REVOKE`、`409 BILLING_IDEMPOTENCY_CONFLICT`；0 点回收亦写 `REVOKE(0)` 流水保幂等 |
| `CreditService.adjustCredits(adminCtx, input)` | `tenantId`, `deltaPoints (!=0)`, `reason`, `idempotencyKey`, 正向可选桶属性 | `{ ledgerId, repayLedgerId?, bucketId?, deltaPoints, balanceAfterPoints, overdraftAfterPoints, replayed }` | 校验 `admin.billing.adjust`；正向派生 `:repay`(`OVERDRAFT_REPAY`) + `:adjust`(`ADJUST`)；负向不足净可用返回 `409 CREDIT_INSUFFICIENT_BALANCE_FOR_ADJUST`；同事务写 `audit_logs` |
| `CreditService.updateAccountStatus(adminCtx, input)` | `tenantId`, `status ('ACTIVE' \| 'FROZEN')`, `reason` | `CreditAccountEntity` | 校验 `admin.billing.adjust`；必写 `audit_logs` |
| `CreditService.reconcileAccount(adminCtx, tenantId, opts?)` | `tenantId`, `writeAudit?` | `{ tenantId, expiredBucketsCleaned, invariantsOk, anomalies[], pgSignedNetAvailable, redisBefore, redisRebuilt }` | 校验 `admin.billing.adjust`（管理端调用时）；以当前 `account.version` 重建 Redis 缓存 |
| `CreditQueryPort` | `getAccountSummary(ctx)` / `listBuckets(ctx, filter)` / `listLedgerEntries(ctx, filter)` / `getSourceBatchUsage(ctx, sourceDomain, sourceRefId)` | 标准化只读 DTO（`getAccountSummary` 实时剔除已过期未核销桶并汇总 7 天内临期点数） | 严禁其他模块直查积分五表 |

**B. 商家端与管理端 HTTP API（严格三域物理隔离）**

| 域与路径 | 方法 | 权限 | 说明 |
| -------- | ---- | ---- | ---- |
| `/api/v1/merchant/credits/summary` | `GET` | `billing.view` | 本租户实时可用总额、带符号净可用额、在途冻结、透支负债、未来 7 天临期汇总与账户状态 |
| `/api/v1/merchant/credits/buckets` | `GET` | `billing.view` | 分页查询本租户积分桶（支持 `bucketCategory`、`status`、`sourceDomain`、`sourceRefId` 筛选） |
| `/api/v1/merchant/credits/ledger` | `GET` | `billing.view` | 分页查询本租户复式流水及 1:N `allocations` 分摊明细（支持 `entryType`、`meterKey`、`storeId`、时间范围） |
| `/api/v1/admin/credits/accounts` | `GET` | `admin.overview.read` 或 `admin.billing.adjust` | 跨租户分页检索积分账户（支持 `tenantId`、`status`、`hasOverdraft` 筛选） |
| `/api/v1/admin/credits/accounts/:tenantId` | `GET` | `admin.overview.read` 或 `admin.billing.adjust` | 单租户账户实时概览 |
| `/api/v1/admin/credits/buckets` | `GET` | `admin.overview.read` 或 `admin.billing.adjust` | 跨租户分页检索积分桶 |
| `/api/v1/admin/credits/ledger` | `GET` | `admin.overview.read` 或 `admin.billing.adjust` | 跨租户分页检索复式流水（含分摊明细） |
| `/api/v1/admin/credits/holds` | `GET` | `admin.overview.read` 或 `admin.billing.adjust` | 跨租户分页检索在途/历史 Hold 记录 |
| `/api/v1/admin/credits/adjust` | `POST` | `admin.billing.adjust` | 防穿仓人工调账（正/负向），强制 `idempotencyKey` + `reason` + 写 `audit_logs` |
| `/api/v1/admin/credits/accounts/:tenantId/status` | `PATCH` | `admin.billing.adjust` | 切换租户积分账户 `ACTIVE` / `FROZEN`，强制 `reason` + 写 `audit_logs` |
| `/api/v1/admin/credits/accounts/:tenantId/reconcile` | `POST` | `admin.billing.adjust` | 单租户恒等式校验与 Redis 缓存强制重建，写 `audit_logs` |
| `/api/v1/admin/credits/jobs/:jobName/run` | `POST` | `admin.billing.adjust` | 应急手动触发 `hold-expiry` / `bucket-expiry` / `reconciliation` 扫表（可选指定 `tenantId` 与 `batchSize`） |

### 2.2 配置变更

仅在 `apps/api/src/config/env.ts` 新增 5 项带默认值的运行常量，无需新增配置中心：

| 配置项 | 当前用途与来源 | 默认值/缺失行为 | 生效时机 |
| ------ | -------------- | --------------- | -------- |
| `CREDIT_REDIS_AVAIL_TTL_SECONDS` | Redis 租户可用余额 `avail` key 兜底 TTL（BR-02） | `21600`（6 小时，范围 `60 ~ 86400`） | API 启动加载 |
| `CREDIT_MAX_ACTIVE_HOLDS_PER_TENANT` | 单租户并发在途 `HELD` 数量上限防刷爆（BR-02） | `100`（最小 `1`） | API 启动加载 |
| `CREDIT_MAX_SINGLE_HOLD_POINTS` | 单次 `holdCredits` 最大点数上限（BR-02） | `1000000`（100 万点） | API 启动加载 |
| `CREDIT_LOW_BALANCE_THRESHOLD_POINTS` | `CreditEventHooks.onLowBalance` 触发阈值（FR-10） | `100`（`>= 0`） | API 启动加载 |
| `CREDIT_SWEEP_INTERVAL_MS` | 三大守护任务内置定时轮询间隔（`0` 表示不自动启定时器，由外部调度或测试显式触发） | `0`（与 `ORDER_TIMEOUT_SWEEP_INTERVAL_MS` 保持一致） | API 启动加载 |

### 2.3 分模块详细设计

#### 2.3.1 Redis 热闸门与冷启动自愈（`packages/billing`）

- **`domain/buckets.ts`（零 I/O 纯函数）**：
  - `planBucketDeductions`：按 `PRIORITY_THEN_FEFO` 过滤 `status === 'ACTIVE' && remainingPoints > 0 && (expiresAt === null || expiresAt > now)` 并排序 `priority ASC → expiresAt ASC (null=Infinity) → createdAt ASC`；纯整数毛利 `Math.abs(delta) * unitValueMicros` 附 `Number.isSafeInteger` 断言；支持 `mode: 'STRICT' | 'OVERDRAFT_CAPPED' | 'FORCE_COMMIT'`。
  - `planConsumptionRefund`：按确定性排序的原 `allocations`（`ORDER BY id ASC`）与原 `overdraftDelta` 跳过 `alreadyRefundedPoints`，规划原桶恢复、透支抵扣与 7 天补偿桶归集；强制 `refundPoints > 0`。
  - `planSourceRevoke`：以 `Σ(batchBuckets.totalPoints) + repaidOverdraftPoints` 计算原始发放总额；输出 `bucketsToRevoke` 携带 `nextRemainingPoints` 与 `nextStatus`（`nextRemainingPoints === 0 ? 'REVOKED' : 'ACTIVE'`），彻底守恒会计恒等式。
  - `computeSignedNetAvailable` 与 `verifyAccountInvariants`：统一双口径计算与三项会计恒等式验算。
- **`adapters/redis-lua-hold.adapter.ts`（`CreditGatePort`）**：
  - Redis Key `ls:{tenantId}:credit:avail` 采用 Hash `{ avail, ver }`，所有方法均为单次原子 Lua：
    1. `tryHold(tenantId, estimatedPoints, minAllowedBalance, ttlSeconds)`：`EXISTS == 0` 返回 `CACHE_MISS`；存在则校验 `avail - est >= minAllowedBalance`，通过则扣减 `avail`、续期 TTL 并返回 `{ availableAfterHold, gateVersion }`；
    2. `seedIfAbsent(tenantId, signedNetAvailable, version, ttlSeconds)`：仅当 `EXISTS == 0` 时写入 `{ avail, ver }` 并设 TTL（防冷启动覆写并发新入账）；
    3. `syncAvailable(tenantId, signedNetAvailable, version, ttlSeconds)`：仅当 `EXISTS == 0` 或 `version >= curVer` 时覆写 `{ avail, ver }` 并设 TTL（防并发乱序覆写致 402 误拒）；
    4. `adjustDeltaIfVersion(tenantId, deltaPoints, expectedVersion, ttlSeconds)`：仅当 `EXISTS == 1` 且 `curVer == expectedVersion` 时增量回补（防期间已有绝对快照覆写导致虚高）。
  - 保留 `createInMemoryCreditGateAdapter()` 实现完全一致的 `{ avail, ver }` 语义供无 Redis 单测使用。

#### 2.3.2 核心账本服务（`apps/api/src/modules/credit/`）

- **锁序与单调版本**：任何写操作都只锁定单租户的 `credit_accounts` 单行（`FOR UPDATE`），不会跨租户加锁，彻底无死锁可能；每次实质变更均令 `version += 1` 并在提交后将 `(signedNetAfter, nextVersion)` 同步至 Redis。
- **双模 Store 抽象（`credit.store.ts` & `credit.in-memory.store.ts`）**：
  - `PgCreditStore` 封装 `withTenantTransaction`、`withPlatformAdminTransaction` 与可选外部 `tx` 透传；`listAllocationsByLedgerId` 强制 `ORDER BY id ASC`。
  - `InMemoryCreditStore` 挂载在 `InMemoryDatabaseState` 上，支持无 PG 环境下的路由与服务集成测试。
- **统一入账内部编排（`applyCreditInflowInTx`）**：`grantCredits`（`entryType='GRANT'`，派生 `:repay`/`:grant`）与正向 `adjustCredits`（`entryType='ADJUST'`，派生 `:repay`/`:adjust`）复用同一套“先还透支债 + 余量建桶”事务逻辑，避免财务按 `entryType='ADJUST'` 统计遗漏正向调账。
- **低余额预警钩子（`CreditEventHooks`）**：`commitHold`、`consumeDirect`、`BucketExpirySweepJob` 在事务提交后异步触发已注册的 `onLowBalance(event)`，异常捕获记 `warn` 不影响主流程。
- **三大后台守护任务（`credit-maintenance.jobs.ts`）**：
  - `HoldExpirySweepJob`：按 `idx_credit_holds_held_expires` 分批扫描并按租户分组串行加行锁处理；**仅当 `releasedSum > 0` 时**才以新版本号 `syncAvailable` 刷新 Redis（避免空释放无效写与竞态）。
  - `BucketExpirySweepJob`：按 `idx_credit_buckets_active_expires` 扫描到期桶租户并逐租户执行 `lazyExpireBuckets` → 提交后按新版本号 `syncAvailable` 并按需触发 `onLowBalance`。
  - `CreditReconciliationJob`：逐租户调用 `reconcileAccount`（懒核销 → 验算三项会计恒等式 → 比对 PG 带符号净可用额与 Redis `avail` → 发现异常或漂移打 `HIGH` 级结构化 `error` 并以当前 `account.version` 重建 Redis）。

### 2.4 供评审的代码设计（for review check）

完整代码骨架与审查关注点已沉淀至同目录附录 [CODE_DESIGN.md](./CODE_DESIGN.md)，包含 5 个核心模块（已全量落实评审 P0/P1/P2 修订）：

1. **PG 五表 Schema 与索引**：[CODE_DESIGN.md §1](./CODE_DESIGN.md#1-pg-五表-schema-与索引)（已移除 `grantedTotalPoints` 与 `idx_credit_alloc_tenant_bucket`）
2. **Redis Lua `{ avail, ver }` 热闸门与冷启动自愈**：[CODE_DESIGN.md §2](./CODE_DESIGN.md#2-redis-lua-热闸门与冷启动自愈)（`tryHold` / `seedIfAbsent` / `syncAvailable` / `adjustDeltaIfVersion`）
3. **纯领域核心规则**：[CODE_DESIGN.md §3](./CODE_DESIGN.md#3-纯领域核心规则buckets)（`PRIORITY_THEN_FEFO`、`planConsumptionRefund`、`planSourceRevoke` 含 `nextRemainingPoints`/`nextStatus`）
4. **`CreditService` 全量核心事务编排**：[CODE_DESIGN.md §4](./CODE_DESIGN.md#4-creditservice-核心事务编排)（`applyCreditInflowInTx`、`grantCredits`、`holdCredits`、`commitHold`、`refundConsumption`、`revokeBySource`、`adjustCredits`）
5. **三大后台守护任务**：[CODE_DESIGN.md §5](./CODE_DESIGN.md#5-三大后台守护任务)（含 `releasedSum > 0` 守卫与带版本同步）

---

## 3. 风险评估

| 风险与触发条件 | 影响 | 缓解措施 | 验证方式 |
| -------------- | ---- | -------- | -------- |
| **并发写操作后 `syncAvailable` 乱序到达 Redis** | 若无版本守卫，旧余额快照会覆写新充值，导致长达 6 小时的 402 误拒 | Redis 存 `{ avail, ver }`，`syncAvailable` Lua 校验 `newVer >= curVer` 才覆写；`holdCredits` 失败回补校验 `curVer == gateVer` | 乱序 `syncAvailable` 与版本守卫红队集成测试（T7） |
| **冷启动 `backfillRedisIfMissing` 与并发 `grantCredits` 竞态** | 回填旧快照可能覆盖刚提交的充值 | 专用 `seedIfAbsent` Lua 严格要求 `EXISTS == 0` 才写入；PG 事务内始终执行二次额度校验 | 冷启动并发 `grantCredits` 竞态测试（T7） |
| **大额积分/微元乘法溢出 JS `Number.MAX_SAFE_INTEGER`** | 单笔 `abs(deltaPoints) * unitValueMicros` 超过 `9e15` 导致精度丢失 | 单笔 `hold` 上限 100 万点，常规单价微元 `1,000 ~ 10,000`，乘积 `<= 1e10` 远低于 `9e15`；纯函数内 `Number.isSafeInteger` 断言防护 | 纯函数边界单测 |
| **外部 `tx` 传入 `grantCredits` 后调用方忘记执行 `afterCommit`** | PG 已入账但 Redis 未刷新，租户可能短暂被误拒 | `afterCommit` 作为必返字段显式暴露；Redis 6h TTL 与 `CreditReconciliationJob` 兜底对齐 | 外部 `tx` 提交与回滚集成测试（AC-01） |
| **长尾 AI 任务在 `HoldExpirySweepJob` 回收后才回调 `commitHold`** | 直接拒绝会丢账；重复减 `heldPoints` 会导致 `heldPoints` 为负 | `commitHold` 显式识别 `status === 'EXPIRED'` 进入 Late Commit 路径：不减 `heldPoints`，按 `PRIORITY_THEN_FEFO` 补扣（不足记透支 + `HIGH` 告警），置 `COMMITTED(lateCommitted=true)` + `WARN` 告警 | Late Commit 真库集成测试（AC-03） |

---

## 4. 兼容性考量

项目处于首期全仓研发阶段，严格执行 `01-architecture.md` §5 **零历史兼容原则**：

| 受影响模块/资产 | 是否兼容及依据 | Breaking Change / 清理动作 | 配套改动 |
| --------------- | -------------- | -------------------------- | -------- |
| `packages/shared` (`enums.ts` / `permissions.ts` / `errors.ts` / `ids.ts`) | 不保留旧 `CREDIT_BUCKET_TYPES` | 替换为 6 组新枚举；新增 `admin.billing.adjust`、`LedgerAllocationId`、`SYSTEM_CREDIT_ACTOR_ID` 与 `CREDIT_*` 错误码 | 全仓同步升级引用 |
| `packages/db` (`billing.ts` → `credit.ts` + `0007_credit_center.sql`) | 不保留旧版双表结构 | 从 `billing.ts` 删除 `creditBuckets`/`creditLedger`；迁移 `0007` 先 `DROP TABLE IF EXISTS credit_ledger, credit_buckets` 再建新五表与 `FORCE RLS`（注释严禁含英文 `REFERENCES`） | 同步更新 `tenant.repository.ts` 的 `getLedgerBalances` 与 `listTenantStats` 两处查询（加 `ACTIVE` 与未过期过滤），以及 `rls.integration.test.ts` 五表用例 |
| `packages/billing` (`buckets.ts` / `redis-lua-hold.adapter.ts` / `billing.service.ts`) | 不保留旧 `BillingService` 与单层 `CreditHoldPort` | 删除旧 `billing.service.ts` 与 `billing-ports.ts`；升级 `buckets.ts` 纯函数与 `CreditGatePort`；重写 `billing.test.ts` | `billing.routes.ts` 仅依赖 `plans.ts` 不受影响 |

---

## 5. 任务分解

| 任务 | 关联模块/决策 | 变更文件（新增/修改/删除） | 前置依赖 | 交付物与验收条件 |
| ---- | ------------- | -------------------------- | -------- | ---------------- |
| **T1：共享契约与权限升级** | `packages/shared` (CHG-01, BR-10) | 修改 `enums.ts`、`permissions.ts`、`ids.ts`、`errors.ts`、`tenant.ts`、`shared.test.ts` | 无 | 6 组积分枚举、`admin.billing.adjust`、`LedgerAllocationId`、错误码与 `RedisKeys.credit*` 完备且单测通过 |
| **T2：PG 五表 Schema、迁移与仓储** | `packages/db` (FR-01, CHG-01, D-02, P1-5) | 新增 `schema/credit.ts`、`repositories/credit.repository.ts`、`migrations/0007_credit_center.sql`；修改 `schema/billing.ts`、`client.ts`、`index.ts`、`repositories/tenant.repository.ts`（两处查询）、`rls.integration.test.ts`（五表隔离） | T1 | 迁移可幂等执行，五表无物理外键、全中文注释、`FORCE RLS` 通过 `lingshu_app` 跨租户隔离测试与 `check-constraints.mjs` |
| **T3：纯领域引擎与 Redis Lua `{ avail, ver }` 热闸门** | `packages/billing` (CHG-02, D-01, P0-1~P0-3) | 修改 `domain/buckets.ts`、`adapters/redis-lua-hold.adapter.ts`、`index.ts`、`billing.test.ts`；新增 `ports/credit-gate.port.ts`；删除 `ports/billing-ports.ts`、`services/billing.service.ts` | T1 | `PRIORITY_THEN_FEFO`、整数毛利、回冲规划、部分回收保 `ACTIVE`、恒等式验算与 `{ avail, ver }` Lua 脚本全覆盖单测通过 |
| **T4：积分中心核心服务与 Store** | `apps/api/src/modules/credit` (FR-02~06, FR-10, D-03~D-04, P1-1~P1-4) | 新增 `domain/credit.types.ts`、`credit.store.ts`、`credit.in-memory.store.ts`、`credit.service.ts`、`credit-query.port.ts`；修改 `infra/in-memory-db.ts`、`config/env.ts` | T2, T3 | 实现全部写/查用例、外部 `tx` 协作、懒核销、`applyCreditInflowInTx` 与 `CreditEventHooks` |
| **T5：三大后台守护任务** | `apps/api/src/modules/credit` (FR-07, P1-5) | 新增 `credit-maintenance.jobs.ts` | T4 | `HoldExpirySweepJob`（`releasedSum > 0` 守卫）、`BucketExpirySweepJob`、`CreditReconciliationJob` 租户隔离执行与自愈闭环 |
| **T6：双端隔离路由与 Composition Root 装配** | `apps/api` (FR-08, FR-09, BR-10) | 新增 `merchant-credit.routes.ts`、`admin-credit.routes.ts`；修改 `app.ts` | T4, T5 | 挂载 `/api/v1/merchant/credits/*`、`/api/v1/admin/credits/*` 与 `app.creditCenter`，权限与审计全覆盖 |
| **T7：真库高并发 + 红队集成测试与全仓门禁** | 全仓验证 (AC-01 ~ AC-07, NFR-01 ~ NFR-05) | 新增 `apps/api/src/modules/credit/credit.integration.test.ts`（含 AC-01~AC-07 及乱序 `syncAvailable`、冷启动并发充值、`REVOKE_REMAINING` 部分回收、连续部分回冲、`actualPoints=0` 红队用例） | T6 | 全部验收与红队用例通过，且 `pnpm build && pnpm typecheck && pnpm test && pnpm check:constraints` 全绿 |
