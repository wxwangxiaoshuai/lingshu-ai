import type { MeteringService } from '@lingshu/core-domains/catalog-pricing';
import type { CreditQueryPort, CreditService } from '@lingshu/core-domains/credit';
import type { HoldId, Logger, TenantContext } from '@lingshu/shared';

export interface HoldSettlementDeps {
  readonly creditService?: CreditService;
  readonly creditQueryPort?: CreditQueryPort;
  readonly meteringService?: MeteringService;
  readonly logger: Logger;
}

/**
 * 幂等结算工具预冻结积分（FR-05 / AC-05 / AC-08）：
 * 1. 若 Hold 携带 985 计量锁价快照且注入了 meteringService，走 settleCommit(FLAT_UNIT, 1) 保留准确成本与费率版本；
 * 2. 否则通过 creditQueryPort 读取原 Hold 的 estimatedPoints，按原预估点数调用 creditService.commitHold 实扣，杜绝 0 扣费。
 */
export async function settleExistingToolHold(
  deps: HoldSettlementDeps,
  ctx: TenantContext,
  input: {
    readonly holdId: HoldId;
    readonly meta: Record<string, unknown>;
  },
): Promise<void> {
  if (!deps.creditService && !deps.meteringService) return;

  const hold = deps.creditQueryPort
    ? await deps.creditQueryPort.getHoldById(ctx, input.holdId)
    : null;

  const hasMeteringSnapshot = Boolean(
    hold?.meta && typeof hold.meta === 'object' && 'metering' in hold.meta && hold.meta['metering'],
  );

  if (deps.meteringService && (hasMeteringSnapshot || !hold)) {
    await deps.meteringService.settleCommit(ctx, {
      holdId: input.holdId,
      actualUsage: { mode: 'FLAT_UNIT', quantity: 1 },
      meta: input.meta,
    });
    return;
  }

  if (!deps.creditService) return;
  if (!hold) {
    deps.logger.warn(
      { tenantId: ctx.tenantId, holdId: input.holdId, meta: input.meta },
      '无法查询到预冻结记录，跳过 Hold 结算',
    );
    return;
  }

  await deps.creditService.commitHold(ctx, {
    holdId: input.holdId,
    actualPoints: hold.estimatedPoints,
    costCnyMicros: 0,
    meterKey: hold.meterKey,
    meta: input.meta,
  });
}
