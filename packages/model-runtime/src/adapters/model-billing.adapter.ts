import type {
  HoldId,
  MeteringUsageInput,
  PlanCode,
  PricingMeterMode,
  PricingMeterRuleSnapshot,
  TenantContext,
} from '@lingshu/shared';
import type { ModelBillingPort } from '../types.js';

/** 窄依赖接口：供 apps/api 与 apps/job-worker 共享，零循环依赖、零新增包依赖（D1 / DR-06） */
export interface NarrowPricingMeterEntity {
  readonly meterKey: string;
  readonly version: number;
  readonly status: string;
  readonly mode: PricingMeterMode;
  readonly costConfig: PricingMeterRuleSnapshot['costConfig'];
  readonly chargeConfig: PricingMeterRuleSnapshot['chargeConfig'];
  readonly planDiscountBps?: PricingMeterRuleSnapshot['planDiscountBps'];
  readonly freeOnFailure: boolean;
}

export interface NarrowPricingService {
  getActiveMeterByKey(meterKey: string): Promise<NarrowPricingMeterEntity>;
}

export interface NarrowMeteringService {
  releaseConfirmedFailure(ctx: TenantContext, holdId: HoldId, actionId: string, reason: string): Promise<{ status: string }>;
  bindModelDispatch(ctx: TenantContext, input: { holdId: HoldId; actionId: string }, tx?: import('@lingshu/db').TenantTx): Promise<boolean>;
  markFeeUnknown(ctx: TenantContext, input: { holdId: HoldId; kind: 'model'; actionId: string }): Promise<boolean>;

  estimateAndHold(
    ctx: TenantContext,
    input: {
      readonly meterKey: string;
      readonly idempotencyKey: string;
      readonly estimatedUsage: MeteringUsageInput;
      readonly ttlSeconds?: number;
      readonly bizRefId?: string;
    },
  ): Promise<{ readonly holdId: HoldId; readonly estimatedPoints?: number }>;

  settleCommit(
    ctx: TenantContext,
    input: { readonly holdId: HoldId; readonly actualUsage: MeteringUsageInput },
  ): Promise<{ readonly ledgerId?: string | null; readonly actualPoints: number; readonly costCnyMicros: number }>;

  releaseHold(
    ctx: TenantContext,
    input: { readonly holdId: HoldId; readonly failureReason: string; readonly forceCancel: boolean },
  ): Promise<unknown>;

  renewHold(
    ctx: TenantContext,
    input: { readonly holdId: HoldId; readonly extendSeconds: number; readonly maxLifetimeSeconds?: number },
  ): Promise<{ readonly renewed: boolean; readonly status: string }>;
}

export interface CalculateUsageMeteringFn {
  (input: {
    readonly rule: PricingMeterRuleSnapshot;
    readonly usage: MeteringUsageInput;
    readonly occurredAt: Date;
    readonly planCode?: PlanCode;
  }): { readonly points: number; readonly costCnyMicros: number };
}

function toRuleSnapshot(meter: NarrowPricingMeterEntity): PricingMeterRuleSnapshot {
  return {
    meterKey: meter.meterKey,
    version: meter.version,
    mode: meter.mode,
    costConfig: meter.costConfig,
    chargeConfig: meter.chargeConfig,
    planDiscountBps: meter.planDiscountBps ?? {},
    freeOnFailure: meter.freeOnFailure,
  };
}

/** 共享 ModelBillingPort 薄适配器（apps/api 与 apps/job-worker 共同复用） */
export function createModelBillingAdapter(deps: {
  readonly pricingService: NarrowPricingService;
  readonly meteringService: NarrowMeteringService;
  readonly calculateUsageMetering: CalculateUsageMeteringFn;
}): ModelBillingPort {
  return {
    async releaseConfirmedFailure(ctx, id, actionId, reason) {
      const holdId = id as HoldId;
      await deps.meteringService.markFeeUnknown(ctx, { holdId, actionId, kind: 'model' });
      const result = await deps.meteringService.releaseConfirmedFailure(ctx, holdId, actionId, reason);
      if (result.status !== 'RELEASED' && result.status !== 'EXPIRED') {
        throw new Error(`明确拒绝的冻结尚未释放（当前状态：${result.status}）`);
      }
    },
    bindModelDispatch: (ctx, input, tx) => deps.meteringService.bindModelDispatch(ctx, {
      holdId: input.holdId as HoldId, actionId: input.actionId,
    }, tx),

    markInterrupted: (ctx, input) => deps.meteringService.markFeeUnknown(ctx, {
      holdId: input.holdId as HoldId, actionId: input.actionId, kind: 'model',
    }),

    async getActiveMeterPolicy(meterKey) {
      try {
        const meter = await deps.pricingService.getActiveMeterByKey(meterKey);
        return {
          active: meter.status === 'ACTIVE',
          freeOnFailure: meter.freeOnFailure,
          mode: meter.mode,
          chargeStrategy: meter.chargeConfig.strategy,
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
      return { holdId: res.holdId, estimatedPoints: res.estimatedPoints };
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
      const calc = deps.calculateUsageMetering({
        rule: toRuleSnapshot(meter),
        usage: input.actualUsage,
        occurredAt: new Date(),
        planCode: ctx.entitlements?.planCode,
      });
      return { points: calc.points, costCnyMicros: calc.costCnyMicros };
    },

    async calculatePlatformCost(input) {
      try {
        const meter = await deps.pricingService.getActiveMeterByKey(input.meterKey);
        if (meter.status !== 'ACTIVE') return null;
        const calc = deps.calculateUsageMetering({
          rule: toRuleSnapshot(meter),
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
