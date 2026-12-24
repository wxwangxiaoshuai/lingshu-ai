import { AppError, createLogger, findBuiltInGuardrailService, ModerationModelConfigSchema, type TenantContext } from '@lingshu/shared';
import type { ModerationCheckRequest, ModerationCheckResult, ModerationItem, ResolvedModelCandidate } from '../types.js';
import type { PipelineDeps } from '../core/runtime-pipeline.js';
import { executeModalityWithGovernance } from '../core/modality-pipeline.js';
import { ZERO_TOKEN_USAGE } from '../domain/token-normalizer.js';
import {
  decideModerationOutcome,
  MODERATION_DEFAULT_THRESHOLDS,
  type ModerationProtocolDriver,
  type ResolvedModerationItem,
} from '../protocols/moderation-driver.js';

export type ModerationNeed = 'text' | 'image' | 'text_image' | 'file';

const logger = createLogger('model-runtime:moderation');

/** 根据待审核项解析所需审核模态（纯文字/纯图片/图文联合/文件） */
export function resolveModerationNeed(
  items: readonly Pick<ModerationItem | ResolvedModerationItem, 'type'>[],
): ModerationNeed {
  const types = new Set(items.map((i) => i.type));
  if (types.has('file')) return 'file';
  if (types.has('text') && types.has('image')) return 'text_image';
  if (types.has('image')) return 'image';
  return 'text';
}

/** 解析候选审核模型支持的模态：优先内置护栏目录，非内置资产严禁使用缺省全模态回退 */
export function resolveCandidateModalities(candidate: ResolvedModelCandidate): readonly string[] {
  const builtIn = findBuiltInGuardrailService(candidate.provider.protocol, candidate.providerModelId);
  if (builtIn) return builtIn.modalities;
  const rawCfg = candidate.configJson as Record<string, unknown> | null | undefined;
  const rawModalities = rawCfg?.['supportedModalities'];
  if (!Array.isArray(rawModalities) || rawModalities.length === 0) {
    throw AppError.of({
      code: 'MODERATION_MODALITY_UNKNOWN',
      httpStatus: 503,
      retryable: false,
      message: '审核模型模态未配置',
    });
  }
  const parsed = ModerationModelConfigSchema.safeParse(rawCfg);
  if (!parsed.success || !parsed.data.supportedModalities?.length) {
    throw AppError.of({
      code: 'MODERATION_MODALITY_UNKNOWN',
      httpStatus: 503,
      retryable: false,
      message: '审核模型模态配置无效',
    });
  }
  return parsed.data.supportedModalities;
}

/** 严格模态匹配：主备不跨模态，禁止纯文字落入图片或图文模型、禁止纯图片落入图文模型 */
export function candidateSupportsNeed(mods: readonly string[], need: ModerationNeed): boolean {
  if (need === 'text') return mods.length === 1 && mods[0] === 'text';
  if (need === 'image') return mods.length === 1 && mods[0] === 'image';
  if (need === 'text_image') return mods.includes('text') && mods.includes('image') && !mods.includes('file');
  return mods.includes('file');
}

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
      const need = resolveModerationNeed(resolvedItems);
      const inputOnly = req.inputModerationOnly === true;

      const res = await executeModalityWithGovernance(deps, {
        ctx,
        target: req.target,
        idempotencyKey: req.idempotencyKey,
        requiredCapability: 'moderation',
        capabilityFamily: 'moderation.check',
        billingContext: req.billingContext,
        candidateFilter: (candidates) =>
          candidates.filter((c) => {
            const builtIn = findBuiltInGuardrailService(c.provider.protocol, c.providerModelId);
            // 仅 KB 入库与切片改正文排除 output 审核模型；playground 与媒资复检不过滤 direction
            if (inputOnly && builtIn?.direction === 'output') return false;
            try {
              return candidateSupportsNeed(resolveCandidateModalities(c), need);
            } catch (err) {
              // P1-03：单条未配置模态的自定义候选仅跳过并打 warn，严禁阻断同链其他合法候选；整链为空由上游 Fail-Close
              logger.warn(
                { traceId: ctx.traceId, tenantId: ctx.tenantId, modelKey: c.modelKey, err },
                'moderation.candidateFilter 跳过模态配置无效的候选模型',
              );
              return false;
            }
          }),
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
