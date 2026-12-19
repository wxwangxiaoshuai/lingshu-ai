# 全量批次遍历 · 供评审代码设计

[返回技术方案](TECH_DESIGN.md)

以下片段是设计示意，用来审查职责、不变量和失败分支。它们不是已实现代码，也不是测试通过的证据。外围装配、日志字段和类型导入从略。

## 1. 微秒时间与游标比较

拟新增：`packages/shared/src/pg-timestamptz.ts`，由 `@lingshu/shared` 导出。冻结、列举、游标绑定共用这一类型。禁止把这些值收成 `Date` 再写回 SQL。

```ts
export type PgTimestamptz = string & { readonly __brand: 'PgTimestamptz' };

export function asPgTimestamptz(raw: string): PgTimestamptz {
  if (!raw) throw new Error('timestamptz 原文为空');
  return raw as PgTimestamptz;
}

/** 仅用于 JobScope.now：Date 只有毫秒，末三位微秒补 0。生产冻结不得走这条路径。 */
export function pgTimestamptzFromScopeDate(now: Date): PgTimestamptz {
  const iso = now.toISOString();
  return asPgTimestamptz(`${iso.slice(0, 23)}000Z`);
}

export function comparePgTimestamptz(a: PgTimestamptz, b: PgTimestamptz): number {
  if (a === b) return 0;
  return a < b ? -1 : 1;
}

export function accountCursorAdvanced(
  prev: { readonly createdAt: PgTimestamptz; readonly tenantId: string } | null,
  next: { readonly createdAt: PgTimestamptz; readonly tenantId: string },
): boolean {
  if (prev === null) return true;
  const byTime = comparePgTimestamptz(next.createdAt, prev.createdAt);
  if (byTime !== 0) return byTime > 0;
  return next.tenantId > prev.tenantId;
}

export function bucketCursorAdvanced(
  prev: { readonly expiresAt: PgTimestamptz; readonly id: string } | null,
  next: { readonly expiresAt: PgTimestamptz; readonly id: string },
): boolean {
  if (prev === null) return true;
  const byTime = comparePgTimestamptz(next.expiresAt, prev.expiresAt);
  if (byTime !== 0) return byTime > 0;
  return next.id > prev.id;
}

export function clampBatchSize(raw: number | undefined, fallback: number): number {
  if (raw === undefined || !Number.isInteger(raw) || raw < 1) return fallback;
  return Math.min(raw, 500);
}

export function skippedCoverage(): BatchCoverageStats {
  return {
    skipped: true,
    scanned: 0,
    success: 0,
    failed: 0,
    unfinished: 0,
    completed: false,
    lostLock: false,
    stalled: false,
  };
}

export function emptyCompleted(): BatchCoverageStats {
  return { ...skippedCoverage(), skipped: false, completed: true };
}

export function lostLockCoverage(): BatchCoverageStats {
  return { ...skippedCoverage(), skipped: false, unfinished: 1, lostLock: true };
}

export class LostLockError extends Error {}
export class CursorStalledError extends Error {}
```

审查问题：

- 游标比较只使用列举返回的 PostgreSQL `::text`。实现时连接保持 UTC，比较值不得混用 ISO `Z` 与 `+00` 原文。
- `freezeAt` 只用于 SQL `${text}::timestamptz` 绑定。有 scope 时它可以是 ISO 毫秒补零，不参与游标字典序。
- `prev === null` 必须视为前进，否则首批会被判停滞。
- 生产冻结禁止调用 `pgTimestamptzFromScopeDate`。

## 2. 共享遍历

拟新增：`packages/shared/src/batch-walk.ts`

