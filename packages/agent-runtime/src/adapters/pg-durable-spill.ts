import { createHash } from 'node:crypto';
import { Readable } from 'node:stream';
import type { FileQueryPort, FileService } from '@lingshu/core-domains/file';
import {
  AGENT_DURABLE_INVARIANTS,
  AppError,
  LeaseError,
  type FileId,
  type Logger,
  type TenantContext,
  type TenantId,
} from '@lingshu/shared';
import { isSpilledPayloadRef, type DurableMilestoneCommitInput, type SpilledPayloadRef } from '../core/durable-types.js';

export interface DurableSpillDeps {
  readonly fileService: FileService;
  readonly fileQueryPort: FileQueryPort;
  readonly logger: Logger;
  readonly spillThresholdBytes?: number;
}

/** 事务外检查并执行 64KB COS Spill：失败显式抛错，严禁静默降级（BR-07） */
export async function maybeSpillPayloadOutsideTx(
  deps: DurableSpillDeps,
  ctx: TenantContext,
  guard: DurableMilestoneCommitInput['guard'],
  scopeTag: string,
  payload: Record<string, unknown>,
): Promise<{ readonly payload: Record<string, unknown>; readonly fileId?: FileId }> {
  const threshold = deps.spillThresholdBytes ?? AGENT_DURABLE_INVARIANTS.PAYLOAD_SPILL_THRESHOLD_BYTES;
  const serialized = JSON.stringify(payload);
  const byteLength = Buffer.byteLength(serialized, 'utf8');
  if (byteLength <= threshold) return { payload };

  const digest = createHash('sha256').update(serialized).digest('hex').slice(0, 16);
  await guard?.checkpoint('remote');
  const ingested = await deps.fileService.ingestServerStream(ctx, {
    bizDomain: 'agent',
    bizScene: 'payload_spill',
    fileName: `${scopeTag}.json`,
    mimeType: 'application/json',
    contentLength: byteLength,
    idempotencyKey: `spill:${scopeTag}:${digest}`,
    stream: Readable.from([Buffer.from(serialized, 'utf8')]),
  });

  const ref: SpilledPayloadRef = {
    __spilled: true,
    fileId: ingested.fileId,
    byteLength,
    preview: serialized.slice(0, 512),
  };
  return { payload: ref as unknown as Record<string, unknown>, fileId: ingested.fileId };
}

/** 回读 COS Spill 正文：失败显式抛错，绝不静默降级为空（BR-07） */
export async function resolveSpilledPayload(
  deps: DurableSpillDeps,
  tenantId: TenantId,
  payload: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  if (!isSpilledPayloadRef(payload)) return payload;
  const { buffer } = await deps.fileQueryPort.getObjectBuffer(tenantId, payload.fileId);
  return JSON.parse(buffer.toString('utf8')) as Record<string, unknown>;
}

export function isLostDurableQualification(err: unknown): boolean {
  if (err instanceof LeaseError) return err.code === 'LEASE_LOST';
  return err instanceof AppError && err.code === 'AGENT_TURN_FENCING_LOST';
}

/** 丢失资格后只回收尚未被本代事件或账本引用的转存对象，避免误删可重试提交。 */
export async function reclaimUnreferencedSpills(
  deps: DurableSpillDeps,
  ctx: TenantContext,
  fileIds: readonly FileId[],
): Promise<void> {
  for (const fileId of fileIds) {
    await deps.fileQueryPort.markFileDeleted(ctx.tenantId, fileId).catch((err) => {
      deps.logger.warn(
        { err, traceId: ctx.traceId, tenantId: ctx.tenantId, fileId },
        '回收未引用转存对象失败，交由孤儿扫描兜底',
      );
    });
  }
}
