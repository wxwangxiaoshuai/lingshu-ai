import { merchantFetch } from '../api-client';
import { consumeSyndicateGenerateStream } from './geo-generate-stream';

import type {
  BatchDispatchGeoSyndicateBody,
  GeoOverviewDto,
  GeoKeywordItemDto,
  GeoAnchorPageItemDto,
  GeoSyndicateItemDto,
  GeoProbeEvidenceDto,
  GeoProbeMode,
  GeoPoiAuditItemDto,
  GeoSyndicateChannelMetricsItemDto,
  MapPoiRadarSnapshotDto,
} from '@lingshu/shared';
export type {
  GeoOverviewDto,
  GeoKeywordItemDto,
  GeoAnchorPageItemDto,
  GeoSyndicateItemDto,
  GeoProbeEvidenceDto,
  GeoPoiAuditItemDto,
  GeoSyndicateChannelMetricsItemDto,
} from '@lingshu/shared';

export interface GeoIndustryPlaybookSummaryDto {
  readonly industryCode?: string;
  readonly subIndustryCode?: string | null;
  readonly displayName: string;
  readonly recommendedChannels: readonly string[];
  readonly contentAngleHints: readonly string[];
  readonly antiDiversionStrict: boolean;
}

export interface MerchantTenantPlaybookDto {
  readonly id: string;
  readonly name: string;
  readonly industry: string;
  readonly industryLabel: string;
  readonly subIndustry: string | null;
  readonly subIndustryLabel: string | null;
  readonly canEditIndustry: boolean;
  readonly playbook: GeoIndustryPlaybookSummaryDto;
}

export interface GeoBatchDispatchResultDto {
  readonly dispatched: ReadonlyArray<{ contentId: string; executionId: string; status: string }>;
  readonly scheduled: ReadonlyArray<{ contentId: string; scheduledAt: string; scheduleNonce: string }>;
  readonly queuedOffline: ReadonlyArray<{ contentId: string; executionId: string }>;
  readonly failed: ReadonlyArray<{ contentId: string; code: string; message: string }>;
}

export interface DesktopOnlineStatusDto {
  readonly onlineCount: number;
  readonly hasOnlineDevice: boolean;
}

function write<T = unknown>(path: string, body: unknown, method = 'POST') {
  return merchantFetch<{ data: T }>('/api/v1/merchant/geo/' + path, {
    method,
    body: JSON.stringify(body),
  });
}

