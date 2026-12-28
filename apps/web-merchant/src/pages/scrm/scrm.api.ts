import type {
  BindScrmMemberBody,
  CreateScrmChannelEntryBody,
  SaveWecomConnectionBody,
  UpdateScrmChannelEntryBody,
  UpdateScrmHandoffKeywordsBody,
  UpdateScrmKfAccountBody,
  UpdateScrmTagMappingsBody,
  UpdateScrmTagPolicyBody,
  UpdateScrmWelcomeRuleBody,
  WecomProbeResult,
  WecomTagPolicy,
} from '@lingshu/shared';
import { merchantFetch } from '../../api-client';

export interface ScrmOverviewDto {
  readonly planCode: string;
  readonly isTrialSandbox: boolean;
  readonly connectionStatus: 'ACTIVE' | 'DISCONNECTED' | 'ERROR';
  readonly corpName: string | null;
  readonly aiHostedCount: number;
  readonly pendingHumanCount: number;
  readonly humanActiveCount: number;
  readonly todayLeadsCount: number;
  readonly enabledChannelCodeCount: number;
  readonly maxChannelCodes: number;
  readonly enabledGroupChannelCodeCount?: number;
  readonly maxGroupChannelCodes?: number;
  readonly sidebarAiMonthlyUsage?: {
    readonly used: number;
    readonly limit: number | null;
    readonly remaining: number | null;
    readonly monthKey: string;
  };
  readonly kfAccountCount: number;
  readonly maxKfAccounts: number;
  readonly maxCustomHandoffKeywords: number;
  readonly overdraftUsedPoints: number;
  readonly emergencyOverdraftLimitPoints: number;
}

export interface ScrmSessionItemDto {
  readonly id: string;
  readonly sessionKind: 'KF_CHAT' | 'CONTACT_WELCOME';
  readonly storeId: string;
  readonly channelEntryId: string | null;
  readonly hostState: 'AI_HOSTED' | 'PENDING_HUMAN' | 'HUMAN_ACTIVE' | 'WINDOW_LIMITED' | 'CLOSED';
  readonly officialServiceState: number;
  readonly windowSentCount: number;
  readonly windowExpiresAt: string | null;
  readonly mutedUntil: string | null;
  readonly muteReason: string | null;
  readonly suggestedReplyText: string | null;
  readonly lastMessagePreview: string;
  readonly lastMessageAt: string;
  readonly customerNickname: string;
  readonly externalUserDisplayId: string | null;
  readonly channelEntryName: string | null;
  readonly sourceChannel: string | null;
  readonly assignedServicerWecomUserId: string | null;
}

export interface ScrmSessionDetailDto {
  readonly session: ScrmSessionItemDto;
  readonly identity: {
    readonly id: string;
    readonly nickname: string;
    readonly kfExternalUserId: string | null;
    readonly contactExternalUserId: string | null;
  } | null;
  readonly messages: ReadonlyArray<{
    readonly id: string;
    readonly origin: number;
    readonly direction: 'INBOUND' | 'OUTBOUND' | 'SYSTEM';
    readonly msgType: string;
    readonly contentText: string;
    readonly syncBadgesJson: string[] | null;
    readonly sentAt: string;
  }>;
  readonly leadSummary: {
    readonly id: string;
    readonly customerName: string;
    readonly status: string;
    readonly intentLevel: string;
    readonly lastTouchIntentTag: string | null;
    readonly firstTouchChannel: string;
    readonly promisedOffer: string | null;
    readonly storeId: string;
    readonly sourceObjectName: string | null;
  } | null;
}

