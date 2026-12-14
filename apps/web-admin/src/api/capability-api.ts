import type {
  AgentPresetDraft,
  AgentPresetListItem,
  AgentPresetStatus,
  AgentPresetVersionDto,
  AgentSkillScope,
  ConnectorAuthScope,
  ConnectorAuthType,
  ConnectorDto,
  ConnectorId,
  ConnectorSandboxResultDto,
  ConnectorStatus,
  ConnectorToolSnapshot,
  ConnectorTransportType,
  HitlLevel,
} from '@lingshu/shared';
import { adminFetch } from '../api-client';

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
  readonly category?: string | null;
  readonly title: string;
  readonly icon?: string | null;
  readonly summary: string;
  readonly content: string;
  readonly requiredConnectors?: readonly string[];
  readonly requiredTools?: readonly string[];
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
    readonly category?: string;
    readonly keyword?: string;
    readonly page?: number;
    readonly pageSize?: number;
  }): Promise<{ readonly items: readonly AgentPresetListItem[]; readonly pagination?: AdminPaginationMeta }> {
    return adminFetch(`/api/v1/admin/agent/presets${buildQuery(params ?? {})}`);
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
      readonly category?: string;
      readonly status?: AgentPresetStatus;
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
      readonly allowedTools: readonly string[];
      readonly boundSkillCodes?: readonly string[] | null;
      readonly hitlActionOverrides?: Readonly<Record<string, HitlLevel>>;
      readonly changeNote?: string;
    },
  ): Promise<AgentPresetVersionDto> {
    return adminFetch(`/api/v1/admin/agent/presets/${encodeURIComponent(agentCode)}/versions`, {
      method: 'POST',
      body: JSON.stringify(body),
    });
  },
  publishPresetVersion(agentCode: string, version: number): Promise<unknown> {
    return adminFetch(
      `/api/v1/admin/agent/presets/${encodeURIComponent(agentCode)}/versions/${version}/publish`,
      { method: 'POST', body: JSON.stringify({}) },
    );
  },
  configurePresetCanary(
    agentCode: string,
    version: number,
    body: {
      readonly canaryPercent: number;
      readonly canaryTenantIds?: readonly string[];
      readonly disable?: boolean;
    },
  ): Promise<AgentPresetListItem> {
    return adminFetch(
      `/api/v1/admin/agent/presets/${encodeURIComponent(agentCode)}/versions/${version}/canary`,
      { method: 'POST', body: JSON.stringify(body) },
    );
  },
  listConnectors(params?: {
    readonly status?: ConnectorStatus;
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
    readonly category?: string;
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

  updateConnector(
    id: ConnectorId,
    body: {
      readonly name?: string;
      readonly icon?: string | null;
      readonly description?: string;
      readonly category?: string;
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

  createSkill(body: {
    readonly skillCode: string;
    readonly scope: 'PLATFORM' | 'INDUSTRY';
    readonly industryCode?: string;
    readonly category?: string;
    readonly title: string;
    readonly icon?: string | null;
    readonly summary: string;
    readonly content: string;
    readonly requiredConnectors?: readonly string[];
    readonly requiredTools?: readonly string[];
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
      readonly category?: string;
      readonly industryCode?: string;
      readonly requiredConnectors?: readonly string[];
      readonly requiredTools?: readonly string[];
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
