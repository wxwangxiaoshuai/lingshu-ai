import {
  buildFixedPriceQuoteSnapshot,
  buildUsageEstimateQuoteSnapshot,
  verifyFixedPriceQuoteForSettlement,
} from '@lingshu/billing';
import {
  AppError,
  type BillingQuoteSnapshot,
  type FixedPriceQuoteSnapshot,
  type Logger,
  type MeteringUsageInput,
  type PlanCode,
  type TenantContext,
} from '@lingshu/shared';
import type { CreditQueryPort } from '../credit/credit-query.port.js';
import { toPricingMeterRuleSnapshot } from './domain/catalog-pricing.types.js';
import type { PricingService } from './pricing.service.js';

export interface BillingQuoteServiceDeps {
  readonly pricingService: Pick<PricingService, 'getActiveMeterByKey' | 'getMeterVersionSnapshot'>;
  readonly creditQueryPort: Pick<CreditQueryPort, 'getSpendableSummary'>;
  readonly logger: Logger;
}

export interface BillingQuoteLogContext {
  readonly traceId?: string;
  readonly tenantId?: string;
}

export type QuoteBalancePrecheckResult =
  | { readonly ok: true; readonly spendableNetAvailablePoints: number }
  | {
      readonly ok: false;
      readonly reason: 'INSUFFICIENT_CREDITS';
      readonly requiredPoints: number;
      readonly availablePoints: number;
      readonly signedNetAvailablePoints: number;
    };

export type BillingQuoteService = ReturnType<typeof createBillingQuoteService>;

/**
 * 统一报价与计费快照服务（P05 / Feature 938）
 *
 * 职责边界：
 * 1. 基于 985 计价规则与不可变历史版本生成 / 核验统一报价快照（零 50 分硬编码兜底，fail-closed）；
 * 2. 提供与 consumeDirect 100% 同口径的只读可花余额前置预检（校验 FROZEN / 退款暂停 / 净可用余额）。
 */
