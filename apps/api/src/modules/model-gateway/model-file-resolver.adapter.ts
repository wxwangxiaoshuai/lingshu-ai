import type { FileQueryPort } from '@lingshu/core-domains/file';
import type { ModelFileResolverPort } from '@lingshu/model-runtime';

const DEFAULT_INFERENCE_URL_TTL_SECONDS = 300;

/**
 * 978 × 993 租户隔离文件解析适配器：
 * 强制以 ctx.tenantId 显式过滤查询 storage_files，杜绝跨租户 cosFileId 越权访问（IDOR），
 * 并签发短时只读下载 URL 供 ocr.parse / moderation.check 消费。
 */
export function createModelFileResolverAdapter(deps: {
  readonly fileQueryPort: FileQueryPort;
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
