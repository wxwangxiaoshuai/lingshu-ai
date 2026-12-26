import { AppError, type TenantContext } from '@lingshu/shared';

/**
 * 校验当前操作人是否有权访问指定门店的地图拓客与 POI 雷达数据（BR-05 / AC-08）。
 * 企业主理人（tenant_owner）与平台管理员可跨店访问；
 * 店长（store_manager）与运营（operator）若访问指定门店，必须与其授权门店 ctx.storeId 一致。
 */
export function assertMapStoreAccess(
  ctx: TenantContext,
  targetStoreId: string | null | undefined,
): void {
  if (ctx.role === 'tenant_owner' || ctx.role === 'platform_admin') return;
  if (!targetStoreId) return;
  if (!ctx.storeId || targetStoreId !== ctx.storeId) {
    throw AppError.of({
      code: 'AUTH_FORBIDDEN',
      httpStatus: 403,
      message: '无权访问其他门店的地图拓客与 POI 雷达数据',
    });
  }
}
