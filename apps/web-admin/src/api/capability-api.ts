import type {
  AgentSkillScope,
  ConnectorAuthScope,
  ConnectorAuthType,
  ConnectorDto,
  ConnectorId,
  ConnectorSandboxResultDto,
  ConnectorStatus,
  ConnectorToolSnapshot,
  ConnectorTransportType,
} from '@lingshu/shared';
import { adminFetch } from '../api-client';

export interface AdminSkillDto {
  readonly id: string;
  readonly skillCode: string;
  readonly scope: AgentSkillScope;
  readonly industryCode?: string | null;
  readonly category?: string | null;
  readonly title: string;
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
  listConnectors(): Promise<{ readonly items: ConnectorDto[] }> {
    return adminFetch('/api/v1/admin/connectors');
  },

  createConnector(body: {
    readonly slug: string;
    readonly name: string;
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

  listSkills(params?: { readonly scope?: AgentSkillScope }): Promise<{ readonly items: AdminSkillDto[] }> {
    return adminFetch(`/api/v1/admin/agent/skills${buildQuery(params ?? {})}`);
  },

  createSkill(body: {
    readonly skillCode: string;
    readonly scope: 'PLATFORM' | 'INDUSTRY';
    readonly industryCode?: string;
    readonly category?: string;
    readonly title: string;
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
