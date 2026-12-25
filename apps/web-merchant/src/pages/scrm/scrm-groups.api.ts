import type {
  AiDraftGroupWelcomeBodySchema,
  ApproveScrmGroupBroadcastBodySchema,
  AssignMembersByDepartmentBodySchema,
  DraftScrmGroupBroadcastBodySchema,
  ScrmSidebarAnalyticsDto,
  StoreId,
  UpdateScrmSidebarConfigBodySchema,
  UploadScrmVerifyFileBodySchema,
  UpsertScrmGroupWelcomeTemplateBodySchema,
  WecomGroupHealthStatus,
} from '@lingshu/shared';
import { merchantFetch } from '../../api-client';

export type UpdateScrmSidebarConfigInput = (typeof UpdateScrmSidebarConfigBodySchema)['_input'];
export type UploadScrmVerifyFileInput = (typeof UploadScrmVerifyFileBodySchema)['_input'];
export type AssignMembersByDepartmentInput = (typeof AssignMembersByDepartmentBodySchema)['_input'];
export type UpsertScrmGroupWelcomeTemplateInput = (typeof UpsertScrmGroupWelcomeTemplateBodySchema)['_input'];
export type AiDraftGroupWelcomeInput = (typeof AiDraftGroupWelcomeBodySchema)['_input'];
export type DraftScrmGroupBroadcastInput = (typeof DraftScrmGroupBroadcastBodySchema)['_input'];
export type ApproveScrmGroupBroadcastInput = (typeof ApproveScrmGroupBroadcastBodySchema)['_input'];

export interface ScrmSidebarConfigDto {
  readonly corpId: string;
  readonly agentId: number | null;
  readonly sidebarDomain: string | null;
  readonly sidebarDomainVerifiedAt: string | null;
  readonly sidebarAllowAllActiveMembers: boolean;
  readonly cnameTarget: string;
  readonly verifyFileName: string | null;
  readonly verifyFileUploadedAt: string | null;
  readonly authorizeUrl: string | null;
}

export interface ScrmGroupsOverviewDto {
  readonly totalGroups: number;
  readonly totalExternalMembers: number;
  readonly nearFullOrUrgentCount: number;
  readonly dormantCount: number;
  readonly activeRatePercent: number | null;
  readonly autoGroupHealthEnabled: boolean;
}

export interface ScrmGroupItemDto {
  readonly id: string;
  readonly chatId: string;
  readonly name: string;
  readonly ownerWecomUserId: string;
  readonly ownerName: string | null;
  readonly storeId: StoreId | null;
  readonly memberCount: number;
  readonly externalMemberCount: number;
  readonly healthStatus: WecomGroupHealthStatus;
}

export interface ScrmGroupWelcomeTemplateDto {
  readonly id: string;
  readonly storeId: StoreId | null;
  readonly name: string;
  readonly contentText: string;
  readonly wecomTemplateId: string | null;
  readonly lastNotifiedAt: string | null;
  readonly updatedAt: string;
}

export interface ScrmGroupBroadcastItemDto {
  readonly id: string;
  readonly title: string;
  readonly storeId: StoreId | null;
  readonly contentText: string;
  readonly status: string;
  readonly totalGroupCount: number;
  readonly deliveredGroupCount: number;
  readonly failedGroupCount: number;
  readonly totalOwnerCount: number;
  readonly confirmedOwnerCount: number;
  readonly skippedSummaryJson: Readonly<Record<string, number>>;
  readonly createdAt: string;
}

export interface ScrmGroupBroadcastDetailDto {
  readonly broadcast: ScrmGroupBroadcastItemDto;
  readonly dispatches: ReadonlyArray<{
    readonly id: string;
    readonly ownerWecomUserId: string;
    readonly ownerName: string;
    readonly dispatchStatus: string;
    readonly sentGroupCount: number;
    readonly failedGroupCount: number;
    readonly nudgeCount: number;
  }>;
  readonly targets: ReadonlyArray<{
    readonly id: string;
    readonly chatId: string;
    readonly groupName: string;
    readonly receiptStatus: string;
    readonly rejectReasonText: string | null;
    readonly sentAt: string | null;
  }>;
}

