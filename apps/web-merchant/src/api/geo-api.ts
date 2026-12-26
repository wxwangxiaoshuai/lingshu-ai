import { merchantFetch } from '../api-client';
import { consumeSyndicateGenerateStream } from './geo-generate-stream';

import type {
  GeoOverviewDto,
  GeoKeywordItemDto,
  GeoAnchorPageItemDto,
  GeoSyndicateItemDto,
  GeoProbeEvidenceDto,
  GeoPoiAuditItemDto,
  GeoSyndicateChannelMetricsItemDto,
  MapPoiRadarSnapshotDto,
} from '@lingshu/shared';
export type {GeoOverviewDto, GeoKeywordItemDto, GeoAnchorPageItemDto, GeoSyndicateItemDto, GeoProbeEvidenceDto, GeoPoiAuditItemDto, GeoSyndicateChannelMetricsItemDto} from '@lingshu/shared';
function write<T=unknown>(path:string,body:unknown,method='POST'){
  return merchantFetch<{data:T}>('/api/v1/merchant/geo/'+path,{method,body:JSON.stringify(body)})
}
export const geoApi = {
  getOverview: (storeId='',days='30',model='FIRST_TOUCH') => merchantFetch<{ data: GeoOverviewDto }>(`/api/v1/merchant/geo/overview?${new URLSearchParams({days,model,...storeId?{storeId}:{}})}`),
  preview:(body:unknown)=>write<string>('anchor-pages/preview',body),
  settings:(id:string,autoRefreshOnCompliancePass:boolean)=>write(`anchor-pages/${id}/settings`,{autoRefreshOnCompliancePass},'PATCH'),
  edit:(id:string,body:unknown)=>write(`keywords/${id}`,body,'PATCH'),
  eliminate:(id:string,replacementKeyword?:string)=>write(`keywords/${id}/eliminate`,{replacementKeyword}),
  probe:(id:string,probeMode:string)=>write('probes/run',{keywordIds:[id],probeMode,idempotencyKey:crypto.randomUUID()}),
  publish:(id:string,body:unknown)=>write<{content:GeoSyndicateItemDto}>(`syndicate/${id}/publish`,body),
  listKeywords: () => merchantFetch<{ data: GeoKeywordItemDto[] }>('/api/v1/merchant/geo/keywords'),
  createKeyword: (body: { keyword: string; category?: string; competitorNames:string[];storeId?:string }) =>
    merchantFetch<{ data: GeoKeywordItemDto }>('/api/v1/merchant/geo/keywords', {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  coldStartDiagnose: (body: { storeId?:string;storeName?: string; mainBusiness?: string; city?: string }) =>
    merchantFetch<{ data: { validCount:number;diagnosisId: string; previewAnchorPageId: string; previewAnchorUrl: string; upgradeHint?: string } }>(
      '/api/v1/merchant/geo/diagnosis/cold-start',
      { method: 'POST', body: JSON.stringify(body) },
    ),
  getProbeEvidence: (resultId: string) =>
    merchantFetch<{ data: GeoProbeEvidenceDto }>(`/api/v1/merchant/geo/probes/results/${resultId}/evidence`),
  listAnchorPages: () => merchantFetch<{ data: GeoAnchorPageItemDto[] }>('/api/v1/merchant/geo/anchor-pages'),
  upsertAnchorPage: (body: {
    storeId?: string | null;
    tenantSlug: string;
    storeSlug?: string | null;
    city?: string | null;
    templateCode: string;
    expectedSnapshotVersion:number;draftSnapshot: Record<string, unknown>;
  }) =>
    merchantFetch<{ data: GeoAnchorPageItemDto }>('/api/v1/merchant/geo/anchor-pages', {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  publishAnchorPage: (id: string,expectedSnapshotVersion:number) =>
    merchantFetch<{ data: GeoAnchorPageItemDto }>(`/api/v1/merchant/geo/anchor-pages/${id}/publish`, {body:JSON.stringify({expectedSnapshotVersion}),
      method: 'POST',
    }),
  listSyndicate: () => merchantFetch<{ data: GeoSyndicateItemDto[] }>('/api/v1/merchant/geo/syndicate'),
  generateSyndicate: (body: { keywordId: string; channel: string;softAttributionCode?:string;idempotencyKey?:string }) =>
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
      failed?: ReadonlyArray<{ keywordId: string; channel: string; errorCode?: string; message?: string; reason?: string }>;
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
    write<{ content: GeoSyndicateItemDto }>(
      `syndicate/${contentId}/regenerate-infocards`,
      { idempotencyKey: idempotencyKey ?? crypto.randomUUID() },
    ),
  batchDispatch: (body: {
    items: ReadonlyArray<{
      contentId: string;
      publishMode: string;
      scheduledAtIso?: string | null;
      slotId?: string | null;
    }>;
    idempotencyKey: string;
  }) =>
    write<{
      dispatched: ReadonlyArray<{ contentId: string; status: string; scheduledAtIso?: string | null }>;
      rejected: ReadonlyArray<{ contentId: string; errorCode: string; message: string }>;
    }>('syndicate/batch-dispatch', body),
  cancelSchedule: (contentId: string) =>
    write<{ content: GeoSyndicateItemDto }>(`syndicate/${contentId}/cancel-schedule`, {}),
  getChannelMetrics: () =>
    merchantFetch<{
      data: ReadonlyArray<GeoSyndicateChannelMetricsItemDto>;
    }>('/api/v1/merchant/geo/syndicate/channel-metrics'),
  getIndustryPlaybooks: () =>
    merchantFetch<{
      data: {
        currentIndustry: string;
        currentSubIndustry: string | null;
        currentPlaybook: {
          displayName: string;
          recommendedChannels: readonly string[];
          contentAngleHints: readonly string[];
          antiDiversionStrict: boolean;
        };
      };
    }>('/api/v1/merchant/geo/industry-playbooks'),
  submitBacklink: (contentId: string, publishedUrl: string) =>
    merchantFetch<{ data: GeoSyndicateItemDto }>(`/api/v1/merchant/geo/syndicate/${contentId}/backlink`, {
      method: 'POST',
      body: JSON.stringify({ publishedUrl }),
    }),
  publicationCode:(id:string)=>merchantFetch<{data:{downloadUrl:string;expiresAtIso:string}|null}>(`/api/v1/merchant/geo/publication-code/${id}`),
  cancel:(id:string)=>merchantFetch(`/api/v1/merchant/desktop/executions/${id}/cancel`,{method:'POST',body:JSON.stringify({reason:'商家取消发布'})}),
  refreshVerifyMedia: (executionId: string) =>
    merchantFetch<{ data: { requested: boolean } }>(`/api/v1/merchant/desktop/executions/${executionId}/refresh-verify-media`, {
      method: 'POST',
    }),
  listPoiAudits: () => merchantFetch<{ data: GeoPoiAuditItemDto[] }>('/api/v1/merchant/geo/poi-audits'),
  getLatestStoreRadar: (storeId: string) =>
    merchantFetch<{ audits: GeoPoiAuditItemDto[]; latestSnapshot: MapPoiRadarSnapshotDto | null }>(
      `/api/v1/merchant/map/stores/${encodeURIComponent(storeId)}/radar/latest`,
    ),
  runPoiAudits: (storeId?:string) =>
    merchantFetch<{ data: GeoPoiAuditItemDto[] }>('/api/v1/merchant/geo/poi-audits/run', {
      method: 'POST',
      body: JSON.stringify({storeId}),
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
