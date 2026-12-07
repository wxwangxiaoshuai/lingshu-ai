import { AppError, type EmbeddingModelConfig, type TenantContext } from '@lingshu/shared';
import type {
  EmbeddingEmbedBatchRequest,
  EmbeddingEmbedBatchResult,
  EmbeddingEmbedRequest,
  EmbeddingEmbedResult,
  ResolvedModelCandidate,
} from '../types.js';
import type { NormalizedTokenUsage } from '../domain/token-normalizer.js';
import type { PipelineDeps } from '../core/runtime-pipeline.js';
import { executeModalityWithGovernance } from '../core/modality-pipeline.js';
import type { EmbeddingProtocolDriver } from '../protocols/embedding-driver.js';

/** L2 单位向量归一化 */
export function l2Normalize(vec: readonly number[]): number[] {
  let sumSq = 0;
  for (let i = 0; i < vec.length; i++) sumSq += vec[i]! * vec[i]!;
  if (sumSq === 0) return [...vec];
  const norm = Math.sqrt(sumSq);
  return vec.map((v) => v / norm);
}

/** 计算两个同维度向量的余弦相似度（-1..1） */
export function cosineSimilarity(a: readonly number[], b: readonly number[]): number {
  if (a.length === 0 || a.length !== b.length) return 0;
  let dot = 0;
  let normA = 0;
  let normB = 0;
  for (let i = 0; i < a.length; i++) {
    const va = a[i]!;
    const vb = b[i]!;
    dot += va * vb;
    normA += va * va;
    normB += vb * vb;
  }
  if (normA === 0 || normB === 0) return 0;
  return dot / (Math.sqrt(normA) * Math.sqrt(normB));
}

/** 受控并发（默认 <= 3）分批执行，途中 Abort 或任一 worker 出错立即早停并上报已完成批次累计 Token */
export async function executeEmbeddingBatches(input: {
  readonly driver: EmbeddingProtocolDriver;
  readonly candidate: ResolvedModelCandidate;
  readonly texts: readonly string[];
  readonly expectedDimensions: number;
  readonly normalizeL2: boolean;
  readonly signal: AbortSignal;
  readonly onBatchDone: (accUsage: NormalizedTokenUsage, completedItems: number) => void;
}): Promise<{ readonly vectors: number[][]; readonly usage: NormalizedTokenUsage; readonly batchCount: number }> {
  const cfg = input.candidate.configJson as Partial<EmbeddingModelConfig> | undefined;
  const maxBatchSize = Math.max(1, cfg?.maxBatchSize ?? 32);
  const maxConcurrency = 3;
  const chunks: Array<{ readonly offset: number; readonly items: readonly string[] }> = [];
  for (let i = 0; i < input.texts.length; i += maxBatchSize) {
    chunks.push({ offset: i, items: input.texts.slice(i, i + maxBatchSize) });
  }

  const orderedVectors: number[][] = new Array(input.texts.length);
  let totalInputTokens = 0;
  let completedItems = 0;
  let nextChunkIdx = 0;
  let firstError: unknown = null;
  const localAc = new AbortController();
  const batchSignal = AbortSignal.any([input.signal, localAc.signal]);

  async function worker(): Promise<void> {
    while (nextChunkIdx < chunks.length) {
      if (firstError || batchSignal.aborted) return;
      const chunk = chunks[nextChunkIdx++]!;
      try {
        const res = await input.driver.embedMany({
          provider: input.candidate.provider,
          providerModelId: input.candidate.providerModelId,
          texts: chunk.items,
          dimensions: input.expectedDimensions,
          signal: batchSignal,
        });

        if (res.vectors.length !== chunk.items.length) {
          throw AppError.of({
            code: 'MODEL_EMBEDDING_DIMENSION_MISMATCH',
            httpStatus: 502,
            message: `上游返回向量条数（${res.vectors.length}）与请求批次条数（${chunk.items.length}）不一致`,
          });
        }

        for (let j = 0; j < res.vectors.length; j++) {
          const vec = res.vectors[j]!;
          if (vec.length !== input.expectedDimensions) {
            throw AppError.of({
              code: 'MODEL_EMBEDDING_DIMENSION_MISMATCH',
              httpStatus: 502,
              message: `模型 ${input.candidate.modelKey} 返回 ${vec.length} 维向量，与目标维度 ${input.expectedDimensions} 不符`,
            });
          }
          orderedVectors[chunk.offset + j] = input.normalizeL2 ? l2Normalize(vec) : [...vec];
        }

        totalInputTokens += res.inputTokens;
        completedItems += chunk.items.length;
        input.onBatchDone(
          {
            inputUncachedTokens: totalInputTokens,
            inputCachedTokens: 0,
            cacheWriteTokens: 0,
            outputTokens: 0,
            reasoningTokens: 0,
          },
          completedItems,
        );
      } catch (err) {
        if (!firstError) {
          firstError = err;
          localAc.abort(err);
        }
        return;
      }
    }
  }

  const workerCount = Math.min(maxConcurrency, chunks.length);
  await Promise.allSettled(Array.from({ length: workerCount }, () => worker()));
  if (firstError) throw firstError;
  if (input.signal.aborted) {
    throw AppError.of({ code: 'MODEL_ABORTED', httpStatus: 499, message: '向量化批次已中止' });
  }

  return {
    vectors: orderedVectors,
    usage: {
      inputUncachedTokens: totalInputTokens,
      inputCachedTokens: 0,
      cacheWriteTokens: 0,
      outputTokens: 0,
      reasoningTokens: 0,
    },
    batchCount: chunks.length,
  };
}

