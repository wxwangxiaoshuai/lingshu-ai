import type {
  LeadId,
  SidebarAiAdoptBodySchema,
  SidebarAiAssistBodySchema,
  SidebarAiAssistResultDto,
  SidebarAiNoteCommitBodySchema,
  SidebarAiNoteExtractBodySchema,
  SidebarArchiveContactBodySchema,
  SidebarAssetsQuerySchema,
  SidebarComplaintEscalateBody,
  SidebarComplaintEscalateResultDto,
  SidebarComplaintFirstAidBody,
  SidebarComplaintFirstAidResultDto,
  SidebarExchangeBodySchema,
  SidebarGroupAiAssistBodySchema,
  SidebarGroupKbCandidateBodySchema,
  SidebarPrepareMediaBodySchema,
  SidebarProgressBodySchema,
  SidebarProgressUndoBodySchema,
  SidebarSingleBriefDto,
  SidebarUpdateTagsBodySchema,
  WecomGroupHealthStatus,
} from '@lingshu/shared';

export type SidebarExchangeInput = (typeof SidebarExchangeBodySchema)['_input'];
export type SidebarArchiveContactInput = (typeof SidebarArchiveContactBodySchema)['_input'];
export type SidebarAiAssistInput = (typeof SidebarAiAssistBodySchema)['_input'];
export type SidebarAiAdoptInput = (typeof SidebarAiAdoptBodySchema)['_input'];
export type SidebarPrepareMediaInput = (typeof SidebarPrepareMediaBodySchema)['_input'];
export type SidebarProgressInput = (typeof SidebarProgressBodySchema)['_input'];
export type SidebarProgressUndoInput = (typeof SidebarProgressUndoBodySchema)['_input'];
export type SidebarUpdateTagsInput = (typeof SidebarUpdateTagsBodySchema)['_input'];
export type SidebarAiNoteExtractInput = (typeof SidebarAiNoteExtractBodySchema)['_input'];
export type SidebarAiNoteCommitInput = (typeof SidebarAiNoteCommitBodySchema)['_input'];
export type SidebarGroupAiAssistInput = (typeof SidebarGroupAiAssistBodySchema)['_input'];
export type SidebarGroupKbCandidateInput = (typeof SidebarGroupKbCandidateBodySchema)['_input'];

export interface SidebarGroupOverviewDto {
  readonly group: {
    readonly chatId: string;
    readonly name: string;
    readonly memberCount: number;
    readonly capacity: number;
    readonly joins7d: number;
    readonly leaves7d: number;
    readonly daysSinceLastBroadcast: number | null;
    readonly healthStatus: WecomGroupHealthStatus;
    readonly ownerName: string;
  };
  readonly highIntentLeads: ReadonlyArray<{
    readonly leadId: LeadId;
    readonly externalUserId: string;
    readonly customerName: string;
    readonly intentLevel: string | null;
    readonly isFriend: boolean;
    readonly followMemberName: string | null;
    readonly promisedOffer: string | null;
    readonly summaryLines: readonly string[];
    readonly icebreakerCopy: string;
  }>;
  readonly canSubmitKbCandidate: boolean;
}

export interface SidebarPrepareMediaResultDto {
  readonly mode: 'image' | 'video' | 'news';
  readonly mediaId?: string;
  readonly news?: {
    readonly link: string;
    readonly title: string;
    readonly desc: string;
    readonly imgUrl?: string;
  };
}

export interface WecomPublicMediaMetaDto {
  readonly title: string;
  readonly mediaType: 'IMAGE' | 'VIDEO';
  readonly fileUrl: string;
  readonly coverUrl?: string | null;
  readonly tenantName: string;
}

export interface SidebarReminderDetailDto {
  readonly leadId: LeadId;
  readonly customerName: string;
  readonly externalUserId: string | null;
  readonly status: string;
  readonly intentLevel: string | null;
  readonly nextFollowUpAt: string | null;
  readonly note: string | null;
  readonly promisedOffer: string | null;
}

const FALLBACK_TOKEN_KEY = 'ls_wcsid_fallback_token';

export function setSidebarFallbackToken(token: string | null): void {
  try {
    if (token) {
      window.sessionStorage.setItem(FALLBACK_TOKEN_KEY, token);
    } else {
      window.sessionStorage.removeItem(FALLBACK_TOKEN_KEY);
    }
  } catch {
    // 忽略无痕模式或 iframe 禁用 storage
  }
}