```ts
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

export interface WalkProgress<TCursor> {
  scanned: number;
  success: number;
  failed: number;
  after: TCursor | null;
}

export interface WalkFrozenBatchesInput<TItem, TCursor> {
  readonly batchSize: number;
  readonly fetchBatch: (after: TCursor | null, limit: number) => Promise<readonly TItem[]>;
  readonly cursorOf: (item: TItem) => TCursor;
  readonly isCursorAdvanced: (prev: TCursor | null, next: TCursor) => boolean;
  readonly countRemaining: (after: TCursor | null) => Promise<number>;
  readonly beforeItem: () => Promise<boolean>;
  readonly processItem: (item: TItem) => Promise<'success' | 'failed' | 'skipped'>;
  readonly progress: WalkProgress<TCursor>;
}

export async function walkFrozenBatches<TItem, TCursor>(
  input: WalkFrozenBatchesInput<TItem, TCursor>,
): Promise<BatchCoverageStats> {
  const progress = input.progress;
  progress.after = null;
  progress.scanned = 0;
  progress.success = 0;
  progress.failed = 0;

  while (true) {
    const batch = await input.fetchBatch(progress.after, input.batchSize);
    if (batch.length === 0) {
      return finish({
        scanned: progress.scanned,
        success: progress.success,
        failed: progress.failed,
        unfinished: 0,
        lostLock: false,
        stalled: false,
      });
    }

    const batchEnd = input.cursorOf(batch[batch.length - 1]!);
    if (!input.isCursorAdvanced(progress.after, batchEnd)) {
      const unfinished = await input.countRemaining(progress.after);
      return finish({
        scanned: progress.scanned,
        success: progress.success,
        failed: progress.failed,
        unfinished,
        lostLock: false,
        stalled: true,
      });
    }

    for (const item of batch) {
      const held = await input.beforeItem();
      if (!held) {
        const unfinished = await input.countRemaining(progress.after);
        return finish({
          scanned: progress.scanned,
          success: progress.success,
          failed: progress.failed,
          unfinished,
          lostLock: true,
          stalled: false,
        });
      }
      const outcome = await input.processItem(item);
      progress.scanned += 1;
      if (outcome === 'failed') progress.failed += 1;
      else progress.success += 1;
      progress.after = input.cursorOf(item);
    }
  }
}

function finish(partial: Omit<BatchCoverageStats, 'skipped' | 'completed'>): BatchCoverageStats {
  return {
    skipped: false,
    completed: partial.unfinished === 0 && !partial.lostLock && !partial.stalled,
    ...partial,
  };
}

export async function unfinishedAfterThrow<TCursor>(
  countRemaining: (after: TCursor | null) => Promise<number>,
  progress: WalkProgress<TCursor>,
): Promise<BatchCoverageStats> {
  const unfinished = await countRemaining(progress.after).catch(() => 1);
  return finish({
    scanned: progress.scanned,
    success: progress.success,
    failed: progress.failed,
    unfinished: Math.max(unfinished, 1),
    lostLock: false,
    stalled: false,
  });
}
```

审查问题：

- `skipped` 结果不由本函数产生，由任务在抢锁失败时直接返回 `skippedCoverage()`。
- 失锁发生在处理当前条之前，当前条不计入 `scanned`，计入未完成。
- `processItem` 自己吞掉单条异常并返回 `'failed'`，遍历层不中断。
- `fetchBatch`、`countRemaining`、`beforeItem` 抛错由任务捕获。`progress` 由调用方持有，中断时扫描/成功/失败保持已确认值。`countRemaining` 也失败时，未完成至少记 1。
- 条目 `'skipped'` 计入 `success` 是 P2，本次不改口径。结转 `failed` 在任务合并时改写成失败租户数。

验证：纯函数单测覆盖空集、两页走完、首批 `prev === null`、停滞、失锁、单条失败、中断后 progress 仍保留已扫描数。不启数据库。

## 3. 账户冻结列举

拟修改：`packages/db/src/repositories/credit.repository.ts`

现有 `listAccountTenantIds` 只按 `created_at` 取前 N 条，且事务类型是 `TenantTx`。`pendingFeeClock` 把时钟收成 `Date`。拟删除 `listAccountTenantIds`，新增：

```ts
async readPlatformNowText(tx: PlatformTx): Promise<PgTimestamptz> {
  const rows = await tx.execute(sql`SELECT clock_timestamp()::text AS now`);
  return asPgTimestamptz(String(rows.rows[0]?.now));
}

async listAccountCursorsPlatform(
  tx: PlatformTx,
  input: {
    readonly freezeAt: PgTimestamptz;
    readonly after: { readonly createdAt: PgTimestamptz; readonly tenantId: TenantId } | null;
    readonly limit: number;
  },
): Promise<ReadonlyArray<{ tenantId: TenantId; createdAt: PgTimestamptz }>> {
  const conds = [sql`${creditAccounts.createdAt} <= ${input.freezeAt}::timestamptz`];
  if (input.after) {
    conds.push(sql`(${creditAccounts.createdAt}, ${creditAccounts.tenantId}) > (${input.after.createdAt}::timestamptz, ${input.after.tenantId})`);
  }
  const rows = await tx
    .select({
      tenantId: creditAccounts.tenantId,
      createdAt: sql<string>`${creditAccounts.createdAt}::text`,
    })
    .from(creditAccounts)
    .where(and(...conds))
    .orderBy(asc(creditAccounts.createdAt), asc(creditAccounts.tenantId))
    .limit(input.limit);
  return rows.map((r) => ({
    tenantId: r.tenantId as TenantId,
    createdAt: asPgTimestamptz(r.createdAt),
  }));
}
```

`countAccountCursorsAfterPlatform` 使用同一 `WHERE`，返回 `COUNT(*)`。

审查问题：