export interface ScrmChannelEntryDto {
  readonly id: string;
  readonly entryType: 'CONTACT_WAY' | 'KF_LINK' | 'GROUP_JOIN_WAY';
  readonly name: string;
  readonly storeId: string;
  readonly sourceChannel: string;
  readonly kfAccountId: string | null;
  readonly servicerWecomUserIdsJson: string[];
  readonly stateCode: string | null;
  readonly sceneCode: string | null;
  readonly qrCodeUrl: string | null;
  readonly kfUrl: string | null;
  readonly intentTag: string | null;
  readonly promisedOffer: string | null;
  readonly entryVersion: number;
  readonly secretCode: string | null;
  readonly isEnabled: boolean;
  readonly leadCount: number;
}

export interface ScrmConnectionSummaryDto {
  readonly id: string;
  readonly connectMode: 'SELF_BUILT' | 'TEMPLATE_AUTH';
  readonly corpId: string;
  readonly corpName: string;
  readonly agentId: number;
  readonly status: 'ACTIVE' | 'DISCONNECTED' | 'ERROR';
  readonly configVersion: number;
  readonly tagPolicy: WecomTagPolicy;
  readonly welcomeTemplateText: string;
  readonly customHandoffKeywords: string[];
  readonly sidebarDomain?: string | null;
  readonly sidebarDomainVerifiedAt?: string | null;
  readonly sidebarAllowAllActiveMembers?: boolean;
  readonly autoGroupHealthEnabled?: boolean;
  readonly lastSyncedAt: string | null;
  readonly probeResult?: WecomProbeResult | Record<string, unknown>;
  readonly kfAccounts: ReadonlyArray<{
    readonly id: string;
    readonly openKfId: string;
    readonly name: string;
    readonly defaultStoreId: string | null;
    readonly defaultServicerWecomUserId: string | null;
    readonly isEnabled: boolean;
  }>;
  readonly members: ReadonlyArray<{
    readonly id: string;
    readonly wecomUserId: string;
    readonly name: string;
    readonly storeId: string | null;
    readonly boundUserId: string | null;
    readonly isActive: boolean;
  }>;
}

export interface ScrmTagsResponseDto {
  readonly configVersion: number;
  readonly tagPolicy: WecomTagPolicy;
  readonly tags: ReadonlyArray<{
    readonly id: string;
    readonly wecomTagId: string;
    readonly wecomGroupId: string;
    readonly groupName: string;
    readonly tagName: string;
  }>;
  readonly mappings: ReadonlyArray<{
    readonly scopeKey: string;
    readonly matchKind: 'INTENT' | 'HANDOFF';
    readonly matchValue: 'A' | 'B' | 'C' | 'HANDOFF';
    readonly wecomTagId: string;
  }>;
}

