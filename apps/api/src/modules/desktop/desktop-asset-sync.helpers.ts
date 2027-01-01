import { getDesktopAssetSyncPlanEntitlements, resolveTenantQuota } from '@lingshu/billing';
import {
  checkAssetFile,
  type AssetQuoteDependencies,
  type createAssetIngest,
  type createAssetSubmission,
} from '@lingshu/core-domains/assets';
import {
  assetDetail,
  desktopAssetSyncRepo,
  storeRepository,
  tenantRepository,
  userRepository,
  type DesktopAssetFolderRow,
  type DesktopAssetSyncBatchRow,
  type LingShuDb,
  type TenantTx,
} from '@lingshu/db';
import {
  AppError,
  IdFactory,
  type AssetId,
  type AssetScope,
  type DesktopAssetFolderId,
  type DesktopAssetSyncBatchId,
  type DesktopAssetSyncCardPatch,
  type DesktopAssetSyncPlanEntitlements,
  type DesktopFolderSyncTrigger,
  type DesktopSyncUnderstandMode,
  type FileId,
  type Logger,
  type PlanCode,
  type StoreId,
  type TenantContext,
  type TenantId,
  type UserRole,
} from '@lingshu/shared';
import type { DesktopHandsGatewayPort } from '@lingshu/agent-runtime';
import type { RedisHandle } from '@lingshu/redis';
import type { AuthedDesktopDevice } from './desktop.service.js';

export interface PrecheckItemInput {
  readonly clientItemId: string;
  readonly sha256: string;
  readonly fileName: string;
  readonly mimeType: string;
  readonly sizeBytes: number;
  readonly subFolderTag?: string;
}

export interface PrecheckDecision {
  readonly clientItemId: string;
  readonly action: 'UPLOAD' | 'DEDUP_SKIPPED' | 'QUOTA_BLOCKED' | 'FILTER_SKIPPED' | 'DEFER_NEXT_CHUNK';
  readonly ticket?: {
    readonly fileId: FileId;
    readonly presignIdempotencyKey: string;
    readonly uploadUrl: string;
    readonly headers: Record<string, string>;
    readonly expiresAt: string;
  };
  readonly existingAssetId?: AssetId;
  readonly reasonZh?: string;
}

export interface DesktopAssetSyncOpportunityEnqueuePayload {
  readonly tenantId: TenantId;
  readonly storeKey: string;
  readonly storeId: StoreId | null;
  readonly generation: number;
  readonly delayMs: number;
}

export interface DesktopAssetSyncDeps {
  readonly db: LingShuDb;
  readonly redis: RedisHandle['client'];
  readonly logger: Logger;
  readonly assetIngest: ReturnType<typeof createAssetIngest>;
  readonly assetQuoteDeps?: AssetQuoteDependencies;
  readonly assetSubmitUnderstand?: ReturnType<typeof createAssetSubmission>;
  readonly handsGateway?: DesktopHandsGatewayPort;
  readonly enqueueOpportunityAgg?: (payload: DesktopAssetSyncOpportunityEnqueuePayload) => Promise<void>;
}

const ABS_PATH_RE = /^(?:\/|[a-zA-Z]:[\\/]|~[\\/]|\\\\)/;

/** 严禁任何本机绝对路径落云端库（BR-01） */
export function assertLocationHintSafe(locationHint: string): void {
  const trimmed = locationHint.trim();
  if (!trimmed || ABS_PATH_RE.test(trimmed) || /[\\/]{2,}/.test(trimmed)) {
    throw AppError.validation({ locationHint: ['位置提示仅允许脱敏描述，严禁上传本机绝对路径'] });
  }
}

export function safeCheckAssetFile(
  planCode: PlanCode,
  mimeType: string,
  sizeBytes: number,
): { readonly ok: true } | { readonly ok: false; readonly reasonZh: string } {
  try {
    checkAssetFile(planCode, mimeType, sizeBytes);
    return { ok: true };
  } catch (err) {
    const msg = err instanceof AppError ? err.message : '不支持的素材格式或大小超出套餐限制';
    return { ok: false, reasonZh: msg };
  }
}

