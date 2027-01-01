import {
  createBillingQuoteService,
  type BillingQuoteService,
  type PricingService,
} from '@lingshu/core-domains/catalog-pricing';
import type { CreditQueryPort, CreditService } from '@lingshu/core-domains/credit';
import type { HitlApprovalRow } from '@lingshu/db';
import {
  AppError,
  BillingQuoteSnapshotSchema,
  TEMP_HIRE_METER_KEY,
  type BillingQuoteSnapshot,
  type LedgerId,
  type Logger,
  type StoreId,
  type TenantContext,
} from '@lingshu/shared';

interface LeaseCheckpointLike {
  checkpoint(mode: 'local' | 'remote'): Promise<void>;
}

export interface TempHireSettlementDeps {
  readonly pricingService?: PricingService;
  readonly billingQuoteService?: Pick<BillingQuoteService, 'verifyLockedQuoteForSettlement'>;
  readonly creditQueryPort?: Pick<CreditQueryPort, 'findLedgerByIdempotencyKey' | 'getSpendableSummary'>;
  readonly creditService?: CreditService;
  readonly logger: Logger;
}

/** 938 临时雇佣确认：报价校验、已落账补偿重入与已作废自动回冲前置处理 */
export async function prepareCommercialTempHireApproval(
  deps: TempHireSettlementDeps,
  ctx: TenantContext,
  approval: HitlApprovalRow,
  lease: LeaseCheckpointLike,
): Promise<{
  readonly lockedTempHireQuote: BillingQuoteSnapshot;
  readonly isTempHireRecovery: boolean;
}> {
  const effectiveQuoteService =
    deps.billingQuoteService ??
    (deps.pricingService && deps.creditQueryPort
      ? createBillingQuoteService({
          pricingService: deps.pricingService,
          creditQueryPort: deps.creditQueryPort,
          logger: deps.logger,
        })
      : null);
  if (!deps.creditService || !effectiveQuoteService || !deps.creditQueryPort) {
    throw AppError.of({
      code: 'BILLING_QUOTE_UNAVAILABLE',
      httpStatus: 503,
      message: '计费或报价核验服务不可用，请稍后重试',
    });
  }
  const parsedQuote = BillingQuoteSnapshotSchema.safeParse(
    (approval.originalArgs as Record<string, unknown> | null)?.billingQuote,
  );
  if (
    !parsedQuote.success ||
    parsedQuote.data.pricingMode !== 'FIXED_PRICE' ||
    parsedQuote.data.quotedPoints === null ||
    parsedQuote.data.costCnyMicros === null
  ) {
    deps.logger.warn(
      {
        traceId: ctx.traceId,
        tenantId: ctx.tenantId,
        approvalId: approval.id,
        approvalStatus: approval.status,
        meterKey: TEMP_HIRE_METER_KEY,
        reason: !parsedQuote.success ? 'SCHEMA_INVALID' : 'MISSING_FIXED_QUOTE_FIELDS',
      },
      '临时雇佣确认缺少有效锁定报价快照，拒绝结算',
    );
    throw AppError.of({
      code: 'BILLING_QUOTE_MISSING',
      httpStatus: 422,
      message: '审批单已过期或缺少报价依据，请重新发起',
    });
  }

  const lockedTempHireQuote = parsedQuote.data;
  const consumeIdempotencyKey = `hitl_temp_hire:${approval.id}`;

  await lease.checkpoint('remote');
  const existingLedger = await deps.creditQueryPort.findLedgerByIdempotencyKey(ctx, consumeIdempotencyKey);
  if (existingLedger) {
    const ledgerMatches =
      existingLedger.entryType === 'CONSUME' &&
      existingLedger.meterKey === lockedTempHireQuote.meterKey &&
      Math.abs(existingLedger.deltaPoints) === lockedTempHireQuote.quotedPoints &&
      existingLedger.costCnyMicros === lockedTempHireQuote.costCnyMicros;
    if (!ledgerMatches) {
      throw AppError.conflict('临时雇佣账本幂等记录与锁定报价不一致', 'BILLING_IDEMPOTENCY_CONFLICT');
    }
    if (approval.status === 'PENDING' || approval.status === 'EXPIRED') {
      deps.logger.info(
        {
          traceId: ctx.traceId,
          tenantId: ctx.tenantId,
          approvalId: approval.id,
          approvalStatus: approval.status,
          rateCardVersion: lockedTempHireQuote.rateCardVersion,
        },
        '命中临时雇佣已落账补偿重入路径，跳过过期校验直接恢复状态与放行',
      );
      return { lockedTempHireQuote, isTempHireRecovery: true };
    }
    if (approval.status === 'CANCELLED') {
      await refundCancelledTempHireOrThrow(
        deps,
        ctx,
        approval.id,
        existingLedger.id,
        '审批单已被同会话新请求替代，自动退回已扣临时雇佣积分',
        '临时雇佣已落账作废单自动回冲失败，需人工或对账任务介入补偿',
        '临时雇佣已落账但审批单已作废，已完成确定性幂等回冲',
      );
    }
    throw AppError.of({
      code: 'HITL_APPROVAL_ALREADY_DECIDED',
      httpStatus: 409,
      message: `该审批单已处理完成（${approval.status}）`,
    });
  }

  if (approval.status !== 'PENDING') {
    throw AppError.of({
      code: 'HITL_APPROVAL_ALREADY_DECIDED',
      httpStatus: 409,
      message: '该审批单已处理完成',
    });
  }
  await lease.checkpoint('remote');
  await effectiveQuoteService.verifyLockedQuoteForSettlement({
    quote: lockedTempHireQuote,
    expectedMeterKey: TEMP_HIRE_METER_KEY,
    now: new Date(),
    approvalExpiresAt: approval.expiresAt,
    logContext: { traceId: ctx.traceId, tenantId: ctx.tenantId },
  });
  return { lockedTempHireQuote, isTempHireRecovery: false };
}

