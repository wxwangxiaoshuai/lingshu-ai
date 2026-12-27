import {
  AppError,
  PagedResult,
  PLATFORM_TENANT_ID,
  adminMemberStatusLabel,
  maskAuditMobile,
  type AdminMemberListItemDto,
  type AdminMemberListQuery,
  type AdminMemberSecretDto,
  type Logger,
  type TenantContext,
  type UserId,
} from '@lingshu/shared';
import {
  auditRepository,
  platformAdminRepository,
  withPlatformAdminTransaction,
  type LingShuDb,
  type UserRow,
} from '@lingshu/db';
import { generateReadableInitialPassword, hashPassword } from '../../infra/security/password.js';
import type { SessionStorePort } from '../../infra/session/session.store.js';

function toListItem(row: UserRow, actorUserId: UserId): AdminMemberListItemDto {
  return {
    id: row.id as UserId,
    displayName: row.displayName,
    mobileMasked: maskAuditMobile(row.mobile),
    status: row.status,
    statusLabel: adminMemberStatusLabel(row.status),
    createdAt: row.createdAt.toISOString(),
    isSelf: row.id === actorUserId,
  };
}

export function createAdminMembersService(deps: {
  readonly db: LingShuDb;
  readonly sessionStore: SessionStorePort;
  readonly logger: Logger;
}) {
  return {
    async list(actor: TenantContext, query: AdminMemberListQuery): Promise<PagedResult<AdminMemberListItemDto>> {
      const page = query.page ?? 1;
      const pageSize = query.pageSize ?? 20;
      return withPlatformAdminTransaction(deps.db, async (tx) => {
        const { rows, total } = await platformAdminRepository.listPlatform(tx, {
          q: query.q,
          status: query.status,
          page,
          pageSize,
        });
        return PagedResult.of(
          rows.map((row) => toListItem(row, actor.userId)),
          { page, pageSize, total },
        );
      });
    },

    async create(
      actor: TenantContext,
      input: { displayName: string; mobile: string },
    ): Promise<AdminMemberSecretDto> {
      const initialPassword = generateReadableInitialPassword();
      const passwordHash = await hashPassword(initialPassword);
      const created = await withPlatformAdminTransaction(deps.db, async (tx) => {
        const row = await platformAdminRepository.insertPlatform(tx, {
          mobile: input.mobile,
          displayName: input.displayName,
          passwordHash,
        });
        await auditRepository.append(tx, {
          tenantId: PLATFORM_TENANT_ID,
          actorUserId: actor.userId,
          action: 'admin.member.created',
          targetType: 'user',
          targetId: row.id,
          traceId: actor.traceId,
          clientIp: actor.clientIp ?? null,
          afterSnapshot: { displayName: row.displayName, status: row.status },
        });
        return row;
      });
      deps.logger.info(
        { traceId: actor.traceId, actorUserId: actor.userId, memberUserId: created.id },
        '已创建平台管理员账号',
      );
      return { member: toListItem(created, actor.userId), initialPassword };
    },

    async disable(actor: TenantContext, targetUserId: UserId): Promise<AdminMemberListItemDto> {
      if (targetUserId === actor.userId) throw AppError.forbidden('不能停用当前登录账号');
      const updated = await withPlatformAdminTransaction(deps.db, async (tx) => {
        // 先按固定顺序锁住全部正常管理员，再判断是否只剩最后一名
        const activeCount = await platformAdminRepository.lockActiveForUpdatePlatform(tx);
        const current = await platformAdminRepository.findByIdPlatform(tx, targetUserId);
        if (!current) throw AppError.notFound('该成员不存在');
        if (current.status === 'DISABLED') return current;
        if (activeCount <= 1) throw AppError.conflict('至少保留一名正常状态的管理员');
        const next = await platformAdminRepository.updateStatusPlatform(tx, targetUserId, 'DISABLED');
        if (!next) throw AppError.notFound('该成员不存在');
        await auditRepository.append(tx, {
          tenantId: PLATFORM_TENANT_ID,
          actorUserId: actor.userId,
          action: 'admin.member.disabled',
          targetType: 'user',
          targetId: next.id,
          traceId: actor.traceId,
          clientIp: actor.clientIp ?? null,
          beforeSnapshot: { displayName: current.displayName, status: current.status },
          afterSnapshot: { displayName: next.displayName, status: next.status },
        });
        return next;
      });
      await deps.sessionStore.revokeUserSessions('admin', updated.id as UserId);
      deps.logger.info(
        { traceId: actor.traceId, actorUserId: actor.userId, memberUserId: updated.id },
        '已停用平台管理员账号',
      );
      return toListItem(updated, actor.userId);
    },

    async enable(actor: TenantContext, targetUserId: UserId): Promise<AdminMemberListItemDto> {
      const updated = await withPlatformAdminTransaction(deps.db, async (tx) => {
        const current = await platformAdminRepository.findByIdForUpdatePlatform(tx, targetUserId);
        if (!current) throw AppError.notFound('该成员不存在');
        if (current.status === 'ACTIVE') return current;
        const next = await platformAdminRepository.updateStatusPlatform(tx, targetUserId, 'ACTIVE');
        if (!next) throw AppError.notFound('该成员不存在');
        await auditRepository.append(tx, {
          tenantId: PLATFORM_TENANT_ID,
          actorUserId: actor.userId,
          action: 'admin.member.enabled',
          targetType: 'user',
          targetId: next.id,
          traceId: actor.traceId,
          clientIp: actor.clientIp ?? null,
          beforeSnapshot: { displayName: current.displayName, status: current.status },
          afterSnapshot: { displayName: next.displayName, status: next.status },
        });
        return next;
      });
      deps.logger.info(
        { traceId: actor.traceId, actorUserId: actor.userId, memberUserId: updated.id },
        '已启用平台管理员账号',
      );
      return toListItem(updated, actor.userId);
    },

    async resetPassword(actor: TenantContext, targetUserId: UserId): Promise<AdminMemberSecretDto> {
      if (targetUserId === actor.userId) throw AppError.forbidden('请联系其他管理员重置当前账号密码');
      const initialPassword = generateReadableInitialPassword();
      const passwordHash = await hashPassword(initialPassword);
      const updated = await withPlatformAdminTransaction(deps.db, async (tx) => {
        const current = await platformAdminRepository.findByIdForUpdatePlatform(tx, targetUserId);
        if (!current) throw AppError.notFound('该成员不存在');
        const next = await platformAdminRepository.updatePasswordHashPlatform(tx, targetUserId, passwordHash);
        if (!next) throw AppError.notFound('该成员不存在');
        await auditRepository.append(tx, {
          tenantId: PLATFORM_TENANT_ID,
          actorUserId: actor.userId,
          action: 'admin.member.password_reset',
          targetType: 'user',
          targetId: next.id,
          traceId: actor.traceId,
          clientIp: actor.clientIp ?? null,
          afterSnapshot: { displayName: next.displayName, passwordReset: true },
        });
        return next;
      });
      await deps.sessionStore.revokeUserSessions('admin', updated.id as UserId);
      deps.logger.info(
        { traceId: actor.traceId, actorUserId: actor.userId, memberUserId: updated.id },
        '已重置平台管理员密码',
      );
      return { member: toListItem(updated, actor.userId), initialPassword };
    },
  };
}

export type AdminMembersService = ReturnType<typeof createAdminMembersService>;