/** 978 Embedding 原语：embedding.embed / embedding.embedBatch */
export function createEmbeddingCapability(deps: PipelineDeps, driver: EmbeddingProtocolDriver) {
  async function runBatch(
    ctx: TenantContext,
    req: EmbeddingEmbedBatchRequest,
    capabilityFamily: 'embedding.embed' | 'embedding.embedBatch',
  ): Promise<EmbeddingEmbedBatchResult> {
    if (!Array.isArray(req.texts) || req.texts.length === 0) {
      throw AppError.validation({ texts: ['待向量化文本列表不能为空'] });
    }
    const normalizeL2 = req.normalizeL2 ?? true;
    const totalChars = req.texts.reduce((acc, t) => acc + t.length, 0);
    // BR-10：按字符保守估算输入 Token
    const estInputTokens = Math.max(16, Math.ceil(totalChars * 1.2));

    const res = await executeModalityWithGovernance(deps, {
      ctx,
      target: req.target,
      idempotencyKey: req.idempotencyKey,
      requiredCapability: 'embedding',
      capabilityFamily,
      billingContext: req.billingContext,
      expectedEmbeddingDimensions: req.dimensions,
      redactedRequestSummary: {
        count: req.texts.length,
        totalChars,
        dimensions: req.dimensions,
        preview: req.texts[0]?.slice(0, 120) ?? '',
      },
      estimateForMode: (meterMode) => ({
        usage:
          meterMode === 'FLAT_UNIT'
            ? { mode: 'FLAT_UNIT', quantity: req.texts.length }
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
      executeAttempt: async (candidate, attemptSignal, reportPartialUsage, resolvedDimensions) => {
        const cfg = candidate.configJson as Partial<EmbeddingModelConfig> | undefined;
        const targetDimensions = resolvedDimensions ?? req.dimensions ?? cfg?.defaultDimensions ?? 1024;
        const batchOut = await executeEmbeddingBatches({
          driver,
          candidate,
          texts: req.texts,
          expectedDimensions: targetDimensions,
          normalizeL2,
          signal: attemptSignal,
          onBatchDone: (accUsage, completedItems) => {
            reportPartialUsage({ tokenUsage: accUsage, flatUnits: completedItems });
          },
        });
        return {
          data: {
            vectors: batchOut.vectors,
            dimensions: targetDimensions,
            batchCount: batchOut.batchCount,
          },
          tokenUsage: batchOut.usage,
          flatUnits: req.texts.length,
          responseSummary: {
            dimensions: targetDimensions,
            vectorCount: batchOut.vectors.length,
            batchCount: batchOut.batchCount,
          },
        };
      },
    });

    return {
      vectors: res.data.vectors,
      dimensions: res.data.dimensions,
      batchCount: res.data.batchCount,
      meta: res.meta,
      billingSummary: res.billingSummary,
    };
  }

  return {
    async embed(ctx: TenantContext, req: EmbeddingEmbedRequest): Promise<EmbeddingEmbedResult> {
      const batch = await runBatch(
        ctx,
        {
          target: req.target,
          idempotencyKey: req.idempotencyKey,
          texts: [req.text],
          dimensions: req.dimensions,
          normalizeL2: req.normalizeL2,
          billingContext: req.billingContext,
          signal: req.signal,
        },
        'embedding.embed',
      );
      return {
        vector: batch.vectors[0]!,
        dimensions: batch.dimensions,
        meta: batch.meta,
        billingSummary: batch.billingSummary,
      };
    },

    async embedBatch(ctx: TenantContext, req: EmbeddingEmbedBatchRequest): Promise<EmbeddingEmbedBatchResult> {
      return runBatch(ctx, req, 'embedding.embedBatch');
    },
  };
}
