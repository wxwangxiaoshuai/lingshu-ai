import type {
  A2UIUserAction,
  AgentRunId,
  AgentSessionDetailDto,
  AgentSessionDto,
  AgentSessionStatus,
  AgentSessionVisibility,
  AgentSkillScope,
  AgentThinkingMode,
  FileId,
  HitlApprovalStatus,
  HitlApprovalViewDto,
  ProgressiveTrustViewDto,
  SendMessageReceiptDto,
  SessionId,
  StoreId,
  TenantAgentMemoryCategory,
  TenantAgentMemoryScope,
} from '@lingshu/shared';
import { merchantFetch } from '../api-client';

export interface AgentSkillItemDto {
  readonly id: string;
  readonly skillCode: string;
  readonly scope: AgentSkillScope;
  readonly title: string;
  readonly summary: string;
  readonly content?: string;
  readonly requiredConnectors?: readonly string[];
  readonly requiredTools?: readonly string[];
  readonly enabled: boolean;
  readonly locked?: boolean;
}

export interface AgentPresetItemDto {
  readonly agentCode: string;
  readonly name: string;
  readonly roleSummary?: string;
  readonly description?: string;
  readonly category?: string;
  readonly includedInPlan?: boolean;
  readonly locked?: boolean;
}

export interface AgentMemoryItemDto {
  readonly id: string;
  readonly tenantId: string;
  readonly storeId: string | null;
  readonly scope: TenantAgentMemoryScope;
  readonly category: Exclude<TenantAgentMemoryCategory, 'PROGRESSIVE_TRUST'>;
  readonly agentCode: string | null;
  readonly memoryKey: string;
  readonly content: string;
  readonly weight: number;
  readonly sourceType: 'MANUAL' | 'HITL_EDIT' | 'PROGRESSIVE_TRUST';
  readonly enabled: boolean;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface DecideApprovalResponseDto {
  readonly approval: HitlApprovalViewDto;
  readonly preferenceCreatedId?: string | null;
  readonly resume:
    | { readonly mode: 'NONE' }
    | { readonly mode: 'DISPATCHED'; readonly runId: AgentRunId }
    | { readonly mode: 'QUEUED'; readonly activeRunId: AgentRunId; readonly queuePosition: number };
}

function buildQuery(params: Record<string, string | number | boolean | undefined>): string {
  const qs = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) {
    if (v !== undefined && v !== '') qs.set(k, String(v));
  }
  const str = qs.toString();
  return str ? `?${str}` : '';
}

