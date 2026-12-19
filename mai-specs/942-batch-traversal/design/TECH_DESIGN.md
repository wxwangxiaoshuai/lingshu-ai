# 全量批次遍历 技术方案

> Feature：942 | 有效需求来源：[spec/PRD.md](../spec/PRD.md) | Profile：standard | 模板：`mai-specs/_templates/TECH_DESIGN.tmpl.md` | 代码基线：`main` @ `9c824ab` | 状态：草案（按 2026-12-19 方案评审及复评缺口修订）

[返回需求简报](../BRIEF.md)

项目未提供 `mai-specs/FEATURE_LAYOUT.json`，本文按默认路径 `design/TECH_DESIGN.md` 产出。Profile 为 standard，使用标准模板。工作区另有本 Feature 的 BRIEF / PRD 未提交改动；方案对照的是 `9c824ab` 上的现有实现。

本修订关闭评审 P0-1、P0-2 与 P1-1～P1-7，并补上复评指出的中断计数、租户内翻页、微秒核销、结转失锁收口、无 scope 核销与结转入账后的 Redis 时钟、任务级 `expiresAtText` 游标、无参任务编排观察和跨包串行办法。结转失败隔离继续遵守 FR-07：按租户整户回滚，不改成逐桶。P2 项实现阶段再处理，不作为本次方案门槛。

## 需求依据与验收

范围、规则和验收以 [PRD](../spec/PRD.md) 为准：FR-01～FR-07、BR-01～BR-16、NFR-01～NFR-07、AC-01～AC-18、DEC-01～DEC-08、REG-01～REG-06。风险 **L4**。无界面改动。

现有对账集成测试只覆盖指定租户入口；结转真机依赖 `JobScope.now` 快进。全量覆盖、失锁、游标停滞、结转 501 桶和计价目录第 501 条目前没有对应真机用例。各 AC 的数据构造、访问集合观察、注入点和按本次 ID 清理见 §2.5。实现阶段按该表补齐真机用例，不能只看任务是否退出。独立测试计划由编排者决定是否另开，本方案已把验收观察写进设计。

## 1. 方案概述

### 1.1 设计目标和设计原则

一次触发必须把开跑时冻结的本轮名单走完，并写出扫描、成功、失败、未完成。每日对账覆盖开跑时全部积分账户；月赠结转覆盖开跑时 35 天窗口内全部待结转原桶；管理端计价目录读完全部分页。对账按户隔离失败，结转按租户隔离失败。中断后下次从头再扫。指定租户对账入口保持。

原则：

- 遍历工具只取下一批、推进位置、汇总数量。恒等式、漂移修复、结转比例、是否已定价留在原模块。
- 冻结本轮名单只确定边界，不把全部 ID 装进内存。
- 冻结时刻、行上的 `created_at` / `expires_at`、游标绑定值一律保持 PostgreSQL 微秒原文，禁止经 JavaScript `Date` 往返后再写回 SQL。
- 分批读取。`batchSize` 只限制每批数量，任务层夹紧到 1～500。
- 复用现有对账纠偏、结转幂等键、租户事务、`createRedisLock` 的 `autoRenew` / `extend`、平台事务、`listMetersAdmin` 分页。
- 不新增 npm 依赖，不拆维护队列，不改队列并发，不迁移 Hold 回收和过期桶核销。

### 1.2 整体架构

```mermaid
flowchart LR
  subgraph callers [调用方]
    RECON[每日对账]
    CARRY[月赠结转]
    GW[管理端计价目录]
  end
  subgraph sharedPkg [packages/shared]
    WALK[walkFrozenBatches]
  end
  subgraph dbPkg [packages/db]
    ACC[账户游标列举]
    BKT[待结转桶游标列举]
    METER[计价规则分页]
  end
  subgraph jobs [core-domains 守护任务]
    RJ[reconciliationJob]
    CJ[runCreditCarryoverJob]
  end
  RECON --> RJ
  CARRY --> CJ
  RJ --> WALK
  CJ --> WALK
  RJ --> ACC
  CJ --> BKT
  GW --> METER
```

对账和结转走公共遍历。结转列举按桶游标走完，处理按租户聚合。计价目录复用现有分页，不套用后台任务遍历工具。

### 1.3 关键决策与 Review 索引

