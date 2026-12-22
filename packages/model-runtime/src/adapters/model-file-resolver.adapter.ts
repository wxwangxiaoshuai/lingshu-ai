import type { FileId, TenantId, TenantContext } from '@lingshu/shared';
import type { ModelFileResolverPort } from '../types.js';

const DEFAULT_INFERENCE_URL_TTL_SECONDS = 300;

export interface AllowedModelFileScene {
  readonly bizDomain: string;
  readonly bizScene?: string;
}

/** 模型推理允许读取的文件场景白名单（拒绝 KYB、合规资质、知识库原件、工具溢出等敏感场景借道外发） */
export const DEFAULT_MODEL_INFERENCE_SCENES: readonly AllowedModelFileScene[] = [
  { bizDomain: 'agent', bizScene: 'chat_attachment' },
  { bizDomain: 'model_runtime', bizScene: 'generated_media' },
  { bizDomain: 'model_runtime', bizScene: 'generated_audio' },
] as const;

export interface NarrowFileQueryPort {
  getConfirmedFile(
    tenantId: TenantId,
    fileId: FileId,
    expected?: { readonly actor: TenantContext; readonly allowedScenes?: readonly AllowedModelFileScene[] },
  ): Promise<{ readonly mimeType: string; readonly sizeBytes: number; readonly originalFileName: string }>;
  getSignedReadUrl(
    tenantId: TenantId,
    fileId: FileId,
    ttlSeconds?: number,
    actor?: TenantContext,
    allowedScenes?: readonly AllowedModelFileScene[],
  ): Promise<{ readonly url: string }>;
}

/** 共享 ModelFileResolverPort 薄适配器（apps/api 与 apps/job-worker 共同复用） */
export function createModelFileResolverAdapter(deps: {
  readonly fileQueryPort: NarrowFileQueryPort;
  readonly allowedScenes?: readonly AllowedModelFileScene[];
}): ModelFileResolverPort {
  const allowedScenes = deps.allowedScenes ?? DEFAULT_MODEL_INFERENCE_SCENES;
  return {
    async resolveFileForInference(ctx, fileId) {
      const info = await deps.fileQueryPort.getConfirmedFile(ctx.tenantId, fileId, { actor: ctx, allowedScenes });
      const signed = await deps.fileQueryPort.getSignedReadUrl(
        ctx.tenantId,
        fileId,
        DEFAULT_INFERENCE_URL_TTL_SECONDS,
        ctx,
        allowedScenes,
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