export function getSidebarFallbackToken(): string | null {
  try {
    return window.sessionStorage.getItem(FALLBACK_TOKEN_KEY);
  } catch {
    return null;
  }
}

async function sidebarFetch<T>(path: string, init?: RequestInit): Promise<T> {
  const token = getSidebarFallbackToken();
  const headers = new Headers(init?.headers ?? {});
  if (init?.body && !headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json');
  }
  if (token) {
    headers.set('x-wecom-sidebar-token', token);
  }
  const resp = await fetch(path, {
    ...init,
    credentials: 'include',
    headers,
  });
  const json = (await resp.json().catch(() => null)) as
    | { ok?: boolean; data?: T; error?: { code?: string; message?: string } }
    | null;
  if (!resp.ok || !json?.ok) {
    const err = new Error(json?.error?.message ?? `请求失败 (${resp.status})`) as Error & {
      code?: string;
      status?: number;
    };
    err.code = json?.error?.code;
    err.status = resp.status;
    throw err;
  }
  return json.data as T;
}

export interface SidebarStoreScopeDto {
  readonly resolvedStoreId: string | null;
  readonly isUnassignedMultiStore: boolean;
  readonly availableStores?: ReadonlyArray<{ readonly id: string; readonly name: string }>;
}

export interface SidebarSessionPrincipalDto {
  readonly tenantId: string;
  readonly wecomMemberId: string;
  readonly wecomUserId: string;
  readonly memberName: string;
  readonly identityTrack: 'BOUND_USER' | 'COLLABORATOR';
  readonly storeScope: SidebarStoreScopeDto;
  readonly boundRole: string | null;
  readonly corpId: string;
}