| 决策 | 推荐及理由 | 代价与备选 | 待判断事项/确认状态 | 详情 |
| ---- | ---------- | ---------- | ------------------- | ---- |
| D1 冻结时钟保持微秒，并定义提交可见 | `clock_timestamp()::text` 作上界。账户纳入条件是列举时已提交可见且 `created_at <= freezeAt`。禁止 `new Date(clock_timestamp())` | 开跑前已开始、冻结后才提交的开户事务，其 `created_at` 取事务 `now()`，可能落入本轮。接受该残余窗口，不改开户默认时钟 | 已决。漏老户主因是毫秒截断，不是该窗口 | §2.1.1 |
| D2 公共遍历放 `@lingshu/shared` | 纯函数、零 I/O，对账和结转都能用；单测不启中间件 | 调用方仍要自己提供取页、比游标、数剩余 | 已决 | §2.1.3 |
| D3 失锁检测：`autoRenew` + 副作用前 `extend()` + 提交后再确认 | Watchdog 看不见 `extendIfMatch` 的 false。每户/每租户处理前续期；PG 提交后、Redis 同步前再确认。本户已提交则仍完成本户 Redis 同步，然后停止后续 | 每户多一次 Redis 往返。不改 `LockHandle` 接口 | 已决 | §2.3.2 |
| D4 对账前先 `findAccount`，缺失则跳过 | `reconcileAccount` 内部 `ensureAndLockAccount` 会把已删账户重新插入 | 指定租户且账户不存在时扫描为 0，不再懒创建 | 已决 | §2.3.2 |
| D5 未完成时任务仍返回统计，队列记成功 | 任务详情展示 `returnvalue`。列举失败、`extend()` 抛错、测试注入中断都在任务层捕获 | 队列成功不等于本轮走完 | 已决 | §2.1.2 |
| D6 账户列举补 `(created_at, tenant_id)` 索引 | 现表只有 `tenant_id` 主键，按 `created_at` 排序会退化 | 多一次迁移 | 已决 | §2.1.1 |
| D7 结转保留 `JobScope` 与租户事务 | 无 scope 用数据库微秒时钟；有 scope 时冻结、窗口、核销、`processedAt`、入账一律用 `scope.now`，并强制 `tenantIds`。失败按租户隔离，返回值保留 `grantedCount` / `skippedCount` / `scannedTenants` | 同一租户跨页桶仍一次处理完该租户窗口内全部 pending 桶，保持现整户事务 | 已决。遵守 FR-07，不改 PRD | §2.3.3 |

减法检查：快照表、跨天断点、队列拆分、Hold/过期桶迁移、管理端新页面，删掉后 AC 仍能满足，全部不做。

## 2. 详细设计方案

### 2.1 核心结构设计

#### 2.1.1 数据结构设计

不新增业务表，不改积分列。

`credit_accounts` 新增检索索引：

```sql
CREATE INDEX IF NOT EXISTS idx_credit_accounts_created_tenant
  ON credit_accounts (created_at, tenant_id);
COMMENT ON INDEX idx_credit_accounts_created_tenant IS '全量对账按开户时间与租户主键稳定翻页';
```

迁移文件：`packages/db/migrations/0046_credit_accounts_created_tenant_idx.sql`。同步改 `packages/db/src/schema/credit.ts`。

微秒时间类型：新增品牌字符串 `PgTimestamptz`，值为 PostgreSQL `timestamptz` 的原文。读取用 `clock_timestamp()::text`、`created_at::text`、`expires_at::text`。绑定用 `${text}::timestamptz`。比较器把同一格式的 UTC 原文做字典序，精度与 SQL 行值比较一致。禁止把这些值收成 JS `Date` 再回写。现有 `pendingFeeClock` 把 `clock_timestamp()` 收成 `Date`，本次新路径不沿用。

冻结边界：

| 任务 | 开跑时读取 | 本轮纳入条件 | 下一轮才纳入 |
| --- | --- | --- | --- |
| 全量对账 | 平台事务 `SELECT clock_timestamp()::text` 得 `freezeAt` | 列举查询时行已提交可见，且 `created_at <= freezeAt` | 冻结后新开事务写入、且 `created_at > freezeAt` 的新户 |
| 月赠结转（无 scope） | 同上得 `freezeAt` | 现有口径，且 `expires_at <= freezeAt` | 开跑后才进入窗口的桶 |
| 月赠结转（有 scope） | `freezeAt` 由 `scope.now` 转成毫秒精度的 `PgTimestamptz`（末三位微秒补 0） | 同上，窗口上下界都从 `scope.now` 计算 | 不适用快进测试以外的生产路径 |
| 指定租户对账 | 不冻结全表 | 仅该 `tenantId`，且账户当前仍存在 | 不适用 |

提交可见：READ COMMITTED 下，冻结读取之后才提交的账户，只要 `created_at <= freezeAt` 且本轮后续页能看见，就纳入本轮。AC-07 用冻结后新开事务构造，该新户 `created_at` 取新事务 `now()`，应大于 `freezeAt`。开跑前已 `BEGIN`、冻结后才插入并提交的开户，可能因事务时钟 `now()` 早于冻结而进入本轮；本次接受该残余窗口，不把 `credit_accounts.created_at` 默认值改成 `clock_timestamp()`。

游标：

- 账户：`(createdAtText, tenantId)`，排序 `created_at ASC, tenant_id ASC`
- 待结转桶：`(expiresAtText, id)`，保持现有 `expires_at ASC, id ASC`

运行中删除的账户或桶不再出现在后续页，也不计入未完成。未完成 = 当前游标之后、仍满足冻结条件的剩余条数。

`JobScope.now` 仍是 JS `Date`，只用于测试快进。生产无参路径不读 `new Date()` 作为冻结上界。

#### 2.1.2 数据流设计

```mermaid
flowchart TD
  A[抢业务锁 autoRenew] -->|失败| S[skipped 扫描 0]
  A -->|成功| B[读取 freezeAt 微秒原文]
  B --> C[按游标取下一批]
  C --> D{本批为空?}
  D -->|是| Z[unfinished 0 completed]
  D -->|否| E{游标是否前进?}
  E -->|否| U[停止 unfinished 大于 0]
  E -->|是| F[逐条或逐租户处理]
  F --> G{extend 仍持锁?}
  G -->|否| U
  G -->|是| H{本条失败?}
  H -->|是| I[失败加 1 继续]
  H -->|否| J[成功或跳过]
  I --> K{还有下一批?}
  J --> K
  K -->|是| C
  K -->|否| Z
  C -->|列举抛错或注入中断| U
```

失败路径：

