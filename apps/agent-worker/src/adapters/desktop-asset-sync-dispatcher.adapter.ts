import {
  desktopAssetSyncRepo,
  desktopRepository,
  withTenantTransaction,
  type LingShuDb,
} from '@lingshu/db';
import type { DesktopHandsGatewayPort } from '@lingshu/agent-runtime';
import type { RedisHandle } from '@lingshu/redis';
import {
  IdFactory,
  RedisKeys,
  type AgentLedgerEntryId,
  type AgentTurnId,
  type DesktopAssetFolderId,
  type DesktopAssetSyncBatchId,
  type DesktopExecutionId,
  type DesktopSyncUnderstandMode,
  type StoreId,
  type TenantContext,
} from '@lingshu/shared';
import type { DesktopAssetSyncDispatchPort } from '../system-packs/sys-assets.pack.js';

const SYNC_TIMEOUT_MS = 15 * 60_000;

export interface DesktopAssetSyncDispatcherDeps {
  readonly db: LingShuDb;
  readonly redis: RedisHandle['client'];
  readonly handsGateway: DesktopHandsGatewayPort;
}

/**
 * 922 总管家跨进程本机目录同步派发适配器（严禁直引 apps/api）：
 * 通过 @lingshu/agent-runtime 既有 Redis DesktopHandsGatewayPort 将 DEVICE_LOCAL folder.sync 路由至持连网关。
 */
export function createDesktopAssetSyncDispatcherAdapter(
  deps: DesktopAssetSyncDispatcherDeps,
): DesktopAssetSyncDispatchPort {
  return {
    async dispatchFolderSync(ctx: TenantContext, input) {
      const effectiveStoreId = ctx.role === 'tenant_owner' ? input.storeId : ctx.storeId;
      const snapshot = await withTenantTransaction(deps.db, ctx.tenantId, async (tx) => {
        const [devices, folders] = await Promise.all([
          desktopRepository.listDevices(tx, ctx.tenantId),
          desktopAssetSyncRepo.listFoldersByTenant(tx, ctx.tenantId),
        ]);
        const isOwner = ctx.role === 'tenant_owner';
        const visibleDevices = devices.filter(
          (d) => isOwner || d.storeId === null || (effectiveStoreId != null && d.storeId === effectiveStoreId),
        );
        const visibleDeviceIds = new Set(visibleDevices.map((d) => d.id));
        const visibleFolders = folders.filter(
          (f) =>
            visibleDeviceIds.has(f.deviceId) &&
            f.status === 'ACTIVE' &&
            (isOwner || f.scope === 'BRAND_SHARED' || (effectiveStoreId != null && f.storeId === effectiveStoreId)),
        );
        return { visibleDevices, visibleFolders };
      });

      if (snapshot.visibleDevices.length === 0) {
        return { dispatched: false, reasonZh: '当前尚未绑定可用的门店桌面端电脑，请先完成客户端绑定。' };
      }
      if (snapshot.visibleFolders.length === 0) {
        return {
          dispatched: false,
          reasonZh: '已绑定的电脑暂未授权素材文件夹，请先在桌面端点击「一键创建畅营家素材箱」或添加本机目录。',
        };
      }

      const targetFolder = input.folderId
        ? snapshot.visibleFolders.find((f) => f.id === input.folderId)
        : snapshot.visibleFolders[0];
      if (!targetFolder) {
        return { dispatched: false, reasonZh: '未找到指定授权目录或当前账号无权访问该门店目录。' };
      }

      const device = snapshot.visibleDevices.find((d) => d.id === targetFolder.deviceId);
      if (!device || device.paused) {
        return {
          dispatched: false,
          reasonZh: device?.paused
            ? `电脑「${device.deviceName}」当前已暂停接单，请先在桌面端恢复护航。`
            : '目标目录所属电脑当前不可用。',
        };
      }

      const onlineRaw = await deps.redis.get(RedisKeys.desktopOnline(ctx.tenantId, device.id));
      if (!onlineRaw) {
        return {
          dispatched: false,
          reasonZh: `电脑「${device.deviceName}」当前离线，请开机并保持畅营家桌面助手在线后重试。`,
        };
      }

      const batchId: DesktopAssetSyncBatchId = IdFactory.desktopAssetSyncBatch();
      const understandMode: DesktopSyncUnderstandMode = input.understandMode ?? 'LATEST_20';
      const ack = await deps.handsGateway.sendDispatch(ctx, {
        executionId: input.executionId as AgentLedgerEntryId,
        turnId: input.turnId as AgentTurnId,
        idempotencyKey: `dsync_chat:${input.executionId}`,
        toolName: 'folder.sync',
        args: {
          deviceId: device.id,
          actionScope: 'DEVICE_LOCAL',
          actionCode: 'folder.sync',
          taskTitle: `同步桌面目录「${targetFolder.displayName}」`,
          batchId,
          folderId: (input.folderId ?? targetFolder.id) as DesktopAssetFolderId,
          understandMode,
          triggerSource: 'AGENT_CHAT',
        },
        timeoutMs: SYNC_TIMEOUT_MS,
      });

      if (!ack.accepted) {
        return {
          dispatched: false,
          reasonZh: ack.errorMessage ?? '桌面端暂无法受理同步指令，请稍后重试。',
        };
      }

      const desktopExecId = await withTenantTransaction(deps.db, ctx.tenantId, async (tx) => {
        const exec = await desktopRepository.findLatestExecutionByLedgerId(tx, ctx.tenantId, input.executionId);
        await desktopAssetSyncRepo.ensureSyncBatch(tx, ctx.tenantId, {
          batchId,
          idempotencyKey: `dsync_chat:${input.executionId}`,
          deviceId: device.id as never,
          folderId: targetFolder.id as DesktopAssetFolderId,
          storeId: (targetFolder.storeId ?? device.storeId ?? null) as StoreId | null,
          executionId: exec ? (exec.id as DesktopExecutionId) : null,
          triggerSource: 'AGENT_CHAT',
          understandMode,
        });
        return exec?.id ?? input.executionId;
      });

      return {
        dispatched: true,
        desktopExecutionId: desktopExecId,
        batchId,
        folderId: targetFolder.id as DesktopAssetFolderId,
        deviceName: device.deviceName,
        folderName: targetFolder.displayName,
      };
    },
  };
}
