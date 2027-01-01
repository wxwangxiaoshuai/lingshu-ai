import type { SkillPreparation } from '@lingshu/shared';
import type {
  AdminConnectorReferenceCheckDto,
  AdminSkillReferenceCheckDto,
  AdminTestRunMetricDto,
  AdminTestSessionDto,
  AgentBuiltinToolCode,
  AgentConnectorPolicy,
  AgentInteractionMode,
  AgentKbPolicy,
  AgentPresetDraft,
  AgentPresetDto,
  AgentPresetListItem,
  AgentPresetStatus,
  AgentPresetVersionDto,
  AgentRoleCategory,
  AgentSessionDetailDto,
  AgentSkillScope,
  AgentThinkingMode,
  AgentWorkspaceEntry,
  ChatRoutingProfileSummaryDto,
  ConnectorAuthScope,
  ConnectorAuthType,
  ConnectorCapabilityCategory,
  ConnectorDto,
  ConnectorId,
  ConnectorMetrics7dDto,
  ConnectorSandboxResultDto,
  ConnectorStatus,
  ConnectorToolSnapshot,
  ConnectorTransportType,
  ConnectorVisibility,
  HarnessRunPolicyInput,
  HitlActionCatalogDto,
  HitlLevel,
  PresetTestSnapshotDto,
  SkillCategory,
} from '@lingshu/shared';
import { adminFetch } from '../api-client';

export interface AdminParsedHttpToolDto {
  readonly rawToolName: string;
  readonly displayName: string;
  readonly description: string;
  readonly inputJsonSchema: Record<string, unknown>;
  readonly isWriteExternal: boolean;
  readonly hitlLevel: 'L1_AUTO' | 'L2_INLINE_CONFIRM' | 'L3_STRONG_APPROVAL';
  readonly inferenceSource:
    | 'PROTOCOL_ANNOTATION'
    | 'SEMANTIC_HEURISTIC'
    | 'CONSERVATIVE_DEFAULT'
    | 'USER_OVERRIDE';
  readonly httpSpec: {
    readonly method: 'GET' | 'HEAD' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
    readonly urlTemplate: string;
    readonly headers?: Record<string, string>;
    readonly bodyTemplate?: unknown;
  };
}

export interface AdminPaginationMeta {
  readonly page: number;
  readonly pageSize: number;
  readonly total: number;
  readonly totalPages: number;
  readonly hasMore: boolean;
}

export interface AdminSkillDto {
  readonly id: string;
  readonly skillCode: string;
  readonly scope: AgentSkillScope;
  readonly industryCode?: string | null;
  readonly category?: SkillCategory;
  readonly title: string;
  readonly icon?: string | null;
  readonly summary: string;
  readonly content: string;
  readonly sampleOutputTitle?: string | null;
  readonly sampleOutputContent?: string | null;
  readonly starterPrompt?: string | null;
  readonly preparation?: SkillPreparation | null | undefined;
  readonly requiredConnectors?: readonly string[];
  readonly requiredTools?: readonly string[];
  readonly requiredSystemPacks?: readonly string[];
  readonly targetAgentCodes?: readonly string[];
  readonly locked?: boolean;
  readonly enabled: boolean;
  readonly updatedAt?: string;
}

function buildQuery(params: Record<string, string | number | undefined>): string {
  const qs = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) {
    if (v !== undefined && v !== '') qs.set(k, String(v));
  }
  const str = qs.toString();
  return str ? `?${str}` : '';
}

