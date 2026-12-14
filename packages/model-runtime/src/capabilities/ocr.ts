import { AppError, type OcrModelConfig, type TenantContext } from '@lingshu/shared';
import type { OcrParseRequest, OcrParseResult, OcrParseSource } from '../types.js';
import type { PipelineDeps } from '../core/runtime-pipeline.js';
import { executeModalityWithGovernance } from '../core/modality-pipeline.js';
import type { OcrProviderDriver } from '../protocols/ocr-driver.js';

const DEFAULT_OCR_MIME_TYPES = ['image/jpeg', 'image/png', 'image/webp', 'application/pdf'];

/** 978 OCR 纯模型执行原语：ocr.parse（租户隔离 COS 解析 + MIME/页数校验 + 零 Base64 观测） */
export function createOcrCapability(deps: PipelineDeps, driver: OcrProviderDriver) {
  return {
    async parse(ctx: TenantContext, req: OcrParseRequest): Promise<OcrParseResult> {
      let resolvedSource: OcrParseSource = req.source;

      if (req.source.cosFileId) {
        if (!deps.fileResolver) {
          throw AppError.of({
            code: 'SYS_INTERNAL_ERROR',
            httpStatus: 500,
            message: '模型执行底座未注入租户文件解析适配器（ModelFileResolverPort）',
          });
        }
        const resolved = await deps.fileResolver.resolveFileForInference(ctx, req.source.cosFileId);
        resolvedSource = {
          cosFileId: req.source.cosFileId,
          signedUrl: resolved.signedUrl,
          mimeType: resolved.mimeType || req.source.mimeType,
          fileName: resolved.fileName ?? req.source.fileName,
        };
      }

      if (!resolvedSource.signedUrl && !resolvedSource.buffer) {
        throw AppError.validation({ source: ['必须提供 cosFileId、signedUrl 或 buffer 之一'] });
      }

      const normalizedMime = resolvedSource.mimeType.trim().toLowerCase();
      const outputFormat = req.outputFormat ?? 'markdown';
      const estimatedPages = Math.max(
        1,
        req.estimatedPages ??
          (req.pageRange ? Math.max(1, req.pageRange.end - req.pageRange.start + 1) : 1),
      );

      const res = await executeModalityWithGovernance(deps, {
        ctx,
        target: req.target,
        idempotencyKey: req.idempotencyKey,
        requiredCapability: 'ocr',
        capabilityFamily: 'ocr.parse',
        billingContext: req.billingContext,
        agentTrace: req.agentTrace,
        // NFR-03：观测请求摘要严禁包含任何原图/PDF Base64
        redactedRequestSummary: {
          cosFileId: resolvedSource.cosFileId ?? null,
          fileName: resolvedSource.fileName ?? null,
          mimeType: normalizedMime,
          hasBuffer: Boolean(resolvedSource.buffer),
          bufferBytes: resolvedSource.buffer?.byteLength ?? null,
          outputFormat,
          pageRange: req.pageRange ?? null,
          estimatedPages,
        },
        estimateForMode: (meterMode) => ({
          usage:
            meterMode === 'FLAT_UNIT'
              ? { mode: 'FLAT_UNIT', quantity: estimatedPages }
              : {
                  mode: 'LLM_TOKEN',
                  inputUncachedTokens: estimatedPages * 1500,
                  inputCachedTokens: 0,
                  cacheWriteTokens: 0,
                  outputTokens: estimatedPages * 1000,
                },
          rateLimitEstimatedTokens: estimatedPages * 2000,
        }),
        signal: req.signal,
        executeAttempt: async (candidate, attemptSignal) => {
          const cfg = candidate.configJson as Partial<OcrModelConfig> | undefined;
          const allowedMimes = (cfg?.supportedMimeTypes ?? DEFAULT_OCR_MIME_TYPES).map((m) => m.toLowerCase());
          if (!allowedMimes.includes(normalizedMime)) {
            throw AppError.of({
              code: 'MODEL_UNSUPPORTED_MEDIA_TYPE',
              httpStatus: 422,
              message: `模型 ${candidate.modelKey} 不支持解析 ${normalizedMime} 格式文件`,
            });
          }

          const maxPages = cfg?.maxPagesPerCall ?? 20;
          if (estimatedPages > maxPages) {
            throw AppError.of({
              code: 'MODEL_BATCH_LIMIT_EXCEEDED',
              httpStatus: 422,
              message: `请求解析页数（${estimatedPages}）超过模型 ${candidate.modelKey} 单次上限（${maxPages} 页）`,
            });
          }

          const out = await driver.parse({
            provider: candidate.provider,
            providerModelId: candidate.providerModelId,
            configJson: candidate.configJson,
            source: { ...resolvedSource, mimeType: normalizedMime },
            outputFormat,
            pageRange: req.pageRange,
            signal: attemptSignal,
          });

          return {
            data: {
              markdown: out.markdown,
              pages: out.pages,
              pageCount: out.pageCount,
              engineType: out.engineType,
            },
            tokenUsage: out.tokenUsage,
            flatUnits: Math.max(1, out.pageCount),
            responseSummary: {
              engineType: out.engineType,
              pageCount: out.pageCount,
              markdownChars: out.markdown.length,
              markdownPreview: out.markdown.slice(0, 300),
            },
          };
        },
      });

      return {
        markdown: res.data.markdown,
        pages: res.data.pages,
        pageCount: res.data.pageCount,
        engineType: res.data.engineType,
        meta: res.meta,
        billingSummary: res.billingSummary,
      };
    },
  };
}
