import Fastify from 'fastify';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  AppError,
  IdFactory,
  PLATFORM_TENANT_ID,
  type FileId,
  type TenantContext,
} from '@lingshu/shared';
import type { FileService } from '@lingshu/core-domains/file';
import type { AuthGuards } from '../../plugins/auth-guard.js';
import { registerErrorAndTraceHooks } from '../../plugins/error-handler.js';
import { registerAdminFileRoutes } from './admin-file.routes.js';

describe('管理端受控文件直传路由 /api/v1/admin/files/*（CHG-03）', () => {
  const presignUpload = vi.fn<FileService['presignUpload']>();
  const confirmUpload = vi.fn<FileService['confirmUpload']>();

  const mockFileService: FileService = {
    presignUpload,
    confirmUpload,
    getDownloadUrl: vi.fn(),
    ingestServerStream: vi.fn(),
    validateChatAttachmentForScene: vi.fn(),
    promoteChatAttachmentToScene: vi.fn(),
  };

  let allowAdmin = true;

  const mockGuards = {
    requireAdminAuth: () => async (req: { tenantContext?: TenantContext }) => {
      if (!allowAdmin) {
        throw AppError.forbidden('需要平台知识库管理权限');
      }
      req.tenantContext = {
        tenantId: IdFactory.tenant(),
        userId: IdFactory.user(),
        role: 'platform_admin',
        traceId: IdFactory.trace(),
      };
    },
  } as unknown as AuthGuards;

  const app = Fastify({ logger: false });

  beforeAll(async () => {
    registerErrorAndTraceHooks(app);
    await app.register(
      async (instance) => {
        registerAdminFileRoutes(instance, { fileService: mockFileService, guards: mockGuards });
      },
      { prefix: '/api/v1/admin' },
    );
    await app.ready();
  });

  beforeEach(() => {
    allowAdmin = true;
    presignUpload.mockReset();
    confirmUpload.mockReset();
  });

  afterAll(async () => {
    await app.close();
  });

  it('platform_admin 上传 kb/document 与 kb/image 成功，并强制绑定 PLATFORM_TENANT_ID', async () => {
    const fileId = IdFactory.file();
    presignUpload.mockResolvedValue({
      fileId,
      status: 'PENDING',
      uploadUrl: 'https://cos.mock/upload',
      method: 'PUT',
      headers: { 'Content-Type': 'application/pdf' },
      expiresAt: new Date(Date.now() + 900_000).toISOString(),
    });

    for (const scene of [
      { bizScene: 'document', fileName: 'industry.pdf', mimeType: 'application/pdf' },
      { bizScene: 'image', fileName: 'poster.png', mimeType: 'image/png' },
    ]) {
      const res = await app.inject({
        method: 'POST',
        url: '/api/v1/admin/files/presign',
        payload: {
          bizDomain: 'kb',
          bizScene: scene.bizScene,
          fileName: scene.fileName,
          mimeType: scene.mimeType,
          declaredSizeBytes: 4096,
          idempotencyKey: `idem_admin_${scene.bizScene}`,
        },
      });
      expect(res.statusCode).toBe(200);
      const body = res.json();
      expect(body.ok).toBe(true);
      expect(body.data.fileId).toBe(fileId);
    }

    expect(presignUpload).toHaveBeenCalledTimes(2);
    for (const call of presignUpload.mock.calls) {
      expect(call[0].tenantId).toBe(PLATFORM_TENANT_ID);
      expect(call[0].role).toBe('platform_admin');
    }
  });

  it('非白名单场景（kyb/license、kb/extracted_asset）返回 403 AUTH_FORBIDDEN 且不调用 fileService', async () => {
    for (const invalid of [
      { bizDomain: 'kyb', bizScene: 'license' },
      { bizDomain: 'kb', bizScene: 'extracted_asset' },
    ]) {
      const res = await app.inject({
        method: 'POST',
        url: '/api/v1/admin/files/presign',
        payload: {
          bizDomain: invalid.bizDomain,
          bizScene: invalid.bizScene,
          fileName: 'blocked.png',
          mimeType: 'image/png',
          declaredSizeBytes: 1024,
          idempotencyKey: `idem_invalid_${invalid.bizScene}`,
        },
      });
      expect(res.statusCode).toBe(403);
      expect(res.json().error.code).toBe('AUTH_FORBIDDEN');
    }
    expect(presignUpload).not.toHaveBeenCalled();
  });

  it('confirm 路由强制使用 PLATFORM_TENANT_ID 确认上传，无 admin.kb.manage 权限返回 403', async () => {
    const fileId: FileId = IdFactory.file();
    confirmUpload.mockResolvedValue({
      fileId,
      status: 'CONFIRMED',
      actualSizeBytes: 4096,
      actualMimeType: 'application/pdf',
      confirmedAt: new Date().toISOString(),
    });

    const okRes = await app.inject({
      method: 'POST',
      url: `/api/v1/admin/files/${fileId}/confirm`,
    });
    expect(okRes.statusCode).toBe(200);
    expect(okRes.json().data.status).toBe('CONFIRMED');
    expect(confirmUpload).toHaveBeenCalledWith(
      expect.objectContaining({ tenantId: PLATFORM_TENANT_ID, role: 'platform_admin' }),
      fileId,
    );

    allowAdmin = false;
    const deniedRes = await app.inject({
      method: 'POST',
      url: `/api/v1/admin/files/${fileId}/confirm`,
    });
    expect(deniedRes.statusCode).toBe(403);
    expect(deniedRes.json().error.code).toBe('AUTH_FORBIDDEN');
  });
});