export const geoApi = {
  getOverview: (storeId = '', days = '30', model = 'FIRST_TOUCH') =>
    merchantFetch<{ data: GeoOverviewDto }>(
      `/api/v1/merchant/geo/overview?${new URLSearchParams({ days, model, ...(storeId ? { storeId } : {}) })}`,
    ),
  preview: (body: unknown) => write<string>('anchor-pages/preview', body),
  settings: (id: string, autoRefreshOnCompliancePass: boolean) =>
    write(`anchor-pages/${id}/settings`, { autoRefreshOnCompliancePass }, 'PATCH'),
  edit: (id: string, body: unknown) => write(`keywords/${id}`, body, 'PATCH'),
  eliminate: (id: string, replacementKeyword?: string) =>
    write(`keywords/${id}/eliminate`, { replacementKeyword }),
  /** 支持单条或批量问题探测，统一按数组提交 POST /probes/run */
  probe: (keywordIds: string | readonly string[], probeMode: GeoProbeMode | string) => {
    const ids = Array.isArray(keywordIds) ? [...keywordIds] : [keywordIds];
    return write('probes/run', { keywordIds: ids, probeMode, idempotencyKey: crypto.randomUUID() });
  },
  publish: (id: string, body: unknown) =>
    write<{ content: GeoSyndicateItemDto }>(`syndicate/${id}/publish`, body),
  listKeywords: () => merchantFetch<{ data: GeoKeywordItemDto[] }>('/api/v1/merchant/geo/keywords'),
  createKeyword: (body: { keyword: string; category?: string; competitorNames: string[]; storeId?: string }) =>
    merchantFetch<{ data: GeoKeywordItemDto }>('/api/v1/merchant/geo/keywords', {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  coldStartDiagnose: (body: { storeId?: string; storeName?: string; mainBusiness?: string; city?: string }) =>
    merchantFetch<{
      data: {
        validCount: number;
        diagnosisId: string;
        previewAnchorPageId: string;
        previewAnchorUrl: string;
        upgradeHint?: string;
      };
    }>('/api/v1/merchant/geo/diagnosis/cold-start', { method: 'POST', body: JSON.stringify(body) }),
  getProbeEvidence: (resultId: string) =>
    merchantFetch<{ data: GeoProbeEvidenceDto }>(`/api/v1/merchant/geo/probes/results/${resultId}/evidence`),
  listAnchorPages: () => merchantFetch<{ data: GeoAnchorPageItemDto[] }>('/api/v1/merchant/geo/anchor-pages'),
  upsertAnchorPage: (body: {
    storeId?: string | null;
    tenantSlug: string;
    storeSlug?: string | null;
    city?: string | null;
    templateCode: string;
    expectedSnapshotVersion: number;
    draftSnapshot: Record<string, unknown>;
  }) =>
    merchantFetch<{ data: GeoAnchorPageItemDto }>('/api/v1/merchant/geo/anchor-pages', {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  publishAnchorPage: (id: string, expectedSnapshotVersion: number) =>
    merchantFetch<{ data: GeoAnchorPageItemDto }>(`/api/v1/merchant/geo/anchor-pages/${id}/publish`, {
      body: JSON.stringify({ expectedSnapshotVersion }),
      method: 'POST',
    }),
  listSyndicate: () => merchantFetch<{ data: GeoSyndicateItemDto[] }>('/api/v1/merchant/geo/syndicate'),
  generateSyndicate: (body: {
    keywordId: string;
    channel: string;
    softAttributionCode?: string;
    idempotencyKey?: string;
  }) =>
    merchantFetch<{ data: { content: GeoSyndicateItemDto } }>('/api/v1/merchant/geo/syndicate/generate', {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  batchGenerate: (body: {
    keywordIds: readonly string[];
    channels: readonly string[];
    softAttributionCode?: string;
    customMediaFileIds?: readonly string[];
    idempotencyKey: string;
  }) =>
    write<{
      batchGroupId: string;
      items: readonly GeoSyndicateItemDto[];
      failed?: ReadonlyArray<{
        keywordId: string;
        channel: string;
        errorCode?: string;
        message?: string;
        reason?: string;
      }>;
      failedChannels?: ReadonlyArray<{ keywordId: string; channel: string; reason: string }>;
      trialRemaining?: number | null;
    }>('syndicate/batch-generate', body),
  batchGenerateStream: consumeSyndicateGenerateStream,
  updateVariant: (
    contentId: string,
    body: {
      title?: string;
      summary?: string;
      mediaSource?: 'UPLOADED' | 'NONE';
      bodyMarkdown?: string;
      tags?: readonly string[];
      mediaFileIds?: readonly string[];
      expectedUpdatedAt: string;
    },
  ) => write<{ content: GeoSyndicateItemDto }>(`syndicate/${contentId}`, body, 'PATCH'),
  regenerateInfoCards: (contentId: string, idempotencyKey?: string) =>
    write<{ content: GeoSyndicateItemDto }>(`syndicate/${contentId}/regenerate-infocards`, {
      idempotencyKey: idempotencyKey ?? crypto.randomUUID(),
    }),
  /** 对齐 @lingshu/shared BatchDispatchGeoSyndicateBody 与四数组回执 */
  batchDispatch: (body: BatchDispatchGeoSyndicateBody) =>
    write<GeoBatchDispatchResultDto>('syndicate/batch-dispatch', body),
  cancelSchedule: (contentId: string) =>
    write<{ content: GeoSyndicateItemDto }>(`syndicate/${contentId}/cancel-schedule`, {}),
  getChannelMetrics: (params?: { storeId?: string; windowDays?: '7' | '30' | '90' }) => {
    const qs = new URLSearchParams();
    if (params?.storeId) qs.set('storeId', params.storeId);
    if (params?.windowDays) qs.set('windowDays', params.windowDays);
    const suffix = qs.toString() ? `?${qs.toString()}` : '';
    return merchantFetch<{ data: ReadonlyArray<GeoSyndicateChannelMetricsItemDto> }>(
      `/api/v1/merchant/geo/syndicate/channel-metrics${suffix}`,
    );
  },
  /** 读取当前租户所属行业及推荐发文平台（复用既有 /tenant/profile） */
  getTenantPlaybook: () =>
    merchantFetch<{ data: MerchantTenantPlaybookDto }>('/api/v1/merchant/tenant/profile'),
  /** 全行业打法目录数组 */
  getIndustryPlaybooks: () =>
    merchantFetch<{ data: ReadonlyArray<GeoIndustryPlaybookSummaryDto> }>(
      '/api/v1/merchant/geo/industry-playbooks',
    ),
  /** 按当前门店过滤在线电脑助手台数，接口异常时安全降级为离线 */
  getDesktopOnlineStatus: async (storeId?: string): Promise<DesktopOnlineStatusDto> => {
    try {
      const res = await merchantFetch<{
        data?: { devices?: ReadonlyArray<{ online: boolean; storeId: string | null }> };
      }>('/api/v1/merchant/desktop/overview', { skipAuthRedirect: true });
      const devices = res.data?.devices ?? [];
      const onlineCount = devices.filter(
        (d) => d.online && (!storeId || !d.storeId || d.storeId === storeId),
      ).length;
      return { onlineCount, hasOnlineDevice: onlineCount > 0 };
    } catch {
      return { onlineCount: 0, hasOnlineDevice: false };
    }
  },
  submitBacklink: (contentId: string, publishedUrl: string) =>
    merchantFetch<{ data: GeoSyndicateItemDto }>(`/api/v1/merchant/geo/syndicate/${contentId}/backlink`, {
      method: 'POST',
      body: JSON.stringify({ publishedUrl }),
    }),
  publicationCode: (id: string) =>
    merchantFetch<{ data: { downloadUrl: string; expiresAtIso: string } | null }>(
      `/api/v1/merchant/geo/publication-code/${id}`,
    ),
  cancel: (id: string) =>
    merchantFetch(`/api/v1/merchant/desktop/executions/${id}/cancel`, {
      method: 'POST',
      body: JSON.stringify({ reason: '商家取消发布' }),
    }),
  refreshVerifyMedia: (executionId: string) =>
    merchantFetch<{ data: { requested: boolean } }>(
      `/api/v1/merchant/desktop/executions/${executionId}/refresh-verify-media`,
      { method: 'POST' },
    ),
  listPoiAudits: () => merchantFetch<{ data: GeoPoiAuditItemDto[] }>('/api/v1/merchant/geo/poi-audits'),
  getLatestStoreRadar: (storeId: string) =>
    merchantFetch<{ audits: GeoPoiAuditItemDto[]; latestSnapshot: MapPoiRadarSnapshotDto | null }>(
      `/api/v1/merchant/map/stores/${encodeURIComponent(storeId)}/radar/latest`,
    ),
  runPoiAudits: (storeId?: string) =>
    merchantFetch<{ data: GeoPoiAuditItemDto[] }>('/api/v1/merchant/geo/poi-audits/run', {
      method: 'POST',
      body: JSON.stringify({ storeId }),
    }),
  resolvePoiAudit: (auditId: string) =>
    merchantFetch<{ data: GeoPoiAuditItemDto }>(`/api/v1/merchant/geo/poi-audits/${auditId}/resolve`, {
      method: 'POST',
    }),
  retainDowngradeStore: (storeId: string) =>
    merchantFetch<{ data: { demotedCount: number } }>('/api/v1/merchant/geo/downgrade/retain-store', {
      method: 'POST',
      body: JSON.stringify({ storeId }),
    }),
};
