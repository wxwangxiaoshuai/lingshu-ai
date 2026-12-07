import { AppError, type RerankModelConfig, type TenantContext } from '@lingshu/shared';
import type { RerankRequest, RerankResult, RerankResultItem } from '../types.js';
import type { PipelineDeps } from '../core/runtime-pipeline.js';
import { executeModalityWithGovernance } from '../core/modality-pipeline.js';
import type { RerankProtocolDriver } from '../protocols/rerank-driver.js';

function clampRelevanceScore(raw: number): number {
  if (!Number.isFinite(raw)) return 0;
  return Math.max(0, Math.min(1, raw));
}

/** 978 Rerank 原语：rerank.rerank */
export function createRerankCapability(deps: PipelineDeps, driver: RerankProtocolDriver) {
  return {
    async rerank(ctx: TenantContext, req: RerankRequest): Promise<RerankResult> {
      if (!req.query.trim()) {
        throw AppError.validation({ query: ['查询文本不能为空'] });
      }
      if (!Array.isArray(req.documents) || req.documents.length === 0) {
        throw AppError.validation({ documents: ['候选文档列表不能为空'] });
      }

      const totalChars = req.query.length + req.documents.reduce((acc, d) => acc + d.length, 0);
      const estInputTokens = Math.max(16, Math.ceil(totalChars / 2));

      const res = await executeModalityWithGovernance(deps, {
        ctx,
        target: req.target,
        idempotencyKey: req.idempotencyKey,
        requiredCapability: 'rerank',
        capabilityFamily: 'rerank.rerank',
        billingContext: req.billingContext,
        redactedRequestSummary: {
          query: req.query.slice(0, 200),
          documentCount: req.documents.length,
          topN: req.topN,
        },
        estimateForMode: (meterMode) => ({
          usage:
            meterMode === 'FLAT_UNIT'
              ? { mode: 'FLAT_UNIT', quantity: 1 }
              : {
                  mode: 'LLM_TOKEN',
                  inputUncachedTokens: estInputTokens,
                  inputCachedTokens: 0,
                  cacheWriteTokens: 0,
                  outputTokens: 0,
                },
          rateLimitEstimatedTokens: estInputTokens,
        }),
        signal: req.signal,
        executeAttempt: async (candidate, attemptSignal) => {
          const cfg = candidate.configJson as Partial<RerankModelConfig> | undefined;
          const maxDocs = cfg?.maxDocumentsPerCall ?? 100;
          if (req.documents.length > maxDocs) {
            throw AppError.of({
              code: 'MODEL_BATCH_LIMIT_EXCEEDED',
              httpStatus: 422,
              message: `候选文档数（${req.documents.length}）超过模型 ${candidate.modelKey} 单次上限（${maxDocs}）`,
            });
          }

          const out = await driver.rerank({
            provider: candidate.provider,
            providerModelId: candidate.providerModelId,
            query: req.query,
            documents: req.documents,
            topN: req.topN,
            returnDocuments: req.returnDocuments,
            signal: attemptSignal,
          });

          const normalized: RerankResultItem[] = out.results
            .filter((item) => item.index >= 0 && item.index < req.documents.length)
            .map((item) => {
              const score = clampRelevanceScore(item.relevanceScore);
              return {
                index: item.index,
                relevanceScore: score,
                relevanceBps: Math.round(score * 10_000),
                ...(req.returnDocuments ? { document: item.document ?? req.documents[item.index] } : {}),
              };
            })
            .sort((a, b) => b.relevanceScore - a.relevanceScore);

          const finalResults = req.topN !== undefined ? normalized.slice(0, Math.max(1, req.topN)) : normalized;
          return {
            data: finalResults,
            tokenUsage: {
              inputUncachedTokens: out.inputTokens,
              inputCachedTokens: 0,
              cacheWriteTokens: 0,
              outputTokens: 0,
              reasoningTokens: 0,
            },
            flatUnits: 1,
            responseSummary: {
              returnedCount: finalResults.length,
              topScoreBps: finalResults[0]?.relevanceBps ?? 0,
            },
          };
        },
      });

      return {
        results: res.data,
        meta: res.meta,
        billingSummary: res.billingSummary,
      };
    },
  };
}
