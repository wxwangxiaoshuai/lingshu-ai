import { and, eq, sql } from 'drizzle-orm';
import {
  LEGAL_TRIAL_FREE_QUOTAS,
  IdFactory,
  type LegalMeterKey,
  type TenantId,
} from '@lingshu/shared';
import type { AnyDbTx, TenantTx } from '../client.js';
import { createTenantScope } from '../tenant-scope.js';
import { legalTrialQuotas } from '../schema/legal.js';

export type LegalTrialQuotaRow = typeof legalTrialQuotas.$inferSelect;

/** TRIAL 套餐生命周期一次性法务免费配额多租户仓储 */
export const legalTrialQuotaRepository = {
  async findByMeter(
    tx: AnyDbTx,
    tenantId: TenantId,
    meterKey: LegalMeterKey,
  ): Promise<LegalTrialQuotaRow | null> {
    const scope = createTenantScope(tx, tenantId);
    const rows = await scope
      .selectFrom(legalTrialQuotas, eq(legalTrialQuotas.meterKey, meterKey))
      .limit(1);
    return rows[0] ?? null;
  },

  /** 原子扣减 1 次 TRIAL 免费体验配额（不足时返回 false，绝不超发） */
  async tryConsumeOne(
    tx: TenantTx,
    tenantId: TenantId,
    meterKey: LegalMeterKey,
  ): Promise<{ readonly consumed: boolean; readonly remaining: number }> {
    const maxCount = LEGAL_TRIAL_FREE_QUOTAS[meterKey];
    const now = new Date();
    const scope = createTenantScope(tx, tenantId);
    await scope.tx
      .insert(legalTrialQuotas)
      .values({
        id: IdFactory.legalTrialQuota(),
        tenantId,
        meterKey,
        maxCount,
        usedCount: 0,
        createdAt: now,
        updatedAt: now,
      })
      .onConflictDoNothing();

    const updated = await scope.tx
      .update(legalTrialQuotas)
      .set({
        usedCount: sql`${legalTrialQuotas.usedCount} + 1`,
        updatedAt: now,
      })
      .where(
        and(
          eq(legalTrialQuotas.tenantId, tenantId),
          eq(legalTrialQuotas.meterKey, meterKey),
          sql`${legalTrialQuotas.usedCount} < ${legalTrialQuotas.maxCount}`,
        ),
      )
      .returning();

    if (updated.length === 0) {
      return { consumed: false, remaining: 0 };
    }
    const row = updated[0]!;
    return { consumed: true, remaining: Math.max(0, row.maxCount - row.usedCount) };
  },

  /** 仅在排队取消或系统失败时回滚 1 次体验配额 */
  async rollbackOne(
    tx: TenantTx,
    tenantId: TenantId,
    meterKey: LegalMeterKey,
  ): Promise<void> {
    const scope = createTenantScope(tx, tenantId);
    await scope.tx
      .update(legalTrialQuotas)
      .set({
        usedCount: sql`GREATEST(0, ${legalTrialQuotas.usedCount} - 1)`,
        updatedAt: new Date(),
      })
      .where(
        and(
          eq(legalTrialQuotas.tenantId, tenantId),
          eq(legalTrialQuotas.meterKey, meterKey),
        ),
      );
  },
};
