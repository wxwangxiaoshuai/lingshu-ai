import { AppError, findBuiltInGuardrailService, ModerationModelConfigSchema, type TenantContext } from '@lingshu/shared';
import type { ModerationCheckRequest, ModerationCheckResult } from '../types.js';
import type { PipelineDeps } from '../core/runtime-pipeline.js';
import { executeModalityWithGovernance } from '../core/modality-pipeline.js';
import { ZERO_TOKEN_USAGE } from '../domain/token-normalizer.js';
import {
  decideModerationOutcome,
  MODERATION_DEFAULT_THRESHOLDS,
  type ModerationProtocolDriver,
  type ResolvedModerationItem,
} from '../protocols/moderation-driver.js';

/** 978 Moderation 原语：moderation.check（多模态底线内容安全，全通道不可用时 Fail-Close） */
export function createModerationCapability(deps: PipelineDeps, driver: ModerationProtocolDriver) {
  return {
    async check(ctx: TenantContext, req: ModerationCheckRequest): Promise<ModerationCheckResult> {
      if (!Array.isArray(req.items) || req.items.length === 0) {
        throw AppError.validation({ items: ['待审核内容项不能为空'] });
      }

      const resolvedItems: ResolvedModerationItem[] = [];
      for (const item of req.items) {
        if (item.type === 'text') {
          resolvedItems.push({ type: 'text', text: item.text });
        } else if (item.type === 'file') {
          resolvedItems.push({ type: 'file', fileUrl: item.fileUrl });
        } else if (item.cosFileId) {
          if (!deps.fileResolver) {
            throw AppError.of({
              code: 'SYS_INTERNAL_ERROR',
              httpStatus: 500,
              message: '模型执行底座未注入租户文件解析适配器（ModelFileResolverPort）',
            });
          }
          const resolved = await deps.fileResolver.resolveFileForInference(ctx, item.cosFileId);
          resolvedItems.push({
            type: 'image',
            imageUrl: resolved.signedUrl,
            mimeType: resolved.mimeType || item.mimeType,
          });
        } else if (item.imageUrl) {
          resolvedItems.push({ type: 'image', imageUrl: item.imageUrl, mimeType: item.mimeType });
        } else {
          throw AppError.validation({ items: ['图片审核项必须提供 cosFileId 或 imageUrl'] });
        }
      }

      const reviewBps = req.policyProfile?.reviewBps ?? MODERATION_DEFAULT_THRESHOLDS.reviewBps;
      const blockBps = req.policyProfile?.blockBps ?? MODERATION_DEFAULT_THRESHOLDS.blockBps;
      const totalChars = resolvedItems.reduce((acc, i) => acc + (i.text?.length ?? 512), 0);
      const estInputTokens = Math.max(32, Math.ceil(totalChars / 2));

      const res = await executeModalityWithGovernance(deps, {
        ctx,
        target: req.target,
        idempotencyKey: req.idempotencyKey,
        requiredCapability: 'moderation',
        capabilityFamily: 'moderation.check',
        billingContext: req.billingContext,
        redactedRequestSummary: {
          itemCount: resolvedItems.length,
          textItems: resolvedItems.filter((i) => i.type === 'text').length,
          imageItems: resolvedItems.filter((i) => i.type === 'image').length,
          fileItems: resolvedItems.filter((i) => i.type === 'file').length,
        },
        platformMeterMode: (candidate) =>
          findBuiltInGuardrailService(candidate.provider.protocol, candidate.providerModelId) ? 'FLAT_UNIT' : undefined,
        estimateForMode: (meterMode, candidate) => ({
          usage:
            meterMode === 'FLAT_UNIT'
              ? {
                  mode: 'FLAT_UNIT',
                  quantity: findBuiltInGuardrailService(candidate.provider.protocol, candidate.providerModelId)?.modalities.length === 2
                    ? 1 : resolvedItems.length,
                }
              : {
                  mode: 'LLM_TOKEN',
                  inputUncachedTokens: estInputTokens,
                  inputCachedTokens: 0,
                  cacheWriteTokens: 0,
                  outputTokens: 256,
                },
          rateLimitEstimatedTokens: estInputTokens + 256,
        }),
        signal: req.signal,
        executeAttempt: async (candidate, attemptSignal, reportPartialUsage) => {
          const supportedModalities = candidate.provider.protocol === 'moderation_aliyun'
            ? ModerationModelConfigSchema.parse(candidate.configJson ?? {}).supportedModalities
            : undefined;
          const out = await driver.check({
            provider: candidate.provider,
            providerModelId: candidate.providerModelId,
            items: resolvedItems,
            supportedModalities,
            reviewBps,
            blockBps,
            signal: attemptSignal,
            reportFlatUnits: (flatUnits) => reportPartialUsage({ flatUnits, tokenUsage: ZERO_TOKEN_USAGE }),
          });
          const decision = out.decision ?? decideModerationOutcome(out.categories, reviewBps, blockBps);
          return {
            data: {
              decision,
              categories: out.categories,
              reasonSummary: out.reasonSummary,
              upstreamRequestId: out.upstreamRequestId,
            },
            tokenUsage: out.tokenUsage,
            flatUnits: out.flatUnits ?? resolvedItems.length,
            responseSummary: {
              decision,
              flaggedCategories: out.categories.filter((c) => c.flagged).map((c) => c.category),
              reasonSummary: out.reasonSummary,
              upstreamRequestId: out.upstreamRequestId,
            },
          };
        },
      });

      return {
        decision: res.data.decision,
        categories: res.data.categories,
        reasonSummary: res.data.reasonSummary,
        upstreamRequestId: res.data.upstreamRequestId,
        meta: res.meta,
        billingSummary: res.billingSummary,
      };
    },
  };
}
