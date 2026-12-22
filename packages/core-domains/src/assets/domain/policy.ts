import {
  AppError, assertPermission, hasPermission, assetMediaLimits, ASSET_MEDIA_FORMATS,
  type AssetComplianceStatus, type AssetMediaType, type AssetStatus, type AssetUnderstandStatus,
  type PlanCode, type StoreId, type TenantContext,
} from '@lingshu/shared';

interface AssetAccess {
  tenantId: string;
  storeId: string | null;
  uploadedBy: string;
  status: AssetStatus;
}

/** 缺少门店的非老板只能读共享素材，不能把空门店误判为全品牌管理权限。 */
export function assertAssetTarget(ctx: TenantContext, storeId: StoreId | null, manage: boolean) {
  assertPermission(ctx, 'workspace.chat');
  if (manage) assertPermission(ctx, 'asset.manage');
  if (ctx.role !== 'tenant_owner' && (!ctx.storeId || storeId !== ctx.storeId)) {
    throw AppError.forbidden('只能操作本店素材');
  }
}

export function canAccessAsset(
  ctx: TenantContext, asset: AssetAccess, action: 'read' | 'edit' | 'understand' | 'manage',
) {
  if (!hasPermission(ctx.role, 'workspace.chat') || ctx.tenantId !== asset.tenantId) return false;
  if (asset.status === 'PURGED') return false;
  if (ctx.role === 'tenant_owner') return true;
  if (asset.storeId !== null && asset.storeId !== ctx.storeId) return false;
  if (asset.status === 'TRASHED' && !hasPermission(ctx.role, 'asset.manage')) return false;
  if (action === 'read') return true;
  if (!ctx.storeId || asset.storeId !== ctx.storeId) return false;
  if (hasPermission(ctx.role, 'asset.manage')) return true;
  return action !== 'manage' && asset.uploadedBy === ctx.userId && asset.status === 'ACTIVE';
}

/** 文本复检不能覆盖画面水印风险，也不能把未完成媒体检查的素材放行。 */
export function assetLight(
  complete: boolean, visual: AssetComplianceStatus, text: AssetComplianceStatus,
): AssetComplianceStatus {
  if (visual === 'BLOCKED' || text === 'BLOCKED') return 'BLOCKED';
  if (!complete || visual === 'UNCHECKED' || text === 'UNCHECKED') return 'UNCHECKED';
  return visual === 'WARNING' || text === 'WARNING' ? 'WARNING' : 'PASS';
}

interface AnchorCandidate extends AssetAccess {
  ruleVersion: string | null;
  analysis: AssetUnderstandStatus;
  light: AssetComplianceStatus;
}

/** 调用方按槽内顺序传入，门店主视觉不合格时先尝试其余本店绑定。 */
export function pickAssetAnchor<T extends AnchorCandidate>(
  ctx: TenantContext, target: StoreId | null, version: string, local: readonly T[], brand: readonly T[],
): T | null {
  const store = ctx.role === 'tenant_owner' ? target : ctx.storeId ?? null;
  if (target && target !== store) throw AppError.forbidden('不能读取其他门店锚点');
  const eligible = (item: T) => canAccessAsset(ctx, item, 'read') && item.status === 'ACTIVE'
    && item.analysis === 'READY' && item.ruleVersion === version
    && (item.light === 'PASS' || item.light === 'WARNING');
  const first = store && local.find(item => (!item.storeId || item.storeId === store) && eligible(item));
  return first ?? brand.find(item => item.storeId === null && eligible(item)) ?? null;
}

export function checkAssetFile(plan: PlanCode, mime: string, sizeBytes: number, probe?: {
  durationMs: number | null; decoded: boolean; declaredBytes: number;
}): AssetMediaType {
  if (!Object.hasOwn(ASSET_MEDIA_FORMATS, mime)) throw AppError.validation({ mime: ['不支持该文件格式'] });
  const type = ASSET_MEDIA_FORMATS[mime as keyof typeof ASSET_MEDIA_FORMATS];
  const limit = assetMediaLimits(type, plan === 'TRIAL');
  if (!Number.isSafeInteger(sizeBytes) || sizeBytes <= 0 || sizeBytes > limit.bytes) {
    throw AppError.validation({ sizeBytes: ['文件大小超出允许范围'] });
  }
  if (!probe) return type;
  if (!probe.decoded || !Number.isSafeInteger(probe.declaredBytes) || sizeBytes > probe.declaredBytes) {
    throw AppError.validation({ file: ['文件损坏或实际大小超过预占'] });
  }
  if (limit.durationMs && (!probe.durationMs || probe.durationMs <= 0 || probe.durationMs > limit.durationMs)) {
    throw AppError.validation({ durationMs: ['无法读取时长或时长超限'] });
  }
  return type;
}