export function resolvePlanFromSnapshot(snapshot: { readonly planCode?: string } | null | undefined): {
  readonly planCode: PlanCode;
  readonly entitlements: DesktopAssetSyncPlanEntitlements;
  readonly freeStorageGb: number;
} {
  const quota = resolveTenantQuota(snapshot ?? {});
  return {
    planCode: quota.planCode,
    entitlements: getDesktopAssetSyncPlanEntitlements(quota.planCode),
    freeStorageGb: quota.freeStorageGb,
  };
}

/** 实时复核设备绑定人仍 ACTIVE 且门店归属一致，构造受控 TenantContext 复用 932 入库逻辑（D-03 / BR-06） */
export async function resolveDeviceActorContext(
  tx: TenantTx,
  device: AuthedDesktopDevice,
  folderScope: AssetScope,
  folderStoreId: StoreId | null,
  mode: 'sync' | 'manage_folder' = 'sync',
): Promise<TenantContext> {
  const user = await userRepository.findById(tx, device.tenantId, device.boundByUserId, 'share');
  if (!user || user.status !== 'ACTIVE') {
    throw AppError.forbidden('设备绑定成员已停用，请重新绑定桌面端');
  }
  const role = user.role as UserRole;
  if (mode === 'manage_folder' && role === 'store_operator') {
    throw AppError.forbidden('运营专员无权增删或修改授权目录，请联系店长或老板操作');
  }
  const userStoreId = (user.storeId as StoreId | null) ?? null;
  if (role !== 'tenant_owner') {
    if (folderScope === 'BRAND_SHARED' || !userStoreId || folderStoreId !== userStoreId) {
      throw AppError.forbidden('绑定成员门店权限已变更，无法操作该目录');
    }
  }
  if (folderScope === 'STORE_ONLY' && folderStoreId) {
    const store = await storeRepository.findById(tx, device.tenantId, folderStoreId);
    if (!store || store.deletedAt || store.status !== 'ACTIVE') {
      throw AppError.forbidden('目录归属门店已停用，请重新选择门店');
    }
  }
  return {
    traceId: IdFactory.trace(),
    tenantId: device.tenantId,
    storeId: userStoreId ?? undefined,
    userId: device.boundByUserId,
    role,
  };
}