export const wecomSidebarApi = {
  exchangeOAuth(body: SidebarExchangeInput) {
    return sidebarFetch<{
      readonly principal: SidebarSessionPrincipalDto;
      readonly storeScope: SidebarStoreScopeDto;
      readonly fallbackToken: string;
    }>('/api/v1/wecom-sidebar/auth/exchange', {
      method: 'POST',
      body: JSON.stringify(body),
    });
  },
  getMe() {
    return sidebarFetch<{
      readonly principal: SidebarSessionPrincipalDto;
      readonly storeScope: SidebarStoreScopeDto;
    }>('/api/v1/wecom-sidebar/session/me');
  },
  signJsSdk(url: string, forceRefresh?: boolean) {
    return sidebarFetch<{
      readonly corpId: string;
      readonly agentId: number;
      readonly timestamp: number;
      readonly nonceStr: string;
      readonly corpSignature: string;
      readonly agentSignature: string;
    }>('/api/v1/wecom-sidebar/js-sdk/sign', {
      method: 'POST',
      body: JSON.stringify(forceRefresh ? { url, forceRefresh: true } : { url }),
    });
  },
  getSingleBrief(externalUserId: string) {
    return sidebarFetch<SidebarSingleBriefDto>(
      `/api/v1/wecom-sidebar/single-chat/brief?externalUserId=${encodeURIComponent(externalUserId)}`,
    );
  },
  archiveSingleContact(body: SidebarArchiveContactInput) {
    return sidebarFetch<{ readonly leadId: string; readonly created: boolean }>(
      '/api/v1/wecom-sidebar/single-chat/archive',
      {
        method: 'POST',
        body: JSON.stringify(body),
      },
    );
  },
  runSingleAiAssist(body: SidebarAiAssistInput) {
    return sidebarFetch<SidebarAiAssistResultDto>('/api/v1/wecom-sidebar/single-chat/ai-assist', {
      method: 'POST',
      body: JSON.stringify(body),
    });
  },
  recordAiAdopt(body: SidebarAiAdoptInput) {
    return sidebarFetch<{ readonly ok: boolean }>('/api/v1/wecom-sidebar/single-chat/ai-assist/adopt', {
      method: 'POST',
      body: JSON.stringify(body),
    });
  },
  runSingleComplaintFirstAid(body: SidebarComplaintFirstAidBody) {
    return sidebarFetch<SidebarComplaintFirstAidResultDto>(
      '/api/v1/wecom-sidebar/single-chat/complaint-first-aid',
      {
        method: 'POST',
        body: JSON.stringify(body),
      },
    );
  },
  escalateSingleComplaint(body: SidebarComplaintEscalateBody) {
    return sidebarFetch<SidebarComplaintEscalateResultDto>(
      '/api/v1/wecom-sidebar/single-chat/complaint-escalate',
      {
        method: 'POST',
        body: JSON.stringify(body),
      },
    );
  },
  searchAssets(params: { readonly q?: string; readonly externalUserId?: string; readonly chatId?: string; readonly limit?: number }) {
    const qs = new URLSearchParams();
    if (params.q) qs.set('q', params.q);
    if (params.externalUserId) qs.set('externalUserId', params.externalUserId);
    if (params.chatId) qs.set('chatId', params.chatId);
    if (params.limit) qs.set('limit', String(params.limit));
    return sidebarFetch<{
      readonly items: ReadonlyArray<{
        readonly assetId: string;
        readonly title: string;
        readonly mediaType: 'IMAGE' | 'VIDEO';
        readonly thumbUrl?: string | null;
      }>;
    }>(`/api/v1/wecom-sidebar/assets?${qs.toString()}`);
  },
  prepareMedia(body: SidebarPrepareMediaInput) {
    return sidebarFetch<SidebarPrepareMediaResultDto>('/api/v1/wecom-sidebar/media/prepare', {
      method: 'POST',
      body: JSON.stringify(body),
    });
  },
  recordProgress(body: SidebarProgressInput) {
    return sidebarFetch<{
      readonly leadId: string;
      readonly activityId: string;
      readonly status: string;
      readonly dealAmountCents?: number | null;
      readonly lastUndoableAction: {
        readonly activityId: string;
        readonly summary: string;
        readonly expiresAt: string;
      } | null;
    }>('/api/v1/wecom-sidebar/single-chat/progress', {
      method: 'POST',
      body: JSON.stringify(body),
    });
  },
  undoProgress(body: SidebarProgressUndoInput) {
    return sidebarFetch<{ readonly restoredStatus: string; readonly dealAmountCents?: number | null }>(
      '/api/v1/wecom-sidebar/single-chat/progress/undo',
      {
        method: 'POST',
        body: JSON.stringify(body),
      },
    );
  },
  updateTags(body: SidebarUpdateTagsInput) {
    return sidebarFetch<{ readonly corpTagIds: readonly string[] }>('/api/v1/wecom-sidebar/single-chat/tags', {
      method: 'POST',
      body: JSON.stringify(body),
    });
  },
  extractAiNote(body: SidebarAiNoteExtractInput) {
    return sidebarFetch<{
      readonly cleanedSummary: string;
      readonly suggestedIntentLevel?: string;
      readonly suggestedNextFollowUpAt: string | null;
      readonly suggestedTagIds: readonly string[];
      readonly quotaRemaining: number | null;
    }>('/api/v1/wecom-sidebar/single-chat/ai-note/extract', {
      method: 'POST',
      body: JSON.stringify(body),
    });
  },
  commitAiNote(body: SidebarAiNoteCommitInput) {
    return sidebarFetch<{ readonly ok: boolean }>('/api/v1/wecom-sidebar/single-chat/ai-note/commit', {
      method: 'POST',
      body: JSON.stringify(body),
    });
  },
  getGroupOverview(chatId: string) {
    return sidebarFetch<SidebarGroupOverviewDto>(
      `/api/v1/wecom-sidebar/group-chat/overview?chatId=${encodeURIComponent(chatId)}`,
    );
  },
  runGroupAiAssist(body: SidebarGroupAiAssistInput) {
    return sidebarFetch<SidebarAiAssistResultDto>('/api/v1/wecom-sidebar/group-chat/ai-assist', {
      method: 'POST',
      body: JSON.stringify(body),
    });
  },
  submitGroupKbCandidate(body: SidebarGroupKbCandidateInput) {
    return sidebarFetch<{ readonly insightId: string; readonly status: string }>(
      '/api/v1/wecom-sidebar/group-chat/kb-candidate',
      {
        method: 'POST',
        body: JSON.stringify(body),
      },
    );
  },
  getReminderDetail(leadId: string) {
    return sidebarFetch<SidebarReminderDetailDto>(
      `/api/v1/wecom-sidebar/reminder/${encodeURIComponent(leadId)}`,
    );
  },
  getPublicMediaMeta(signedToken: string) {
    return sidebarFetch<WecomPublicMediaMetaDto>(
      `/api/v1/public/wecom-media/${encodeURIComponent(signedToken)}/meta`,
    );
  },
};
