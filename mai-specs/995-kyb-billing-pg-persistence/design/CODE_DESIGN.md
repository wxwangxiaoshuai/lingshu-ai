# 独立积分中心（Credit Center）供评审代码设计附录

> 所属主方案：[TECH_DESIGN.md](./TECH_DESIGN.md) | 需求来源：[PRD.md](../spec/PRD.md) | 评审记录：[design_review.md](../review/design_review.md) | 性质：**设计示意与审查骨架（已落实 P0/P1/P2 修订，未写入生产源码）**

本附录展开全部高风险核心模块的 Schema、Redis Lua `{ avail, ver }` 脚本、纯领域规则与完整资金事务编排骨架，供架构与代码评审直接核验正确性、并发安全与边界处理；外围 Zod 路由样板、DTO 序列化与单测代码不在此赘述。

---

## 1. PG 五表 Schema 与索引

**拟新增文件**：`packages/db/src/schema/credit.ts`（同时从 `packages/db/src/schema/billing.ts` 删除旧版 `creditBuckets`/`creditLedger`）

**修订要点**：已移除冗余列 `grantedTotalPoints`、延后无当前访问路径的 `idx_credit_alloc_tenant_bucket`、将 `idx_credit_alloc_tenant_ledger` 扩展为 `(tenantId, ledgerId, id)` 支撑确定性 `ORDER BY id ASC`，并明确 `credit_holds.allow_overdraft`/`overdraft_limit_points` 仅为预冻结策略快照。

```ts
// 设计示意：packages/db/src/schema/credit.ts（拟新增）
import { bigint, boolean, index, integer, jsonb, pgTable, text, timestamp, uniqueIndex } from 'drizzle-orm/pg-core';
import { sql } from 'drizzle-orm';
import type {
  CreditAccountStatus,
  CreditBucketCategory,
  CreditBucketStatus,
  CreditHoldStatus,
  CreditLedgerEntryType,
} from '@lingshu/shared';

/** 1. 租户积分账户主表（1:1 租户，兼任行锁锚点与 Redis 单调版本源） */
export const creditAccounts = pgTable('credit_accounts', {
  tenantId: text('tenant_id').primaryKey(),
  status: text('status').$type<CreditAccountStatus>().notNull().default('ACTIVE'),
  totalRemainingPoints: bigint('total_remaining_points', { mode: 'number' }).notNull().default(0),
  heldPoints: bigint('held_points', { mode: 'number' }).notNull().default(0),
  overdraftPoints: bigint('overdraft_points', { mode: 'number' }).notNull().default(0),
  /** 单调递增版本号：每次实质写变更 +1，作为 Redis syncAvailable 版本守卫戳 */
  version: bigint('version', { mode: 'number' }).notNull().default(0),
  frozenReason: text('frozen_reason'),
  frozenAt: timestamp('frozen_at', { withTimezone: true }),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});

/** 2. 属性驱动积分桶表（彻底业务无关，按 priority ASC -> expiresAt ASC -> createdAt ASC 扣减） */
export const creditBuckets = pgTable(
  'credit_buckets',
  {
    id: text('id').primaryKey(), // bkt_ 前缀
    tenantId: text('tenant_id').notNull(),
    bucketCategory: text('bucket_category').$type<CreditBucketCategory>().notNull(),
    priority: integer('priority').notNull(),
    totalPoints: bigint('total_points', { mode: 'number' }).notNull(),
    remainingPoints: bigint('remaining_points', { mode: 'number' }).notNull(),
    status: text('status').$type<CreditBucketStatus>().notNull().default('ACTIVE'),
    expiresAt: timestamp('expires_at', { withTimezone: true }),
    refundable: boolean('refundable').notNull().default(true),
    unitValueMicros: bigint('unit_value_micros', { mode: 'number' }).notNull().default(0),
    sourceDomain: text('source_domain').notNull(),
    sourceType: text('source_type').notNull(),
    sourceRefId: text('source_ref_id').notNull(),
    storeId: text('store_id'),
    actorId: text('actor_id'),
    meta: jsonb('meta').$type<Record<string, unknown>>().notNull().default({}),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index('idx_credit_buckets_deduct').on(t.tenantId, t.status, t.priority, t.expiresAt, t.createdAt),
    index('idx_credit_buckets_source').on(t.tenantId, t.sourceDomain, t.sourceRefId),
    index('idx_credit_buckets_active_expires')
      .on(t.expiresAt)
      .where(sql`${t.status} = 'ACTIVE' AND ${t.expiresAt} IS NOT NULL`),
  ],
);

/** 3. 持久化在途预冻结表（彻底消灭 Redis holdKey 过期导致的幽灵冻结） */
export const creditHolds = pgTable(
  'credit_holds',
  {
    id: text('id').primaryKey(), // hld_ 前缀
    tenantId: text('tenant_id').notNull(),
    idempotencyKey: text('idempotency_key').notNull(),
    requestFingerprint: text('request_fingerprint').notNull(),
    meterKey: text('meter_key').notNull(),
    estimatedPoints: bigint('estimated_points', { mode: 'number' }).notNull(),
    actualPoints: bigint('actual_points', { mode: 'number' }),
    status: text('status').$type<CreditHoldStatus>().notNull().default('HELD'),
    lateCommitted: boolean('late_committed').notNull().default(false),
    /** 仅作预冻结策略快照（commitHold 采用 FORCE_COMMIT 不丢账） */
    allowOverdraft: boolean('allow_overdraft').notNull().default(false),
    /** 仅作预冻结策略快照（默认 50 点） */
    overdraftLimitPoints: bigint('overdraft_limit_points', { mode: 'number' }).notNull().default(50),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    ledgerId: text('ledger_id'),
    storeId: text('store_id'),
    actorId: text('actor_id'),
    bizRefId: text('biz_ref_id'),
    releaseReason: text('release_reason'),
    meta: jsonb('meta').$type<Record<string, unknown>>().notNull().default({}),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
    settledAt: timestamp('settled_at', { withTimezone: true }),
  },
  (t) => [
    uniqueIndex('uq_credit_holds_tenant_idem').on(t.tenantId, t.idempotencyKey),
    index('idx_credit_holds_tenant_status').on(t.tenantId, t.status, t.createdAt),
    index('idx_credit_holds_held_expires').on(t.expiresAt).where(sql`${t.status} = 'HELD'`),
  ],
);

/** 4. 复式记账流水主表（严格 append-only，维护 totalRemaining - overdraft === ΣdeltaPoints） */
export const creditLedger = pgTable(
  'credit_ledger',
  {
    id: text('id').primaryKey(), // ldg_ 前缀
    tenantId: text('tenant_id').notNull(),
    idempotencyKey: text('idempotency_key').notNull(),
    requestFingerprint: text('request_fingerprint').notNull(),
    entryType: text('entry_type').$type<CreditLedgerEntryType>().notNull(),
    meterKey: text('meter_key').notNull(),
    deltaPoints: bigint('delta_points', { mode: 'number' }).notNull(),
    overdraftDelta: bigint('overdraft_delta', { mode: 'number' }).notNull().default(0),
    balanceAfterPoints: bigint('balance_after_points', { mode: 'number' }).notNull(),
    overdraftAfterPoints: bigint('overdraft_after_points', { mode: 'number' }).notNull().default(0),
    costCnyMicros: bigint('cost_cny_micros', { mode: 'number' }).notNull().default(0),
    revenueCnyMicros: bigint('revenue_cny_micros', { mode: 'number' }).notNull().default(0),
    holdId: text('hold_id'),
    relatedLedgerId: text('related_ledger_id'),
    sourceDomain: text('source_domain'),
    sourceType: text('source_type'),
    sourceRefId: text('source_ref_id'),
    storeId: text('store_id'),
    actorId: text('actor_id'),
    meta: jsonb('meta').$type<Record<string, unknown>>().notNull().default({}),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex('uq_credit_ledger_tenant_idem').on(t.tenantId, t.idempotencyKey),
    index('idx_credit_ledger_tenant_time').on(t.tenantId, t.createdAt),
    index('idx_credit_ledger_related')
      .on(t.tenantId, t.relatedLedgerId)
      .where(sql`${t.relatedLedgerId} IS NOT NULL`),
    index('idx_credit_ledger_source')
      .on(t.tenantId, t.sourceDomain, t.sourceRefId)
      .where(sql`${t.sourceDomain} IS NOT NULL AND ${t.sourceRefId} IS NOT NULL`),
  ],
);

/** 5. 1:N 跨桶分摊明细表（支撑精准毛利核算、消费原桶回冲与审计溯源） */
export const creditLedgerAllocations = pgTable(
  'credit_ledger_allocations',
  {
    id: text('id').primaryKey(), // alc_ 前缀
    tenantId: text('tenant_id').notNull(),
    ledgerId: text('ledger_id').notNull(),
    bucketId: text('bucket_id').notNull(),
    deltaPoints: bigint('delta_points', { mode: 'number' }).notNull(),
    unitValueMicros: bigint('unit_value_micros', { mode: 'number' }).notNull().default(0),
    revenueCnyMicros: bigint('revenue_cny_micros', { mode: 'number' }).notNull().default(0),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    // 联合 (tenantId, ledgerId, id) 支撑部分回冲时的确定性 ORDER BY id ASC
    index('idx_credit_alloc_tenant_ledger').on(t.tenantId, t.ledgerId, t.id),
  ],
);
```