| 触发 | 已完成项 | 未访问项 | 返回 |
| --- | --- | --- | --- |
| 抢锁失败 | 无 | 不开始 | `skipped: true`，扫描 0，不写未完成 |
| 单户对账失败 | 保持 | 继续后续 | `failed += 1`，本轮不重试 |
| 单租户结转失败 | 该租户本轮事务整户回滚 | 其他租户继续 | `failedCount += 1`，本轮不重试该租户 |
| 失锁 | 已提交项保持；当前户若 PG 已提交则仍完成本户 Redis 同步 | 计入未完成 | `lostLock: true`，`completed: false` |
| 游标停滞 | 保持 | 计入未完成 | `stalled: true`，`completed: false` |
| 列举抛错、`extend()` 抛错或测试注入中断 | 保持 | 按当前游标计入未完成 | `completed: false`，任务仍返回统计 |
| 进程崩溃 | 已提交的纠偏/结转保持 | 无本次返回值 | 下次从名单起点重扫；幂等键防重复入账 |

对账逐户串行。结转列举按桶游标分批，处理按租户串行：本轮首次遇到某租户时，按同一窗口和 `(expiresAtText, id)` 翻页读完该租户全部候选原桶，过滤已处理，在一个租户事务里提交或整户回滚。已处理过的租户后续桶只推进游标。全局取桶和租户内取桶都分批，禁止只取第一批 500。单租户窗口内桶在 501 规模可进入该租户事务；读取过程仍按页推进游标。

对账和结转的冻结边界与游标仅在单轮内有效，采用显式 `until-release` 托管租约。该模式仍按 60 秒 TTL 有条件续期，进程退出或失去续约能力即到期，两个任务在 `finally` 释放。其他托管租约沿用任务总时限。

BullMQ `system_maintenance` 锁 120 秒。Worker 默认按锁时长一半续期，进程存活期间队列锁会续上。本次不改队列配置。业务锁 60 秒必须 `autoRenew: true`，并在副作用前 `extend()`。AC-11 在业务锁层验证，不能用队列锁代替。

#### 2.1.3 接口设计

共享覆盖统计，对账和结转都带上。旧字段保留，避免现有指定租户测试立刻失效。

```ts
export type PgTimestamptz = string & { readonly __brand: 'PgTimestamptz' };

export interface BatchCoverageStats {
  readonly skipped: boolean;
  readonly scanned: number;
  readonly success: number;
  readonly failed: number;
  readonly unfinished: number;
  readonly completed: boolean;
  readonly lostLock: boolean;
  readonly stalled: boolean;
}
```

完成判定：`completed === true` 仅当未跳过、未失锁、未停滞、`unfinished === 0`。跳过时 `completed === false`。

对账返回值在现有 `driftCount` / `anomalyCount` / `failedTenants` 之外增加覆盖字段。`scanned` 与 `scannedTenants` 同义，实现时两者都写，值相等。结转 `scanned` 计本轮访问的原桶数；`failed` 与现有 `failedCount` 同义，计失败租户数。保留 `grantedCount`、`skippedCount`、`scannedTenants`。

`CreditJobRunOptions.batchSize` 改为每批数量，默认 200，上限 500。结转默认每批 500。`clampBatchSize` 把非整数、小于 1 的值收成默认值，大于 500 收成 500。管理端载荷 Schema 不改字段名。

平台列举（均 `*Platform` + `PlatformTx`）：

```ts
listAccountCursorsPlatform(
  tx: PlatformTx,
  input: {
    readonly freezeAt: PgTimestamptz;
    readonly after: { readonly createdAt: PgTimestamptz; readonly tenantId: TenantId } | null;
    readonly limit: number;
  },
): Promise<ReadonlyArray<{ tenantId: TenantId; createdAt: PgTimestamptz }>>;

countAccountCursorsAfterPlatform(
  tx: PlatformTx,
  input: {
    readonly freezeAt: PgTimestamptz;
    readonly after: { readonly createdAt: PgTimestamptz; readonly tenantId: TenantId } | null;
  },
): Promise<number>;

readPlatformNowText(tx: PlatformTx): Promise<PgTimestamptz>;
```

`listExpiredBucketsBySourcePlatform` 的 `expiredAfter` / `expiredBefore` 改为 `PgTimestamptz`，并增加可选 `after: { expiresAt, id } | null`。列举结果额外返回 `expiresAtText`，游标不得使用实体上的 `Date`。同步增加 `countExpiredBucketsBySourceAfterPlatform`。按租户读取窗口内候选桶时复用同一过滤和游标，并强制 `tenantIds: [tenantId]`，翻到空页为止。

核销时钟：

```ts
export type CreditExpireClock = Date | PgTimestamptz;

expireTenantBuckets(
  tenantId: TenantId,
  traceId?: TraceId,
  now?: CreditExpireClock,
): Promise<number>;
findExpiredActiveBuckets(tx: TenantTx, tenantId: TenantId, now: CreditExpireClock): Promise<...>;
```

生产无 scope 结转传入微秒 `freezeAt`，仓储绑定 `${freezeAt}::timestamptz`。有 scope 与其他现有调用方继续传 `Date`。禁止 `new Date(freezeAt)` 后再比较 `expires_at`。

无 scope 核销后，Redis 可用余额和低余额通知不得使用核销当时的墙钟，也不得把 `freezeAt` 收成毫秒 `Date` 再过滤仍为 `ACTIVE` 的桶。核销已按微秒 `freezeAt` 把 `expires_at <= freezeAt` 的桶写成 `EXPIRED`；剩余 `ACTIVE` 桶按核销后状态计入 Redis。有 scope 时核销比较和 Redis 计算继续共用 `scope.now`。`computeSignedNetAvailable` 本身仍吃 `Date`，商家读写和其他 `Date` 调用方不改。