- 比较必须同时包含 `created_at` 与 `tenant_id`。
- `createdAt` 必须来自 `::text`，不能读 drizzle 映射后的 `Date`。
- 绑定必须 `${text}::timestamptz`，不能把原文先 `new Date()`。

## 4. 待结转桶游标与微秒核销

拟修改：现有 `listExpiredBucketsBySourcePlatform`。过滤条件保持：来源域、来源类型、`ACTIVE/EXPIRED`、窗口、`excludeMetaFlag`、可选 `tenantIds`。`expiredAfter` / `expiredBefore` 改为 `PgTimestamptz`。新增：

```ts
conds.push(sql`${creditBuckets.expiresAt} >= ${filter.expiredAfter}::timestamptz`);
conds.push(sql`${creditBuckets.expiresAt} <= ${filter.expiredBefore}::timestamptz`);
if (filter.after) {
  conds.push(sql`(${creditBuckets.expiresAt}, ${creditBuckets.id}) > (${filter.after.expiresAt}::timestamptz, ${filter.after.id})`);
}
// select 增加 expiresAtText: sql`${creditBuckets.expiresAt}::text`
// orderBy expiresAt ASC, id ASC 保持不变
```

`countExpiredBucketsBySourceAfterPlatform` 使用同一过滤，外加 `after`，返回 `COUNT(*)`。

无 scope 时，`expiredAfter` 由 SQL 计算：

```ts
async readCarryoverWindowStart(tx: PlatformTx, freezeAt: PgTimestamptz): Promise<PgTimestamptz> {
  const rows = await tx.execute(
    sql`SELECT (${freezeAt}::timestamptz - interval '35 days')::text AS started`,
  );
  return asPgTimestamptz(String(rows.rows[0]?.started));
}
```

有 scope 时，窗口上下界由 `scope.now` 与 `addDays(scope.now, -35)` 转成 `PgTimestamptz`。

核销比较必须能吃微秒原文。现链路是 `expireTenantBuckets(now: Date)` → `lazyExpireBuckets(now: Date)` → `findExpiredActiveBuckets(now: Date)`。本次改为：

```ts
export type CreditExpireClock = Date | PgTimestamptz;

async findExpiredActiveBuckets(
  tx: TenantTx,
  tenantId: TenantId,
  now: CreditExpireClock,
): Promise<CreditBucketRow[]> {
  const expiredBefore =
    typeof now === 'string'
      ? sql`${creditBuckets.expiresAt} <= ${now}::timestamptz`
      : lte(creditBuckets.expiresAt, now);
  return tx
    .select()
    .from(creditBuckets)
    .where(
      and(
        eq(creditBuckets.tenantId, tenantId),
        eq(creditBuckets.status, 'ACTIVE'),
        isNotNull(creditBuckets.expiresAt),
        expiredBefore,
      ),
    )
    .orderBy(asc(creditBuckets.expiresAt), asc(creditBuckets.id));
}

async expireTenantBuckets(
  tenantId: TenantId,
  traceId?: TraceId,
  now: CreditExpireClock = new Date(),
): Promise<number> {
  const expireClock = now;
  const txOut = await deps.store.withTenantTx(tenantId, async (tx) => {
    const { account, expiredPoints } = await helpers.lazyExpireBuckets(tx, tenantId, expireClock);
    if (expiredPoints === 0) return null;
    const activeBuckets = await deps.store.listActiveBuckets(tx, tenantId);
    const signedNet =
      typeof expireClock === 'string'
        ? signedNetAfterMicrosecondExpire(activeBuckets, account)
        : computeSignedNetAvailable({
            activeBuckets,
            heldPoints: account.heldPoints,
            overdraftPoints: account.overdraftPoints,
            now: expireClock,
          });
    return { expiredPoints, overdraftPoints: account.overdraftPoints, syncPayload: { signedNet, version: account.version } };
  });
  if (!txOut) return 0;
  await helpers.syncRedisSafe(tenantId, txOut.syncPayload, 'bucketExpirySweep', traceId);
  await helpers.notifyLowBalanceSafe({
    tenantId,
    signedNetAvailable: txOut.syncPayload.signedNet,
    overdraftPoints: txOut.overdraftPoints,
    reason: 'BUCKET_EXPIRE',
  });
  return txOut.expiredPoints;
}

function signedNetAfterMicrosecondExpire(
  activeBuckets: readonly Pick<CreditBucketForPlan, 'status' | 'remainingPoints'>[],
  account: { readonly heldPoints: number; readonly overdraftPoints: number },
): number {
  const usableBucketSum = activeBuckets
    .filter((b) => b.status === 'ACTIVE' && b.remainingPoints > 0)
    .reduce((acc, b) => acc + b.remainingPoints, 0);
  return usableBucketSum - account.heldPoints - account.overdraftPoints;
}
```

