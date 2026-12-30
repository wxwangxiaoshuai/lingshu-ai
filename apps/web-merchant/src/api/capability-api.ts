import type {
  AuthSuspendStatus,
  ConnectorAuditDto,
  ConnectorAuthRequestDto,
  ConnectorAuthRequestId,
  ConnectorAuthScope,
  ConnectorAuthType,
  ConnectorDto,
  ConnectorId,
  ConnectorSandboxResultDto,
  ConnectorStatus,
  ConnectorTemplateCatalogResponseDto,
  ConnectorTemplateCode,
  ConnectorTemplateInstantiateResultDto,
  ConnectorTemplateTestResultDto,
  ConnectorTransportType,
  PagedResult,
} from '@lingshu/shared';
import { merchantFetch } from '../api-client';

export interface ParsedHttpToolDto {
  readonly rawToolName: string;
  readonly displayName: string;
  readonly description: string;
  readonly inputJsonSchema: Record<string, unknown>;
  readonly httpSpec: {
    readonly method: 'GET' | 'HEAD' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
    readonly urlTemplate: string;
    readonly headers?: Record<string, string>;
    readonly bodyTemplate?: unknown;
  };
}

export interface CreateMerchantConnectorBody {
  readonly ownerScope: 'TENANT' | 'USER';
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
  readonly initialStatus?: 'DISABLED';
}

function buildQuery(params: Record<string, string | number | undefined>): string {
  const qs = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) {
    if (v !== undefined && v !== '') qs.set(k, String(v));
  }
  const str = qs.toString();
  return str ? `?${str}` : '';
}

