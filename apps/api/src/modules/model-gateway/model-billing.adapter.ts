import { calculateUsageMetering } from '@lingshu/billing';
import type { HoldId } from '@lingshu/shared';
import type { ModelBillingPort } from '@lingshu/model-runtime';
import { toPricingMeterRuleSnapshot } from '../catalog-pricing/domain/catalog-pricing.types.js';
import type { MeteringService } from '../catalog-pricing/metering.service.js';
import type { PricingService } from '../catalog-pricing/pricing.service.js';

/**
 * 979 × 985/995 计费适配器：
 * - getActiveMeterPolicy 复用 985 Redis 缓存一次返回 { active, freeOnFailure }（对齐 F-01）；
 * - calculatePlatformCost 仅匹配 985 ACTIVE 规则，未配价或 DRAFT/DISABLED 返回 null（对齐 F-02）。
 */
export function createModelBillingAdapter(deps: {
  readonly pricingService: PricingService;
  readonly meteringService: MeteringService;
}): ModelBillingPort {
  return {
    async getActiveMeterPolicy(meterKey) {
      try {
        const meter = await deps.pricingService.getActiveMeterByKey(meterKey);
        return { active: meter.status === 'ACTIVE', freeOnFailure: meter.freeOnFailure };
      } catch {
        return { active: false, freeOnFailure: true };
      }
    },

    async estimateAndHold(ctx, input) {
      const res = await deps.meteringService.estimateAndHold(ctx, {
        meterKey: input.meterKey,
        idempotencyKey: input.idempotencyKey,
        estimatedUsage: {
          mode: 'LLM_TOKEN',
          inputUncachedTokens: input.estimatedInputTokens,
          inputCachedTokens: 0,
          cacheWriteTokens: 0,
          outputTokens: input.estimatedOutputTokens,
        },
        bizRefId: input.bizRefId,
      });
      return { holdId: res.holdId };
    },

    async settleCommit(ctx, input) {
      const res = await deps.meteringService.settleCommit(ctx, {
        holdId: input.holdId as HoldId,
        actualUsage: {
          mode: 'LLM_TOKEN',
          inputUncachedTokens: input.inputUncachedTokens,
          inputCachedTokens: input.inputCachedTokens,
          cacheWriteTokens: input.cacheWriteTokens,
          outputTokens: input.outputTokens,
        },
      });
      return {
        ledgerId: res.ledgerId ?? undefined,
        actualPoints: res.actualPoints,
        costCnyMicros: res.costCnyMicros,
      };
    },

    async releaseHold(ctx, input) {
      await deps.meteringService.releaseHold(ctx, {
        holdId: input.holdId as HoldId,
        failureReason: input.failureReason,
        forceCancel: input.forceCancel,
      });
    },

    async calculatePlatformCost(input) {
      try {
        const meter = await deps.pricingService.getActiveMeterByKey(input.meterKey);
        if (meter.status !== 'ACTIVE') return null;
        const calc = calculateUsageMetering({
          rule: toPricingMeterRuleSnapshot(meter),
          usage: {
            mode: 'LLM_TOKEN',
            inputUncachedTokens: input.inputUncachedTokens,
            inputCachedTokens: input.inputCachedTokens,
            cacheWriteTokens: input.cacheWriteTokens,
            outputTokens: input.outputTokens,
          },
          occurredAt: new Date(),
        });
        return { costCnyMicros: calc.costCnyMicros };
      } catch {
        return null;
      }
    },
  };
}
