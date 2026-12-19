import { addCalendarMonths, buildTenantEntitlementsSnapshot } from '@lingshu/billing';
import type { LockHandle } from '@lingshu/redis';
import {
  bucketCursorAdvanced,
  CursorStalledError,
  LostLockError,
  SUBSCRIPTION_BIZ_DOMAIN,
  SYSTEM_SUBSCRIPTION_ACTOR_ID,
  type PgTimestamptz,
  type TenantContext,
  type TenantId,
  type TraceId,
} from '@lingshu/shared';
import type { CreditQueryPort } from '../credit/credit-query.port.js';
import type { CreditService } from '../credit/credit.service.js';
import type { CreditExpireClock, ExpiredBucketCursorRow } from '../credit/domain/credit.types.js';
import { addDays, extractPlanQuotaOverride } from './domain/subscription.types.js';
import type { SubscriptionStore } from './subscription.store.js';
import type { TenantTx } from '@lingshu/db';

export interface CarryoverWindow {
  readonly freezeAt: PgTimestamptz;
  readonly expiredAfter: PgTimestamptz;
  readonly expireNow: CreditExpireClock;
  readonly businessNow: Date;
  readonly tenantIds: readonly TenantId[] | undefined;
}

type BucketCursor = { readonly expiresAt: PgTimestamptz; readonly id: string };

export function carryoverSourceFilter(
  window: CarryoverWindow,
  after: BucketCursor | null,
  limit?: number,
) {
  return {
    sourceDomain: SUBSCRIPTION_BIZ_DOMAIN,
    sourceType: 'PLAN_MONTHLY_GRANT',
    expiredAfter: window.expiredAfter,
    expiredBefore: window.freezeAt,
    excludeMetaFlag: 'isCarryover',
    after,
    ...(limit !== undefined ? { limit } : {}),
    ...(window.tenantIds ? { tenantIds: window.tenantIds } : {}),
  };
}

async function listTenantCarryoverBuckets(input: {
  readonly tenantId: TenantId;
  readonly window: CarryoverWindow;
  readonly batchSize: number;
  readonly creditQueryPort: CreditQueryPort;
}) {
  const buckets: ExpiredBucketCursorRow[] = [];
  let after: BucketCursor | null = null;
  while (true) {
    const page = await input.creditQueryPort.listExpiredBucketsBySourcePlatform({
      ...carryoverSourceFilter({ ...input.window, tenantIds: [input.tenantId] }, after, input.batchSize),
      tenantIds: [input.tenantId],
      limit: input.batchSize,
    });
    if (page.length === 0) return buckets;
    const last = page[page.length - 1]!;
    const pageEnd = { expiresAt: last.expiresAtText, id: last.id };
    if (!bucketCursorAdvanced(after, pageEnd)) {
      throw new CursorStalledError('租户待结转桶游标停滞');
    }
    buckets.push(...page);
    after = pageEnd;
  }
}

function carryoverPointsOf(eligibleSub: boolean, expiredPoints: number, carryoverRateBps: number): number {
  if (!eligibleSub || expiredPoints <= 0) return 0;
  return Math.floor((expiredPoints * carryoverRateBps) / 10_000);
}

async function recordSkippedCarryover(input: {
  readonly tx: TenantTx;
  readonly ctx: TenantContext;
  readonly bucket: ExpiredBucketCursorRow;
  readonly eligibleSub: boolean;
  readonly carryoverRateBps: number;
  readonly expiredPoints: number;
  readonly window: CarryoverWindow;
  readonly subStore: SubscriptionStore;
}): Promise<void> {
  await input.subStore.insertCarryoverRecordIdempotent(input.tx, input.ctx.tenantId, {
    sourceBucketId: input.bucket.id,
    sourceOrderId: input.bucket.sourceRefId,
    expiredPoints: input.expiredPoints,
    carryoverRateBps: input.carryoverRateBps,
    carryoverPoints: 0,
    status: 'SKIPPED',
    skipReason: !input.eligibleSub ? 'SUBSCRIPTION_INELIGIBLE' : input.expiredPoints <= 0 ? 'EXPIRED_ZERO' : 'CARRYOVER_ZERO',
    carryoverBucketId: null,
    creditLedgerId: null,
    processedAt: input.window.businessNow,
  });
}

async function grantCarryoverBucket(input: {
  readonly tx: TenantTx;
  readonly ctx: TenantContext;
  readonly bucket: ExpiredBucketCursorRow;
  readonly carryoverRateBps: number;
  readonly expiredPoints: number;
  readonly carryoverPoints: number;
  readonly window: CarryoverWindow;
  readonly subStore: SubscriptionStore;
  readonly creditService: CreditService;
  readonly afterCommits: Array<() => Promise<void>>;
}): Promise<void> {
  const expiresAt = new Date(input.bucket.expiresAtText);
  const carryoverExpiresAt = new Date(
    Math.min(addDays(expiresAt, 30).getTime(), addCalendarMonths(expiresAt, 1).getTime()) - 1_000,
  );
  const grantRes = await input.creditService.grantCredits(input.ctx, {
    tx: input.tx,
    now: input.window.businessNow,
    expireClock: input.window.expireNow,
    idempotencyKey: `carryover:${input.bucket.id}`,
    points: input.carryoverPoints,
    bucketCategory: 'SUBSCRIPTION',
    priority: 2,
    expiresAt: carryoverExpiresAt,
    refundable: true,
    unitValueMicros: 0,
    sourceDomain: SUBSCRIPTION_BIZ_DOMAIN,
    sourceType: 'PLAN_MONTHLY_CARRYOVER',
    sourceRefId: input.bucket.sourceRefId,
    meta: { isCarryover: true, sourceBucketId: input.bucket.id },
  });
  if (grantRes.afterCommit) input.afterCommits.push(grantRes.afterCommit);
  await input.subStore.insertCarryoverRecordIdempotent(input.tx, input.ctx.tenantId, {
    sourceBucketId: input.bucket.id,
    sourceOrderId: input.bucket.sourceRefId,
    expiredPoints: input.expiredPoints,
    carryoverRateBps: input.carryoverRateBps,
    carryoverPoints: input.carryoverPoints,
    status: 'GRANTED',
    skipReason: null,
    carryoverBucketId: grantRes.bucketId ?? null,
    creditLedgerId: grantRes.grantLedgerId ?? grantRes.repayLedgerId ?? null,
    processedAt: input.window.businessNow,
  });
}