`lazyExpireBuckets` 同步接受 `CreditExpireClock`，只把该时钟用于 `findExpiredActiveBuckets`。禁止把 `PgTimestamptz` 传给 `getTime()`，也禁止 `new Date(freezeAt)` 再拿去比 `expires_at`。无 scope 核销比较用微秒 `freezeAt`；核销完成后剩余 `ACTIVE` 桶的 `expires_at` 已晚于该上界，Redis 与低余额通知按这些桶汇总，不再取核销当时的 `new Date()`，也不把 `freezeAt` 收成毫秒 `Date` 再过滤。有 scope 与其他 `Date` 调用方继续用同一个 `Date` 做核销比较和 `computeSignedNetAvailable`。Hold 回收、过期桶巡检、商家读写路径继续传 `Date`。

结转入账会覆盖核销刚写入的 Redis。`GrantCreditsInput` 增加可选 `expireClock?: CreditExpireClock`，缺省等于 `now`。`applyCreditInflowInTx` 用 `expireClock` 做懒核销；若它是微秒原文，入账快照走 `signedNetAfterMicrosecondExpire`，否则继续 `computeSignedNetAvailable({ now })`。无 scope 结转传入 `now: window.businessNow` 与 `expireClock: window.freezeAt`。有 scope 只传 `now: scope.now`。

## 5. 每日对账接入

拟修改：`packages/core-domains/src/credit/credit-maintenance.jobs.ts`

```ts
const handle = await deps.lock.acquire({
  target: { scope: 'system', resource: 'credit:job:reconciliation' },
  ttlMs: 60_000,
  waitTimeoutMs: 0,
  autoRenew: true,
  traceId,
});
if (!handle) return skippedCoverage();

const batchSize = clampBatchSize(opts.batchSize, 200);
const progress: WalkProgress<AccountCursor> = { scanned: 0, success: 0, failed: 0, after: null };
let freezeAt: PgTimestamptz | null = null;
let lostAfterCurrent = false;
let anomalyCount = 0;
let driftCount = 0;

  try {
  if (opts.tenantId) {
    if (!(await holdLock(handle))) return lostLockCoverage();
    const account = await deps.store.withTenantTx(opts.tenantId, (tx) =>
      deps.store.findAccount(tx, opts.tenantId!),
    );
    if (!account) return emptyCompleted();
    try {
      const one = await reconcileOne(opts.tenantId, handle, traceId);
      if (!(await holdLock(handle))) {
        return { ...one, lostLock: true, completed: false, unfinished: 0 };
      }
      return one;
    } catch (err) {
      deps.logger.error({ err, traceId, tenantId: opts.tenantId }, '积分账户对账任务租户处理失败');
      return {
        ...emptyCompleted(),
        scanned: 1,
        scannedTenants: 1,
        success: 0,
        failed: 1,
        failedTenants: 1,
        unfinished: 0,
        completed: true,
      };
    }
  }

  freezeAt = await deps.store.withAdminTx((tx) => deps.store.readPlatformNowText(tx));
  const stats = await walkFrozenBatches({
    batchSize,
    progress,
    fetchBatch: (cursor, limit) =>
      deps.store.withAdminTx((tx) =>
        deps.store.listAccountCursorsPlatform(tx, { freezeAt: freezeAt!, after: cursor, limit }),
      ),
    cursorOf: (row) => ({ createdAt: row.createdAt, tenantId: row.tenantId }),
    isCursorAdvanced: accountCursorAdvanced,
    countRemaining: (cursor) =>
      deps.store.withAdminTx((tx) =>
        deps.store.countAccountCursorsAfterPlatform(tx, { freezeAt: freezeAt!, after: cursor }),
      ),
    beforeItem: async () => holdLock(handle),
    processItem: async (row) => {
      const exists = await deps.store.withTenantTx(row.tenantId, (tx) =>
        deps.store.findAccount(tx, row.tenantId),
      );
      if (!exists) return 'skipped';
      try {
        const res = await deps.creditService.reconcileAccount(null, row.tenantId, {
          writeAudit: false,
          traceId,
        });
        if (!res.invariantsOk) anomalyCount += 1;
        if (res.redisDrift) driftCount += 1;
        if (!(await holdLock(handle))) lostAfterCurrent = true;
        return 'success';
      } catch (err) {
        deps.logger.error({ err, traceId, tenantId: row.tenantId }, '积分账户对账任务租户处理失败');
        return 'failed';
      }
    },
  });
  if (!lostAfterCurrent) return { ...stats, scannedTenants: stats.scanned, driftCount, anomalyCount, failedTenants: stats.failed };
  const unfinished = await deps.store.withAdminTx((tx) =>
    deps.store.countAccountCursorsAfterPlatform(tx, { freezeAt: freezeAt!, after: progress.after }),
  );
  return {
    ...stats,
    scannedTenants: stats.scanned,
    driftCount,
    anomalyCount,
    failedTenants: stats.failed,
    lostLock: true,
    unfinished,
    completed: false,
  };
} catch (err) {
  deps.logger.error({ err, traceId }, '积分账户全量对账中断，返回未完成统计');
  if (!freezeAt) {
    return { ...skippedCoverage(), skipped: false, unfinished: 1, completed: false };
  }
  return unfinishedAfterThrow(
    (cursor) =>
      deps.store.withAdminTx((tx) =>
        deps.store.countAccountCursorsAfterPlatform(tx, { freezeAt: freezeAt!, after: cursor }),
      ),
    progress,
  );
} finally {
  await handle.release();
}

async function holdLock(lock: LockHandle): Promise<boolean> {
  try {
    return await lock.extend();
  } catch (err) {
    deps.logger.warn({ err, traceId }, '对账业务锁续期异常，按失锁停止');
    return false;
  }
}
```

