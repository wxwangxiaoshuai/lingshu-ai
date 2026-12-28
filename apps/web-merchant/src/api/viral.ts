import type {
  FeedViralTaskBody,
  GenerateViralDraftsBody,
  PublishViralTaskBody,
  PutViralMonitorsBody,
  ReconcileViralPublishBody,
  RenderViralDraftBody,
  UpdateViralDraftBody,
} from '@lingshu/shared';
import { merchantFetch } from '../api-client';
import type {
  ViralCandidateAssetView,
  ViralDraftView,
  ViralGeneView,
  ViralMetricsSnapshotView,
  ViralMonitorsResponse,
  ViralRadarItemView,
  ViralRoiOverviewResponse,
  ViralTaskDetailResponse,
  ViralTaskSummaryView,
} from './viral-types';

export type * from './viral-types';

export const viralApi = {
  getMonitors(storeId?: string, signal?: AbortSignal) {
    const qs = storeId ? `?storeId=${encodeURIComponent(storeId)}` : '';
    return merchantFetch<ViralMonitorsResponse>(`/api/v1/merchant/viral/monitors${qs}`, { signal });
  },
  saveMonitors(body: PutViralMonitorsBody) {
    return merchantFetch('/api/v1/merchant/viral/monitors', { method: 'PUT', body: JSON.stringify(body) });
  },
  listRadar(params: { storeId?: string; includeIgnored?: boolean }, signal?: AbortSignal) {
    const q = new URLSearchParams();
    if (params.storeId) q.set('storeId', params.storeId);
    if (params.includeIgnored) q.set('includeIgnored', 'true');
    const qs = q.toString();
    return merchantFetch<{ readonly items: readonly ViralRadarItemView[] }>(
      `/api/v1/merchant/viral/radar${qs ? `?${qs}` : ''}`,
      { signal },
    );
  },
  refreshRadar(storeId?: string) {
    return merchantFetch<{ readonly triggered: boolean; readonly cooldownSeconds: number }>(
      '/api/v1/merchant/viral/radar/refresh',
      { method: 'POST', body: JSON.stringify({ storeId }) },
    );
  },
  ignoreRadar(id: string) {
    return merchantFetch(`/api/v1/merchant/viral/radar/${encodeURIComponent(id)}/ignore`, {
      method: 'POST',
      body: JSON.stringify({}),
    });
  },
  restoreRadar(id: string) {
    return merchantFetch(`/api/v1/merchant/viral/radar/${encodeURIComponent(id)}/restore`, {
      method: 'POST',
      body: JSON.stringify({}),
    });
  },
  feedTask(body: FeedViralTaskBody) {
    return merchantFetch<{ readonly id: string; readonly title: string }>('/api/v1/merchant/viral/tasks/feed', {
      method: 'POST',
      body: JSON.stringify(body),
    });
  },
  retryDeconstruct(taskId: string) {
    return merchantFetch(`/api/v1/merchant/viral/tasks/${encodeURIComponent(taskId)}/deconstruct/retry`, {
      method: 'POST',
      body: JSON.stringify({}),
    });
  },
  generateDrafts(taskId: string, body: GenerateViralDraftsBody) {
    return merchantFetch(`/api/v1/merchant/viral/tasks/${encodeURIComponent(taskId)}/generate`, {
      method: 'POST',
      body: JSON.stringify(body),
    });
  },
  listTasks(storeId?: string, signal?: AbortSignal) {
    const qs = storeId ? `?storeId=${encodeURIComponent(storeId)}` : '';
    return merchantFetch<{ readonly items: readonly ViralTaskSummaryView[] }>(
      `/api/v1/merchant/viral/tasks${qs}`,
      { signal },
    );
  },
  getTaskDetail(taskId: string, signal?: AbortSignal) {
    return merchantFetch<ViralTaskDetailResponse>(
      `/api/v1/merchant/viral/tasks/${encodeURIComponent(taskId)}`,
      { signal },
    );
  },
  updateDraft(draftId: string, body: UpdateViralDraftBody) {
    return merchantFetch<ViralDraftView>(`/api/v1/merchant/viral/drafts/${encodeURIComponent(draftId)}`, {
      method: 'PUT',
      body: JSON.stringify(body),
    });
  },
  renderDraft(draftId: string, body: RenderViralDraftBody) {
    return merchantFetch<{ readonly renderJobId?: string }>(
      `/api/v1/merchant/viral/drafts/${encodeURIComponent(draftId)}/render`,
      { method: 'POST', body: JSON.stringify(body) },
    );
  },
  cancelRenderJob(jobId: string) {
    return merchantFetch(`/api/v1/merchant/viral/render-jobs/${encodeURIComponent(jobId)}/cancel`, {
      method: 'POST',
      body: JSON.stringify({}),
    });
  },
  publishTask(taskId: string, body: PublishViralTaskBody) {
    return merchantFetch(`/api/v1/merchant/viral/tasks/${encodeURIComponent(taskId)}/publish`, {
      method: 'POST',
      body: JSON.stringify(body),
    });
  },
  retryPublishItem(itemId: string) {
    return merchantFetch(`/api/v1/merchant/viral/publish-items/${encodeURIComponent(itemId)}/retry`, {
      method: 'POST',
      body: JSON.stringify({}),
    });
  },
  resumePublishItem(itemId: string) {
    return merchantFetch(`/api/v1/merchant/viral/publish-items/${encodeURIComponent(itemId)}/resume`, {
      method: 'POST',
      body: JSON.stringify({}),
    });
  },
  reconcilePublishItem(itemId: string, body: ReconcileViralPublishBody) {
    return merchantFetch(`/api/v1/merchant/viral/publish-items/${encodeURIComponent(itemId)}/reconcile`, {
      method: 'POST',
      body: JSON.stringify(body),
    });
  },
  cancelPublishItem(itemId: string) {
    return merchantFetch(`/api/v1/merchant/viral/publish-items/${encodeURIComponent(itemId)}/cancel`, {
      method: 'POST',
      body: JSON.stringify({}),
    });
  },
  listGenes(storeId?: string, signal?: AbortSignal) {
    const qs = storeId ? `?storeId=${encodeURIComponent(storeId)}` : '';
    return merchantFetch<{ readonly items: readonly ViralGeneView[] }>(
      `/api/v1/merchant/viral/genes${qs}`,
      { signal },
    );
  },
  promoteTaskToGene(taskId: string, body: { readonly name: string; readonly scope: 'BRAND_SHARED' | 'STORE_ONLY' }) {
    return merchantFetch(`/api/v1/merchant/viral/genes/from-task/${encodeURIComponent(taskId)}`, {
      method: 'POST',
      body: JSON.stringify(body),
    });
  },
  getRoiOverview(storeId?: string, signal?: AbortSignal) {
    const qs = storeId ? `?storeId=${encodeURIComponent(storeId)}` : '';
    return merchantFetch<ViralRoiOverviewResponse>(`/api/v1/merchant/viral/roi/summary${qs}`, { signal });
  },
  getWorkTrend(itemId: string, signal?: AbortSignal) {
    return merchantFetch<{ readonly items: readonly ViralMetricsSnapshotView[] }>(
      `/api/v1/merchant/viral/roi/works/${encodeURIComponent(itemId)}/trend`,
      { signal },
    );
  },
  refreshWorkMetrics(itemId: string) {
    return merchantFetch(`/api/v1/merchant/viral/roi/works/${encodeURIComponent(itemId)}/refresh`, {
      method: 'POST',
      body: JSON.stringify({}),
    });
  },
  /** 严格对齐 /api/v1/merchant/assets .strict() 查询契约 */
  listCandidateAssets(
    params?: { readonly storeId?: string; readonly mediaType?: 'IMAGE' | 'VIDEO'; readonly q?: string; readonly limit?: number },
    signal?: AbortSignal,
  ) {
    const q = new URLSearchParams({ status: 'ACTIVE', limit: String(params?.limit ?? 24) });
    if (params?.storeId) q.set('storeId', params.storeId);
    if (params?.mediaType) q.set('mediaType', params.mediaType);
    if (params?.q?.trim()) q.set('q', params.q.trim());
    return merchantFetch<{ readonly items: readonly ViralCandidateAssetView[] }>(
      `/api/v1/merchant/assets?${q.toString()}`,
      { signal },
    );
  },
  listDesktopSlots(platform?: string, signal?: AbortSignal) {
    const qs = platform ? `?platform=${encodeURIComponent(platform)}` : '';
    return merchantFetch<{
      readonly items: ReadonlyArray<{
        readonly id: string;
        readonly platform: string;
        readonly accountLabel?: string;
        readonly health?: string;
      }>;
    }>(`/api/v1/merchant/desktop/slots${qs}`, { signal });
  },
};
