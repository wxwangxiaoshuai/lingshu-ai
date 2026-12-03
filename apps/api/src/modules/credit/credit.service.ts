import { createCreditAdminService } from './credit-admin.service.js';
import { createCreditCommitService } from './credit-commit.service.js';
import { createCreditConsumeService } from './credit-consume.service.js';
import { createCreditHelpers, type CreditServiceDeps } from './credit-helpers.js';
import { createCreditHoldService } from './credit-hold.service.js';
import { createCreditInflowService } from './credit-inflow.service.js';
import { createCreditReconcileService } from './credit-reconcile.service.js';
import { createCreditRefundService } from './credit-refund.service.js';
import { createCreditRevokeService } from './credit-revoke.service.js';

export type { CreditServiceDeps };
export type CreditService = ReturnType<typeof createCreditService>;

/**
 * 独立积分中心核心用例门面（显式工厂注入）：
 * 组合入账、预冻结、结算、直扣、回冲、来源回收、管理端调账与对账核销子服务
 */
export function createCreditService(deps: CreditServiceDeps) {
  const helpers = createCreditHelpers(deps);
  return {
    ...createCreditInflowService(deps, helpers),
    ...createCreditHoldService(deps, helpers),
    ...createCreditCommitService(deps, helpers),
    ...createCreditConsumeService(deps, helpers),
    ...createCreditRefundService(deps, helpers),
    ...createCreditRevokeService(deps, helpers),
    ...createCreditAdminService(deps, helpers),
    ...createCreditReconcileService(deps, helpers),
  };
}
