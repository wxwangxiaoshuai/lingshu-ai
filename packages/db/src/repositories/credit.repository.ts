import { and, asc, desc, eq, gte, inArray, isNotNull, lte, sql, type SQL } from 'drizzle-orm';
import {
  asPgTimestamptz,
  type BucketId,
  type CreditAccountStatus,
  type CreditBucketCategory,
  type CreditBucketStatus,
  type CreditHoldStatus,
  type CreditLedgerEntryType,
  type HoldId,
  type LedgerId,
  type PgTimestamptz,
  type StoreId,
  type TenantId,
} from '@lingshu/shared';
import type { AnyDbTx, PlatformTx, TenantTx } from '../client.js';
import {
  creditAccounts,
  creditBuckets,
  creditHolds,
  creditLedger,
  creditLedgerAllocations,
} from '../schema/credit.js';

export type CreditAccountRow = typeof creditAccounts.$inferSelect;
export type CreditBucketRow = typeof creditBuckets.$inferSelect;
export type CreditHoldRow = typeof creditHolds.$inferSelect;
export type CreditLedgerRow = typeof creditLedger.$inferSelect;
export type CreditLedgerAllocationRow = typeof creditLedgerAllocations.$inferSelect;

export type InsertCreditBucketRow = typeof creditBuckets.$inferInsert;
export type InsertCreditHoldRow = typeof creditHolds.$inferInsert;
export type InsertCreditLedgerRow = typeof creditLedger.$inferInsert;
export type InsertCreditLedgerAllocationRow = typeof creditLedgerAllocations.$inferInsert;

export interface ListCreditBucketsFilter {
  readonly tenantId?: TenantId;
  readonly bucketCategory?: CreditBucketCategory;
  readonly status?: CreditBucketStatus;
  readonly sourceDomain?: string;
  readonly sourceRefId?: string;
  /** 仅返回未来 N 天内即将过期的活跃且有余额桶 */
  readonly expiringWithinDays?: number;
  /** 排序方式：deduction_order（商家端实际扣减顺位）或 created_desc（管理端全局按创建时间倒序） */
  readonly sortBy?: 'deduction_order' | 'created_desc';
  readonly page: number;
  readonly pageSize: number;
}

export interface ListCreditLedgerFilter {
  readonly tenantId?: TenantId;
  readonly entryType?: CreditLedgerEntryType;
  readonly meterKey?: string;
  readonly storeId?: StoreId;
  readonly sourceDomain?: string;
  readonly sourceRefId?: string;
  readonly from?: Date;
  readonly to?: Date;
  readonly page: number;
  readonly pageSize: number;
}

export interface ListCreditAccountsFilter {
  readonly tenantId?: TenantId;
  readonly status?: CreditAccountStatus;
  readonly hasOverdraft?: boolean;
  readonly page: number;
  readonly pageSize: number;
}

export interface ListCreditHoldsFilter {
  readonly tenantId?: TenantId;
  readonly status?: CreditHoldStatus;
  readonly meterKey?: string;
  readonly page: number;
  readonly pageSize: number;
}

interface ExpiredBucketSourceFilter {
  readonly sourceDomain: string;
  readonly sourceType: string;
  readonly tenantIds?: readonly TenantId[];
  readonly expiredAfter: PgTimestamptz;
  readonly expiredBefore: PgTimestamptz;
  readonly excludeMetaFlag?: string;
  readonly after?: { readonly expiresAt: PgTimestamptz; readonly id: string } | null;
}

/** 待结转桶窗口过滤：时间上下界与游标一律绑定 PostgreSQL 原文，禁止经 Date 往返。 */
function expiredBucketSourceConds(filter: ExpiredBucketSourceFilter): SQL[] {
  const conds: SQL[] = [
    eq(creditBuckets.sourceDomain, filter.sourceDomain),
    eq(creditBuckets.sourceType, filter.sourceType),
    inArray(creditBuckets.status, ['ACTIVE', 'EXPIRED']),
    isNotNull(creditBuckets.expiresAt),
    sql`${creditBuckets.expiresAt} >= ${filter.expiredAfter}::timestamptz`,
    sql`${creditBuckets.expiresAt} <= ${filter.expiredBefore}::timestamptz`,
  ];
  if (filter.tenantIds) conds.push(inArray(creditBuckets.tenantId, [...filter.tenantIds]));
  if (filter.excludeMetaFlag) {
    conds.push(sql`COALESCE(${creditBuckets.meta}->>${filter.excludeMetaFlag}, 'false') <> 'true'`);
  }
  if (filter.after) {
    conds.push(
      sql`(${creditBuckets.expiresAt}, ${creditBuckets.id}) > (${filter.after.expiresAt}::timestamptz, ${filter.after.id})`,
    );
  }
  return conds;
}

// 同一过滤条件用于领取及落定，避免待结算冻结占满扫描页。
function canExpireHold(now: Date): SQL {
  // 知识库发布已写入计量快照的冻结必须等补结，不能按默认租期免单
  // 素材父单包含多项外调，截止只升级核账，不由通用清理释放。建单到回填之间亦须保护。
  return sql`${creditHolds.meterKey} <> 'asset.understand' and not (${creditHolds.meta} ? 'kbMetering') and (not (${creditHolds.meta} ? 'pendingFee') or (
            (${creditHolds.meta}->'pendingFee'->>'deadlineMs')::bigint <= ${now.getTime()}
            and coalesce(
              (${creditHolds.meta}->'pendingFee'->'evidence'->>'receivedAtMs')::bigint <
              (${creditHolds.meta}->'pendingFee'->>'deadlineMs')::bigint
              and (${creditHolds.meta}->'pendingFee'->'evidence'->>'actualPoints')::bigint > 0, false
            ) = false
          ))`;
}

