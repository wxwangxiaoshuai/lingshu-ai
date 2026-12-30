import type { SkillPreparation } from '@lingshu/shared';
import type {
  A2UIUserAction,
  AgentCapabilitiesDto,
  AgentDossierDto,
  AgentLedgerEntryId,
  AgentReferenceCheckDto,
  BusinessProfileKey,
  BusinessProfileViewDto,
  CreateProactiveRoutineInput,
  MemoryTokenBreakdownDto,
  ProactiveBroadcastItemDto,
  ProactiveBroadcastItemId,
  ProactiveBroadcastSummaryDto,
  ProactiveRoutineDto,
  ProactiveRoutineId,
  ProactiveRoutineRunDto,
  TestRunProactiveRoutineResponseDto,
  UpdateProactiveRoutineInput,
  AgentSessionDetailDto,
  AgentSessionDto,
  AgentSessionStatus,
  AgentSessionVisibility,
  AgentSkillScope,
  AgentThinkingMode,
  AgentTurnId,
  AgentTurnStatus,
  AssetId,
  FileId,
  HandoffViewDto,
  HitlApprovalStatus,
  HitlApprovalViewDto,
  MediaGenerationCardPatch,
  MerchantAgentTeamItemDto,
  MerchantSkillCategory,
  MerchantTaskGraphDto,
  ProgressiveTrustViewDto,
  WebSearchMode,
  ReconcileDecision,
  SendMessageReceiptDto,
  SessionHistoryPageDto,
  SessionId,
  SkillCategory,
  StoreId,
  TenantAgentMemoryCategory,
  TenantAgentMemoryScope,
} from '@lingshu/shared';
import { merchantFetch } from '../api-client';

export interface AgentSkillItemDto {
  readonly updatedAt?: string;
  readonly id: string;
  readonly skillCode: string;
  readonly scope: AgentSkillScope;
  readonly category?: SkillCategory;
  readonly title: string;
  readonly icon?: string | null;
  readonly summary: string;
  readonly content?: string;
  readonly preparation?: SkillPreparation | null;
  readonly sampleOutputTitle?: string | null;
  readonly sampleOutputContent?: string | null;
  readonly requiredConnectors?: readonly string[];
  readonly requiredTools?: readonly string[];
  readonly assignedAgentCodes?: readonly string[];
  readonly pinnedAgentCodes?: readonly string[];
  readonly enabled: boolean;
  readonly locked?: boolean;
}