/** 管理端官方连接器、OAuth 2.1、沙箱试跑与平台/行业 Skill 2.0 API 客户端 */
export const adminCapabilityApi = {
  listPresets(params?: {
    readonly status?: AgentPresetStatus;
    readonly category?: AgentRoleCategory;
    readonly keyword?: string;
    readonly page?: number;
    readonly pageSize?: number;
  }): Promise<{ readonly items: readonly AgentPresetListItem[]; readonly pagination?: AdminPaginationMeta }> {
    return adminFetch(`/api/v1/admin/agent/presets${buildQuery(params ?? {})}`);
  },
  getPresetDetail(agentCode: string): Promise<AgentPresetDto> {
    return adminFetch(`/api/v1/admin/agent/presets/${encodeURIComponent(agentCode)}`);
  },
  listChatRoutingProfiles(): Promise<{ readonly items: readonly ChatRoutingProfileSummaryDto[] }> {
    return adminFetch('/api/v1/admin/agent/chat-routing-profiles');
  },
  getHitlActionCatalog(): Promise<HitlActionCatalogDto> {
    return adminFetch('/api/v1/admin/agent/hitl-action-catalog');
  },
  createPreset(body: AgentPresetDraft): Promise<{ preset: AgentPresetListItem; version: AgentPresetVersionDto }> {
    return adminFetch('/api/v1/admin/agent/presets', { method: 'POST', body: JSON.stringify(body) });
  },
  updatePreset(
    agentCode: string,
    body: {
      readonly name?: string;
      readonly description?: string;
      readonly icon?: string | null;
      readonly category?: AgentRoleCategory;
      readonly status?: AgentPresetStatus;
      readonly interactionMode?: AgentInteractionMode;
      readonly delegationPrompt?: string | null;
      readonly workspaceEntry?: AgentWorkspaceEntry | null;
    },
  ): Promise<AgentPresetListItem> {
    return adminFetch(`/api/v1/admin/agent/presets/${encodeURIComponent(agentCode)}`, {
      method: 'PATCH',
      body: JSON.stringify(body),
    });
  },
  deletePreset(agentCode: string): Promise<{ readonly deleted: true }> {
    return adminFetch(`/api/v1/admin/agent/presets/${encodeURIComponent(agentCode)}`, {
      method: 'DELETE',
    });
  },
  listPresetVersions(agentCode: string): Promise<{ readonly items: readonly AgentPresetVersionDto[] }> {
    return adminFetch(`/api/v1/admin/agent/presets/${encodeURIComponent(agentCode)}/versions`);
  },
  createPresetVersion(
    agentCode: string,
    body: {
      readonly systemPrompt: string;
      readonly modelProfileKey?: string;
      readonly allowedTools: readonly AgentBuiltinToolCode[];
      readonly featuredSkillCodes?: readonly string[] | null;
      readonly connectorPolicy?: AgentConnectorPolicy;
      readonly kbPolicy?: AgentKbPolicy;
      readonly delegateTargetCodes?: readonly string[] | null;
      readonly handoffTargetCodes?: readonly string[] | null;
      readonly boundSkillCodes?: readonly string[] | null;
      readonly harnessPolicy?: HarnessRunPolicyInput;
      readonly hitlActionOverrides?: Readonly<Record<string, HitlLevel>>;
      readonly changeNote?: string;
      readonly createIdempotencyKey?: string;
      readonly cloneFromVersion?: number;
    },
  ): Promise<AgentPresetVersionDto> {
    return adminFetch(`/api/v1/admin/agent/presets/${encodeURIComponent(agentCode)}/versions`, {
      method: 'POST',
      body: JSON.stringify(body),
    });
  },
  updateDraftPresetVersion(
    agentCode: string,
    version: number,
    body: {
      readonly expectedRevision: number;
      readonly systemPrompt?: string;
      readonly modelProfileKey?: string;
      readonly allowedTools?: readonly AgentBuiltinToolCode[];
      readonly featuredSkillCodes?: readonly string[] | null;
      readonly connectorPolicy?: AgentConnectorPolicy;
      readonly kbPolicy?: AgentKbPolicy;
      readonly delegateTargetCodes?: readonly string[] | null;
      readonly handoffTargetCodes?: readonly string[] | null;
      readonly boundSkillCodes?: readonly string[] | null;
      readonly harnessPolicy?: HarnessRunPolicyInput;
      readonly hitlActionOverrides?: Readonly<Record<string, HitlLevel>>;
      readonly changeNote?: string;
    },
  ): Promise<AgentPresetVersionDto> {
    return adminFetch(`/api/v1/admin/agent/presets/${encodeURIComponent(agentCode)}/versions/${version}`, {
      method: 'PATCH',
      body: JSON.stringify(body),
    });
  },
  deleteDraftPresetVersion(
    agentCode: string,
    version: number,
    expectedRevision?: number,
  ): Promise<{ readonly deletedVersion: number }> {
    const qs = expectedRevision !== undefined ? `?expectedRevision=${expectedRevision}` : '';
    return adminFetch(`/api/v1/admin/agent/presets/${encodeURIComponent(agentCode)}/versions/${version}${qs}`, {
      method: 'DELETE',
    });
  },
  publishPresetVersion(
    agentCode: string,
    version: number,
    body?: { readonly expectedRevision?: number; readonly expectedPublishedVersion?: number | null },
  ): Promise<{ readonly preset: AgentPresetListItem; readonly versionRow: AgentPresetVersionDto }> {
    return adminFetch(
      `/api/v1/admin/agent/presets/${encodeURIComponent(agentCode)}/versions/${version}/publish`,
      { method: 'POST', body: JSON.stringify(body ?? {}) },
    );
  },
  configurePresetCanary(
    agentCode: string,
    version: number,
    body: {
      readonly canaryPercent: number;
      readonly canaryTenantIds?: readonly string[];
      readonly disable?: boolean;
      readonly cloneToDraft?: boolean;
      readonly expectedRevision?: number;
    },
  ): Promise<{ readonly preset: AgentPresetListItem; readonly clonedDraftVersion?: AgentPresetVersionDto }> {
    return adminFetch(
      `/api/v1/admin/agent/presets/${encodeURIComponent(agentCode)}/versions/${version}/canary`,
      { method: 'POST', body: JSON.stringify(body) },
    );
  },
  listTestSessions(
    agentCode: string,
    presetVersion?: number,
  ): Promise<{ readonly items: readonly AdminTestSessionDto[] }> {
    return adminFetch(
      `/api/v1/admin/agent/presets/${encodeURIComponent(agentCode)}/test-sessions${buildQuery({ presetVersion })}`,
    );
  },
  createTestSession(
    agentCode: string,
    body: { readonly presetVersion: number; readonly title?: string },
  ): Promise<AdminTestSessionDto> {
    return adminFetch(`/api/v1/admin/agent/presets/${encodeURIComponent(agentCode)}/test-sessions`, {
      method: 'POST',
      body: JSON.stringify(body),
    });
  },
  deleteTestSession(agentCode: string, sessionId: string): Promise<{ readonly deleted: true }> {
    return adminFetch(
      `/api/v1/admin/agent/presets/${encodeURIComponent(agentCode)}/test-sessions/${encodeURIComponent(sessionId)}`,
      { method: 'DELETE' },
    );
  },
  getTestSessionMessages(
    agentCode: string,
    sessionId: string,
    params?: { readonly beforeSeq?: number; readonly limit?: number },
  ): Promise<
    AgentSessionDetailDto & {
      readonly presetConfigRevision: number | null;
      readonly presetSnapshot: PresetTestSnapshotDto | null;
      readonly isStale: boolean;
      readonly runMetrics?: readonly AdminTestRunMetricDto[];
    }
  > {
    return adminFetch(
      `/api/v1/admin/agent/presets/${encodeURIComponent(agentCode)}/test-sessions/${encodeURIComponent(sessionId)}/messages${buildQuery(params ?? {})}`,
    );
  },
  sendTestMessage(
    agentCode: string,
    sessionId: string,
    body: { readonly content: string; readonly thinkingMode?: AgentThinkingMode; readonly idempotencyKey?: string },
  ): Promise<{ readonly turnId: string; readonly sessionId: string }> {
    return adminFetch(
      `/api/v1/admin/agent/presets/${encodeURIComponent(agentCode)}/test-sessions/${encodeURIComponent(sessionId)}/messages`,
      { method: 'POST', body: JSON.stringify(body) },
    );
  },
  cancelTestTurn(agentCode: string, turnId: string): Promise<{ readonly cancelled: true }> {
    return adminFetch(
      `/api/v1/admin/agent/presets/${encodeURIComponent(agentCode)}/test-turns/${encodeURIComponent(turnId)}/cancel`,
      { method: 'POST', body: JSON.stringify({}) },
    );
  },
  decideTestApproval(
    agentCode: string,
    approvalId: string,
    body: {
      readonly decision: 'APPROVED' | 'APPROVED_WITH_EDITS' | 'REJECTED';
      readonly reason?: string;
      readonly editedArgs?: Record<string, unknown>;
      readonly idempotencyKey: string;
    },
  ): Promise<unknown> {
    return adminFetch(
      `/api/v1/admin/agent/presets/${encodeURIComponent(agentCode)}/test-approvals/${encodeURIComponent(approvalId)}/decide`,
      { method: 'POST', body: JSON.stringify(body) },
    );
  },
  listConnectors(params?: {
    readonly status?: ConnectorStatus;
    readonly visibility?: ConnectorVisibility;
    readonly keyword?: string;
    readonly page?: number;
    readonly pageSize?: number;
  }): Promise<{ readonly items: ConnectorDto[]; readonly pagination?: AdminPaginationMeta }> {
    return adminFetch(`/api/v1/admin/connectors${buildQuery(params ?? {})}`);
  },

  createConnector(body: {
    readonly slug: string;
    readonly name: string;
    readonly icon?: string | null;
    readonly description?: string;
    readonly category?: ConnectorCapabilityCategory;
    readonly transportType: ConnectorTransportType;
    readonly endpointConfig?: Record<string, unknown>;
    readonly authScope?: ConnectorAuthScope;
    readonly authType?: ConnectorAuthType;
    readonly authConfig?: Record<string, unknown>;
    readonly httpTools?: ReadonlyArray<Record<string, unknown>>;
    readonly skipDiscovery?: boolean;
  }): Promise<ConnectorDto> {
    return adminFetch('/api/v1/admin/connectors', {
      method: 'POST',
      body: JSON.stringify(body),
    });
  },

  parseHttp(body: {
    readonly mode: 'curl' | 'openapi';
    readonly curl?: string;
    readonly openApiSpec?: unknown;
  }): Promise<{ readonly tools: readonly AdminParsedHttpToolDto[] }> {
    return adminFetch('/api/v1/admin/connectors/parse-http', {
      method: 'POST',
      body: JSON.stringify(body),
    });
  },

  updateConnector(
    id: ConnectorId,
    body: {
      readonly name?: string;
      readonly icon?: string | null;
      readonly description?: string;
      readonly category?: ConnectorCapabilityCategory;
      readonly endpointConfig?: Record<string, unknown>;
      readonly authScope?: ConnectorAuthScope;
      readonly authType?: ConnectorAuthType;
      readonly authConfig?: Record<string, unknown>;
      readonly status?: ConnectorStatus;
      readonly toolsSnapshot?: readonly ConnectorToolSnapshot[];
    },
  ): Promise<ConnectorDto> {
    return adminFetch(`/api/v1/admin/connectors/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      body: JSON.stringify(body),
    });
  },

  getConnectorReferences(id: ConnectorId): Promise<AdminConnectorReferenceCheckDto> {
    return adminFetch(`/api/v1/admin/connectors/${encodeURIComponent(id)}/references`);
  },

  deleteConnector(id: ConnectorId): Promise<{ readonly deleted: true }> {
    return adminFetch(`/api/v1/admin/connectors/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    });
  },

  syncTools(id: ConnectorId): Promise<ConnectorDto> {
    return adminFetch(`/api/v1/admin/connectors/${encodeURIComponent(id)}/sync`, {
      method: 'POST',
    });
  },

  getConnectorMetrics(id: ConnectorId, days = 7): Promise<ConnectorMetrics7dDto> {
    return adminFetch(`/api/v1/admin/connectors/${encodeURIComponent(id)}/metrics?days=${days}`);
  },

  setConnectorCircuitBreaker(
    id: ConnectorId,
    open: boolean,
  ): Promise<{ readonly connectorId: ConnectorId; readonly circuitOpen: boolean }> {
    return adminFetch(`/api/v1/admin/connectors/${encodeURIComponent(id)}/circuit-breaker`, {
      method: 'POST',
      body: JSON.stringify({ open }),
    });
  },

  upsertCredential(
    id: ConnectorId,
    body: {
      readonly apiKey?: string;
      readonly bearerToken?: string;
      readonly username?: string;
      readonly password?: string;
    },
  ): Promise<{ readonly maskedHint?: string | null }> {
    return adminFetch(`/api/v1/admin/connectors/${encodeURIComponent(id)}/credentials`, {
      method: 'PUT',
      body: JSON.stringify(body),
    });
  },

  revokeCredential(id: ConnectorId): Promise<{ readonly revoked: number }> {
    return adminFetch(`/api/v1/admin/connectors/${encodeURIComponent(id)}/credentials`, {
      method: 'DELETE',
    });
  },

  authorizeOAuth(id: ConnectorId): Promise<{ readonly authorizeUrl: string; readonly state: string }> {
    return adminFetch(`/api/v1/admin/connectors/${encodeURIComponent(id)}/oauth/authorize`, {
      method: 'POST',
      body: JSON.stringify({}),
    });
  },

  exchangeOAuthCallback(params: {
    readonly state: string;
    readonly code?: string;
    readonly error?: string;
  }): Promise<{ readonly status: 'AUTHORIZED' | 'DENIED'; readonly turnId?: string | null }> {
    return adminFetch(`/api/v1/admin/connectors/oauth/callback${buildQuery(params)}`);
  },

  sandboxRun(
    id: ConnectorId,
    body: { readonly rawToolName: string; readonly args?: Record<string, unknown>; readonly dryRun?: boolean },
  ): Promise<ConnectorSandboxResultDto> {
    return adminFetch(`/api/v1/admin/connectors/${encodeURIComponent(id)}/sandbox-run`, {
      method: 'POST',
      body: JSON.stringify(body),
    });
  },

  listSkills(params?: {
    readonly scope?: AgentSkillScope;
    readonly industryCode?: string;
    readonly keyword?: string;
    readonly page?: number;
    readonly pageSize?: number;
  }): Promise<{ readonly items: AdminSkillDto[]; readonly pagination?: AdminPaginationMeta }> {
    return adminFetch(`/api/v1/admin/agent/skills${buildQuery(params ?? {})}`);
  },

  getSkillReferences(id: string): Promise<AdminSkillReferenceCheckDto> {
    return adminFetch(`/api/v1/admin/agent/skills/${encodeURIComponent(id)}/references`);
  },

  createSkill(body: {
    readonly skillCode: string;
    readonly scope: 'PLATFORM' | 'INDUSTRY';
    readonly industryCode?: string | null;
    readonly category?: SkillCategory;
    readonly title: string;
    readonly icon?: string | null;
    readonly summary: string;
    readonly content: string;
    readonly sampleOutputTitle?: string | null;
    readonly sampleOutputContent?: string | null;
    readonly starterPrompt?: string | null;
    readonly preparation?: SkillPreparation | null | undefined;
    readonly requiredConnectors?: readonly string[];
    readonly requiredTools?: readonly string[];
    readonly requiredSystemPacks?: readonly string[];
    readonly targetAgentCodes?: readonly string[];
    readonly locked?: boolean;
    readonly enabled?: boolean;
  }): Promise<AdminSkillDto> {
    return adminFetch('/api/v1/admin/agent/skills', {
      method: 'POST',
      body: JSON.stringify(body),
    });
  },

  updateSkill(
    id: string,
    body: {
      readonly title?: string;
      readonly icon?: string | null;
      readonly summary?: string;
      readonly content?: string;
      readonly sampleOutputTitle?: string | null;
      readonly sampleOutputContent?: string | null;
      readonly starterPrompt?: string | null;
      readonly category?: SkillCategory;
      readonly industryCode?: string | null;
      readonly expectedUpdatedAt?: string | undefined;
      readonly preparation?: SkillPreparation | null | undefined;
      readonly requiredConnectors?: readonly string[];
      readonly requiredTools?: readonly string[];
      readonly requiredSystemPacks?: readonly string[];
      readonly targetAgentCodes?: readonly string[];
      readonly locked?: boolean;
      readonly enabled?: boolean;
    },
  ): Promise<AdminSkillDto> {
    return adminFetch(`/api/v1/admin/agent/skills/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      body: JSON.stringify(body),
    });
  },

  deleteSkill(id: string): Promise<{ readonly deleted: true }> {
    return adminFetch(`/api/v1/admin/agent/skills/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    });
  },
};
