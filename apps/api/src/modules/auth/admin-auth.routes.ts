import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { ApiResult, TenantIdSchema, UserIdSchema } from '@lingshu/shared';
import { resolveCookieSecure, type ApiEnv } from '../../config/env.js';
import { clearSessionCookie, setSessionCookie, type AuthGuards } from '../../plugins/auth-guard.js';
import type { AdminAuthService } from './admin-auth.service.js';

const PasswordLoginBodySchema = z.object({
  mobile: z
    .string()
    .trim()
    .regex(/^1[3-9]\d{9}$/, '请输入正确的 11 位手机号'),
  password: z.string().min(1, '请输入登录密码'),
});

const KickReasonBodySchema = z
  .object({
    reason: z.string().trim().max(200).optional(),
  })
  .optional();

/** 管理端认证与会话强踢接口（挂入 prefix: /api/v1/admin，全部收口于 /auth/* 前缀） */
export function registerAdminAuthRoutes(
  app: FastifyInstance,
  deps: { adminAuthService: AdminAuthService; guards: AuthGuards; env: ApiEnv },
): void {
  const cookieSecure = resolveCookieSecure(deps.env);

  app.post('/auth/login', async (req, reply) => {
    const body = PasswordLoginBodySchema.parse(req.body);
    const { session, payload } = await deps.adminAuthService.loginAdminByPassword({
      mobile: body.mobile,
      password: body.password,
      traceId: req.traceId,
      clientIp: req.ip,
    });
    setSessionCookie(reply, session.sid, 'admin', cookieSecure);
    return ApiResult.ok(payload, req.traceId);
  });

  app.get(
    '/auth/me',
    { preHandler: [deps.guards.requireAdminAuth()] },
    async (req) => {
      const payload = deps.adminAuthService.getAdminMe(req.authUser!);
      return ApiResult.ok(payload, req.traceId);
    },
  );

  app.post(
    '/auth/logout',
    { preHandler: [deps.guards.requireAdminAuth()] },
    async (req, reply) => {
      await deps.adminAuthService.logoutAdmin(req.authSession!.sid);
      clearSessionCookie(reply, cookieSecure);
      return ApiResult.ok({ loggedOut: true }, req.traceId);
    },
  );

  app.post(
    '/auth/users/:userId/kick',
    { preHandler: [deps.guards.requireAdminAuth({ permission: 'admin.tenants.manage' })] },
    async (req) => {
      const params = req.params as { userId: string };
      const targetUserId = UserIdSchema.parse(params.userId);
      const body = KickReasonBodySchema.parse(req.body);
      const res = await deps.adminAuthService.kickUserSessions(req.tenantContext!, targetUserId, body?.reason);
      return ApiResult.ok(res, req.traceId);
    },
  );

  app.post(
    '/auth/tenants/:tenantId/kick',
    { preHandler: [deps.guards.requireAdminAuth({ permission: 'admin.tenants.manage' })] },
    async (req) => {
      const params = req.params as { tenantId: string };
      const targetTenantId = TenantIdSchema.parse(params.tenantId);
      const body = KickReasonBodySchema.parse(req.body);
      const res = await deps.adminAuthService.kickTenantSessions(req.tenantContext!, targetTenantId, body?.reason);
      return ApiResult.ok(res, req.traceId);
    },
  );
}
