import { lockAssetWriter, prepareAssetQuote } from '@lingshu/core-domains/assets';
import {
  assetClock,
  assetUsedBytes,
  desktopAssetSyncRepo,
  desktopRepository,
  fileRepository,
  storeRepository,
  withTenantTransaction,
} from '@lingshu/db';
import {
  AppError,
  IdFactory,
  RedisKeys,
  type AgentLedgerEntryId,
  type AgentTurnId,
  type AssetId,
  type AssetScope,
  type AssetTarget,
  type DesktopAssetFolderId,
  type DesktopAssetFolderStatus,
  type DesktopAssetSyncBatchId,
  type DesktopAssetSyncSkipReason,
  type DesktopAssetSyncStats,
  type DesktopDeviceId,
  type DesktopExecutionId,
  type DesktopSyncBatchStatus,
  type DesktopSyncUnderstandMode,
  type FileId,
  type StoreId,
  type TenantContext,
} from '@lingshu/shared';
import type { AuthedDesktopDevice } from './desktop.service.js';
import {
  assertLocationHintSafe,
  getFolderOrThrow,
  loadTenantPlanInTx,
  resolveDeviceActorContext,
  resolvePlanFromSnapshot,
  safeCheckAssetFile,
  serializeFolderView,
  type DesktopAssetSyncDeps,
  type PrecheckBatchInput,
  type PrecheckDecision,
} from './desktop-asset-sync.helpers.js';

const AGG_WINDOW_MS = 180_000;
const AGG_TTL_SEC = 900;
const REMOTE_SYNC_TIMEOUT_MS = 15 * 60_000;

