import { AppError, type Logger, type TenantContext, type TenantId, type TraceId, type UserId } from '@lingshu/shared';
import { credentialVersion, verifyPassword } from '../../infra/security/password.js';
import type { SessionRecord, SessionStorePort } from '../../infra/session/session.store.js';
import type { AuthIdentityUser } from '../../infra/session/auth-identity.js';
import { buildAdminPayload } from './domain/auth.rules.js';
import type { AdminSessionPayload, AuthDataStorePort } from './domain/auth.types.js';

export function createAdminAuthService(deps: {
  dataStore: AuthDataStorePort;
  sessionStore: SessionStorePort;
  logger: Logger;
}) {
  return {
    async loginAdminByPassword(input: {
      mobile: string;
      password: string;
      traceId: TraceId;
      clientIp?: string;
    }): Promise<{ session: SessionRecord; payload: AdminSessionPayload }> {
      const found = await deps.dataStore.findUserByMobile(input.mobile);
      if (!found || !(await verifyPassword(input.password, found.user.passwordHash))) {
        throw AppError.invalidCredentials('手机号或密码错误，请核对后重试');
      }
      if (found.user.role !== 'platform_admin') {
        throw AppError.forbidden('仅平台管理员可登录管理控制台');
      }
      if (found.user.status === 'DISABLED') {
        throw AppError.accountDisabled('当前管理员账号已停用，请联系系统管理员');
      }

      const session = await deps.sessionStore.createSession({
        scope: 'admin',
        userId: found.user.id,
        tenantId: found.user.tenantId,
        role: 'platform_admin',
        credentialVersion: credentialVersion(found.user.passwordHash),
      });

      await deps.dataStore.appendAuditLogPlatform({
        tenantId: found.user.tenantId,
        actorUserId: found.user.id,
        action: 'auth.admin.login_succeeded',
        targetType: 'user',
        targetId: found.user.id,
        traceId: input.traceId,
        clientIp: input.clientIp ?? null,
        afterSnapshot: { mode: 'password', result: 'succeeded' },
      });
      deps.logger.info({ traceId: input.traceId, adminUserId: found.user.id }, '平台管理员登录成功');
      return { session, payload: buildAdminPayload(found.user) };
    },

    getAdminMe(user: AuthIdentityUser): AdminSessionPayload {
      return buildAdminPayload(user);
    },

    async logoutAdmin(sid: string): Promise<boolean> {
      return deps.sessionStore.revokeSession('admin', sid);
    },

    async kickUserSessions(
      actor: TenantContext,
      targetUserId: UserId,
      reason?: string,
    ): Promise<{ userId: UserId; revokedSessions: number }> {
      const targetUser = await deps.dataStore.findUserByIdPlatform(targetUserId);
      if (!targetUser) throw AppError.notFound('目标账号不存在');

      const scope = targetUser.role === 'platform_admin' ? 'admin' : 'merchant';
      const revokedSessions = await deps.sessionStore.revokeUserSessions(scope, targetUser.id);

      await deps.dataStore.appendAuditLogPlatform({
        tenantId: targetUser.tenantId,
        actorUserId: actor.userId,
        action: 'auth.user.kick',
        targetType: 'user',
        targetId: targetUser.id,
        traceId: actor.traceId,
        clientIp: actor.clientIp ?? null,
        afterSnapshot: { revokedSessions, scope, reason: reason ?? '管理员手动强制下线' },
      });

      deps.logger.info(
        { traceId: actor.traceId, actorUserId: actor.userId, targetUserId: targetUser.id, revokedSessions },
        '管理员已强制下线单账号全部会话',
      );
      return { userId: targetUser.id, revokedSessions };
    },

    async kickTenantSessions(
      actor: TenantContext,
      targetTenantId: TenantId,
      reason?: string,
    ): Promise<{ tenantId: TenantId; revokedUsers: number; revokedSessions: number }> {
      const tenant = await deps.dataStore.findTenantByIdPlatform(targetTenantId);
      if (!tenant) throw AppError.notFound('目标租户不存在');

      const userIds = await deps.dataStore.listUserIdsByTenantPlatform(targetTenantId);
      const revokedSessions = await deps.sessionStore.revokeUsersSessions('merchant', userIds);

      await deps.dataStore.appendAuditLogPlatform({
        tenantId: targetTenantId,
        actorUserId: actor.userId,
        action: 'auth.tenant.kick',
        targetType: 'tenant',
        targetId: targetTenantId,
        traceId: actor.traceId,
        clientIp: actor.clientIp ?? null,
        afterSnapshot: {
          revokedUsers: userIds.length,
          revokedSessions,
          reason: reason ?? '管理员手动强制下线整租户',
        },
      });

      deps.logger.info(
        {
          traceId: actor.traceId,
          clientIp: actor.clientIp ?? null,
          actorUserId: actor.userId,
          targetTenantId,
          revokedUsers: userIds.length,
          revokedSessions,
        },
        '管理员已强制下线整租户全部活跃会话',
      );
      return { tenantId: targetTenantId, revokedUsers: userIds.length, revokedSessions };
    },
  };
}

export type AdminAuthService = ReturnType<typeof createAdminAuthService>;
