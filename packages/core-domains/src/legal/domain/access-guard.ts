import { AppError, type StoreId, type TenantContext } from '@lingshu/shared';

export interface LegalScopedRecord {
  readonly storeId: string | null;
  readonly createdBy: string;
}

/**
 * 905 统一单记录行级门店防越权（IDOR）守卫：
 * - tenant_owner：全租户全部门店放行；
 * - store_manager：仅允许访问归属本门店的记录（无门店归属时仅本人创建可读/改），
 *   且 DELETE 额外强制校验 record.createdBy === ctx.userId；
 * - store_operator 及其他角色：严禁触碰合同/防篡改/背调单记录。
 */
export function assertLegalRecordAccess(
  ctx: Pick<TenantContext, 'role' | 'userId' | 'storeId'> & { readonly storeIds?: readonly StoreId[] },
  record: LegalScopedRecord,
  action: 'READ' | 'WRITE' | 'DELETE',
): void {
  if (ctx.role === 'tenant_owner') return;

  if (ctx.role === 'store_manager') {
    const allowedStores = new Set<string>([
      ...(ctx.storeIds ?? []),
      ...(ctx.storeId ? [ctx.storeId] : []),
    ]);
    const inStoreScope = record.storeId
      ? allowedStores.has(record.storeId)
      : record.createdBy === ctx.userId;

    if (!inStoreScope) {
      throw AppError.forbidden('无权访问其他门店的法务档案');
    }
    if (action === 'DELETE' && record.createdBy !== ctx.userId) {
      throw AppError.forbidden('店长仅可删除本人发起的本门店法务记录');
    }
    return;
  }

  throw AppError.forbidden('当前账号角色无权访问该法务档案');
}
