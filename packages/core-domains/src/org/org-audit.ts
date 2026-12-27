import { appendAuditFromContext, withTenantTransaction, type LingShuDb } from '@lingshu/db';
import type { TenantContext } from '@lingshu/shared';

export interface OrgAuditOptions {
  readonly skipAudit?: boolean;
}

/** 设置页写操作成功后记一条审计。总管家入口跳过，避免与能力包原动作码重复。 */
export async function recordOrgAudit(
  db: LingShuDb | undefined,
  ctx: TenantContext,
  opts: OrgAuditOptions | undefined,
  input: {
    readonly action: string;
    readonly targetType: string;
    readonly targetId: string;
    readonly beforeSnapshot?: Record<string, unknown>;
    readonly afterSnapshot?: Record<string, unknown>;
  },
): Promise<void> {
  if (!db || opts?.skipAudit) return;
  await withTenantTransaction(db, ctx.tenantId, (tx) =>
    appendAuditFromContext(tx, ctx, {
      tenantId: ctx.tenantId,
      action: input.action,
      targetType: input.targetType,
      targetId: input.targetId,
      beforeSnapshot: input.beforeSnapshot,
      afterSnapshot: input.afterSnapshot,
    }),
  );
}
