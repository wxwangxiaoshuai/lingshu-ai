import type {
  ApplyScrmFeedbackBody,
  DraftScrmMomentsBody,
  DraftScrmWakeupBody,
  TriggerScrmContactSyncBody,
  UpdateScrmMomentsBody,
  UpdateScrmNurtureAutomationBody,
  UpdateScrmWakeupBody,
  WecomAssetPreviewDto,
  WecomCampaignStatus,
  WecomFeedbackKind,
  WecomFeedbackStatus,
  WecomFeedbackTarget,
  WecomMomentsRhythm,
  WecomNurtureApproveBody,
  WecomPlanEntitlements,
  WecomWakeupGroupSummary,
} from '@lingshu/shared';
import { merchantFetch } from '../../api-client';

export interface ScrmNurtureOverviewDto {
  readonly planCode: string;
  readonly entitlements: WecomPlanEntitlements;
  readonly activeStoreCount: number;
  readonly silentEligibleCount: number;
  readonly silentSkippedCount: number;
  readonly wakeupQuota: { readonly used: number; readonly limit: number };
  readonly momentsQuota: { readonly used: number; readonly limit: number };
  readonly autoWakeupEnabled: boolean;
  readonly autoMomentsEnabled: boolean;
  readonly lastContactSyncAt: string | null;
}

export interface ScrmContactSyncRunDto {
  readonly id: string;
  readonly status: string;
  readonly syncedCount: number;
  readonly mergedCount: number;
  readonly skippedCount: number;
  readonly maxCap: number;
  readonly startedAt: string;
  readonly finishedAt: string | null;
}

export interface ScrmWakeupCampaignDto {
  readonly id: string;
  readonly storeId: string | null;
  readonly title: string;
  readonly status: WecomCampaignStatus;
  readonly eligibleCount: number;
  readonly skippedSummaryJson: Record<string, number>;
  readonly groupsJson: WecomWakeupGroupSummary[];
  readonly totalStaffCount: number;
  readonly confirmedStaffCount: number;
  readonly deliveredCustomerCount: number;
  readonly replied72hCount: number;
  readonly progressed72hCount: number;
  readonly dispatchedAt: string | null;
  readonly createdAt: string;
}

export interface ScrmWakeupDetailDto {
  readonly campaign: ScrmWakeupCampaignDto;
  readonly dispatches: ReadonlyArray<{
    readonly id: string;
    readonly groupKey: string;
    readonly wecomUserId: string;
    readonly staffName: string;
    readonly targetCount: number;
    readonly dispatchStatus: string;
    readonly sentCount: number;
    readonly rejectedCount: number;
    readonly lastNudgedAt: string | null;
    readonly dispatchedAt: string | null;
  }>;
  readonly recipients: ReadonlyArray<{
    readonly id: string;
    readonly externalUserId: string;
    readonly receiptStatus: string;
    readonly rejectReasonText: string | null;
  }>;
  readonly assetPreviews?: Readonly<Record<string, WecomAssetPreviewDto>>;
}

export interface ScrmMomentsTaskDto {
  readonly id: string;
  readonly storeId: string | null;
  readonly rhythm: WecomMomentsRhythm;
  readonly scheduledDate: string;
  readonly dispatchedDateKey: string | null;
  readonly contentText: string;
  readonly assetIdsJson: string[];
  readonly targetWecomUserIdsJson: string[];
  readonly complianceStatus: 'PASS' | 'WARN' | 'BLOCK';
  readonly complianceSummary: string | null;
  readonly status: WecomCampaignStatus;
  readonly totalStaffCount: number;
  readonly publishedStaffCount: number;
  readonly visibleCustomerCount: number;
  readonly dispatchedAt: string | null;
}

export interface ScrmFeedbackInsightDto {
  readonly id: string;
  readonly storeId: string | null;
  readonly kind: WecomFeedbackKind;
  readonly title: string;
  readonly hitCount: number;
  readonly maskedSampleQuotesJson: string[];
  readonly suggestedTarget: WecomFeedbackTarget;
  readonly suggestedTitle: string;
  readonly suggestedContent: string;
  readonly status: WecomFeedbackStatus;
  readonly submittedByName?: string | null;
  readonly appliedTargetsJson: Record<string, { readonly targetRefId: string; readonly deepLink: string }>;
}