export function createBillingQuoteService(deps: BillingQuoteServiceDeps) {
  return {
    async quoteFixedPrice(input: {
      readonly meterKey: string;
      readonly planCode: PlanCode | null;
      readonly now?: Date;
      readonly ttlMs: number;
      readonly quoteId?: string;
      readonly logContext?: BillingQuoteLogContext;
    }): Promise<FixedPriceQuoteSnapshot> {
      const now = input.now ?? new Date();
      let meter;
      try {
        meter = await deps.pricingService.getActiveMeterByKey(input.meterKey);
      } catch (err) {
        deps.logger.warn(
          {
            traceId: input.logContext?.traceId,
            tenantId: input.logContext?.tenantId,
            meterKey: input.meterKey,
            err: err instanceof Error ? err.message : String(err),
          },
          '固定价报价读取生效计量规则失败，按 fail-closed 拒绝',
        );
        throw AppError.of({
          code: 'BILLING_QUOTE_UNAVAILABLE',
          httpStatus: 422,
          message: `计价规则 ${input.meterKey} 暂不可用或已停用，无法生成报价`,
          meta: { meterKey: input.meterKey },
        });
      }

      const built = buildFixedPriceQuoteSnapshot({
        rule: toPricingMeterRuleSnapshot(meter),
        planCode: input.planCode,
        now,
        ttlMs: input.ttlMs,
        quoteId: input.quoteId,
      });
      if (!built.ok) {
        deps.logger.warn(
          {
            traceId: input.logContext?.traceId,
            tenantId: input.logContext?.tenantId,
            meterKey: input.meterKey,
            rateCardVersion: meter.version,
            reason: built.reason,
          },
          '固定价报价构建失败，按 fail-closed 拒绝',
        );
        throw AppError.of({
          code: 'BILLING_QUOTE_UNAVAILABLE',
          httpStatus: 422,
          message: built.reason,
          meta: { meterKey: input.meterKey, rateCardVersion: meter.version },
        });
      }
      return built.quote;
    },

    async quoteUsageEstimate(input: {
      readonly meterKey: string;
      readonly usage: MeteringUsageInput;
      readonly planCode: PlanCode | null;
      readonly now?: Date;
      readonly ttlMs: number;
      readonly usageBasis?: Record<string, unknown>;
      readonly quoteId?: string;
      readonly logContext?: BillingQuoteLogContext;
    }): Promise<BillingQuoteSnapshot> {
      const now = input.now ?? new Date();
      let meter;
      try {
        meter = await deps.pricingService.getActiveMeterByKey(input.meterKey);
      } catch (err) {
        deps.logger.warn(
          {
            traceId: input.logContext?.traceId,
            tenantId: input.logContext?.tenantId,
            meterKey: input.meterKey,
            err: err instanceof Error ? err.message : String(err),
          },
          '预估报价读取生效计量规则失败，按 fail-closed 拒绝',
        );
        throw AppError.of({
          code: 'BILLING_QUOTE_UNAVAILABLE',
          httpStatus: 422,
          message: `计价规则 ${input.meterKey} 暂不可用或已停用，无法生成预估报价`,
          meta: { meterKey: input.meterKey },
        });
      }

      const built = buildUsageEstimateQuoteSnapshot({
        rule: toPricingMeterRuleSnapshot(meter),
        usage: input.usage,
        planCode: input.planCode,
        now,
        ttlMs: input.ttlMs,
        usageBasis: input.usageBasis,
        quoteId: input.quoteId,
      });
      if (!built.ok) {
        deps.logger.warn(
          {
            traceId: input.logContext?.traceId,
            tenantId: input.logContext?.tenantId,
            meterKey: input.meterKey,
            rateCardVersion: meter.version,
            reason: built.reason,
          },
          '预估报价构建失败，按 fail-closed 拒绝',
        );
        throw AppError.of({
          code: 'BILLING_QUOTE_UNAVAILABLE',
          httpStatus: 422,
          message: built.reason,
          meta: { meterKey: input.meterKey, rateCardVersion: meter.version },
        });
      }
      return built.quote;
    },

    /** 只读余额最前置预检：与 consumeDirect(allowOverdraft: false) 保持同口径 */
    async precheckBalanceForQuote(
      ctx: TenantContext,
      quote: Pick<BillingQuoteSnapshot, 'meterKey' | 'quotedPoints' | 'rateCardVersion'>,
    ): Promise<QuoteBalancePrecheckResult> {
      const requiredPoints = quote.quotedPoints ?? 0;
      const summary = await deps.creditQueryPort.getSpendableSummary(ctx);

      if (summary.status === 'FROZEN') {
        deps.logger.warn(
          {
            traceId: ctx.traceId,
            tenantId: ctx.tenantId,
            meterKey: quote.meterKey,
            rateCardVersion: quote.rateCardVersion,
            quotedPoints: requiredPoints,
          },
          '积分账户已冻结，前置预检拦截',
        );
        throw AppError.of({
          code: 'CREDIT_ACCOUNT_FROZEN',
          httpStatus: 403,
          message: '当前积分账户已风控冻结，暂无法发起新消耗',
          meta: { meterKey: quote.meterKey, rateCardVersion: quote.rateCardVersion },
        });
      }

      if (
        summary.hasRefundPausedBuckets &&
        summary.spendableNetAvailablePoints < requiredPoints &&
        summary.totalNetAvailablePoints >= requiredPoints
      ) {
        deps.logger.warn(
          {
            traceId: ctx.traceId,
            tenantId: ctx.tenantId,
            meterKey: quote.meterKey,
            rateCardVersion: quote.rateCardVersion,
            quotedPoints: requiredPoints,
            availablePoints: Math.max(0, summary.spendableNetAvailablePoints),
          },
          '积分桶处于退款暂停状态，前置预检拦截',
        );
        throw AppError.of({
          code: 'SUBSCRIPTION_REFUND_BLOCKED',
          httpStatus: 409,
          message: '当前部分积分因订单退款受理处于暂停状态，暂无法完成扣费',
          meta: {
            meterKey: quote.meterKey,
            requiredPoints,
            availablePoints: Math.max(0, summary.spendableNetAvailablePoints),
          },
        });
      }

      if (summary.spendableNetAvailablePoints < requiredPoints) {
        deps.logger.info(
          {
            traceId: ctx.traceId,
            tenantId: ctx.tenantId,
            meterKey: quote.meterKey,
            rateCardVersion: quote.rateCardVersion,
            quotedPoints: requiredPoints,
            availablePoints: Math.max(0, summary.spendableNetAvailablePoints),
          },
          '可花积分净余额不足，前置预检拦截',
        );
        return {
          ok: false,
          reason: 'INSUFFICIENT_CREDITS',
          requiredPoints,
          availablePoints: Math.max(0, summary.spendableNetAvailablePoints),
          signedNetAvailablePoints: summary.spendableNetAvailablePoints,
        };
      }

      return { ok: true, spendableNetAvailablePoints: summary.spendableNetAvailablePoints };
    },

    /** 结算前核验固定价锁定快照（按不可变历史版本快照与摘要双重核验，不随后续调价漂移） */
    async verifyLockedQuoteForSettlement(input: {
      readonly quote: BillingQuoteSnapshot;
      readonly expectedMeterKey: string;
      readonly now?: Date;
      readonly approvalExpiresAt?: Date | null;
      readonly logContext?: BillingQuoteLogContext;
    }): Promise<FixedPriceQuoteSnapshot> {
      const now = input.now ?? new Date();
      let versionEntity = null;
      try {
        versionEntity = await deps.pricingService.getMeterVersionSnapshot(
          input.quote.meterKey,
          input.quote.rateCardVersion,
        );
      } catch (err) {
        deps.logger.warn(
          {
            traceId: input.logContext?.traceId,
            tenantId: input.logContext?.tenantId,
            meterKey: input.quote.meterKey,
            rateCardVersion: input.quote.rateCardVersion,
            quotedPoints: input.quote.quotedPoints,
            err: err instanceof Error ? err.message : String(err),
          },
          '锁价核验读取历史计价版本快照失败',
        );
        versionEntity = null;
      }

      const verified = verifyFixedPriceQuoteForSettlement({
        quote: input.quote,
        expectedMeterKey: input.expectedMeterKey,
        versionRule: versionEntity ? toPricingMeterRuleSnapshot(versionEntity.snapshot) : null,
        versionStatus: versionEntity ? versionEntity.snapshot.status : null,
        now,
        approvalExpiresAt: input.approvalExpiresAt,
      });

      if (verified.status === 'EXPIRED') {
        deps.logger.warn(
          {
            traceId: input.logContext?.traceId,
            tenantId: input.logContext?.tenantId,
            meterKey: input.quote.meterKey,
            rateCardVersion: input.quote.rateCardVersion,
            quotedPoints: input.quote.quotedPoints,
          },
          '锁定报价已过期，拒绝结算',
        );
        throw AppError.of({
          code: 'BILLING_QUOTE_EXPIRED',
          httpStatus: 422,
          message: '报价已过期，请重新发起临时雇佣',
          meta: { meterKey: input.quote.meterKey, rateCardVersion: input.quote.rateCardVersion },
        });
      }
      if (verified.status === 'INVALID_SNAPSHOT') {
        deps.logger.warn(
          {
            traceId: input.logContext?.traceId,
            tenantId: input.logContext?.tenantId,
            meterKey: input.quote.meterKey,
            rateCardVersion: input.quote.rateCardVersion,
            quotedPoints: input.quote.quotedPoints,
            reason: verified.reason,
          },
          '锁定报价快照非法，拒绝结算',
        );
        throw AppError.of({
          code: 'BILLING_QUOTE_MISSING',
          httpStatus: 422,
          message: verified.reason,
          meta: { meterKey: input.quote.meterKey },
        });
      }
      if (verified.status === 'VERSION_MISMATCH') {
        deps.logger.warn(
          {
            traceId: input.logContext?.traceId,
            tenantId: input.logContext?.tenantId,
            meterKey: input.quote.meterKey,
            rateCardVersion: input.quote.rateCardVersion,
            quotedPoints: input.quote.quotedPoints,
          },
          '锁定报价与历史计价版本摘要不匹配，拒绝结算',
        );
        throw AppError.of({
          code: 'BILLING_QUOTE_INTEGRITY_FAILED',
          httpStatus: 422,
          message: '报价依据不可核验，请重新发起',
          meta: { meterKey: input.quote.meterKey, rateCardVersion: input.quote.rateCardVersion },
        });
      }
      return verified.quote;
    },
  };
}
