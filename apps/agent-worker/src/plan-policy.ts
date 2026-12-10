import { PLAN_CATALOG, type PlanAgentAccessPolicy } from '@lingshu/billing';
import {
  catalogPricingRepository,
  withPlatformAdminTransaction,
  type LingShuDb,
} from '@lingshu/db';
import type { PlanCode } from '@lingshu/shared';

/** 从 985 catalog_skus.payload 正向读取套餐的内置员工与可临时雇佣员工策略 */
export async function loadWorkerPlanAgentPolicy(
  db: LingShuDb,
  planCode: PlanCode,
): Promise<PlanAgentAccessPolicy> {
  const base = PLAN_CATALOG[planCode];
  const skus = await withPlatformAdminTransaction(db, (tx) =>
    catalogPricingRepository.listActiveSkus(tx, 'PLAN'),
  );
  const matched = skus.find((s) => s.planCode === planCode);
  const payload = matched?.payload as Record<string, unknown> | undefined;
  const enabledAgents = Array.isArray(payload?.enabledAgents)
    ? payload.enabledAgents.filter((x): x is string => typeof x === 'string')
    : base.enabledAgents;
  const tempHireableAgents = Array.isArray(payload?.tempHireableAgents)
    ? payload.tempHireableAgents.filter((x): x is string => typeof x === 'string')
    : undefined;
  return {
    enabledAgents,
    ...(tempHireableAgents ? { tempHireableAgents } : {}),
  };
}

/** 从 985 pricing_meters('agent.temp_hire') 读取实时按次临时雇佣单价（缺省回落 50 积分） */
export async function loadWorkerTempHireUnitPoints(db: LingShuDb): Promise<number> {
  const meter = await withPlatformAdminTransaction(db, (tx) =>
    catalogPricingRepository.findMeterByKey(tx, 'agent.temp_hire'),
  );
  if (meter && meter.status === 'ACTIVE') {
    const charge = meter.chargeConfig as { strategy?: string; pointsPerUnit?: number } | null;
    if (charge?.strategy === 'FIXED_POINTS' && typeof charge.pointsPerUnit === 'number') {
      return charge.pointsPerUnit;
    }
  }
  return 50;
}