结转入账会再次写 Redis。`grantCredits` 在传入外部事务时只返回 `afterCommit`，快照按入账时钟计算，提交后覆盖核销刚写入的余额。无 scope 结转因此必须把微秒 `freezeAt` 传给 `grantCredits` 的懒核销和 `afterCommit` 快照：懒核销继续按 `${freezeAt}::timestamptz` 比较，快照按入账后仍为 `ACTIVE` 的桶汇总。`processedAt`、订阅快照和新结转桶到期日仍用任务开始时的 `businessNow`。有 scope 时 `grantCredits.now` 继续用 `scope.now`。

删除仅被全量对账使用的 `listAccountTenantIds`。HTTP 测试内存夹具同步改签名，不新增内存中间件。

结转入口保持：

```ts
runCreditCarryoverJob(scope?: { readonly now: Date; readonly tenantIds: readonly TenantId[] })
```

无 scope 时 `jobWindow` 不再用 `new Date()` 做冻结；有 scope 时继续校验有效 `now` 与非空 `tenantIds`。

遍历函数、比较器和任务捕获见 [CODE_DESIGN.md](CODE_DESIGN.md)。

### 2.2 配置变更

无新配置。对账默认每批 200，结转默认每批 500，锁 TTL 仍 60 秒。`batchSize` 缺省走默认值。

### 2.3 分模块详细设计

#### 2.3.1 公共遍历 `walkFrozenBatches`

新增 `packages/shared/src/batch-walk.ts`，从 `packages/shared/src/index.ts` 导出。职责：循环取页、检查游标前进、逐条调用处理函数、在停止时用 `countRemaining` 填未完成。不访问数据库，不加锁，不判断对账或结转。

停滞：本批非空，且本批最后一条的位置没有严格大于上一批结束位置。比较函数由调用方提供。`prev === null` 视为前进。时间比较使用 `PgTimestamptz` 原文，不用 `Date`。

`fetchBatch` / `countRemaining` / `beforeItem` 抛错时，异常交给任务层。遍历函数通过可选 `onCursor` 把当前已确认游标交给任务，便于按该游标计算未完成。

#### 2.3.2 每日对账

文件：`packages/core-domains/src/credit/credit-maintenance.jobs.ts`。接入后若超过 300 行，把冻结遍历抽到同目录 helper。

1. `acquire({ autoRenew: true, ttlMs: 60_000, waitTimeoutMs: 0 })`。失败则返回跳过。
2. 指定 `tenantId`：先 `extend()`；账户不存在则扫描 0、未完成 0；存在则只核对该户。PG 提交后、函数返回前再 `extend()`。
3. 未指定：读微秒 `freezeAt`，走 `walkFrozenBatches`。
4. 每户处理前 `findAccount`；缺失则跳过，不调用 `reconcileAccount`。
5. 每户副作用前 `handle.extend()`；false 则停止后续户。`extend()` 抛错按失锁收成未完成统计。
6. `reconcileAccount` 在账户查询后、租户事务内启动核销前、读完到期桶开始写入前复核执行权。失锁按未完成返回，游标留在上一户。仅纠正缓存时，也在同步前检查执行权。已提交核销仍执行版本保护的 Redis 同步。该函数返回后再 `extend()`；若已失锁，本户 Redis 同步已经完成，随后停止后续户。对账不拆开现有 `reconcileAccount`。指定租户对账遇到普通异常按户失败返回，扫描 1、失败 1、未完成 0，不走全量中断分支。
7. `reconcileAccount` 抛错：记失败，继续下一户。
8. 列举或计数抛错：按当前游标填未完成，返回 `completed: false`。
9. 结束写覆盖统计。`finally` 释放锁。

`listAccountCursorsPlatform` 替换 `listAccountTenantIds`。仓储方法改 `PlatformTx`。`credit.store.ts` 走 `asPlatformPg`。

Hold 回收、过期桶核销仍用原来的首批上限，见 REG-04。

#### 2.3.3 月赠结转

文件：`packages/core-domains/src/subscription/subscription-lifecycle.jobs.ts`。

保持：35 天窗口、排除 `isCarryover`、按租户隔离失败、`carryover:{bucketId}` 幂等、结转比例、`JobScope`、返回值 `grantedCount` / `skippedCount` / `scannedTenants` / `failedCount`。

改变：开跑读取冻结上界；按 `(expiresAtText, id)` 翻页直到耗尽；已结转桶跳过但游标继续前进。锁同样 `autoRenew` + 处理前 `extend()`。返回覆盖统计。

时钟：

- 无 scope：先捕获任务开始时的墙钟 `Date` 作为 `businessNow`，再读 `freezeAt = readPlatformNowText()`。`expiredBefore = freezeAt`；`expiredAfter` 用 SQL `freezeAt::timestamptz - interval '35 days'` 再读回原文。窗口比较、`expireTenantBuckets` 的核销比较、`grantCredits` 的懒核销和入账后 Redis 快照使用同一 `freezeAt`。`processedAt`、订阅快照和新结转桶到期日用 `businessNow`。核销后与入账后的 Redis 都按当时仍为 `ACTIVE` 的桶计算，不取更晚墙钟，也不把 `freezeAt` 收成 `Date`。
- 有 scope：`jobWindow(scope)` 得到 `now` 与 `tenantIds`。`freezeAt` 由 `scope.now` 转成 `PgTimestamptz`。窗口、`expireTenantBuckets(..., scope.now)`、`processedAt`、`grantCredits.now`、Redis 计算一律用 `scope.now`。列举强制带 `tenantIds`。

