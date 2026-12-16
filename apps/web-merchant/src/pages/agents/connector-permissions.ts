import type { ConnectorDto } from '@lingshu/shared';

/** 判断连接器凭证是否已就绪（无需认证或已配置有效凭证） */
export function isConnectorCredentialConfigured(c: ConnectorDto): boolean {
  return c.authScope === 'NONE' || c.credentialStatus === 'CONFIGURED';
}

/** 判断连接器是否处于可供数字员工直接调用的就绪态 */
export function isConnectorReady(c: ConnectorDto): boolean {
  return c.status === 'ACTIVE' && c.installedEnabled && isConnectorCredentialConfigured(c);
}

/** 判断当前用户是否有权配置/授权/吊销该连接器凭证 */
export function canUserEditConnectorCredential(c: ConnectorDto, canManageTeam: boolean): boolean {
  if (c.status === 'SUSPENDED_BY_PLATFORM') return false;
  if (c.status === 'DISABLED' && !canUserEditConnectorDefinition(c, canManageTeam)) return false;
  if (c.authScope === 'USER_PERSONAL') return true;
  if (c.authScope === 'TENANT_SHARED') return canManageTeam;
  return false;
}

/** 判断当前用户是否可以对未连接的连接器发起「连接/授权」操作 */
export function canUserConnectConnector(c: ConnectorDto, canManageTeam: boolean): boolean {
  return (
    c.status === 'ACTIVE' &&
    !isConnectorCredentialConfigured(c) &&
    canUserEditConnectorCredential(c, canManageTeam)
  );
}

/** 判断当前用户是否有权编辑/启停/删除连接器自身定义（官方 PLATFORM 定义仅平台管理端可改） */
export function canUserEditConnectorDefinition(c: ConnectorDto, canManageTeam: boolean): boolean {
  if (c.ownerScope === 'USER') return true;
  if (c.ownerScope === 'TENANT') return canManageTeam;
  return false;
}

/** 判断当前用户是否有权修改连接器治理策略（租户启停、工具覆写、查看审计） */
export function canUserEditConnectorGovernance(c: ConnectorDto, canManageTeam: boolean): boolean {
  return c.ownerScope === 'USER' || canManageTeam;
}

/** 判断当前用户在连接器卡片上是否具备管理权限（用于区分「管理」与只读「查看」） */
export function canUserManageConnectorCard(c: ConnectorDto, canManageTeam: boolean): boolean {
  return canUserEditConnectorGovernance(c, canManageTeam) || canUserEditConnectorCredential(c, canManageTeam);
}
