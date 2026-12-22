import { describe, expect, it, vi } from 'vitest';
import { IdFactory, type FileId, type TenantContext } from '@lingshu/shared';
import { resolveDeferredImageRefs } from './async-job-engine.js';

const liveCtx: TenantContext = {
  tenantId: IdFactory.tenant(),
  userId: IdFactory.user(),
  traceId: IdFactory.trace(),
  role: 'tenant_owner',
};

describe('resolveDeferredImageRefs (P1-3 imageUrl & cosFileId)', () => {
  it('resolves external imageUrl, legacy signedUrl, and cosFileId references', async () => {
    const fileId = IdFactory.file();
    const resolveFileForInference = vi.fn(async (_ctx: TenantContext, id: FileId) => ({
      fileId: id,
      signedUrl: `https://cos.internal/signed/${id}`,
      mimeType: 'image/png',
      sizeBytes: 1024,
    }));

    const res = await resolveDeferredImageRefs(
      {
        referenceImages: [
          { imageUrl: 'https://cdn.example.com/ref-1.png' },
          { signedUrl: 'https://cdn.example.com/legacy-ref-2.png' },
          { cosFileId: fileId },
        ],
        maskImage: { imageUrl: 'https://cdn.example.com/mask.png' },
      },
      liveCtx,
      { resolveFileForInference },
    );

    expect(res.referenceImageUrls).toEqual([
      'https://cdn.example.com/ref-1.png',
      'https://cdn.example.com/legacy-ref-2.png',
      `https://cos.internal/signed/${fileId}`,
    ]);
    expect(res.maskImageUrl).toBe('https://cdn.example.com/mask.png');
    expect(resolveFileForInference).toHaveBeenCalledTimes(1);
    expect(resolveFileForInference).toHaveBeenCalledWith(liveCtx, fileId);
  });

  it('throws 422 validation error when a reference has neither cosFileId nor URL', async () => {
    await expect(
      resolveDeferredImageRefs({ referenceImages: [{}] }, liveCtx, undefined),
    ).rejects.toMatchObject({ httpStatus: 422 });
  });
});
