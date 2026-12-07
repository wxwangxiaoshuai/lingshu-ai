import { calculateUsageMetering } from '@lingshu/billing';
import type { HoldId } from '@lingshu/shared';
import type { ModelBillingPort } from '@lingshu/model-runtime';
import { toPricingMeterRuleSnapshot } from '../catalog-pricing/domain/catalog-pricing.types.js';
import type { MeteringService } from '../catalog-pricing/metering.service.js';
import type { PricingService } from '../catalog-pricing/pricing.service.js';

/**
 * 979/978 × 985/995 计费适配器：
 * - getActiveMeterPolicy 复用 985 Redis 缓存一次返回 { active, freeOnFailure, mode }；
 * - 全面支持 LLM_TOKEN 与 FLAT_UNIT 多态用量输入；
 * - calculateSubCallMetering 纯读 985 规则实时核算聚合子调用积分与进价（不写 995 账本）；
 * - renewHold 透传 985/995 长程任务探活续约。
 */
export function createModelBillingAdapter(deps: {
  readonly pricingService: PricingService;
  readonly meteringService: MeteringService;
}): ModelBillingPort {
  return {
    async getActiveMeterPolicy(meterKey) {
      try {
        const meter = await deps.pricingService.getActiveMeterByKey(meterKey);
        return {
          active: meter.status === 'ACTIVE',
          freeOnFailure: meter.freeOnFailure,
          mode: meter.mode,
        };
      } catch {
        return { active: false, freeOnFailure: true };
      }
    },

    async estimateAndHold(ctx, input) {
      const res = await deps.meteringService.estimateAndHold(ctx, {
        meterKey: input.meterKey,
        idempotencyKey: input.idempotencyKey,
        estimatedUsage: input.estimatedUsage,
        ttlSeconds: input.ttlSeconds,
        bizRefId: input.bizRefId,
      });
      return { holdId: res.holdId };
    },

    async settleCommit(ctx, input) {
      const res = await deps.meteringService.settleCommit(ctx, {
        holdId: input.holdId as HoldId,
        actualUsage: input.actualUsage,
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

    async calculateSubCallMetering(ctx, input) {
      const meter = await deps.pricingService.getActiveMeterByKey(input.meterKey);
      const calc = calculateUsageMetering({
        rule: toPricingMeterRuleSnapshot(meter),
        usage: input.actualUsage,
        occurredAt: new Date(),
        planCode: ctx.entitlements?.planCode,
      });
      return {
        points: calc.points,
        costCnyMicros: calc.costCnyMicros,
      };
    },

    async calculatePlatformCost(input) {
      try {
        const meter = await deps.pricingService.getActiveMeterByKey(input.meterKey);
        if (meter.status !== 'ACTIVE') return null;
        const calc = calculateUsageMetering({
          rule: toPricingMeterRuleSnapshot(meter),
          usage: input.actualUsage,
          occurredAt: new Date(),
        });
        return { costCnyMicros: calc.costCnyMicros };
      } catch {
        return null;
      }
    },

    async renewHold(ctx, input) {
      const res = await deps.meteringService.renewHold(ctx, {
        holdId: input.holdId as HoldId,
        extendSeconds: input.extendSeconds,
        maxLifetimeSeconds: input.maxLifetimeSeconds,
      });
      return { renewed: res.renewed, status: res.status };
    },
  };
}
