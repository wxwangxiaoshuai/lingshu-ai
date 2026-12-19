import { createHash } from 'node:crypto';
import { assertJobIdentityPart } from '@lingshu/shared';

function sha256Hex(value: string): string {
  return createHash('sha256').update(value).digest('hex');
}

/** 规范化 JSON：对象键排序，保证同一载荷得到同一指纹 */
export function stableStringify(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map((item) => stableStringify(item)).join(',')}]`;
  const entries = Object.entries(value as Record<string, unknown>).sort(([a], [b]) => a.localeCompare(b));
  return `{${entries.map(([key, item]) => `${JSON.stringify(key)}:${stableStringify(item)}`).join(',')}}`;
}

/**
 * 同一业务首次投递使用稳定投递身份。
 * 纳入租户，避免两租户同一业务键撞上同一 deliveryId 后再被 jobId 误去重。
 */
export function buildStableDeliveryId(tenantId: string, scope: string, businessKey: string): string {
  const digest = sha256Hex(`${tenantId}\n${scope}\n${businessKey}`).slice(0, 32);
  return assertJobIdentityPart(`dlv_${digest}`, 'deliveryId');
}

/** BullMQ jobId 只由租户、任务名和投递身份决定，业务键不再直接当全队列身份 */
export function buildBullMqJobId(input: {
  readonly tenantId: string;
  readonly jobName: string;
  readonly deliveryId: string;
}): string {
  const deliveryId = assertJobIdentityPart(input.deliveryId, 'deliveryId');
  return `j_${sha256Hex(`${input.tenantId}\n${input.jobName}\n${deliveryId}`).slice(0, 32)}`;
}

export function fingerprintJobPayload(jobName: string, businessKey: string, payload: unknown): string {
  // 以实际传输的 JSON 为准，避免可选字段 undefined 在队列落盘时被省略而误判冲突。
  const wire = JSON.parse(JSON.stringify({ jobName, businessKey, payload })) as unknown;
  return sha256Hex(stableStringify(wire));
}