---

## 2. Redis Lua 热闸门与冷启动自愈

**拟修改文件**：`packages/billing/src/adapters/redis-lua-hold.adapter.ts` & **拟新增** `packages/billing/src/ports/credit-gate.port.ts`

**修订要点（回应 P0-1, P0-2）**：
- Redis Key `ls:{tenantId}:credit:avail` 存为 Hash `{ avail, ver }`；
- `LUA_SYNC_AVAILABLE` 仅在 `EXISTS == 0` 或 `newVer >= curVer` 时覆写，彻底消除并发逆序覆写致 402 误拒；
- `LUA_SEED_IF_ABSENT` 仅在 `EXISTS == 0` 时写入，彻底消除冷启动回填覆写并发新充值；
- `LUA_ADJUST_DELTA_IF_VERSION` 仅在 `curVer == expectedVer` 时增量回补，彻底消除与绝对快照混用导致的虚高漂移。

```ts
// 设计示意：packages/billing/src/ports/credit-gate.port.ts（拟新增）
import type { TenantId } from '@lingshu/shared';

export type TryHoldGateResult =
  | { readonly status: 'OK'; readonly availableAfterHold: number; readonly gateVersion: number }
  | { readonly status: 'CACHE_MISS' }
  | { readonly status: 'INSUFFICIENT'; readonly currentAvailable: number };

export interface CreditGateSnapshot {
  readonly available: number;
  readonly version: number;
}

export interface CreditGatePort {
  /** 尝试原子扣减热闸门额度；Key 缺失返回 CACHE_MISS 由调用方加锁调用 seedIfAbsent */
  tryHold(params: {
    tenantId: TenantId;
    estimatedPoints: number;
    minAllowedBalance: number;
    ttlSeconds: number;
  }): Promise<TryHoldGateResult>;

  /** 冷启动专用：仅当 Key 缺失时写入带符号净可用额与版本号，绝不覆写并发新入账 */
  seedIfAbsent(tenantId: TenantId, signedNetAvailable: number, version: number, ttlSeconds: number): Promise<boolean>;

  /** 版本守卫同步：仅当 Key 缺失或 version >= curVer 时覆写，根除乱序覆写致 402 误拒 */
  syncAvailable(tenantId: TenantId, signedNetAvailable: number, version: number, ttlSeconds: number): Promise<boolean>;

  /** 版本守卫增量回补：仅当 Key 存在且 curVer == expectedVersion 时加减增量（Hold 失败/重放回补） */
  adjustDeltaIfVersion(
    tenantId: TenantId,
    deltaPoints: number,
    expectedVersion: number,
    ttlSeconds: number,
  ): Promise<boolean>;

  /** 读取当前 Redis 缓存快照（缺失返回 null，仅用于双检锁与对账） */
  getSnapshot(tenantId: TenantId): Promise<CreditGateSnapshot | null>;
}
```

```lua
-- 设计示意：packages/billing/src/adapters/redis-lua-hold.adapter.ts（4 个原子 Lua 脚本）

-- 1. LUA_TRY_HOLD: KEYS[1]=availHashKey, ARGV[1]=est, ARGV[2]=minBal, ARGV[3]=ttl
local key = KEYS[1]
if redis.call('EXISTS', key) == 0 then
  return {-1, 0, 0} -- CACHE_MISS
end
local cur = tonumber(redis.call('HGET', key, 'avail'))
local ver = tonumber(redis.call('HGET', key, 'ver') or '0')
local est = tonumber(ARGV[1])
local minBal = tonumber(ARGV[2])
local ttl = tonumber(ARGV[3])
if (cur - est) < minBal then
  return {0, cur, ver} -- INSUFFICIENT
end
local nextBal = cur - est
redis.call('HSET', key, 'avail', tostring(nextBal))
redis.call('EXPIRE', key, ttl)
return {1, nextBal, ver}

-- 2. LUA_SEED_IF_ABSENT: KEYS[1]=availHashKey, ARGV[1]=signedNet, ARGV[2]=ver, ARGV[3]=ttl
local key = KEYS[1]
if redis.call('EXISTS', key) == 1 then
  return 0 -- 期间已有写操作同步新值，放弃冷启动回填
end
redis.call('HSET', key, 'avail', ARGV[1], 'ver', ARGV[2])
redis.call('EXPIRE', key, tonumber(ARGV[3]))
return 1

-- 3. LUA_SYNC_AVAILABLE: KEYS[1]=availHashKey, ARGV[1]=signedNet, ARGV[2]=newVer, ARGV[3]=ttl
local key = KEYS[1]
local newVer = tonumber(ARGV[2])
if redis.call('EXISTS', key) == 1 then
  local curVer = tonumber(redis.call('HGET', key, 'ver') or '0')
  if newVer < curVer then
    return 0 -- 忽略乱序迟到的旧版本快照
  end
end
redis.call('HSET', key, 'avail', ARGV[1], 'ver', tostring(newVer))
redis.call('EXPIRE', key, tonumber(ARGV[3]))
return 1

-- 4. LUA_ADJUST_DELTA_IF_VERSION: KEYS[1]=availHashKey, ARGV[1]=delta, ARGV[2]=expectedVer, ARGV[3]=ttl
local key = KEYS[1]
if redis.call('EXISTS', key) == 0 then
  return 0
end
local curVer = tonumber(redis.call('HGET', key, 'ver') or '0')
if curVer ~= tonumber(ARGV[2]) then
  return 0 -- 期间已有更高版本绝对快照覆写，跳过盲目回补防虚高
end
local nextBal = tonumber(redis.call('HGET', key, 'avail')) + tonumber(ARGV[1])
redis.call('HSET', key, 'avail', tostring(nextBal))
redis.call('EXPIRE', key, tonumber(ARGV[3]))
return 1
```

---

## 3. 纯领域核心规则（`buckets.ts`）

**拟修改文件**：`packages/billing/src/domain/buckets.ts`

**修订要点（回应 P0-3, P1-2, P2）**：
- 移除 `grantedTotalPoints` 字段；
- `planConsumptionRefund` 强制校验 `refundPoints > 0`；
- `planSourceRevoke` 输出 `nextRemainingPoints` 与 `nextStatus`（仅当 `nextRemainingPoints === 0` 时置 `REVOKED`，部分回收保持 `ACTIVE`）。