`reconcileOne` 调用现有 `reconcileAccount`，返回扫描 1、未完成 0，以及该户的 `driftCount` / `anomalyCount`。指定租户路径同样 `try/finally` 释放锁。`lostAfterCurrent` 为真时，本户 Redis 已同步，后续户不再处理。`walkFrozenBatches` 在 `lostAfterCurrent` 之后仍可能继续下一条；因此 `processItem` 在发现失锁后，下一条 `beforeItem` 必须再 `extend()` 并停止。若失锁发生在最后一户，遍历可能返回 `completed: true`，任务层必须改写成 `lostLock: true`、`completed: false`。

审查问题：

- 缺失账户必须在 `reconcileAccount` 之前返回。
- `handle.extend()` 返回 false 或抛错都视为失锁。
- AC-06 注入点：`listAccountCursorsPlatform` 在第一页之后抛错。断言 `unfinished > 0`，且扫描/成功/失败等于已处理进度。
- AC-15 注入点：业务锁 key 失效或 `extend()` 返回 false。

## 6. 月赠结转接入

拟修改：`runCreditCarryoverJob`。保留 `JobScope`。列举按桶游标走完；处理按租户聚合，整户事务提交或回滚。

```ts
async function runCreditCarryoverJob(scope?: JobScope, batchSizeRaw?: number) {
  const traceId = IdFactory.trace();
  const handle = await deps.lock.acquire({
    target: { scope: 'system', resource: 'subscription:job:credit_carryover' },
    ttlMs: 60_000,
    waitTimeoutMs: 0,
    autoRenew: true,
    traceId,
  });
  if (!handle) {
    return {
      ...skippedCoverage(),
      scannedTenants: 0,
      grantedCount: 0,
      skippedCount: 0,
      failedCount: 0,
    };
  }

  const batchSize = clampBatchSize(batchSizeRaw, 500);
  const progress: WalkProgress<BucketCursor> = { scanned: 0, success: 0, failed: 0, after: null };
  const handledTenants = new Set<TenantId>();
  let grantedCount = 0;
  let skippedCount = 0;
  let failedCount = 0;
  let scannedTenants = 0;
  let lostAfterCurrent = false;
  let window: CarryoverWindow | null = null;

  try {
    window = await resolveCarryoverWindow(scope);
    const stats = await walkFrozenBatches({
      batchSize,
      progress,
      fetchBatch: (cursor, limit) =>
        deps.creditQueryPort.listExpiredBucketsBySourcePlatform({
          sourceDomain: SUBSCRIPTION_BIZ_DOMAIN,
          sourceType: 'PLAN_MONTHLY_GRANT',
          expiredAfter: window!.expiredAfter,
          expiredBefore: window!.freezeAt,
          excludeMetaFlag: 'isCarryover',
          after: cursor,
          limit,
          ...(window!.tenantIds ? { tenantIds: window!.tenantIds } : {}),
        }),
      cursorOf: (bucket) => ({ expiresAt: bucket.expiresAtText, id: bucket.id }),
      isCursorAdvanced: bucketCursorAdvanced,
      countRemaining: (cursor) =>
        deps.creditQueryPort.countExpiredBucketsBySourceAfterPlatform({
          sourceDomain: SUBSCRIPTION_BIZ_DOMAIN,
          sourceType: 'PLAN_MONTHLY_GRANT',
          expiredAfter: window!.expiredAfter,
          expiredBefore: window!.freezeAt,
          excludeMetaFlag: 'isCarryover',
          after: cursor,
          ...(window!.tenantIds ? { tenantIds: window!.tenantIds } : {}),
        }),
      beforeItem: async () => holdLock(handle),
      processItem: async (bucket) => {
        if (handledTenants.has(bucket.tenantId)) return 'skipped';
        handledTenants.add(bucket.tenantId);
        scannedTenants += 1;
        try {
          const tenantRes = await carryOverOneTenant(bucket.tenantId, window!, traceId, handle);
          grantedCount += tenantRes.grantedCount;
          skippedCount += tenantRes.skippedCount;
          try {
            await runAllAfterCommits(tenantRes.afterCommits);
          } catch (err) {
            deps.logger.warn({ err, traceId, tenantId: bucket.tenantId }, '月赠结转提交后同步 Redis 失败，等待对账纠偏');
          }
          if (!(await holdLock(handle))) lostAfterCurrent = true;
          return tenantRes.grantedCount > 0 ? 'success' : 'skipped';
        } catch (err) {
          if (err instanceof LostLockError || err instanceof CursorStalledError) throw err;
          failedCount += 1;
          deps.logger.warn({ err, traceId, tenantId: bucket.tenantId }, '月赠积分结转守护任务单租户处理失败，已隔离跳过');
          return 'failed';
        }
      },
    });
    return mergeCarryoverStats(stats, {
      grantedCount,
      skippedCount,
      failedCount,
      scannedTenants,
      lostAfterCurrent,
      unfinishedAfterLockLoss: lostAfterCurrent
        ? await deps.creditQueryPort.countExpiredBucketsBySourceAfterPlatform({
            sourceDomain: SUBSCRIPTION_BIZ_DOMAIN,
            sourceType: 'PLAN_MONTHLY_GRANT',
            expiredAfter: window.expiredAfter,
            expiredBefore: window.freezeAt,
            excludeMetaFlag: 'isCarryover',
            after: progress.after,
            ...(window.tenantIds ? { tenantIds: window.tenantIds } : {}),
          })
        : stats.unfinished,
    });
  } catch (err) {
    const lostLock = err instanceof LostLockError;
    const stalled = err instanceof CursorStalledError;
    deps.logger.warn({ err, traceId, lostLock, stalled }, '月赠结转遍历中断，返回未完成统计');
    const stats = window
      ? await unfinishedAfterThrow(
          (cursor) =>
            deps.creditQueryPort.countExpiredBucketsBySourceAfterPlatform({
              sourceDomain: SUBSCRIPTION_BIZ_DOMAIN,
              sourceType: 'PLAN_MONTHLY_GRANT',
              expiredAfter: window!.expiredAfter,
              expiredBefore: window!.freezeAt,
              excludeMetaFlag: 'isCarryover',
              after: cursor,
              ...(window!.tenantIds ? { tenantIds: window!.tenantIds } : {}),
            }),
          progress,
        )
      : { ...skippedCoverage(), skipped: false, unfinished: 1, completed: false };
    return mergeCarryoverStats(
      { ...stats, lostLock: lostLock || stats.lostLock, stalled: stalled || stats.stalled, completed: false },
      {
        grantedCount,
        skippedCount,
        failedCount,
        scannedTenants,
        lostAfterCurrent: lostLock,
        unfinishedAfterLockLoss: stats.unfinished,
      },
    );
  } finally {
    await handle.release();
  }
}

function mergeCarryoverStats(
  walk: BatchCoverageStats,
  biz: {
    grantedCount: number;
    skippedCount: number;
    failedCount: number;
    scannedTenants: number;
    lostAfterCurrent: boolean;
    unfinishedAfterLockLoss: number;
  },
) {
  const lostLock = walk.lostLock || biz.lostAfterCurrent;
  const unfinished = biz.lostAfterCurrent ? biz.unfinishedAfterLockLoss : walk.unfinished;
  return {
    ...walk,
    scanned: walk.scanned,
    failed: biz.failedCount,
    failedCount: biz.failedCount,
    grantedCount: biz.grantedCount,
    skippedCount: biz.skippedCount,
    scannedTenants: biz.scannedTenants,
    lostLock,
    unfinished,
    completed: !walk.skipped && !lostLock && !walk.stalled && unfinished === 0,
  };
}

async function resolveCarryoverWindow(scope?: JobScope): Promise<CarryoverWindow> {
  if (scope === undefined) {
    const businessNow = new Date();
    const freezeAt = await deps.creditQueryPort.readPlatformNowText();
    const expiredAfter = await deps.creditQueryPort.readCarryoverWindowStart(freezeAt);
    return { freezeAt, expiredAfter, expireNow: freezeAt, businessNow, tenantIds: undefined };
  }
  const { now, tenantIds } = jobWindow(scope);
  const freezeAt = pgTimestamptzFromScopeDate(now);
  return {
    freezeAt,
    expiredAfter: pgTimestamptzFromScopeDate(addDays(now, -CARRYOVER_SCAN_WINDOW_DAYS)),
    expireNow: now,
    businessNow: now,
    tenantIds,
  };
}

async function listTenantCarryoverBuckets(tenantId: TenantId, window: CarryoverWindow, batchSize: number) {
  const buckets: CarryoverBucketCursorRow[] = [];
  let after: BucketCursor | null = null;
  while (true) {
    const page = await deps.creditQueryPort.listExpiredBucketsBySourcePlatform({
      sourceDomain: SUBSCRIPTION_BIZ_DOMAIN,
      sourceType: 'PLAN_MONTHLY_GRANT',
      expiredAfter: window.expiredAfter,
      expiredBefore: window.freezeAt,
      excludeMetaFlag: 'isCarryover',
      tenantIds: [tenantId],
      after,
      limit: batchSize,
    });
    if (page.length === 0) return buckets;
    const pageEnd = { expiresAt: page[page.length - 1]!.expiresAtText, id: page[page.length - 1]!.id };
    if (!bucketCursorAdvanced(after, pageEnd)) {
      throw new CursorStalledError('租户待结转桶游标停滞');
    }
    buckets.push(...page);
    after = pageEnd;
  }
}
```