export const scrmApi = {
  getOverview: () => merchantFetch<ScrmOverviewDto>('/api/v1/merchant/scrm/overview'),
  listSessions: (filter: string, storeId?: string, q?: string) => {
    const params = new URLSearchParams({ filter, pageSize: '50' });
    if (storeId) params.set('storeId', storeId);
    if (q) params.set('q', q);
    return merchantFetch<{ items: ScrmSessionItemDto[]; total: number }>(
      `/api/v1/merchant/scrm/sessions?${params.toString()}`,
    );
  },
  getSessionDetail: (sessionId: string) =>
    merchantFetch<ScrmSessionDetailDto>(`/api/v1/merchant/scrm/sessions/${encodeURIComponent(sessionId)}`),
  takeoverSession: (sessionId: string) =>
    merchantFetch<{ ok: boolean }>(`/api/v1/merchant/scrm/sessions/${encodeURIComponent(sessionId)}/takeover`, {
      method: 'POST',
    }),
  handbackSession: (sessionId: string) =>
    merchantFetch<{ hostState: string }>(`/api/v1/merchant/scrm/sessions/${encodeURIComponent(sessionId)}/handback`, {
      method: 'POST',
    }),
  listChannelEntries: (storeId?: string) => {
    const qs = storeId ? `?storeId=${encodeURIComponent(storeId)}` : '';
    return merchantFetch<{ items: ScrmChannelEntryDto[] }>(`/api/v1/merchant/scrm/channel-entries${qs}`);
  },
  createChannelEntry: (body: CreateScrmChannelEntryBody) =>
    merchantFetch<ScrmChannelEntryDto>('/api/v1/merchant/scrm/channel-entries', {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  updateChannelEntry: (id: string, body: UpdateScrmChannelEntryBody) =>
    merchantFetch<ScrmChannelEntryDto>(`/api/v1/merchant/scrm/channel-entries/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      body: JSON.stringify(body),
    }),
  disableChannelEntry: (id: string) =>
    merchantFetch<ScrmChannelEntryDto>(`/api/v1/merchant/scrm/channel-entries/${encodeURIComponent(id)}/disable`, {
      method: 'POST',
    }),
  enableChannelEntry: (id: string) =>
    merchantFetch<ScrmChannelEntryDto>(`/api/v1/merchant/scrm/channel-entries/${encodeURIComponent(id)}/enable`, {
      method: 'POST',
    }),
  getConnection: () => merchantFetch<ScrmConnectionSummaryDto | null>('/api/v1/merchant/scrm/connection'),
  probeConnection: (body: SaveWecomConnectionBody) =>
    merchantFetch<WecomProbeResult>('/api/v1/merchant/scrm/connection/probe', {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  reprobeConnection: () =>
    merchantFetch<WecomProbeResult>('/api/v1/merchant/scrm/connection/reprobe', {
      method: 'POST',
      body: '{}',
    }),
  saveConnection: (body: SaveWecomConnectionBody) =>
    merchantFetch<unknown>('/api/v1/merchant/scrm/connection', {
      method: 'PUT',
      body: JSON.stringify(body),
    }),
  disconnectConnection: () =>
    merchantFetch<{ ok: boolean }>('/api/v1/merchant/scrm/connection', { method: 'DELETE' }),
  syncResources: () =>
    merchantFetch<{ kfCount: number; memberCount: number; tagCount: number }>(
      '/api/v1/merchant/scrm/connection/sync-resources',
      { method: 'POST' },
    ),
  updateKfAccount: (id: string, body: UpdateScrmKfAccountBody) =>
    merchantFetch<unknown>(`/api/v1/merchant/scrm/kf-accounts/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      body: JSON.stringify(body),
    }),
  bindMember: (id: string, body: BindScrmMemberBody) =>
    merchantFetch<unknown>(`/api/v1/merchant/scrm/members/${encodeURIComponent(id)}/bind`, {
      method: 'PATCH',
      body: JSON.stringify(body),
    }),
  updateWelcomeRule: (body: UpdateScrmWelcomeRuleBody) =>
    merchantFetch<{ configVersion: number; welcomeTemplateText: string }>(
      '/api/v1/merchant/scrm/rules/welcome',
      { method: 'PUT', body: JSON.stringify(body) },
    ),
  updateHandoffKeywords: (body: UpdateScrmHandoffKeywordsBody) =>
    merchantFetch<{ configVersion: number; customKeywords: string[] }>(
      '/api/v1/merchant/scrm/rules/handoff-keywords',
      { method: 'PUT', body: JSON.stringify(body) },
    ),
  listTags: (full = false) =>
    merchantFetch<ScrmTagsResponseDto | null>(`/api/v1/merchant/scrm/rules/tags?full=${full ? 'true' : 'false'}`),
  updateTagPolicy: (body: UpdateScrmTagPolicyBody) =>
    merchantFetch<{ configVersion: number; tagPolicy: WecomTagPolicy }>(
      '/api/v1/merchant/scrm/rules/tag-policy',
      { method: 'PUT', body: JSON.stringify(body) },
    ),
  updateTagMappings: (body: UpdateScrmTagMappingsBody) =>
    merchantFetch<{ configVersion: number }>(
      '/api/v1/merchant/scrm/rules/tag-mappings',
      { method: 'PUT', body: JSON.stringify(body) },
    ),
};