async function settleOneBucket(input: {
  readonly tx: TenantTx;
  readonly ctx: TenantContext;
  readonly bucket: ExpiredBucketCursorRow;
  readonly eligibleSub: boolean;
  readonly carryoverRateBps: number;
  readonly expiredPoints: number;
  readonly window: CarryoverWindow;
  readonly subStore: SubscriptionStore;
  readonly creditService: CreditService;
  readonly afterCommits: Array<() => Promise<void>>;
}): Promise<boolean> {
  const carryoverPoints = carryoverPointsOf(input.eligibleSub, input.expiredPoints, input.carryoverRateBps);
  if (!input.eligibleSub || input.expiredPoints <= 0 || carryoverPoints <= 0 || !input.bucket.expiresAtText) {
    await recordSkippedCarryover(input);
    return false;
  }
  await grantCarryoverBucket({ ...input, carryoverPoints });
  return true;
}

async function settlePendingBuckets(input: {
  readonly tenantId: TenantId;
  readonly window: CarryoverWindow;
  readonly traceId: TraceId;
  readonly pending: readonly ExpiredBucketCursorRow[];
  readonly expiredPointsMap: Map<string, number>;
  readonly checkpoint: () => Promise<void>;
  readonly subStore: SubscriptionStore;
  readonly creditService: CreditService;
}): Promise<{ grantedCount: number; skippedCount: number; afterCommits: Array<() => Promise<void>> }> {
  const afterCommits: Array<() => Promise<void>> = [];
  let grantedCount = 0;
  let skippedCount = 0;
  await input.subStore.runInTenantTx(input.tenantId, async (tx) => {
    const sub = await input.subStore.ensureAndLockSubscription(tx, input.tenantId, input.window.businessNow);
    // 等待订阅行锁期间可能失权，此时回滚并保留当前户待处理。
    await input.checkpoint();
    const snap = buildTenantEntitlementsSnapshot({
      planCode: sub.planCode,
      subscriptionStatus: sub.status,
      planQuotaOverride: extractPlanQuotaOverride(sub.planSnapshot),
      now: input.window.businessNow,
    });
    const eligibleSub = sub.status === 'ACTIVE' || sub.status === 'PENDING_DOWNGRADE';
    const ctx: TenantContext = {
      traceId: input.traceId,
      tenantId: input.tenantId,
      userId: SYSTEM_SUBSCRIPTION_ACTOR_ID,
      role: 'platform_admin',
    };

    for (const bucket of input.pending) {
      const granted = await settleOneBucket({
        tx,
        ctx,
        bucket,
        eligibleSub,
        carryoverRateBps: snap.carryoverRateBps,
        expiredPoints: input.expiredPointsMap.get(bucket.id) ?? 0,
        window: input.window,
        subStore: input.subStore,
        creditService: input.creditService,
        afterCommits,
      });
      if (granted) grantedCount += 1;
      else skippedCount += 1;
    }
  });
  return { grantedCount, skippedCount, afterCommits };
}

export async function carryOverOneTenant(input: {
  readonly tenantId: TenantId;
  readonly window: CarryoverWindow;
  readonly traceId: TraceId;
  readonly handle: LockHandle;
  readonly batchSize: number;
  readonly subStore: SubscriptionStore;
  readonly creditService: CreditService;
  readonly creditQueryPort: CreditQueryPort;
  readonly holdLock: (lock: LockHandle, traceId: TraceId) => Promise<boolean>;
}) {
  const { tenantId, window, traceId, handle, holdLock } = input;
  if (!(await holdLock(handle, traceId))) throw new LostLockError();
  const buckets = await listTenantCarryoverBuckets(input);
  const processedIds = await input.subStore.findProcessedCarryoverBucketIds(
    tenantId,
    buckets.map((b) => b.id),
  );
  const pending = buckets.filter((b) => !processedIds.has(b.id));
  if (pending.length === 0) return { grantedCount: 0, skippedCount: 0, afterCommits: [] as Array<() => Promise<void>> };

  if (pending.some((b) => b.status === 'ACTIVE')) {
    if (!(await holdLock(handle, traceId))) throw new LostLockError();
    await input.creditService.expireTenantBuckets(tenantId, traceId, window.expireNow);
  }

  const expiredPointsMap = await input.creditQueryPort.findExpiredBucketLedgerPoints(
    tenantId,
    pending.map((b) => b.id),
  );
  if (!(await holdLock(handle, traceId))) throw new LostLockError();
  return settlePendingBuckets({
    ...input,
    pending,
    expiredPointsMap,
    checkpoint: async () => {
      if (!(await holdLock(handle, traceId))) throw new LostLockError();
    },
  });
}
