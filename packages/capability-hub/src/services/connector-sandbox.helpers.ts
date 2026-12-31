import {
  AppError,
  PLATFORM_TENANT_ID,
  hasPermission,
  type ConnectorToolSnapshot,
  type TenantContext,
  type TenantId,
} from '@lingshu/shared';
import type { ConnectorInstallationRow, ConnectorRow } from '@lingshu/db';
import type { CredentialVaultService } from './credential-vault.service.js';
import { buildConnectorSecretAad } from './oauth21.service.js';

/** 对外下发 DTO 时彻底剥离 authConfig 中的 OAuth 明文与密文密钥，仅暴露布尔标识 */
export function sanitizeAuthConfigForDto(
  authConfig: Record<string, unknown> | null | undefined,
): Record<string, unknown> {
  if (!authConfig || typeof authConfig !== 'object') return {};
  const hasSecret =
    (typeof authConfig.encryptedClientSecret === 'string' && authConfig.encryptedClientSecret.trim().length > 0) ||
    (typeof authConfig.clientSecret === 'string' && authConfig.clientSecret.trim().length > 0);
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(authConfig)) {
    if (k === 'clientSecret' || k === 'encryptedClientSecret') continue;
    out[k] = v;
  }
  if (hasSecret) {
    out.hasClientSecret = true;
  }
  return out;
}

/**
 * 落库前将 authConfig.clientSecret 加密为 encryptedClientSecret（AAD 强绑定 connector.tenantId + connector.id）
 * 并删除明文 clientSecret；若编辑时未传新 clientSecret，则保留原有 encryptedClientSecret。
 */
export function prepareAuthConfigForStorage(
  input: Record<string, unknown> | undefined,
  opts: {
    readonly existingAuthConfig?: Record<string, unknown>;
    readonly storageTenantId: TenantId;
    readonly connectorId: string;
    readonly credentialVault: CredentialVaultService;
  },
): Record<string, unknown> {
  const next: Record<string, unknown> = { ...(input ?? {}) };
  const rawSecret = typeof next.clientSecret === 'string' ? next.clientSecret.trim() : '';
  delete next.clientSecret;
  delete next.hasClientSecret;

  if (rawSecret) {
    const aad = buildConnectorSecretAad(opts.storageTenantId, opts.connectorId);
    next.encryptedClientSecret = opts.credentialVault.encryptInlineSecret(rawSecret, aad);
  } else if (
    !next.encryptedClientSecret &&
    typeof opts.existingAuthConfig?.encryptedClientSecret === 'string' &&
    opts.existingAuthConfig.encryptedClientSecret.trim()
  ) {
    next.encryptedClientSecret = opts.existingAuthConfig.encryptedClientSecret;
  }
  return next;
}

/** 统一计算熔断器 Redis Key 归属租户：PLATFORM 连接器全平台共享 PLATFORM_TENANT_ID 维度，使管理端一键熔断对商家运行期立即生效 */
export function resolveConnectorCircuitTenantId(
  connector: Pick<ConnectorRow, 'ownerScope'>,
  callerTenantId: TenantId,
): TenantId {
  return connector.ownerScope === 'PLATFORM' ? PLATFORM_TENANT_ID : callerTenantId;
}

/** 沙箱试跑前置安全门禁：校验连接器状态、租户安装/工具开关、管理权限与高危写工具审批边界 */
export function assertSandboxRunAllowed(params: {
  readonly ctx: TenantContext;
  readonly row: ConnectorRow;
  readonly install: ConnectorInstallationRow | undefined;
  readonly snap: ConnectorToolSnapshot;
  readonly dryRun: boolean;
}): void {
  const { ctx, row, install, snap, dryRun } = params;

  if (row.status === 'SUSPENDED_BY_PLATFORM') {
    throw AppError.of({
      code: 'CONNECTOR_DISABLED',
      httpStatus: 403,
      message: '该连接器已被平台紧急下线，禁止执行沙箱试跑',
    });
  }
  if (row.status === 'DISABLED' && !dryRun) {
    throw AppError.of({
      code: 'CONNECTOR_DISABLED',
      httpStatus: 403,
      message: '连接器已停用，仅支持 dryRun 演练',
    });
  }

  if (ctx.tenantId !== PLATFORM_TENANT_ID && row.ownerScope === 'PLATFORM') {
    if (install && !install.enabled) {
      throw AppError.of({
        code: 'CONNECTOR_DISABLED',
        httpStatus: 403,
        message: '租户已停用该官方连接器，禁止试跑',
      });
    }
    const override = install?.toolOverrides?.[snap.rawToolName];
    if (override && override.enabled === false) {
      throw AppError.of({
        code: 'CONNECTOR_DISABLED',
        httpStatus: 403,
        message: `工具「${snap.displayName}」已在当前租户被停用`,
      });
    }
  }

  if (!dryRun) {
    if (ctx.tenantId !== PLATFORM_TENANT_ID) {
      const canManage =
        row.ownerScope === 'USER'
          ? row.ownerUserId === ctx.userId
          : hasPermission(ctx.role, 'connector.manage');
      if (!canManage) {
        throw AppError.forbidden('真实执行外部连接器沙箱试跑需要连接器管理权限，请使用演练模式（dryRun）');
      }
      // 严禁经沙箱绕过 L2/L3 审批门禁直接执行外部写工具
      if (snap.isWriteExternal && snap.hitlLevel !== 'L1_AUTO') {
        throw AppError.forbidden(
          `高危外部写工具「${snap.displayName}」需经工作台审批流执行，沙箱仅允许演练模式（dryRun）`,
        );
      }
    }
  }
}
