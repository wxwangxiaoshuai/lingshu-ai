import { and, desc, eq, inArray, sql } from 'drizzle-orm';
import { createPrefixedId, type TenantId, type TraceId, type UserId } from '@lingshu/shared';
import type { AnyDbTx, TenantTx } from '../client.js';
import { auditLogs } from '../schema/tenant.js';

export type AuditLogRow = typeof auditLogs.$inferSelect;

export interface AppendAuditLogInput {
  readonly tenantId: TenantId;
  readonly actorUserId: UserId;
  readonly action: string;
  readonly targetType: string;
  readonly targetId: string;
  readonly traceId: TraceId;
  readonly beforeSnapshot?: Record<string, unknown>;
  readonly afterSnapshot?: Record<string, unknown>;
}

export const auditRepository = {
  // 只取本次成员列表中当前凭据的最新通知记录，迟到的历史短信不能覆盖新版本。
  async passwordNotices(tx: TenantTx, tenantId: TenantId, versions: string[]) {
    if (!versions.length) return [];
    const version = sql<string>`${auditLogs.afterSnapshot}->>'version'`;
    return tx.selectDistinctOn([auditLogs.targetId], {
      userId: auditLogs.targetId, version, action: auditLogs.action,
    }).from(auditLogs).where(and(eq(auditLogs.tenantId, tenantId),
      eq(auditLogs.targetType, 'member_password_notice'), inArray(version, versions)))
      .orderBy(auditLogs.targetId, desc(auditLogs.createdAt), desc(auditLogs.id));
  },

  async append(tx: AnyDbTx, input: AppendAuditLogInput): Promise<AuditLogRow> {
    const rows = await tx
      .insert(auditLogs)
      .values({
        id: createPrefixedId<string>('aud'),
        tenantId: input.tenantId,
        actorUserId: input.actorUserId,
        action: input.action,
        targetType: input.targetType,
        targetId: input.targetId,
        traceId: input.traceId,
        beforeSnapshot: input.beforeSnapshot,
        afterSnapshot: input.afterSnapshot,
      })
      .returning();
    return rows[0]!;
  },
};
