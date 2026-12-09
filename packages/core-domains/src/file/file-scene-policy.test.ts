import { describe, expect, it, vi } from 'vitest';
import {
  createLogger,
  IdFactory,
  PLATFORM_TENANT_ID,
  type TenantContext,
  type UserRole,
} from '@lingshu/shared';
import { createStorageProviderRegistry } from '../infra/storage/storage-provider.port.js';
import { createMockTencentCosAdapter } from '../infra/storage/tencent-cos.adapter.js';
import { createFileScenePolicyRegistry } from './file-scene-policy.registry.js';
import { createFileService } from './file.service.js';
import type { FileStore } from './file.store.js';

function buildCtx(role: UserRole): TenantContext {
  return {
    tenantId: role === 'platform_admin' ? PLATFORM_TENANT_ID : IdFactory.tenant(),
    userId: IdFactory.user(),
    role,
    traceId: IdFactory.trace(),
  };
}

describe('FileScenePolicy.requiredPermissions 多权限白名单校验（CHG-03）', () => {
  const logger = createLogger('file-policy-test', 'silent');

  function setupService() {
    const policyRegistry = createFileScenePolicyRegistry();
    policyRegistry.register({
      bizDomain: 'kb',
      bizScene: 'document',
      allowedMimeTypes: ['application/pdf', 'text/markdown'],
      maxSizeBytes: 50 * 1024 * 1024,
      accessLevel: 'PRIVATE',
      requiredPermissions: ['kb.manage', 'admin.kb.manage'],
    });
    policyRegistry.register({
      bizDomain: 'kb',
      bizScene: 'extracted_asset',
      allowedMimeTypes: ['image/png'],
      maxSizeBytes: 10 * 1024 * 1024,
      accessLevel: 'PRIVATE',
      uploadMode: 'SERVER_ONLY',
    });

    const storageRegistry = createStorageProviderRegistry('TENCENT_COS');
    storageRegistry.register(createMockTencentCosAdapter().adapter);

    const fileStore: FileStore = {
      runInTenantTx: vi.fn(async (_tenantId, fn) => fn({} as never)),
      runInPlatformTx: vi.fn(async (fn) => fn({} as never)),
      findById: vi.fn(async () => null),
      findByIdPlatform: vi.fn(async () => null),
      findByIdempotencyKey: vi.fn(async () => null),
      countActivePendingByTenant: vi.fn(async () => 0),
      createPending: vi.fn(async (_tx, record) => ({
        ...record,
        status: 'PENDING' as const,
        actualSizeBytes: null,
        actualMimeType: null,
        etag: null,
        confirmedAt: null,
        deletedAt: null,
        purgedAt: null,
        createdAt: new Date(),
        updatedAt: new Date(),
      })),
      markConfirmed: vi.fn(async () => null),
      markDeleted: vi.fn(async () => null),
      listExpiredPendingPlatform: vi.fn(async () => []),
      listUnpurgedDeletedPlatform: vi.fn(async () => []),
      markExpiredPlatform: vi.fn(async () => undefined),
      markPurgedPlatform: vi.fn(async () => undefined),
      writeAdminPreviewAuditPlatform: vi.fn(async () => undefined),
    };

    const fileService = createFileService({
      fileStore,
      policyRegistry,
      storageRegistry,
      logger,
    });
    return { fileService, fileStore };
  }

  it('满足 requiredPermissions 任一权限的角色（tenant_owner / store_manager / platform_admin）均可预签名放行', async () => {
    const { fileService } = setupService();

    for (const role of ['tenant_owner', 'store_manager', 'platform_admin'] as const) {
      const res = await fileService.presignUpload(buildCtx(role), {
        bizDomain: 'kb',
        bizScene: 'document',
        fileName: `${role}-manual.pdf`,
        mimeType: 'application/pdf',
        declaredSizeBytes: 2048,
        idempotencyKey: `idem_${role}_ok`,
      });
      expect(res.status).toBe('PENDING');
      expect(res.fileId).toMatch(/^file_/);
      expect(res.uploadUrl).toBeTruthy();
    }
  });

  it('不具备白名单任一权限的角色（store_operator）触发 403 AUTH_FORBIDDEN 且不触达数据库', async () => {
    const { fileService, fileStore } = setupService();

    await expect(
      fileService.presignUpload(buildCtx('store_operator'), {
        bizDomain: 'kb',
        bizScene: 'document',
        fileName: 'forbidden.pdf',
        mimeType: 'application/pdf',
        declaredSizeBytes: 1024,
        idempotencyKey: 'idem_operator_deny',
      }),
    ).rejects.toMatchObject({
      code: 'AUTH_FORBIDDEN',
      httpStatus: 403,
    });
    expect(fileStore.runInTenantTx).not.toHaveBeenCalled();
  });

  it('SERVER_ONLY 场景拒绝任何角色的客户端直传并返回 403 FILE_SCENE_SERVER_ONLY', async () => {
    const { fileService, fileStore } = setupService();

    await expect(
      fileService.presignUpload(buildCtx('platform_admin'), {
        bizDomain: 'kb',
        bizScene: 'extracted_asset',
        fileName: 'crop.png',
        mimeType: 'image/png',
        declaredSizeBytes: 1024,
        idempotencyKey: 'idem_server_only',
      }),
    ).rejects.toMatchObject({
      code: 'FILE_SCENE_SERVER_ONLY',
      httpStatus: 403,
    });
    expect(fileStore.runInTenantTx).not.toHaveBeenCalled();
  });
});
