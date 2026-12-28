import type {
  KbDocumentStatus,
  KbScope,
  KbSourceType,
  StoreId,
  UserRole,
} from '@lingshu/shared';
import { KB_DOCUMENT_PROCESSING_STATUSES } from '@lingshu/shared/kb-labels';
import type { DateRangeValue, TagTone } from '@lingshu/ui';
import { MerchantApiError } from '../../api-client';

export type MerchantRole = Exclude<UserRole, 'platform_admin'>;

export interface KbRoleContext {
  readonly role: MerchantRole;
  readonly currentStoreId: StoreId | null;
  readonly storeCount: number;
}

/** 对齐后端 assertCanWriteKb：老板可写全部自有库，店长仅可写本门店库，平台库恒只读 */
export function canWriteKb(
  ctx: KbRoleContext,
  kb: { readonly scope: KbScope; readonly storeId: string | null },
): boolean {
  if (kb.scope === 'PLATFORM_SHARED') return false;
  if (ctx.role === 'tenant_owner') return true;
  if (ctx.role === 'store_manager') {
    return kb.scope === 'STORE_SCOPED' && Boolean(ctx.currentStoreId && kb.storeId === ctx.currentStoreId);
  }
  return false;
}

export function getReadOnlyReason(
  ctx: KbRoleContext,
  kb: { readonly scope: KbScope },
): 'PLATFORM' | 'BRAND_FOR_MANAGER' | null {
  if (kb.scope === 'PLATFORM_SHARED') return 'PLATFORM';
  if (ctx.role === 'store_manager' && kb.scope === 'TENANT_GLOBAL') return 'BRAND_FOR_MANAGER';
  return null;
}

/** 单店老板默认折叠「门店专属」概念（BR-01）；店长始终展示本门店专属分组 */
export function shouldCollapseStoreGroup(ctx: KbRoleContext): boolean {
  return ctx.role === 'tenant_owner' && ctx.storeCount <= 1;
}

export function canMountPlatformCatalog(role: MerchantRole): boolean {
  return role === 'tenant_owner';
}

const BILLING_ERROR_CODES = new Set([
  'KB_QUOTA_EXCEEDED',
  'BILLING_INSUFFICIENT_CREDITS',
  'TENANT_FROZEN_READONLY',
  'CREDIT_ACCOUNT_FROZEN',
]);

/** 判断错误是否命中算力不足 / 配额超限 / 账户冻结降级门禁（COPY-06） */
export function isBillingBlockError(err: unknown): boolean {
  if (!(err instanceof MerchantApiError)) return false;
  if (BILLING_ERROR_CODES.has(err.code)) return true;
  return err.action === 'TOPUP_CREDITS' || err.action === 'UPGRADE_PLAN';
}

export function isDocumentProcessing(status: KbDocumentStatus): boolean {
  return KB_DOCUMENT_PROCESSING_STATUSES.includes(status);
}

/** P2-1：仅 FILE/IMAGE 失败行支持原位重试（PLAIN_TEXT/QA_SET 原文未落盘需删除重提） */
export function canRetryDocument(doc: {
  readonly status: KbDocumentStatus;
  readonly sourceType: KbSourceType;
}): boolean {
  return doc.status === 'FAILED' && (doc.sourceType === 'FILE' || doc.sourceType === 'IMAGE');
}

export function getDocumentStatusTone(status: KbDocumentStatus): TagTone {
  if (status === 'READY') return 'green';
  if (status === 'FAILED' || status === 'REJECTED_UNSAFE') return 'red';
  if (status === 'QUEUED') return 'gray';
  return 'blue';
}

export function formatBytes(bytes: number): string {
  if (bytes <= 0) return '—';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export function formatDateTime(iso: string | null | undefined): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '—';
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

export function toShanghaiStartIso(dateYmd: string | null | undefined): string | null {
  if (!dateYmd) return null;
  return `${dateYmd}T00:00:00+08:00`;
}

export function toShanghaiEndIso(dateYmd: string | null | undefined): string | null {
  if (!dateYmd) return null;
  return `${dateYmd}T23:59:59+08:00`;
}

export function dateRangeFromIso(
  effectiveFrom: string | null | undefined,
  expiresAt: string | null | undefined,
): DateRangeValue {
  return {
    from: effectiveFrom ? effectiveFrom.slice(0, 10) : null,
    to: expiresAt ? expiresAt.slice(0, 10) : null,
  };
}

export function triggerBlobDownload(blob: Blob, fileName: string): void {
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = fileName;
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export const KB_DOC_ACCEPT_MIMES: readonly string[] = [
  'application/pdf',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  'text/csv',
  'text/markdown',
  'text/plain',
];

export const KB_IMAGE_ACCEPT_MIMES: readonly string[] = [
  'image/png',
  'image/jpeg',
  'image/webp',
];

export const KB_UNIFIED_ACCEPT_MIMES: readonly string[] = [
  ...KB_DOC_ACCEPT_MIMES,
  ...KB_IMAGE_ACCEPT_MIMES,
];

/** 按文件 MIME 或扩展名自动区分图片与文档，避免用户手动切 Tab */
export function inferUploadSourceType(file: Pick<File, 'name' | 'type'>): 'FILE' | 'IMAGE' {
  const mime = file.type.trim().toLowerCase();
  if (mime.startsWith('image/')) return 'IMAGE';
  if (/\.(png|jpe?g|webp)$/i.test(file.name)) return 'IMAGE';
  return 'FILE';
}

/** 计算资料/问答的生效周期提示（未生效 / 有效期至 / 已过期） */
export function resolveValidityBadge(
  effectiveFrom: string | null | undefined,
  expiresAt: string | null | undefined,
  nowMs = Date.now(),
): { readonly label: string; readonly tone: TagTone } | null {
  if (!effectiveFrom && !expiresAt) return null;
  if (expiresAt) {
    const exp = Date.parse(expiresAt);
    if (!Number.isNaN(exp) && exp < nowMs) {
      return { label: `已过期（${expiresAt.slice(0, 10)}）`, tone: 'red' };
    }
  }
  if (effectiveFrom) {
    const start = Date.parse(effectiveFrom);
    if (!Number.isNaN(start) && start > nowMs) {
      return { label: `将于 ${effectiveFrom.slice(0, 10)} 生效`, tone: 'orange' };
    }
  }
  if (expiresAt) {
    return { label: `有效期至 ${expiresAt.slice(0, 10)}`, tone: 'gray' };
  }
  return null;
}

/** 面向中小企业的聚合状态文案 */
export function getFriendlyDocStatusLabel(status: KbDocumentStatus): string {
  if (status === 'READY') return '已生效';
  if (status === 'FAILED') return '学习失败';
  if (status === 'REJECTED_UNSAFE') return '审核未通过';
  if (status === 'QUEUED') return '排队学习中';
  return 'AI 学习中';
}