export function serializeFolderView(
  row: DesktopAssetFolderRow,
  entitlements: DesktopAssetSyncPlanEntitlements,
  storeNameMap?: ReadonlyMap<string, string>,
) {
  return {
    folderId: row.id as DesktopAssetFolderId,
    deviceId: row.deviceId,
    scope: row.scope,
    storeId: row.storeId as StoreId | null,
    storeName: row.storeId ? (storeNameMap?.get(row.storeId) ?? null) : null,
    displayName: row.displayName,
    locationHint: row.locationHint,
    isDefaultDropBox: row.isDefaultDropBox,
    autoWatchEnabled: row.autoWatchEnabled,
    /** 降级软收敛：套餐不允许或目录非 ACTIVE（如 DIRECTORY_MISSING）时自动失效，但保留用户偏好开关供恢复 */
    autoWatchEffective: entitlements.allowAutoWatch && row.autoWatchEnabled && row.status === 'ACTIVE',
    status: row.status,
    lastSyncAt: row.lastSyncAt ? row.lastSyncAt.toISOString() : null,
    lastSyncStatus: row.lastSyncStatus ?? null,
    lastSyncSummary: row.lastSyncSummaryJson ?? null,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

export async function loadTenantPlanInTx(tx: TenantTx, tenantId: TenantId) {
  const tenant = await tenantRepository.findById(tx, tenantId);
  if (!tenant) throw AppError.notFound('租户不存在');
  return resolvePlanFromSnapshot(tenant.entitlementsSnapshot);
}

/** 供 desktop-wss-handlers.ts 终态分流构建 desktop_asset_sync_card 增量补丁 */
export async function buildDesktopSyncCardPatchFromBatch(
  tx: TenantTx,
  tenantId: TenantId,
  batch: DesktopAssetSyncBatchRow | null,
  terminalStatus: 'COMPLETED' | 'FAILED',
  fallbackError?: string,
): Promise<DesktopAssetSyncCardPatch> {
  if (!batch) {
    return {
      state: terminalStatus === 'COMPLETED' ? 'COMPLETED' : 'FAILED',
      summaryZh: terminalStatus === 'COMPLETED' ? '本机目录同步已完成' : (fallbackError || '本机目录同步失败，请稍后重试'),
    };
  }
  const uploadedIds = batch.uploadedAssetIds as AssetId[];
  const previewAssets: Array<{
    readonly assetId: AssetId;
    readonly title: string;
    readonly mediaType: 'IMAGE' | 'VIDEO' | 'AUDIO';
    readonly light: 'UNCHECKED' | 'PASS' | 'WARNING' | 'BLOCKED';
  }> = [];
  const passAssetIds: AssetId[] = [];

  for (const id of uploadedIds.slice(0, 20)) {
    const item = await assetDetail(tx, tenantId, undefined, id, true, '').catch(() => null);
    if (!item) continue;
    if (previewAssets.length < 6) {
      previewAssets.push({ assetId: item.id, title: item.title, mediaType: item.mediaType, light: item.light });
    }
    if (item.light === 'PASS' || item.light === 'UNCHECKED') {
      passAssetIds.push(item.id);
    }
  }

  const s = batch.statsJson;
  const state =
    terminalStatus === 'FAILED'
      ? 'FAILED'
      : batch.status === 'PARTIAL_BLOCKED' || s.quotaBlocked > 0 || s.complianceBlocked > 0
        ? 'PARTIAL_BLOCKED'
        : 'COMPLETED';
  const summaryZh =
    state === 'FAILED'
      ? (fallbackError || '同步未能完成，请检查桌面端网络或授权目录状态')
      : s.uploaded > 0
        ? `本次成功入库 ${s.uploaded} 份实拍素材${s.dedupSkipped > 0 ? `，跳过重复 ${s.dedupSkipped} 份` : ''}${s.quotaBlocked > 0 ? `，空间受限拦截 ${s.quotaBlocked} 份` : ''}`
        : `扫描完成，未发现待入库的新素材${s.dedupSkipped > 0 ? `（已去重 ${s.dedupSkipped} 份）` : ''}`;

  return {
    state,
    batchId: batch.id as DesktopAssetSyncBatchId,
    stats: {
      uploaded: s.uploaded,
      dedupSkipped: s.dedupSkipped,
      filterSkipped: s.filterSkipped,
      quotaBlocked: s.quotaBlocked,
      complianceBlocked: s.complianceBlocked,
    },
    previewAssets,
    passAssetIds,
    summaryZh,
  };
}

export type PrecheckBatchInput = {
  readonly batchId?: DesktopAssetSyncBatchId;
  readonly idempotencyKey: string;
  readonly folderId: DesktopAssetFolderId;
  readonly triggerSource: DesktopFolderSyncTrigger;
  readonly understandMode: DesktopSyncUnderstandMode;
  readonly items: readonly PrecheckItemInput[];
  readonly maxTickets?: number;
};

export async function getFolderOrThrow(
  tx: TenantTx,
  device: AuthedDesktopDevice,
  folderId: DesktopAssetFolderId,
): Promise<DesktopAssetFolderRow> {
  const folder = await desktopAssetSyncRepo.findActiveFolderById(tx, device.tenantId, folderId);
  if (!folder || folder.deviceId !== device.deviceId) {
    throw AppError.forbidden('该授权目录不存在或已解除授权');
  }
  return folder;
}
