import { useEffect, useRef } from 'react';
import type { KbDocumentStatus, KbSourceType } from '@lingshu/shared';
import { KB_BROWSER_CONSTANTS, KB_DOCUMENT_PROCESSING_STATUSES } from '@lingshu/shared/kb-labels';
import type { DateRangeValue, TagTone } from '@lingshu/ui';
import type { AdminModelAssetDto } from '../../api/model-gateway-api';

/** 管理端跨租户租户名称兜底（P1-6：PLATFORM_TENANT_ID 兜底「平台官方」，严禁只显示裸 ID） */
export function resolveTenantDisplayName(tenantId: string, tenantName: string | null): string {
  if (tenantName && tenantName.trim().length > 0) return tenantName.trim();
  if (tenantId === KB_BROWSER_CONSTANTS.PLATFORM_TENANT_ID) return '平台官方';
  return '未知租户';
}

/** 从模型网关 EMBEDDING 资产 configJson 读取默认维度与可选维度列表（P1-3） */
export function resolveEmbeddingDimensions(model?: AdminModelAssetDto | null): {
  readonly defaultDimension: number;
  readonly supportedDimensions: readonly number[];
} {
  const cfg = (model?.configJson ?? {}) as {
    defaultDimensions?: unknown;
    supportedDimensions?: unknown;
  };
  const defaultDim =
    typeof cfg.defaultDimensions === 'number' && Number.isInteger(cfg.defaultDimensions)
      ? cfg.defaultDimensions
      : 1024;
  const supported = Array.isArray(cfg.supportedDimensions)
    ? cfg.supportedDimensions.filter((v): v is number => typeof v === 'number' && Number.isInteger(v))
    : [];
  const list = supported.length > 0 ? supported : [1024, 1536];
  return {
    defaultDimension: list.includes(defaultDim) ? defaultDim : (list[0] ?? 1024),
    supportedDimensions: list,
  };
}

export function isAdminDocProcessing(status: KbDocumentStatus): boolean {
  return KB_DOCUMENT_PROCESSING_STATUSES.includes(status);
}

/** P2-1：仅 FILE/IMAGE 失败行开放重试 */
export function canRetryAdminDoc(doc: {
  readonly status: KbDocumentStatus;
  readonly sourceType: KbSourceType;
}): boolean {
  return doc.status === 'FAILED' && (doc.sourceType === 'FILE' || doc.sourceType === 'IMAGE');
}

export function getAdminDocStatusTone(status: KbDocumentStatus): TagTone {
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
  return dateYmd ? `${dateYmd}T00:00:00+08:00` : null;
}

export function toShanghaiEndIso(dateYmd: string | null | undefined): string | null {
  return dateYmd ? `${dateYmd}T23:59:59+08:00` : null;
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

/** 4 秒静默轮询 Hook（页面可见性感知 + 防并发重入） */
export function useAdminSilentPolling(
  enabled: boolean,
  onTick: () => Promise<void>,
  intervalMs = 4000,
): void {
  const tickRef = useRef(onTick);
  tickRef.current = onTick;

  useEffect(() => {
    if (!enabled) return;
    let inFlight = false;
    let disposed = false;

    const run = async () => {
      if (disposed || inFlight || document.visibilityState !== 'visible') return;
      inFlight = true;
      try {
        await tickRef.current();
      } catch {
        // 静默轮询不弹错打断
      } finally {
        inFlight = false;
      }
    };

    const timer = window.setInterval(() => {
      void run();
    }, intervalMs);

    const onVisibility = () => {
      if (document.visibilityState === 'visible') void run();
    };
    document.addEventListener('visibilitychange', onVisibility);

    return () => {
      disposed = true;
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, [enabled, intervalMs]);
}

export const ADMIN_KB_DOC_ACCEPT_MIMES: readonly string[] = [
  'application/pdf',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  'text/csv',
  'text/markdown',
  'text/plain',
];

export const ADMIN_KB_IMAGE_ACCEPT_MIMES: readonly string[] = [
  'image/png',
  'image/jpeg',
  'image/webp',
];
