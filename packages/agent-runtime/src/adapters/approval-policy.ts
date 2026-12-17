import type { HitlApprovalRow } from '@lingshu/db';
import { hasPermission, type TenantContext } from '@lingshu/shared';

/**
 * 单一事实来源（R4 下沉至 @lingshu/agent-runtime，供 apps/api 与 apps/agent-worker 共用）：
 * 判定当前登录用户是否有权裁决某条 PENDING 审批单。
 */
export function evaluateCanDecideApproval(
  ctx: Pick<TenantContext, 'userId' | 'role' | 'storeId'>,
  row: Pick<
    HitlApprovalRow,
    'status' | 'storeId' | 'requestedBy' | 'requiredPermission' | 'checkpointRef' | 'expiresAt'
  >,
  nowMs: number = Date.now(),
): {
  readonly canDecide: boolean;
  readonly authScope: 'TENANT' | 'USER_PERSONAL';
  readonly reason?: string;
} {
  const cpRef = (row.checkpointRef ?? null) as Record<string, unknown> | null;
  const authScope: 'TENANT' | 'USER_PERSONAL' =
    cpRef?.authScope === 'USER_PERSONAL' ? 'USER_PERSONAL' : 'TENANT';

  if (row.status !== 'PENDING' || row.expiresAt.getTime() <= nowMs) {
    return { canDecide: false, authScope, reason: '该审批单已处理或已过期' };
  }
  if (ctx.role !== 'tenant_owner' && row.storeId && row.storeId !== ctx.storeId) {
    return { canDecide: false, authScope, reason: '仅限所属门店负责人审批' };
  }
  if (authScope === 'USER_PERSONAL' && row.requestedBy !== ctx.userId) {
    return {
      canDecide: false,
      authScope,
      reason: '个人授权操作仅限发起人本人确认，不支持他人代批',
    };
  }
  const memoryScope =
    cpRef?.memoryScope === 'TENANT' || cpRef?.memoryScope === 'STORE' ? cpRef.memoryScope : null;
  const targetStoreId = typeof cpRef?.targetStoreId === 'string' ? cpRef.targetStoreId : null;
  if (memoryScope === 'TENANT' && ctx.role !== 'tenant_owner') {
    return {
      canDecide: false,
      authScope,
      reason: '品牌级经营画像/规范仅限企业老板审批',
    };
  }
  if (
    memoryScope === 'STORE' &&
    ctx.role !== 'tenant_owner' &&
    (!targetStoreId || ctx.storeId !== targetStoreId)
  ) {
    return {
      canDecide: false,
      authScope,
      reason: '门店级经营画像/规范仅限企业老板或本店店长审批',
    };
  }
  if (!hasPermission(ctx.role, row.requiredPermission)) {
    return { canDecide: false, authScope, reason: '当前账号角色无权审批该操作' };
  }
  return { canDecide: true, authScope };
}
