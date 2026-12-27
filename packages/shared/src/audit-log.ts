import { z } from 'zod';
import { AUDIT_FIELD_LABELS, auditActionLabel } from './audit-log-labels.js';

const SENSITIVE_KEY = /password|token|secret|mobile|phone|idcard|credential|cookie|authorization/i;
/** 已脱敏手机号字段必须保留，避免把 phoneMasked 当成完整号码键删掉。 */
const MASKED_PHONE_KEY = /^(phone|mobile).*masked$|^masked.*(phone|mobile)$/i;
const MAINLAND_MOBILE = /(?<!\d)1[3-9]\d{9}(?!\d)/g;
const SNAPSHOT_NAME_KEYS = ['name', 'companyName', 'displayName', 'title', 'skuCode', 'meterKey', 'queueName', 'deviceName'] as const;

export const AuditLogListQuerySchema = z.object({
  q: z.string().trim().max(80).optional(),
  action: z.string().trim().max(80).optional(),
  from: z.string().datetime({ offset: true }).optional(),
  to: z.string().datetime({ offset: true }).optional(),
  allTime: z.enum(['true', 'false']).optional(),
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(20).default(20),
});
export type AuditLogListQuery = z.infer<typeof AuditLogListQuerySchema>;

export interface AuditNamedRef {
  readonly name: string;
  readonly id: string;
}

export interface AuditLogListItemDto {
  readonly id: string;
  readonly createdAt: string;
  readonly action: string;
  readonly actionLabel: string;
  readonly actionCode?: string;
  readonly actor: AuditNamedRef;
  readonly tenant: AuditNamedRef;
  readonly target: AuditNamedRef;
}

export interface AuditLogChangeDto {
  readonly label: string;
  readonly before: string;
  readonly after: string;
}

export interface AuditLogDetailDto extends AuditLogListItemDto {
  readonly traceId: string;
  readonly clientIp: string | null;
  readonly summary: string;
  readonly changes: readonly AuditLogChangeDto[];
  readonly raw: {
    readonly before: Record<string, unknown> | null;
    readonly after: Record<string, unknown> | null;
  };
}

/** 默认近 7 天：东八区含当天的闭区间。 */
export function defaultAuditTimeRange(now = new Date()): { readonly from: Date; readonly to: Date } {
  const parts = shanghaiParts(now);
  const startUtc = Date.UTC(parts.year, parts.month - 1, parts.day - 6, -8, 0, 0, 0);
  const endUtc = Date.UTC(parts.year, parts.month - 1, parts.day, 15, 59, 59, 999);
  return { from: new Date(startUtc), to: new Date(endUtc) };
}

export function maskAuditMobile(value: string): string {
  return `${value.slice(0, 3)}****${value.slice(-4)}`;
}

export function redactAuditSnapshot(
  snapshot: Record<string, unknown> | null | undefined,
): Record<string, unknown> | null {
  if (!snapshot) return null;
  return redactValue(snapshot) as Record<string, unknown>;
}

export function snapshotDisplayName(snapshot: Record<string, unknown> | null): string | null {
  if (!snapshot) return null;
  for (const key of SNAPSHOT_NAME_KEYS) {
    const value = snapshot[key];
    if (typeof value === 'string' && value.trim()) return value.trim();
  }
  return null;
}

export function diffAuditSnapshots(
  before: Record<string, unknown> | null,
  after: Record<string, unknown> | null,
): readonly AuditLogChangeDto[] {
  const keys = new Set([...Object.keys(before ?? {}), ...Object.keys(after ?? {})]);
  const changes: AuditLogChangeDto[] = [];
  for (const key of keys) {
    const left = stable(before?.[key]);
    const right = stable(after?.[key]);
    if (left === right) continue;
    changes.push({
      label: AUDIT_FIELD_LABELS[key] ?? key,
      before: show(before?.[key]),
      after: show(after?.[key]),
    });
  }
  return changes;
}

export function buildAuditSummary(input: {
  readonly action: string;
  readonly actorName: string;
  readonly tenantName: string;
  readonly targetName: string;
  readonly after: Record<string, unknown> | null;
}): string {
  const label = auditActionLabel(input.action).primary;
  const reason = typeof input.after?.reason === 'string' ? input.after.reason.trim() : '';
  const head = `${input.actorName}对${input.tenantName}的${input.targetName}执行了${label}`;
  return reason ? `${head}。原因：${reason}` : head;
}

function shanghaiParts(now: Date): { year: number; month: number; day: number } {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Shanghai',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(now);
  const pick = (type: Intl.DateTimeFormatPartTypes) => Number(parts.find((part) => part.type === type)?.value ?? '0');
  return { year: pick('year'), month: pick('month'), day: pick('day') };
}

function redactValue(value: unknown): unknown {
  if (typeof value === 'string') return maskMobilesInText(value);
  if (Array.isArray(value)) return value.map((item) => redactValue(item));
  if (!value || typeof value !== 'object') return value;
  const next: Record<string, unknown> = {};
  for (const [key, nested] of Object.entries(value as Record<string, unknown>)) {
    if (isSensitiveAuditKey(key)) continue;
    next[key] = redactValue(nested);
  }
  return next;
}

function isSensitiveAuditKey(key: string): boolean {
  return SENSITIVE_KEY.test(key) && !MASKED_PHONE_KEY.test(key);
}

function maskMobilesInText(value: string): string {
  return value.replace(MAINLAND_MOBILE, (mobile) => maskAuditMobile(mobile));
}

function stable(value: unknown): string {
  return JSON.stringify(value ?? null);
}

function show(value: unknown): string {
  if (value === undefined || value === null || value === '') return '—';
  if (typeof value === 'object') return '已变更';
  return String(value);
}
