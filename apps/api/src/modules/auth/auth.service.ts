import {
  AppError,
  ROLE_PERMISSIONS,
  type Logger,
  type PermissionCode,
  type SmsScene,
  type StoreId,
  type StoreStatus,
  type TenantContext,
  type TenantId,
  type TenantIndustry,
  type TenantStatus,
  type TraceId,
  type UserId,
  type UserRole,
} from '@lingshu/shared';
import type { AuthDataStorePort, AuthStoreEntity, AuthTenantEntity, AuthUserEntity } from './auth.store.js';
import { hashPassword, isStrongPassword, verifyPassword } from './password.js';
import type { SessionRecord, SessionStorePort } from './session.store.js';
import { maskMobile } from './sms.port.js';
import type { SmsService } from './sms.service.js';

export interface StoreSummaryDto {
  readonly id: StoreId;
  readonly name: string;
  readonly city: string;
  readonly address: string;
  readonly status: StoreStatus;
}

export interface MerchantSessionPayload {
  readonly user: {
    readonly id: UserId;
    readonly mobile: string;
    readonly displayName: string;
    readonly role: UserRole;
    readonly storeId?: StoreId;
  };
  readonly tenant: {
    readonly id: TenantId;
    readonly name: string;
    readonly industry: string;
    readonly status: TenantStatus;
  };
  readonly stores: readonly StoreSummaryDto[];
  readonly currentStoreId?: StoreId;
  readonly permissions: readonly PermissionCode[];
}

export interface AdminSessionPayload {
  readonly user: {
    readonly id: UserId;
    readonly mobile: string;
    readonly displayName: string;
    readonly role: 'platform_admin';
  };
  readonly tenantId: TenantId;
  readonly permissions: readonly PermissionCode[];
}

function toStoreSummary(store: AuthStoreEntity): StoreSummaryDto {
  return {
    id: store.id,
    name: store.name,
    city: store.city,
    address: store.address,
    status: store.status,
  };
}

function filterAccessibleStores(user: AuthUserEntity, allActiveStores: readonly AuthStoreEntity[]): StoreSummaryDto[] {
  if (user.role === 'tenant_owner') {
    return allActiveStores.map(toStoreSummary);
  }
  return allActiveStores.filter((s) => s.id === user.storeId).map(toStoreSummary);
}

function buildMerchantPayload(
  user: AuthUserEntity,
  tenant: AuthTenantEntity,
  allActiveStores: readonly AuthStoreEntity[],
  currentStoreId?: StoreId,
): MerchantSessionPayload {
  const stores = filterAccessibleStores(user, allActiveStores);
  const resolvedStoreId = currentStoreId ?? user.storeId ?? stores[0]?.id;
  return {
    user: {
      id: user.id,
      mobile: maskMobile(user.mobile),
      displayName: user.displayName,
      role: user.role,
      storeId: user.storeId ?? undefined,
    },
    tenant: {
      id: tenant.id,
      name: tenant.name,
      industry: tenant.industry,
      status: tenant.status,
    },
    stores,
    currentStoreId: resolvedStoreId,
    permissions: ROLE_PERMISSIONS[user.role],
  };
}

function buildAdminPayload(user: AuthUserEntity): AdminSessionPayload {
  return {
    user: {
      id: user.id,
      mobile: maskMobile(user.mobile),
      displayName: user.displayName,
      role: 'platform_admin',
    },
    tenantId: user.tenantId,
    permissions: ROLE_PERMISSIONS.platform_admin,
  };
}

