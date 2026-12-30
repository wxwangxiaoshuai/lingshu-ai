import { Readable } from 'node:stream';
import { AppError, type FileId, type Logger, type TenantContext, type TenantId } from '@lingshu/shared';
import type { FileQueryPort, FileStore } from '../file/index.js';
import type { StorageProviderRegistry } from '../infra/storage/storage-provider.port.js';
import type { LegalFileStoragePort, LegalLlmJsonResult, LegalLlmPort, LegalOfficialKbFallbackPort } from './ports.js';

const NON_DEGRADABLE_APP_ERROR_CODES = new Set<string>([
  'BILLING_INSUFFICIENT_CREDITS',
  'CREDIT_ACCOUNT_FROZEN',
  'PLAN_QUOTA_EXCEEDED',
  'COMPLIANCE_BLOCKED',
]);

/** 905/903 合同原件读取、导出产物 COS 上传签名与物理销毁适配器 */
export function createLegalFileStorageAdapter(deps: {
  readonly fileQueryPort: FileQueryPort;
  readonly fileStore: FileStore;
  readonly storageRegistry: StorageProviderRegistry;
  readonly logger: Logger;
}): LegalFileStoragePort {
  return {
    async downloadFileBuffer(tenantId: TenantId, fileId: FileId) {
      const res = await deps.fileQueryPort.getObjectBuffer(tenantId, fileId);
      return {
        buffer: res.buffer,
        fileName: res.originalFileName,
        mimeType: res.mimeType,
      };
    },

    async uploadTempExportAndSign(input) {
      const safeName = input.fileName.replace(/[^a-zA-Z0-9._\-\u4e00-\u9fa5]/g, '_').slice(0, 120);
      const objectKey = `tenants/${input.tenantId}/legal-exports/${Date.now()}-${safeName}`;
      const provider = deps.storageRegistry.getDefault();
      await provider.putObjectStream({
        objectKey,
        contentType: input.mimeType,
        contentLength: input.buffer.byteLength,
        body: Readable.from(input.buffer),
      });
      const expiresInSeconds = 1800;
      const signed = await provider.presignDownload({ objectKey, expiresInSeconds });
      return {
        downloadUrl: signed.downloadUrl,
        expiresInSeconds,
      };
    },

    async purgeFiles(tenantId: TenantId, fileIds: readonly FileId[]) {
      for (const fileId of fileIds) {
        try {
          const row = await deps.fileStore.runInTenantTx(tenantId, (tx) =>
            deps.fileStore.findById(tx, tenantId, fileId),
          );
          if (row?.objectKey) {
            const provider = row.providerCode
              ? deps.storageRegistry.get(row.providerCode)
              : deps.storageRegistry.getDefault();
            await provider.deleteObject(row.objectKey);
          }
          await deps.fileQueryPort.markFileDeleted(tenantId, fileId).catch(() => undefined);
        } catch (err) {
          deps.logger.warn({ err, tenantId, fileId }, '法务原件 COS 物理销毁单文件失败，继续处理剩余文件');
        }
      }
    },
  };
}

/** 905/903 可插拔法务 LLM 结构化 JSON 推理适配器（计费/风控错误显式透传，仅网络/超时/解析失败降级返回 null） */
export function createLegalLlmAdapter(deps: {
  readonly modelRuntime: {
    readonly chat: {
      invoke(
        ctx: TenantContext,
        req: {
          readonly target: { readonly mode: 'profile'; readonly profileKey: string };
          readonly idempotencyKey: string;
          readonly temperature?: number;
          readonly messages: ReadonlyArray<{ readonly role: 'system' | 'user'; readonly content: string }>;
        },
      ): Promise<{
        readonly text?: string;
        readonly data?: { readonly text?: string };
        readonly meta?: { readonly chargedPoints?: number };
      }>;
    };
  };
  readonly logger: Logger;
  readonly profileKey?: string;
}): LegalLlmPort {
  const defaultProfileKey = deps.profileKey ?? 'chat.fast';

  async function invokeWithUsage<T>(input: {
    readonly ctx: TenantContext;
    readonly systemPrompt: string;
    readonly userPrompt: string;
    readonly temperature?: number;
    readonly modelProfileKey?: string;
  }): Promise<LegalLlmJsonResult<T> | null> {
    try {
      const res = await deps.modelRuntime.chat.invoke(input.ctx, {
        target: { mode: 'profile', profileKey: input.modelProfileKey ?? defaultProfileKey },
        idempotencyKey: `legal_llm:${input.ctx.traceId}:${Date.now()}`,
        temperature: input.temperature ?? 0.2,
        messages: [
          { role: 'system', content: input.systemPrompt },
          { role: 'user', content: input.userPrompt },
        ],
      });
      const raw = (res.data?.text ?? res.text ?? '').trim();
      if (!raw) return null;
      const fenced = raw.match(/```(?:json)?\s*([\s\S]*?)```/i);
      const jsonText = (fenced ? fenced[1] : raw)?.trim() ?? '';
      return {
        data: JSON.parse(jsonText) as T,
        chargedPoints: Number(res.meta?.chargedPoints ?? 0),
      };
    } catch (err) {
      if (err instanceof AppError && NON_DEGRADABLE_APP_ERROR_CODES.has(err.code)) {
        throw err;
      }
      deps.logger.warn({ err, traceId: input.ctx.traceId }, '法务 LLM 结构化推理降级为确定性规则引擎');
      return null;
    }
  }

  return {
    async generateJson<T>(input: {
      readonly ctx: TenantContext;
      readonly systemPrompt: string;
      readonly userPrompt: string;
      readonly temperature?: number;
      readonly modelProfileKey?: string;
    }): Promise<T | null> {
      const res = await invokeWithUsage<T>(input);
      return res ? res.data : null;
    },
    generateJsonWithUsage: invokeWithUsage,
  };
}

/** 905 北大法宝不可用时降级检索 906 官方合规知识库适配器 */
export function createLegalOfficialKbFallbackAdapter(deps: {
  readonly search: (input: {
    readonly tenantId: TenantId;
    readonly query: string;
    readonly topK: number;
  }) => Promise<Array<{ readonly title: string; readonly content: string }>>;
  readonly logger: Logger;
}): LegalOfficialKbFallbackPort {
  return {
    async searchComplianceRedlines(input) {
      try {
        return await deps.search({
          tenantId: input.tenantId,
          query: input.query,
          topK: input.limit ?? 3,
        });
      } catch (err) {
        deps.logger.warn({ err, tenantId: input.tenantId }, '906 官方合规知识库降级检索失败，返回空结果');
        return [];
      }
    },
  };
}
