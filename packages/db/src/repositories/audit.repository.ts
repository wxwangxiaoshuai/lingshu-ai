import { createPrefixedId, type TenantId, type TraceId, type UserId } from '@lingshu/shared';
import type { TenantTx } from '../client.js';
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
  async append(tx: TenantTx, input: AppendAuditLogInput): Promise<AuditLogRow> {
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
