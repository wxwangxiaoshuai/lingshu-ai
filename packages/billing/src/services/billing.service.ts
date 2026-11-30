import { IdFactory, type HoldId, type Logger, type TenantContext } from '@lingshu/shared';
import type { BillingLedgerPort, CreditHoldPort } from '../ports/billing-ports.js';

export interface BillingServiceDeps {
  readonly holdPort: CreditHoldPort;
  readonly ledgerPort: BillingLedgerPort;
  readonly logger: Logger;
}

/**
 * 计费核心用例服务（显式工厂注入）：
 * 协调 Redis Lua 并发预冻结与 PostgreSQL 复式双账本幂等入账
 */
export function createBillingService(deps: BillingServiceDeps) {
  return {
    /** 执行前预冻结算力积分（防多 Agent 并发穿仓） */
    async reserveCredits(
      ctx: TenantContext,
      cmd: { estimatedPoints: number; holdId?: HoldId; allowOverdraft?: boolean },
    ) {
      const holdId = cmd.holdId ?? IdFactory.hold();
      const result = await deps.holdPort.hold({
        tenantId: ctx.tenantId,
        holdId,
        estimatedPoints: cmd.estimatedPoints,
        allowOverdraft: cmd.allowOverdraft,
      });
      deps.logger.info(
        { traceId: ctx.traceId, tenantId: ctx.tenantId, holdId, heldPoints: result.heldPoints },
        '算力积分预冻结成功',
      );
      return result;
    },

    /** 执行完成后按真实用量幂等结算，并释放多余预冻结额度 */
    async settleCredits(
      ctx: TenantContext,
      cmd: {
        holdId: HoldId;
        meterKey: string;
        actualPoints: number;
        costCnyMicros: number;
        revenueCnyMicros: number;
        meta?: Record<string, unknown>;
      },
    ) {
      // 幂等防护：同一 holdId 重复结算直接跳过，绝不双扣
      const existing = await deps.ledgerPort.findLedgerByIdempotencyKey(ctx.tenantId, cmd.holdId);
      if (existing) {
        deps.logger.warn(
          { traceId: ctx.traceId, tenantId: ctx.tenantId, holdId: cmd.holdId },
          '算力积分结算命中幂等键，已跳过重复入账',
        );
        return { ledgerId: existing.id, skipped: true };
      }

      const ledger = await deps.ledgerPort.recordCreditLedger({
        tenantId: ctx.tenantId,
        idempotencyKey: cmd.holdId,
        meterKey: cmd.meterKey,
        entryType: 'CONSUME',
        deltaPoints: -Math.abs(cmd.actualPoints),
        costCnyMicros: cmd.costCnyMicros,
        revenueCnyMicros: cmd.revenueCnyMicros,
        meta: cmd.meta,
      });

      const committed = await deps.holdPort.commit({
        tenantId: ctx.tenantId,
        holdId: cmd.holdId,
        actualPoints: cmd.actualPoints,
      });

      deps.logger.info(
        {
          traceId: ctx.traceId,
          tenantId: ctx.tenantId,
          holdId: cmd.holdId,
          actualPoints: cmd.actualPoints,
          releasedPoints: committed.releasedPoints,
        },
        '算力积分精确结算完成',
      );
      return { ledgerId: ledger.ledgerId, skipped: false, ...committed };
    },

    /** 任务异常/取消时全额释放预冻结额度 */
    async releaseHold(ctx: TenantContext, holdId: HoldId) {
      const res = await deps.holdPort.release(ctx.tenantId, holdId);
      deps.logger.info(
        { traceId: ctx.traceId, tenantId: ctx.tenantId, holdId, releasedPoints: res.releasedPoints },
        '已释放预冻结算力积分',
      );
      return res;
    },
  };
}
