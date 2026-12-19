# 942 全量批次遍历 · 技术方案评审

> 阶段：方案复评 | 日期：2026-12-19 | 风险：L4 积分对账与月赠结转覆盖 | 结论：**通过**

对照 [PRD](../spec/PRD.md)、[技术方案](../design/TECH_DESIGN.md)、[供评审代码设计](../design/CODE_DESIGN.md) 与基线 `main @ 9c824ab`。有效需求来源是 PRD。本次先按原评审修订方案，再独立复评。结转失败隔离继续遵守 FR-07：按租户整户提交或回滚，不改成逐桶。方案尚未实现，本结论只覆盖设计，不覆盖代码落地。

| 职责 | 执行者 | 独立结论 |
| --- | --- | --- |
| 主审 | 本次方案复评 | 通过 |
| 架构复用、规模与过度设计 | [架构复用评审](b822654f-1bbb-47f0-809c-5da0e781ab65) | 通过 |
| 隔离、锁与失败恢复 | [隔离与并发评审](3c86ca95-c616-48c5-a21a-96c9fdc29f22) | 通过 |
| 契约、验收与测试可信度 | [契约与测试评审](47c48897-cf05-4677-90c2-d7688f1ffa5d) | 通过 |

宿主未能启动 `architecture-review` 类型，架构职责改由独立只读评审补位。三路均未改产物。主审复核了微秒时钟、`JobScope.now`、FR-07 租户事务、`afterCommit`、无 scope 核销与入账后的 Redis 口径，以及 §2.5 的任务级观察和跨包串行锁后，采纳三路通过结论。

复评过程中曾留下核销后 Redis 墙钟、`grantCredits` 入账快照、无参任务编排观察、任务级微秒游标和跨包测试锁库号等缺口。当前方案已把这些写进设计和验收表，本轮三路均未再报 P0 / P1。

## 本次必须补齐

无。没有仍挡住实现的 P0 或 P1。

## 原评审关闭情况

| 编号 | 状态 | 复核依据 |
| --- | --- | --- |
| P0-1 冻结上界和游标经 JavaScript `Date` | 关闭 | 冻结、行上 `created_at` / `expires_at`、游标绑定改为 PostgreSQL `::text` 原文，SQL 用 `${text}::timestamptz`。主审与复评均确认：本地 `clock_timestamp()::text` 带微秒，经 JS `Date` 会截成毫秒；`T.123800 <= T.123Z` 为 false，原文比较为 true。`pendingFeeClock` 仍收成 `Date`，新路径不沿用。 |
| P0-2 结转丢掉 `JobScope.now` | 关闭 | 无 scope 用数据库微秒时钟；有 scope 时冻结、窗口、核销、`processedAt`、入账一律用 `scope.now`，并强制 `tenantIds`。现有真机仍是 `runCreditCarryoverJob({ now: tMonth2, tenantIds })`；生产入口仍是无参 `runCreditCarryoverJob()`。 |
| P1-1 结转失败隔离改成按桶 | 关闭 | 方案写明遵守 FR-07。列举按桶游标走完，处理按租户聚合；同一租户 pending 桶在一个租户事务里提交或整户回滚。 |
| P1-2 漏掉入账后 Redis `afterCommit` | 关闭 | 租户事务提交后执行该户全部 `afterCommit`。无 scope 时入账懒核销和快照继续跟微秒 `freezeAt`，避免提交后把 Redis 写低。结转回归要求 Redis 含新结转点数。 |
| P1-3 中断后覆盖统计未落地 | 关闭 | 对账和结转在任务层捕获列举失败、`extend()` 抛错和注入中断，按当前游标填未完成，返回 `completed: false`。 |
| P1-4 游标比较器无函数体 | 关闭 | `accountCursorAdvanced` / `bucketCursorAdvanced` 已给出 `(time, id)` 严格字典序，且 `prev === null` 视为前进。 |
| P1-5 `now()` 与 `clock_timestamp()` 可见性 | 关闭 | 纳入条件改为列举时已提交可见且 `created_at <= freezeAt`。开跑前已 `BEGIN`、冻结后才提交的残余窗口已接受。AC-07 用冻结后新事务构造。 |
| P1-6 续期失败当时看不见 | 关闭 | 对账和结转 `autoRenew: true`，副作用前 `extend()`，提交后再确认。Watchdog 仍不看 `extendIfMatch` 的 false，由条目前 `extend()` 收口。 |
| P1-7 T7 不足以证明共享库全量验收 | 关闭 | §2.5 已写各 AC 的构造、访问集合观察、注入和按本次 ID 清理。另补 `expiresAtText` 透传、任务级同毫秒不同微秒游标、无参 `runCreditCarryoverJob()` 编排观察、核销与入账后 Redis 时钟，以及落在 `TEST_REDIS_URL` 原始库的跨包测试锁。 |

