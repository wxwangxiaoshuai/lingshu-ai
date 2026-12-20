import { isSameStoreDemotion } from '@lingshu/shared';
import { credentialVersion } from '../infra/security/password.js';
import { pendingNotice, readNotices } from './password-notice.js';
import {
  teamInviteRepository,
  userRepository,
  withTenantTransaction,
  type LingShuDb,
  type TenantTx,
} from '@lingshu/db';
import { AppError, IdFactory, type StoreId, type TenantId, type UserId } from '@lingshu/shared';
import type { StoreQueryPort } from './store-query.port.js';
import type { TenantQueryPort } from './tenant-query.port.js';
import type { ProactiveRoutineRevocationPort } from './proactive-revocation.port.js';
import { applyMemberFilter, COPY_MOBILE_CONFLICT, isPgUniqueViolation } from './domain/team.rules.js';
import type { TeamDataStorePort, TeamMemberEntity } from './domain/team.types.js';

export type TeamMemberStoreMethods = Pick<
  TeamDataStorePort,
  | 'listMembers'
  | 'createSubAccountAtomic'
  | 'updateSubAccount'
  | 'disableSubAccount'
  | 'enableSubAccountAtomic'
  | 'resetSubAccountPassword'
  | 'countNonOwnerByStore'
  | 'listNonOwnerIdsByStore'
  | 'reassignOwnerStoreIfMatched'
  | 'countStoreMembersMap'
>;

