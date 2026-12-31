import { PLAN_CATALOG } from '@lingshu/billing';
import {
  catalogPricingRepository,
  withPlatformAdminTransaction,
  type LingShuDb,
} from '@lingshu/db';
import { AppError, type Logger, type PlanCode } from '@lingshu/shared';
import { mapSkuRow } from './catalog-pricing.store.js';
import type { CatalogPricingCachePort } from './domain/catalog-pricing.types.js';

export interface PlanAgentAccessPolicy {
  readonly enabledAgents: readonly string[];
  readonly tempHireableAgents?: readonly string[];
}

/**
 * 套餐内置/可临时雇佣数字员工准入策略单源加载（D2 收口）
 *
 * 1. 优先读 CatalogPricingCachePort.getActiveSkus() 热缓存；
 * 2. 未命中时回源全量活跃 SKU 再回填缓存（严禁用 'PLAN' 子集覆盖全站目录缓存）；
 * 3. 回源失败时 fail-closed 抛 503 PLAN_POLICY_UNAVAILABLE，禁止静默回落默认池放大权限；
 * 4. payload.tempHireableAgents 显式为 [] 时保留空数组语义，不被当作“未配置”。
 */
export async function loadPlanAgentAccessPolicy(deps: {
  readonly db: LingShuDb;
  readonly cache?: Pick<CatalogPricingCachePort, 'getActiveSkus' | 'setActiveSkus' | 'getActiveSkusVersion'>;
  readonly planCode: PlanCode;
  readonly logger?: Pick<Logger, 'warn'>;
  readonly logContext?: { readonly traceId?: string; readonly tenantId?: string };
}): Promise<PlanAgentAccessPolicy> {
  const base = PLAN_CATALOG[deps.planCode];
  let skus = deps.cache ? await deps.cache.getActiveSkus().catch(() => null) : null;
  if (!skus) {
    try {
      const expectedVersion = deps.cache?.getActiveSkusVersion
        ? await deps.cache.getActiveSkusVersion().catch(() => undefined)
        : undefined;
      const rows = await withPlatformAdminTransaction(deps.db, (tx) =>
        catalogPricingRepository.listActiveSkus(tx),
      );
      skus = rows.map(mapSkuRow);
      if (deps.cache) {
        await deps.cache.setActiveSkus(skus, expectedVersion).catch(() => {});
      }
    } catch (err) {
      deps.logger?.warn(
        {
          traceId: deps.logContext?.traceId,
          tenantId: deps.logContext?.tenantId,
          planCode: deps.planCode,
          cause: err instanceof Error ? err.message : String(err),
        },
        '套餐员工权限策略回源失败，按 fail-closed 返回 503',
      );
      throw AppError.of({
        code: 'PLAN_POLICY_UNAVAILABLE',
        httpStatus: 503,
        message: '套餐员工权限策略读取失败，请稍后重试',
        meta: {
          planCode: deps.planCode,
          cause: err instanceof Error ? err.message : String(err),
        },
      });
    }
  }

  const matched = skus.find(
    (s) => (s.skuType === 'PLAN' || s.skuType === 'TRIAL_PACK') && s.planCode === deps.planCode,
  );
  const payload = matched?.payload as Record<string, unknown> | undefined;
  const enabledAgents = Array.isArray(payload?.enabledAgents)
    ? payload.enabledAgents.filter((x): x is string => typeof x === 'string')
    : base.enabledAgents;
  const hasExplicitTempHire = Array.isArray(payload?.tempHireableAgents);
  const tempHireableAgents = hasExplicitTempHire
    ? (payload.tempHireableAgents as unknown[]).filter((x): x is string => typeof x === 'string')
    : undefined;

  return {
    enabledAgents,
    ...(hasExplicitTempHire ? { tempHireableAgents } : {}),
  };
}
