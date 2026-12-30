import { describe, expect, it } from 'vitest';
import {
  AGENT_TURN_END_REASONS,
  CONNECTOR_AUTH_SCOPE_LABELS,
  CONNECTOR_HITL_LABELS,
  CONNECTOR_OWNER_SCOPE_LABELS,
  CONNECTOR_STATUS_LABELS,
  CONNECTOR_TRANSPORT_LABELS,
  ConnectorAuditIdSchema,
  ConnectorAuthRequestIdSchema,
  ConnectorCredentialIdSchema,
  ConnectorIdSchema,
  ConnectorInstallIdSchema,
  ConnectorTransportTypeSchema,
  hasPermission,
  IdFactory,
  OAUTH_BROADCAST_CHANNEL,
  RedisKeys,
  type TenantId,
  validateA2UIMessage,
  validateConnectorAuthCombination,
} from './index.js';

describe('capability shared contracts (T1)', () => {
  it('generates and parses all 5 capability Branded IDs', () => {
    const connId = IdFactory.connector();
    const instId = IdFactory.connectorInstall();
    const credId = IdFactory.connectorCredential();
    const authId = IdFactory.connectorAuthRequest();
    const audId = IdFactory.connectorAudit();

    expect(ConnectorIdSchema.parse(connId)).toBe(connId);
    expect(ConnectorInstallIdSchema.parse(instId)).toBe(instId);
    expect(ConnectorCredentialIdSchema.parse(credId)).toBe(credId);
    expect(ConnectorAuthRequestIdSchema.parse(authId)).toBe(authId);
    expect(ConnectorAuditIdSchema.parse(audId)).toBe(audId);
  });

  it('grants connector.manage only to tenant_owner and store_manager', () => {
    expect(hasPermission('tenant_owner', 'connector.manage')).toBe(true);
    expect(hasPermission('store_manager', 'connector.manage')).toBe(true);
    expect(hasPermission('store_operator', 'connector.manage')).toBe(false);
    expect(hasPermission('platform_admin', 'connector.manage')).toBe(false);
  });

  it('includes AUTH_SUSPENDED in AGENT_TURN_END_REASONS', () => {
    expect(AGENT_TURN_END_REASONS).toContain('AUTH_SUSPENDED');
  });

  it('validates ownerScope / authScope / authType combinations', () => {
    expect(
      validateConnectorAuthCombination({
        ownerScope: 'PLATFORM',
        authScope: 'PLATFORM_SHARED',
        authType: 'API_KEY',
      }),
    ).toBeNull();
    expect(
      validateConnectorAuthCombination({
        ownerScope: 'USER',
        authScope: 'TENANT_SHARED',
        authType: 'API_KEY',
      }),
    ).toContain('个人私有连接器');
    expect(
      validateConnectorAuthCombination({
        ownerScope: 'TENANT',
        authScope: 'PLATFORM_SHARED',
        authType: 'OAUTH_2_1',
      }),
    ).toContain('PLATFORM_SHARED');
    expect(
      validateConnectorAuthCombination({
        ownerScope: 'TENANT',
        authScope: 'NONE',
        authType: 'BEARER',
      }),
    ).toContain('NONE');
    expect(
      validateConnectorAuthCombination({
        ownerScope: 'TENANT',
        authScope: 'TENANT_SHARED',
        authType: 'NONE',
      }),
    ).toContain('具体 authType');
  });

  it('enforces server_only on connector_auth A2UI card and supports allowAutoApproveOverride on hitl_approval', () => {
    const authCardMsg = {
      version: '1.0',
      updateComponents: {
        surfaceId: 'sfc_test123',
        components: [
          {
            id: 'card_1',
            component: 'connector_auth',
            props: {
              authRequestId: 'cauth_123456',
              connectorId: 'conn_123456',
              connectorName: '飞鸽 CRM',
              authMode: 'OAUTH_2_1',
              canConfigureInPlace: false,
              requestedScopes: ['orders:read'],
              status: 'PENDING',
              expiresAt: '2026-12-11T10:00:00.000Z',
              summary: '需要授权读取订单列表',
            },
          },
        ],
      },
    };

    const blockedForLlm = validateA2UIMessage(authCardMsg, { allowServerBusinessCatalog: false });
    expect(blockedForLlm.ok).toBe(false);

    const allowedForServer = validateA2UIMessage(authCardMsg, { allowServerBusinessCatalog: true });
    expect(allowedForServer.ok).toBe(true);

    // 严禁在 Props 透出外部 authorizeUrl（.strict() 拦截）
    const withAuthorizeUrl = {
      ...authCardMsg,
      updateComponents: {
        ...authCardMsg.updateComponents,
        components: [
          {
            ...authCardMsg.updateComponents.components[0]!,
            props: {
              ...authCardMsg.updateComponents.components[0]!.props,
              authorizeUrl: 'https://evil.example.com/oauth',
            },
          },
        ],
      },
    };
    expect(validateA2UIMessage(withAuthorizeUrl, { allowServerBusinessCatalog: true }).ok).toBe(false);

    // hitl_approval 增量字段 allowAutoApproveOverride
    const hitlCardMsg = {
      version: '1.0',
      updateComponents: {
        surfaceId: 'sfc_test456',
        components: [
          {
            id: 'hitl_1',
            component: 'hitl_approval',
            props: {
              approvalId: 'hitl_123456',
              level: 'L2_INLINE_CONFIRM',
              title: '创建外部工单',
              summary: '将在外部 CRM 创建工单',
              allowAutoApproveOverride: true,
            },
          },
        ],
      },
    };
    expect(validateA2UIMessage(hitlCardMsg, { allowServerBusinessCatalog: true }).ok).toBe(true);
  });

  it('builds tenant-prefixed capability Redis keys', () => {
    const tid = 'tn_demo01' as TenantId;
    expect(RedisKeys.capabilityConnectorCache(tid)).toBe('ls:tn_demo01:capability:conn_cache');
    expect(RedisKeys.capabilityCircuitBreaker(tid, 'conn_1')).toBe('ls:tn_demo01:capability:cb:conn_1');
    expect(RedisKeys.capabilityOAuthState(tid, 'st_1')).toBe('ls:tn_demo01:capability:oauth_state:st_1');
    expect(RedisKeys.capabilityAuthReqLock(tid, 'cauth_1')).toBe('ls:tn_demo01:capability:auth_req_lock:cauth_1');
    expect(RedisKeys.capabilityCredRefreshLock(tid, 'ccred_1')).toBe('ls:tn_demo01:capability:cred_refresh:ccred_1');
  });

  it('exports human-readable Chinese labels and optional connector_auth degradation props', () => {
    expect(CONNECTOR_OWNER_SCOPE_LABELS.PLATFORM).toBe('官方内置');
    expect(CONNECTOR_OWNER_SCOPE_LABELS.TENANT).toBe('团队共享');
    expect(CONNECTOR_OWNER_SCOPE_LABELS.USER).toBe('仅我可用');
    expect(CONNECTOR_AUTH_SCOPE_LABELS.USER_PERSONAL).toBe('个人账号授权');
    expect(CONNECTOR_TRANSPORT_LABELS.MCP_STREAMABLE_HTTP).toBe('标准 MCP');
    expect(ConnectorTransportTypeSchema.safeParse('NATIVE').success).toBe(false);
    expect(ConnectorTransportTypeSchema.safeParse('MCP_SSE').success).toBe(false);
    expect(ConnectorTransportTypeSchema.safeParse('MCP_STREAMABLE_HTTP').success).toBe(true);
    expect(ConnectorTransportTypeSchema.safeParse('HTTP_BRIDGE').success).toBe(true);
    expect(CONNECTOR_STATUS_LABELS.DISABLED).toBe('已停用 / 草稿');
    expect(CONNECTOR_HITL_LABELS.L2_INLINE_CONFIRM).toBe('执行前需确认');
    expect(OAUTH_BROADCAST_CHANNEL).toBe('lingshu_oauth_callback');

    const withOptionalDegrade = validateA2UIMessage(
      {
        version: '1.0',
        updateComponents: {
          surfaceId: 'sfc_cauth_123456',
          components: [
            {
              id: 'cauth_cauth_123456',
              component: 'connector_auth',
              props: {
                authRequestId: 'cauth_123456',
                connectorId: 'conn_123456',
                connectorName: '飞鸽 CRM',
                authMode: 'OAUTH_2_1',
                authScope: 'USER_PERSONAL',
                canConfigureInPlace: false,
                requestedScopes: ['orders:read'],
                status: 'PENDING',
                expiresAt: '2026-12-11T10:00:00.000Z',
                summary: '需要授权读取订单列表',
                creditInsufficient: true,
                requiredPoints: 30,
                availablePoints: 10,
              },
            },
          ],
        },
      },
      { allowServerBusinessCatalog: true },
    );
    expect(withOptionalDegrade.ok).toBe(true);
  });

  it('derives deterministic 1:1 connector tool meterKey compatible with seeded legal MCP keys', async () => {
    const { buildConnectorToolMeterKey } = await import('./capability.js');
    expect(buildConnectorToolMeterKey('pkulaw_mcp', 'search_laws')).toBe('mcp.pkulaw.search_laws');
    expect(buildConnectorToolMeterKey('pkulaw_mcp', 'search_cases')).toBe('mcp.pkulaw.search_cases');
    expect(buildConnectorToolMeterKey('pkulaw_mcp', 'search_admin_penalties')).toBe('mcp.pkulaw.search_admin_penalties');
    expect(buildConnectorToolMeterKey('qcc_mcp', 'search_company')).toBe('mcp.qcc.search_company');
    expect(buildConnectorToolMeterKey('qcc_mcp', 'get_company_risk')).toBe('mcp.qcc.get_company_risk');
    expect(buildConnectorToolMeterKey('qcc_mcp', 'qcc-ipr')).toBe('mcp.qcc.qcc_ipr');
    expect(buildConnectorToolMeterKey('weather_intel', 'get_city_weather')).toBe('mcp.weather_intel.get_city_weather');

    const longKey = buildConnectorToolMeterKey('very_long_official_slug', 'a'.repeat(80));
    expect(longKey.length).toBeLessThanOrEqual(64);
    expect(/^[a-z0-9][a-z0-9._-]{1,63}$/.test(longKey)).toBe(true);
  });
});