`carryOverOneTenant` 保持现事务边界。户内在核销前、开事务前、提交后各确认一次持锁：

```ts
async function carryOverOneTenant(
  tenantId: TenantId,
  window: CarryoverWindow,
  traceId: TraceId,
  handle: LockHandle,
) {
  if (!(await holdLock(handle))) throw new LostLockError();
  const buckets = await listTenantCarryoverBuckets(tenantId, window, 500);
  const processedIds = await deps.subStore.findProcessedCarryoverBucketIds(
    tenantId,
    buckets.map((b) => b.id),
  );
  const pending = buckets.filter((b) => !processedIds.has(b.id));
  if (pending.length === 0) return { grantedCount: 0, skippedCount: 0, afterCommits: [] };

  if (pending.some((b) => b.status === 'ACTIVE')) {
    if (!(await holdLock(handle))) throw new LostLockError();
    await deps.creditService.expireTenantBuckets(tenantId, traceId, window.expireNow);
  }

  const expiredPointsMap = await deps.creditQueryPort.findExpiredBucketLedgerPoints(
    tenantId,
    pending.map((b) => b.id),
  );

  if (!(await holdLock(handle))) throw new LostLockError();

  const afterCommits: Array<() => Promise<void>> = [];
  let grantedCount = 0;
  let skippedCount = 0;
  await deps.subStore.runInTenantTx(tenantId, async (tx) => {
    const sub = await deps.subStore.ensureAndLockSubscription(tx, tenantId, window.businessNow);
    const snap = buildTenantEntitlementsSnapshot({
      planCode: sub.planCode,
      subscriptionStatus: sub.status,
      planQuotaOverride: extractPlanQuotaOverride(sub.planSnapshot),
      now: window.businessNow,
    });
    const eligibleSub = sub.status === 'ACTIVE' || sub.status === 'PENDING_DOWNGRADE';
    const ctx: TenantContext = {
      traceId,
      tenantId,
      userId: SYSTEM_SUBSCRIPTION_ACTOR_ID,
      role: 'platform_admin',
    };

    for (const bucket of pending) {
      const expiredPoints = expiredPointsMap.get(bucket.id) ?? 0;
      const carryoverPoints =
        eligibleSub && expiredPoints > 0
          ? Math.floor((expiredPoints * snap.carryoverRateBps) / 10_000)
          : 0;

      if (!eligibleSub || expiredPoints <= 0 || carryoverPoints <= 0 || !bucket.expiresAtText) {
        await deps.subStore.insertCarryoverRecordIdempotent(tx, tenantId, {
          sourceBucketId: bucket.id,
          sourceOrderId: bucket.sourceRefId,
          expiredPoints,
          carryoverRateBps: snap.carryoverRateBps,
          carryoverPoints: 0,
          status: 'SKIPPED',
          skipReason: !eligibleSub ? 'SUBSCRIPTION_INELIGIBLE' : expiredPoints <= 0 ? 'EXPIRED_ZERO' : 'CARRYOVER_ZERO',
          carryoverBucketId: null,
          creditLedgerId: null,
          processedAt: window.businessNow,
        });
        skippedCount += 1;
        continue;
      }

      const expiresAt = new Date(bucket.expiresAtText);
      const thirtyDays = addDays(expiresAt, 30);
      const oneCalMonth = addCalendarMonths(expiresAt, 1);
      const carryoverExpiresAt = new Date(Math.min(thirtyDays.getTime(), oneCalMonth.getTime()) - 1_000);

      const grantRes = await deps.creditService.grantCredits(ctx, {
        tx,
        now: window.businessNow,
        expireClock: window.expireNow,
        idempotencyKey: `carryover:${bucket.id}`,
        points: carryoverPoints,
        bucketCategory: 'SUBSCRIPTION',
        priority: 2,
        expiresAt: carryoverExpiresAt,
        refundable: true,
        unitValueMicros: 0,
        sourceDomain: SUBSCRIPTION_BIZ_DOMAIN,
        sourceType: 'PLAN_MONTHLY_CARRYOVER',
        sourceRefId: bucket.sourceRefId,
        meta: { isCarryover: true, sourceBucketId: bucket.id },
      });
      if (grantRes.afterCommit) afterCommits.push(grantRes.afterCommit);

      await deps.subStore.insertCarryoverRecordIdempotent(tx, tenantId, {
        sourceBucketId: bucket.id,
        sourceOrderId: bucket.sourceRefId,
        expiredPoints,
        carryoverRateBps: snap.carryoverRateBps,
        carryoverPoints,
        status: 'GRANTED',
        skipReason: null,
        carryoverBucketId: grantRes.bucketId ?? null,
        creditLedgerId: grantRes.grantLedgerId ?? grantRes.repayLedgerId ?? null,
        processedAt: window.businessNow,
      });
      grantedCount += 1;
    }
  });

  return { grantedCount, skippedCount, afterCommits };
}
```

