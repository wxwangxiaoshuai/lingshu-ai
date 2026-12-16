import type { ConnectorDto, ConnectorId } from '@lingshu/shared';
import { describe, expect, it } from 'vitest';
import {
  canUserConnectConnector,
  canUserEditConnectorCredential,
  canUserEditConnectorDefinition,
  canUserManageConnectorCard,
  isConnectorReady,
} from './connector-permissions';

function makeConnector(overrides: Partial<ConnectorDto> = {}): ConnectorDto {
  return {
    id: 'conn_1' as ConnectorId,
    ownerScope: 'PLATFORM',
    ownerUserId: null,
    slug: 'demo',
    name: '测试连接器',
    description: '',
    icon: null,
    category: 'office_general',
    transportType: 'HTTP_BRIDGE',
    endpointConfig: {},
    authScope: 'TENANT_SHARED',
    authType: 'OAUTH_2_1',
    authConfig: {},
    status: 'ACTIVE',
    toolsSnapshot: [],
    toolCount: 0,
    toolsSyncedAt: null,
    installedEnabled: true,
    toolOverrides: {},
    credentialStatus: 'NOT_CONFIGURED',
    credentialMaskedHint: null,
    createdAt: '2026-12-10T00:00:00.000Z',
    updatedAt: '2026-12-10T00:00:00.000Z',
    ...overrides,
  };
}

describe('connector-permissions', () => {
  it('forbids PLATFORM_SHARED connection/credential edits for all merchant roles', () => {
    const c = makeConnector({ authScope: 'PLATFORM_SHARED', credentialStatus: 'NOT_CONFIGURED' });
    expect(canUserConnectConnector(c, true)).toBe(false);
    expect(canUserConnectConnector(c, false)).toBe(false);
    expect(canUserEditConnectorCredential(c, true)).toBe(false);
    expect(canUserEditConnectorCredential(c, false)).toBe(false);
  });

  it('allows TENANT_SHARED connection only for roles with connector.manage', () => {
    const c = makeConnector({ authScope: 'TENANT_SHARED', credentialStatus: 'NOT_CONFIGURED' });
    expect(canUserConnectConnector(c, true)).toBe(true);
    expect(canUserConnectConnector(c, false)).toBe(false);
    expect(canUserEditConnectorCredential(c, true)).toBe(true);
    expect(canUserEditConnectorCredential(c, false)).toBe(false);
  });

  it('allows USER_PERSONAL connection and card management for operators on PLATFORM connectors', () => {
    const unconnected = makeConnector({
      ownerScope: 'PLATFORM',
      authScope: 'USER_PERSONAL',
      credentialStatus: 'NOT_CONFIGURED',
    });
    expect(canUserConnectConnector(unconnected, false)).toBe(true);
    expect(canUserManageConnectorCard(unconnected, false)).toBe(true);

    const connected = makeConnector({
      ownerScope: 'PLATFORM',
      authScope: 'USER_PERSONAL',
      credentialStatus: 'CONFIGURED',
    });
    expect(isConnectorReady(connected)).toBe(true);
    expect(canUserManageConnectorCard(connected, false)).toBe(true);
  });

  it('handles DISABLED drafts and disabled installations accurately', () => {
    const tenantDraft = makeConnector({
      ownerScope: 'TENANT',
      authScope: 'TENANT_SHARED',
      status: 'DISABLED',
      credentialStatus: 'NOT_CONFIGURED',
    });
    expect(isConnectorReady(tenantDraft)).toBe(false);
    expect(canUserConnectConnector(tenantDraft, true)).toBe(false);
    expect(canUserEditConnectorDefinition(tenantDraft, true)).toBe(true);
    expect(canUserEditConnectorDefinition(tenantDraft, false)).toBe(false);
    expect(canUserEditConnectorCredential(tenantDraft, true)).toBe(true);
    expect(canUserEditConnectorCredential(tenantDraft, false)).toBe(false);

    const disabledInstall = makeConnector({
      ownerScope: 'PLATFORM',
      authScope: 'NONE',
      authType: 'NONE',
      credentialStatus: 'NONE',
      installedEnabled: false,
    });
    expect(isConnectorReady(disabledInstall)).toBe(false);
  });
});
