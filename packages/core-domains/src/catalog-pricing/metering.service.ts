import {createHash} from 'node:crypto';
import { calculateUsageMetering, canExecuteActiveAiTasks, type SubscriptionStatus } from '@lingshu/billing';
import {
  AppError,
  PLATFORM_TENANT_ID,
  type Logger,
  type HoldId,
  type MeteringUsageInput,
  type PricingMeterRuleSnapshot,
  type TenantContext,
} from '@lingshu/shared';
import type {
  CreditQueryPort,
  CreditService,
  ReleaseHoldResult,
  RenewHoldInput,
  RenewHoldResult,
} from '../credit/index.js';
import {
  toPricingMeterRuleSnapshot,
  type EstimateAndHoldInput,
  type EstimateAndHoldResult,
  type MeterAndConsumeInput,
  type MeterAndConsumeResult,
  type ReleaseHoldMeteringInput,
  type SettleAggregatedCommitInput,
  type SettleCommitInput,
  type SettleCommitResult,
  type TenantAccessGuardPort,
} from './domain/catalog-pricing.types.js';
import type { PricingService } from './pricing.service.js';

export interface MeteringServiceDeps {
  readonly pricingService: PricingService;
  readonly creditService: CreditService;
  readonly creditQueryPort: CreditQueryPort;
  /** CHG-04 必填：全局算力/冻结状态只读守卫，由 TS 编译期兜底防止新入口漏接 */
  readonly tenantAccessGuard: TenantAccessGuardPort;
  readonly logger: Logger;
}

export type MeteringService = ReturnType<typeof createMeteringService>;

interface LockedMeteringMeta {
  readonly meterKey: string;
  readonly rateCardVersion: number;
  readonly pricingSnapshot: PricingMeterRuleSnapshot;
  readonly planCode?: import('@lingshu/shared').PlanCode;
}

function extractLockedMeteringMeta(meta: Record<string, unknown> | null | undefined): LockedMeteringMeta | null {
  if (!meta || typeof meta !== 'object') return null;
  const metering = meta.metering as Record<string, unknown> | undefined;
  if (!metering || typeof metering !== 'object') return null;
  const snap = metering.pricingSnapshot as PricingMeterRuleSnapshot | undefined;
  if (!snap || typeof snap !== 'object' || !snap.costConfig || !snap.chargeConfig) return null;
  return {
    meterKey: typeof metering.meterKey === 'string' ? metering.meterKey : snap.meterKey,
    rateCardVersion: typeof metering.rateCardVersion === 'number' ? metering.rateCardVersion : snap.version,
    pricingSnapshot: snap,
    ...(typeof metering.planCode === 'string'
      ? { planCode: metering.planCode as import('@lingshu/shared').PlanCode }
      : {}),
  };
}

/**
 * 985 一站式用量计量扣费门面（严格单向依赖 995 CreditService 与 CreditQueryPort）：
 * 1. estimateAndHold：保守估算预冻结并锁费率快照至 credit_holds.meta（BR-08, BR-14）
 * 2. settleCommit：优先按锁定快照结算，零用量转 releaseHold，超预估透传 995 补扣（F-02, BR-14）
 * 3. releaseHold：非 HELD 终态透传 995 保持幂等（F-03），HELD 态校验 freeOnFailure
 * 4. meterAndConsume：轻量同步工具一步直扣
 */