export const scrmGroupsApi = {
  getSidebarConfig() {
    return merchantFetch<ScrmSidebarConfigDto | null>('/api/v1/merchant/scrm/sidebar-config');
  },
  updateSidebarConfig(body: UpdateScrmSidebarConfigInput) {
    return merchantFetch<ScrmSidebarConfigDto>('/api/v1/merchant/scrm/sidebar-config', {
      method: 'PUT',
      body: JSON.stringify(body),
    });
  },
  uploadVerifyFile(body: UploadScrmVerifyFileInput) {
    return merchantFetch<{ readonly fileName: string }>('/api/v1/merchant/scrm/sidebar-config/verify-file', {
      method: 'POST',
      body: JSON.stringify(body),
    });
  },
  probeSidebarDomain() {
    return merchantFetch<{
      readonly ok: boolean;
      readonly checkedUrl?: string;
      readonly message: string;
    }>('/api/v1/merchant/scrm/sidebar-config/probe', { method: 'POST', body: '{}' });
  },
  listDepartments() {
    return merchantFetch<{
      readonly items: ReadonlyArray<{ readonly id: number; readonly name: string; readonly parentId: number }>;
    }>('/api/v1/merchant/scrm/departments');
  },
  assignMembersByDepartment(body: AssignMembersByDepartmentInput) {
    return merchantFetch<{
      readonly updatedCount: number;
      readonly conflicts: ReadonlyArray<{
        readonly memberId: string;
        readonly memberName: string;
        readonly candidateStoreIds: readonly string[];
      }>;
    }>('/api/v1/merchant/scrm/members/assign-by-department', {
      method: 'POST',
      body: JSON.stringify(body),
    });
  },
  getGroupsOverview() {
    return merchantFetch<ScrmGroupsOverviewDto | null>('/api/v1/merchant/scrm/groups/overview');
  },
  listGroups(params?: { readonly storeId?: string; readonly healthStatus?: string; readonly q?: string }) {
    const qs = new URLSearchParams();
    if (params?.storeId) qs.set('storeId', params.storeId);
    if (params?.healthStatus) qs.set('healthStatus', params.healthStatus);
    if (params?.q) qs.set('q', params.q);
    return merchantFetch<{ readonly items: readonly ScrmGroupItemDto[]; readonly total: number }>(
      `/api/v1/merchant/scrm/groups?${qs.toString()}`,
    );
  },
  syncGroups() {
    return merchantFetch<{ readonly syncedCount: number }>('/api/v1/merchant/scrm/groups/sync', {
      method: 'POST',
      body: '{}',
    });
  },
  updateGroupStore(chatId: string, storeId: StoreId | null) {
    return merchantFetch<{ readonly ok: boolean }>(
      `/api/v1/merchant/scrm/groups/${encodeURIComponent(chatId)}/store`,
      { method: 'PATCH', body: JSON.stringify({ storeId }) },
    );
  },
  listWelcomeTemplates() {
    return merchantFetch<{ readonly items: readonly ScrmGroupWelcomeTemplateDto[] }>(
      '/api/v1/merchant/scrm/group-welcome-templates',
    );
  },
  upsertWelcomeTemplate(body: UpsertScrmGroupWelcomeTemplateInput) {
    return merchantFetch<ScrmGroupWelcomeTemplateDto>('/api/v1/merchant/scrm/group-welcome-templates', {
      method: 'POST',
      body: JSON.stringify(body),
    });
  },
  aiDraftWelcomeTemplate(body: AiDraftGroupWelcomeInput) {
    return merchantFetch<{ readonly title: string; readonly contentText: string; readonly complianceStatus: string }>(
      '/api/v1/merchant/scrm/group-welcome-templates/ai-draft',
      { method: 'POST', body: JSON.stringify(body) },
    );
  },
  notifyWelcomeTemplate(id: string) {
    return merchantFetch<ScrmGroupWelcomeTemplateDto>(
      `/api/v1/merchant/scrm/group-welcome-templates/${encodeURIComponent(id)}/notify`,
      { method: 'POST', body: '{}' },
    );
  },
  listBroadcasts() {
    return merchantFetch<{ readonly items: readonly ScrmGroupBroadcastItemDto[] }>(
      '/api/v1/merchant/scrm/group-broadcasts',
    );
  },
  getBroadcastDetail(id: string) {
    return merchantFetch<ScrmGroupBroadcastDetailDto>(
      `/api/v1/merchant/scrm/group-broadcasts/${encodeURIComponent(id)}`,
    );
  },
  draftBroadcast(body: DraftScrmGroupBroadcastInput) {
    return merchantFetch<ScrmGroupBroadcastItemDto>('/api/v1/merchant/scrm/group-broadcasts/draft', {
      method: 'POST',
      body: JSON.stringify(body),
    });
  },
  approveBroadcast(id: string, body: ApproveScrmGroupBroadcastInput) {
    return merchantFetch<ScrmGroupBroadcastItemDto>(
      `/api/v1/merchant/scrm/group-broadcasts/${encodeURIComponent(id)}/approve`,
      { method: 'POST', body: JSON.stringify(body) },
    );
  },
  nudgeBroadcast(id: string, dispatchId?: string) {
    return merchantFetch<{ readonly nudgedCount: number }>(
      `/api/v1/merchant/scrm/group-broadcasts/${encodeURIComponent(id)}/nudge`,
      { method: 'POST', body: JSON.stringify(dispatchId ? { dispatchId } : {}) },
    );
  },
  toggleHealthPatrol(enabled: boolean) {
    return merchantFetch<{ readonly enabled: boolean }>('/api/v1/merchant/scrm/groups/health-patrol', {
      method: 'PUT',
      body: JSON.stringify({ enabled }),
    });
  },
  getSidebarAnalytics(days: 7 | 30 = 30) {
    return merchantFetch<ScrmSidebarAnalyticsDto>(`/api/v1/merchant/scrm/sidebar/analytics?days=${days}`);
  },
};
