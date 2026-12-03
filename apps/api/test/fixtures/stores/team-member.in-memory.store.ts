import {
  AppError,
  IdFactory,
  type StoreId,
  type TenantId,
  type UserId,
  type UserRole,
  type UserStatus,
} from '@lingshu/shared';
import type { InMemoryDatabaseState } from '../in-memory-db.js';
import type { StoreQueryPort } from '../../../src/modules/store/store-query.port.js';
import type { TenantQueryPort } from '../../../src/modules/tenant/tenant-query.port.js';
import { applyMemberFilter, COPY_MOBILE_CONFLICT } from '../../../src/modules/../../src/modules/team/domain/team.rules.js';
import type { TeamMemberEntity } from '../../../src/modules/../../src/modules/team/domain/team.types.js';
import type { TeamMemberStoreMethods } from '../../../src/modules/../../src/modules/team/team-member.store.js';

export function createInMemoryTeamMemberStore(
  state: InMemoryDatabaseState,
  deps: { tenantQuery: TenantQueryPort; storeQuery: StoreQueryPort },
): TeamMemberStoreMethods {
  function countActiveSubAccounts(tenantId: TenantId): number {
    return [...state.users.values()].filter(
      (u) =>
        u.tenantId === tenantId &&
        u.status === 'ACTIVE' &&
        (u.role === 'store_manager' || u.role === 'store_operator'),
    ).length;
  }

  async function toMember(u: {
    id: UserId;
    tenantId: TenantId;
    storeId: StoreId | null;
    mobile: string;
    displayName: string;
    role: UserRole;
    status: UserStatus;
    createdAt: Date;
  }): Promise<TeamMemberEntity> {
    const st = u.storeId ? await deps.storeQuery.findStoreBasic(u.tenantId, u.storeId) : null;
    return {
      id: u.id,
      tenantId: u.tenantId,
      storeId: u.storeId,
      storeName: st?.name ?? null,
      storeStatus: st?.status ?? null,
      mobile: u.mobile,
      displayName: u.displayName,
      role: u.role,
      status: u.status,
      createdAt: u.createdAt,
    };
  }

  return {
    async listMembersWithQuota(tenantId, filter) {
      const [{ quota }, storeMap] = await Promise.all([
        deps.tenantQuery.getTenantQuota(tenantId),
        deps.storeQuery.listStoresMap(tenantId),
      ]);
      const all: TeamMemberEntity[] = [...state.users.values()]
        .filter((u) => u.tenantId === tenantId)
        .sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime())
        .map((u) => {
          const st = u.storeId ? storeMap.get(u.storeId) ?? null : null;
          return {
            id: u.id,
            tenantId: u.tenantId,
            storeId: u.storeId,
            storeName: st?.name ?? null,
            storeStatus: st?.status ?? null,
            mobile: u.mobile,
            displayName: u.displayName,
            role: u.role,
            status: u.status,
            createdAt: u.createdAt,
          };
        });
      const activeSubAccountCount = countActiveSubAccounts(tenantId);
      const pendingJoinRequestCount = [...state.teamJoinRequests.values()].filter(
        (r) => r.tenantId === tenantId && r.status === 'PENDING',
      ).length;
      return {
        items: applyMemberFilter(all, filter),
        quota,
        activeSubAccountCount,
        pendingJoinRequestCount,
      };
    },

    async createSubAccountAtomic(tenantId, input) {
      const { tenantName, quota } = await deps.tenantQuery.getTenantQuotaForUpdate(tenantId);
      const st = await deps.storeQuery.findStoreBasic(tenantId, input.storeId);
      if (!st || st.status !== 'ACTIVE') {
        throw AppError.validation({ storeId: ['请选择本企业下营业中的门店'] });
      }
      const activeSubCount = countActiveSubAccounts(tenantId);
      if (activeSubCount >= quota.maxSubAccounts) {
        throw AppError.quotaExceeded({
          resource: 'sub_accounts',
          current: activeSubCount,
          limit: quota.maxSubAccounts,
          planCode: quota.planCode,
          message: `当前套餐最多支持 ${quota.maxSubAccounts} 名启用中子账号，请升级套餐或增购子账号配额。`,
        });
      }
      if ([...state.users.values()].some((u) => u.mobile === input.mobile)) {
        throw AppError.conflict(COPY_MOBILE_CONFLICT);
      }

      const now = new Date();
      const userRec = {
        id: IdFactory.user(),
        tenantId,
        storeId: input.storeId,
        mobile: input.mobile,
        displayName: input.displayName,
        passwordHash: input.passwordHash,
        role: input.role as UserRole,
        status: 'ACTIVE' as UserStatus,
        createdAt: now,
        updatedAt: now,
      };
      state.users.set(userRec.id, userRec);
      return { member: await toMember(userRec), tenantName };
    },

    async updateSubAccount(tenantId, userId, input) {
      const existing = state.users.get(userId);
      if (!existing || existing.tenantId !== tenantId) throw AppError.notFound('目标成员不存在');
      if (existing.role === 'tenant_owner' || existing.role === 'platform_admin') {
        throw AppError.forbidden('不可修改企业主理人账号');
      }
      if (input.storeId) {
        const st = await deps.storeQuery.findStoreBasic(tenantId, input.storeId);
        if (!st || st.status !== 'ACTIVE') {
          throw AppError.validation({ storeId: ['请选择本企业下营业中的门店'] });
        }
      }
      const roleChanged = input.role !== undefined && input.role !== existing.role;
      const storeChanged = input.storeId !== undefined && input.storeId !== existing.storeId;
      if (input.displayName !== undefined) existing.displayName = input.displayName;
      if (input.role !== undefined) existing.role = input.role;
      if (input.storeId !== undefined) existing.storeId = input.storeId;
      existing.updatedAt = new Date();

      return { member: await toMember(existing), shouldRevokeSessions: roleChanged || storeChanged };
    },

    async disableSubAccount(tenantId, userId) {
      const existing = state.users.get(userId);
      if (!existing || existing.tenantId !== tenantId) throw AppError.notFound('目标成员不存在');
      if (existing.role === 'tenant_owner' || existing.role === 'platform_admin') {
        throw AppError.forbidden('不可停用企业主理人账号');
      }
      existing.status = 'DISABLED';
      existing.updatedAt = new Date();
      return toMember(existing);
    },

    async enableSubAccountAtomic(tenantId, userId) {
      const { quota } = await deps.tenantQuery.getTenantQuotaForUpdate(tenantId);
      const existing = state.users.get(userId);
      if (!existing || existing.tenantId !== tenantId) throw AppError.notFound('目标成员不存在');
      if (existing.role === 'tenant_owner' || existing.role === 'platform_admin') {
        throw AppError.forbidden('不可操作企业主理人账号');
      }
      const st = existing.storeId ? await deps.storeQuery.findStoreBasic(tenantId, existing.storeId) : null;
      if (!st || st.status !== 'ACTIVE') {
        throw AppError.conflict('该成员所属门店已冻结，请先编辑将其调整至营业中门店后再启用');
      }
      if (existing.status === 'ACTIVE') return toMember(existing);

      const activeSubCount = countActiveSubAccounts(tenantId);
      if (activeSubCount >= quota.maxSubAccounts) {
        throw AppError.quotaExceeded({
          resource: 'sub_accounts',
          current: activeSubCount,
          limit: quota.maxSubAccounts,
          planCode: quota.planCode,
          message: `当前套餐最多支持 ${quota.maxSubAccounts} 名启用中子账号，请升级套餐或增购子账号配额。`,
        });
      }
      existing.status = 'ACTIVE';
      existing.updatedAt = new Date();
      return toMember(existing);
    },

    async resetSubAccountPassword(tenantId, userId, passwordHash) {
      const existing = state.users.get(userId);
      if (!existing || existing.tenantId !== tenantId) throw AppError.notFound('目标成员不存在');
      if (existing.role === 'tenant_owner' || existing.role === 'platform_admin') {
        throw AppError.forbidden('不可重置企业主理人密码');
      }
      existing.passwordHash = passwordHash;
      existing.updatedAt = new Date();
      return { userId: existing.id, mobile: existing.mobile };
    },

    async countNonOwnerByStore(tenantId, storeId) {
      return [...state.users.values()].filter(
        (u) =>
          u.tenantId === tenantId &&
          u.storeId === storeId &&
          (u.role === 'store_manager' || u.role === 'store_operator'),
      ).length;
    },

    async listNonOwnerIdsByStore(tenantId, storeId) {
      return [...state.users.values()]
        .filter(
          (u) =>
            u.tenantId === tenantId &&
            u.storeId === storeId &&
            (u.role === 'store_manager' || u.role === 'store_operator'),
        )
        .map((u) => u.id);
    },

    async reassignOwnerStoreIfMatched(tenantId, deletedStoreId, nextStoreId) {
      const now = new Date();
      for (const u of state.users.values()) {
        if (u.tenantId === tenantId && u.role === 'tenant_owner' && u.storeId === deletedStoreId) {
          u.storeId = nextStoreId;
          u.updatedAt = now;
        }
      }
    },

    async countStoreMembersMap(tenantId) {
      const map = new Map<StoreId, { active: number; total: number }>();
      for (const u of state.users.values()) {
        if (u.tenantId !== tenantId || !u.storeId) continue;
        if (u.role !== 'store_manager' && u.role !== 'store_operator') continue;
        const cur = map.get(u.storeId) ?? { active: 0, total: 0 };
        cur.total += 1;
        if (u.status === 'ACTIVE') cur.active += 1;
        map.set(u.storeId, cur);
      }
      return map;
    },
  };
}