export type AgentPresetItemDto = MerchantAgentTeamItemDto;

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
  readonly turnId?: AgentTurnId | null;
  readonly turnStatus?: AgentTurnStatus;
  readonly signalApplied?: boolean;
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
  /** 获取数字员工脱敏后的实时有效能力契约（四模态状态、上限与思考三态） */
  getCapabilities(params?: {
    readonly agentCode?: string;
    readonly sessionId?: SessionId;
  }): Promise<AgentCapabilitiesDto> {
    return merchantFetch(`/api/v1/merchant/agent/capabilities${buildQuery(params ?? {})}`);
  },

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
  }): Promise<AgentSessionDto> {
    return merchantFetch('/api/v1/merchant/agent/sessions', {
      method: 'POST',
      body: JSON.stringify(body ?? {}),
    });
  },

  getSessionDetail(sessionId: SessionId): Promise<AgentSessionDetailDto> {
    // 403/404 由工作台原位兜底（回到空态并提示「找不到这条对话」），不触发全局 /forbidden 跳转
    return merchantFetch(`/api/v1/merchant/agent/sessions/${encodeURIComponent(sessionId)}`, {
      skipAuthRedirect: true,
    });
  },

  listSessionMessages(
    sessionId: SessionId,
    params: { readonly beforeSeq: number; readonly limit?: number },
  ): Promise<SessionHistoryPageDto> {
    return merchantFetch(
      `/api/v1/merchant/agent/sessions/${encodeURIComponent(sessionId)}/messages${buildQuery(params)}`,
    );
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

  cancelSessionPlan(
    sessionId: SessionId,
    body?: { readonly planId?: string; readonly reason?: string },
  ): Promise<{ readonly plan: import('@lingshu/shared').PlanBoardState; readonly alreadyTerminal: boolean }> {
    return merchantFetch(`/api/v1/merchant/agent/sessions/${encodeURIComponent(sessionId)}/plan/cancel`, {
      method: 'POST',
      body: JSON.stringify(body ?? {}),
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
      readonly selectedAssetIds?: readonly AssetId[];
      readonly attachmentMetas?: readonly {
        readonly fileId: FileId;
        readonly declaredDurationSeconds?: number;
      }[];
      readonly selectedConnectorIds?: readonly string[];
      readonly selectedSkillCodes?: readonly string[];
      readonly a2uiAction?: A2UIUserAction;
      readonly thinkingMode?: AgentThinkingMode;
      readonly webSearchMode?: WebSearchMode;
      readonly idempotencyKey: string;
    },
  ): Promise<SendMessageReceiptDto> {
    return merchantFetch(`/api/v1/merchant/agent/sessions/${encodeURIComponent(sessionId)}/messages`, {
      method: 'POST',
      body: JSON.stringify(body),
    });
  },

  steerTurn(
    turnId: AgentTurnId,
    body: { readonly steerId: string; readonly text: string },
  ): Promise<{ readonly turnId: AgentTurnId; readonly turnStatus: AgentTurnStatus; readonly accepted: true }> {
    return merchantFetch(`/api/v1/merchant/agent/turns/${encodeURIComponent(turnId)}/steer`, {
      method: 'POST',
      body: JSON.stringify(body),
    });
  },

  pauseTurn(
    turnId: AgentTurnId,
  ): Promise<{ readonly turnId: AgentTurnId; readonly turnStatus: AgentTurnStatus; readonly pausedAt: string }> {
    return merchantFetch(`/api/v1/merchant/agent/turns/${encodeURIComponent(turnId)}/pause`, {
      method: 'POST',
    });
  },

  cancelMediaJob(
    executionId: AgentLedgerEntryId,
    idempotencyKey: string,
  ): Promise<{
    readonly status: 'CANCELLED' | 'ALREADY_COMPLETED';
    readonly mediaPatch: MediaGenerationCardPatch;
  }> {
    return merchantFetch(
      `/api/v1/merchant/agent/media-jobs/${encodeURIComponent(executionId)}/cancel`,
      {
        method: 'POST',
        body: JSON.stringify({ idempotencyKey }),
      },
    );
  },

  resumeTurn(
    turnId: AgentTurnId,
  ): Promise<{ readonly turnId: AgentTurnId; readonly turnStatus: AgentTurnStatus; readonly resumed: boolean }> {
    return merchantFetch(`/api/v1/merchant/agent/turns/${encodeURIComponent(turnId)}/resume`, {
      method: 'POST',
    });
  },

  cancelTurn(
    turnId: AgentTurnId,
    body?: { readonly reason?: string },
  ): Promise<{ readonly turnId: AgentTurnId; readonly turnStatus: 'CANCELLED' | 'CANCELLING' }> {
    return merchantFetch(`/api/v1/merchant/agent/turns/${encodeURIComponent(turnId)}/cancel`, {
      method: 'POST',
      body: JSON.stringify(body ?? {}),
    });
  },

  editQueuedTurn(
    turnId: AgentTurnId,
    body: { readonly text: string; readonly fileIds?: readonly FileId[] },
  ): Promise<{ readonly turnId: AgentTurnId; readonly turnStatus: 'QUEUED'; readonly updatedAt: string }> {
    return merchantFetch(`/api/v1/merchant/agent/turns/${encodeURIComponent(turnId)}`, {
      method: 'PATCH',
      body: JSON.stringify(body),
    });
  },

  withdrawQueuedTurn(
    turnId: AgentTurnId,
  ): Promise<{ readonly turnId: AgentTurnId; readonly turnStatus: 'CANCELLED' }> {
    return merchantFetch(`/api/v1/merchant/agent/turns/${encodeURIComponent(turnId)}`, {
      method: 'DELETE',
    });
  },

  retryTurn(
    turnId: AgentTurnId,
  ): Promise<{ readonly turnId: AgentTurnId; readonly status: 'QUEUED' }> {
    return merchantFetch(`/api/v1/merchant/agent/turns/${encodeURIComponent(turnId)}/retry`, {
      method: 'POST',
    });
  },

  decideReconcile(
    turnId: AgentTurnId,
    entryId: AgentLedgerEntryId,
    body: {
      readonly idempotencyKey: string;
      readonly decision: ReconcileDecision;
      readonly externalRef?: string;
      readonly note?: string;
    },
  ): Promise<{
    readonly turnId: AgentTurnId;
    readonly entryId: AgentLedgerEntryId;
    readonly decision: ReconcileDecision;
    readonly turnStatus: AgentTurnStatus;
    readonly applied: boolean;
  }> {
    return merchantFetch(
      `/api/v1/merchant/agent/turns/${encodeURIComponent(turnId)}/reconcile/${encodeURIComponent(entryId)}`,
      {
        method: 'POST',
        body: JSON.stringify(body),
      },
    );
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

  listPresets(): Promise<{ readonly items: MerchantAgentTeamItemDto[] }> {
    return merchantFetch('/api/v1/merchant/agent/presets');
  },

  getPresetDossier(agentCode: string): Promise<AgentDossierDto> {
    return merchantFetch(`/api/v1/merchant/agent/presets/${encodeURIComponent(agentCode)}/dossier`);
  },

  updatePresetBinding(
    agentCode: string,
    body: {
      readonly boundKbIds?: readonly string[];
      readonly boundConnectorIds?: readonly string[] | null;
    },
  ): Promise<{
    readonly agentCode: string;
    readonly boundKbIds?: readonly string[];
    readonly boundConnectorIds?: readonly string[] | null;
  }> {
    return merchantFetch(`/api/v1/merchant/agent/presets/${encodeURIComponent(agentCode)}/binding`, {
      method: 'PUT',
      body: JSON.stringify(body),
      skipAuthRedirect: true,
    });
  },

  listSkills(params?: {
    readonly includeOfficial?: boolean;
    readonly enabledOnly?: boolean;
  }): Promise<{ readonly items: AgentSkillItemDto[] }> {
    return merchantFetch(`/api/v1/merchant/agent/skills${buildQuery(params ?? {})}`);
  },

  getSkillReferences(skillId: string): Promise<AgentReferenceCheckDto> {
    return merchantFetch(`/api/v1/merchant/agent/skills/${encodeURIComponent(skillId)}/references`, {
      skipAuthRedirect: true,
    });
  },

  createSkill(body: {
    readonly skillCode: string;
    readonly category?: MerchantSkillCategory;
    readonly title: string;
    readonly icon?: string | null;
    readonly summary: string;
    readonly content: string;
    readonly preparation?: SkillPreparation | null;
    readonly sampleOutputTitle?: string | null;
    readonly sampleOutputContent?: string | null;
    readonly requiredConnectors?: readonly string[];
    readonly requiredTools?: readonly string[];
    readonly assignedAgentCodes?: readonly string[];
    readonly pinnedAgentCodes?: readonly string[];
    readonly enabled?: boolean;
  }): Promise<AgentSkillItemDto> {
    return merchantFetch('/api/v1/merchant/agent/skills', {
      method: 'POST',
      body: JSON.stringify(body),
      skipAuthRedirect: true,
    });
  },

  updateSkill(
    skillId: string,
    body: {
      readonly category?: MerchantSkillCategory;
      readonly title?: string;
      readonly icon?: string | null;
      readonly summary?: string;
      readonly content?: string;
      readonly expectedUpdatedAt?: string | undefined;
      readonly preparation?: SkillPreparation | null;
      readonly sampleOutputTitle?: string | null;
      readonly sampleOutputContent?: string | null;
      readonly requiredConnectors?: readonly string[];
      readonly requiredTools?: readonly string[];
      readonly assignedAgentCodes?: readonly string[];
      readonly pinnedAgentCodes?: readonly string[];
      readonly enabled?: boolean;
    },
  ): Promise<AgentSkillItemDto> {
    return merchantFetch(`/api/v1/merchant/agent/skills/${encodeURIComponent(skillId)}`, {
      method: 'PATCH',
      body: JSON.stringify(body),
      skipAuthRedirect: true,
    });
  },

  deleteSkill(skillId: string): Promise<{ readonly deleted: true }> {
    return merchantFetch(`/api/v1/merchant/agent/skills/${encodeURIComponent(skillId)}`, {
      method: 'DELETE',
      skipAuthRedirect: true,
    });
  },

  getBusinessProfile(params?: { readonly storeId?: StoreId }): Promise<BusinessProfileViewDto> {
    return merchantFetch(`/api/v1/merchant/agent/business-profile${buildQuery(params ?? {})}`);
  },

  upsertBusinessProfile(body: {
    readonly scope: 'TENANT' | 'STORE';
    readonly storeId?: StoreId | null;
    readonly fields: Partial<Record<BusinessProfileKey, string | null>>;
  }): Promise<BusinessProfileViewDto> {
    return merchantFetch('/api/v1/merchant/agent/business-profile', {
      method: 'PUT',
      body: JSON.stringify(body),
    });
  },

  listMemories(params?: {
    readonly scope?: TenantAgentMemoryScope;
    readonly storeId?: StoreId;
    readonly category?: Exclude<TenantAgentMemoryCategory, 'PROGRESSIVE_TRUST'>;
  }): Promise<{ readonly items: AgentMemoryItemDto[]; readonly tokenBreakdown?: MemoryTokenBreakdownDto }> {
    return merchantFetch(`/api/v1/merchant/agent/memories${buildQuery(params ?? {})}`);
  },

  undoPersonalMemory(
    memoryId: string,
    idempotencyKey?: string,
  ): Promise<{ readonly undone: true; readonly memoryId: string }> {
    return merchantFetch(`/api/v1/merchant/agent/memories/${encodeURIComponent(memoryId)}/undo-personal`, {
      method: 'POST',
      headers: idempotencyKey ? { 'Idempotency-Key': idempotencyKey } : undefined,
    });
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
  getTurnTaskGraph(sessionId: SessionId, turnId: AgentTurnId): Promise<MerchantTaskGraphDto> {
    return merchantFetch(
      `/api/v1/merchant/agent/sessions/${encodeURIComponent(sessionId)}/turns/${encodeURIComponent(turnId)}/task-graph`,
    );
  },

  retryDelegation(
    delegationId: string,
    idempotencyKey: string,
  ): Promise<{ readonly delegationId: string; readonly retryTurnId: AgentTurnId; readonly status: 'QUEUED' }> {
    return merchantFetch(`/api/v1/merchant/agent/delegations/${encodeURIComponent(delegationId)}/retry`, {
      method: 'POST',
      body: JSON.stringify({ idempotencyKey }),
    });
  },

  cancelDelegation(
    delegationId: string,
    idempotencyKey: string,
    reason?: string,
  ): Promise<{ readonly delegationId: string; readonly turnStatus: string }> {
    return merchantFetch(`/api/v1/merchant/agent/delegations/${encodeURIComponent(delegationId)}/cancel`, {
      method: 'POST',
      body: JSON.stringify({ idempotencyKey, ...(reason ? { reason } : {}) }),
    });
  },

  getHandoffDetail(handoffId: string): Promise<HandoffViewDto> {
    return merchantFetch(`/api/v1/merchant/agent/handoffs/${encodeURIComponent(handoffId)}`);
  },

  /* ── Feature 946：主动托管与管家播报收件箱 API ─────────────────────────────────── */

  listRoutines(scopeFilter: 'ALL' | 'TEAM' | 'MINE' = 'ALL'): Promise<{
    readonly items: ProactiveRoutineDto[];
    readonly isSingleStore: boolean;
    readonly reachWindow: { readonly startHm: string; readonly endHm: string };
  }> {
    return merchantFetch(
      `/api/v1/merchant/agent/routines?scopeFilter=${encodeURIComponent(scopeFilter)}`,
    );
  },

  createRoutine(input: CreateProactiveRoutineInput): Promise<{
    readonly routine: ProactiveRoutineDto;
    readonly adjustedQuietHint?: string;
  }> {
    return merchantFetch('/api/v1/merchant/agent/routines', {
      method: 'POST',
      body: JSON.stringify(input),
    });
  },

  updateRoutine(
    routineId: ProactiveRoutineId,
    input: UpdateProactiveRoutineInput,
  ): Promise<{
    readonly routine: ProactiveRoutineDto;
    readonly adjustedQuietHint?: string;
  }> {
    return merchantFetch(`/api/v1/merchant/agent/routines/${encodeURIComponent(routineId)}`, {
      method: 'PATCH',
      body: JSON.stringify(input),
    });
  },

  pauseRoutine(
    routineId: ProactiveRoutineId,
    reason?: string,
  ): Promise<{ readonly routine: ProactiveRoutineDto }> {
    return merchantFetch(`/api/v1/merchant/agent/routines/${encodeURIComponent(routineId)}/pause`, {
      method: 'POST',
      body: JSON.stringify(reason ? { reason } : {}),
    });
  },

  resumeRoutine(
    routineId: ProactiveRoutineId,
  ): Promise<{ readonly routine: ProactiveRoutineDto }> {
    return merchantFetch(`/api/v1/merchant/agent/routines/${encodeURIComponent(routineId)}/resume`, {
      method: 'POST',
      body: JSON.stringify({}),
    });
  },

  testRunRoutine(routineId: ProactiveRoutineId): Promise<TestRunProactiveRoutineResponseDto> {
    return merchantFetch(
      `/api/v1/merchant/agent/routines/${encodeURIComponent(routineId)}/test-run`,
      { method: 'POST', body: JSON.stringify({}) },
    );
  },

  deleteRoutine(routineId: ProactiveRoutineId): Promise<{ readonly deleted: boolean }> {
    return merchantFetch(`/api/v1/merchant/agent/routines/${encodeURIComponent(routineId)}`, {
      method: 'DELETE',
    });
  },

  listRoutineRuns(
    routineId: ProactiveRoutineId,
    limit = 5,
  ): Promise<{ readonly items: ProactiveRoutineRunDto[] }> {
    return merchantFetch(
      `/api/v1/merchant/agent/routines/${encodeURIComponent(routineId)}/runs?limit=${limit}`,
    );
  },

  getBroadcastSummary(): Promise<ProactiveBroadcastSummaryDto> {
    return merchantFetch('/api/v1/merchant/agent/broadcasts/summary', {
      skipAuthRedirect: true,
    });
  },

  listBroadcasts(opts?: {
    readonly cursor?: string;
    readonly limit?: number;
  }): Promise<{ readonly items: ProactiveBroadcastItemDto[]; readonly nextCursor: string | null }> {
    const qs = new URLSearchParams();
    if (opts?.cursor) qs.set('cursor', opts.cursor);
    if (opts?.limit) qs.set('limit', String(opts.limit));
    const q = qs.toString();
    return merchantFetch(`/api/v1/merchant/agent/broadcasts${q ? `?${q}` : ''}`);
  },

  markBroadcastsRead(
    upToId?: ProactiveBroadcastItemId,
  ): Promise<{ readonly markedCount: number }> {
    return merchantFetch('/api/v1/merchant/agent/broadcasts/mark-read', {
      method: 'POST',
      body: JSON.stringify(upToId ? { upToId } : {}),
    });
  },
};
