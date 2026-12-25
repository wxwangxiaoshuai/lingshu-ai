import {
  recoveryRepository,
  storeRepository,
  wecomConnectionRepository,
  wecomNurtureRepository,
  wecomNurtureWriteRepository,
  withTenantTransaction,
  type LingShuDb,
  type TenantTx,
  type WecomWakeupCampaignRow,
} from '@lingshu/db';
import { withRedisTimeout, type RedisHandle } from '@lingshu/redis';
import {
  AppError,
  RedisKeys,
  type AssetId,
  type StoreId,
  type TenantContext,
  type TenantId,
  type WecomCampaignStatus,
  type WecomConnectionId,
  type WecomMomentsTaskId,
  type WecomWakeupCampaignId,
  type WecomWakeupDispatchId,
} from '@lingshu/shared';
import type { WecomAssetSearchPort, WecomDecryptedCredentials, WecomGatewayPort } from '../ports.js';

export const RECEIPT_OUTBOX_TTL_SEC = 24 * 3600;
export const NUDGE_COOLDOWN_SEC = 12 * 3600;
export const NUDGE_MIN_ELAPSED_MS = 4 * 3600 * 1000;

/** 多店非老板角色的单条记录门店归属校验（防止 A 店店长/运营越权读写 B 店记录，P1-R2-01） */
export function assertWecomStoreScope(
  ctx: TenantContext,
  targetStoreId: StoreId | null | undefined,
  message = '无权操作其他门店的企微养熟任务',
): void {
  if (ctx.role === 'tenant_owner') return;
  if (targetStoreId && targetStoreId !== ctx.storeId) {
    throw AppError.forbidden(message);
  }
}

/** 实时复核 932 素材合规态（PASS + CONFIRMED）并按 providerCode 读取二进制上传企微临时媒体（P0-05 / P1-4J / P2-5A） */
export async function resolveAndUploadWecomAssets(
  deps: { readonly assetSearchPort?: WecomAssetSearchPort; readonly gateway: WecomGatewayPort },
  ctx: TenantContext,
  connectionId: WecomConnectionId,
  creds: WecomDecryptedCredentials,
  storeId: StoreId | null,
  assetIds: readonly AssetId[],
): Promise<Map<AssetId, string>> {
  const mediaIdMap = new Map<AssetId, string>();
  const uniqueIds = [...new Set(assetIds)];
  if (uniqueIds.length === 0) return mediaIdMap;
  if (!deps.assetSearchPort?.resolveAssetsForWecomDispatch) {
    throw AppError.of({
      code: 'COMPLIANCE_UNAVAILABLE',
      httpStatus: 503,
      message: '素材合规复核服务暂不可用，禁止外发未复核图片',
    });
  }
  const resolved = await deps.assetSearchPort.resolveAssetsForWecomDispatch(ctx, ctx.tenantId, storeId, uniqueIds);
  for (const item of resolved) {
    const file = await deps.assetSearchPort.downloadAssetBuffer(item.storageKey, item.providerCode);
    const uploaded = await deps.gateway.uploadTempMedia(ctx.tenantId, connectionId, creds, {
      type: 'image',
      buffer: file.buffer,
      filename: file.filename,
      tokenScope: 'app',
    });
    mediaIdMap.set(item.assetId, uploaded.mediaId);
  }
  return mediaIdMap;
}

/** 每批外调前轻量 PG 只读状态复核（连接 ACTIVE + 门店非 FROZEN + 员工在职，P0-03） */
export async function verifyConnectionAndStaffActiveReadOnly(
  db: LingShuDb,
  tenantId: TenantId,
  connectionId: WecomConnectionId,
  storeId: StoreId | null,
  wecomUserIds: readonly string[],
): Promise<{ readonly connectionActive: boolean; readonly activeUserIds: ReadonlySet<string> }> {
  return withTenantTransaction(db, tenantId, async (tx) => {
    const conn = await wecomConnectionRepository.findById(tx, tenantId, connectionId);
    if (!conn || conn.status !== 'ACTIVE') {
      return { connectionActive: false, activeUserIds: new Set<string>() };
    }
    if (storeId) {
      const store = await storeRepository.findById(tx, tenantId, storeId);
      if (!store || store.deletedAt || store.status === 'FROZEN') {
        return { connectionActive: false, activeUserIds: new Set<string>() };
      }
    }
    const members = await wecomConnectionRepository.listMembers(tx, tenantId, connectionId);
    const activeSet = new Set(members.filter((m) => m.isActive).map((m) => m.wecomUserId));
    const filtered = new Set(wecomUserIds.filter((uid) => activeSet.has(uid)));
    return { connectionActive: true, activeUserIds: filtered };
  });
}