/** 商家端 AI 工作台与审批中心 API 客户端 */
export const merchantAgentApi = {
  listSessions(params?: {
    readonly cursor?: string;
    readonly limit?: number;
    readonly status?: AgentSessionStatus;
    readonly keyword?: string;
    readonly includeStoreShared?: boolean;
  }): Promise<{ readonly items: AgentSessionDto[]; readonly nextCursor: string | null; readonly hasMore: boolean }> {
    return merchantFetch(`/api/v1/merchant/agent/sessions${buildQuery(params ?? {})}`);
  },

  createSession(body?: {
    readonly title?: string;
    readonly visibilityScope?: AgentSessionVisibility;
    readonly agentCode?: string;
  }): Promise<AgentSessionDto> {
    return merchantFetch('/api/v1/merchant/agent/sessions', {
      method: 'POST',
      body: JSON.stringify(body ?? {}),
    });
  },

  getSessionDetail(sessionId: SessionId): Promise<AgentSessionDetailDto> {
    return merchantFetch(`/api/v1/merchant/agent/sessions/${encodeURIComponent(sessionId)}`);
  },

  updateSession(
    sessionId: SessionId,
    patch: { readonly title?: string; readonly visibilityScope?: AgentSessionVisibility },
  ): Promise<AgentSessionDto> {
    return merchantFetch(`/api/v1/merchant/agent/sessions/${encodeURIComponent(sessionId)}`, {
      method: 'PATCH',
      body: JSON.stringify(patch),
    });
  },

  archiveSession(sessionId: SessionId): Promise<AgentSessionDto> {
    return merchantFetch(`/api/v1/merchant/agent/sessions/${encodeURIComponent(sessionId)}/archive`, {
      method: 'POST',
    });
  },

  unarchiveSession(sessionId: SessionId): Promise<AgentSessionDto> {
    return merchantFetch(`/api/v1/merchant/agent/sessions/${encodeURIComponent(sessionId)}/unarchive`, {
      method: 'POST',
    });
  },

  deleteSession(sessionId: SessionId): Promise<{ readonly deleted: true }> {
    return merchantFetch(`/api/v1/merchant/agent/sessions/${encodeURIComponent(sessionId)}`, {
      method: 'DELETE',
    });
  },

  sendMessage(
    sessionId: SessionId,
    body: {
      readonly content: string;
      readonly fileIds?: readonly FileId[];
      readonly selectedConnectorIds?: readonly string[];
      readonly selectedSkillCodes?: readonly string[];
      readonly a2uiAction?: A2UIUserAction;
      readonly thinkingMode?: AgentThinkingMode;
      readonly idempotencyKey: string;
    },
  ): Promise<SendMessageReceiptDto> {
    return merchantFetch(`/api/v1/merchant/agent/sessions/${encodeURIComponent(sessionId)}/messages`, {
      method: 'POST',
      body: JSON.stringify(body),
    });
  },

  cancelRun(runId: AgentRunId): Promise<{ readonly runId: AgentRunId; readonly status: string }> {
    return merchantFetch(`/api/v1/merchant/agent/runs/${encodeURIComponent(runId)}/cancel`, {
      method: 'POST',
    });
  },

  listApprovals(params?: {
    readonly status?: HitlApprovalStatus;
    readonly sessionId?: SessionId;
    readonly storeId?: StoreId;
    readonly keyword?: string;
    readonly sort?: 'created_desc' | 'expires_asc';
    readonly page?: number;
    readonly pageSize?: number;
  }): Promise<{
    readonly items: HitlApprovalViewDto[];
    readonly total: number;
    readonly page: number;
    readonly pageSize: number;
  }> {
    return merchantFetch(`/api/v1/merchant/agent/approvals${buildQuery(params ?? {})}`);
  },

  getPendingApprovalCount(): Promise<{ readonly pendingCount: number }> {
    return merchantFetch('/api/v1/merchant/agent/approvals/pending-count');
  },

  getApproval(approvalId: string): Promise<HitlApprovalViewDto> {
    return merchantFetch(`/api/v1/merchant/agent/approvals/${encodeURIComponent(approvalId)}`);
  },

  decideApproval(
    approvalId: string,
    body: {
      readonly decision: 'APPROVED' | 'APPROVED_WITH_EDITS' | 'REJECTED';
      readonly editedArgs?: Record<string, unknown>;
      readonly reason?: string;
      readonly rememberPreference?: boolean;
      readonly preferenceSummary?: string;
      readonly preferenceScope?: TenantAgentMemoryScope;
      readonly autoApproveFuture?: boolean;
      readonly idempotencyKey: string;
    },
  ): Promise<DecideApprovalResponseDto> {
    return merchantFetch(`/api/v1/merchant/agent/approvals/${encodeURIComponent(approvalId)}/decide`, {
      method: 'POST',
      body: JSON.stringify(body),
    });
  },

  listProgressiveTrust(params?: { readonly storeId?: StoreId }): Promise<{ readonly items: ProgressiveTrustViewDto[] }> {
    return merchantFetch(`/api/v1/merchant/agent/progressive-trust${buildQuery(params ?? {})}`);
  },

  setProgressiveTrust(body: {
    readonly storeId?: StoreId;
    readonly agentCode: string;
    readonly actionType: string;
    readonly upgradedToAuto: boolean;
  }): Promise<unknown> {
    return merchantFetch('/api/v1/merchant/agent/progressive-trust', {
      method: 'PUT',
      body: JSON.stringify(body),
    });
  },

  listPresets(): Promise<{ readonly items: AgentPresetItemDto[] }> {
    return merchantFetch('/api/v1/merchant/agent/presets');
  },

  listSkills(params?: {
    readonly includeOfficial?: boolean;
    readonly enabledOnly?: boolean;
  }): Promise<{ readonly items: AgentSkillItemDto[] }> {
    return merchantFetch(`/api/v1/merchant/agent/skills${buildQuery(params ?? {})}`);
  },

  createSkill(body: {
    readonly skillCode: string;
    readonly title: string;
    readonly summary: string;
    readonly content: string;
    readonly requiredConnectors?: readonly string[];
    readonly requiredTools?: readonly string[];
    readonly enabled?: boolean;
  }): Promise<AgentSkillItemDto> {
    return merchantFetch('/api/v1/merchant/agent/skills', {
      method: 'POST',
      body: JSON.stringify(body),
    });
  },

  updateSkill(
    skillId: string,
    body: {
      readonly title?: string;
      readonly summary?: string;
      readonly content?: string;
      readonly requiredConnectors?: readonly string[];
      readonly requiredTools?: readonly string[];
      readonly enabled?: boolean;
    },
  ): Promise<AgentSkillItemDto> {
    return merchantFetch(`/api/v1/merchant/agent/skills/${encodeURIComponent(skillId)}`, {
      method: 'PATCH',
      body: JSON.stringify(body),
    });
  },

  deleteSkill(skillId: string): Promise<{ readonly deleted: true }> {
    return merchantFetch(`/api/v1/merchant/agent/skills/${encodeURIComponent(skillId)}`, {
      method: 'DELETE',
    });
  },

  listMemories(params?: {
    readonly scope?: TenantAgentMemoryScope;
    readonly storeId?: StoreId;
    readonly category?: Exclude<TenantAgentMemoryCategory, 'PROGRESSIVE_TRUST'>;
  }): Promise<{ readonly items: AgentMemoryItemDto[] }> {
    return merchantFetch(`/api/v1/merchant/agent/memories${buildQuery(params ?? {})}`);
  },

  createMemory(body: {
    readonly scope: TenantAgentMemoryScope;
    readonly storeId?: StoreId;
    readonly category: Exclude<TenantAgentMemoryCategory, 'PROGRESSIVE_TRUST'>;
    readonly agentCode?: string | null;
    readonly memoryKey: string;
    readonly content: string;
    readonly weight?: number;
    readonly enabled?: boolean;
  }): Promise<AgentMemoryItemDto> {
    return merchantFetch('/api/v1/merchant/agent/memories', {
      method: 'POST',
      body: JSON.stringify(body),
    });
  },

  updateMemory(
    memoryId: string,
    body: { readonly content?: string; readonly weight?: number; readonly enabled?: boolean },
  ): Promise<AgentMemoryItemDto> {
    return merchantFetch(`/api/v1/merchant/agent/memories/${encodeURIComponent(memoryId)}`, {
      method: 'PATCH',
      body: JSON.stringify(body),
    });
  },

  deleteMemory(memoryId: string): Promise<{ readonly deleted: true }> {
    return merchantFetch(`/api/v1/merchant/agent/memories/${encodeURIComponent(memoryId)}`, {
      method: 'DELETE',
    });
  },
};