处理步骤（每个本轮尚未处理的租户）：

1. 处理前 `extend()`。
2. 按 `(expiresAtText, id)` 分批读取该租户窗口内全部候选原桶，直到空页。不把全平台桶装进内存。
3. 一次查出已处理 ID 与 EXPIRE 流水点数，复用现有批量接口。
4. pending 为空则本租户记跳过，不入账。
5. 若 pending 中仍有 `ACTIVE`，先再 `extend()`，再调用 `expireTenantBuckets`。无 scope 时把微秒 `freezeAt` 传入核销比较；有 scope 时传 `scope.now`。该函数按桶幂等。同一租户本轮只调用一次。
6. 开事务前再 `extend()`。失锁则该租户本轮不入账，任务按失锁返回未完成。
7. 开一个租户事务：锁订阅后再次确认执行权，再逐 pending 桶写结转记录、按需 `grantCredits(..., { tx })` 并收集 `afterCommit`。无 scope 时 `grantCredits` 的懒核销和 Redis 快照传入微秒 `freezeAt`；有 scope 时传入 `scope.now`。
8. 事务提交后必须先执行该租户全部 `afterCommit`，把 Redis 可用余额同步到含新结转点数。`afterCommit` 失败记日志，不回滚已提交 PG；后续对账可纠偏 Redis。
9. `afterCommit` 之后再 `extend()`。若已失锁，停止后续租户，未访问桶计入未完成。若失锁发生在本轮最后一项，任务层仍须把 `completed` 改成 false。
10. 租户事务抛错时整户回滚。失锁保留当前游标并停止遍历；普通异常累加 `failedCount`，继续其他租户。

锁序保持现状：先按需 `expireTenantBuckets`（内部锁 `credit_accounts`），再开结转租户事务锁 `subscriptions`。

部分成功后的重跑：租户事务失败则该户本轮无结转记录，下轮按原桶重试；`carryover:{bucketId}` 在事务提交后生效，已提交户重跑不重复发放。`expireTenantBuckets` 若已成功而结转事务失败，桶可能已是 `EXPIRED`，下轮仍按 EXPIRE 流水点数结转。

`runCreditCarryoverJob` 增加可选每批数量，默认 500。调度入口可继续不传。

#### 2.3.4 计价目录

文件：`apps/api/src/modules/model-gateway/model-gateway.service.ts` 的 `loadAllModelMetersMap`。

从第 1 页开始，`pageSize` 仍 500，直到 `hasMore === false`。合并进同一个 `Map`。去掉“超过 500 只告警仍返回第一页”的截断。`listMetersAdmin` 已按 `meterKey` 排序分页，不改计价服务。

`loadAllModelMetersMap` 的全部调用点共用这一处函数，包括就绪度、厂商列表、模型列表、导入、路由策略和观测汇总。按 `meterKey` 查询不改。

#### 2.3.5 任务装配与展示

`apps/job-worker/src/worker-app.ts` 继续把 `batchSize` / `tenantId` 传给对账。结转调度保持无载荷。管理端任务详情继续展示返回值，新字段会直接出现，不改页面。`extractMaintenancePayload` 仍只判断正整数；真正的 1～500 夹紧放在任务层 `clampBatchSize`。

### 2.4 供评审的代码设计（for review check）

关键类型、微秒列举、比较器、遍历循环、对账/结转接入、`afterCommit` 和目录读全见 [CODE_DESIGN.md](CODE_DESIGN.md)。片段是设计示意，尚未实现，也未跑测试。

Review 重点：

1. 冻结、游标、比较是否全程保持微秒原文，没有经 `Date` 往返。store / query port 是否返回 `expiresAtText`，结转游标是否禁用实体 `Date`。
2. 无 scope 结转是否用 `clock_timestamp()`；有 scope 是否整条链路使用 `scope.now`，现有 `tMonth2` 真机能否继续快进。无参窗口解析是否就是生产任务入口用的同一函数。
3. 结转是否仍按租户事务整户提交或回滚，并在提交后执行 `afterCommit`。
4. 对账是否在 `reconcileAccount` 之前处理账户缺失。
5. 失锁后是否还能改后续 Redis 或继续结转入账。
6. 已结转的前 500 桶是否还会挡住第 501 桶。
7. 列举失败或注入中断时是否仍返回 `unfinished > 0`。
8. 无 scope 核销和结转入账后，冻结后才到期且仍为 `ACTIVE` 的桶是否仍计入 Redis。

### 2.5 验收数据构造与观察

全量任务测试先记录开跑前账户、桶、规则集合。结束后只删本次 ID。共享库原有账户保留，并计入全量访问集合。全量对账、AC-11、AC-15、worker 冒烟，以及会开户或抢同一把业务锁的真机，开跑前用 `createRedisLock` 获取同一把系统锁，结束后释放。锁客户端固定连 `TEST_REDIS_URL` 的原始库号，禁止改写到测试文件里的 `/5`。锁目标为 `{ scope: 'system', resource: 'test:batch-walk-serial' }`，对应键 `ls:sys:lock:test:batch-walk-serial`。`ttlMs: 120_000`，`autoRenew: true`，`waitTimeoutMs: 600_000`；超时仍拿不到锁则该用例失败。`@lingshu/api` 与 `@lingshu/job-worker` 的相关真机都走这把锁，不并行改共享库账户。