```ts
// 设计示意：packages/billing/src/domain/buckets.ts（升级重构）
import { AppError, type BucketId, type CreditBucketCategory, type CreditBucketStatus } from '@lingshu/shared';

export const DEFAULT_OVERDRAFT_LIMIT_POINTS = 50;
export const DEFAULT_COMPENSATION_TTL_DAYS = 7;

export interface CreditBucketForPlan {
  readonly id: BucketId;
  readonly bucketCategory: CreditBucketCategory;
  readonly priority: number;
  readonly totalPoints: number;
  readonly remainingPoints: number;
  readonly status: CreditBucketStatus;
  readonly expiresAt: Date | null;
  readonly refundable: boolean;
  readonly unitValueMicros: number;
  readonly createdAt: Date;
}

export interface PlannedAllocation {
  readonly bucketId: BucketId;
  readonly deltaPoints: number;
  readonly unitValueMicros: number;
  readonly revenueCnyMicros: number;
  readonly nextRemainingPoints: number;
  readonly nextStatus: CreditBucketStatus;
}

export function safeMultiplyMicros(pointsAbs: number, unitValueMicros: number): number {
  const product = Math.abs(pointsAbs) * unitValueMicros;
  if (!Number.isSafeInteger(product)) {
    throw AppError.of({ code: 'VALIDATION_FAILED', httpStatus: 422, message: '积分折算微元超出安全整数范围' });
  }
  return product;
}

/** 带符号真实净可用额（允许为负，严禁 MAX(0) 截断） */
export function computeSignedNetAvailable(params: {
  activeBuckets: readonly Pick<CreditBucketForPlan, 'status' | 'remainingPoints' | 'expiresAt'>[];
  heldPoints: number;
  overdraftPoints: number;
  now: Date;
}): number {
  const usableBucketSum = params.activeBuckets
    .filter((b) => b.status === 'ACTIVE' && b.remainingPoints > 0)
    .filter((b) => b.expiresAt === null || b.expiresAt.getTime() > params.now.getTime())
    .reduce((acc, b) => acc + b.remainingPoints, 0);
  return usableBucketSum - params.heldPoints - params.overdraftPoints;
}

/** 跨桶扣减纯函数（PRIORITY_THEN_FEFO） */
export function planBucketDeductions(params: {
  buckets: readonly CreditBucketForPlan[];
  requiredPoints: number;
  now: Date;
  mode: 'STRICT' | 'OVERDRAFT_CAPPED' | 'FORCE_COMMIT';
  currentOverdraftPoints: number;
  overdraftLimitPoints?: number;
}): { allocations: PlannedAllocation[]; overdraftDelta: number; totalRevenueCnyMicros: number } {
  if (params.requiredPoints === 0) {
    return { allocations: [], overdraftDelta: 0, totalRevenueCnyMicros: 0 };
  }

  const eligible = params.buckets
    .filter((b) => b.status === 'ACTIVE' && b.remainingPoints > 0)
    .filter((b) => b.expiresAt === null || b.expiresAt.getTime() > params.now.getTime())
    .sort((a, b) => {
      if (a.priority !== b.priority) return a.priority - b.priority;
      const aExp = a.expiresAt?.getTime() ?? Number.MAX_SAFE_INTEGER;
      const bExp = b.expiresAt?.getTime() ?? Number.MAX_SAFE_INTEGER;
      if (aExp !== bExp) return aExp - bExp;
      return a.createdAt.getTime() - b.createdAt.getTime();
    });

  let remaining = params.requiredPoints;
  let totalRevenueCnyMicros = 0;
  const allocations: PlannedAllocation[] = [];

  for (const bucket of eligible) {
    if (remaining <= 0) break;
    const take = Math.min(bucket.remainingPoints, remaining);
    const rev = safeMultiplyMicros(take, bucket.unitValueMicros);
    const nextRemaining = bucket.remainingPoints - take;
    allocations.push({
      bucketId: bucket.id,
      deltaPoints: -take,
      unitValueMicros: bucket.unitValueMicros,
      revenueCnyMicros: rev,
      nextRemainingPoints: nextRemaining,
      nextStatus: nextRemaining === 0 ? 'DEPLETED' : 'ACTIVE',
    });
    totalRevenueCnyMicros += rev;
    remaining -= take;
  }

  if (remaining > 0) {
    if (params.mode === 'FORCE_COMMIT') {
      return { allocations, overdraftDelta: remaining, totalRevenueCnyMicros };
    }
    const limit = params.overdraftLimitPoints ?? DEFAULT_OVERDRAFT_LIMIT_POINTS;
    if (params.mode === 'OVERDRAFT_CAPPED' && params.currentOverdraftPoints + remaining <= limit) {
      return { allocations, overdraftDelta: remaining, totalRevenueCnyMicros };
    }
    throw AppError.insufficientCredits('算力积分余额不足，请购买加油包或升级套餐', {
      requiredPoints: params.requiredPoints,
      shortfallPoints: remaining,
    });
  }
  return { allocations, overdraftDelta: 0, totalRevenueCnyMicros };
}

/** 消费故障回冲规划纯函数（要求 originalAllocations 按 id ASC 确定性排序） */
export function planConsumptionRefund(params: {
  originalAllocations: readonly { bucketId: BucketId; deductedPoints: number; unitValueMicros: number }[];
  originalOverdraftDelta: number;
  alreadyRefundedPoints: number;
  refundPoints: number;
  bucketsById: ReadonlyMap<BucketId, CreditBucketForPlan>;
  currentOverdraftPoints: number;
  now: Date;
}): {
  originalBucketRestores: { bucketId: BucketId; restorePoints: number; unitValueMicros: number }[];
  reduceOverdraftPoints: number;
  compensationBucketPoints: number;
} {
  const totalConsumed =
    params.originalAllocations.reduce((s, a) => s + a.deductedPoints, 0) + params.originalOverdraftDelta;
  if (params.refundPoints <= 0 || params.alreadyRefundedPoints + params.refundPoints > totalConsumed) {
    throw AppError.of({
      code: 'CREDIT_REFUND_EXCEEDS_CONSUMED',
      httpStatus: 409,
      message: '回冲积分必须大于 0 且累计不得超过原消耗额度',
    });
  }

  let skip = params.alreadyRefundedPoints;
  let toRefund = params.refundPoints;
  const originalBucketRestores: { bucketId: BucketId; restorePoints: number; unitValueMicros: number }[] = [];
  let compensationBucketPoints = 0;
  let reduceOverdraftPoints = 0;

  for (const alloc of params.originalAllocations) {
    if (toRefund <= 0) break;
    if (skip >= alloc.deductedPoints) {
      skip -= alloc.deductedPoints;
      continue;
    }
    const take = Math.min(alloc.deductedPoints - skip, toRefund);
    skip = 0;
    toRefund -= take;

    const bucket = params.bucketsById.get(alloc.bucketId);
    const canRestoreOriginal =
      bucket !== undefined &&
      bucket.status !== 'REVOKED' &&
      bucket.status !== 'EXPIRED' &&
      (bucket.expiresAt === null || bucket.expiresAt.getTime() > params.now.getTime());

    if (canRestoreOriginal) {
      originalBucketRestores.push({ bucketId: alloc.bucketId, restorePoints: take, unitValueMicros: alloc.unitValueMicros });
    } else {
      compensationBucketPoints += take;
    }
  }

  if (toRefund > 0 && params.originalOverdraftDelta > skip) {
    const overdraftSlice = Math.min(params.originalOverdraftDelta - skip, toRefund);
    reduceOverdraftPoints = Math.min(overdraftSlice, params.currentOverdraftPoints);
    compensationBucketPoints += overdraftSlice - reduceOverdraftPoints;
  }

  return { originalBucketRestores, reduceOverdraftPoints, compensationBucketPoints };
}

/** 来源批次双模式回收校验纯函数（P0-3：部分回收保持 ACTIVE，归零才置 REVOKED） */
export function planSourceRevoke(params: {
  mode: 'STRICT_FULL' | 'REVOKE_REMAINING';
  batchBuckets: readonly CreditBucketForPlan[];
  repaidOverdraftPoints: number;
  signedNetAvailable: number;
  now: Date;
}): {
  bucketsToRevoke: {
    bucketId: BucketId;
    revokePoints: number;
    unitValueMicros: number;
    nextRemainingPoints: number;
    nextStatus: 'ACTIVE' | 'REVOKED';
  }[];
  totalRevokePoints: number;
  unrecoverablePoints: number;
} {
  const activeBatchBuckets = params.batchBuckets.filter(
    (b) => b.status === 'ACTIVE' && b.remainingPoints > 0 && (b.expiresAt === null || b.expiresAt.getTime() > params.now.getTime()),
  );
  const sumTotalInBuckets = params.batchBuckets.reduce((s, b) => s + b.totalPoints, 0);
  const sumRemainingActive = activeBatchBuckets.reduce((s, b) => s + b.remainingPoints, 0);
  const grantedTotal = sumTotalInBuckets + params.repaidOverdraftPoints;

  if (params.mode === 'STRICT_FULL') {
    const hasAnyConsumedOrRepaid =
      params.repaidOverdraftPoints > 0 ||
      params.batchBuckets.some((b) => !b.refundable || b.status !== 'ACTIVE' || b.remainingPoints !== b.totalPoints) ||
      sumRemainingActive !== grantedTotal;
    if (hasAnyConsumedOrRepaid) {
      throw AppError.of({
        code: 'CREDIT_BUCKET_ALREADY_CONSUMED',
        httpStatus: 409,
        message: '该来源积分批次已有消耗或已用于偿还透支负债，无法执行 STRICT_FULL 回收',
      });
    }
    if (sumRemainingActive > params.signedNetAvailable) {
      throw AppError.of({
        code: 'CREDIT_INSUFFICIENT_AVAILABLE_FOR_REVOKE',
        httpStatus: 409,
        message: '账户存在在途冻结导致净可用额不足，暂无法回收该批次积分',
      });
    }
    return {
      bucketsToRevoke: activeBatchBuckets.map((b) => ({
        bucketId: b.id,
        revokePoints: b.remainingPoints,
        unitValueMicros: b.unitValueMicros,
        nextRemainingPoints: 0,
        nextStatus: 'REVOKED',
      })),
      totalRevokePoints: sumRemainingActive,
      unrecoverablePoints: 0,
    };
  }

  // REVOKE_REMAINING：仅回收未过期剩余且不超过净可用额；部分回收时保持 ACTIVE 守恒会计恒等式
  let budget = Math.max(0, params.signedNetAvailable);
  const bucketsToRevoke: {
    bucketId: BucketId;
    revokePoints: number;
    unitValueMicros: number;
    nextRemainingPoints: number;
    nextStatus: 'ACTIVE' | 'REVOKED';
  }[] = [];
  let totalRevokePoints = 0;

  for (const b of activeBatchBuckets) {
    if (!b.refundable || budget <= 0) continue;
    const take = Math.min(b.remainingPoints, budget);
    const nextRemaining = b.remainingPoints - take;
    bucketsToRevoke.push({
      bucketId: b.id,
      revokePoints: take,
      unitValueMicros: b.unitValueMicros,
      nextRemainingPoints: nextRemaining,
      nextStatus: nextRemaining === 0 ? 'REVOKED' : 'ACTIVE',
    });
    totalRevokePoints += take;
    budget -= take;
  }

  return {
    bucketsToRevoke,
    totalRevokePoints,
    unrecoverablePoints: Math.max(0, grantedTotal - totalRevokePoints),
  };
}
```

