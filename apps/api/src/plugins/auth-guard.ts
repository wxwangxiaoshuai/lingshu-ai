import { merchantContext } from '../infra/session/merchant-context.js';
import { credentialVersion } from '../infra/security/password.js';
import type { FastifyReply, FastifyRequest } from 'fastify';
import { PLAN_CATALOG, resolveTenantQuota } from '@lingshu/billing';
import {
  AppError, isSameStoreDemotion, MERCHANT_CONTEXT_HEADER, MERCHANT_BOOTSTRAP, MERCHANT_RENEW_HEADER,
  assertPermission,
  hasAnyPermission,
  type PermissionCode,
  type SessionScope,
  type StoreId,
  type TenantContext,
} from '@lingshu/shared';
import { resolveCookieSecure, type ApiEnv } from '../config/env.js';
import {
  resolveOwnerActiveStoreId,
  type AuthIdentityPort,
  type AuthIdentityStore,
  type AuthIdentityTenant,
  type AuthIdentityUser,
} from '../infra/session/auth-identity.js';
import {
  SESSION_TTL_SECONDS,
  type SessionRecord,
  type SessionStorePort,
} from '../infra/session/session.store.js';

/**
 * 双端统一 Host-Only Cookie 名。
 * 不设置 Domain，避免父域把两端会话合成一枚。
 * 隔离靠各自主机名：生产为不同二级域名；本地为 merchant.localhost 与 admin.localhost。
 */
export const SESSION_COOKIE_NAME = 'ls_sid';

export function setSessionCookie(
  reply: FastifyReply,
  sid: string,
  scope: SessionScope,
  secure: boolean,
): void {
  reply.setCookie(SESSION_COOKIE_NAME, sid, {
    httpOnly: true,
    sameSite: 'lax',
    secure,
    path: '/',
    signed: false,
    maxAge: SESSION_TTL_SECONDS[scope],
  });
}

export function clearSessionCookie(reply: FastifyReply, secure: boolean): void {
  reply.clearCookie(SESSION_COOKIE_NAME, {
    httpOnly: true,
    sameSite: 'lax',
    secure,
    path: '/',
  });
}

declare module 'fastify' {
  interface FastifyRequest {
    tenantContext?: TenantContext;
    authSession?: SessionRecord;
    authUser?: AuthIdentityUser;
    authTenant?: AuthIdentityTenant;
    authStores?: AuthIdentityStore[];
    /** 952 P1-5：长连接/SSE 每批发送前实时复验当前成员状态、凭据版本与门店授权 */
    reverifyAuth?: () => Promise<boolean>;
  }
}

export interface MerchantAuthGuardOptions {
  readonly permission?: PermissionCode;
  readonly requireKyb?: boolean;
  readonly isWriteAction?: boolean;
  /** 允许欠费只读租户（FROZEN_READONLY）执行续费支付/关单等写操作，但仍严格拦截平台风控冻结（isFrozen=true） */
  readonly allowFrozenReadonly?: boolean;
  readonly loadStores?: boolean;
}

export interface AdminAuthGuardOptions {
  readonly permission?: PermissionCode;
  readonly anyPermissions?: readonly PermissionCode[];
}

export interface AuthGuards {
  requireMerchantAuth(opts?: MerchantAuthGuardOptions): (req: FastifyRequest, reply: FastifyReply) => Promise<void>;
  requireAdminAuth(opts?: AdminAuthGuardOptions): (req: FastifyRequest, reply: FastifyReply) => Promise<void>;
}

