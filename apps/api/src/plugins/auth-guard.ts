import type { FastifyReply, FastifyRequest } from 'fastify';
import {
  AppError,
  assertPermission,
  type PermissionCode,
  type SessionScope,
  type StoreId,
  type TenantContext,
} from '@lingshu/shared';
import { resolveCookieSecure, type ApiEnv } from '../config/env.js';
import type {
  AuthDataStorePort,
  AuthStoreEntity,
  AuthTenantEntity,
  AuthUserEntity,
} from '../modules/auth/auth.store.js';
import {
  SESSION_TTL_SECONDS,
  type SessionRecord,
  type SessionStorePort,
} from '../modules/auth/session.store.js';

/** 双端统一 Host-Only Cookie 名（不设 Domain，通过商家端/管理端不同二级域名 + Redis scope 纵深隔离） */
export const SESSION_COOKIE_NAME = 'ls_sid';

export function setSessionCookie(
  reply: FastifyReply,
  sid: string,
  scope: SessionScope,
  secure: boolean,
): void {
  // P1-4：256-bit 随机 sid 直接以 signed: false + Host-Only（不设 Domain）写入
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
    authUser?: AuthUserEntity;
    authTenant?: AuthTenantEntity;
    authStores?: AuthStoreEntity[];
  }
}

export interface MerchantAuthGuardOptions {
  readonly permission?: PermissionCode;
  /** 默认 false；仅 AI 外呼与直播等强监管能力显式置 true，基础经营能力免 KYB 放行（BR-08） */
  readonly requireKyb?: boolean;
  readonly isWriteAction?: boolean;
  readonly loadStores?: boolean;
}

export interface AdminAuthGuardOptions {
  readonly permission?: PermissionCode;
}

export interface AuthGuards {
  requireMerchantAuth(opts?: MerchantAuthGuardOptions): (req: FastifyRequest, reply: FastifyReply) => Promise<void>;
  requireAdminAuth(opts?: AdminAuthGuardOptions): (req: FastifyRequest, reply: FastifyReply) => Promise<void>;
}

export function createAuthGuards(deps: {
  sessionStore: SessionStorePort;
  dataStore: AuthDataStorePort;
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

        const touched = await deps.sessionStore.getAndTouch('merchant', sid);
        if (!touched) {
          clearSessionCookie(reply, cookieSecure);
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
        if (!identity.tenant || identity.tenant.status === 'ARCHIVED') {
          throw AppError.forbidden('当前企业账号已归档，无法访问');
        }

        if (opts.permission) {
          assertPermission({ role: identity.user.role }, opts.permission);
        }

        if (opts.requireKyb && identity.tenant.status === 'UNVERIFIED') {
          throw AppError.tenantUnverified('开通直播与 AI 外呼需完成企业认证');
        }

        if (opts.isWriteAction && identity.tenant.status === 'FROZEN_READONLY') {
          throw AppError.of({
            code: 'TENANT_FROZEN_READONLY',
            httpStatus: 403,
            message: '当前企业处于只读冻结状态，无法执行变更操作',
          });
        }

        const activeStores =
          requestedStoreId || opts.loadStores ? await deps.dataStore.listActiveStores(session.tenantId) : undefined;

        let resolvedStoreId: StoreId | undefined;
        if (identity.user.role === 'tenant_owner') {
          if (requestedStoreId) {
            const matched = activeStores?.find((s) => s.id === requestedStoreId);
            if (!matched) {
              throw AppError.forbidden('目标门店不存在或无权访问');
            }
            resolvedStoreId = matched.id;
          } else {
            resolvedStoreId = identity.user.storeId ?? activeStores?.[0]?.id;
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

        // P1-1：按节流窗口同步刷新浏览器 Cookie Max-Age，使滑动续期在浏览器端真实生效
        if (shouldRefreshCookie) {
          setSessionCookie(reply, session.sid, 'merchant', cookieSecure);
        }

        req.authSession = session;
        req.authUser = identity.user;
        req.authTenant = identity.tenant;
        req.authStores = activeStores;
        req.tenantContext = {
          traceId: req.traceId,
          tenantId: session.tenantId,
          storeId: resolvedStoreId,
          userId: session.userId,
          role: identity.user.role,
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

        if (opts.permission) {
          assertPermission({ role: user.role }, opts.permission);
        }

        // P1-1：节流刷新管理端浏览器 Cookie Max-Age
        if (shouldRefreshCookie) {
          setSessionCookie(reply, session.sid, 'admin', cookieSecure);
        }

        req.authSession = session;
        req.authUser = user;
        req.tenantContext = {
          traceId: req.traceId,
          tenantId: session.tenantId,
          userId: session.userId,
          role: user.role,
        };
      };
    },
  };
}
