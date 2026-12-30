import { AppError, LEGAL_COPY, type TenantContext } from '@lingshu/shared';
import type { CreditQueryPort } from '../../credit/credit-query.port.js';

/**
 * 905/903 全站统一最前置只读积分余额预检：
 * 在触发任何 LLM 推理或付费 MCP 工具前快速拦截余额不足/冻结账户，零预冻结、零二次打断。
 */
export async function assertLegalPrecheckCredits(
  creditQuery: Pick<CreditQueryPort, 'getSpendableSummary'> | undefined,
  ctx: TenantContext,
  minPoints = 1,
): Promise<void> {
  if (!creditQuery) return;
  const summary = await creditQuery.getSpendableSummary(ctx);
  if (summary.status === 'FROZEN') {
    throw AppError.of({
      code: 'CREDIT_ACCOUNT_FROZEN',
      httpStatus: 403,
      message: '当前积分账户已冻结，请联系企业管理员处理',
    });
  }
  if (summary.spendableNetAvailablePoints < minPoints) {
    throw AppError.of({
      code: 'BILLING_INSUFFICIENT_CREDITS',
      httpStatus: 402,
      message: LEGAL_COPY.INSUFFICIENT_CREDITS,
      action: 'TOPUP_CREDITS',
    });
  }
}
