import type { DistributedLockPort } from '@lingshu/redis';
import type { Logger, PlanCode, StoreId, StoreStatus, TenantContext } from '@lingshu/shared';
import type { SessionStorePort } from '../../infra/session.store.js';
import type { StoreDataStorePort, StoreManageEntity } from './store.store.js';

export interface StoreManageItemDto {
  readonly id: StoreId;
  readonly name: string;
  readonly city: string;
  readonly address: string;
  readonly status: StoreStatus;
  readonly activeMemberCount: number;
  readonly totalMemberCount: number;
  readonly isPrimary: boolean;
  readonly createdAt: string;
}

export interface StoreQuotaSummaryDto {
  readonly activeCount: number;
  readonly maxStores: number;
  readonly planCode: PlanCode;
  readonly planName: string;
}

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
  lock: DistributedLockPort;
  logger: Logger;
}) {
  return {
    async listStores(ctx: TenantContext): Promise<{
      items: StoreManageItemDto[];
      quota: StoreQuotaSummaryDto;
    }> {
      const res = await deps.storeStore.listStoresWithQuota(ctx.tenantId);
      return {
        items: res.items.map((item, idx) => toDto(item, idx === 0)),
        quota: {
          activeCount: res.activeStoreCount,
          maxStores: res.quota.maxStores,
          planCode: res.quota.planCode,
          planName: res.quota.planName,
        },
      };
    },

    async createStore(
      ctx: TenantContext,
      input: { name: string; city?: string; address?: string },
    ): Promise<{ store: StoreManageItemDto }> {
      const created = await deps.lock.withLock(
        {
          target: { scope: 'tenant', tenantId: ctx.tenantId, resource: 'quota:stores' },
          ttlMs: 10_000,
          conflictMessage: '门店变更处理中，请稍后重试',
          traceId: ctx.traceId,
        },
        () => deps.storeStore.createStoreAtomic(ctx.tenantId, input),
      );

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
      const list = await deps.storeStore.listStoresWithQuota(ctx.tenantId);
      const isPrimary = list.items[0]?.id === updated.id;
      return { store: toDto(updated, isPrimary) };
    },

    async freezeStore(
      ctx: TenantContext,
      storeId: StoreId,
    ): Promise<{ store: StoreManageItemDto; revokedSessions: number }> {
      const result = await deps.lock.withLock(
        {
          target: { scope: 'tenant', tenantId: ctx.tenantId, resource: 'quota:stores' },
          ttlMs: 10_000,
          conflictMessage: '门店变更处理中，请稍后重试',
          traceId: ctx.traceId,
        },
        () => deps.storeStore.freezeStoreAtomic(ctx.tenantId, storeId),
      );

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

      const list = await deps.storeStore.listStoresWithQuota(ctx.tenantId);
      const isPrimary = list.items[0]?.id === result.store.id;
      return { store: toDto(result.store, isPrimary), revokedSessions };
    },

    async restoreStore(ctx: TenantContext, storeId: StoreId): Promise<{ store: StoreManageItemDto }> {
      const restored = await deps.lock.withLock(
        {
          target: { scope: 'tenant', tenantId: ctx.tenantId, resource: 'quota:stores' },
          ttlMs: 10_000,
          conflictMessage: '门店变更处理中，请稍后重试',
          traceId: ctx.traceId,
        },
        () => deps.storeStore.restoreStoreAtomic(ctx.tenantId, storeId),
      );

      const list = await deps.storeStore.listStoresWithQuota(ctx.tenantId);
      const isPrimary = list.items[0]?.id === restored.id;
      return { store: toDto(restored, isPrimary) };
    },

    async deleteStore(ctx: TenantContext, storeId: StoreId): Promise<{ deleted: true; storeId: StoreId }> {
      await deps.lock.withLock(
        {
          target: { scope: 'tenant', tenantId: ctx.tenantId, resource: 'quota:stores' },
          ttlMs: 10_000,
          conflictMessage: '门店变更处理中，请稍后重试',
          traceId: ctx.traceId,
        },
        () => deps.storeStore.softDeleteStoreAtomic(ctx.tenantId, storeId),
      );

      deps.logger.info(
        { traceId: ctx.traceId, tenantId: ctx.tenantId, storeId },
        '商家已软删除门店',
      );
      return { deleted: true, storeId };
    },
  };
}

export type StoreService = ReturnType<typeof createStoreService>;