export function createPgTeamMemberStore(
  db: LingShuDb,
  deps: {
    tenantQuery: TenantQueryPort;
    storeQuery: StoreQueryPort;
    proactiveRevocation?: ProactiveRoutineRevocationPort;
  },
): TeamMemberStoreMethods {
  return {
    async listMembers(tenantId, filter) {
      return withTenantTransaction(db, tenantId, async (tx) => {
        const storeMap = await deps.storeQuery.listStoresMap(tenantId, tx);
        const userRows = await userRepository.listByTenant(tx, tenantId);
        const pendingJoinRequestCount = await teamInviteRepository.countPendingJoinRequests(tx, tenantId);
        const versions = new Map(userRows.filter(u => u.role !== 'tenant_owner').map(u => [u.id, credentialVersion(u.passwordHash)]));
        const notices = await readNotices(tx, tenantId, versions);
        const allMembers: TeamMemberEntity[] = userRows.map((u) => {
          const st = u.storeId ? storeMap.get(u.storeId as StoreId) ?? null : null;
          return {
            id: u.id as UserId,
            passwordNotice: notices.get(u.id),
            tenantId: u.tenantId as TenantId,
            storeId: (u.storeId as StoreId | null) ?? null,
            storeName: st?.name ?? null,
            storeStatus: st?.status ?? null,
            mobile: u.mobile,
            displayName: u.displayName,
            role: u.role,
            status: u.status,
            createdAt: u.createdAt,
          };
        });

        return {
          items: applyMemberFilter(allMembers, filter),
          pendingJoinRequestCount,
        };
      });
    },

    async createSubAccountAtomic(tenantId, input, actor) {
      try {
        return await withTenantTransaction(db, tenantId, async (tx) => {

          const tenantName = await deps.tenantQuery.getTenantName(tenantId, tx);
          const store = await deps.storeQuery.findStoreBasic(tenantId, input.storeId, tx, true);
          if (!store || store.status !== 'ACTIVE') {
            throw AppError.validation({ storeId: ['请选择本企业下营业中的门店'] });
          }

          const created = await userRepository.createSubAccount(tx, {
            id: IdFactory.user(),
            tenantId,
            storeId: input.storeId,
            mobile: input.mobile,
            displayName: input.displayName,
            passwordHash: input.passwordHash,
            role: input.role,
          });

          return {
            recordDelivery: await pendingNotice(db, tx, tenantId, created.id as UserId, credentialVersion(input.passwordHash), actor),
            tenantName,
            member: {
              id: created.id as UserId,
              tenantId: created.tenantId as TenantId,
              storeId: created.storeId as StoreId,
              storeName: store.name,
              storeStatus: store.status,
              mobile: created.mobile,
              displayName: created.displayName,
              role: created.role,
              status: created.status,
              createdAt: created.createdAt,
            },
          };
        });
      } catch (err) {
        if (err instanceof AppError) throw err;
        if (isPgUniqueViolation(err)) throw AppError.conflict(COPY_MOBILE_CONFLICT);
        throw err;
      }
    },

    async updateSubAccount(tenantId, userId, input) {
      return withTenantTransaction(db, tenantId, async (tx) => {
        const existing = await userRepository.findById(tx, tenantId, userId);
        if (!existing) throw AppError.notFound('目标成员不存在');
        if (existing.role === 'tenant_owner' || existing.role === 'platform_admin') {
          throw AppError.forbidden('不可修改企业主理人账号');
        }

        const targetStoreId = input.storeId ?? (existing.storeId as StoreId | null);
        const st = targetStoreId ? await deps.storeQuery.findStoreBasic(tenantId, targetStoreId, tx, true) : null;
        if (input.storeId && (!st || st.status !== 'ACTIVE')) {
          throw AppError.validation({ storeId: ['请选择本企业下营业中的门店'] });
        }

        const roleChanged = input.role !== undefined && input.role !== existing.role;
        const storeChanged = input.storeId !== undefined && input.storeId !== existing.storeId;
        const row = (await userRepository.updateSubAccount(tx, tenantId, userId, input)) ?? existing;

        if ((roleChanged || storeChanged) && deps.proactiveRevocation) {
          await deps.proactiveRevocation.revokeOnMemberChangeInTx(tx, tenantId, {
            userId,
            changeKind: roleChanged ? 'ROLE_CHANGED' : 'STORE_CHANGED',
            newRole: row.role,
            newStoreId: (row.storeId as StoreId | null) ?? null,
          });
        }

        return {
          // 同店降权在每次请求按最新角色核验，调店和升权仍需重新登录。
          shouldRevokeSessions: storeChanged || (roleChanged &&
            !isSameStoreDemotion(existing.role, input.role ?? existing.role, storeChanged)),
          member: {
            id: row.id as UserId,
            tenantId: row.tenantId as TenantId,
            storeId: (row.storeId as StoreId | null) ?? null,
            storeName: st?.name ?? null,
            storeStatus: st?.status ?? null,
            mobile: row.mobile,
            displayName: row.displayName,
            role: row.role,
            status: row.status,
            createdAt: row.createdAt,
          },
        };
      });
    },

    async disableSubAccount(tenantId, userId) {
      return withTenantTransaction(db, tenantId, async (tx) => {
        const existing = await userRepository.findById(tx, tenantId, userId);
        if (!existing) throw AppError.notFound('目标成员不存在');
        if (existing.role === 'tenant_owner' || existing.role === 'platform_admin') {
          throw AppError.forbidden('不可停用企业主理人账号');
        }
        const updated = (await userRepository.updateStatus(tx, tenantId, userId, 'DISABLED')) ?? existing;
        if (deps.proactiveRevocation) {
          await deps.proactiveRevocation.revokeOnMemberChangeInTx(tx, tenantId, {
            userId,
            changeKind: 'DISABLED',
          });
        }
        const st = updated.storeId
          ? await deps.storeQuery.findStoreBasic(tenantId, updated.storeId as StoreId, tx)
          : null;
        return {
          id: updated.id as UserId,
          tenantId: updated.tenantId as TenantId,
          storeId: (updated.storeId as StoreId | null) ?? null,
          storeName: st?.name ?? null,
          storeStatus: st?.status ?? null,
          mobile: updated.mobile,
          displayName: updated.displayName,
          role: updated.role,
          status: updated.status,
          createdAt: updated.createdAt,
        };
      });
    },

    async enableSubAccountAtomic(tenantId, userId) {
      return withTenantTransaction(db, tenantId, async (tx) => {

        const existing = await userRepository.findById(tx, tenantId, userId);
        if (!existing) throw AppError.notFound('目标成员不存在');
        if (existing.role === 'tenant_owner' || existing.role === 'platform_admin') {
          throw AppError.forbidden('不可操作企业主理人账号');
        }

        const st = existing.storeId
          ? await deps.storeQuery.findStoreBasic(tenantId, existing.storeId as StoreId, tx, true)
          : null;
        if (!st || st.status !== 'ACTIVE') {
          throw AppError.conflict('该成员所属门店已冻结，请先编辑将其调整至营业中门店后再启用');
        }

        const buildEntity = (status: typeof existing.status): TeamMemberEntity => ({
          id: existing.id as UserId,
          tenantId: existing.tenantId as TenantId,
          storeId: (existing.storeId as StoreId | null) ?? null,
          storeName: st.name,
          storeStatus: st.status,
          mobile: existing.mobile,
          displayName: existing.displayName,
          role: existing.role,
          status,
          createdAt: existing.createdAt,
        });

        if (existing.status === 'ACTIVE') return buildEntity('ACTIVE');

        const updated = (await userRepository.updateStatus(tx, tenantId, userId, 'ACTIVE')) ?? existing;
        return buildEntity(updated.status);
      });
    },

    async resetSubAccountPassword(tenantId, userId, passwordHash, actor) {
      return withTenantTransaction(db, tenantId, async (tx) => {
        const existing = await userRepository.findById(tx, tenantId, userId);
        if (!existing) throw AppError.notFound('目标成员不存在');
        if (existing.role === 'tenant_owner' || existing.role === 'platform_admin') {
          throw AppError.forbidden('不可重置企业主理人密码');
        }
        await userRepository.updatePasswordHash(tx, tenantId, userId, passwordHash);
        const recordDelivery = await pendingNotice(db, tx, tenantId, userId, credentialVersion(passwordHash), actor);
        return { userId: existing.id as UserId, mobile: existing.mobile, recordDelivery };
      });
    },

    countNonOwnerByStore: (tenantId, storeId, tx) =>
      tx
        ? userRepository.countNonOwnerByStore(tx as TenantTx, tenantId, storeId)
        : withTenantTransaction(db, tenantId, (curTx) =>
            userRepository.countNonOwnerByStore(curTx, tenantId, storeId),
          ),

    listNonOwnerIdsByStore: (tenantId, storeId, tx) =>
      tx
        ? userRepository.listNonOwnerIdsByStore(tx as TenantTx, tenantId, storeId)
        : withTenantTransaction(db, tenantId, (curTx) =>
            userRepository.listNonOwnerIdsByStore(curTx, tenantId, storeId),
          ),

    reassignOwnerStoreIfMatched: (tenantId, deletedStoreId, nextStoreId, tx) =>
      tx
        ? userRepository.reassignOwnerStoreIfMatched(tx as TenantTx, tenantId, deletedStoreId, nextStoreId)
        : withTenantTransaction(db, tenantId, (curTx) =>
            userRepository.reassignOwnerStoreIfMatched(curTx, tenantId, deletedStoreId, nextStoreId),
          ),

    async countStoreMembersMap(tenantId, tx) {
      const exec = async (curTx: TenantTx) => {
        const rows = await userRepository.listByTenant(curTx, tenantId);
        const map = new Map<StoreId, { active: number; total: number }>();
        for (const u of rows) {
          if (!u.storeId || (u.role !== 'store_manager' && u.role !== 'store_operator')) continue;
          const sid = u.storeId as StoreId;
          const cur = map.get(sid) ?? { active: 0, total: 0 };
          cur.total += 1;
          if (u.status === 'ACTIVE') cur.active += 1;
          map.set(sid, cur);
        }
        return map;
      };
      return tx ? exec(tx as TenantTx) : withTenantTransaction(db, tenantId, exec);
    },
  };
}