export function createAuthGuards(deps: {
  sessionStore: SessionStorePort;
  dataStore: AuthIdentityPort;
  env: ApiEnv;
}): AuthGuards {
  const cookieSecure = resolveCookieSecure(deps.env);

  return {
    requireMerchantAuth(opts: MerchantAuthGuardOptions = {}) {
      return async (req: FastifyRequest, reply: FastifyReply): Promise<void> => {
        const sid = req.cookies[SESSION_COOKIE_NAME];
        if (!sid) {
          throw AppError.unauthorized('请先登录后再继续操作');
        }

        // 事件通知可能晚于 Cookie 更新，旧标签不能续期或撤销新会话。
        const expected = req.headers[MERCHANT_CONTEXT_HEADER];
        const bootstrap = expected === MERCHANT_BOOTSTRAP && req.routeOptions.url?.endsWith('/auth/me');
        if (expected !== undefined && !bootstrap && expected !== merchantContext(sid)) {
          throw AppError.sessionExpired('登录身份已变化，请刷新');
        }
        const touched = await deps.sessionStore.getAndTouch('merchant', sid);
        if (!touched) {
          if (expected === undefined) clearSessionCookie(reply, cookieSecure);
          throw AppError.sessionExpired('登录状态已过期，请重新登录');
        }
        const { session, shouldRefreshCookie } = touched;
        if (session.role === 'platform_admin') {
          throw AppError.forbidden('管理端账号不可访问商家端');
        }

        const requestedStoreId =
          typeof req.headers['x-store-id'] === 'string' && req.headers['x-store-id'].trim().length > 0
            ? req.headers['x-store-id'].trim()
            : undefined;

        const identity = await deps.dataStore.getUserAndTenant(session.tenantId, session.userId);
        if (!identity || identity.user.status === 'DISABLED') {
          throw AppError.accountDisabled('当前账号已停用，请联系管理员');
        }
        // 改密提交即使缓存撤销失败，旧会话也无法通过当前凭据与门店校验（老板同样校验凭据版本）。
        if (session.credentialVersion && session.credentialVersion !== credentialVersion(identity.user.passwordHash)) {
          throw AppError.sessionExpired('账号凭据已变更，请重新登录');
        }
        const changedStore = identity.user.role !== 'tenant_owner' && session.storeId !== identity.user.storeId;
        if ((session.role !== identity.user.role || changedStore) &&
          !isSameStoreDemotion(session.role, identity.user.role, changedStore)) {
          throw AppError.sessionExpired('账号角色或门店已变更，请重新登录');
        }
        req.reverifyAuth = async () => {
          // 优先复验 Redis 会话存活，确保退出登录、管理端踢下线或并发挤出后长连接及时断流（D-05 / D7）
          const sidAlive = await deps.sessionStore.exists('merchant', session.sid);
          if (!sidAlive) return false;
          const latest = await deps.dataStore.getUserAndTenant(session.tenantId, session.userId);
          if (!latest || latest.user.status === 'DISABLED' || !latest.tenant || latest.tenant.status === 'ARCHIVED') {
            return false;
          }
          if (session.credentialVersion && session.credentialVersion !== credentialVersion(latest.user.passwordHash)) {
            return false;
          }
          if (latest.user.role !== 'tenant_owner') {
            if (identity.user.role !== latest.user.role || session.storeId !== latest.user.storeId) return false;
            if (!latest.boundStore || latest.boundStore.deletedAt !== null || latest.boundStore.status === 'FROZEN') {
              return false;
            }
          }
          return true;
        };
        if (!identity.tenant || identity.tenant.status === 'ARCHIVED') {
          throw AppError.forbidden('当前企业账号已归档，无法访问');
        }

        // CHG-02.1：非老板员工绑定门店冻结或软删拦截
        if (identity.user.role !== 'tenant_owner') {
          const boundStore = identity.boundStore;
          if (!boundStore || boundStore.deletedAt !== null || boundStore.status === 'FROZEN') {
            throw AppError.of({
              code: 'STORE_FROZEN',
              httpStatus: 403,
              message: '所属门店已冻结，请联系企业主理人处理。',
            });
          }
        }

        if (opts.permission) {
          assertPermission({ role: identity.user.role }, opts.permission);
        }

        if (opts.requireKyb && identity.tenant.kybStatus !== 'APPROVED') {
          throw AppError.tenantUnverified('当前功能需完成企业实名认证后方可使用');
        }

        // CHG-02.2 & 994 P1-1 & 896 D1：非 GET/HEAD 请求默认视为写操作拦截冻结租户（显式 isWriteAction: false 才豁免）
        const effectiveIsWriteAction =
          opts.isWriteAction ?? (req.method !== 'GET' && req.method !== 'HEAD');
        if (effectiveIsWriteAction) {
          if (identity.tenant.isFrozen) {
            throw AppError.of({
              code: 'TENANT_FROZEN_READONLY',
              httpStatus: 403,
              message: '当前企业已被平台风控冻结，无法执行变更操作',
            });
          }
          if (!opts.allowFrozenReadonly && identity.tenant.status === 'FROZEN_READONLY') {
            throw AppError.of({
              code: 'TENANT_FROZEN_READONLY',
              httpStatus: 403,
              message: '当前企业处于只读冻结状态，无法执行变更操作',
            });
          }
        }

        const ownerBoundStoreActive =
          identity.boundStore !== null &&
          identity.boundStore.deletedAt === null &&
          identity.boundStore.status === 'ACTIVE';

        const needActiveStores =
          Boolean(requestedStoreId) ||
          Boolean(opts.loadStores) ||
          (identity.user.role === 'tenant_owner' && !ownerBoundStoreActive);

        const activeStores = needActiveStores
          ? await deps.dataStore.listActiveStores(session.tenantId)
          : undefined;

        let resolvedStoreId: StoreId | undefined;
        if (identity.user.role === 'tenant_owner') {
          if (requestedStoreId) {
            const matched = activeStores?.find((s) => s.id === requestedStoreId);
            if (!matched) {
              throw AppError.forbidden('目标门店不存在或无权访问');
            }
            resolvedStoreId = matched.id;
          } else {
            resolvedStoreId = activeStores
              ? resolveOwnerActiveStoreId(identity.user, activeStores)
              : identity.user.storeId ?? undefined;
          }
        } else {
          if (requestedStoreId && requestedStoreId !== identity.user.storeId) {
            throw AppError.forbidden('当前角色仅可访问所属门店数据');
          }
          if (requestedStoreId && activeStores && !activeStores.some((s) => s.id === requestedStoreId)) {
            throw AppError.forbidden('目标门店不存在或无权访问');
          }
          resolvedStoreId = identity.user.storeId ?? undefined;
        }

        // 新客户端仅在跨标签互斥的身份探测中续期，避免晚到响应覆盖登录。
        const renew = expected && !bootstrap && req.headers[MERCHANT_RENEW_HEADER] === '1'
          && req.routeOptions.url?.endsWith('/auth/me');
        if ((expected === undefined && shouldRefreshCookie) || renew) {
          setSessionCookie(reply, session.sid, 'merchant', cookieSecure);
        }

        req.authSession = { ...session, role: identity.user.role };
        req.authUser = identity.user;
        req.authTenant = identity.tenant;
        req.authStores = activeStores;
        const quota = resolveTenantQuota(identity.tenant.entitlementsSnapshot);
        const snap = (identity.tenant.entitlementsSnapshot ?? {}) as Record<string, unknown>;
        const fallbackEnabledAgents = PLAN_CATALOG[quota.planCode].enabledAgents;
        const enabledAgents = Array.isArray(snap.enabledAgents)
          ? snap.enabledAgents.filter((x): x is string => typeof x === 'string')
          : fallbackEnabledAgents;
        req.tenantContext = {
          traceId: req.traceId,
          ...(req.traceContext ? { traceparent: req.traceContext.traceparent } : {}),
          tenantId: session.tenantId,
          storeId: resolvedStoreId,
          userId: session.userId,
          role: identity.user.role,
          clientIp: req.ip,
          entitlements: {
            planCode: quota.planCode,
            cloudConcurrencyLimit: quota.cloudConcurrencyLimit,
            kbLimitPerTenant: quota.kbLimitPerTenant,
            kbIngestConcurrency: quota.kbIngestConcurrency,
            mediaAsyncConcurrency: quota.mediaAsyncConcurrency,
            canExecuteActiveAiTasks: snap.canExecuteActiveAiTasks === true,
            allowTempHire: typeof snap.allowTempHire === 'boolean' ? snap.allowTempHire : quota.allowTempHire,
            enabledAgents,
            ...(snap.customEnabledAgentsOverride === true ? { customEnabledAgentsOverride: true } : {}),
          },
        };
      };
    },

    requireAdminAuth(opts: AdminAuthGuardOptions = {}) {
      return async (req: FastifyRequest, reply: FastifyReply): Promise<void> => {
        const sid = req.cookies[SESSION_COOKIE_NAME];
        if (!sid) {
          throw AppError.unauthorized('请先登录管理控制台');
        }

        const touched = await deps.sessionStore.getAndTouch('admin', sid);
        if (!touched) {
          clearSessionCookie(reply, cookieSecure);
          throw AppError.sessionExpired('登录状态已过期，请重新登录');
        }
        const { session, shouldRefreshCookie } = touched;
        if (session.role !== 'platform_admin') {
          throw AppError.forbidden('仅平台管理员可访问管理控制台');
        }

        const user = await deps.dataStore.findUserByIdPlatform(session.userId);
        if (!user || user.status === 'DISABLED') {
          throw AppError.accountDisabled('当前管理员账号已停用，请联系系统管理员');
        }
        if (user.role !== 'platform_admin') {
          throw AppError.forbidden('仅平台管理员可访问管理控制台');
        }
        if (session.credentialVersion && session.credentialVersion !== credentialVersion(user.passwordHash)) {
          await deps.sessionStore.revokeSession('admin', session.sid).catch(() => undefined);
          clearSessionCookie(reply, cookieSecure);
          throw AppError.sessionExpired('管理员密码已变更，请重新登录');
        }

        req.reverifyAuth = async () => {
          const sidAlive = await deps.sessionStore.exists('admin', session.sid);
          if (!sidAlive) return false;
          const latest = await deps.dataStore.findUserByIdPlatform(session.userId);
          if (!latest || latest.status === 'DISABLED' || latest.role !== 'platform_admin') return false;
          if (session.credentialVersion && session.credentialVersion !== credentialVersion(latest.passwordHash)) {
            return false;
          }
          return true;
        };

        if (opts.permission) {
          assertPermission({ role: user.role }, opts.permission);
        }
        if (opts.anyPermissions && opts.anyPermissions.length > 0 && !hasAnyPermission(user.role, opts.anyPermissions)) {
          throw AppError.forbidden('当前账号角色无权执行此操作');
        }

        if (shouldRefreshCookie) {
          setSessionCookie(reply, session.sid, 'admin', cookieSecure);
        }

        req.authSession = session;
        req.authUser = user;
        req.tenantContext = {
          traceId: req.traceId,
          ...(req.traceContext ? { traceparent: req.traceContext.traceparent } : {}),
          tenantId: session.tenantId,
          userId: session.userId,
          role: user.role,
          clientIp: req.ip,
        };
      };
    },
  };
}