结转有效期计算仍用毫秒 `Date`，因为它只决定新桶到期日，不参与本轮名单比较。`LostLockError` 若发生在租户事务提交前，该租户本轮不入账，任务按失锁返回未完成。若发生在提交后，先执行该租户 `afterCommit`，再停止后续租户。

审查问题：

- 前 500 个已结转桶必须被访问并跳过，第 501 个必须进入处理集合。禁止再“先取 500 再 filter pending”。
- 同一租户候选桶必须按 `(expiresAtText, id)` 翻到空页，不能只取第一批 500。
- 同一租户 pending 桶必须在一个租户事务里提交或整户回滚。
- 事务提交后必须执行 `afterCommit`。真机断言结转后 Redis 可用余额包含新结转点数。
- 无 scope 核销必须把 `PgTimestamptz` 传到 `findExpiredActiveBuckets`。
- 无 scope 核销后 Redis 不得用核销当时的墙钟，也不得把 `freezeAt` 收成 `Date` 再排除仍为 `ACTIVE` 的桶。
- 无 scope 结转的 `grantCredits` 懒核销和 `afterCommit` 快照必须继续跟微秒 `freezeAt`，不能在入账后用 `businessNow` 把 Redis 写低。
- 无参验收必须观察 `runCreditCarryoverJob()` 实际传给列举和核销的时钟，不能只测窗口解析函数。
- store / query port 必须返回 `expiresAtText`，结转游标不得取实体 `Date`。任务级要用同毫秒不同微秒、且 `batchSize` 小于桶数的数据证明游标前进。
- 有 scope 时不得改用 `clock_timestamp()`。
- 单租户失败不得中断其他租户。
- 抢锁失败必须返回覆盖字段，且 `completed === false`。