---

## 4. `CreditService` 核心事务编排

**拟新增文件**：`apps/api/src/modules/credit/credit.service.ts`

**修订要点（回应 P0-1~P0-3, P1-1~P1-4）**：
- 所有写提交后携带 PG 递增后的 `nextVersion` 调 `gate.syncAvailable(tenantId, signedNet, nextVersion, ttl)`；
- 冷启动回填改调 `gate.seedIfAbsent`；`holdCredits` 失败/重放改调 `gate.adjustDeltaIfVersion(..., gateVersion)`；
- 抽离 `applyCreditInflowInTx` 供 `grantCredits`（`GRANT`）与正向 `adjustCredits`（`ADJUST`）共用，完整修复重放返回值；
- 补齐 `refundConsumption`、`revokeBySource`（含部分 `ACTIVE` 与 0 点留痕）与 `adjustCredits` 完整事务骨架。

```ts
// 设计示意：apps/api/src/modules/credit/credit.service.ts（完整核心编排骨架）
import { createHash } from 'node:crypto';
import {
  computeSignedNetAvailable,
  DEFAULT_COMPENSATION_TTL_DAYS,
  planBucketDeductions,
  planConsumptionRefund,
  planSourceRevoke,
  type CreditGatePort,
} from '@lingshu/billing';
import type { DistributedLockPort } from '@lingshu/redis';
import { AppError, assertPermission, IdFactory, type BucketId, type LedgerId, type Logger, type TenantContext, type TenantId } from '@lingshu/shared';
import type { CreditStorePort, CreditTxHandle } from './credit.store.js';

function fingerprint(payload: unknown): string {
  return createHash('sha256').update(JSON.stringify(payload)).digest('hex');
}

export function createCreditService(deps: {
  readonly store: CreditStorePort;
  readonly gate: CreditGatePort;
  readonly lock: DistributedLockPort;
  readonly logger: Logger;
  readonly hooks?: CreditEventHooks;
  readonly config: {
    readonly redisAvailTtlSeconds: number;
    readonly maxActiveHoldsPerTenant: number;
    readonly maxSingleHoldPoints: number;
    readonly lowBalanceThresholdPoints: number;
  };
}) {
  /** 在账户 FOR UPDATE 锁内顺手懒核销已到期 ACTIVE 桶（返回更新后的账户快照） */
  async function lazyExpireBuckets(tx: CreditTxHandle, tenantId: TenantId, now: Date) {
    const expiredBuckets = await deps.store.findExpiredActiveBuckets(tx, tenantId, now);
    const account = await deps.store.getLockedAccount(tx, tenantId);
    if (expiredBuckets.length === 0) return { account, expiredPoints: 0 };

    let runningBalance = account.totalRemainingPoints;
    let expiredPoints = 0;

    for (const bucket of expiredBuckets) {
      await deps.store.markBucketExpired(tx, tenantId, bucket.id, now);
      if (bucket.remainingPoints <= 0) continue;

      runningBalance -= bucket.remainingPoints;
      expiredPoints += bucket.remainingPoints;
      const ledgerId = IdFactory.ledger();
      await deps.store.insertLedger(tx, {
        id: ledgerId,
        tenantId,
        idempotencyKey: `sys:expire:${bucket.id}`,
        requestFingerprint: fingerprint({ bucketId: bucket.id, points: bucket.remainingPoints }),
        entryType: 'EXPIRE',
        meterKey: 'credit.bucket_expire',
        deltaPoints: -bucket.remainingPoints,
        overdraftDelta: 0,
        balanceAfterPoints: runningBalance,
        overdraftAfterPoints: account.overdraftPoints,
        costCnyMicros: 0,
        revenueCnyMicros: 0,
        sourceDomain: bucket.sourceDomain,
        sourceType: bucket.sourceType,
        sourceRefId: bucket.sourceRefId,
        meta: { bucketId: bucket.id },
      });
      await deps.store.insertAllocations(tx, [
        {
          id: IdFactory.ledgerAllocation(),
          tenantId,
          ledgerId,
          bucketId: bucket.id,
          deltaPoints: -bucket.remainingPoints,
          unitValueMicros: bucket.unitValueMicros,
          revenueCnyMicros: 0,
        },
      ]);
    }

    if (expiredPoints > 0) {
      const updated = await deps.store.updateAccountSnapshot(tx, tenantId, {
        totalRemainingPoints: runningBalance,
        heldPoints: account.heldPoints,
        overdraftPoints: account.overdraftPoints,
        incrementVersion: true,
      });
      return { account: updated, expiredPoints };
    }
    return { account, expiredPoints: 0 };
  }

  /** P0-2 修复：双检锁 + seedIfAbsent 冷启动回填，严禁覆盖并发新入账 */
  async function backfillRedisIfMissing(ctx: TenantContext): Promise<void> {
    await deps.lock.withLock(
      {
        target: { scope: 'tenant', tenantId: ctx.tenantId, resource: 'credit:backfill' },
        ttlMs: 5_000,
        waitTimeoutMs: 3_000,
        traceId: ctx.traceId,
      },
      async () => {
        if ((await deps.gate.getSnapshot(ctx.tenantId)) !== null) return;
        const { signedNet, version } = await deps.store.withTenantTx(ctx.tenantId, async (tx) => {
          const acc = await deps.store.findAccount(tx, ctx.tenantId);
          if (!acc) return { signedNet: 0, version: 0 };
          const activeBuckets = await deps.store.listActiveBuckets(tx, ctx.tenantId);
          return {
            signedNet: computeSignedNetAvailable({
              activeBuckets,
              heldPoints: acc.heldPoints,
              overdraftPoints: acc.overdraftPoints,
              now: new Date(),
            }),
            version: acc.version,
          };
        });
        await deps.gate.seedIfAbsent(ctx.tenantId, signedNet, version, deps.config.redisAvailTtlSeconds);
      },
    );
  }

  /** 统一入账内部编排（供 grantCredits[GRANT] 与正向 adjustCredits[ADJUST] 复用，回应 P1-1, P1-4） */
  async function applyCreditInflowInTx(
    tx: CreditTxHandle,
    params: {
      tenantId: TenantId;
      points: number;
      inflowEntryType: 'GRANT' | 'ADJUST';
      inflowKeySuffix: 'grant' | 'adjust';
      idempotencyKey: string;
      reqFp: string;
      bucketCategory: CreditBucketCategory;
      priority: number;
      expiresAt: Date | null;
      refundable: boolean;
      unitValueMicros: number;
      sourceDomain: string;
      sourceType: string;
      sourceRefId: string;
      storeId: StoreId | null;
      actorId: UserId;
      meta: Record<string, unknown>;
    },
  ) {
    await deps.store.ensureAndLockAccount(tx, params.tenantId);
    const repayKey = `${params.idempotencyKey}:repay`;
    const inflowKey = `${params.idempotencyKey}:${params.inflowKeySuffix}`;

    const existing = await deps.store.findLedgersByIdempotencyKeys(tx, params.tenantId, [repayKey, inflowKey]);
    if (existing.length > 0) {
      if (existing.some((e) => e.requestFingerprint !== params.reqFp)) {
        throw AppError.conflict('幂等键已存在且入账参数不一致', 'BILLING_IDEMPOTENCY_CONFLICT');
      }
      const repayRow = existing.find((e) => e.idempotencyKey === repayKey);
      const inflowRow = existing.find((e) => e.idempotencyKey === inflowKey);
      const lastRow = inflowRow ?? repayRow!;
      return {
        repaidOverdraftPoints: repayRow?.deltaPoints ?? 0,
        grantedBucketPoints: inflowRow?.deltaPoints ?? 0,
        bucketId: (inflowRow?.meta?.bucketId as BucketId | undefined) ?? undefined,
        repayLedgerId: repayRow?.id,
        inflowLedgerId: inflowRow?.id,
        balanceAfterPoints: lastRow.balanceAfterPoints,
        overdraftAfterPoints: lastRow.overdraftAfterPoints,
        replayed: true,
        syncPayload: null as { signedNet: number; version: number } | null,
      };
    }

    const now = new Date();
    const { account: locked } = await lazyExpireBuckets(tx, params.tenantId, now);

    const repayPoints = Math.min(params.points, locked.overdraftPoints);
    const nextOverdraft = locked.overdraftPoints - repayPoints;
    let nextBalance = locked.totalRemainingPoints;
    let repayLedgerId: LedgerId | undefined;

    if (repayPoints > 0) {
      repayLedgerId = IdFactory.ledger();
      await deps.store.insertLedger(tx, {
        id: repayLedgerId,
        tenantId: params.tenantId,
        idempotencyKey: repayKey,
        requestFingerprint: params.reqFp,
        entryType: 'OVERDRAFT_REPAY',
        meterKey: 'credit.overdraft_repay',
        deltaPoints: repayPoints,
        overdraftDelta: -repayPoints,
        balanceAfterPoints: nextBalance,
        overdraftAfterPoints: nextOverdraft,
        costCnyMicros: 0,
        revenueCnyMicros: 0,
        sourceDomain: params.sourceDomain,
        sourceType: params.sourceType,
        sourceRefId: params.sourceRefId,
        storeId: params.storeId,
        actorId: params.actorId,
        meta: params.meta,
      });
    }

    const netBucketPoints = params.points - repayPoints;
    let bucketId: BucketId | undefined;
    let inflowLedgerId: LedgerId | undefined;

    if (netBucketPoints > 0) {
      bucketId = IdFactory.bucket();
      inflowLedgerId = IdFactory.ledger();
      nextBalance += netBucketPoints;

      await deps.store.insertBucket(tx, {
        id: bucketId,
        tenantId: params.tenantId,
        bucketCategory: params.bucketCategory,
        priority: params.priority,
        totalPoints: netBucketPoints,
        remainingPoints: netBucketPoints,
        status: 'ACTIVE',
        expiresAt: params.expiresAt,
        refundable: params.refundable,
        unitValueMicros: params.unitValueMicros,
        sourceDomain: params.sourceDomain,
        sourceType: params.sourceType,
        sourceRefId: params.sourceRefId,
        storeId: params.storeId,
        actorId: params.actorId,
        meta: params.meta,
      });

      await deps.store.insertLedger(tx, {
        id: inflowLedgerId,
        tenantId: params.tenantId,
        idempotencyKey: inflowKey,
        requestFingerprint: params.reqFp,
        entryType: params.inflowEntryType,
        meterKey: params.inflowEntryType === 'ADJUST' ? 'credit.admin_adjust' : `credit.grant.${params.sourceDomain}`,
        deltaPoints: netBucketPoints,
        overdraftDelta: 0,
        balanceAfterPoints: nextBalance,
        overdraftAfterPoints: nextOverdraft,
        costCnyMicros: 0,
        revenueCnyMicros: 0,
        sourceDomain: params.sourceDomain,
        sourceType: params.sourceType,
        sourceRefId: params.sourceRefId,
        storeId: params.storeId,
        actorId: params.actorId,
        meta: { ...params.meta, bucketId, repaidOverdraftPoints: repayPoints },
      });

      await deps.store.insertAllocations(tx, [
        {
          id: IdFactory.ledgerAllocation(),
          tenantId: params.tenantId,
          ledgerId: inflowLedgerId,
          bucketId,
          deltaPoints: netBucketPoints,
          unitValueMicros: params.unitValueMicros,
          revenueCnyMicros: 0,
        },
      ]);
    }

    const updatedAccount = await deps.store.updateAccountSnapshot(tx, params.tenantId, {
      totalRemainingPoints: nextBalance,
      heldPoints: locked.heldPoints,
      overdraftPoints: nextOverdraft,
      incrementVersion: true,
    });
    const activeBuckets = await deps.store.listActiveBuckets(tx, params.tenantId);
    const signedNet = computeSignedNetAvailable({
      activeBuckets,
      heldPoints: updatedAccount.heldPoints,
      overdraftPoints: updatedAccount.overdraftPoints,
      now,
    });

    return {
      repaidOverdraftPoints: repayPoints,
      grantedBucketPoints: netBucketPoints,
      bucketId,
      repayLedgerId,
      inflowLedgerId,
      balanceAfterPoints: nextBalance,
      overdraftAfterPoints: nextOverdraft,
      replayed: false,
      syncPayload: { signedNet, version: updatedAccount.version },
    };
  }

  /** 用例 2：双层防穿仓预冻结（P0-1 版本守卫同步 + 条件回补） */
  async function holdCredits(ctx: TenantContext, input: HoldCreditsInput) {
    if (input.estimatedPoints > deps.config.maxSingleHoldPoints) {
      throw AppError.of({ code: 'CREDIT_HOLD_LIMIT_EXCEEDED', httpStatus: 429, message: '单次预冻结超过上限' });
    }
    const overdraftLimit = input.allowOverdraft ? (input.overdraftLimitPoints ?? 50) : 0;
    const minAllowedBalance = -overdraftLimit;
    const reqFp = fingerprint({
      estimatedPoints: input.estimatedPoints,
      meterKey: input.meterKey,
      allowOverdraft: Boolean(input.allowOverdraft),
      overdraftLimit,
    });

    let gateRes = await deps.gate.tryHold({
      tenantId: ctx.tenantId,
      estimatedPoints: input.estimatedPoints,
      minAllowedBalance,
      ttlSeconds: deps.config.redisAvailTtlSeconds,
    });
    if (gateRes.status === 'CACHE_MISS') {
      await backfillRedisIfMissing(ctx);
      gateRes = await deps.gate.tryHold({
        tenantId: ctx.tenantId,
        estimatedPoints: input.estimatedPoints,
        minAllowedBalance,
        ttlSeconds: deps.config.redisAvailTtlSeconds,
      });
    }
    if (gateRes.status !== 'OK') {
      throw AppError.insufficientCredits('算力积分不足，无法启动任务');
    }

    const gateVersion = gateRes.gateVersion;
    try {
      const txOut = await deps.store.withTenantTx(ctx.tenantId, async (tx) => {
        const account = await deps.store.ensureAndLockAccount(tx, ctx.tenantId);
        const existingHold = await deps.store.findHoldByIdempotencyKey(tx, ctx.tenantId, input.idempotencyKey);
        if (existingHold) {
          if (existingHold.requestFingerprint !== reqFp) {
            throw AppError.conflict('预冻结幂等键冲突', 'BILLING_IDEMPOTENCY_CONFLICT');
          }
          return { hold: existingHold, replayed: true, syncPayload: null as { signedNet: number; version: number } | null };
        }
        if (account.status === 'FROZEN') {
          throw AppError.of({ code: 'CREDIT_ACCOUNT_FROZEN', httpStatus: 403, message: '积分账户已风控冻结' });
        }
        if ((await deps.store.countActiveHolds(tx, ctx.tenantId)) >= deps.config.maxActiveHoldsPerTenant) {
          throw AppError.of({ code: 'CREDIT_HOLD_LIMIT_EXCEEDED', httpStatus: 429, retryable: true, message: '并发在途任务已达上限' });
        }

        const now = new Date();
        const activeBuckets = await deps.store.listActiveBuckets(tx, ctx.tenantId);
        const signedNetBefore = computeSignedNetAvailable({
          activeBuckets,
          heldPoints: account.heldPoints,
          overdraftPoints: account.overdraftPoints,
          now,
        });
        if (signedNetBefore - input.estimatedPoints < minAllowedBalance) {
          throw AppError.insufficientCredits('算力积分不足，无法启动任务');
        }

        const ttlSeconds = Math.min(Math.max(input.ttlSeconds ?? 900, 30), 86_400);
        const hold = await deps.store.insertHold(tx, {
          id: input.holdId ?? IdFactory.hold(),
          tenantId: ctx.tenantId,
          idempotencyKey: input.idempotencyKey,
          requestFingerprint: reqFp,
          meterKey: input.meterKey,
          estimatedPoints: input.estimatedPoints,
          status: 'HELD',
          allowOverdraft: Boolean(input.allowOverdraft),
          overdraftLimitPoints: overdraftLimit,
          expiresAt: new Date(now.getTime() + ttlSeconds * 1000),
          storeId: input.storeId ?? ctx.storeId ?? null,
          actorId: input.actorId ?? ctx.userId,
          bizRefId: input.bizRefId ?? null,
          meta: input.meta ?? {},
        });
        const updatedAcc = await deps.store.updateAccountSnapshot(tx, ctx.tenantId, {
          totalRemainingPoints: account.totalRemainingPoints,
          heldPoints: account.heldPoints + input.estimatedPoints,
          overdraftPoints: account.overdraftPoints,
          incrementVersion: true,
        });
        return {
          hold,
          replayed: false,
          syncPayload: { signedNet: signedNetBefore - input.estimatedPoints, version: updatedAcc.version },
        };
      });

      if (txOut.replayed) {
        await deps.gate.adjustDeltaIfVersion(ctx.tenantId, input.estimatedPoints, gateVersion, deps.config.redisAvailTtlSeconds);
      } else if (txOut.syncPayload) {
        await deps.gate.syncAvailable(ctx.tenantId, txOut.syncPayload.signedNet, txOut.syncPayload.version, deps.config.redisAvailTtlSeconds);
      }
      return { holdId: txOut.hold.id, estimatedPoints: txOut.hold.estimatedPoints, expiresAt: txOut.hold.expiresAt, replayed: txOut.replayed };
    } catch (err) {
      await deps.gate
        .adjustDeltaIfVersion(ctx.tenantId, input.estimatedPoints, gateVersion, deps.config.redisAvailTtlSeconds)
        .catch((e) => deps.logger.error({ err: e, tenantId: ctx.tenantId }, 'Hold 失败版本守卫回补异常'));
      throw err;
    }
  }

  /** 用例 3：commitHold 重放校验 actualPoints 冲突 + 返回 allocations + 带版本同步（回应 P1-2） */
  async function commitHold(ctx: TenantContext, input: CommitHoldInput) {
    const txOut = await deps.store.withTenantTx(ctx.tenantId, async (tx) => {
      await deps.store.ensureAndLockAccount(tx, ctx.tenantId);
      const hold = await deps.store.findHoldById(tx, ctx.tenantId, input.holdId);
      if (!hold) throw AppError.of({ code: 'CREDIT_HOLD_NOT_FOUND', httpStatus: 404, message: '预冻结记录不存在' });

      if (hold.status === 'COMMITTED') {
        if (hold.actualPoints !== input.actualPoints) {
          throw AppError.conflict('预冻结结算幂等重放实耗点数不一致', 'BILLING_IDEMPOTENCY_CONFLICT');
        }
        const ledger = await deps.store.findLedgerById(tx, ctx.tenantId, hold.ledgerId!);
        const allocations = await deps.store.listAllocationsByLedgerId(tx, ctx.tenantId, hold.ledgerId!); // ORDER BY id ASC
        return { replayed: true, hold, ledger: ledger!, allocations, syncPayload: null as { signedNet: number; version: number } | null };
      }
      if (hold.status === 'RELEASED') {
        throw AppError.of({ code: 'CREDIT_HOLD_ALREADY_RELEASED', httpStatus: 409, message: '预冻结单已释放' });
      }

      const now = new Date();
      const { account: locked } = await lazyExpireBuckets(tx, ctx.tenantId, now);
      const isLateCommit = hold.status === 'EXPIRED';
      const nextHeld = isLateCommit ? locked.heldPoints : Math.max(0, locked.heldPoints - hold.estimatedPoints);
      const activeBuckets = await deps.store.listActiveBuckets(tx, ctx.tenantId);

      const plan = planBucketDeductions({
        buckets: activeBuckets,
        requiredPoints: input.actualPoints,
        now,
        mode: 'FORCE_COMMIT',
        currentOverdraftPoints: locked.overdraftPoints,
      });

      let bucketDeductedSum = 0;
      for (const a of plan.allocations) {
        bucketDeductedSum += Math.abs(a.deltaPoints);
        await deps.store.updateBucketBalance(tx, ctx.tenantId, a.bucketId, a.nextRemainingPoints, a.nextStatus);
      }
      const nextBalance = locked.totalRemainingPoints - bucketDeductedSum;
      const nextOverdraft = locked.overdraftPoints + plan.overdraftDelta;
      const ledgerId = IdFactory.ledger();

      const ledger = await deps.store.insertLedger(tx, {
        id: ledgerId,
        tenantId: ctx.tenantId,
        idempotencyKey: `hold:commit:${hold.id}`,
        requestFingerprint: fingerprint({ holdId: hold.id, actualPoints: input.actualPoints }),
        entryType: 'CONSUME',
        meterKey: input.meterKey ?? hold.meterKey,
        deltaPoints: -input.actualPoints,
        overdraftDelta: plan.overdraftDelta,
        balanceAfterPoints: nextBalance,
        overdraftAfterPoints: nextOverdraft,
        costCnyMicros: input.costCnyMicros,
        revenueCnyMicros: plan.totalRevenueCnyMicros,
        holdId: hold.id,
        storeId: hold.storeId,
        actorId: hold.actorId,
        meta: { ...(input.meta ?? {}), lateCommitted: isLateCommit },
      });
      if (plan.allocations.length > 0) {
        await deps.store.insertAllocations(
          tx,
          plan.allocations.map((a) => ({
            id: IdFactory.ledgerAllocation(),
            tenantId: ctx.tenantId,
            ledgerId,
            bucketId: a.bucketId,
            deltaPoints: a.deltaPoints,
            unitValueMicros: a.unitValueMicros,
            revenueCnyMicros: a.revenueCnyMicros,
          })),
        );
      }
      await deps.store.markHoldCommitted(tx, ctx.tenantId, {
        holdId: hold.id,
        actualPoints: input.actualPoints,
        ledgerId,
        lateCommitted: isLateCommit,
        settledAt: now,
      });
      const updatedAcc = await deps.store.updateAccountSnapshot(tx, ctx.tenantId, {
        totalRemainingPoints: nextBalance,
        heldPoints: nextHeld,
        overdraftPoints: nextOverdraft,
        incrementVersion: true,
      });

      const remainingActive = await deps.store.listActiveBuckets(tx, ctx.tenantId);
      const signedNet = computeSignedNetAvailable({
        activeBuckets: remainingActive,
        heldPoints: nextHeld,
        overdraftPoints: nextOverdraft,
        now,
      });
      return {
        replayed: false,
        hold,
        ledger,
        allocations: plan.allocations,
        lateCommitted: isLateCommit,
        syncPayload: { signedNet, version: updatedAcc.version },
      };
    });

    if (!txOut.replayed && txOut.syncPayload) {
      await deps.gate.syncAvailable(ctx.tenantId, txOut.syncPayload.signedNet, txOut.syncPayload.version, deps.config.redisAvailTtlSeconds);
    }
    return txOut;
  }

  /** 用例 4：消费回冲（原桶恢复 + 透支冲减 + 7 天补偿桶，回应 P1-3） */
  async function refundConsumption(ctx: TenantContext, input: RefundConsumptionInput) {
    const reqFp = fingerprint({ originalLedgerId: input.originalLedgerId, refundPoints: input.refundPoints ?? null });
    const txOut = await deps.store.withTenantTx(ctx.tenantId, async (tx) => {
      await deps.store.ensureAndLockAccount(tx, ctx.tenantId);
      const existing = await deps.store.findLedgerByIdempotencyKey(tx, ctx.tenantId, input.idempotencyKey);
      if (existing) {
        if (existing.requestFingerprint !== reqFp) throw AppError.conflict('回冲幂等键冲突', 'BILLING_IDEMPOTENCY_CONFLICT');
        const allocations = await deps.store.listAllocationsByLedgerId(tx, ctx.tenantId, existing.id);
        return { replayed: true, ledger: existing, allocations, syncPayload: null as { signedNet: number; version: number } | null };
      }

      const now = new Date();
      const { account: locked } = await lazyExpireBuckets(tx, ctx.tenantId, now);
      const origLedger = await deps.store.findLedgerById(tx, ctx.tenantId, input.originalLedgerId);
      if (!origLedger || origLedger.entryType !== 'CONSUME') {
        throw AppError.notFound('原消费流水不存在');
      }

      // 强制 ORDER BY id ASC 保证连续多次部分回冲顺序确定性
      const origAllocs = await deps.store.listAllocationsByLedgerId(tx, ctx.tenantId, origLedger.id);
      const alreadyRefunded = await deps.store.sumRefundedByRelatedLedgerId(tx, ctx.tenantId, origLedger.id);
      const totalConsumed = Math.abs(origLedger.deltaPoints);
      const effectiveRefundPoints = input.refundPoints ?? totalConsumed - alreadyRefunded;

      const bucketsById = await deps.store.findBucketsByIds(tx, ctx.tenantId, origAllocs.map((a) => a.bucketId));
      const plan = planConsumptionRefund({
        originalAllocations: origAllocs.map((a) => ({
          bucketId: a.bucketId,
          deductedPoints: Math.abs(a.deltaPoints),
          unitValueMicros: a.unitValueMicros,
        })),
        originalOverdraftDelta: origLedger.overdraftDelta,
        alreadyRefundedPoints: alreadyRefunded,
        refundPoints: effectiveRefundPoints,
        bucketsById,
        currentOverdraftPoints: locked.overdraftPoints,
        now,
      });

      const refundAllocs: { id: LedgerAllocationId; tenantId: TenantId; ledgerId: LedgerId; bucketId: BucketId; deltaPoints: number; unitValueMicros: number; revenueCnyMicros: number }[] = [];
      const ledgerId = IdFactory.ledger();
      let addedToBuckets = 0;

      for (const r of plan.originalBucketRestores) {
        const b = bucketsById.get(r.bucketId)!;
        // DEPLETED 原桶恢复点数后须切回 ACTIVE
        await deps.store.updateBucketBalance(tx, ctx.tenantId, r.bucketId, b.remainingPoints + r.restorePoints, 'ACTIVE');
        addedToBuckets += r.restorePoints;
        refundAllocs.push({
          id: IdFactory.ledgerAllocation(),
          tenantId: ctx.tenantId,
          ledgerId,
          bucketId: r.bucketId,
          deltaPoints: r.restorePoints,
          unitValueMicros: r.unitValueMicros,
          revenueCnyMicros: 0,
        });
      }

      let compensationBucketId: BucketId | undefined;
      if (plan.compensationBucketPoints > 0) {
        compensationBucketId = IdFactory.bucket();
        const ttlDays = input.compensationTtlDays ?? DEFAULT_COMPENSATION_TTL_DAYS;
        await deps.store.insertBucket(tx, {
          id: compensationBucketId,
          tenantId: ctx.tenantId,
          bucketCategory: 'COMPENSATION',
          priority: 1,
          totalPoints: plan.compensationBucketPoints,
          remainingPoints: plan.compensationBucketPoints,
          status: 'ACTIVE',
          expiresAt: new Date(now.getTime() + ttlDays * 86_400_000),
          refundable: false,
          unitValueMicros: 0,
          sourceDomain: 'credit_refund',
          sourceType: 'COMPENSATION',
          sourceRefId: origLedger.id,
          storeId: origLedger.storeId,
          actorId: ctx.userId,
          meta: { originalLedgerId: origLedger.id, reason: input.reason },
        });
        addedToBuckets += plan.compensationBucketPoints;
        refundAllocs.push({
          id: IdFactory.ledgerAllocation(),
          tenantId: ctx.tenantId,
          ledgerId,
          bucketId: compensationBucketId,
          deltaPoints: plan.compensationBucketPoints,
          unitValueMicros: 0,
          revenueCnyMicros: 0,
        });
      }

      // 恒等式校验：Δ(totalRemaining - overdraft) = +addedToBuckets - (-reduceOverdraft) = +effectiveRefundPoints
      const nextBalance = locked.totalRemainingPoints + addedToBuckets;
      const nextOverdraft = locked.overdraftPoints - plan.reduceOverdraftPoints;
      const ledger = await deps.store.insertLedger(tx, {
        id: ledgerId,
        tenantId: ctx.tenantId,
        idempotencyKey: input.idempotencyKey,
        requestFingerprint: reqFp,
        entryType: 'REFUND',
        meterKey: origLedger.meterKey,
        deltaPoints: effectiveRefundPoints,
        overdraftDelta: -plan.reduceOverdraftPoints,
        balanceAfterPoints: nextBalance,
        overdraftAfterPoints: nextOverdraft,
        costCnyMicros: 0,
        revenueCnyMicros: 0,
        relatedLedgerId: origLedger.id,
        storeId: origLedger.storeId,
        actorId: ctx.userId,
        meta: { ...(input.meta ?? {}), reason: input.reason, compensationBucketId },
      });
      if (refundAllocs.length > 0) await deps.store.insertAllocations(tx, refundAllocs);

      const updatedAcc = await deps.store.updateAccountSnapshot(tx, ctx.tenantId, {
        totalRemainingPoints: nextBalance,
        heldPoints: locked.heldPoints,
        overdraftPoints: nextOverdraft,
        incrementVersion: true,
      });
      const activeBuckets = await deps.store.listActiveBuckets(tx, ctx.tenantId);
      const signedNet = computeSignedNetAvailable({
        activeBuckets,
        heldPoints: updatedAcc.heldPoints,
        overdraftPoints: updatedAcc.overdraftPoints,
        now,
      });
      return { replayed: false, ledger, allocations: refundAllocs, syncPayload: { signedNet, version: updatedAcc.version } };
    });

    if (!txOut.replayed && txOut.syncPayload) {
      await deps.gate.syncAvailable(ctx.tenantId, txOut.syncPayload.signedNet, txOut.syncPayload.version, deps.config.redisAvailTtlSeconds);
    }
    return txOut;
  }

  /** 用例 5：来源批次双模式回收（支持外部 tx + 部分回收保 ACTIVE + 0 点留痕保幂等，回应 P0-3, P1-1） */
  async function revokeBySource(ctx: TenantContext, input: RevokeBySourceInput) {
    const reqFp = fingerprint({ sourceDomain: input.sourceDomain, sourceRefId: input.sourceRefId, mode: input.mode });
    const runInTx = async (tx: CreditTxHandle) => {
      await deps.store.ensureAndLockAccount(tx, ctx.tenantId);
      const existing = await deps.store.findLedgerByIdempotencyKey(tx, ctx.tenantId, input.idempotencyKey);
      if (existing) {
        if (existing.requestFingerprint !== reqFp) throw AppError.conflict('回收幂等键冲突', 'BILLING_IDEMPOTENCY_CONFLICT');
        return {
          ledgerId: existing.id,
          revokedPoints: Math.abs(existing.deltaPoints),
          unrecoverablePoints: Number(existing.meta?.unrecoverablePoints ?? 0),
          replayed: true,
          syncPayload: null as { signedNet: number; version: number } | null,
        };
      }

      const now = new Date();
      const { account: locked } = await lazyExpireBuckets(tx, ctx.tenantId, now);
      const batchBuckets = await deps.store.findBucketsBySource(tx, ctx.tenantId, input.sourceDomain, input.sourceRefId);
      const repaidOverdraftPoints = await deps.store.sumOverdraftRepaidBySource(tx, ctx.tenantId, input.sourceDomain, input.sourceRefId);
      const activeBuckets = await deps.store.listActiveBuckets(tx, ctx.tenantId);
      const signedNetBefore = computeSignedNetAvailable({
        activeBuckets,
        heldPoints: locked.heldPoints,
        overdraftPoints: locked.overdraftPoints,
        now,
      });

      const plan = planSourceRevoke({
        mode: input.mode,
        batchBuckets,
        repaidOverdraftPoints,
        signedNetAvailable: signedNetBefore,
        now,
      });

      const ledgerId = IdFactory.ledger();
      for (const item of plan.bucketsToRevoke) {
        await deps.store.updateBucketBalance(tx, ctx.tenantId, item.bucketId, item.nextRemainingPoints, item.nextStatus);
      }

      const nextBalance = locked.totalRemainingPoints - plan.totalRevokePoints;
      // 即使 totalRevokePoints === 0 也写 REVOKE(0) 流水留痕，确保幂等重放与参数冲突检测闭环
      await deps.store.insertLedger(tx, {
        id: ledgerId,
        tenantId: ctx.tenantId,
        idempotencyKey: input.idempotencyKey,
        requestFingerprint: reqFp,
        entryType: 'REVOKE',
        meterKey: `credit.revoke.${input.sourceDomain}`,
        deltaPoints: -plan.totalRevokePoints,
        overdraftDelta: 0,
        balanceAfterPoints: nextBalance,
        overdraftAfterPoints: locked.overdraftPoints,
        costCnyMicros: 0,
        revenueCnyMicros: 0,
        sourceDomain: input.sourceDomain,
        sourceType: input.mode,
        sourceRefId: input.sourceRefId,
        actorId: ctx.userId,
        meta: { ...(input.meta ?? {}), reason: input.reason, unrecoverablePoints: plan.unrecoverablePoints },
      });
      if (plan.bucketsToRevoke.length > 0) {
        await deps.store.insertAllocations(
          tx,
          plan.bucketsToRevoke.map((item) => ({
            id: IdFactory.ledgerAllocation(),
            tenantId: ctx.tenantId,
            ledgerId,
            bucketId: item.bucketId,
            deltaPoints: -item.revokePoints,
            unitValueMicros: item.unitValueMicros,
            revenueCnyMicros: 0,
          })),
        );
      }

      const updatedAcc = await deps.store.updateAccountSnapshot(tx, ctx.tenantId, {
        totalRemainingPoints: nextBalance,
        heldPoints: locked.heldPoints,
        overdraftPoints: locked.overdraftPoints,
        incrementVersion: plan.totalRevokePoints > 0,
      });
      return {
        ledgerId,
        revokedPoints: plan.totalRevokePoints,
        unrecoverablePoints: plan.unrecoverablePoints,
        replayed: false,
        syncPayload: { signedNet: signedNetBefore - plan.totalRevokePoints, version: updatedAcc.version },
      };
    };

    const txOut = input.tx ? await runInTx(input.tx) : await deps.store.withTenantTx(ctx.tenantId, runInTx);
    const afterCommit = async () => {
      if (txOut.syncPayload) {
        await deps.gate.syncAvailable(ctx.tenantId, txOut.syncPayload.signedNet, txOut.syncPayload.version, deps.config.redisAvailTtlSeconds);
      }
    };
    if (!input.tx && !txOut.replayed) {
      await afterCommit().catch((err) => deps.logger.warn({ err, tenantId: ctx.tenantId }, 'revokeBySource 刷新 Redis 失败'));
    }
    return { ...txOut, afterCommit };
  }

  /** 用例 6：管理端防穿仓人工调账（正向用 ADJUST 流水，负向校验净可用额，同事务写 audit_logs，回应 P1-4） */
  async function adjustCredits(adminCtx: TenantContext, input: AdjustCreditsInput) {
    assertPermission(adminCtx, 'admin.billing.adjust', '仅平台管理员可执行人工积分调账');
    const reqFp = fingerprint({ tenantId: input.tenantId, deltaPoints: input.deltaPoints, reason: input.reason });

    const txOut = await deps.store.withTenantTx(input.tenantId, async (tx) => {
      if (input.deltaPoints > 0) {
        const res = await applyCreditInflowInTx(tx, {
          tenantId: input.tenantId,
          points: input.deltaPoints,
          inflowEntryType: 'ADJUST',
          inflowKeySuffix: 'adjust',
          idempotencyKey: input.idempotencyKey,
          reqFp,
          bucketCategory: input.bucketCategory ?? 'CUSTOM',
          priority: input.priority ?? 2,
          expiresAt: input.expiresAt ?? null,
          refundable: input.refundable ?? false,
          unitValueMicros: input.unitValueMicros ?? 0,
          sourceDomain: 'admin_adjust',
          sourceType: 'MANUAL_ADJUST',
          sourceRefId: input.idempotencyKey,
          storeId: null,
          actorId: adminCtx.userId,
          meta: { reason: input.reason },
        });
        if (!res.replayed) {
          await deps.store.appendAuditLog(tx, {
            tenantId: input.tenantId,
            actorUserId: adminCtx.userId,
            action: 'credit.adjust',
            targetType: 'credit_account',
            targetId: input.tenantId,
            traceId: adminCtx.traceId,
            afterSnapshot: { deltaPoints: input.deltaPoints, reason: input.reason, balanceAfterPoints: res.balanceAfterPoints },
          });
        }
        return res;
      }

      // 负向调账：扣减额不得超过扣除在途 heldPoints 后的净可用额
      await deps.store.ensureAndLockAccount(tx, input.tenantId);
      const existing = await deps.store.findLedgerByIdempotencyKey(tx, input.tenantId, input.idempotencyKey);
      if (existing) {
        if (existing.requestFingerprint !== reqFp) throw AppError.conflict('调账幂等键冲突', 'BILLING_IDEMPOTENCY_CONFLICT');
        return { replayed: true, ledgerId: existing.id, balanceAfterPoints: existing.balanceAfterPoints, overdraftAfterPoints: existing.overdraftAfterPoints, syncPayload: null };
      }

      const now = new Date();
      const { account: locked } = await lazyExpireBuckets(tx, input.tenantId, now);
      const activeBuckets = await deps.store.listActiveBuckets(tx, input.tenantId);
      const signedNetBefore = computeSignedNetAvailable({
        activeBuckets,
        heldPoints: locked.heldPoints,
        overdraftPoints: locked.overdraftPoints,
        now,
      });
      const deductAbs = Math.abs(input.deltaPoints);
      if (deductAbs > signedNetBefore) {
        throw AppError.of({
          code: 'CREDIT_INSUFFICIENT_BALANCE_FOR_ADJUST',
          httpStatus: 409,
          message: '扣除在途冻结后的净可用积分不足，拒绝负向调账',
        });
      }

      const plan = planBucketDeductions({
        buckets: activeBuckets,
        requiredPoints: deductAbs,
        now,
        mode: 'STRICT',
        currentOverdraftPoints: locked.overdraftPoints,
      });
      for (const a of plan.allocations) {
        await deps.store.updateBucketBalance(tx, input.tenantId, a.bucketId, a.nextRemainingPoints, a.nextStatus);
      }

      const nextBalance = locked.totalRemainingPoints - deductAbs;
      const ledgerId = IdFactory.ledger();
      await deps.store.insertLedger(tx, {
        id: ledgerId,
        tenantId: input.tenantId,
        idempotencyKey: input.idempotencyKey,
        requestFingerprint: reqFp,
        entryType: 'ADJUST',
        meterKey: 'credit.admin_adjust',
        deltaPoints: -deductAbs,
        overdraftDelta: 0,
        balanceAfterPoints: nextBalance,
        overdraftAfterPoints: locked.overdraftPoints,
        costCnyMicros: 0,
        revenueCnyMicros: 0,
        actorId: adminCtx.userId,
        meta: { reason: input.reason },
      });
      await deps.store.insertAllocations(
        tx,
        plan.allocations.map((a) => ({
          id: IdFactory.ledgerAllocation(),
          tenantId: input.tenantId,
          ledgerId,
          bucketId: a.bucketId,
          deltaPoints: a.deltaPoints,
          unitValueMicros: a.unitValueMicros,
          revenueCnyMicros: 0,
        })),
      );
      const updatedAcc = await deps.store.updateAccountSnapshot(tx, input.tenantId, {
        totalRemainingPoints: nextBalance,
        heldPoints: locked.heldPoints,
        overdraftPoints: locked.overdraftPoints,
        incrementVersion: true,
      });
      await deps.store.appendAuditLog(tx, {
        tenantId: input.tenantId,
        actorUserId: adminCtx.userId,
        action: 'credit.adjust',
        targetType: 'credit_account',
        targetId: input.tenantId,
        traceId: adminCtx.traceId,
        beforeSnapshot: { totalRemainingPoints: locked.totalRemainingPoints },
        afterSnapshot: { totalRemainingPoints: nextBalance, deltaPoints: input.deltaPoints, reason: input.reason },
      });
      return {
        replayed: false,
        ledgerId,
        balanceAfterPoints: nextBalance,
        overdraftAfterPoints: locked.overdraftPoints,
        syncPayload: { signedNet: signedNetBefore - deductAbs, version: updatedAcc.version },
      };
    });

    if (!txOut.replayed && txOut.syncPayload) {
      await deps.gate.syncAvailable(input.tenantId, txOut.syncPayload.signedNet, txOut.syncPayload.version, deps.config.redisAvailTtlSeconds);
    }
    return txOut;
  }

  return { holdCredits, commitHold, refundConsumption, revokeBySource, adjustCredits };
}
```