/** 写入 24h 外部操作回执暂存箱（外部已受理但本地 DB 写失败时保底，绝不重发，P0-04） */
export async function stageExternalReceiptOutbox(
  redis: RedisHandle['client'],
  tenantId: TenantId,
  operationId: string,
  claimId: string,
  payload: Record<string, string>,
): Promise<void> {
  const key = RedisKeys.externalOperationReceipt(tenantId, operationId, claimId);
  await redis.set(key, JSON.stringify(payload), 'EX', RECEIPT_OUTBOX_TTL_SEC);
}

export async function readExternalReceiptOutbox<T>(
  redis: RedisHandle['client'],
  tenantId: TenantId,
  operationId: string,
  claimId: string,
): Promise<T | null> {
  const key = RedisKeys.externalOperationReceipt(tenantId, operationId, claimId);
  const raw = await withRedisTimeout(redis.get(key), 250, 'wecom.receipt_outbox_get');
  if (!raw) return null;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return null;
  }
}

export async function deleteExternalReceiptOutbox(
  redis: RedisHandle['client'],
  tenantId: TenantId,
  operationId: string,
  claimId: string,
): Promise<void> {
  const key = RedisKeys.externalOperationReceipt(tenantId, operationId, claimId);
  await redis.del(key);
}

/** 聚合全部 dispatch 终态收敛 campaign 主单状态（全败释放月度配额，P1-R5） */
export async function finalizeCampaignStatusInTx(
  tx: TenantTx,
  tenantId: TenantId,
  campaignId: WecomWakeupCampaignId,
): Promise<WecomWakeupCampaignRow | null> {
  const dispatches = await wecomNurtureRepository.listDispatchesByCampaign(tx, tenantId, campaignId);
  if (dispatches.length === 0) return wecomNurtureRepository.findCampaignById(tx, tenantId, campaignId);
  if (dispatches.some((d) => d.dispatchStatus === 'PENDING')) {
    return wecomNurtureRepository.findCampaignById(tx, tenantId, campaignId);
  }
  const hasUnknown = dispatches.some((d) => d.dispatchStatus === 'UNKNOWN');
  const succeeded = dispatches.filter((d) =>
    d.dispatchStatus === 'DISPATCHED' || d.dispatchStatus === 'CONFIRMED' || d.dispatchStatus === 'PARTIAL_REJECTED',
  ).length;
  const failed = dispatches.filter((d) => d.dispatchStatus === 'FAILED' || d.dispatchStatus === 'STAFF_RESIGNED').length;

  let nextStatus: WecomCampaignStatus;
  let releaseQuota = false;
  if (hasUnknown) {
    nextStatus = 'UNKNOWN';
  } else if (succeeded === 0 && failed > 0) {
    nextStatus = 'FAILED';
    releaseQuota = true;
  } else if (failed > 0) {
    nextStatus = 'PARTIAL_FAILED';
  } else {
    nextStatus = 'SENT';
  }

  return wecomNurtureWriteRepository.updateCampaignFields(tx, tenantId, campaignId, {
    status: nextStatus,
    ...(releaseQuota ? { quotaConsumed: false } : {}),
    updatedAt: new Date(),
  });
}

/** 登记 952 recovery_cases（区分 WECOM_WAKEUP_DISPATCH_UNKNOWN 与 WECOM_MOMENTS_DISPATCH_UNKNOWN，P1-4C） */
export async function openWecomUnknownRecoveryCaseInTx(
  tx: TenantTx,
  tenantId: TenantId,
  kind: 'WECOM_WAKEUP_DISPATCH_UNKNOWN' | 'WECOM_MOMENTS_DISPATCH_UNKNOWN',
  objectId: WecomWakeupDispatchId | WecomMomentsTaskId,
): Promise<void> {
  const now = new Date();
  const deadline = new Date(now.getTime() + 24 * 3600 * 1000);
  await recoveryRepository.discover(tx, tenantId, {
    kind,
    objectId,
    ownerId: 'usr_system_wecom' as never,
    deadline,
    evidenceRef: `wecom:nurture:${objectId}`,
  });
}
