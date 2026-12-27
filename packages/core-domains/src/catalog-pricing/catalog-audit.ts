import { auditRepository, withPlatformAdminTransaction, type LingShuDb } from '@lingshu/db';
import { PLATFORM_TENANT_ID } from '@lingshu/shared';
import type { CatalogAdminContext } from './domain/catalog-pricing.types.js';

/** 计价与套餐变更记在平台租户下，便于管理端按平台记录检索。 */
export async function appendCatalogAudit(
  db: LingShuDb | undefined,
  ctx: CatalogAdminContext,
  input: {
    readonly action: string;
    readonly targetType: string;
    readonly targetId: string;
    readonly beforeSnapshot?: Record<string, unknown>;
    readonly afterSnapshot?: Record<string, unknown>;
  },
): Promise<void> {
  if (!db) return;
  await withPlatformAdminTransaction(db, (tx) =>
    auditRepository.append(tx, {
      tenantId: PLATFORM_TENANT_ID,
      actorUserId: ctx.actorId,
      action: input.action,
      targetType: input.targetType,
      targetId: input.targetId,
      traceId: ctx.traceId,
      clientIp: ctx.clientIp ?? null,
      beforeSnapshot: input.beforeSnapshot,
      afterSnapshot: input.afterSnapshot,
    }),
  );
}