/** 商家端连接器、凭证、OAuth 2.1 与沙箱试跑 API 客户端 */
export const merchantCapabilityApi = {
  listConnectors(): Promise<{ readonly items: ConnectorDto[] }> {
    return merchantFetch('/api/v1/merchant/connectors');
  },

  listTemplates(): Promise<ConnectorTemplateCatalogResponseDto> {
    return merchantFetch('/api/v1/merchant/connectors/templates');
  },

  testTemplateConnection(
    templateCode: ConnectorTemplateCode,
    body: { readonly fields: Record<string, string>; readonly secret?: string },
  ): Promise<ConnectorTemplateTestResultDto> {
    return merchantFetch(`/api/v1/merchant/connectors/templates/${encodeURIComponent(templateCode)}/test`, {
      method: 'POST',
      body: JSON.stringify(body),
      skipAuthRedirect: true,
    });
  },

  instantiateTemplate(
    templateCode: ConnectorTemplateCode,
    body: {
      readonly name: string;
      readonly ownerScope: 'TENANT' | 'USER';
      readonly fields: Record<string, string>;
      readonly secret?: string;
      readonly bindAgentCode?: string;
    },
  ): Promise<ConnectorTemplateInstantiateResultDto> {
    return merchantFetch(
      `/api/v1/merchant/connectors/templates/${encodeURIComponent(templateCode)}/instantiate`,
      {
        method: 'POST',
        body: JSON.stringify(body),
        skipAuthRedirect: true,
      },
    );
  },

  getConnectorDetail(id: ConnectorId): Promise<ConnectorDto> {
    return merchantFetch(`/api/v1/merchant/connectors/${encodeURIComponent(id)}`);
  },

  createConnector(body: CreateMerchantConnectorBody): Promise<ConnectorDto> {
    return merchantFetch('/api/v1/merchant/connectors', {
      method: 'POST',
      body: JSON.stringify(body),
      skipAuthRedirect: true,
    });
  },

  updateConnector(
    id: ConnectorId,
    body: {
      readonly name?: string;
      readonly icon?: string | null;
      readonly description?: string;
      readonly endpointConfig?: Record<string, unknown>;
      readonly authScope?: ConnectorAuthScope;
      readonly authType?: ConnectorAuthType;
      readonly authConfig?: Record<string, unknown>;
      readonly status?: ConnectorStatus;
    },
  ): Promise<ConnectorDto> {
    return merchantFetch(`/api/v1/merchant/connectors/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      body: JSON.stringify(body),
      skipAuthRedirect: true,
    });
  },

  deleteConnector(id: ConnectorId): Promise<{ readonly deleted: true }> {
    return merchantFetch(`/api/v1/merchant/connectors/${encodeURIComponent(id)}`, {
      method: 'DELETE',
      skipAuthRedirect: true,
    });
  },

  parseHttp(body: {
    readonly mode: 'curl' | 'openapi';
    readonly curl?: string;
    readonly openApiSpec?: unknown;
  }): Promise<{ readonly tools: ParsedHttpToolDto[] }> {
    return merchantFetch('/api/v1/merchant/connectors/parse-http', {
      method: 'POST',
      body: JSON.stringify(body),
      skipAuthRedirect: true,
    });
  },

  probeConnector(id: ConnectorId): Promise<{ readonly ok: true; readonly durationMs: number }> {
    return merchantFetch(`/api/v1/merchant/connectors/${encodeURIComponent(id)}/probe`, {
      method: 'POST',
      // 连通失败多为 SSRF/地址策略等业务 403，必须留在弹窗内展示，禁止整页跳 /forbidden
      skipAuthRedirect: true,
    });
  },

  syncTools(id: ConnectorId): Promise<ConnectorDto> {
    return merchantFetch(`/api/v1/merchant/connectors/${encodeURIComponent(id)}/sync`, {
      method: 'POST',
      skipAuthRedirect: true,
    });
  },

  updateInstallation(
    id: ConnectorId,
    body: {
      readonly enabled?: boolean;
      readonly toolOverrides?: Record<
        string,
        { readonly hitlLevel?: 'L1_AUTO' | 'L2_INLINE_CONFIRM'; readonly enabled?: boolean }
      >;
    },
  ): Promise<ConnectorDto> {
    return merchantFetch(`/api/v1/merchant/connectors/${encodeURIComponent(id)}/installation`, {
      method: 'PATCH',
      body: JSON.stringify(body),
      skipAuthRedirect: true,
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
    return merchantFetch(`/api/v1/merchant/connectors/${encodeURIComponent(id)}/credentials`, {
      method: 'PUT',
      body: JSON.stringify(body),
      skipAuthRedirect: true,
    });
  },

  revokeCredential(id: ConnectorId): Promise<{ readonly revoked: number }> {
    return merchantFetch(`/api/v1/merchant/connectors/${encodeURIComponent(id)}/credentials`, {
      method: 'DELETE',
      skipAuthRedirect: true,
    });
  },

  authorizeOAuth(
    id: ConnectorId,
    body?: { readonly authRequestId?: ConnectorAuthRequestId; readonly extraScopes?: readonly string[] },
  ): Promise<{ readonly authorizeUrl: string; readonly state: string }> {
    return merchantFetch(`/api/v1/merchant/connectors/${encodeURIComponent(id)}/oauth/authorize`, {
      method: 'POST',
      body: JSON.stringify(body ?? {}),
      // 平台托管 OAuth 等业务拒绝应 toast，不能误跳无权限页
      skipAuthRedirect: true,
    });
  },

  exchangeOAuthCallback(params: {
    readonly state: string;
    readonly code?: string;
    readonly error?: string;
  }): Promise<{ readonly status: 'AUTHORIZED' | 'DENIED'; readonly turnId?: string | null }> {
    return merchantFetch(`/api/v1/merchant/connectors/oauth/callback${buildQuery(params)}`, {
      skipAuthRedirect: true,
    });
  },

  listAuthRequests(params?: {
    readonly status?: AuthSuspendStatus;
    readonly limit?: number;
  }): Promise<{ readonly items: ConnectorAuthRequestDto[] }> {
    return merchantFetch(`/api/v1/merchant/connectors/auth-requests${buildQuery(params ?? {})}`);
  },

  getAuthRequestStatus(id: ConnectorAuthRequestId): Promise<{
    readonly status: AuthSuspendStatus;
    readonly turnId?: string | null;
  }> {
    return merchantFetch(`/api/v1/merchant/connectors/auth-requests/${encodeURIComponent(id)}`);
  },

  completeApiKeyAuthRequest(
    authRequestId: ConnectorAuthRequestId,
  ): Promise<{ readonly status: 'AUTHORIZED'; readonly turnId?: string | null }> {
    return merchantFetch(
      `/api/v1/merchant/connectors/auth-requests/${encodeURIComponent(authRequestId)}/complete-key`,
      { method: 'POST', skipAuthRedirect: true },
    );
  },

  cancelAuthRequest(
    authRequestId: ConnectorAuthRequestId,
  ): Promise<{ readonly status: AuthSuspendStatus }> {
    return merchantFetch(
      `/api/v1/merchant/connectors/auth-requests/${encodeURIComponent(authRequestId)}/cancel`,
      { method: 'POST', skipAuthRedirect: true },
    );
  },

  sandboxRun(
    id: ConnectorId,
    body: { readonly rawToolName: string; readonly args?: Record<string, unknown>; readonly dryRun?: boolean },
  ): Promise<ConnectorSandboxResultDto> {
    return merchantFetch(`/api/v1/merchant/connectors/${encodeURIComponent(id)}/sandbox-run`, {
      method: 'POST',
      body: JSON.stringify(body),
      skipAuthRedirect: true,
    });
  },

  listAudits(
    id: ConnectorId,
    params?: { readonly page?: number; readonly pageSize?: number },
  ): Promise<PagedResult<ConnectorAuditDto>> {
    return merchantFetch(
      `/api/v1/merchant/connectors/${encodeURIComponent(id)}/audits${buildQuery(params ?? {})}`,
      { skipAuthRedirect: true },
    );
  },
};
