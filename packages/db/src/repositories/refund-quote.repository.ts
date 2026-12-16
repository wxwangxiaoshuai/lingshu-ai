import { eq, isNull, sql } from 'drizzle-orm';
import { AppError, type RefundQuoteEvidence, type TenantId, type UserId } from '@lingshu/shared';
import type { TenantTx } from '../client.js';
import { refundQuotes as quotes } from '../schema/refund-quote.js';
import { tenantWhere } from '../tenant-scope.js';

export const refundQuoteRepository = {
  async clock(tx: TenantTx) {
    const result = await tx.execute<{ now: string }>(sql`SELECT clock_timestamp() AS now`);
    return new Date(result.rows[0]!.now);
  },

  async byKey(tx: TenantTx, tenantId: TenantId, key: string) {
    const [row] = await tx.select().from(quotes)
      .where(tenantWhere(quotes, tenantId, eq(quotes.idempotencyKey, key)));
    return row;
  },

  async lock(tx: TenantTx, tenantId: TenantId, id: string, actor: UserId) {
    const [row] = await tx.select().from(quotes)
      .where(tenantWhere(quotes, tenantId, eq(quotes.id, id), eq(quotes.operatorId, actor))).for('update');
    if (!row) throw AppError.notFound('未找到报价，请重新试算');
    return row;
  },

  async save(tx: TenantTx, tenantId: TenantId, actor: UserId, evidence: RefundQuoteEvidence) {
    const { orderId, idempotencyKey } = evidence.request;
    if (tenantId !== evidence.request.tenantId) throw AppError.conflict('报价租户不匹配');
    await tx.insert(quotes).values({
      id: evidence.result.quoteId, tenantId, orderId, operatorId: actor, idempotencyKey, evidence,
    }).onConflictDoNothing({ target: [quotes.tenantId, quotes.idempotencyKey] });
  },

  // 与资金单在同一事务内消费，事务回滚时报价可再次使用。
  async accept(tx: TenantTx, tenantId: TenantId, id: string, key: string) {
    const [row] = await tx.update(quotes).set({ acceptedKey: key })
      .where(tenantWhere(quotes, tenantId, eq(quotes.id, id), isNull(quotes.acceptedKey)))
      .returning({ id: quotes.id });
    if (!row) throw AppError.conflict('报价已受理，请查询原退款单');
  },
};