const CAMPAIGN_STATUS_LABELS: Readonly<Record<string, string>> = {
  DRAFT: '草稿',
  PENDING_APPROVAL: '待审批',
  DISPATCHING: '下发中',
  SENT: '已下发',
  PARTIAL_FAILED: '部分失败',
  FAILED: '下发失败',
  CANCELLED: '已取消',
  UNKNOWN: '状态待核实',
};

const DISPATCH_STATUS_LABELS: Readonly<Record<string, string>> = {
  PENDING: '待派发',
  DISPATCHED: '待员工确认',
  CONFIRMED: '员工已发送',
  PARTIAL_REJECTED: '部分未送达',
  STAFF_RESIGNED: '员工已离职',
  FAILED: '派发失败',
  UNKNOWN: '状态待核实',
};

const SYNC_STATUS_LABELS: Readonly<Record<string, string>> = {
  RUNNING: '同步中',
  PAUSED_RATE_LIMIT: '限流等待重试',
  COMPLETED: '已完成',
  CAP_REACHED: '已达 5,000 上限',
  CANCELLED: '已取消',
  FAILED: '同步失败',
};

export function formatCampaignStatusLabel(status: string): string {
  return CAMPAIGN_STATUS_LABELS[status] ?? '处理中';
}

export function formatDispatchStatusLabel(status: string): string {
  return DISPATCH_STATUS_LABELS[status] ?? '处理中';
}

export function formatSyncStatusLabel(status: string): string {
  return SYNC_STATUS_LABELS[status] ?? '处理中';
}