| AC | 数据构造 | 观察 | 注入 | 清理 |
| --- | --- | --- | --- | --- |
| AC-01 | 记录开跑前 `credit_accounts` 全集；再插入本次 201 户，开户走真实默认 `now()`，保留微秒差。本次末户必须与至少一户落在同一毫秒的不同微秒。按 `(created_at, tenant_id)` 取本次末户，把 Redis 可用余额改成与账本不一致。全量对账测试与其他会开户的积分真机串行。测试包装 `readPlatformNowText`，记录本轮 `freezeAt` 原文 | 用记录到的 `freezeAt` 重算期望集合：当时已提交且 `created_at <= freezeAt` 的账户，必须包含开跑前已有账户和本次 201 户。访问集合等于该期望集合。末户漂移被修复；`unfinished = 0` | 无 | 只删本次 201 户及其积分行、Redis key |
| AC-02 | 分别准备本次 199 户与 200 户，末户同样制造漂移 | 两次访问集合都含开跑时全部账户 | 无 | 按本次租户 ID 删除 |
| AC-03 | 至少 3 户用 SQL 写成同一微秒 `created_at`，末户漂移 | 3 户都在访问集合 | 无 | 按本次租户 ID 删除 |
| AC-04 | 201 户；对排序第 1 户的 `reconcileAccount` 注入失败；第 201 户漂移 | 末户仍被访问并修复；`failed = 1`；`unfinished = 0` | 测试替换该户对账入口抛错 | 按本次租户 ID 删除 |
| AC-05 | 一户 Redis 已对齐 | 重跑后账本、桶、Redis 与重跑前一致 | 无 | 按本次租户 ID 删除 |
| AC-06 | 至少两页账户。第一次在 `listAccountCursorsPlatform` 返回第一页后抛错 | 该次 `unfinished > 0` 且 `completed = false`；扫描/成功/失败等于已处理进度，不得回到 0；再次触发后 `unfinished = 0` | 列举函数在第一页后抛错，不杀进程 | 按本次租户 ID 删除 |
| AC-07 | 全量对账冻结后，用新事务插入 1 户 | 本轮访问集合不含该新户；下一轮含该新户 | 在冻结读取之后、遍历结束前插入 | 删除该新户及本次账户 |
| AC-08 | 501 个合格月赠原桶的 `expires_at` 写成同一毫秒且微秒为 `000`，桶 ID 打破平局；前 500 个已有结转记录；第 501 个未结转。共享库真机带本次 `tenantIds` 与 `now`，`now` 取该毫秒或之后。至少一组数据让 501 桶属于同一租户，以覆盖租户内翻页。同微秒平局放到仓储微秒对照 | 第 501 个被结转，且存在该桶 EXPIRE/结转记录；前 500 个不重复发放；访问集合覆盖 501 桶 | 无 | 按本次租户与桶 ID 删除 |
| AC-09 | 某原桶已结转 | 重跑后结转记录仍一笔，不新增结转积分 | 无 | 按本次 ID 删除 |
| AC-10 | 记录开跑前规则 key 集合。在保留原规则的前提下插入足够多的新 key，使目录总数至少 501，且目标模型的 `meterKey` 按现有排序落在第 501 条及之后 | 就绪度、厂商列表、模型列表、导入、路由策略、观测汇总中该模型为已定价；按 `meterKey` 查询仍返回该规则 | 无 | 按本次 `meterKey` 删除 `pricing_meters` 与 `pricing_meter_versions`，开跑前规则仍在 |
| AC-11 | 放慢单户对账或单租户结转，使第一份超过 60 秒 | 第二份业务锁抢锁失败并跳过；第一份继续跑完 | 测试延迟处理函数 | 释放锁并删本次数据 |
| AC-12 | 租户 A/B；无账户租户；预先占用对账锁 | 指定 A 只访问 A；无账户扫描 0；锁占用返回跳过；原有账户仍在 | 预先 `acquire` 同一业务锁 | 释放锁；只删本次数据 |
| AC-13 | 冻结后、访问 C 之前删除 C 的账户 | 本轮不失败；C 不计入未完成；其余账户仍被访问 | 在访问 C 前删除 | 只删本次账户 |
| AC-14 | 第 1 户第一轮注入失败，第二轮前撤掉注入 | 第二轮该户成功；第一轮已成功户余额不变 | 同 AC-04 | 按本次租户 ID 删除 |
| AC-15 | 对账处理一部分账户后让业务锁失效。结转另做一条：处理一部分租户后让结转业务锁失效 | 对账失锁后不再修复后续账户 Redis、不改后续账本。结转失锁后后续租户不再入账；已提交租户 Redis 仍含新结转点数。未访问项计入未完成，`completed = false` | 删除或改写对应业务锁 key，或让 `extend()` 返回 false | 按本次 ID 删除；确认锁 key 不残留 |
| AC-16 | 遍历第二页返回与第一页相同的结束游标 | 任务停止；`unfinished > 0`；`completed = false`；不反复读取同一批 | 替换 `fetchBatch` 返回停滞页 | 无中间件数据或按本次 ID 删除 |
| AC-17 | 至少 21 户本次账户，`batchSize=10` | 本次账户全部被访问；`unfinished = 0` | 无 | 按本次租户 ID 删除 |
| AC-18 | 至少两个租户各有待结转原桶；第一个租户结转注入失败；第二个租户末桶未结转 | 第二租户末桶被结转；`failedCount >= 1`；`unfinished = 0` | 第一租户事务内抛错 | 按本次租户与桶 ID 删除 |
| 结转回归 | 保持现有 `runCreditCarryoverJob({ now: tMonth2, tenantIds })` 与 `tMonth3` | `grantedCount >= 1`；重跑为 0；结转后 Redis 可用余额包含新结转点数 | 无 | 沿用现有用例清理 |
| 账户微秒对照 | 仓储真机用 SQL 写入 `created_at = T.123800`，列举时传入固定 `freezeAt = T.123900` 原文，不经过任务活时钟 | 该户被列出；以该户为游标的下一页不再选出该户 | SQL 写入微秒，不经 `Date` | 按本次租户 ID 删除 |
| 结转微秒对照 | 仓储真机用 SQL 写入 `expires_at = T.123800`，用固定 `freezeAt = T.123900` 原文列举，并用同一原文调用 `findExpiredActiveBuckets` / `expireTenantBuckets`。同一行数据再经 store / query port 读出 | 该桶被列出，且核销后变为已过期并写出 EXPIRE 流水。port 返回的 `expiresAtText` 等于该行 `expires_at::text`；结转游标取该原文，不取实体 `Date`。同毫秒不同微秒时，毫秒 `Date` 与原文不相等 | SQL 写入微秒，不经 `Date` | 按本次租户与桶 ID 删除 |
| 结转共享库 | AC-08、AC-09、AC-11、AC-18 在共享库执行时一律带本次 `tenantIds`。生产无参路径不在共享库跑全平台结转 | 不处理范围外租户的到期月赠桶 | 无 | 按本次租户与桶 ID 删除 |
| 无参结转观察 | 真机无参调用 `runCreditCarryoverJob()`。测试包装列举与核销入口：先记录任务实际传入的 `expiredBefore` 和核销时钟，再把列举限制在本次租户，避免扫共享库其他租户。断言记录到的上界是同一 PostgreSQL 时间原文，能绑回 `timestamptz`，并且不是 JS `Date` 的毫秒 ISO 串。`::text` 可能去掉尾随 0，不断言必须满 6 位微秒。worker 装配保持 `runCreditCarryoverJob()` 无参。只调用 `resolveCarryoverWindow`、`readPlatformNowText` 或只检查 worker 源码，不能代替这一步 | 无参任务编排的列举上界和核销比较都是同一微秒原文 | 记录参数后把列举限制在本次租户 | 按本次 ID 删除 |
| 结转任务微秒游标 | 同一租户至少 3 个合格月赠原桶，`expires_at` 落在同一毫秒的不同微秒。`batchSize` 小于桶数。共享库带本次 `tenantIds`，`now` 取该毫秒之后 | 3 个桶全部被访问并结转；任务不因游标回退停滞；`unfinished = 0` | 无 | 按本次租户与桶 ID 删除 |
| 核销后 Redis 时钟 | 无参结转观察的同一包装下，冻结后写入一只 `expires_at` 晚于本轮 `freezeAt` 的 `ACTIVE` 桶。该桶不进入本轮结转名单。该户另有待结转原桶，使任务会核销并入账 | 处理该户前该额外桶已到期；PG 仍为 `ACTIVE`；核销后以及结转 `afterCommit` 之后，Redis 可用余额仍计入该桶，并且包含新结转点数 | 冻结后写入该桶，处理该户前等待其到期 | 按本次租户与桶 ID 删除 |
| worker 冒烟 | 现有 `worker-app.pg-redis.integration.test.ts` 对全部守护任务传 `batchSize: 10`。实现后对账、结转不得再靠这个载荷做共享库全量扫描 | 冒烟改为对账指定本次租户；结转不在该冒烟里无范围执行，或改为不触发积分写路径 | 无 | 删除本次冒烟租户及其 Redis key；不删共享库原有账户 |
| 串行 | 全量对账、AC-11、AC-15、worker 冒烟与会开户或抢同一把业务锁的真机，跨文件、跨 `@lingshu/api` 与 `@lingshu/job-worker` 共用 `TEST_REDIS_URL` 原始库上的系统锁 `test:batch-walk-serial`；`ttlMs` 120 秒并 `autoRenew`；`waitTimeoutMs` 10 分钟 | 访问集合和抢锁断言不被并行用例污染；锁客户端不改写到 `/5` | 无 | 释放测试互斥锁 |

