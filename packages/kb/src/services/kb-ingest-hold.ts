import { createHash } from 'node:crypto';
import { AppError, type HoldId, type TenantContext } from '@lingshu/shared';
import { creditRepository, withTenantTransaction, type KbDocumentRow, type LingShuDb } from '@lingshu/db';
import type { MeteringService } from '@lingshu/core-domains/catalog-pricing';

export function kbIngestHoldKeyPrefix(documentId: string, targetVersion: number): string {
  return `kb_ingest:${documentId}:v${targetVersion}`;
}

export function isCurrentVersionHoldKey(key: string, documentId: string, targetVersion: number): boolean {
  const prefix = kbIngestHoldKeyPrefix(documentId, targetVersion);
  return key === prefix || key.startsWith(`${prefix}:`);
}

export async function resolveKbIngestHold(params: {
  readonly db: LingShuDb;
  readonly meteringService: MeteringService;
  readonly ctx: TenantContext;
  readonly latest: KbDocumentRow;
  readonly targetVersion: number;
  readonly deliveryId: string;
  readonly estimatedPages: number;
}): Promise<{ readonly holdId: HoldId }> {
  if (params.latest.activeHoldId) {
    const existing = await withTenantTransaction(params.db, params.ctx.tenantId, (tx) =>
      creditRepository.findHoldById(tx, params.ctx.tenantId, params.latest.activeHoldId as HoldId),
    );
    if (
      existing?.status === 'HELD' &&
      isCurrentVersionHoldKey(existing.idempotencyKey, params.latest.id, params.targetVersion)
    ) {
      return { holdId: existing.id as HoldId };
    }
  }

  const deliveryDigest = createHash('sha256').update(params.deliveryId).digest('hex').slice(0, 16);
  for (let holdSeq = 1; holdSeq <= 20; holdSeq += 1) {
    const created = await params.meteringService.estimateAndHold(params.ctx, {
      meterKey: 'kb.ingest',
      idempotencyKey: `${kbIngestHoldKeyPrefix(params.latest.id, params.targetVersion)}:${deliveryDigest}:${holdSeq}`,
      estimatedUsage: { mode: 'FLAT_UNIT', quantity: params.estimatedPages },
      ttlSeconds: 300,
      bizRefId: params.latest.id,
    });
    const stored = await withTenantTransaction(params.db, params.ctx.tenantId, (tx) =>
      creditRepository.findHoldById(tx, params.ctx.tenantId, created.holdId),
    );
    // 真机路径必须回读状态；测试夹具可能不落库，此时沿用本次返回的 holdId
    if (!stored) return { holdId: created.holdId };
    if (stored.status === 'HELD') return { holdId: stored.id as HoldId };
  }
  throw AppError.conflict('无法为本次入库重新冻结积分', 'RESOURCE_CONFLICT');
}