/** 928 商家端「养熟与复盘」API 客户端（全路径带 /api/v1/merchant 前缀） */
export const scrmNurtureApi = {
  getOverview() {
    return merchantFetch<ScrmNurtureOverviewDto>('/api/v1/merchant/scrm/nurture/overview');
  },
  triggerContactSync(body: TriggerScrmContactSyncBody = {}) {
    return merchantFetch<ScrmContactSyncRunDto>('/api/v1/merchant/scrm/contacts/sync', { method: 'POST', body: JSON.stringify(body) });
  },
  getLatestContactSync() {
    return merchantFetch<ScrmContactSyncRunDto | null>('/api/v1/merchant/scrm/contacts/sync/latest');
  },
  listWakeupCampaigns(params?: { storeId?: string; status?: string }) {
    const qs = new URLSearchParams();
    if (params?.storeId) qs.set('storeId', params.storeId);
    if (params?.status) qs.set('status', params.status);
    const suffix = qs.toString() ? `?${qs.toString()}` : '';
    return merchantFetch<{ readonly items: ScrmWakeupCampaignDto[] }>(`/api/v1/merchant/scrm/wakeup/campaigns${suffix}`);
  },
  draftWakeup(body: DraftScrmWakeupBody) {
    return merchantFetch<ScrmWakeupCampaignDto>('/api/v1/merchant/scrm/wakeup/campaigns/draft', { method: 'POST', body: JSON.stringify(body) });
  },
  getWakeupDetail(id: string) {
    return merchantFetch<ScrmWakeupDetailDto>(`/api/v1/merchant/scrm/wakeup/campaigns/${encodeURIComponent(id)}`);
  },
  updateWakeup(id: string, body: UpdateScrmWakeupBody) {
    return merchantFetch<ScrmWakeupCampaignDto>(`/api/v1/merchant/scrm/wakeup/campaigns/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      body: JSON.stringify(body),
    });
  },
  approveWakeup(id: string, body: WecomNurtureApproveBody) {
    return merchantFetch<ScrmWakeupCampaignDto>(`/api/v1/merchant/scrm/wakeup/campaigns/${encodeURIComponent(id)}/approve`, {
      method: 'POST',
      body: JSON.stringify(body),
    });
  },
  nudgeWakeup(id: string) {
    return merchantFetch<{ readonly nudgedCount: number; readonly skippedCooldownCount: number }>(
      `/api/v1/merchant/scrm/wakeup/campaigns/${encodeURIComponent(id)}/nudge`,
      { method: 'POST', body: JSON.stringify({}) },
    );
  },
  listMomentsTasks(params?: { storeId?: string; status?: string }) {
    const qs = new URLSearchParams();
    if (params?.storeId) qs.set('storeId', params.storeId);
    if (params?.status) qs.set('status', params.status);
    const suffix = qs.toString() ? `?${qs.toString()}` : '';
    return merchantFetch<{
      readonly items: ScrmMomentsTaskDto[];
      readonly assetPreviews?: Readonly<Record<string, WecomAssetPreviewDto>>;
    }>(`/api/v1/merchant/scrm/moments/tasks${suffix}`);
  },
  draftMoments(body: DraftScrmMomentsBody) {
    return merchantFetch<{ readonly items: ScrmMomentsTaskDto[] }>('/api/v1/merchant/scrm/moments/tasks/draft', {
      method: 'POST',
      body: JSON.stringify(body),
    });
  },
  updateMoments(id: string, body: UpdateScrmMomentsBody) {
    return merchantFetch<ScrmMomentsTaskDto>(`/api/v1/merchant/scrm/moments/tasks/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      body: JSON.stringify(body),
    });
  },
  approveMoments(id: string, body: WecomNurtureApproveBody) {
    return merchantFetch<ScrmMomentsTaskDto>(`/api/v1/merchant/scrm/moments/tasks/${encodeURIComponent(id)}/approve`, {
      method: 'POST',
      body: JSON.stringify(body),
    });
  },
  nudgeMoments(id: string) {
    return merchantFetch<{ readonly nudgedCount: number; readonly skippedCooldownCount: number }>(
      `/api/v1/merchant/scrm/moments/tasks/${encodeURIComponent(id)}/nudge`,
      { method: 'POST', body: JSON.stringify({}) },
    );
  },
  updateAutomation(body: UpdateScrmNurtureAutomationBody) {
    return merchantFetch<{ readonly ok: boolean }>('/api/v1/merchant/scrm/nurture/automation', { method: 'PUT', body: JSON.stringify(body) });
  },
  listFeedbackInsights(params?: { windowDays?: 7 | 30; status?: string; kind?: string }) {
    const qs = new URLSearchParams();
    if (params?.windowDays) qs.set('windowDays', String(params.windowDays));
    if (params?.status) qs.set('status', params.status);
    if (params?.kind) qs.set('kind', params.kind);
    const suffix = qs.toString() ? `?${qs.toString()}` : '';
    return merchantFetch<{
      readonly scope: 'TOP3_READONLY' | 'FULL_WITH_FEEDBACK';
      readonly items: ScrmFeedbackInsightDto[];
    }>(`/api/v1/merchant/scrm/feedback/insights${suffix}`);
  },
  getFeedbackInsightById(id: string) {
    return merchantFetch<ScrmFeedbackInsightDto>(`/api/v1/merchant/scrm/feedback/insights/${encodeURIComponent(id)}`);
  },
  refreshFeedbackInsights() {
    return merchantFetch<{ readonly items: ScrmFeedbackInsightDto[] }>('/api/v1/merchant/scrm/feedback/insights/refresh', {
      method: 'POST',
      body: JSON.stringify({}),
    });
  },
  applyFeedback(id: string, body: ApplyScrmFeedbackBody) {
    return merchantFetch<{ readonly reused: boolean; readonly targetRefId: string; readonly deepLink: string }>(
      `/api/v1/merchant/scrm/feedback/insights/${encodeURIComponent(id)}/apply`,
      { method: 'POST', body: JSON.stringify(body) },
    );
  },
  ignoreFeedback(id: string) {
    return merchantFetch<ScrmFeedbackInsightDto>(`/api/v1/merchant/scrm/feedback/insights/${encodeURIComponent(id)}/ignore`, {
      method: 'POST',
      body: JSON.stringify({}),
    });
  },
};