## 7. 计价目录读全

拟修改：`loadAllModelMetersMap`

```ts
async function loadAllModelMetersMap(): Promise<Map<string, PricingMeterEntity>> {
  const meters = new Map<string, PricingMeterEntity>();
  let page = 1;
  const pageSize = 500;
  while (true) {
    const res = await deps.pricingService.listMetersAdmin({ page, pageSize });
    for (const meter of res.items) meters.set(meter.meterKey, meter);
    if (!res.pagination.hasMore) break;
    page += 1;
  }
  return meters;
}
```

审查问题：`hasMore` 由 `PagedResult` 计算。循环终止条件是目录耗尽，不是读满 500。内部调用不受 HTTP `pageSize` 最大 100 的限制。

## 8. 省略边界

账户列举和待结转桶列举的 store / query port 必须返回 `createdAt` / `expiresAtText` 原文，禁止继续只走会把时间收成 `Date` 的 `toBucket`。`toBucket` 可继续给商家读写路径使用；结转列举另映射 `expiresAtText: expires_at::text`。未展开：Drizzle `sql<string>` 行值比较的类型包装、0046 迁移全文、Hold/过期桶任务继续传 `Date` 的现有调用点。比较器依赖仓储统一输出 PostgreSQL `::text`；实现后用真机核对 `clock_timestamp()::text` 与行上 `created_at::text` 可直接做 `::timestamptz` 绑定。连接保持 UTC。无参结转测试包装生产 `runCreditCarryoverJob()` 的列举与核销入口，记录实际时钟后再把列举限制在本次租户。