/** 938 临时雇佣幂等直扣（按锁定报价快照与真实成本） */
export async function consumeCommercialTempHireCredits(
  creditService: CreditService,
  ctx: TenantContext,
  approval: HitlApprovalRow,
  lockedTempHireQuote: BillingQuoteSnapshot,
) {
  return creditService.consumeDirect(ctx, {
    points: lockedTempHireQuote.quotedPoints!,
    costCnyMicros: lockedTempHireQuote.costCnyMicros!,
    meterKey: lockedTempHireQuote.meterKey,
    idempotencyKey: `hitl_temp_hire:${approval.id}`,
    bizRefId: approval.id,
    storeId: (approval.storeId ?? ctx.storeId ?? null) as StoreId | null,
    actorId: ctx.userId,
    allowOverdraft: false,
    meta: {
      quoteId: lockedTempHireQuote.quoteId,
      quoteVersion: lockedTempHireQuote.quoteVersion,
      rateCardVersion: lockedTempHireQuote.rateCardVersion,
      pricingMode: lockedTempHireQuote.pricingMode,
      quotedAt: lockedTempHireQuote.quotedAt,
      expiresAt: lockedTempHireQuote.expiresAt,
      approvalId: approval.id,
    },
  });
}

/** 938 临时雇佣并发作废自动回冲并抛出 409 */
export async function refundCancelledTempHireOrThrow(
  deps: Pick<TempHireSettlementDeps, 'creditService' | 'logger'>,
  ctx: TenantContext,
  approvalId: string,
  originalLedgerId: LedgerId,
  refundReason: string,
  errorLogMsg: string,
  warnLogMsg: string,
): Promise<never> {
  // refundConsumption 由确定性幂等键与账户行锁保护并发安全，跳过租约 checkpoint 防失权中断导致孤儿扣费
  try {
    await deps.creditService!.refundConsumption(ctx, {
      originalLedgerId,
      idempotencyKey: `hitl_temp_hire_cancel_refund:${approvalId}`,
      reason: refundReason,
    });
  } catch (refundErr) {
    deps.logger.error(
      {
        traceId: ctx.traceId,
        tenantId: ctx.tenantId,
        approvalId,
        ledgerId: originalLedgerId,
        alert: 'TEMP_HIRE_CANCEL_REFUND_FAILED',
        err: refundErr instanceof Error ? refundErr.message : String(refundErr),
      },
      errorLogMsg,
    );
    throw refundErr;
  }
  deps.logger.warn(
    {
      traceId: ctx.traceId,
      tenantId: ctx.tenantId,
      approvalId,
      ledgerId: originalLedgerId,
    },
    warnLogMsg,
  );
  throw AppError.of({
    code: 'HITL_APPROVAL_ALREADY_DECIDED',
    httpStatus: 409,
    message: '审批单已被新请求替代，已自动退回扣费',
  });
}
