import { AppError } from './errors.js';
import { IdFactory } from './ids.js';

/** 业务身份与投递身份共用的长度上限，与 JobEnvelopeSchema 对齐 */
export const JOB_IDENTITY_MAX_LEN = 128;

/**
 * 校验并规范化身份片段。
 * 追踪身份不走这里：traceId 不参与去重，长度约束仍由信封 Schema 负责。
 */
export function assertJobIdentityPart(value: string, field: 'idempotencyKey' | 'deliveryId'): string {
  const trimmed = value.trim();
  if (trimmed.length < 1 || trimmed.length > JOB_IDENTITY_MAX_LEN) {
    throw AppError.validation({ [field]: [`${field} 长度必须在 1 到 128 之间`] });
  }
  return trimmed;
}

/** 知识库入库业务身份：同一租户、同一文档、同一目标版本视为同一次业务意图 */
export function buildKbIngestBusinessKey(documentId: string, targetVersion: number): string {
  return assertJobIdentityPart(`kb.ingest:${documentId}:v${targetVersion}`, 'idempotencyKey');
}

/** 新投递身份。延迟、重跑、补扫、轮询、手动触发和死信重放都必须换新投递，避免被旧 jobId 吞掉 */
export function buildFreshDeliveryId(): string {
  return assertJobIdentityPart(`dlv_${IdFactory.trace()}`, 'deliveryId');
}
