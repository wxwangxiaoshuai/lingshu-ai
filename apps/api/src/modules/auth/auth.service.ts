import { buildDefaultTrialEntitlementsSnapshot } from '@lingshu/billing';
import {
  AppError,
  isValidSubIndustry,
  type Logger,
  type SmsScene,
  type StoreId,
  type TenantIndustry,
  type TenantSubIndustry,
  type TraceId,
} from '@lingshu/shared';
import {
  resolveOwnerActiveStoreId,
  type AuthIdentityStore,
  type AuthIdentityTenant,
  type AuthIdentityUser,
} from '../../infra/session/auth-identity.js';
import { credentialVersion, hashPassword, isStrongPassword, verifyPassword } from '../../infra/security/password.js';
import type { SessionRecord, SessionStorePort } from '../../infra/session/session.store.js';
import { maskMobile } from '../../infra/sms/sms.port.js';
import type { OfficialKbMountService } from '@lingshu/kb';
import type { SmsService } from '../../infra/sms/sms.service.js';
import type { TenantProvisioningPort } from '../tenant/tenant-query.port.js';
import { assertMerchantActive, buildMerchantPayload } from './domain/auth.rules.js';
import type { AuthDataStorePort, MerchantSessionPayload } from './domain/auth.types.js';

export function createAuthService(deps: {
  dataStore: AuthDataStorePort;
  tenantProvisioning: TenantProvisioningPort;
  sessionStore: SessionStorePort;
  smsService: SmsService;
  officialKbMountService?: OfficialKbMountService;
  logger: Logger;
}) {
  async function issueMerchantSession(
    user: AuthIdentityUser,
    tenant: AuthIdentityTenant,
    mode: 'password' | 'sms',
    traceId: TraceId,
    clientIp?: string,
  ): Promise<{ session: SessionRecord; payload: MerchantSessionPayload }> {
    const stores = await deps.dataStore.listActiveStores(tenant.id);
    const sessionStoreId =
      user.role === 'tenant_owner'
        ? resolveOwnerActiveStoreId(user, stores)
        : user.storeId ?? undefined;

    const session = await deps.sessionStore.createSession({
      scope: 'merchant',
      credentialVersion: credentialVersion(user.passwordHash),
      userId: user.id,
      tenantId: tenant.id,
      role: user.role,
      storeId: sessionStoreId,
    });

    await deps.dataStore.appendAuditLogPlatform({
      tenantId: tenant.id,
      actorUserId: user.id,
      action: 'auth.merchant.login_succeeded',
      targetType: 'user',
      targetId: user.id,
      traceId,
      clientIp: clientIp ?? null,
      afterSnapshot: { mode, result: 'succeeded' },
    });
    deps.logger.info(
      { traceId, tenantId: tenant.id, userId: user.id, mode },
      mode === 'password' ? '商家密码登录成功' : '商家短信验证码登录成功',
    );
    return {
      session,
      payload: buildMerchantPayload(user, tenant, stores, sessionStoreId),
    };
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
        if (existing) throw AppError.conflict('该手机号已注册，请直接登录');
      } else if (input.scene === 'invite_join') {
        if (existing) {
          throw AppError.conflict('该手机号已注册，暂不支持重复加入，请联系企业主理人或平台客服处理。');
        }
      } else {
        if (!existing) throw AppError.notFound('该手机号尚未注册，请先注册企业账号');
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
      subIndustry?: TenantSubIndustry | null;
      traceId: TraceId;
    }): Promise<{ session: SessionRecord; payload: MerchantSessionPayload }> {
      if (!isStrongPassword(input.password)) {
        throw AppError.validation({ password: ['密码需为 8~32 位，且同时包含字母和数字'] });
      }
      if (input.subIndustry && !isValidSubIndustry(input.industry, input.subIndustry)) {
        throw AppError.validation({ subIndustry: ['所选细分赛道不属于当前主行业'] });
      }
      const normalizedCompanyName = input.companyName.trim();
      if (await deps.tenantProvisioning.existsTenantByName(normalizedCompanyName)) {
        throw AppError.conflict(
          '该企业名称已被注册，请更换企业名称或联系企业主理人邀请加入',
          'TENANT_NAME_CONFLICT',
        );
      }

      await deps.smsService.verifyAndConsumeCode({
        mobile: input.mobile,
        scene: 'register',
        code: input.code,
      });

      const passwordHash = await hashPassword(input.password);
      const { tenant, store, user } = await deps.tenantProvisioning.provisionMerchantTenant({
        mobile: input.mobile,
        passwordHash,
        companyName: normalizedCompanyName,
        displayName: input.displayName,
        industry: input.industry,
        subIndustry: input.subIndustry ?? null,
        entitlementsSnapshot: buildDefaultTrialEntitlementsSnapshot(),
      });

      // 非阻塞自动挂载 3 个通用底盘库 + 1 个所属主行业官方知识库（BR-02：失败仅告警，绝不阻断注册）
      if (deps.officialKbMountService) {
        try {
          await deps.officialKbMountService.autoMountForTenant(tenant.id, input.industry);
        } catch (err) {
          deps.logger.warn(
            { traceId: input.traceId, tenantId: tenant.id, industry: input.industry, err },
            '新租户注册后自动挂载官方知识库失败，已降级放行注册',
          );
        }
      }

      const session = await deps.sessionStore.createSession({
        scope: 'merchant',
        credentialVersion: credentialVersion(user.passwordHash),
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
      clientIp?: string;
    }): Promise<{ session: SessionRecord; payload: MerchantSessionPayload }> {
      const found = await deps.dataStore.findUserByMobile(input.mobile);
      if (!found || !(await verifyPassword(input.password, found.user.passwordHash))) {
        throw AppError.invalidCredentials('手机号或密码错误，请核对后重试');
      }
      const tenant = assertMerchantActive(found.user, found.tenant, found.boundStore);
      return issueMerchantSession(found.user, tenant, 'password', input.traceId, input.clientIp);
    },

    async loginMerchantBySms(input: {
      mobile: string;
      code: string;
      traceId: TraceId;
      clientIp?: string;
    }): Promise<{ session: SessionRecord; payload: MerchantSessionPayload }> {
      await deps.smsService.verifyAndConsumeCode({
        mobile: input.mobile,
        scene: 'login',
        code: input.code,
      });
      const found = await deps.dataStore.findUserByMobile(input.mobile);
      if (!found) throw AppError.notFound('该手机号尚未注册，请先注册企业账号');
      const tenant = assertMerchantActive(found.user, found.tenant, found.boundStore);
      return issueMerchantSession(found.user, tenant, 'sms', input.traceId, input.clientIp);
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
      if (!found) throw AppError.notFound('该手机号尚未注册');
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
      user: AuthIdentityUser;
      tenant: AuthIdentityTenant;
      activeStores: readonly AuthIdentityStore[];
      currentStoreId?: StoreId;
    }): Promise<MerchantSessionPayload> {
      return buildMerchantPayload(input.user, input.tenant, input.activeStores, input.currentStoreId);
    },

    async logoutMerchant(sid: string): Promise<boolean> {
      return deps.sessionStore.revokeSession('merchant', sid);
    },
  };
}

export type AuthService = ReturnType<typeof createAuthService>;