---

## 5. 三大后台守护任务

**拟新增文件**：`apps/api/src/modules/credit/credit-maintenance.jobs.ts`

**修订要点（回应 P1-5）**：`HoldExpirySweepJob` 仅在 `releasedSum > 0` 时调用带版本号的 `syncAvailable`，避免并发已被 `commitHold` 消费的空释放无效写 Redis。

```ts
// 设计示意：apps/api/src/modules/credit/credit-maintenance.jobs.ts（核心修订片段）
const syncPayload = await deps.store.withTenantTx(tenantId, async (tx) => {
  const acc = await deps.store.ensureAndLockAccount(tx, tenantId);
  let releasedSum = 0;
  for (const h of holds) {
    const updated = await deps.store.markHoldExpiredIfStillHeld(tx, tenantId, h.holdId, now);
    if (updated) {
      releasedSum += updated.estimatedPoints;
      expiredCount += 1;
    }
  }
  if (releasedSum === 0) return null; // P1-5：无实际释放则不更新版本与 Redis

  const nextHeld = Math.max(0, acc.heldPoints - releasedSum);
  const updatedAcc = await deps.store.updateAccountSnapshot(tx, tenantId, {
    totalRemainingPoints: acc.totalRemainingPoints,
    heldPoints: nextHeld,
    overdraftPoints: acc.overdraftPoints,
    incrementVersion: true,
  });
  const activeBuckets = await deps.store.listActiveBuckets(tx, tenantId);
  const signedNet = computeSignedNetAvailable({
    activeBuckets,
    heldPoints: nextHeld,
    overdraftPoints: acc.overdraftPoints,
    now,
  });
  return { signedNet, version: updatedAcc.version };
});

if (syncPayload) {
  await deps.gate.syncAvailable(tenantId, syncPayload.signedNet, syncPayload.version, deps.redisAvailTtlSeconds);
}
```
