import type {
  CreateScrmChannelEntryBody,
  SaveWecomConnectionBody,
  UpdateScrmChannelEntryBody,
  UpdateScrmHandoffKeywordsBody,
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
  readonly enabledChannelCodeCount: number;
  readonly maxChannelCodes: number;
  readonly overdraftUsedPoints: number;
  readonly emergencyOverdraftLimitPoints: number;
}

export interface ScrmSessionItemDto {
  readonly id: string;
  readonly sessionKind: 'KF_CHAT' | 'CONTACT_WELCOME';
  readonly storeId: string;
  readonly hostState: 'AI_HOSTED' | 'PENDING_HUMAN' | 'HUMAN_ACTIVE' | 'WINDOW_LIMITED' | 'CLOSED';
  readonly officialServiceState: number;
  readonly windowSentCount: number;
  readonly mutedUntil: string | null;
  readonly muteReason: string | null;
  readonly suggestedReplyText: string | null;
  readonly lastMessagePreview: string;
  readonly lastMessageAt: string;
  readonly customerNickname: string;
  readonly externalUserDisplayId: string | null;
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
  } | null;
}

export interface ScrmChannelEntryDto {
  readonly id: string;
  readonly entryType: 'CONTACT_WAY' | 'KF_LINK';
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
  readonly lastSyncedAt: string | null;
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
  listSessions: (filter: string, storeId?: string) => {
    const params = new URLSearchParams({ filter });
    if (storeId) params.set('storeId', storeId);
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
  getConnection: () => merchantFetch<ScrmConnectionSummaryDto | null>('/api/v1/merchant/scrm/connection'),
  probeConnection: (body: SaveWecomConnectionBody) =>
    merchantFetch<WecomProbeResult>('/api/v1/merchant/scrm/connection/probe', {
      method: 'POST',
      body: JSON.stringify(body),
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
