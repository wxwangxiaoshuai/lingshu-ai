import type { Logger, StoreId, TenantContext } from '@lingshu/shared';
import type { SessionStorePort } from '../infra/session/session.store.js';
import type {
  StoreDataStorePort,
  StoreManageEntity,
  StoreManageItemDto,
} from './domain/store.types.js';

function toDto(entity: StoreManageEntity, isPrimary: boolean): StoreManageItemDto {
  return {
    id: entity.id,
    name: entity.name,
    city: entity.city,
    address: entity.address,
    status: entity.status,
    activeMemberCount: entity.activeMemberCount,
    totalMemberCount: entity.totalMemberCount,
    isPrimary,
    createdAt: entity.createdAt.toISOString(),
  };
}

export function createStoreService(deps: {
  storeStore: StoreDataStorePort;
  sessionStore: SessionStorePort;
  logger: Logger;
}) {
  return {
    async listStores(ctx: TenantContext): Promise<{
      items: StoreManageItemDto[];
      activeCount: number;
    }> {
      const res = await deps.storeStore.listStores(ctx.tenantId);
      return {
        items: res.items.map((item, idx) => toDto(item, idx === 0)),
        activeCount: res.activeStoreCount,
      };
    },

    async createStore(
      ctx: TenantContext,
      input: { name: string; city?: string; address?: string },
    ): Promise<{ store: StoreManageItemDto }> {
      const created = await deps.storeStore.createStoreAtomic(ctx.tenantId, input);

      deps.logger.info(
        { traceId: ctx.traceId, tenantId: ctx.tenantId, storeId: created.id },
        '商家新建门店成功',
      );
      return { store: toDto(created, false) };
    },

    async updateStore(
      ctx: TenantContext,
      storeId: StoreId,
      input: { name: string; city?: string; address?: string },
    ): Promise<{ store: StoreManageItemDto }> {
      const updated = await deps.storeStore.updateStore(ctx.tenantId, storeId, input);
      const list = await deps.storeStore.listStores(ctx.tenantId);
      const isPrimary = list.items[0]?.id === updated.id;
      return { store: toDto(updated, isPrimary) };
    },

    async freezeStore(
      ctx: TenantContext,
      storeId: StoreId,
    ): Promise<{ store: StoreManageItemDto; revokedSessions: number }> {
      const result = await deps.storeStore.freezeStoreAtomic(ctx.tenantId, storeId);

      const revokedSessions =
        result.affectedUserIds.length > 0
          ? await deps.sessionStore.revokeUsersSessions('merchant', result.affectedUserIds)
          : 0;

      deps.logger.info(
        {
          traceId: ctx.traceId,
          tenantId: ctx.tenantId,
          storeId,
          affectedUsers: result.affectedUserIds.length,
          revokedSessions,
        },
        '商家已冻结门店并强踢绑定员工会话',
      );

      const list = await deps.storeStore.listStores(ctx.tenantId);
      const isPrimary = list.items[0]?.id === result.store.id;
      return { store: toDto(result.store, isPrimary), revokedSessions };
    },

    async restoreStore(ctx: TenantContext, storeId: StoreId): Promise<{ store: StoreManageItemDto }> {
      const restored = await deps.storeStore.restoreStoreAtomic(ctx.tenantId, storeId);

      const list = await deps.storeStore.listStores(ctx.tenantId);
      const isPrimary = list.items[0]?.id === restored.id;
      return { store: toDto(restored, isPrimary) };
    },

    async deleteStore(ctx: TenantContext, storeId: StoreId): Promise<{ deleted: true; storeId: StoreId }> {
      await deps.storeStore.softDeleteStoreAtomic(ctx.tenantId, storeId);

      deps.logger.info(
        { traceId: ctx.traceId, tenantId: ctx.tenantId, storeId },
        '商家已软删除门店',
      );
      return { deleted: true, storeId };
    },
  };
}

export type StoreService = ReturnType<typeof createStoreService>;