export function createMeteringService(deps: MeteringServiceDeps) {
  /**
   * CHG-04 全局算力/冻结硬卡点：
   * 仅拦截新建扣费入口（estimateAndHold / meterAndConsume），绝不阻断在途 settleCommit / settleAggregatedCommit / releaseHold / renewHold。
   */
  async function assertTenantCanConsumeCompute(ctx: TenantContext): Promise<void> {
    if (ctx.tenantId === PLATFORM_TENANT_ID) return;
    const state = await deps.tenantAccessGuard.getTenantAccessState(ctx.tenantId);
    if (!state || state.isFrozen || state.status === 'FROZEN_READONLY') {
      throw AppError.of({
        code: 'TENANT_FROZEN_READONLY',
        httpStatus: 403,
        message: '当前企业处于冻结或只读状态，无法执行算力消耗操作',
      });
    }
    if (!canExecuteActiveAiTasks(state.status as SubscriptionStatus)) {
      throw AppError.of({
        code: 'SUBSCRIPTION_NOT_ACTIVE',
        httpStatus: 403,
        message: '当前企业订阅状态不可执行 AI 算力任务，请先激活或续费订阅',
        action: 'UPGRADE_PLAN',
      });
    }
  }

  return {
    bindModelDispatch: deps.creditService.bindModelDispatch,
    markFeeUnknown: deps.creditService.markFeeUnknown,
    async releaseConfirmedFailure(ctx: TenantContext, holdId: HoldId, actionId: string, reason: string) {
      await deps.creditService.recordPendingFeeEvidence(ctx, {
        holdId, actionId, receiptId: reason, actualPoints: 0, costCnyMicros: 0,
      });
      return deps.creditService.releaseHold(ctx, { holdId, reason });
    },
    async estimateAndHold(ctx: TenantContext, input: EstimateAndHoldInput): Promise<EstimateAndHoldResult> {
      await assertTenantCanConsumeCompute(ctx);
      const rule = await deps.pricingService.getActiveMeterByKey(input.meterKey);
      if (rule.chargeConfig.strategy === 'PLATFORM_ABSORBED') {
        throw AppError.validation(
          { meterKey: ['平台承担计价规则无需积分预冻结，请走仅记成本通道'] },
          '平台承担计价规则无需积分预冻结，请走仅记成本通道',
        );
      }
      // BR-14：LLM 预估未显式传 inputCachedTokens 时按无缓存（0）保守估算
      const conservativeUsage: MeteringUsageInput =
        input.estimatedUsage.mode === 'LLM_TOKEN'
          ? { ...input.estimatedUsage, inputCachedTokens: input.estimatedUsage.inputCachedTokens ?? 0 }
          : input.estimatedUsage;

      const calc = calculateUsageMetering({
        rule: toPricingMeterRuleSnapshot(rule),
        usage: conservativeUsage,
        occurredAt: input.occurredAt ?? new Date(),
        planCode: ctx.entitlements?.planCode,
      });
      if (calc.points <= 0) {
        throw AppError.validation({ estimatedUsage: ['预估物理用量不能为零'] }, '预估物理用量不能为零');
      }

      const holdRes = await deps.creditService.holdCredits(ctx, {
        estimatedPoints: calc.points,
        meterKey: rule.meterKey,
        idempotencyKey: input.idempotencyKey,
        ttlSeconds: input.ttlSeconds,
        allowOverdraft: input.allowOverdraft,
        overdraftLimitPoints: input.overdraftLimitPoints,
        storeId: ctx.storeId ?? null,
        actorId: ctx.userId,
        bizRefId: input.bizRefId ?? null,
        meta: {
          ...(input.meta ?? {}),
          metering: {
            meterKey: rule.meterKey,
            rateCardVersion: rule.version,
            pricingSnapshot: toPricingMeterRuleSnapshot(rule),
            estimatedUsage: conservativeUsage,
            // 锁定 Hold 创建时的套餐编码，防止异步结算或升降级窗口内折扣口径漂移/幂等冲突
            ...(ctx.entitlements?.planCode ? { planCode: ctx.entitlements.planCode } : {}),
          },
        },
      });

      return {
        holdId: holdRes.holdId,
        meterKey: rule.meterKey,
        rateCardVersion: rule.version,
        estimatedPoints: holdRes.estimatedPoints,
        estimatedCostCnyMicros: calc.costCnyMicros,
        expiresAt: holdRes.expiresAt,
        netAvailableAfterHold: holdRes.netAvailableAfterHold,
        replayed: holdRes.replayed,
      };
    },

    async settleCommit(ctx: TenantContext, input: SettleCommitInput): Promise<SettleCommitResult> {
      const hold = await deps.creditQueryPort.getHoldById(ctx, input.holdId);
      if (!hold) {
        throw AppError.of({ code: 'CREDIT_HOLD_NOT_FOUND', httpStatus: 404, message: '预冻结记录不存在' });
      }

      const lockedMeta = extractLockedMeteringMeta(hold.meta);
      const rule =
        lockedMeta?.pricingSnapshot ??
        toPricingMeterRuleSnapshot(await deps.pricingService.getActiveMeterByKey(hold.meterKey));

      // F-02：优先采用调用方显式传入的确定性 occurredAt，缺失时兜底取 hold.createdAt；套餐优先取 Hold 快照（存量老 Hold 回落 ctx）
      const calc = calculateUsageMetering({
        rule,
        usage: input.actualUsage,
        occurredAt: input.occurredAt ?? hold.createdAt,
        planCode: lockedMeta?.planCode ?? ctx.entitlements?.planCode,
      });

      const rateCardVersion = lockedMeta?.rateCardVersion ?? rule.version;
      const receipt = input.recoveryReceipt;
      // 899 B-11：放行非 HELD 态迟到回执透传至 recordPendingFeeEvidence 落库审计
      if (receipt && hold.meta.pendingFee !== undefined) {
        await deps.creditService.recordPendingFeeEvidence(ctx, {
          holdId: hold.id, ...receipt, actualPoints: calc.points, costCnyMicros: calc.costCnyMicros,
        });
      }

      // BR-14：全零实际用量自动转调 995 releaseHold，不写入 0 分无效扣款流水；
      // P1-1 + 899 B-10：若已绑定 modelDispatch 但尚未写入 0 点凭据，先补写 0 点凭据再释放，并强校验释放结果不为 HELD
      if (calc.points === 0) {
        if (hold.status === 'COMMITTED') {
          throw AppError.conflict('预冻结单已结算扣款，不能以零用量重放释放', 'BILLING_IDEMPOTENCY_CONFLICT');
        }
        const dispatched = hold.meta.modelDispatch as { readonly actionId?: unknown } | undefined;
        if (hold.status === 'HELD' && !receipt && dispatched && typeof dispatched.actionId === 'string' && hold.meterKey !== 'asset.understand') {
          if (hold.meta.pendingFee === undefined) {
            await deps.creditService.markFeeUnknown(ctx, { holdId: hold.id, kind: 'model', actionId: dispatched.actionId });
          }
          await deps.creditService.recordPendingFeeEvidence(ctx, {
            holdId: hold.id,
            actionId: dispatched.actionId,
            receiptId: `zero-usage:${hold.id}`,
            actualPoints: 0,
            costCnyMicros: calc.costCnyMicros,
          });
        }
        const rel = await deps.creditService.releaseHold(ctx, { holdId: input.holdId, reason: 'ZERO_USAGE' });
        if (hold.meterKey === 'asset.understand' && (rel.status !== 'RELEASED' || (hold.status === 'RELEASED' && hold.releaseReason !== 'ZERO_USAGE'))) {
          throw AppError.conflict('素材零用量释放尚未确认');
        }
        if (rel.status === 'COMMITTED') {
          throw AppError.conflict('预冻结单已结算扣款，不能以零用量重放释放', 'BILLING_IDEMPOTENCY_CONFLICT');
        }
        if (rel.status === 'HELD') {
          throw AppError.conflict('预冻结单仍处于待核冻结态，未能完成零用量释放', 'BILLING_IDEMPOTENCY_CONFLICT');
        }
        return {
          settledMode: 'RELEASED_ZERO_USAGE',
          holdId: rel.holdId,
          actualPoints: 0,
          costCnyMicros: calc.costCnyMicros,
          revenueCnyMicros: 0,
          rateCardVersion,
          isOffPeak: calc.isOffPeak,
          replayed: rel.replayed,
        };
      }

      const commitRes = await deps.creditService.commitHold(ctx, {
        holdId: input.holdId,
        actualPoints: calc.points,
        costCnyMicros: calc.costCnyMicros,
        meterKey: hold.meterKey,
        meta: {
          ...(input.meta ?? {}),
          ...(receipt ? { receiptId: receipt.receiptId } : {}),
          metering: {
            rateCardVersion,
            isOffPeak: calc.isOffPeak,
            breakdown: calc.breakdown,
            actualUsage: input.actualUsage,
          },
        },
      });

      return {
        settledMode: 'COMMITTED',
        holdId: commitRes.holdId,
        ledgerId: commitRes.ledgerId,
        actualPoints: commitRes.actualPoints,
        costCnyMicros: calc.costCnyMicros,
        revenueCnyMicros: commitRes.revenueCnyMicros,
        overdraftDelta: commitRes.overdraftDelta,
        rateCardVersion,
        isOffPeak: calc.isOffPeak,
        lateCommitted: commitRes.lateCommitted,
        replayed: commitRes.replayed,
      };
    },

    /** 978 复合业务聚合结算（单笔多退少补，强校验 breakdown 汇总一致性，账实 0 误差） */
    async settleAggregatedCommit(
      ctx: TenantContext,
      input: SettleAggregatedCommitInput,
    ): Promise<SettleCommitResult> {
      if (!Number.isInteger(input.actualPoints) || input.actualPoints < 0) {
        throw AppError.validation({ actualPoints: ['聚合结算积分必须为非负整数'] });
      }
      if (!Number.isInteger(input.costCnyMicros) || input.costCnyMicros < 0) {
        throw AppError.validation({ costCnyMicros: ['聚合结算成本必须为非负整数微元'] });
      }
      if (input.breakdown.length > 0) {
        const sumPoints = input.breakdown.reduce((acc, item) => acc + item.points, 0);
        const sumCost = input.breakdown.reduce((acc, item) => acc + item.costCnyMicros, 0);
        if (sumPoints !== input.actualPoints || sumCost !== input.costCnyMicros) {
          throw AppError.validation({
            breakdown: [
              `聚合明细加总（${sumPoints} 点 / ${sumCost} 微元）与申报总额（${input.actualPoints} 点 / ${input.costCnyMicros} 微元）不一致`,
            ],
          });
        }
      }
      // 当所有子调用均为 PLATFORM_ABSORBED（0 分但有正向成本）且已通过明细加总一致性校验时，允许零分释放父 Hold 并保留真实 COGS
      if (input.actualPoints === 0 && input.costCnyMicros > 0 && input.breakdown.length === 0) {
        throw AppError.validation({
          actualPoints: ['存在正向采购成本时不可在无明细情况下按零消耗释放 Hold，请核对子调用积分核算结果'],
        });
      }

      const hold = await deps.creditQueryPort.getHoldById(ctx, input.holdId);
      if (!hold) {
        throw AppError.of({ code: 'CREDIT_HOLD_NOT_FOUND', httpStatus: 404, message: '预冻结记录不存在' });
      }
      let receiptId:string|undefined;
      if(hold.meterKey==='asset.understand'){
        // 执行中若子模型调价允许按 995 既有多退少补语义结算，但仍强制安全整数、非负与明细去重一致。
        if(!hold.bizRefId||!input.breakdown.length||!Number.isSafeInteger(input.actualPoints)||
          !Number.isSafeInteger(input.costCnyMicros)||
          input.breakdown.some(i=>![i.points,i.costCnyMicros].every(n=>Number.isSafeInteger(n)&&n>=0))||
          new Set(input.breakdown.map(i=>i.invocationId)).size!==input.breakdown.length)
          throw AppError.validation({breakdown:['素材费用明细不完整、重复或含非法金额']});
        // 父回执固定字段顺序，重放时对象键顺序变化不影响判定，拆项变化则必须隔离。
        const evidence=input.breakdown.map(i=>[i.invocationId,i.modelKey,i.capabilityFamily,i.points,i.costCnyMicros]);
        receiptId='asset-success:'+createHash('sha256').update(JSON.stringify(evidence)).digest('hex');
        await deps.creditService.recordPendingFeeEvidence(ctx,{holdId:hold.id,actionId:hold.bizRefId,receiptId,
          actualPoints:input.actualPoints,costCnyMicros:input.costCnyMicros});
      }
      const lockedMeta = extractLockedMeteringMeta(hold.meta);
      const rateCardVersion = lockedMeta?.rateCardVersion ?? 1;

      if (input.actualPoints === 0) {
        if (hold.status === 'COMMITTED') {
          throw AppError.conflict('预冻结单已结算扣款，不能以零用量重放释放', 'BILLING_IDEMPOTENCY_CONFLICT');
        }
        const dispatched = hold.meta.modelDispatch as { readonly actionId?: unknown } | undefined;
        if (hold.status === 'HELD' && !receiptId && dispatched && typeof dispatched.actionId === 'string' && hold.meterKey !== 'asset.understand') {
          if (hold.meta.pendingFee === undefined) {
            await deps.creditService.markFeeUnknown(ctx, { holdId: hold.id, kind: 'model', actionId: dispatched.actionId });
          }
          await deps.creditService.recordPendingFeeEvidence(ctx, {
            holdId: hold.id,
            actionId: dispatched.actionId,
            receiptId: `zero-usage:${hold.id}`,
            actualPoints: 0,
            costCnyMicros: input.costCnyMicros,
          });
        }
        const rel = await deps.creditService.releaseHold(ctx, { holdId: input.holdId, reason: 'ZERO_USAGE' });
        if (hold.meterKey === 'asset.understand' && (rel.status !== 'RELEASED' || (hold.status === 'RELEASED' && hold.releaseReason !== 'ZERO_USAGE'))) {
          throw AppError.conflict('素材零用量释放尚未确认');
        }
        if (rel.status === 'COMMITTED') {
          throw AppError.conflict('预冻结单已结算扣款，不能以零用量重放释放', 'BILLING_IDEMPOTENCY_CONFLICT');
        }
        if (rel.status === 'HELD') {
          throw AppError.conflict('预冻结单仍处于待核冻结态，未能完成零用量释放', 'BILLING_IDEMPOTENCY_CONFLICT');
        }
        return {
          settledMode: 'RELEASED_ZERO_USAGE',
          holdId: rel.holdId,
          actualPoints: 0,
          costCnyMicros: input.costCnyMicros,
          revenueCnyMicros: 0,
          rateCardVersion,
          isOffPeak: false,
          replayed: rel.replayed,
        };
      }

      const commitRes = await deps.creditService.commitHold(ctx, {
        holdId: input.holdId,
        actualPoints: input.actualPoints,
        costCnyMicros: input.costCnyMicros,
        meterKey: hold.meterKey,
        capOverdraftAtLimit: input.capOverdraftAtLimit,
        meta: {
          ...(input.meta ?? {}),
          ...(receiptId?{receiptId}:{}),
          metering: {
            rateCardVersion,
            aggregated: true,
            subCallCount: input.breakdown.length,
            breakdown: input.breakdown,
          },
        },
      });

      return {
        settledMode: 'COMMITTED',
        holdId: commitRes.holdId,
        ledgerId: commitRes.ledgerId,
        actualPoints: commitRes.actualPoints,
        costCnyMicros: input.costCnyMicros,
        revenueCnyMicros: commitRes.revenueCnyMicros,
        overdraftDelta: commitRes.overdraftDelta,
        rateCardVersion,
        isOffPeak: false,
        lateCommitted: commitRes.lateCommitted,
        replayed: commitRes.replayed,
      };
    },

    /** 978 透传 995 长程任务探活续约 */
    async renewHold(ctx: TenantContext, input: RenewHoldInput): Promise<RenewHoldResult> {
      return deps.creditService.renewHold(ctx, input);
    },

    async releaseHold(ctx: TenantContext, input: ReleaseHoldMeteringInput): Promise<ReleaseHoldResult> {
      const hold = await deps.creditQueryPort.getHoldById(ctx, input.holdId);
      // F-03：不存在或已处于任意终态（RELEASED/EXPIRED/COMMITTED）时直通 995 保持 404 与终态幂等语义
      if (!hold || hold.status !== 'HELD') {
        return deps.creditService.releaseHold(ctx, { holdId: input.holdId, reason: input.failureReason });
      }
      const lockedMeta = extractLockedMeteringMeta(hold.meta);
      const rule =
        lockedMeta?.pricingSnapshot ??
        toPricingMeterRuleSnapshot(await deps.pricingService.getActiveMeterByKey(hold.meterKey));

      if (!rule.freeOnFailure && !input.forceCancel) {
        deps.logger.warn(
          { traceId: ctx.traceId, tenantId: ctx.tenantId, holdId: hold.id, meterKey: hold.meterKey },
          '计量规则禁止失败免扣释放，已拒绝 releaseHold',
        );
        throw AppError.conflict('当前计量规则不允许执行失败免扣释放', 'METERING_HOLD_RELEASE_NOT_ALLOWED');
      }
      return deps.creditService.releaseHold(ctx, { holdId: input.holdId, reason: input.failureReason });
    },

    async meterAndConsume(ctx: TenantContext, input: MeterAndConsumeInput): Promise<MeterAndConsumeResult> {
      await assertTenantCanConsumeCompute(ctx);
      const rule = await deps.pricingService.getActiveMeterByKey(input.meterKey);
      if (rule.chargeConfig.strategy === 'PLATFORM_ABSORBED') {
        throw AppError.validation(
          { meterKey: ['平台承担计价规则无需积分扣减，请走仅记成本通道'] },
          '平台承担计价规则无需积分扣减，请走仅记成本通道',
        );
      }
      const calc = calculateUsageMetering({
        rule: toPricingMeterRuleSnapshot(rule),
        usage: input.actualUsage,
        occurredAt: input.occurredAt ?? new Date(),
        planCode: ctx.entitlements?.planCode,
      });
      if (calc.points === 0) {
        return {
          consumedPoints: 0,
          costCnyMicros: calc.costCnyMicros,
          revenueCnyMicros: 0,
          rateCardVersion: rule.version,
          isOffPeak: calc.isOffPeak,
          replayed: false,
        };
      }
      const res = await deps.creditService.consumeDirect(ctx, {
        points: calc.points,
        meterKey: rule.meterKey,
        idempotencyKey: input.idempotencyKey,
        costCnyMicros: calc.costCnyMicros,
        allowOverdraft: input.allowOverdraft,
        overdraftLimitPoints: input.overdraftLimitPoints,
        storeId: ctx.storeId ?? null,
        actorId: ctx.userId,
        bizRefId: input.bizRefId ?? null,
        meta: {
          ...(input.meta ?? {}),
          metering: {
            rateCardVersion: rule.version,
            isOffPeak: calc.isOffPeak,
            breakdown: calc.breakdown,
            actualUsage: input.actualUsage,
          },
        },
      });
      return {
        ledgerId: res.ledgerId,
        consumedPoints: res.consumedPoints,
        costCnyMicros: calc.costCnyMicros,
        revenueCnyMicros: res.revenueCnyMicros,
        overdraftDelta: res.overdraftDelta,
        rateCardVersion: rule.version,
        isOffPeak: calc.isOffPeak,
        replayed: res.replayed,
      };
    },
  };
}