export const creditRepository = {
  async findAccount(tx: TenantTx, tenantId: TenantId): Promise<CreditAccountRow | null> {
    const rows = await tx.select().from(creditAccounts).where(eq(creditAccounts.tenantId, tenantId)).limit(1);
    return rows[0] ?? null;
  },

  /** 幂等懒初始化并在当前事务内加行锁（FOR UPDATE），确保单租户写操作严格串行 */
  async ensureAndLockAccount(tx: TenantTx, tenantId: TenantId): Promise<CreditAccountRow> {
    await tx
      .insert(creditAccounts)
      .values({ tenantId, status: 'ACTIVE' })
      .onConflictDoNothing({ target: creditAccounts.tenantId });
    const rows = await tx
      .select()
      .from(creditAccounts)
      .where(eq(creditAccounts.tenantId, tenantId))
      .for('update');
    return rows[0]!;
  },

  async updateAccountSnapshot(
    tx: TenantTx,
    tenantId: TenantId,
    input: {
      readonly totalRemainingPoints: number;
      readonly heldPoints: number;
      readonly overdraftPoints: number;
      readonly incrementVersion: boolean;
    },
  ): Promise<CreditAccountRow> {
    const rows = await tx
      .update(creditAccounts)
      .set({
        totalRemainingPoints: input.totalRemainingPoints,
        heldPoints: input.heldPoints,
        overdraftPoints: input.overdraftPoints,
        version: input.incrementVersion ? sql`${creditAccounts.version} + 1` : creditAccounts.version,
        updatedAt: new Date(),
      })
      .where(eq(creditAccounts.tenantId, tenantId))
      .returning();
    return rows[0]!;
  },

  async updateAccountStatus(
    tx: TenantTx,
    tenantId: TenantId,
    input: { readonly status: CreditAccountStatus; readonly frozenReason: string | null; readonly frozenAt: Date | null },
  ): Promise<CreditAccountRow> {
    const rows = await tx
      .update(creditAccounts)
      .set({
        status: input.status,
        frozenReason: input.frozenReason,
        frozenAt: input.frozenAt,
        version: sql`${creditAccounts.version} + 1`,
        updatedAt: new Date(),
      })
      .where(eq(creditAccounts.tenantId, tenantId))
      .returning();
    return rows[0]!;
  },

  /**
   * 暂停恢复后顺延积分桶有效期：只动订阅来源订单名下、有效期晚于暂停起点的有效桶。
   * 暂停前已到期的桶不受影响。
   */
  async extendBucketsExpiryAfter(
    tx: TenantTx,
    tenantId: TenantId,
    input: { readonly sourceRefIds: readonly string[]; readonly after: Date; readonly extraMs: number },
  ): Promise<number> {
    if (input.sourceRefIds.length === 0 || input.extraMs <= 0) return 0;
    const rows = await tx
      .update(creditBuckets)
      .set({
        expiresAt: sql`${creditBuckets.expiresAt} + (${input.extraMs} * interval '1 millisecond')`,
        updatedAt: new Date(),
      })
      .where(
        and(
          eq(creditBuckets.tenantId, tenantId),
          eq(creditBuckets.status, 'ACTIVE'),
          eq(creditBuckets.sourceDomain, 'subscription'),
          inArray(creditBuckets.sourceRefId, [...input.sourceRefIds]),
          isNotNull(creditBuckets.expiresAt),
          sql`${creditBuckets.expiresAt} > ${input.after}`,
        ),
      )
      .returning({ id: creditBuckets.id });
    return rows.length;
  },

  async insertBucket(tx: TenantTx, row: InsertCreditBucketRow): Promise<CreditBucketRow> {
    const rows = await tx.insert(creditBuckets).values(row).returning();
    return rows[0]!;
  },

  async listActiveBuckets(tx: TenantTx, tenantId: TenantId): Promise<CreditBucketRow[]> {
    return tx
      .select()
      .from(creditBuckets)
      .where(and(eq(creditBuckets.tenantId, tenantId), eq(creditBuckets.status, 'ACTIVE')))
      .orderBy(asc(creditBuckets.priority), asc(creditBuckets.expiresAt), asc(creditBuckets.createdAt));
  },

  async findExpiredActiveBuckets(
    tx: TenantTx,
    tenantId: TenantId,
    now: Date | PgTimestamptz,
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
  },

  async markBucketExpired(tx: TenantTx, tenantId: TenantId, bucketId: BucketId): Promise<void> {
    await tx
      .update(creditBuckets)
      .set({ remainingPoints: 0, status: 'EXPIRED', updatedAt: new Date() })
      .where(and(eq(creditBuckets.tenantId, tenantId), eq(creditBuckets.id, bucketId)));
  },

  async updateBucketBalance(
    tx: TenantTx,
    tenantId: TenantId,
    bucketId: BucketId,
    remainingPoints: number,
    status: CreditBucketStatus,
  ): Promise<void> {
    await tx
      .update(creditBuckets)
      .set({ remainingPoints, status, updatedAt: new Date() })
      .where(and(eq(creditBuckets.tenantId, tenantId), eq(creditBuckets.id, bucketId)));
  },

  async findBucketsByIds(tx: TenantTx, tenantId: TenantId, ids: readonly BucketId[]): Promise<CreditBucketRow[]> {
    if (ids.length === 0) return [];
    return tx
      .select()
      .from(creditBuckets)
      .where(and(eq(creditBuckets.tenantId, tenantId), inArray(creditBuckets.id, [...ids])));
  },

  async findBucketsBySource(
    tx: TenantTx,
    tenantId: TenantId,
    sourceDomain: string,
    sourceRefId: string,
  ): Promise<CreditBucketRow[]> {
    return tx
      .select()
      .from(creditBuckets)
      .where(
        and(
          eq(creditBuckets.tenantId, tenantId),
          eq(creditBuckets.sourceDomain, sourceDomain),
          eq(creditBuckets.sourceRefId, sourceRefId),
        ),
      )
      .orderBy(asc(creditBuckets.createdAt), asc(creditBuckets.id));
  },

  async insertHold(tx: TenantTx, row: InsertCreditHoldRow): Promise<CreditHoldRow> {
    const rows = await tx.insert(creditHolds).values(row).returning();
    return rows[0]!;
  },

  async findHoldById(tx: TenantTx, tenantId: TenantId, holdId: HoldId): Promise<CreditHoldRow | null> {
    const rows = await tx
      .select()
      .from(creditHolds)
      .where(and(eq(creditHolds.tenantId, tenantId), eq(creditHolds.id, holdId)))
      .limit(1);
    return rows[0] ?? null;
  },

  /** 978 长程任务探活续约：仅对单条 hold 行加 FOR UPDATE 锁，严禁锁 credit_accounts 行 */
  async findHoldForUpdate(tx: TenantTx, tenantId: TenantId, holdId: HoldId): Promise<CreditHoldRow | null> {
    const rows = await tx
      .select()
      .from(creditHolds)
      .where(and(eq(creditHolds.tenantId, tenantId), eq(creditHolds.id, holdId)))
      .for('update')
      .limit(1);
    return rows[0] ?? null;
  },

  /** 978 长程任务探活续约：仅顺延 expires_at（强制显式 tenantId 隔离） */
  async updateHoldExpiresAt(tx: TenantTx, tenantId: TenantId, holdId: HoldId, expiresAt: Date): Promise<void> {
    await tx
      .update(creditHolds)
      .set({ expiresAt, updatedAt: new Date() })
      .where(and(eq(creditHolds.tenantId, tenantId), eq(creditHolds.id, holdId)));
  },

  async findHoldByIdempotencyKey(
    tx: TenantTx,
    tenantId: TenantId,
    idempotencyKey: string,
  ): Promise<CreditHoldRow | null> {
    const rows = await tx
      .select()
      .from(creditHolds)
      .where(and(eq(creditHolds.tenantId, tenantId), eq(creditHolds.idempotencyKey, idempotencyKey)))
      .limit(1);
    return rows[0] ?? null;
  },

  async countActiveHolds(tx: TenantTx, tenantId: TenantId): Promise<number> {
    const rows = await tx
      .select({ cnt: sql<number>`COUNT(*)::int` })
      .from(creditHolds)
      .where(and(eq(creditHolds.tenantId, tenantId), eq(creditHolds.status, 'HELD')));
    return Number(rows[0]?.cnt ?? 0);
  },

  async markHoldCommitted(
    tx: TenantTx,
    tenantId: TenantId,
    input: {
      readonly holdId: HoldId;
      readonly actualPoints: number;
      readonly ledgerId: LedgerId;
      readonly lateCommitted: boolean;
      readonly settledAt: Date;
    },
  ): Promise<void> {
    await tx
      .update(creditHolds)
      .set({
        status: 'COMMITTED',
        actualPoints: input.actualPoints,
        ledgerId: input.ledgerId,
        lateCommitted: input.lateCommitted,
        settledAt: input.settledAt,
        updatedAt: new Date(),
      })
      .where(and(eq(creditHolds.tenantId, tenantId), eq(creditHolds.id, input.holdId)));
  },

  async markHoldReleased(
    tx: TenantTx,
    tenantId: TenantId,
    holdId: HoldId,
    reason: string,
    settledAt: Date,
  ): Promise<void> {
    await tx
      .update(creditHolds)
      .set({
        status: 'RELEASED',
        releaseReason: reason,
        settledAt,
        updatedAt: new Date(),
      })
      .where(and(eq(creditHolds.tenantId, tenantId), eq(creditHolds.id, holdId)));
  },

  async bindModelDispatch(tx: TenantTx, tenantId: TenantId, holdId: HoldId, actionId: string) {
    const rows = await tx.update(creditHolds).set({
      meta: sql`jsonb_set(${creditHolds.meta}, '{modelDispatch}', jsonb_build_object(
        'actionId', ${actionId}::text, 'atMs', floor(extract(epoch from clock_timestamp()) * 1000)::bigint))`,
    }).where(and(eq(creditHolds.tenantId, tenantId), eq(creditHolds.id, holdId),
      eq(creditHolds.status, 'HELD'), sql`not (${creditHolds.meta} ? 'modelDispatch')`)).returning({ id: creditHolds.id });
    return rows.length === 1;
  },

  async updatePendingFee(
    tx: TenantTx, tenantId: TenantId, holdId: HoldId, pendingFee: Record<string, unknown>, expiresAt: Date,
  ) {
    await tx.update(creditHolds).set({
      meta: sql`jsonb_set(${creditHolds.meta}, '{pendingFee}', ${JSON.stringify(pendingFee)}::jsonb)`,
      expiresAt,
    }).where(and(eq(creditHolds.tenantId, tenantId), eq(creditHolds.id, holdId), eq(creditHolds.status, 'HELD')));
  },

  /** 899 B-11：非 HELD 态追加迟到回执核对记录，不限定 status='HELD'，不改动状态与过期时间 */
  async appendLatePendingFeeEvidence(
    tx: TenantTx, tenantId: TenantId, holdId: HoldId, lateEvidence: readonly Record<string, unknown>[],
  ) {
    await tx.update(creditHolds).set({
      meta: sql`jsonb_set(${creditHolds.meta}, '{pendingFee,lateEvidence}', ${JSON.stringify(lateEvidence)}::jsonb, true)`,
      updatedAt: new Date(),
    }).where(and(eq(creditHolds.tenantId, tenantId), eq(creditHolds.id, holdId)));
  },

  async pendingFeeClock(tx: TenantTx): Promise<Date> {
    const result = await tx.execute<{ now: string }>(sql`select clock_timestamp() as now`);
    return new Date(result.rows[0]!.now);
  },

  /** 截止后是否仍有来源桶的消费或冲正，供预约回放发现停调度期间的使用 */
  async hasBucketMovementAfter(
    tx: TenantTx,
    tenantId: TenantId,
    sourceRefIds: readonly string[],
    after: Date,
  ): Promise<boolean> {
    if (!sourceRefIds.length) return false;
    const buckets = await tx.select({ id: creditBuckets.id }).from(creditBuckets).where(and(
      eq(creditBuckets.tenantId, tenantId),
      inArray(creditBuckets.sourceRefId, [...sourceRefIds]),
    ));
    if (!buckets.length) return false;
    const [row] = await tx.select({ id: creditLedgerAllocations.id }).from(creditLedgerAllocations).innerJoin(
      creditLedger,
      and(eq(creditLedger.id, creditLedgerAllocations.ledgerId), eq(creditLedger.tenantId, tenantId)),
    ).where(and(
      eq(creditLedgerAllocations.tenantId, tenantId),
      inArray(creditLedgerAllocations.bucketId, buckets.map((b) => b.id)),
      inArray(creditLedger.entryType, ['CONSUME', 'REFUND']),
      sql`${creditLedger.createdAt} > ${after}`,
    )).limit(1);
    return Boolean(row);
  },

  /** 知识库发布事务内落最少计量凭据，结算失败后仍可独立补结 */
  async saveHoldMeteringSnapshot(
    tx: TenantTx,
    tenantId: TenantId,
    holdId: HoldId,
    snapshot: { readonly actualPoints: number; readonly costCnyMicros: number; readonly breakdown: readonly unknown[] },
  ): Promise<void> {
    await tx.update(creditHolds).set({
      meta: sql`jsonb_set(coalesce(${creditHolds.meta}, '{}'::jsonb), '{kbMetering}', ${JSON.stringify(snapshot)}::jsonb)`,
      updatedAt: new Date(),
    }).where(and(eq(creditHolds.tenantId, tenantId), eq(creditHolds.id, holdId), eq(creditHolds.status, 'HELD')));
  },

  async readHoldMeteringSnapshot(
    tx: TenantTx,
    tenantId: TenantId,
    holdId: HoldId,
  ): Promise<{ actualPoints: number; costCnyMicros: number; breakdown: readonly Record<string, unknown>[]; held: boolean; status: CreditHoldStatus } | null> {
    const [row] = await tx.select({ meta: creditHolds.meta, status: creditHolds.status }).from(creditHolds).where(and(
      eq(creditHolds.tenantId, tenantId), eq(creditHolds.id, holdId),
    )).limit(1);
    if (!row) return null;
    const snap = (row.meta as { kbMetering?: { actualPoints?: number; costCnyMicros?: number; breakdown?: Record<string, unknown>[] } }).kbMetering;
    if (!snap || !Number.isInteger(snap.actualPoints) || !Number.isInteger(snap.costCnyMicros)) return null;
    return {
      actualPoints: snap.actualPoints!,
      costCnyMicros: snap.costCnyMicros!,
      breakdown: snap.breakdown ?? [],
      held: row.status === 'HELD',
      status: row.status,
    };
  },

  async markHoldExpiredIfStillHeld(
    tx: TenantTx,
    tenantId: TenantId,
    holdId: HoldId,
    now: Date,
  ): Promise<CreditHoldRow | null> {
    const rows = await tx
      .update(creditHolds)
      .set({
        status: sql`case when ${creditHolds.meta} ? 'pendingFee' then 'RELEASED' else 'EXPIRED' end`,
        releaseReason: sql`case when ${creditHolds.meta} ? 'pendingFee' then 'PENDING_FEE_PLATFORM_PAID' else 'HOLD_TIMEOUT_SWEEP' end`,
        settledAt: now,
        updatedAt: now,
      })
      .where(
        and(
          eq(creditHolds.tenantId, tenantId),
          eq(creditHolds.id, holdId),
          eq(creditHolds.status, 'HELD'),
          lte(creditHolds.expiresAt, now),
          canExpireHold(now),
          sql`not (${creditHolds.meta} ? 'modelDispatch') or ${creditHolds.meta} ? 'pendingFee'`,
        ),
      )
      .returning();
    return rows[0] ?? null;
  },

  async insertLedger(tx: TenantTx, row: InsertCreditLedgerRow): Promise<CreditLedgerRow> {
    const rows = await tx.insert(creditLedger).values(row).returning();
    return rows[0]!;
  },

  async findLedgerById(tx: TenantTx, tenantId: TenantId, ledgerId: LedgerId): Promise<CreditLedgerRow | null> {
    const rows = await tx
      .select()
      .from(creditLedger)
      .where(and(eq(creditLedger.tenantId, tenantId), eq(creditLedger.id, ledgerId)))
      .limit(1);
    return rows[0] ?? null;
  },

  async findLedgerByIdempotencyKey(
    tx: TenantTx,
    tenantId: TenantId,
    idempotencyKey: string,
  ): Promise<CreditLedgerRow | null> {
    const rows = await tx
      .select()
      .from(creditLedger)
      .where(and(eq(creditLedger.tenantId, tenantId), eq(creditLedger.idempotencyKey, idempotencyKey)))
      .limit(1);
    return rows[0] ?? null;
  },

  async findLedgersByIdempotencyKeys(
    tx: TenantTx,
    tenantId: TenantId,
    keys: readonly string[],
  ): Promise<CreditLedgerRow[]> {
    if (keys.length === 0) return [];
    return tx
      .select()
      .from(creditLedger)
      .where(and(eq(creditLedger.tenantId, tenantId), inArray(creditLedger.idempotencyKey, [...keys])));
  },

  async sumRefundedByRelatedLedgerId(tx: TenantTx, tenantId: TenantId, relatedLedgerId: LedgerId): Promise<number> {
    const rows = await tx
      .select({ total: sql<number>`COALESCE(SUM(${creditLedger.deltaPoints}), 0)` })
      .from(creditLedger)
      .where(
        and(
          eq(creditLedger.tenantId, tenantId),
          eq(creditLedger.relatedLedgerId, relatedLedgerId),
          eq(creditLedger.entryType, 'REFUND'),
        ),
      );
    return Number(rows[0]?.total ?? 0);
  },

  async sumOverdraftRepaidBySource(
    tx: TenantTx,
    tenantId: TenantId,
    sourceDomain: string,
    sourceRefId: string,
  ): Promise<number> {
    const rows = await tx
      .select({ total: sql<number>`COALESCE(SUM(${creditLedger.deltaPoints}), 0)` })
      .from(creditLedger)
      .where(
        and(
          eq(creditLedger.tenantId, tenantId),
          eq(creditLedger.sourceDomain, sourceDomain),
          eq(creditLedger.sourceRefId, sourceRefId),
          eq(creditLedger.entryType, 'OVERDRAFT_REPAY'),
        ),
      );
    return Number(rows[0]?.total ?? 0);
  },

  async insertAllocations(tx: TenantTx, rows: readonly InsertCreditLedgerAllocationRow[]): Promise<void> {
    if (rows.length === 0) return;
    await tx.insert(creditLedgerAllocations).values([...rows]);
  },

  /** 强制 ORDER BY id ASC 保证多次部分回冲确定性切片 */
  async listAllocationsByLedgerIds(
    tx: TenantTx,
    tenantId: TenantId | undefined,
    ledgerIds: readonly LedgerId[],
  ): Promise<CreditLedgerAllocationRow[]> {
    if (ledgerIds.length === 0) return [];
    const conds: SQL[] = [inArray(creditLedgerAllocations.ledgerId, [...ledgerIds])];
    if (tenantId) conds.push(eq(creditLedgerAllocations.tenantId, tenantId));
    return tx
      .select()
      .from(creditLedgerAllocations)
      .where(and(...conds))
      .orderBy(asc(creditLedgerAllocations.id));
  },

  /** 会计恒等式三项聚合（用于 reconcileAccount） */
  async computeInvariantAggregates(
    tx: TenantTx,
    tenantId: TenantId,
  ): Promise<{ activeBucketsSum: number; activeHoldsSum: number; ledgerDeltaSum: number }> {
    const [bRows, hRows, lRows] = await Promise.all([
      tx
        .select({ total: sql<number>`COALESCE(SUM(${creditBuckets.remainingPoints}), 0)` })
        .from(creditBuckets)
        .where(and(eq(creditBuckets.tenantId, tenantId), eq(creditBuckets.status, 'ACTIVE'))),
      tx
        .select({ total: sql<number>`COALESCE(SUM(${creditHolds.estimatedPoints}), 0)` })
        .from(creditHolds)
        .where(and(eq(creditHolds.tenantId, tenantId), eq(creditHolds.status, 'HELD'))),
      tx
        .select({ total: sql<number>`COALESCE(SUM(${creditLedger.deltaPoints}), 0)` })
        .from(creditLedger)
        .where(eq(creditLedger.tenantId, tenantId)),
    ]);
    return {
      activeBucketsSum: Number(bRows[0]?.total ?? 0),
      activeHoldsSum: Number(hRows[0]?.total ?? 0),
      ledgerDeltaSum: Number(lRows[0]?.total ?? 0),
    };
  },

  listPendingFeeEvidencePlatform(tx: PlatformTx, limit: number, tenantId?: TenantId) {
    return tx.select().from(creditHolds).where(and(
      eq(creditHolds.status, 'HELD'), sql`${creditHolds.meterKey} <> 'asset.understand'`,
      tenantId ? eq(creditHolds.tenantId, tenantId) : undefined,
      sql`(${creditHolds.meta}->'pendingFee'->'evidence'->>'receivedAtMs')::bigint <
        (${creditHolds.meta}->'pendingFee'->>'deadlineMs')::bigint`,
    )).orderBy(asc(creditHolds.updatedAt), asc(creditHolds.id)).limit(limit);
  },

  async findExpiredHoldKeys(
    tx: AnyDbTx,
    input: { readonly now: Date; readonly limit: number; readonly tenantId?: TenantId },
  ): Promise<{ readonly tenantId: TenantId; readonly holdId: HoldId }[]> {
    const conds: SQL[] = [eq(creditHolds.status, 'HELD'), lte(creditHolds.expiresAt, input.now), canExpireHold(input.now)];
    if (input.tenantId) conds.push(eq(creditHolds.tenantId, input.tenantId));
    const rows = await tx
      .select({ tenantId: creditHolds.tenantId, holdId: creditHolds.id })
      .from(creditHolds)
      .where(and(...conds))
      .orderBy(asc(creditHolds.expiresAt))
      .limit(input.limit);
    return rows.map((r) => ({ tenantId: r.tenantId as TenantId, holdId: r.holdId as HoldId }));
  },

  async findTenantIdsWithExpiredBuckets(tx: TenantTx, now: Date, limit: number): Promise<TenantId[]> {
    const rows = await tx
      .selectDistinct({ tenantId: creditBuckets.tenantId })
      .from(creditBuckets)
      .where(
        and(
          eq(creditBuckets.status, 'ACTIVE'),
          isNotNull(creditBuckets.expiresAt),
          lte(creditBuckets.expiresAt, now),
        ),
      )
      .limit(limit);
    return rows.map((r) => r.tenantId as TenantId);
  },

  async readPlatformNowText(tx: PlatformTx): Promise<PgTimestamptz> {
    const rows = await tx.execute<{ now: string }>(sql`SELECT clock_timestamp()::text AS now`);
    return asPgTimestamptz(String(rows.rows[0]?.now ?? ''));
  },

  async readCarryoverWindowStart(tx: PlatformTx, freezeAt: PgTimestamptz): Promise<PgTimestamptz> {
    const rows = await tx.execute<{ started: string }>(
      sql`SELECT (${freezeAt}::timestamptz - interval '35 days')::text AS started`,
    );
    return asPgTimestamptz(String(rows.rows[0]?.started ?? ''));
  },

  async listAccountCursorsPlatform(
    tx: PlatformTx,
    input: {
      readonly freezeAt: PgTimestamptz;
      readonly after: { readonly createdAt: PgTimestamptz; readonly tenantId: TenantId } | null;
      readonly limit: number;
    },
  ): Promise<ReadonlyArray<{ tenantId: TenantId; createdAt: PgTimestamptz }>> {
    const conds: SQL[] = [sql`${creditAccounts.createdAt} <= ${input.freezeAt}::timestamptz`];
    if (input.after) {
      conds.push(
        sql`(${creditAccounts.createdAt}, ${creditAccounts.tenantId}) > (${input.after.createdAt}::timestamptz, ${input.after.tenantId})`,
      );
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
  },

  async countAccountCursorsAfterPlatform(
    tx: PlatformTx,
    input: {
      readonly freezeAt: PgTimestamptz;
      readonly after: { readonly createdAt: PgTimestamptz; readonly tenantId: TenantId } | null;
    },
  ): Promise<number> {
    const conds: SQL[] = [sql`${creditAccounts.createdAt} <= ${input.freezeAt}::timestamptz`];
    if (input.after) {
      conds.push(
        sql`(${creditAccounts.createdAt}, ${creditAccounts.tenantId}) > (${input.after.createdAt}::timestamptz, ${input.after.tenantId})`,
      );
    }
    const rows = await tx
      .select({ total: sql<number>`COUNT(*)::int` })
      .from(creditAccounts)
      .where(and(...conds));
    return Number(rows[0]?.total ?? 0);
  },

  async listAccountsPaged(
    tx: TenantTx,
    filter: ListCreditAccountsFilter,
  ): Promise<{ items: CreditAccountRow[]; total: number }> {
    const conds: SQL[] = [];
    if (filter.tenantId) conds.push(eq(creditAccounts.tenantId, filter.tenantId));
    if (filter.status) conds.push(eq(creditAccounts.status, filter.status));
    if (filter.hasOverdraft === true) conds.push(sql`${creditAccounts.overdraftPoints} > 0`);
    if (filter.hasOverdraft === false) conds.push(eq(creditAccounts.overdraftPoints, 0));
    const whereClause = conds.length > 0 ? and(...conds) : undefined;
    const offset = (filter.page - 1) * filter.pageSize;

    const [items, countRows] = await Promise.all([
      tx
        .select()
        .from(creditAccounts)
        .where(whereClause)
        .orderBy(desc(creditAccounts.updatedAt))
        .limit(filter.pageSize)
        .offset(offset),
      tx.select({ total: sql<number>`COUNT(*)::int` }).from(creditAccounts).where(whereClause),
    ]);
    return { items, total: Number(countRows[0]?.total ?? 0) };
  },

  async listBucketsPaged(
    tx: TenantTx,
    filter: ListCreditBucketsFilter,
  ): Promise<{ items: CreditBucketRow[]; total: number }> {
    const conds: SQL[] = [];
    if (filter.tenantId) conds.push(eq(creditBuckets.tenantId, filter.tenantId));
    if (filter.bucketCategory) conds.push(eq(creditBuckets.bucketCategory, filter.bucketCategory));
    if (filter.status) conds.push(eq(creditBuckets.status, filter.status));
    if (filter.sourceDomain) conds.push(eq(creditBuckets.sourceDomain, filter.sourceDomain));
    if (filter.sourceRefId) conds.push(eq(creditBuckets.sourceRefId, filter.sourceRefId));
    if (filter.expiringWithinDays !== undefined) {
      const now = new Date();
      const deadline = new Date(now.getTime() + filter.expiringWithinDays * 86_400_000);
      conds.push(eq(creditBuckets.status, 'ACTIVE'));
      conds.push(sql`${creditBuckets.remainingPoints} > 0`);
      conds.push(isNotNull(creditBuckets.expiresAt));
      conds.push(sql`${creditBuckets.expiresAt} > ${now}`);
      conds.push(lte(creditBuckets.expiresAt, deadline));
    }
    const whereClause = conds.length > 0 ? and(...conds) : undefined;
    const offset = (filter.page - 1) * filter.pageSize;

    // 商家端按实际扣减顺位（ACTIVE优先 -> priority升序 -> expiresAt升序且永不过期排后），管理端全局默认按创建时间倒序
    const orderExprs =
      filter.sortBy === 'deduction_order'
        ? [
            sql`CASE WHEN ${creditBuckets.status} = 'ACTIVE' THEN 0 ELSE 1 END ASC`,
            asc(creditBuckets.priority),
            sql`${creditBuckets.expiresAt} ASC NULLS LAST`,
            desc(creditBuckets.createdAt),
          ]
        : [desc(creditBuckets.createdAt), asc(creditBuckets.priority)];

    const [items, countRows] = await Promise.all([
      tx
        .select()
        .from(creditBuckets)
        .where(whereClause)
        .orderBy(...orderExprs)
        .limit(filter.pageSize)
        .offset(offset),
      tx.select({ total: sql<number>`COUNT(*)::int` }).from(creditBuckets).where(whereClause),
    ]);
    return { items, total: Number(countRows[0]?.total ?? 0) };
  },

  async listLedgerPaged(
    tx: TenantTx,
    filter: ListCreditLedgerFilter,
  ): Promise<{ items: CreditLedgerRow[]; total: number }> {
    const conds: SQL[] = [];
    if (filter.tenantId) conds.push(eq(creditLedger.tenantId, filter.tenantId));
    if (filter.entryType) conds.push(eq(creditLedger.entryType, filter.entryType));
    if (filter.meterKey) conds.push(eq(creditLedger.meterKey, filter.meterKey));
    if (filter.storeId) conds.push(eq(creditLedger.storeId, filter.storeId));
    if (filter.sourceDomain) conds.push(eq(creditLedger.sourceDomain, filter.sourceDomain));
    if (filter.sourceRefId) conds.push(eq(creditLedger.sourceRefId, filter.sourceRefId));
    if (filter.from) conds.push(gte(creditLedger.createdAt, filter.from));
    if (filter.to) conds.push(lte(creditLedger.createdAt, filter.to));
    const whereClause = conds.length > 0 ? and(...conds) : undefined;
    const offset = (filter.page - 1) * filter.pageSize;

    const [items, countRows] = await Promise.all([
      tx
        .select()
        .from(creditLedger)
        .where(whereClause)
        .orderBy(desc(creditLedger.createdAt), desc(creditLedger.id))
        .limit(filter.pageSize)
        .offset(offset),
      tx.select({ total: sql<number>`COUNT(*)::int` }).from(creditLedger).where(whereClause),
    ]);
    return { items, total: Number(countRows[0]?.total ?? 0) };
  },

  async listHoldsPaged(
    tx: TenantTx,
    filter: ListCreditHoldsFilter,
  ): Promise<{ items: CreditHoldRow[]; total: number }> {
    const conds: SQL[] = [];
    if (filter.tenantId) conds.push(eq(creditHolds.tenantId, filter.tenantId));
    if (filter.status) conds.push(eq(creditHolds.status, filter.status));
    if (filter.meterKey) conds.push(eq(creditHolds.meterKey, filter.meterKey));
    const whereClause = conds.length > 0 ? and(...conds) : undefined;
    const offset = (filter.page - 1) * filter.pageSize;

    const [items, countRows] = await Promise.all([
      tx
        .select()
        .from(creditHolds)
        .where(whereClause)
        .orderBy(desc(creditHolds.createdAt))
        .limit(filter.pageSize)
        .offset(offset),
      tx.select({ total: sql<number>`COUNT(*)::int` }).from(creditHolds).where(whereClause),
    ]);
    return { items, total: Number(countRows[0]?.total ?? 0) };
  },

  async sumAvailablePointsByTenantIds(
    tx: TenantTx,
    tenantIds: readonly TenantId[],
  ): Promise<Map<TenantId, number>> {
    const result = new Map<TenantId, number>();
    if (tenantIds.length === 0) return result;
    for (const id of tenantIds) result.set(id, 0);

    const rows = await tx
      .select({
        tenantId: creditBuckets.tenantId,
        total: sql<number>`COALESCE(SUM(${creditBuckets.remainingPoints}), 0)`,
      })
      .from(creditBuckets)
      .where(
        and(
          inArray(creditBuckets.tenantId, [...tenantIds]),
          eq(creditBuckets.status, 'ACTIVE'),
          sql`(${creditBuckets.expiresAt} IS NULL OR ${creditBuckets.expiresAt} > NOW())`,
        ),
      )
      .groupBy(creditBuckets.tenantId);

    for (const row of rows) {
      result.set(row.tenantId as TenantId, Number(row.total ?? 0));
    }
    return result;
  },

  /** 商家端按东八区自然日聚合积分消耗与入账趋势（强制显式传入 tenantId 过滤隔离） */
  async aggregateDailyTrend(
    tx: TenantTx,
    tenantId: TenantId,
    fromUtc: Date,
    toUtc: Date,
  ): Promise<Array<{ day: string; consumedPoints: number; grantedPoints: number }>> {
    const dayExpr = sql<string>`TO_CHAR(${creditLedger.createdAt} AT TIME ZONE 'Asia/Shanghai', 'YYYY-MM-DD')`;
    const rows = await tx
      .select({
        day: dayExpr,
        consumedPoints: sql<number>`COALESCE(SUM(CASE WHEN ${creditLedger.entryType} = 'CONSUME' THEN ABS(${creditLedger.deltaPoints}) ELSE 0 END), 0)::bigint`,
        grantedPoints: sql<number>`COALESCE(SUM(CASE WHEN ${creditLedger.entryType} IN ('GRANT', 'REFUND', 'OVERDRAFT_REPAY') OR (${creditLedger.entryType} = 'ADJUST' AND ${creditLedger.deltaPoints} > 0) THEN GREATEST(${creditLedger.deltaPoints}, 0) ELSE 0 END), 0)::bigint`,
      })
      .from(creditLedger)
      .where(
        and(
          eq(creditLedger.tenantId, tenantId),
          gte(creditLedger.createdAt, fromUtc),
          lte(creditLedger.createdAt, toUtc),
        ),
      )
      .groupBy(dayExpr)
      .orderBy(asc(dayExpr));

    return rows.map((r) => ({
      day: r.day,
      consumedPoints: Number(r.consumedPoints ?? 0),
      grantedPoints: Number(r.grantedPoints ?? 0),
    }));
  },

  /**
   * 平台级通用到期桶扫描（995 业务无关窄扩展，命中 idx_credit_buckets_source_expires 局部索引）：
   * 扫描窗口 [expiredAfter, expiredBefore] 内指定来源域与类型的 ACTIVE/EXPIRED 到期桶，
   * 可选按 meta JSONB 布尔标记排除（如 excludeMetaFlag='isCarryover'）。
   */
  async listExpiredBucketsBySourcePlatform(
    tx: PlatformTx,
    filter: {
      readonly sourceDomain: string;
      readonly sourceType: string;
      readonly tenantIds?: readonly TenantId[];
      readonly expiredAfter: PgTimestamptz;
      readonly expiredBefore: PgTimestamptz;
      readonly excludeMetaFlag?: string;
      readonly after?: { readonly expiresAt: PgTimestamptz; readonly id: string } | null;
      readonly limit: number;
    },
  ): Promise<Array<CreditBucketRow & { expiresAtText: PgTimestamptz }>> {
    const conds = expiredBucketSourceConds(filter);
    const rows = await tx
      .select({
        bucket: creditBuckets,
        expiresAtText: sql<string>`${creditBuckets.expiresAt}::text`,
      })
      .from(creditBuckets)
      .where(and(...conds))
      .orderBy(asc(creditBuckets.expiresAt), asc(creditBuckets.id))
      .limit(filter.limit);
    return rows.map((r) => ({ ...r.bucket, expiresAtText: asPgTimestamptz(r.expiresAtText) }));
  },

  async countExpiredBucketsBySourceAfterPlatform(
    tx: PlatformTx,
    filter: {
      readonly sourceDomain: string;
      readonly sourceType: string;
      readonly tenantIds?: readonly TenantId[];
      readonly expiredAfter: PgTimestamptz;
      readonly expiredBefore: PgTimestamptz;
      readonly excludeMetaFlag?: string;
      readonly after?: { readonly expiresAt: PgTimestamptz; readonly id: string } | null;
    },
  ): Promise<number> {
    const conds = expiredBucketSourceConds(filter);
    const rows = await tx
      .select({ total: sql<number>`COUNT(*)::int` })
      .from(creditBuckets)
      .where(and(...conds));
    return Number(rows[0]?.total ?? 0);
  },

  /**
   * 按桶 ID 批量查询 995 不可变 EXPIRE 核销流水中的真实过期点数（严格显式 tenantId 过滤）：
   * 依赖 995 过期核销统一幂等键 `sys:expire:{bucketId}`，免疫惰性过期竞态。
   */
  async findExpiredBucketLedgerPoints(
    tx: TenantTx,
    tenantId: TenantId,
    bucketIds: readonly BucketId[],
  ): Promise<Map<BucketId, number>> {
    const result = new Map<BucketId, number>();
    if (bucketIds.length === 0) return result;
    const keys = bucketIds.map((id) => `sys:expire:${id}`);
    const rows = await tx
      .select({
        idempotencyKey: creditLedger.idempotencyKey,
        deltaPoints: creditLedger.deltaPoints,
      })
      .from(creditLedger)
      .where(
        and(
          eq(creditLedger.tenantId, tenantId),
          eq(creditLedger.entryType, 'EXPIRE'),
          inArray(creditLedger.idempotencyKey, keys),
        ),
      );
    for (const row of rows) {
      const bucketId = row.idempotencyKey.replace(/^sys:expire:/, '') as BucketId;
      result.set(bucketId, Math.abs(Number(row.deltaPoints ?? 0)));
    }
    return result;
  },
};