访问集合观察：对账在每户 `processItem` 记录 `tenantId`；结转记录访问到的原桶 ID。测试对比冻结后可见集合，不只看任务退出码。结转跳过返回必须带覆盖字段，且 `completed === false`。

## 3. 风险评估

| 风险与触发条件 | 影响 | 缓解措施 | 验证方式 |
| -------------- | ---- | -------- | -------- |
| 仍按首批截断 | 尾户漂移或末桶漏结转 | 游标走完冻结名单 | AC-01、AC-02、AC-08、AC-17 |
| 时钟经 `Date` 截成毫秒 | 同毫秒末户漏扫或游标重读 | 微秒原文绑定与比较；store 返回 `expiresAtText` | 微秒对照、AC-03 |
| 无 scope 核销或结转入账后 Redis 用更晚墙钟 | 仍为 `ACTIVE` 的桶被少计，商家可能被误判余额不足 | 核销、懒核销和入账快照都跟微秒 `freezeAt`；Redis 按仍为 `ACTIVE` 的桶计算 | 核销后 Redis 时钟对照 |
| 结转丢掉 `JobScope.now` | 快进真机扫不到未来到期桶 | 有 scope 时全链路用 `scope.now` | 现有 `tMonth2` / `tMonth3` 回归 |
| 只按时间排序 | 同秒记录漏扫 | 时间 + 唯一主键 | AC-03 |
| 锁 60 秒过期后第二份进入 | 并行改同一批账户 | `autoRenew` + 副作用前 `extend()` | AC-11、AC-15 |
| 结转提交后漏 `afterCommit` | PG 已入账，Redis 仍是旧值 | 租户事务提交后执行 `afterCommit` | 结转回归断言 Redis |
| 对账重建已删账户 | 删除户被重新开户 | 先 `findAccount` | AC-13 |
| 未完成却返回成功语义 | 值班误判已走完 | 任务层捕获后仍返回 `completed` 与 `unfinished` | AC-06、AC-16 |
| 全量对账占住维护队列一个并发名额 | 其他守护任务排队变长 | 本次不改并发，登记 REG-05 | 不作为本次验收 |
| 共享库全量扫描碰到原有账户 | 测试误伤开发数据 | 对比开跑集合；只删本次数据 | AC-01、AC-12、NFR-04 |