export function createAuthService(deps: {
  dataStore: AuthDataStorePort;
  sessionStore: SessionStorePort;
  smsService: SmsService;
  logger: Logger;
}) {
  function assertMerchantActive(user: AuthUserEntity, tenant: AuthTenantEntity | null): AuthTenantEntity {
    if (user.role === 'platform_admin') {
      throw AppError.forbidden('管理端账号请从管理控制台登录');
    }
    if (user.status === 'DISABLED') {
      throw AppError.accountDisabled('当前账号已停用，请联系管理员');
    }
    if (!tenant || tenant.status === 'ARCHIVED') {
      throw AppError.forbidden('当前企业账号已归档，无法登录');
    }
    return tenant;
  }

  return {
    async sendMerchantSms(input: {
      mobile: string;
      scene: SmsScene;
      clientIp: string;
      traceId: TraceId;
    }): Promise<{ cooldownSeconds: 60 }> {
      const existing = await deps.dataStore.findUserByMobile(input.mobile);

      if (input.scene === 'register') {
        if (existing) {
          throw AppError.conflict('该手机号已注册，请直接登录');
        }
      } else {
        if (!existing) {
          throw AppError.notFound('该手机号尚未注册，请先注册企业账号');
        }
        if (existing.user.role === 'platform_admin') {
          throw AppError.forbidden('管理端账号不支持短信验证码操作');
        }
        if (existing.user.status === 'DISABLED') {
          throw AppError.accountDisabled('当前账号已停用，请联系管理员');
        }
      }

      return deps.smsService.sendVerificationCode(input);
    },

    async registerMerchant(input: {
      mobile: string;
      code: string;
      password: string;
      companyName: string;
      displayName: string;
      industry: TenantIndustry;
      traceId: TraceId;
    }): Promise<{ session: SessionRecord; payload: MerchantSessionPayload }> {
      if (!isStrongPassword(input.password)) {
        throw AppError.validation({ password: ['密码需为 8~32 位，且同时包含字母和数字'] });
      }

      await deps.smsService.verifyAndConsumeCode({
        mobile: input.mobile,
        scene: 'register',
        code: input.code,
      });

      const passwordHash = await hashPassword(input.password);
      const { tenant, store, user } = await deps.dataStore.registerMerchantAtomic({
        mobile: input.mobile,
        passwordHash,
        companyName: input.companyName,
        displayName: input.displayName,
        industry: input.industry,
      });

      const session = await deps.sessionStore.createSession({
        scope: 'merchant',
        userId: user.id,
        tenantId: tenant.id,
        role: user.role,
        storeId: store.id,
      });

      deps.logger.info(
        { traceId: input.traceId, tenantId: tenant.id, userId: user.id, mobile: maskMobile(input.mobile) },
        '商家自助注册成功并已自动签发会话',
      );

      return {
        session,
        payload: buildMerchantPayload(user, tenant, [store], store.id),
      };
    },

    async loginMerchantByPassword(input: {
      mobile: string;
      password: string;
      traceId: TraceId;
    }): Promise<{ session: SessionRecord; payload: MerchantSessionPayload }> {
      const found = await deps.dataStore.findUserByMobile(input.mobile);
      if (!found) {
        throw AppError.invalidCredentials('手机号或密码错误，请核对后重试');
      }

      // P2-1：先核验密码再判断跨端/停用状态，防止无密码枚举平台管理员手机号
      const ok = await verifyPassword(input.password, found.user.passwordHash);
      if (!ok) {
        throw AppError.invalidCredentials('手机号或密码错误，请核对后重试');
      }

      const tenant = assertMerchantActive(found.user, found.tenant);

      const stores = await deps.dataStore.listActiveStores(tenant.id);
      const session = await deps.sessionStore.createSession({
        scope: 'merchant',
        userId: found.user.id,
        tenantId: tenant.id,
        role: found.user.role,
        storeId: found.user.storeId ?? stores[0]?.id,
      });

      deps.logger.info(
        { traceId: input.traceId, tenantId: tenant.id, userId: found.user.id, mode: 'password' },
        '商家密码登录成功',
      );

      return {
        session,
        payload: buildMerchantPayload(found.user, tenant, stores),
      };
    },

    async loginMerchantBySms(input: {
      mobile: string;
      code: string;
      traceId: TraceId;
    }): Promise<{ session: SessionRecord; payload: MerchantSessionPayload }> {
      await deps.smsService.verifyAndConsumeCode({
        mobile: input.mobile,
        scene: 'login',
        code: input.code,
      });

      const found = await deps.dataStore.findUserByMobile(input.mobile);
      if (!found) {
        throw AppError.notFound('该手机号尚未注册，请先注册企业账号');
      }

      const tenant = assertMerchantActive(found.user, found.tenant);
      const stores = await deps.dataStore.listActiveStores(tenant.id);
      const session = await deps.sessionStore.createSession({
        scope: 'merchant',
        userId: found.user.id,
        tenantId: tenant.id,
        role: found.user.role,
        storeId: found.user.storeId ?? stores[0]?.id,
      });

      deps.logger.info(
        { traceId: input.traceId, tenantId: tenant.id, userId: found.user.id, mode: 'sms' },
        '商家短信验证码登录成功',
      );

      return {
        session,
        payload: buildMerchantPayload(found.user, tenant, stores),
      };
    },

    async resetMerchantPassword(input: {
      mobile: string;
      code: string;
      newPassword: string;
      traceId: TraceId;
    }): Promise<{ revokedSessions: number }> {
      if (!isStrongPassword(input.newPassword)) {
        throw AppError.validation({ newPassword: ['密码需为 8~32 位，且同时包含字母和数字'] });
      }

      const found = await deps.dataStore.findUserByMobile(input.mobile);
      if (!found) {
        throw AppError.notFound('该手机号尚未注册');
      }
      if (found.user.role === 'platform_admin') {
        throw AppError.forbidden('管理端账号不支持自助找回密码，请联系系统管理员');
      }
      if (found.user.status === 'DISABLED') {
        throw AppError.accountDisabled('当前账号已停用，请联系管理员');
      }

      await deps.smsService.verifyAndConsumeCode({
        mobile: input.mobile,
        scene: 'reset_password',
        code: input.code,
      });

      const nextHash = await hashPassword(input.newPassword);
      await deps.dataStore.updatePasswordHash(found.user.tenantId, found.user.id, nextHash);
      const revokedSessions = await deps.sessionStore.revokeUserSessions('merchant', found.user.id);

      deps.logger.info(
        { traceId: input.traceId, tenantId: found.user.tenantId, userId: found.user.id, revokedSessions },
        '商家密码已重置并吊销全部旧会话',
      );

      return { revokedSessions };
    },

    async getMerchantMe(input: {
      user: AuthUserEntity;
      tenant: AuthTenantEntity;
      activeStores: readonly AuthStoreEntity[];
      currentStoreId?: StoreId;
    }): Promise<MerchantSessionPayload> {
      return buildMerchantPayload(input.user, input.tenant, input.activeStores, input.currentStoreId);
    },

    async logoutMerchant(sid: string): Promise<boolean> {
      return deps.sessionStore.revokeSession('merchant', sid);
    },

    async listMerchantStores(input: {
      user: AuthUserEntity;
      activeStores: readonly AuthStoreEntity[];
    }): Promise<StoreSummaryDto[]> {
      return filterAccessibleStores(input.user, input.activeStores);
    },

    async createMerchantStore(
      ctx: TenantContext,
      input: { name: string; city?: string; address?: string },
    ): Promise<StoreSummaryDto> {
      const store = await deps.dataStore.createStore(ctx.tenantId, input);
      return toStoreSummary(store);
    },

    async loginAdminByPassword(input: {
      mobile: string;
      password: string;
      traceId: TraceId;
    }): Promise<{ session: SessionRecord; payload: AdminSessionPayload }> {
      const found = await deps.dataStore.findUserByMobile(input.mobile);
      if (!found) {
        throw AppError.invalidCredentials('手机号或密码错误，请核对后重试');
      }

      // P2-1：先核验密码再判断角色与停用状态，防止枚举账号
      const ok = await verifyPassword(input.password, found.user.passwordHash);
      if (!ok) {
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
      });

      deps.logger.info({ traceId: input.traceId, adminUserId: found.user.id }, '平台管理员登录成功');

      return {
        session,
        payload: buildAdminPayload(found.user),
      };
    },

    getAdminMe(user: AuthUserEntity): AdminSessionPayload {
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
      if (!targetUser) {
        throw AppError.notFound('目标账号不存在');
      }

      const scope = targetUser.role === 'platform_admin' ? 'admin' : 'merchant';
      const revokedSessions = await deps.sessionStore.revokeUserSessions(scope, targetUser.id);

      await deps.dataStore.appendAuditLogPlatform({
        tenantId: targetUser.tenantId,
        actorUserId: actor.userId,
        action: 'auth.user.kick',
        targetType: 'user',
        targetId: targetUser.id,
        traceId: actor.traceId,
        afterSnapshot: {
          revokedSessions,
          scope,
          reason: reason ?? '管理员手动强制下线',
        },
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
      if (!tenant) {
        throw AppError.notFound('目标租户不存在');
      }

      // P0-2：直查 PG users 索引获取租户全部 userId 后批量吊销，彻底杜绝 Redis tenant_users 死大 Key
      const userIds = await deps.dataStore.listUserIdsByTenantPlatform(targetTenantId);
      const revokedSessions = await deps.sessionStore.revokeUsersSessions('merchant', userIds);

      await deps.dataStore.appendAuditLogPlatform({
        tenantId: targetTenantId,
        actorUserId: actor.userId,
        action: 'auth.tenant.kick',
        targetType: 'tenant',
        targetId: targetTenantId,
        traceId: actor.traceId,
        afterSnapshot: {
          revokedUsers: userIds.length,
          revokedSessions,
          reason: reason ?? '管理员手动强制下线整租户',
        },
      });

      deps.logger.info(
        {
          traceId: actor.traceId,
          actorUserId: actor.userId,
          targetTenantId,
          revokedUsers: userIds.length,
          revokedSessions,
        },
        '管理员已强制下线整租户全部活跃会话',
      );

      return {
        tenantId: targetTenantId,
        revokedUsers: userIds.length,
        revokedSessions,
      };
    },
  };
}

export type AuthService = ReturnType<typeof createAuthService>;