export function createDesktopAssetSyncService(deps: DesktopAssetSyncDeps) {
  return {
    /** 扩展 bootstrap 响应：套餐目录权益、932 存储配额与本机授权目录列表 */
    async getBootstrapSyncSection(device: AuthedDesktopDevice) {
      return withTenantTransaction(deps.db, device.tenantId, async (tx) => {
        const [{ planCode, entitlements, freeStorageGb }, usedBytes, folders, stores] = await Promise.all([
          loadTenantPlanInTx(tx, device.tenantId),
          assetUsedBytes(tx, device.tenantId),
          desktopAssetSyncRepo.listFoldersByDevice(tx, device.tenantId, device.deviceId),
          storeRepository.listByTenant(tx, device.tenantId),
        ]);
        const storeMap = new Map(stores.map((s) => [s.id, s.name]));
        return {
          planCode,
          deviceStoreId: device.storeId ?? null,
          entitlements: { desktopAssetSync: entitlements },
          assetQuota: { usedBytes: Number(usedBytes), quotaBytes: freeStorageGb * 1024 ** 3 },
          folders: folders.map((f) => serializeFolderView(f, entitlements, storeMap)),
        };
      });
    },

    async createFolderForDevice(
      device: AuthedDesktopDevice,
      input: {
        readonly displayName: string;
        readonly locationHint: string;
        readonly scope: AssetScope;
        readonly storeId?: StoreId | null;
        readonly isDefaultDropBox?: boolean;
        readonly autoWatchEnabled?: boolean;
      },
    ) {
      assertLocationHintSafe(input.locationHint);
      return withTenantTransaction(deps.db, device.tenantId, async (tx) => {
        const { entitlements } = await loadTenantPlanInTx(tx, device.tenantId);
        const targetStoreId = input.scope === 'BRAND_SHARED' ? null : (input.storeId ?? device.storeId ?? null);
        if (input.scope === 'STORE_ONLY' && !targetStoreId) {
          throw AppError.validation({ storeId: ['门店专属目录必须选择归属门店'] });
        }
        await resolveDeviceActorContext(tx, device, input.scope, targetStoreId, 'manage_folder');
        if (input.autoWatchEnabled && !entitlements.allowAutoWatch) {
          throw AppError.of({
            code: 'PLAN_UPGRADE_REQUIRED',
            httpStatus: 403,
            message: '当前套餐暂不支持后台自动监听，请升级轻量获客组及以上套餐',
          });
        }
        const usedCount = await desktopAssetSyncRepo.countActiveFoldersByDevice(tx, device.tenantId, device.deviceId);
        if (usedCount >= entitlements.maxFoldersPerDevice) {
          throw AppError.of({
            code: 'PLAN_UPGRADE_REQUIRED',
            httpStatus: 403,
            message: `当前套餐单台电脑最多授权 ${entitlements.maxFoldersPerDevice} 个素材目录`,
          });
        }
        const folderId = IdFactory.desktopAssetFolder();
        if (input.isDefaultDropBox) {
          await desktopAssetSyncRepo.clearDefaultDropBoxForDevice(tx, device.tenantId, device.deviceId);
        }
        const row = await desktopAssetSyncRepo.insertFolder(tx, device.tenantId, {
          id: folderId,
          deviceId: device.deviceId,
          scope: input.scope,
          storeId: targetStoreId,
          displayName: input.displayName.trim(),
          locationHint: input.locationHint.trim(),
          isDefaultDropBox: Boolean(input.isDefaultDropBox),
          autoWatchEnabled: Boolean(input.autoWatchEnabled),
          status: 'ACTIVE',
        });
        return { folder: serializeFolderView(row, entitlements) };
      });
    },

    async updateFolderForDevice(
      device: AuthedDesktopDevice,
      folderId: DesktopAssetFolderId,
      patch: {
        readonly displayName?: string;
        readonly locationHint?: string;
        readonly isDefaultDropBox?: boolean;
        readonly autoWatchEnabled?: boolean;
        readonly status?: DesktopAssetFolderStatus;
      },
    ) {
      if (patch.locationHint !== undefined) assertLocationHintSafe(patch.locationHint);
      return withTenantTransaction(deps.db, device.tenantId, async (tx) => {
        const [{ entitlements }, folder] = await Promise.all([
          loadTenantPlanInTx(tx, device.tenantId),
          getFolderOrThrow(tx, device, folderId),
        ]);
        await resolveDeviceActorContext(tx, device, folder.scope, folder.storeId as StoreId | null, 'manage_folder');
        if (patch.autoWatchEnabled && !entitlements.allowAutoWatch) {
          throw AppError.of({
            code: 'PLAN_UPGRADE_REQUIRED',
            httpStatus: 403,
            message: '当前套餐暂不支持后台自动监听，请升级轻量获客组及以上套餐',
          });
        }
        if (patch.isDefaultDropBox) {
          await desktopAssetSyncRepo.clearDefaultDropBoxForDevice(tx, device.tenantId, device.deviceId, folderId);
        }
        const updated = await desktopAssetSyncRepo.updateFolder(tx, device.tenantId, folderId, patch);
        if (!updated) throw AppError.notFound('授权目录不存在');
        return { folder: serializeFolderView(updated, entitlements) };
      });
    },

    async deleteFolderForDevice(device: AuthedDesktopDevice, folderId: DesktopAssetFolderId) {
      return withTenantTransaction(deps.db, device.tenantId, async (tx) => {
        const folder = await getFolderOrThrow(tx, device, folderId);
        await resolveDeviceActorContext(tx, device, folder.scope, folder.storeId as StoreId | null, 'manage_folder');
        await desktopAssetSyncRepo.softDeleteFolder(tx, device.tenantId, folderId);
        return { ok: true };
      });
    },

    /** 两阶段首次预览：0 写入、0 配额占用，返回活跃指纹命中与当前空间配额 */
    async previewDedupForDevice(
      device: AuthedDesktopDevice,
      input: { readonly fingerprints: readonly string[]; readonly scope?: AssetScope; readonly storeId?: StoreId | null },
    ) {
      return withTenantTransaction(deps.db, device.tenantId, async (tx) => {
        const scope: AssetScope = input.scope ?? (device.storeId ? 'STORE_ONLY' : 'BRAND_SHARED');
        const storeId = scope === 'BRAND_SHARED' ? null : (input.storeId ?? device.storeId ?? null);
        const [{ freeStorageGb }, usedBytes, hitMap] = await Promise.all([
          loadTenantPlanInTx(tx, device.tenantId),
          assetUsedBytes(tx, device.tenantId),
          desktopAssetSyncRepo.findActiveFingerprints(tx, device.tenantId, input.fingerprints, scope, storeId),
        ]);
        return {
          existingFingerprints: [...hitMap.keys()],
          quota: { usedBytes: Number(usedBytes), quotaBytes: freeStorageGb * 1024 ** 3 },
        };
      });
    },

    /** 分片预检：短事务内范围化去重 + 硬配额原子预占 + PENDING 占位；事务外并发签发 COS URL */
    async precheckBatchForDevice(device: AuthedDesktopDevice, input: PrecheckBatchInput) {
      const ticketCap = Math.min(Math.max(1, input.maxTickets ?? 10), 10);
      const reserved = await withTenantTransaction(deps.db, device.tenantId, async (tx) => {
        const folder = await getFolderOrThrow(tx, device, input.folderId);
        const actorCtx = await resolveDeviceActorContext(tx, device, folder.scope, folder.storeId as StoreId | null);
        const tenant = await lockAssetWriter(tx, actorCtx);
        const { planCode, freeStorageGb } = resolvePlanFromSnapshot(tenant.entitlementsSnapshot);

        const existingMap = await desktopAssetSyncRepo.findActiveFingerprints(
          tx,
          device.tenantId,
          input.items.map((i) => i.sha256),
          folder.scope,
          folder.storeId as StoreId | null,
        );
        const now = await assetClock(tx);
        const activePending = await fileRepository.countActivePendingByTenant(tx, device.tenantId, now);
        const effectiveCap = Math.min(ticketCap, Math.max(0, 50 - activePending));
        const quotaBytes = BigInt(freeStorageGb) * 1024n ** 3n;
        let runningUsed = await assetUsedBytes(tx, device.tenantId);

        const target: AssetTarget =
          folder.scope === 'BRAND_SHARED'
            ? { scope: 'BRAND_SHARED', storeId: null }
            : { scope: 'STORE_ONLY', storeId: folder.storeId as StoreId };

        const decisions: PrecheckDecision[] = [];
        const toReserve: Array<{
          clientItemId: string;
          presignIdempotencyKey: string;
          fileName: string;
          mimeType: string;
          sizeBytes: number;
        }> = [];

        for (const item of input.items) {
          const hit = existingMap.get(item.sha256);
          if (hit) {
            decisions.push({ clientItemId: item.clientItemId, action: 'DEDUP_SKIPPED', existingAssetId: hit });
            continue;
          }
          const fmt = safeCheckAssetFile(planCode, item.mimeType, item.sizeBytes);
          if (!fmt.ok) {
            decisions.push({ clientItemId: item.clientItemId, action: 'FILTER_SKIPPED', reasonZh: fmt.reasonZh });
            continue;
          }
          if (runningUsed + BigInt(item.sizeBytes) > quotaBytes) {
            decisions.push({
              clientItemId: item.clientItemId,
              action: 'QUOTA_BLOCKED',
              reasonZh: '素材空间已满，请清理回收站或升级套餐',
            });
            continue;
          }
          if (toReserve.length >= effectiveCap) {
            decisions.push({ clientItemId: item.clientItemId, action: 'DEFER_NEXT_CHUNK' });
            continue;
          }
          runningUsed += BigInt(item.sizeBytes);
          toReserve.push({
            clientItemId: item.clientItemId,
            presignIdempotencyKey: `dsync:${input.idempotencyKey}:${item.clientItemId}`,
            fileName: item.fileName,
            mimeType: item.mimeType,
            sizeBytes: item.sizeBytes,
          });
        }

        const pendingFiles = await deps.assetIngest.reserveBatchInTx(tx, actorCtx, target, toReserve);
        const batch = await desktopAssetSyncRepo.ensureSyncBatch(tx, device.tenantId, {
          batchId: input.batchId,
          idempotencyKey: input.idempotencyKey,
          deviceId: device.deviceId,
          folderId: folder.id as DesktopAssetFolderId,
          storeId: folder.storeId as StoreId | null,
          triggerSource: input.triggerSource,
          understandMode: input.understandMode,
        });
        return {
          batchId: batch.id as DesktopAssetSyncBatchId,
          decisions,
          pendingFiles,
          quota: { usedBytes: Number(runningUsed), quotaBytes: Number(quotaBytes) },
        };
      });

      const signed = await deps.assetIngest.signReservedBatch(device.tenantId, reserved.pendingFiles);
      const signedDecisions: PrecheckDecision[] = signed.map((s) =>
        s.ok && s.ticket
          ? { clientItemId: s.clientItemId, action: 'UPLOAD', ticket: s.ticket }
          : { clientItemId: s.clientItemId, action: 'DEFER_NEXT_CHUNK', reasonZh: s.reasonZh },
      );
      return {
        batchId: reserved.batchId,
        decisions: [...reserved.decisions, ...signedDecisions],
        quota: reserved.quota,
      };
    },

    /** 单文件确认入库 + 事务外最前置只读余额预检理解（余额不足静默降级 STORED_ONLY） */
    async confirmBatchItemForDevice(
      device: AuthedDesktopDevice,
      input: {
        readonly batchId: DesktopAssetSyncBatchId;
        readonly presignIdempotencyKey: string;
        readonly fileId: FileId;
        readonly subFolderTag?: string;
        readonly shouldUnderstand: boolean;
      },
    ): Promise<{ readonly assetId: AssetId; readonly analysis: 'STORED_ONLY' | 'QUEUED'; readonly quota: { readonly usedBytes: number; readonly quotaBytes: number } }> {
      const actorCtx = await withTenantTransaction(deps.db, device.tenantId, async (tx) => {
        const batch = await desktopAssetSyncRepo.findBatchById(tx, device.tenantId, input.batchId);
        if (!batch || batch.deviceId !== device.deviceId) throw AppError.forbidden('同步批次不存在或无权操作');
        const folderScope: AssetScope = batch.storeId ? 'STORE_ONLY' : 'BRAND_SHARED';
        return resolveDeviceActorContext(tx, device, folderScope, batch.storeId as StoreId | null);
      });

      const assetId = await deps.assetIngest.confirm(
        actorCtx,
        { idempotencyKey: input.presignIdempotencyKey, fileId: input.fileId },
        { source: 'DESKTOP_SYNC', initialTags: input.subFolderTag ? [input.subFolderTag] : [] },
      );

      const quota = await withTenantTransaction(deps.db, device.tenantId, async (tx) => {
        await desktopAssetSyncRepo.appendUploadedAssetToBatch(tx, device.tenantId, input.batchId, assetId);
        const [{ freeStorageGb }, usedBytes] = await Promise.all([
          loadTenantPlanInTx(tx, device.tenantId),
          assetUsedBytes(tx, device.tenantId),
        ]);
        return { usedBytes: Number(usedBytes), quotaBytes: freeStorageGb * 1024 ** 3 };
      });

      if (!input.shouldUnderstand || !deps.assetQuoteDeps || !deps.assetSubmitUnderstand) {
        return { assetId, analysis: 'STORED_ONLY', quota };
      }

      const { quote } = await prepareAssetQuote(deps.assetQuoteDeps, actorCtx, {
        items: [{ assetId, revision: 1 }],
      });
      if (!quote.affordable) {
        return { assetId, analysis: 'STORED_ONLY', quota };
      }
      try {
        await deps.assetSubmitUnderstand(actorCtx, {
          idempotencyKey: `dsync_understand:${input.presignIdempotencyKey}`,
          items: [{ assetId, revision: 1 }],
          maxPoints: quote.points,
        });
        return { assetId, analysis: 'QUEUED', quota };
      } catch (err) {
        if (err instanceof AppError && err.code === 'BILLING_INSUFFICIENT_CREDITS') {
          return { assetId, analysis: 'STORED_ONLY', quota };
        }
        throw err;
      }
    },

    /** 批次终态落库 + 3 分钟静默聚合入队（非 AGENT_CHAT 且有新入库时） */
    async completeSyncBatchForDevice(
      device: AuthedDesktopDevice,
      batchId: DesktopAssetSyncBatchId,
      input: {
        readonly status: DesktopSyncBatchStatus;
        readonly stats: DesktopAssetSyncStats;
        readonly skipReasons: readonly DesktopAssetSyncSkipReason[];
      },
    ) {
      const now = new Date();
      const settled = await withTenantTransaction(deps.db, device.tenantId, async (tx) => {
        const existing = await desktopAssetSyncRepo.findBatchById(tx, device.tenantId, batchId);
        if (!existing || existing.deviceId !== device.deviceId) throw AppError.forbidden('同步批次不存在或无权操作');
        const hasNewUploads = existing.uploadedAssetIds.length > 0 || input.stats.uploaded > 0;
        const broadcastStatus = !hasNewUploads
          ? 'SKIPPED_EMPTY'
          : existing.triggerSource === 'AGENT_CHAT'
            ? 'SKIPPED_EMPTY'
            : undefined;
        const updated = await desktopAssetSyncRepo.completeSyncBatch(
          tx,
          device.tenantId,
          batchId,
          { status: input.status, stats: input.stats, skipReasons: input.skipReasons, broadcastStatus },
          now,
        );
        if (existing.folderId) {
          await desktopAssetSyncRepo.updateFolder(
            tx,
            device.tenantId,
            existing.folderId as DesktopAssetFolderId,
            { lastSyncAt: now, lastSyncStatus: input.status, lastSyncSummaryJson: input.stats },
            now,
          );
        }
        return updated ?? existing;
      });

      let aggregationQueued = false;
      if (
        deps.enqueueOpportunityAgg &&
        settled.uploadedAssetIds.length > 0 &&
        settled.triggerSource !== 'AGENT_CHAT'
      ) {
        const storeKey = settled.storeId ?? 'brand_shared';
        const aggKey = RedisKeys.desktopAssetSyncAgg(device.tenantId, storeKey);
        // 原子合并批次/素材并递增 generation，杜绝多目录并发结批互相覆盖丢批次（D-09）
        const MERGE_AGG_LUA = `
local raw = redis.call('GET', KEYS[1])
local prev = raw and cjson.decode(raw) or { generation = 0, batchIds = {}, assetIds = {} }
local gen = tonumber(prev.generation or 0) + 1
local bSet = {}
local batchIds = {}
for _, v in ipairs(prev.batchIds or {}) do
  if not bSet[v] then bSet[v] = true; batchIds[#batchIds + 1] = v end
end
if not bSet[ARGV[1]] then batchIds[#batchIds + 1] = ARGV[1] end
local aSet = {}
local assetIds = {}
for _, v in ipairs(prev.assetIds or {}) do
  if not aSet[v] then aSet[v] = true; assetIds[#assetIds + 1] = v end
end
local incoming = cjson.decode(ARGV[2])
for _, v in ipairs(incoming) do
  if not aSet[v] then aSet[v] = true; assetIds[#assetIds + 1] = v end
end
local nextObj = { generation = gen, batchIds = batchIds, assetIds = assetIds, lastEventAtIso = ARGV[3] }
redis.call('SET', KEYS[1], cjson.encode(nextObj), 'EX', tonumber(ARGV[4]))
return gen
`;
        const generation = Number(
          await deps.redis.eval(
            MERGE_AGG_LUA,
            1,
            aggKey,
            settled.id,
            JSON.stringify(settled.uploadedAssetIds),
            now.toISOString(),
            String(AGG_TTL_SEC),
          ),
        );
        await deps.enqueueOpportunityAgg({
          tenantId: device.tenantId,
          storeKey,
          storeId: settled.storeId as StoreId | null,
          generation,
          delayMs: AGG_WINDOW_MS,
        });
        aggregationQueued = true;
      }

      return { batchId: settled.id as DesktopAssetSyncBatchId, aggregationQueued };
    },

    /** 网页端 /assets 顶栏胶囊与居中 Modal 数据（按角色门店 RBAC 严格过滤） */
    async listMerchantAssetFolders(ctx: TenantContext) {
      const data = await withTenantTransaction(deps.db, ctx.tenantId, async (tx) => {
        const [{ planCode, entitlements }, devices, folders, stores, batches] = await Promise.all([
          loadTenantPlanInTx(tx, ctx.tenantId),
          desktopRepository.listDevices(tx, ctx.tenantId),
          desktopAssetSyncRepo.listFoldersByTenant(tx, ctx.tenantId),
          storeRepository.listByTenant(tx, ctx.tenantId),
          desktopAssetSyncRepo.listRecentBatchesByTenant(tx, ctx.tenantId, 20),
        ]);
        const isOwner = ctx.role === 'tenant_owner';
        const visibleDevices = devices.filter(
          (d) => isOwner || d.storeId === null || (ctx.storeId != null && d.storeId === ctx.storeId),
        );
        const visibleDeviceIds = new Set(visibleDevices.map((d) => d.id));
        const visibleFolders = folders.filter(
          (f) =>
            visibleDeviceIds.has(f.deviceId) &&
            (isOwner || f.scope === 'BRAND_SHARED' || (ctx.storeId != null && f.storeId === ctx.storeId)),
        );
        const visibleBatches = batches.filter((b) => visibleDeviceIds.has(b.deviceId)).slice(0, 5);
        return { planCode, entitlements, visibleDevices, visibleFolders, stores, visibleBatches };
      });

      const storeMap = new Map(data.stores.map((s) => [s.id, s.name]));
      const onlinePairs = await Promise.all(
        data.visibleDevices.map(async (d) => {
          const online = Boolean(await deps.redis.get(RedisKeys.desktopOnline(ctx.tenantId, d.id)));
          return [d.id, online] as const;
        }),
      );
      const onlineMap = new Map(onlinePairs);

      return {
        planCode: data.planCode,
        entitlements: data.entitlements,
        devices: data.visibleDevices.map((d) => ({
          deviceId: d.id as DesktopDeviceId,
          deviceName: d.deviceName,
          platform: d.platform,
          storeId: d.storeId as StoreId | null,
          storeName: d.storeId ? (storeMap.get(d.storeId) ?? null) : null,
          online: onlineMap.get(d.id) ?? false,
          paused: d.paused,
          appVersion: d.appVersion,
          lastSeenAt: d.lastSeenAt ? d.lastSeenAt.toISOString() : null,
          folders: data.visibleFolders
            .filter((f) => f.deviceId === d.id)
            .map((f) => serializeFolderView(f, data.entitlements, storeMap)),
        })),
        recentBatches: data.visibleBatches.map((b) => ({
          batchId: b.id as DesktopAssetSyncBatchId,
          deviceId: b.deviceId as DesktopDeviceId,
          folderId: b.folderId as DesktopAssetFolderId | null,
          triggerSource: b.triggerSource,
          status: b.status,
          stats: b.statsJson,
          startedAt: b.startedAt.toISOString(),
          finishedAt: b.finishedAt ? b.finishedAt.toISOString() : null,
        })),
      };
    },

    /** 网页端远程触发桌面目录增量同步（RBAC 门店越权拦截 + WSS DEVICE_LOCAL 派发） */
    async triggerRemoteFolderSync(
      ctx: TenantContext,
      input: {
        readonly deviceId?: DesktopDeviceId;
        readonly folderId?: DesktopAssetFolderId;
        readonly understandMode?: DesktopSyncUnderstandMode;
      },
    ) {
      if (!deps.handsGateway) throw AppError.internal('桌面端派发网关未装配');
      const target = await withTenantTransaction(deps.db, ctx.tenantId, async (tx) => {
        const folder = input.folderId
          ? await desktopAssetSyncRepo.findActiveFolderById(tx, ctx.tenantId, input.folderId)
          : null;
        if (input.folderId && !folder) throw AppError.notFound('目标授权目录不存在');
        const resolvedDeviceId = (folder?.deviceId ?? input.deviceId) as DesktopDeviceId | undefined;
        if (!resolvedDeviceId) throw AppError.validation({ deviceId: ['请指定目标桌面设备或授权目录'] });
        const device = await desktopRepository.findDeviceById(tx, ctx.tenantId, resolvedDeviceId);
        if (!device || device.status !== 'ACTIVE') throw AppError.desktopOffline('目标桌面设备不存在或已解绑');
        const effectiveStoreId = (folder?.storeId ?? device.storeId ?? null) as StoreId | null;
        if (ctx.role !== 'tenant_owner' && effectiveStoreId && ctx.storeId !== effectiveStoreId) {
          throw AppError.forbidden('无权触发其他门店设备的素材同步');
        }
        return { device, folder, effectiveStoreId };
      });

      const executionId = IdFactory.agentLedgerEntry();
      const batchId = IdFactory.desktopAssetSyncBatch();
      const understandMode = input.understandMode ?? 'LATEST_20';
      const ack = await deps.handsGateway.sendDispatch(ctx, {
        executionId: executionId as AgentLedgerEntryId,
        turnId: IdFactory.agentTurn() as AgentTurnId,
        idempotencyKey: `dsync_remote:${batchId}`,
        toolName: 'folder.sync',
        args: {
          deviceId: target.device.id,
          actionScope: 'DEVICE_LOCAL',
          actionCode: 'folder.sync',
          taskTitle: target.folder ? `同步目录「${target.folder.displayName}」` : '同步桌面授权素材目录',
          batchId,
          folderId: target.folder ? (target.folder.id as DesktopAssetFolderId) : null,
          understandMode,
          triggerSource: 'WEB_REMOTE',
        },
        timeoutMs: REMOTE_SYNC_TIMEOUT_MS,
      });
      if (!ack.accepted) {
        throw AppError.of({
          code: (ack.errorCode as never) ?? 'DESKTOP_REJECTED',
          httpStatus: 503,
          message: ack.errorMessage ?? '桌面端暂无法受理同步请求',
          retryable: true,
        });
      }

      await withTenantTransaction(deps.db, ctx.tenantId, async (tx) => {
        const exec = await desktopRepository.findLatestExecutionByLedgerId(tx, ctx.tenantId, executionId);
        await desktopAssetSyncRepo.ensureSyncBatch(tx, ctx.tenantId, {
          batchId,
          idempotencyKey: `dsync_remote:${batchId}`,
          deviceId: target.device.id as DesktopDeviceId,
          folderId: target.folder ? (target.folder.id as DesktopAssetFolderId) : null,
          storeId: target.effectiveStoreId,
          executionId: exec ? (exec.id as DesktopExecutionId) : null,
          triggerSource: 'WEB_REMOTE',
          understandMode,
        });
      });

      return { executionId, batchId, status: 'SYNCING' as const };
    },
  };
}

export type DesktopAssetSyncService = ReturnType<typeof createDesktopAssetSyncService>;
