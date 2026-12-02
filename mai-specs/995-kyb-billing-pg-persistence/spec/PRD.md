# PRD：独立积分中心（Credit Center）

> 状态：draft | 负责人：汪小帅 | Profile：standard | 模板：[PRD.tmpl.md](../../_templates/PRD.tmpl.md) | 有效需求来源：[BRIEF.md](../BRIEF.md) + 2026-12-02 架构升维深度对齐结论（已同步至 [saas-architecture-diagram.html](../../../docs/product/saas-architecture-diagram.html)）

[返回需求简报](../BRIEF.md)

---

## 1. 背景与目标（Why）

- **背景/痛点**：
  1. 原 `995` 规划将算力积分账本、订阅套餐生命周期、计价倍率配置与独立通讯现金钱包 4 个不同性质的领域混装在一起，导致积分底层与上层套餐编码（如 `TRIAL_99` / `STARTER` / `PACK_100`）紧耦合；未来新增营销赠分、拉新返点、故障赔付、多门店成本归因等场景时均需侵入修改账本内核；
  2. 既有 [redis-lua-hold.adapter.ts](file:///d:/dev/lingshu-ai/packages/billing/src/adapters/redis-lua-hold.adapter.ts) 与 [billing.ts](file:///d:/dev/lingshu-ai/packages/db/src/schema/billing.ts) 存在四大生产级资损与稳定性隐患：
     - **幽灵冻结（余额永久流失）**：Redis `holdKey` 带 TTL 自动过期后，若 Worker 崩溃未调 `commit`/`release`，被扣减的 `avail` 额度永远无法退回；
     - **缓存冷启动归零与漂移**：Redis 仅存平铺 `avail` 整数，无法感知积分桶到点过期，且 Redis 重启/驱逐缺失时按 `0` 处理会大面积误拒正常租户；
     - **缺乏跨桶分摊溯源**：`credit_ledger.bucketId` 为单值，一次消费跨多桶扣减时无法记录 1:N 分摊明细，导致消费故障无法精准退回原桶、订单退款难以安全回收，也无法按单桶折算单价核算真实递延收入与毛利；
     - **透支还债与到期核销闭环缺失**：允许应急透支 `-50` 点，但缺少负债落库与入账自动还债规则，也缺少桶到期的账本核销（`EXPIRE`）与 PG↔Redis 对账自愈机制。

- **目标**：
  参照 [994 独立支付与订单中心](../../994-payment-order-center/spec/PRD.md) 的架构标准，将 `995` 收敛并建设为**彻底业务无关、高内聚、高度可扩展、生产级防资损闭环**的平台级 **独立积分中心（Credit Center）**：
  1. **五表复式账本（PG 唯一事实源）**：沉淀 `credit_accounts`（账户汇总与行锁锚点）、`credit_buckets`（属性驱动多优先级桶）、`credit_holds`（持久化在途冻结单）、`credit_ledger`（复式流水主表）、`credit_ledger_allocations`（1:N 跨桶分摊明细表），全 `BIGINT` 整数、`FORCE RLS`、无物理外键、全中文注释；
  2. **业务无关与属性驱动扩展**：不耦合任何上层套餐或营销枚举，通过来源归因 `(sourceDomain, sourceType, sourceRefId)`、组织归因 `(storeId, actorId)` 与桶属性 `(bucketCategory, priority, expiresAt, refundable, unitValueMicros)` 支撑未来一切发分、扣分、回收与毛利核算场景；
  3. **双层并发防穿仓与自愈闭环**：PG 持久化 + Redis Lua 热闸门（缺失自动加锁从 PG 回填，消灭冷启动归零），配合超时 Hold 回收、过期桶核销、PG↔Redis 对账自愈三大守护任务，彻底根治幽灵冻结与缓存漂移；
  4. **双向可逆与财务闭环**：支持外部 PG 事务 `tx` 协作（无缝对接 `994` 支付履约与退款回调）、透支欠款入账自动先还债、消费回冲优先退原桶（原桶已过期统一退入短有效期补偿桶）、来源批次两种模式精准回收与管理端防穿仓调账。

---

## 2. 用户与场景（Who / When）

| 用户故事 ID | 目标用户 | 触发场景 | 用户故事：作为…我希望…以便… | 关联需求 |
|---|---|---|---|---|
| US-01 | 上层商业化与营销业务域（订阅履约、加油包、营销活动、拉新/赔付） | 支付成功发放积分、营销赠分或订单退款回收积分 | 作为上层业务域，我希望在自有 PG 事务 `tx` 内调用积分中心发放属性化积分桶（或按来源批次安全回收），并获得 `afterCommit` 钩子刷新缓存，以便零侵入扩展新业务且保证事务原子一致。 | FR-01, FR-02, FR-06 |
| US-02 | AI Runtime / LLM 网关 / 工具执行引擎 | 高并发 AI 任务执行前预冻结、执行后按实耗结算、失败释放或故障回冲 | 作为算力消费方，我希望通过高并发防穿仓预冻结（Hold）锁定预算，完成后按真实消耗精确跨桶结算（Commit）并退还差额，失败释放（Release），平台故障时按原分摊精准退分（Refund），以便防穿仓且毛利可核算。 | FR-03, FR-04, FR-05, FR-10 |
| US-03 | 商家企业主理人（`tenant_owner`）/ 店长（`store_manager`） | 日常查看余额、临期预警与账单对账 | 作为商家主理人或店长，我希望查看本企业可用积分、在途冻结、透支负债、即将过期积分汇总、各分桶余额明细以及复式流水与跨桶分摊详情，以便清晰掌握算力消耗与及时补充。 | FR-08 |
| US-04 | 平台后台定时调度器 | 定时回收超时冻结、核销到期桶与巡检账本一致性 | 作为系统守护任务，我希望定期回收超时未结算的 Hold、核销已过期仍有余量的积分桶，并巡检 PG 账本恒等式与 Redis 缓存一致性，以便长期运行零漂移、零幽灵冻结。 | FR-07 |
| US-05 | 跨模块只读消费方（退款前置校验、经营驾驶舱、风控） | 只读查询租户余额或某来源批次的已用/剩余点数 | 作为其他业务域，我希望通过标准化只读 `CreditQueryPort` 查询租户余额、分桶及指定 `(sourceDomain, sourceRefId)` 批次消耗情况，严禁直连积分表。 | FR-08 |
| US-06 | 平台运营与财务管理员（`platform_admin`） | 客诉人工调账、风控冻结账户或排查账本偏差 | 作为平台管理员，我希望跨租户检索积分账户、分桶、流水与在途 Hold，执行防穿仓人工调账、风控冻结/解冻账户，并能单租户触发对账校验与 Redis 缓存重建，全程审计留痕。 | FR-09 |

---

## 3. 总体业务流程

### BF-01：属性驱动积分发放、自动还透支债与来源批次回收流程

**参与者与起止**：上层业务域（如订阅/加油包履约、营销赠分）在自有事务或独立调用中发起 `grantCredits` → 校验幂等键 → 锁定租户 `credit_accounts` 行 → 若存在 `overdraftPoints > 0` 自动优先还债（写 `OVERDRAFT_REPAY`）→ 剩余点数按属性创建 `credit_buckets` 与 `credit_ledger(GRANT)` + `credit_ledger_allocations` → `afterCommit` 同步 Redis；逆向退款时通过 `revokeBySource` 按 `STRICT_FULL` 或 `REVOKE_REMAINING` 模式回收对应桶。

```mermaid
flowchart LR
    A[上层业务发起 grantCredits] --> B[校验 idempotencyKey 与账户懒初始化]
    B --> C[RLS 事务内锁定 credit_accounts 行 FOR UPDATE]
    C --> D{overdraftPoints > 0?}
    D -->|是| E[优先冲抵透支负债并写 OVERDRAFT_REPAY 流水]
    D -->|否| F[净入账点数 = 本次发放点数]
    E --> G{仍有剩余点数?}
    F --> H[按属性建 credit_buckets + 写 GRANT 流水与分摊明细]
    G -->|是| H
    G -->|否| I[更新账户快照与版本号]
    H --> I
    I --> J[afterCommit 同步刷新 Redis 可用余额]
```

**流程说明**：
- `grantCredits` 与 `revokeBySource` 均支持接收可选外部 PG 事务 `tx`（与 `994` 的 `OrderFulfillmentHandler.onOrderPaid(tx, order)` / `onOrderRefunded(tx, order, refund)` 完美融在同一事务中），并返回 `afterCommit` 回调供事务提交后同步 Redis；
- 逆向回收 `revokeBySource` 根据 `(sourceDomain, sourceRefId)` 锁定对应桶：`STRICT_FULL` 模式要求对应批次桶全额未消耗（`remainingPoints === totalPoints`）否则拒绝；`REVOKE_REMAINING` 模式仅回收当前未过期且剩余的 `remainingPoints`，绝不扣穿其他无关桶。关联 FR-01、FR-02、FR-06、BR-01、BR-05、BR-07。

### BF-02：高并发双层预冻结（Hold）、跨桶分摊结算（Commit）与消费回冲（Refund）

**参与者与起止**：AI Runtime / 业务引擎发起 `holdCredits` → Redis Lua 原子闸门校验（key 缺失时加租户短锁从 PG 回填）→ 短事务持久化 `credit_holds(HELD)` 并累增 `heldPoints` → 任务结束后按真实消耗调 `commitHold`（账户行锁 + `PRIORITY_THEN_FEFO` 跨桶扣减 + 1:N 分摊 + 精确收入汇总）→ `afterCommit` 同步 Redis；失败调 `releaseHold`；事后平台故障调 `refundConsumption` 精准退回原桶或 7 天补偿桶。

```mermaid
flowchart LR
    A[消费方调用 holdCredits] --> B{Redis avail key 存在?}
    B -->|否 冷启动| C[租户短锁从 PG 计算净可用额并回填 Redis]
    B -->|是| D[Redis Lua 原子校验并扣减预估额]
    C --> D
    D -->|余额不足| X[返回 402 INSUFFICIENT_CREDITS]
    D -->|通过| E[短事务写 credit_holds HELD + 增 heldPoints]
    E -->|任务失败/取消| F[releaseHold: 置 RELEASED + 减 heldPoints + 释放 Redis]
    E -->|任务完成| G[commitHold: 账户行锁 FOR UPDATE]
    G --> H[PRIORITY_THEN_FEFO 跨桶扣减 + 写 CONSUME 与 1:N 分摊]
    H --> I{实耗超可用桶余额?}
    I -->|是| J[扣尽可用桶 + 差额记 overdraftPoints + HIGH 告警]
    I -->|否| K[更新 credit_holds COMMITTED + 同步账户快照]
    J --> K
    K --> L[afterCommit 同步 Redis 余额 + 触发低余额预警钩子]
```

**流程说明**：
- **彻底消灭冷启动归零与幽灵冻结**：Redis 缺失时主动回填 PG 真相，绝不把缺失当 `0`；每笔 Hold 均持久化于 `credit_holds`，即使 Worker 宕机也可由后台 `HoldExpirySweepJob` 定时回收；
- **精确毛利与精准回冲**：`commitHold` / `consumeDirect` 通过 `credit_ledger_allocations` 记录每个被扣桶的 `deltaPoints` 与 `unitValueMicros`，自动汇总该笔消耗的真实递延收入 `revenueCnyMicros`；发生 `refundConsumption` 时按原分摊明细逐桶退回，原桶已过期则统一退入短有效期补偿桶（默认 7 天）。关联 FR-03、FR-04、FR-05、FR-10、BR-02、BR-03、BR-04、BR-06。

### BF-03：后台守护自愈任务与管理端运维控制面

**参与者与起止**：定时调度器（或管理端应急触发）运行三大守护任务（`HoldExpirySweepJob`、`BucketExpirySweepJob`、`CreditReconciliationJob`）；平台管理员通过管理端控制面执行跨租户检索、防穿仓人工调账、账户风控冻结/解冻、单租户对账校验与 Redis 缓存重建，全程写 `audit_logs`。

```mermaid
flowchart LR
    A[定时调度 / 管理端应急触发] --> B[HoldExpirySweepJob: 扫超时 HELD 置 EXPIRED 并释放余额]
    A --> C[BucketExpirySweepJob: 扫到期 ACTIVE 桶归零写 EXPIRE 流水]
    A --> D[CreditReconciliationJob: 核验 PG 恒等式与 PG/Redis 差值]
    D -->|发现漂移| E[写 HIGH 告警并按 PG 重建 Redis avail]
    F[平台管理员] --> G[手动调账 / 账户冻结解冻 / 跨租户检索]
    G --> H[校验扣除在途 Hold 防穿仓 + 写 audit_logs]
```

**流程说明**：所有后台任务按租户分批串行加锁执行，单租户异常隔离不阻塞其他租户；任何时刻均可通过 `reconcileAccount(tenantId)` 核验账本恒等式并以 PG 为准无损重建 Redis 缓存。关联 FR-07、FR-09、BR-08、BR-09、BR-10、NFR-01、NFR-03。

---

## 4. 功能需求（What）

### 4.1 新增需求

| 需求编号 | 触发条件 | 输入 | 预期行为 | 输出/结果 | 关联需求编号 |
|---|---|---|---|---|---|
| FR-01 | 租户首次发生积分写入或查询时自动初始化账户，并落地五表复式账本模型 | `TenantContext` / `tenantId` | ① 落地五张核心表：`credit_accounts`、`credit_buckets`、`credit_holds`、`credit_ledger`、`credit_ledger_allocations`，全部采用 `BIGINT` 整数、`FORCE RLS`、无物理外键、全中文注释；② 首次写操作自动幂等初始化租户 `credit_accounts`（`status=ACTIVE`, 余额/冻结/透支均为 `0`）；只读查询若账户尚未创建返回零值视图不强制写库 | 租户级高内聚、可强行锁串行化的 PG 复式账本底座 | BR-01, BR-09, NFR-02 |
| FR-02 | 上层业务域调用 `CreditService.grantCredits` 发放积分（支持可选外部事务 `tx`） | `TenantContext`、`points`（`> 0` 整数）、`bucketCategory`、`priority`（正整数）、`expiresAt`（可空）、`refundable`（默认 `true`）、`unitValueMicros`（`>= 0` 整数）、`sourceDomain`、`sourceType`、`sourceRefId`、`idempotencyKey`、可选 `storeId`/`actorId`/`meta`/`tx` | ① 校验同租户 `idempotencyKey` 幂等（参数一致返回原结果，冲突报错）；② 账户行锁内，若 `overdraftPoints > 0`，先自动冲抵透支负债（`repay = min(points, overdraftPoints)`，减 `overdraftPoints` 并以派生幂等键 `${idempotencyKey}:repay` 写 `OVERDRAFT_REPAY` 流水，`deltaPoints = +repay`）；③ 剩余 `netPoints = points - repay > 0` 时，按属性创建 `credit_buckets(ACTIVE)`（记录本桶入账 `totalPoints`）、累加 `totalRemainingPoints`、以派生幂等键 `${idempotencyKey}:grant` 写 `credit_ledger(GRANT, deltaPoints = +netPoints)` 与 `credit_ledger_allocations`；④ 返回结果（含 `repaidOverdraftPoints` / `grantedBucketPoints`）与 `afterCommit` 钩子同步刷新 Redis 可用余额 | 彻底业务无关的积分入账，自动还清透支负债、幂等键零冲突且保证 PG↔Redis 一致 | BR-01, BR-05, BR-09, NFR-01 |
| FR-03 | 消费方调用 `CreditService.holdCredits` 预冻结积分，或失败时调用 `releaseHold` 释放 | `holdCredits`：`TenantContext`、`estimatedPoints`（`> 0`）、`meterKey`、`idempotencyKey`、可选 `holdId`/`ttlSeconds`（默认 900，上限 86400）/`allowOverdraft`/`overdraftLimitPoints`（默认 50）/`storeId`/`actorId`/`bizRefId`/`meta`；`releaseHold`：`TenantContext`、`holdId`、`reason` | ① `holdCredits`：校验幂等键与账户非 `FROZEN`（BR-08）、校验单次 Hold 额与单租户并发在途 Hold 数量上限（防异常循环刷爆）；② Redis Lua 热闸门校验并预扣：若 `avail` key 缺失，先获取租户短分布式锁从 PG 计算**带符号真实净可用额** `Σ(未过期 ACTIVE 桶 remainingPoints) - Σ(HELD estimatedPoints) - overdraftPoints`（允许为负，严禁 `MAX(0)` 截断）回填并设置兜底 TTL（默认 1~6 小时）后再执行 Lua；③ 短事务锁定 `credit_accounts`，二次校验状态与额度，写入 `credit_holds(HELD)` 并增加 `heldPoints`（若 PG 校验失败则立即回补 Redis）；④ `releaseHold`：幂等将 `HELD` 置为 `RELEASED`、扣减 `heldPoints` 并在 `afterCommit` 释放 Redis 额度（对已 `COMMITTED`/`RELEASED`/`EXPIRED` 状态安全幂等返回） | 高并发防穿仓、零冷启动归零、零透支穿仓、零幽灵冻结的两阶段预冻结机制 | BR-02, BR-08, BR-09, NFR-01, NFR-04 |
| FR-04 | 消费方调用 `CreditService.commitHold` 结算预冻结，或调用 `consumeDirect` 一步直扣 | `commitHold`：`TenantContext`、`holdId`、`actualPoints`（`>= 0`）、`costCnyMicros`、可选 `meterKey`/`meta`；`consumeDirect`：`TenantContext`、`points`（`> 0`）、`meterKey`、`idempotencyKey`、`costCnyMicros`、可选 `allowOverdraft`/`overdraftLimitPoints`/`storeId`/`actorId`/`bizRefId`/`meta` | ① `commitHold`：允许在账户 `FROZEN` 态完成在途结算（BR-08）；幂等校验：已 `COMMITTED` 返回原结果；已 `RELEASED` 拒绝并返回 `409 HOLD_ALREADY_RELEASED`；已 `EXPIRED` 进入**迟到结算（Late Commit）**（不再重复扣减 `heldPoints`，置 `COMMITTED` 并标 `lateCommitted=true` + 打 `WARN` 告警）；正常 `HELD` 则释放 `heldPoints` 并置 `COMMITTED`；② 账户行锁内（可顺手懒核销已到期桶）按 `PRIORITY_THEN_FEFO` 跨桶扣减 `actualPoints`，写 `credit_ledger(CONSUME)`（记录 `overdraftDelta`）+ `credit_ledger_allocations`（按纯整数公式汇总 `revenueCnyMicros`）；若实耗超可用桶余额，先扣尽可用桶，差额记入 `overdraftPoints` 并打 `HIGH` 告警（不丢账，BR-04）；③ `consumeDirect`：校验账户非 `FROZEN` 与幂等键，账户行锁内一步执行跨桶扣减（余额不足且不允许透支则返回 `402 INSUFFICIENT_CREDITS`）；④ 两者均在 `afterCommit` 同步刷新 Redis 并触发低余额预警钩子（FR-10） | 精确跨桶扣减、单笔真实毛利核算、长尾迟到结算与实耗超预估零丢账 | BR-03, BR-04, BR-05, BR-08, BR-09, NFR-01 |
| FR-05 | 消费方或运营系统调用 `CreditService.refundConsumption` 对历史 `CONSUME` 流水执行全额或部分回冲 | `TenantContext`、`originalLedgerId`、`refundPoints`（`> 0`，不传默认全额剩余可退点数）、`reason`、`idempotencyKey`、可选 `compensationTtlDays`（默认 `7`）/`meta` | ① 校验幂等键与原流水属于本租户且 `entryType === 'CONSUME'`；② 账户行锁内校验累计回冲点数不得超过原消耗 `abs(deltaPoints)`（超额返回 `409 REFUND_EXCEEDS_CONSUMED`）；③ 优先按原流水 `credit_ledger_allocations` 的扣桶明细退回：原桶仍未过期且非 `REVOKED` 时直接加回原桶（`DEPLETED` 恢复 `ACTIVE`）；原桶已过期或已 `REVOKED` 的部分统一归集退入新建的短有效期补偿桶（`bucketCategory=COMPENSATION`, `priority=1`, 有效期 `now + compensationTtlDays`, `refundable=false`）；④ 若原消耗含透支额（`overdraftDelta > 0`），对应透支回冲部分先优先冲减账户当前 `overdraftPoints`，余量（说明历史透支已由后续充值还清）一并退入该 7 天补偿桶；⑤ 写 `credit_ledger(REFUND, relatedLedgerId=originalLedgerId)` 与分摊明细，`afterCommit` 同步 Redis | 消费故障精准退分，完整覆盖原桶、过期桶与历史透支场景 | BR-06, BR-09, NFR-01 |
| FR-06 | 上层业务域（如 `994` 订单退款回调）调用 `CreditService.revokeBySource` 回收指定来源发放的积分批次（支持可选外部 `tx`） | `TenantContext`、`sourceDomain`、`sourceRefId`、`mode`（`'STRICT_FULL'` \| `'REVOKE_REMAINING'`）、`reason`、`idempotencyKey`、可选 `tx`/`meta` | ① 校验幂等键；② 账户行锁内定位匹配 `(sourceDomain, sourceRefId)` 的历史发放记录（含 `OVERDRAFT_REPAY` 还债流水与非 `REVOKED` 桶）；③ 校验可回收性：`STRICT_FULL` 模式要求该来源批次**既未用于还透支债也未消耗**（`repaidOverdraftPoints === 0 && ΣremainingPoints === ΣtotalPoints`）且扣除后净可用额（扣除 `heldPoints`）不穿仓，否则返回 `409 BUCKET_ALREADY_CONSUMED` / `409 INSUFFICIENT_AVAILABLE_FOR_REVOKE`；`REVOKE_REMAINING` 模式仅回收当前未过期且不超过净可用额的剩余部分，绝不扣穿其他无关桶，并在结果中显式返回 `revokedPoints` 与 `unrecoverablePoints`（已消耗 + 已还债 + 因在途冻结暂不可回收部分）；④ 对目标桶扣减本次回收点数：剩余点数归零时置 `REVOKED`，部分回收时保持 `ACTIVE` 仅扣减 `remainingPoints`（维持会计恒等式）；扣减 `totalRemainingPoints`、写 `credit_ledger(REVOKE)`（0 点回收亦留痕保幂等）与分摊明细，返回 `afterCommit` 同步 Redis | 安全承接订单退款与违规收回，杜绝还债退款错配、误扣其他桶与恒等式破裂 | BR-07, BR-09, NFR-01 |
| FR-07 | 后台定时调度器（或管理端/测试显式触发）运行三大守护与自愈任务 | 批量大小 `batchSize`、可选指定 `tenantId` | ① `HoldExpirySweepJob`：扫描 `status = 'HELD' AND expiresAt < now` 的超时冻结单，逐租户加账户行锁置 `EXPIRED`、释放 `heldPoints` 并刷新 Redis；② `BucketExpirySweepJob`：扫描 `status = 'ACTIVE' AND expiresAt <= now AND remainingPoints > 0` 的到期桶，逐租户加账户行锁归零剩余点数、置 `EXPIRED`、写 `credit_ledger(EXPIRE)` 与分摊明细并刷新 Redis；③ `CreditReconciliationJob`：按租户先执行到期桶懒核销，再核验会计恒等式（`totalRemainingPoints === Σ(ACTIVE 桶 remainingPoints)`、`heldPoints === Σ(HELD estimatedPoints)`、`totalRemainingPoints - overdraftPoints === Σ(历史流水 deltaPoints)`）以及 PG 带符号净可用额与 Redis `avail` 差值，发现偏差输出 `HIGH` 告警并按 PG 真相自动重建 Redis 缓存 | 彻底消灭幽灵冻结、过期桶黑洞、恒等式误报与 PG↔Redis 长期漂移 | BR-02, BR-09, NFR-01, NFR-03 |
| FR-08 | 跨模块只读 `CreditQueryPort` 与商家端只读查询 API（`/api/v1/merchant/credits/*`） | `TenantContext`、分页与筛选参数（`bucketCategory`/`status`/`entryType`/`meterKey`/`storeId`/`sourceDomain`/`sourceRefId`/时间范围） | ① 提供跨模块只读 `CreditQueryPort`：`getAccountSummary`（实时剔除已过期但未核销桶）、`listBuckets`、`listLedgerEntries`（含分摊明细）、`getSourceBatchUsage(tenantId, sourceDomain, sourceRefId)`（返回 `grantedPoints / repaidOverdraftPoints / consumedPoints / remainingPoints` 供订单退款前置校验）；② 提供商家端只读接口：`GET /credits/summary`（返回实时可用总额、净可用额、在途冻结、透支负债、未来 7 天即将过期汇总与账户状态）、`GET /credits/buckets`、`GET /credits/ledger`（含 1:N 分摊明细）；③ 校验 `billing.view`（`tenant_owner` + `store_manager`），强制 RLS 隔离 | 为商家对账、AI 总管家展示与订单退款前置校验提供精准只读视图 | BR-09, BR-10, NFR-02 |
| FR-09 | 平台管理端积分运维控制面 API（`/api/v1/admin/credits/*`） | 跨租户筛选参数；调账：`tenantId`/`deltaPoints`（非零）/`reason`/`idempotencyKey`/正向时桶属性；冻结解冻：`tenantId`/`status`/`reason`；对账重建：`tenantId`；应急扫表触发 | ① 列表与详情检索校验 `admin.overview.read` 或 `admin.billing.adjust`（支持查账户、桶、流水、在途 Hold）；② `POST /credits/adjust`（校验 `admin.billing.adjust`）：正向调账复用发放机制（自动先还透支债再建桶），负向调账须在账户行锁内校验扣除在途 `heldPoints` 后的净可用额（不足返回 `409 INSUFFICIENT_BALANCE_FOR_ADJUST`），按 `PRIORITY_THEN_FEFO` 扣桶并写 `ADJUST` 流水与分摊明细；③ `PATCH /credits/accounts/:tenantId/status` 切换 `ACTIVE`/`FROZEN`（BR-08）；④ `POST /credits/accounts/:tenantId/reconcile` 执行单租户恒等式校验与 Redis 缓存强制重建；⑤ 所有管理端写操作强制写 `audit_logs` | 完备的平台财务调账、风控冻结与线上自愈控制面 | BR-05, BR-08, BR-09, BR-10, NFR-03 |
| FR-10 | 积分余额变动后触发低余额预警领域事件钩子（`CreditEventHooks`） | 可选注册的 `onLowBalance(event)` 监听器与可配置阈值（如净可用额跌破阈值或进入透支） | 在 `commitHold`、`consumeDirect`、`BucketExpirySweepJob` 导致净可用额跌破阈值（或首次进入透支）时，于 `afterCommit` 异步调用已注册的 `onLowBalance` 钩子；钩子异常须捕获记日志，严禁影响主扣费或核销流程 | 为后续续费提醒、企微/站内信低余额通知提供零耦合扩展点 | BR-09 |

### 4.2 变更需求

| 需求编号 | 触发条件 | 输入 | 预期行为 | 输出/结果 | 关联需求编号 |
|---|---|---|---|---|---|
| CHG-01 | `packages/shared` 领域枚举/权限与 `packages/db` Schema 演进 | 枚举定义、权限常量、Drizzle Schema 与迁移脚本 | 原行为：`packages/db/src/schema/billing.ts` 仅含旧版 `credit_buckets` 与单桶 `credit_ledger`，无 `credit_accounts`/`credit_holds`/`credit_ledger_allocations`，权限缺 `admin.billing.adjust` → 本次行为：在 `packages/shared` 定义完整的积分中心枚举并新增 `admin.billing.adjust`；**从 `billing.ts` 移除旧版 `creditBuckets`/`creditLedger` 定义**，在 `packages/db/src/schema/credit.ts` 独立沉淀五表 Schema 与 `FORCE RLS` 迁移脚本（零历史兼容一步到位，避免同名表冲突） | 全仓积分中心契约 SSOT 统一，物理边界清晰无冲突 | FR-01 ~ FR-09, BR-10, NFR-02 |
| CHG-02 | 升级 `packages/billing` 既有积分引擎与 Redis Lua 适配器 | `RedisLuaCreditHoldAdapter`、`planBucketDeductions`、`BillingService` | 原行为：Redis 仅存平铺 `avail` 且 `holdKey` 超时后余额永不退回，缺失按 `0` 处理；`BillingLedgerPort` 仅支持单桶写流水 → 本次行为：重构为独立的积分中心领域引擎（支持 `PRIORITY_THEN_FEFO` 策略、冷启动自动回填、双层 Hold 状态机、1:N 分摊明细、精确收入计算、透支还债与精准回冲），移除旧版有漏洞的单层 Hold 实现 | 彻底消除既有代码中的幽灵冻结与冷启动归零风险 | FR-02 ~ FR-07, NFR-01 |

---

## 5. UI 视觉与交互（按需）

本 Feature 为纯后端通用平台资产底座（独立积分中心），不涉及前端页面改动。商家端积分资产展示与管理端积分运维工作台将在后续前端 Feature 中直接消费本模块提供的 `/api/v1/merchant/credits/*` 与 `/api/v1/admin/credits/*` 契约。

---

## 6. 业务规则与约束（Rules）

| 规则 ID | 业务规则、状态流转、权限或数据约束 | 关联需求 |
|---|---|---|
| BR-01 | **彻底业务无关与属性驱动**：积分中心内核严禁硬编码具体套餐名（如 `TRIAL_99`/`STARTER`）或营销活动名；所有发放通过 `(sourceDomain, sourceType, sourceRefId)` 归因与桶属性 `(bucketCategory, priority, expiresAt, refundable, unitValueMicros)` 驱动。 | FR-01, FR-02, FR-06 |
| BR-02 | **双层预冻结防穿仓与冷启动自愈**：Redis Lua 充当高并发热闸门，PG `credit_holds` 与 `credit_accounts.heldPoints` 为持久化事实源；Redis `avail` key 缺失时必须加租户分布式锁从 PG 计算**带符号真实净可用额** `Σ(未过期 ACTIVE 桶) - Σ(HELD) - overdraftPoints`（允许为负，严禁 `MAX(0)` 截断）回填并设置兜底 TTL（默认 1~6 小时）；单租户配置并发在途 Hold 数量上限（默认 100）与单笔 Hold 上限防死循环刷爆。 | FR-03, FR-07 |
| BR-03 | **跨桶扣减策略（`PRIORITY_THEN_FEFO`）、1:N 分摊与整数毛利精度**：扣减严格过滤 `status = 'ACTIVE' AND remainingPoints > 0 AND (expiresAt IS NULL OR expiresAt > now)` 的有效桶，按 `priority ASC → expiresAt ASC（NULL 排最后）→ createdAt ASC` 排序扣减；每笔扣减/入账/退分/回收/过期均写 1:N `credit_ledger_allocations`；`unitValueMicros` 为 `BIGINT >= 0` 整数（上游按 `Math.round(实付微元 / 发放点数)` 传入），分摊收入按 `Math.abs(deltaPoints) * unitValueMicros` 纯整数汇总 `revenueCnyMicros`（零浮点）。 | FR-04, FR-05, FR-06 |
| BR-04 | **两阶段结算实耗超预估与迟到结算不丢账原则**：① `commitHold` 时若 `actualPoints > estimatedPoints` 且账户可用桶不足，先扣尽可用桶，差额记入 `overdraftPoints` 并打 `HIGH` 告警；② 对已 `RELEASED` 的 Hold 调 `commitHold` 返回 `409 HOLD_ALREADY_RELEASED`；对已 `EXPIRED` 的 Hold 迟到调用 `commitHold`（Late Commit）允许按 `PRIORITY_THEN_FEFO` 补扣（不足入透支 + `HIGH` 告警），置 `COMMITTED`（`lateCommitted=true` + `WARN` 告警），且绝不再重复扣减 `heldPoints`。 | FR-04 |
| BR-05 | **应急透支、自动先还债与派生幂等键**：`holdCredits` / `consumeDirect` 仅在显式传 `allowOverdraft=true` 时允许在 `overdraftLimitPoints`（默认 50 点）内透支；只要 `overdraftPoints > 0`，后续任意正向入账（`grantCredits` 或正向 `adjustCredits`）必须优先冲抵负债并以派生幂等键 `${idempotencyKey}:repay` 写 `OVERDRAFT_REPAY(deltaPoints = +repay)`，余量以 `${idempotencyKey}:grant` 写 `GRANT(deltaPoints = +netBucketPoints)` 并建新桶。 | FR-02, FR-04, FR-09 |
| BR-06 | **消费回冲策略（原桶优先 + 透支抵扣 + 7 天补偿桶）**：`refundConsumption` 累计回冲不得超过原 `CONSUME` 消耗额；① 按原桶分摊明细退回，未过期原桶直接加回原桶，已过期或已 `REVOKED` 原桶统一归集退入短有效期补偿桶（`COMPENSATION`, `priority=1`, 默认 7 天，可配置）；② 若原消耗含透支额（`overdraftDelta > 0`），对应透支回冲部分优先冲减当前 `overdraftPoints`，余量退入该 7 天补偿桶。 | FR-05 |
| BR-07 | **来源批次回收双模式与防还债错配**：`revokeBySource` 显式二选一：`STRICT_FULL`（要求批次既未消耗也未用于还透支债，即 `repaidOverdraftPoints === 0 && ΣremainingPoints === grantedTotalPoints`，否则拒收）或 `REVOKE_REMAINING`（仅回收当前未过期且不超过净可用额的剩余点数，返回 `revokedPoints` 与 `unrecoverablePoints`）；两种模式均严禁扣穿其他无关桶或导致净可用额穿仓。 | FR-06 |
| BR-08 | **账户风控冻结语义（`FROZEN`）**：当 `credit_accounts.status = 'FROZEN'` 时，严禁新发起 `holdCredits` 与 `consumeDirect`（返回 `403 CREDIT_ACCOUNT_FROZEN`），但**放行**在途 `commitHold` / `releaseHold`、`grantCredits`、`refundConsumption`、`revokeBySource`、过期核销与管理端 `adjustCredits`，防止在途任务死锁与财务对账中断。 | FR-03, FR-04, FR-09 |
| BR-09 | **全链路幂等、账户行锁与双口径恒等式**：所有写接口强制携带同租户唯一 `idempotencyKey`（冲突返回 `409 IDEMPOTENCY_CONFLICT`）；所有变更在租户 `credit_accounts FOR UPDATE` 行锁下串行执行，区分双口径：① **会计恒等式（对账口径）**：`totalRemainingPoints === Σ(status = 'ACTIVE' 桶 remainingPoints)`、`heldPoints === Σ(HELD estimatedPoints)` 且 `totalRemainingPoints - overdraftPoints === Σ(历史流水 deltaPoints)`；② **实时可用口径（扣费/查询/Redis 回填）**：始终实时过滤 `expiresAt IS NULL OR expiresAt > now`，且写操作与对账前可顺手懒核销已到点桶；PG 提交后通过 `afterCommit` 同步 Redis。 | FR-01 ~ FR-10 |
| BR-10 | **RBAC 权限矩阵与双端入口隔离**：商家端只读接口（`/api/v1/merchant/credits/*`）校验 `billing.view`（`tenant_owner` + `store_manager`）；管理端检索接口（`/api/v1/admin/credits/*`）校验 `admin.overview.read` 或 `admin.billing.adjust`；管理端调账/冻结解冻/对账重建校验 `admin.billing.adjust`（仅 `platform_admin`）并强制写 `audit_logs`。 | FR-08, FR-09, CHG-01 |

| 非功能 ID | 性能、可靠性、安全或可访问性要求 | 适用条件与验证口径 |
|---|---|---|
| NFR-01 | 高并发 `holdCredits` / `commitHold` / `adjustCredits` / `revokeBySource` 场景下零穿仓、零重复记账、零幽灵冻结 | PG16 + Redis 7 并发竞态集成测试（含 Redis 清空冷启动回填测试） |
| NFR-02 | 五张积分表全部开启 `FORCE RLS`、无物理外键、`BIGINT` 整数、全中文表与字段注释 | `lingshu_app` 跨租户 RLS 隔离真库测试 + `pnpm check:constraints` |
| NFR-03 | 管理端调账、账户冻结/解冻、强制对账重建与异常超扣全量写 `audit_logs` 或 `HIGH` 级结构化告警 | 真库审计记录与 Logger 断言 |
| NFR-04 | 单次 `holdCredits` 热路径在 Redis 命中场景下 P99 < 20ms（不含外部业务 I/O） | 本地基准/集成测试观测 |
| NFR-05 | `pnpm build && pnpm typecheck && pnpm test && pnpm check:constraints` 全绿 | 全仓自动化门禁 |

---

## 7. 范围与边界（Scope）

- **包含**：
  - PG 五表复式积分账本 Schema、RLS 迁移与 Repository（FR-01, CHG-01）；
  - 独立积分中心核心服务 `CreditService`（发放/自动还债、双层预冻结/释放、跨桶分摊结算/一步直扣、消费回冲原桶+补偿桶、来源批次双模式回收、低余额钩子，FR-02 ~ FR-06, FR-10, CHG-02）；
  - 三大后台守护任务（超时 Hold 回收、过期桶核销、PG↔Redis 对账自愈，FR-07）；
  - 跨模块只读 `CreditQueryPort`、商家端只读查询 API（FR-08）与平台管理端运维控制面 API（FR-09）。
- **不包含**：
  - 支付渠道、订单三表与回调验签基础设施（归属 [994 独立支付与订单中心](../../994-payment-order-center/BRIEF.md)）；
  - 企业实名认证（KYB）与 COS 直传底座（归属 [993 企业实名认证与 COS 直传](../../993-kyb-enterprise-verification/BRIEF.md)）；
  - **订阅套餐生命周期（`TRIAL_99` / 升降级补差 / 降级预约）、平台计价倍率（`pricing_rate_cards` 与 `BillingPage.tsx`）与独立通讯现金余额账本（`telecom_ledger`）**：从原 995 拆出，作为消费 `994`（订单中心）与 `995`（积分中心）的独立商业化编排域在后续 Feature 中建设；
  - 商家端与管理端积分前端工作台（已登记至 [991 独立积分中心双端前端工作台](../../991-credit-center-ui/BRIEF.md)）。
- **依赖**：
  - 无强业务上游依赖（本模块为底层资产底座，可完全独立研发、测试与验收）；下游 `994` 履约处理器、商业化订阅域、LLM/Agent Runtime 将直接消费本模块提供的 `CreditService` 与 `CreditQueryPort`。

---

## 8. 研发资源（按需）

| 资源 ID | 类型 | 实际链接/路径或本文位置 | 用途/关联需求 | 确认与核验状态 |
|---|---|---|---|---|
| RES-01 | 整体系统架构图 | [saas-architecture-diagram.html](../../../docs/product/saas-architecture-diagram.html) | 明确 `c_credit` 独立积分中心定位与 `credit_meter` 全链路 | 已更新核验 |
| RES-02 | 既有计费 Schema | [billing.ts](file:///d:/dev/lingshu-ai/packages/db/src/schema/billing.ts) | 参考既有表风格，拆分独立 `credit.ts` 五表 Schema（CHG-01） | 已核验 |
| RES-03 | 既有积分与 Lua 代码 | [redis-lua-hold.adapter.ts](file:///d:/dev/lingshu-ai/packages/billing/src/adapters/redis-lua-hold.adapter.ts) / [buckets.ts](file:///d:/dev/lingshu-ai/packages/billing/src/domain/buckets.ts) | 重构升级为双层防穿仓与冷启动自愈实现（CHG-02） | 已核验 |
| RES-04 | 共享枚举与权限 | [enums.ts](file:///d:/dev/lingshu-ai/packages/shared/src/enums.ts) / [permissions.ts](file:///d:/dev/lingshu-ai/packages/shared/src/permissions.ts) | 新增积分中心枚举与 `admin.billing.adjust` 权限（CHG-01） | 已核验 |

### 业务枚举与预置数据

| 枚举/字段 | 值 | 显示名/含义 | 默认、排序、停用或空值规则 |
|---|---|---|---|
| `CreditAccountStatus` | `ACTIVE` / `FROZEN` | 正常 / 风控冻结 | 默认 `ACTIVE`；`FROZEN` 仅拦截新 `hold`/`consumeDirect` |
| `CreditBucketCategory` | `GIFT` / `SUBSCRIPTION` / `TOPUP` / `COMPENSATION` / `CUSTOM` | 赠分桶 / 订阅月赠桶 / 充值桶 / 故障补偿桶 / 自定义扩展桶 | 业务无关分类标签，具体扣减顺序由 `priority` 决定 |
| `CreditBucketStatus` | `ACTIVE` / `DEPLETED` / `EXPIRED` / `REVOKED` | 可用 / 已耗尽 / 已过期核销 / 已回收 | 建桶默认 `ACTIVE` |
| `CreditHoldStatus` | `HELD` / `COMMITTED` / `RELEASED` / `EXPIRED` | 冻结中 / 已结算 / 已释放 / 已超时回收 | 终态为 `COMMITTED`/`RELEASED`/`EXPIRED`，不可逆转 |
| `CreditLedgerEntryType` | `GRANT` / `CONSUME` / `REFUND` / `REVOKE` / `EXPIRE` / `ADJUST` / `OVERDRAFT_REPAY` | 发放 / 消耗 / 消费回冲 / 来源回收 / 过期核销 / 人工调账 / 透支还债 | 不可修改删除，严格 append-only |
| `RevokeMode` | `STRICT_FULL` / `REVOKE_REMAINING` | 严格全额未用回收 / 仅回收剩余可用额 | 调用 `revokeBySource` 时必填，无隐式默认值 |

---

## 9. 验收标准（Acceptance Criteria）

### AC-01：属性驱动发放、透支自动先还债与外部事务协作
**关联**：FR-01, FR-02, BR-01, BR-05, BR-09
- **Given**：租户 A 账户存在 `overdraftPoints = 30` 透支负债，且有 1 个外部 PG 事务 `tx`。
- **When**：在外部事务 `tx` 内调用 `grantCredits(points=100, priority=2, unitValueMicros=1000, sourceDomain='subscription', sourceRefId='ord_1')` 并提交后执行 `afterCommit`；随后以相同 `idempotencyKey` 重放 1 次。
- **Then**：事务内自动还清 30 点负债（`overdraftPoints=0`，生成 `OVERDRAFT_REPAY` 流水），剩余 70 点建新桶并写 `GRANT` 流水与分摊明细，Redis 余额同步为 `70`；重放请求返回原结果且不重复入账。若外部事务 `tx` 回滚，则 PG 与 Redis 均无脏数据。
- **验证方式**：PG16 + Redis 7 真库集成测试。

### AC-02：双层并发防穿仓预冻结与 Redis 冷启动自愈（含负余额透支防穿仓）
**关联**：FR-03, BR-02, BR-09, NFR-01, NFR-04
- **Given**：① 租户 A 可用余额 `1,000` 点；② 租户 B 桶余额 `0`、已透支 `overdraftPoints = 40`（上限 50）。先清空 Redis 模拟冷启动/驱逐。
- **When**：① 对租户 A 并发发起 15 个 `holdCredits(estimatedPoints=100)`，随后释放其中 2 笔；② 对租户 B 发起 `holdCredits(estimatedPoints=20, allowOverdraft=true, overdraftLimitPoints=50)`。
- **Then**：① 租户 A 自动回填 `1,000`（无误拒），15 并发恰 10 成功、5 返回 `402`（零穿仓），`heldPoints=1,000`，释放 2 笔后 `heldPoints=800` 且 Redis 可用 `200`；② 租户 B 自动回填 `-40`（未截断为 `0`），申请 20 点因 `-40 - 20 < -50` 被准确拒绝并返回 `402 INSUFFICIENT_CREDITS`。
- **验证方式**：PG16 + Redis 7 高并发与 Redis `FLUSHDB` 集成测试。

### AC-03：跨桶优先级/FEFO 分摊结算、实耗超预估与超时迟到结算（Late Commit）
**关联**：FR-04, BR-03, BR-04, BR-05
- **Given**：租户 A 有 3 个桶：桶 1（priority=1, 临期, 余 40, 单价 0）、桶 2（priority=2, 10 天后到期, 余 100, 单价 1,000）、桶 3（priority=3, 永久, 余 200, 单价 1,200）；另有 1 笔 `HELD(100)` 与 1 笔已被扫表回收为 `EXPIRED` 的旧 Hold。
- **When**：① 对 `HELD(100)` 执行 `commitHold(actualPoints=150)`；② 对另一笔 `HELD(190)` 执行 `commitHold(actualPoints=220)`（超余额 30 点）；③ 对已 `EXPIRED` 的旧 Hold 迟到执行 `commitHold(actualPoints=10)`，再对已 `RELEASED` 的 Hold 执行 `commitHold`。
- **Then**：① 跨 3 桶扣 40/100/10，生成 3 条分摊明细，`revenueCnyMicros = 112,000` 微元；② 扣尽桶 3 后差额 30 点记入 `overdraftPoints=30` + `HIGH` 告警；③ `EXPIRED` 迟到结算成功补扣 10 点（记透支至 40）、置 `COMMITTED(lateCommitted=true)` + `WARN` 告警且不重复扣减 `heldPoints`；已 `RELEASED` 结算返回 `409 HOLD_ALREADY_RELEASED`。
- **验证方式**：纯函数单测 + PG16 真库集成测试。

### AC-04：消费故障精准回冲（原桶 + 7 天补偿桶 + 原透支冲减）
**关联**：FR-05, BR-06
- **Given**：租户 A 有一笔 `CONSUME` 流水共扣 130 点：桶 1 扣 40 点（现已过期）、桶 2 扣 60 点（仍有效）、透支 `overdraftDelta = 30`（且当前账户 `overdraftPoints = 20`，说明已有 10 点透支被后续充值还清）。
- **When**：对该流水发起全额 `refundConsumption(130)`；随后再次尝试超额回冲 10 点。
- **Then**：桶 2 恢复 `+60` 点，当前透支负债 `20` 点被冲减归零，原桶过期 `40` 点 + 已还清透支 `10` 点共 `50` 点归集新建 1 个 7 天有效、priority=1 的 `COMPENSATION` 补偿桶，写 `REFUND` 流水与分摊明细，Redis 精准同步；超额回冲返回 `409 REFUND_EXCEEDS_CONSUMED`。
- **验证方式**：PG16 + Redis 7 真库集成测试。

### AC-05：来源批次双模式回收（含自动还债防错配）
**关联**：FR-06, BR-07
- **Given**：① 租户 A 原有 30 点透支债，通过 `sourceRefId='ord_repay_1'` 发放 1,000 点（30 点自动还债，970 点入桶未用）；② 另有一张无关赠分桶 500 点。
- **When**：① 以 `STRICT_FULL` 模式调用 `revokeBySource('ord_repay_1')`；② 以 `REVOKE_REMAINING` 模式调用 `revokeBySource('ord_repay_1')`。
- **Then**：① `STRICT_FULL` 因 `repaidOverdraftPoints = 30 > 0` 返回 `409 BUCKET_ALREADY_CONSUMED` 且零变更；② `REVOKE_REMAINING` 仅回收桶内 970 点并置 `REVOKED`，返回 `revokedPoints=970, unrecoverablePoints=30`，无关赠分桶 500 点完好无损，Redis 精确减 970。
- **验证方式**：PG16 + Redis 7 真库集成测试。

### AC-06：三大守护任务（超时 Hold 回收、过期桶核销、PG↔Redis 对账自愈）
**关联**：FR-07, BR-02, BR-09, NFR-01
- **Given**：租户 A 有 1 笔已超 `expiresAt` 的 `HELD` 冻结单（100 点）、1 个已到期仍余 200 点的 `ACTIVE` 桶，且人为篡改 Redis `avail` 制造 500 点漂移。
- **When**：依次运行 `HoldExpirySweepJob`、`BucketExpirySweepJob`、`CreditReconciliationJob`。
- **Then**：超时 Hold 置 `EXPIRED` 且 `heldPoints` 释放 100；到期桶归零置 `EXPIRED` 并生成 `-200` 的 `EXPIRE` 流水；对账任务检出 500 点漂移、打 `HIGH` 告警并按 PG 恒等式自动将 Redis `avail` 纠偏至精确值。
- **验证方式**：PG16 + Redis 7 真库集成测试。

### AC-07：账户风控冻结语义、管理端防穿仓调账与 RBAC/RLS 隔离
**关联**：FR-08, FR-09, BR-08, BR-10, NFR-02, NFR-03, NFR-05
- **Given**：租户 A 余额 1,000 点，在途 `HELD` 800 点（净可用 200 点）；包含 `tenant_owner`、`store_manager` 与平台管理员 `platform_admin`。
- **When**：① 管理员将账户置 `FROZEN`，验证新 `holdCredits`/`consumeDirect` 与在途 `commitHold`/`grantCredits`；② 管理员解冻后分别发起 `-500` 与 `-100` 负向调账；③ `store_manager` 调商家端查询接口与跨租户 `lingshu_app` 查询；④ 运行全仓四项门禁。
- **Then**：① `FROZEN` 拦截新 `hold`/`consumeDirect`（`403 CREDIT_ACCOUNT_FROZEN`），放行在途 `commitHold` 与 `grantCredits`；② `-500` 返回 `409 INSUFFICIENT_BALANCE_FOR_ADJUST`，`-100` 成功同步 PG/Redis 并写 `audit_logs`；③ `store_manager` 可查本租户余额与流水，RLS 严密拦截跨租户读取；④ `pnpm build && pnpm typecheck && pnpm test && pnpm check:constraints` 全绿。
- **验证方式**：PG16 + Redis 7 集成测试 + RLS 测试 + 全仓门禁。

---

## 待确认事项

无。

---

## 变更记录（维护时）

| 日期 | 变更及依据 | 影响的编号/范围 |
|---|---|---|
| 2026-12-02 | 初版 PRD 创建与架构拆分（拆分支付至 994、KYB 至 993） | 全文 |
| 2026-12-02 | 战略升维与高内聚收敛：将 995 重新定位为彻底业务无关的「独立积分中心（Credit Center）」，确立五表复式账本、双层预冻结与冷启动自愈、跨桶分摊精确毛利、透支自动先还债、原桶/7天补偿桶回冲、来源双模式回收与三大守护自愈任务；原 995 中的订阅套餐、计价倍率与通讯余额拆出为独立下游商业化编排域，并同步更新 `saas-architecture-diagram.html` | 全文 |
| 2026-12-02 | Red Teaming 深度 Review 补全：修正 Redis 冷启动回填带符号净可用额防透支穿仓、补齐还债后退款 `STRICT_FULL` 防错配、消费回冲覆盖原透支抵扣与补偿、区分会计恒等式与实时可用口径、写死 `OVERDRAFT_REPAY`/`GRANT` 派生幂等键、明确 `EXPIRED` Hold 迟到结算（Late Commit）、整数单价精度及旧表迁出 `billing.ts` | FR-02~FR-08, CHG-01, BR-02~BR-09, AC-02~AC-05 |
| 2026-12-02 | 技术方案评审回流微调：移除冗余字段 `grantedTotalPoints`（改以 `credit_ledger` + `credit_buckets` 为唯一真源）、移除 `revokeBySource` 可选 `bucketIds[]`，并明确 `REVOKE_REMAINING` 部分回收桶时保持 `ACTIVE` 仅扣减 `remainingPoints`（归零才置 `REVOKED`）以守恒会计恒等式 | FR-02, FR-06 |