不变量与 PRD 风险表一致。恢复动作：失败户或失败租户下一轮再处理；中断后从头再扫；已对齐账户和已结转桶靠现有幂等保持原结果。

## 4. 兼容性考量

| 端与版本/协议组合 | 是否兼容及依据 | breaking change / 旧端行为 | 是否需配套发版与上线顺序 |
| ----------------- | -------------- | -------------------------- | ------------------------ |
| 管理端触发对账 | 仍传 `batchSize` / `tenantId` | `batchSize` 从全量上限改为每批数量 | api 与 job-worker 同批 |
| 任务详情 | 继续展示返回值 | 多几个字段，页面不改 | 否 |
| 指定租户对账 | 仍只核对该户 | 无账户时不再懒创建，扫描 0 | 与对账改动同批 |
| 指定租户集成测试 | 仍断言 `driftCount` | 需接受新增字段 | 测试同批改 |
| 结转真机快进 | 继续传 `{ now, tenantIds }` | 无 scope 的生产路径改用数据库微秒时钟 | 测试与 job-worker 同批 |
| Hold / 过期桶任务 | 不改 | 仍首批上限 | 否 |

先执行 `0046` 迁移，再发布 job-worker 与 api。

## 5. 任务分解

| 任务 | 关联模块/决策 | 变更文件（新增/修改/删除） | 前置依赖 | 交付物与验收条件 |
| ---- | ------------- | -------------------------- | -------- | ---------------- |
| T1 账户索引与微秒时钟 | db / D1、D6 | 新增 `packages/db/migrations/0046_credit_accounts_created_tenant_idx.sql`；修改 `packages/db/src/schema/credit.ts`；新增 `PgTimestamptz` 读取/绑定 | 无 | 迁移可重复执行；索引注释齐全；`readPlatformNowText` 返回含微秒原文 |
| T2 游标列举 | db、credit store / D1 | 修改 `credit.repository.ts`、`credit.store.ts`、`credit-query.port.ts`、HTTP 内存夹具 | T1 | 平台事务下列出下一批；store / query port 返回 `createdAt`/`expiresAtText` 原文且等于 `::text`；同微秒账户不互相覆盖；旧 `listAccountTenantIds` 删除 |
| T3 公共遍历 | shared / D2、D5 | 新增 `packages/shared/src/batch-walk.ts` 与单测；修改 `index.ts` | 无 | 停滞退出、`prev === null` 前进、失败隔离、剩余计数有单测 |
| T4 全量对账 | credit jobs / D3、D4、D5 | 修改 `credit-maintenance.jobs.ts` | T2、T3 | AC-01～AC-07、AC-11～AC-17 的对账部分 |
| T5 结转走完 | subscription jobs / D3、D7 | 修改 `subscription-lifecycle.jobs.ts`、`credit.store.ts`、`credit-query.port.ts`、`credit-reconcile.service.ts`、`credit-inflow.service.ts`、`credit-helpers.ts`、`credit.repository.ts` 的核销时钟 | T2、T3 | AC-08、AC-09、AC-11、AC-15、AC-18；现有 `tMonth2` 回归；结转后 Redis 含新点数；无 scope 核销与入账保持微秒上界；无 scope 结转后 Redis 仍计入冻结后才到期的 `ACTIVE` 桶 |
| T6 目录读全 | api model-gateway | 修改 `model-gateway.service.ts` | 无 | AC-10，全部 `loadAllModelMetersMap` 调用点 |
| T7 真机回归与清理 | 测试 | 新增或扩展 credit / subscription / model-gateway / job-worker 真机测试 | T4～T6 | 按 §2.5 构造与观察，含 `expiresAtText` 透传、任务级微秒游标、无参 `runCreditCarryoverJob()` 编排、核销与入账后 Redis 时钟，以及落在 `TEST_REDIS_URL` 原始库的跨包测试互斥锁；显式 `TEST_*`；只删本次数据；原有账户仍在；worker 冒烟不再无范围全量对账或结转 |
| T8 门禁 | 全仓 | 无新业务文件 | T7 | `pnpm check:constraints` 通过 |

实现时测试文件按业务域命名，不用需求编号。
