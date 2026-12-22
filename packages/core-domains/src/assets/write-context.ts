import { AppError, PlanCodeSchema, StoreIdSchema, type TenantContext, type AssetTarget } from '@lingshu/shared';
import { assetUsedBytes, lockAssetQuota, storeRepository, tenantRepository, userRepository, type TenantTx } from '@lingshu/db';
import { resolveTenantQuota } from '@lingshu/billing';
import { assertAssetTarget } from './domain/policy.js';

/** 旧会话不能在角色变更或调店后继续使用原范围。 */
export async function verifyActor(tx: TenantTx, ctx: TenantContext,lockMode?:'share') {
  const user = await userRepository.findById(tx,ctx.tenantId,ctx.userId,lockMode);
  if (!user || user.status !== 'ACTIVE' || user.role !== ctx.role ||
    (user.role !== 'tenant_owner' && user.storeId !== (ctx.storeId ?? null))) {
    throw AppError.forbidden('账号权限已变更，请刷新后重试');
  }
}

export async function lockAssetWriter(tx:TenantTx,ctx:TenantContext) {
  await lockAssetQuota(tx,ctx.tenantId);
  const tenant = await tenantRepository.findByIdForUpdate(tx,ctx.tenantId);
  if (!tenant || tenant.isFrozen || !['ACTIVE','TRIAL','GRACE_PERIOD'].includes(tenant.status)) {
    throw AppError.forbidden('当前租户不可修改素材');
  }
  await verifyActor(tx,ctx,'share');
  return tenant;
}

export async function uploadRights(tx:TenantTx,ctx:TenantContext,requested?:AssetTarget) {
  const tenant = await lockAssetWriter(tx,ctx);
  const snapshot = tenant.entitlementsSnapshot;
  if (!PlanCodeSchema.safeParse(snapshot.planCode).success) throw AppError.forbidden('无法读取套餐权益');
  const stores = await storeRepository.listActiveByTenant(tx,ctx.tenantId);
  const fallback = stores.length===1 ? StoreIdSchema.parse(stores[0]!.id) : ctx.storeId;
  const target = requested ?? (fallback ? {scope:'STORE_ONLY' as const,storeId:fallback} : null);
  if (!target || (target.storeId && !stores.some(s=>s.id===target.storeId))) throw AppError.forbidden('请选择有效门店');
  assertAssetTarget(ctx,target.storeId,false);
  return {target,quota:resolveTenantQuota(snapshot)};
}

export async function capacity(tx:TenantTx,ctx:TenantContext,gb:number,delta:number) {
  const used=await assetUsedBytes(tx,ctx.tenantId);
  if(used+BigInt(delta)>BigInt(gb)*1024n**3n) {
    throw AppError.of({code:'ASSET_QUOTA_EXCEEDED',httpStatus:409,message:'素材空间不足，请清理回收站或升级套餐'});
  }
}
