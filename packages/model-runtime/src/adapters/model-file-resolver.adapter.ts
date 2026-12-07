import type { FileId, TenantId } from '@lingshu/shared';
import type { ModelFileResolverPort } from '../types.js';

const DEFAULT_INFERENCE_URL_TTL_SECONDS = 300;

export interface NarrowFileQueryPort {
  getConfirmedFile(
    tenantId: TenantId,
    fileId: FileId,
  ): Promise<{ readonly mimeType: string; readonly sizeBytes: number; readonly originalFileName: string }>;
  getSignedReadUrl(
    tenantId: TenantId,
    fileId: FileId,
    ttlSeconds?: number,
  ): Promise<{ readonly url: string }>;
}

/** 共享 ModelFileResolverPort 薄适配器（apps/api 与 apps/job-worker 共同复用） */
export function createModelFileResolverAdapter(deps: {
  readonly fileQueryPort: NarrowFileQueryPort;
}): ModelFileResolverPort {
  return {
    async resolveFileForInference(ctx, fileId) {
      const info = await deps.fileQueryPort.getConfirmedFile(ctx.tenantId, fileId);
      const signed = await deps.fileQueryPort.getSignedReadUrl(
        ctx.tenantId,
        fileId,
        DEFAULT_INFERENCE_URL_TTL_SECONDS,
      );
      return {
        signedUrl: signed.url,
        mimeType: info.mimeType,
        sizeBytes: info.sizeBytes,
        fileName: info.originalFileName,
      };
    },
  };
}
