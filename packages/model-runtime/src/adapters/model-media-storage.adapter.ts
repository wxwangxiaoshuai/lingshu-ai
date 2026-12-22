import type { Readable } from 'node:stream';
import type { FileId, TenantContext, TenantId } from '@lingshu/shared';
import type { ModelMediaStoragePort } from '../types.js';

export interface NarrowFileIngestService {
  ingestServerStream(
    ctx: TenantContext,
    input: {
      readonly bizDomain: string;
      readonly bizScene: string;
      readonly fileName: string;
      readonly mimeType: string;
      readonly stream: Readable;
      readonly contentLength?: number;
      readonly maxSizeBytes?: number;
      readonly idempotencyKey: string;
    },
  ): Promise<{ readonly fileId: FileId; readonly sizeBytes: number; readonly mimeType: string }>;
}

export interface NarrowFileQuarantineQueryPort {
  markFileDeleted(tenantId: TenantId, fileId: FileId): Promise<unknown>;
  getSignedReadUrl(tenantId: TenantId, fileId: FileId, ttlSeconds?: number,actor?:TenantContext): Promise<{ readonly url: string }>;
}

/** 共享 ModelMediaStoragePort 薄适配器：对接 993 流式转存与复检隔离（markFileDeleted） */
export function createModelMediaStorageAdapter(deps: {
  readonly fileService: NarrowFileIngestService;
  readonly fileQueryPort: NarrowFileQuarantineQueryPort;
}): ModelMediaStoragePort {
  return {
    async transferFromStream(ctx, input) {
      return deps.fileService.ingestServerStream(ctx, {
        bizDomain: 'model_runtime',
        bizScene: input.bizScene,
        fileName: input.fileName,
        mimeType: input.mimeType,
        stream: input.stream,
        contentLength: input.contentLength,
        maxSizeBytes: input.maxSizeBytes,
        idempotencyKey: input.idempotencyKey,
      });
    },

    async quarantineFile(tenantId, fileId) {
      await deps.fileQueryPort.markFileDeleted(tenantId, fileId);
    },

    async getSignedReadUrl(tenantId, fileId, ttlSeconds = 300,actor) {
      return deps.fileQueryPort.getSignedReadUrl(tenantId, fileId, ttlSeconds,actor);
    },
  };
}