## 可延后

下列 P2 不作为本次方案门槛，实现阶段再处理。

- 遍历把条目 `skipped` 计入 `success`，成功数会偏大。`unfinished` 仍可为 0。
- `findAccount` 与 `ensureAndLockAccount` 之间仍有重建窗口。AC-13 保持“访问前删除”即可。
- `idx_credit_buckets_source_expires` 仍不含 `id`。501 规模可接受，实现后留执行计划。
- `credit-maintenance.jobs.ts` 现 278 行，`subscription-lifecycle.jobs.ts` 现已超过 300 行。接入后按职责抽出 helper。
- `createDbPool` 未固定会话时区。本地库当前是 `Etc/UTC`；实现后仍按设计保持 UTC，游标只用行上 `::text`。
- 无参结转观察应准备仍为 `ACTIVE` 的待结转桶，否则核销入口可能不被调用。Redis 时钟对照宜让额外桶与 `freezeAt` 落在同一毫秒，避免毫秒 `Date` 过滤也能误过。
- 串行锁宜覆盖会抢结转业务锁的真机，以及文件 `afterAll` 清理窗口。AC-11 与 10 分钟等锁需给 vitest 足够超时。
- 新结转桶到期日仍用 `new Date(expiresAtText)`，只影响新桶到期日，不参与本轮名单比较。

## 保持现状

- 用时钟上界冻结本轮名单，不建快照表，不把全部 ID 装进内存。
- 账户游标 `(created_at, tenant_id)`，并新增 `idx_credit_accounts_created_tenant`。
- 桶过滤保持 35 天窗口、排除 `isCarryover`，排序继续 `(expires_at, id)`。
- 结转失败隔离保持租户整户事务，不改 PRD。
- `walkFrozenBatches` 作为零 I/O 公共循环放 `@lingshu/shared`；计价目录继续走现有分页。
- 平台列举改为 `*Platform` + `PlatformTx`。
- 指定租户对账入口保留。
- 不拆维护队列、不改并发、不迁 Hold 回收和过期桶核销、不做跨轮断点、不改管理端页面布局。

## 需求到验证

| 需求 | 设计机制 | 当前状态 |
| --- | --- | --- |
| AC-01～AC-03、AC-07、AC-17 | 微秒冻结 + `(created_at, tenant_id)` 走完 | 方案已关闭精度与可见性缺口；真机待实现 |
| AC-04、AC-14 | 单户失败继续，下轮再扫 | 注入点已写进 §2.5 |
| AC-05、AC-09 | 现有对账纠偏与 `carryover:{bucketId}` | 保留 `JobScope` 与 `grantedCount` |
| AC-06、AC-16 | 中断/停滞返回未完成 | 任务层捕获与比较器已写入示意 |
| AC-08、AC-18 | 桶游标前进，已结转跳过；租户失败隔离 | AC-08 用微秒 `000` 测 501 覆盖；另有任务级同毫秒不同微秒游标 |
| AC-10 | 目录翻页到 `hasMore === false` | §2.5 已写 501 条构造与按调用点核对 |
| AC-11、AC-15 | `autoRenew` + 条目前 `extend()` | 业务锁层验证；跨包测试锁避免并行污染 |
| AC-12、AC-13 | 指定租户、无账户、删除户跳过 | 主路径可验收 |

## 测试缺口

方案 §2.5 已把 L4 验收需要的构造、观察、注入和清理写进设计。本评审不另建测试计划。实现时按该表补真机用例，显式传入 `TEST_DATABASE_URL`、`TEST_RLS_DATABASE_URL`、`TEST_REDIS_URL`，只删本次数据。编排者决定是否再调用 `my-create-test-plan`。

## 未核验

- 未跑 AC-01～AC-18 真机用例。方案尚未实现。
- 未对拟新增账户索引做 `EXPLAIN`。
- 未在实现后的 Drizzle 仓储里实测行值比较绑定。复评核过原生 SQL 与一次 Drizzle 绑定。
- 未在事件循环阻塞超过 60 秒的条件下实测双锁过期。
- 当前共享库账户数不能代表以后仍为空。

## 下一步

方案评审通过，可以进入实现。实现 `mai-specs/942-batch-traversal` 时按 [技术方案](../design/TECH_DESIGN.md) 与 [代码设计](../design/CODE_DESIGN.md) 落地，结转继续按租户整户隔离。
