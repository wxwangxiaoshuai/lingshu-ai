import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import {
  ApiResult,
  SmsSceneSchema,
  TenantIdSchema,
  TenantIndustrySchema,
  UserIdSchema,
} from '@lingshu/shared';
import { resolveCookieSecure, type ApiEnv } from '../../config/env.js';
import { clearSessionCookie, setSessionCookie, type AuthGuards } from '../../plugins/auth-guard.js';
import type { AuthService } from './auth.service.js';

const MobileSchema = z
  .string()
  .trim()
  .regex(/^1\d{10}$/, '请输入正确的 11 位手机号');

const SmsCodeSchema = z
  .string()
  .trim()
  .regex(/^\d{6}$/, '请输入 6 位数字验证码');

const PasswordSchema = z
  .string()
  .min(8, '密码需为 8~32 位，且同时包含字母和数字')
  .max(32, '密码需为 8~32 位，且同时包含字母和数字')
  .regex(/[A-Za-z]/, '密码需为 8~32 位，且同时包含字母和数字')
  .regex(/\d/, '密码需为 8~32 位，且同时包含字母和数字');

const SendSmsBodySchema = z.object({
  mobile: MobileSchema,
  scene: SmsSceneSchema,
});

const RegisterBodySchema = z.object({
  mobile: MobileSchema,
  code: SmsCodeSchema,
  password: PasswordSchema,
  companyName: z.string().trim().min(2, '请输入 2~50 字企业或品牌名称').max(50, '企业或品牌名称不超过 50 字'),
  displayName: z.string().trim().min(2, '请输入 2~20 字主理人姓名').max(20, '主理人姓名不超过 20 字'),
  industry: TenantIndustrySchema,
});

const PasswordLoginBodySchema = z.object({
  mobile: MobileSchema,
  password: z.string().min(1, '请输入登录密码'),
});

const SmsLoginBodySchema = z.object({
  mobile: MobileSchema,
  code: SmsCodeSchema,
});

const ResetPasswordBodySchema = z.object({
  mobile: MobileSchema,
  code: SmsCodeSchema,
  newPassword: PasswordSchema,
});

const CreateStoreBodySchema = z.object({
  name: z.string().trim().min(2, '请输入 2~50 字门店名称').max(50, '门店名称不超过 50 字'),
  city: z.string().trim().max(40).optional(),
  address: z.string().trim().max(120).optional(),
});

const ReachAccessCheckBodySchema = z.object({
  capability: z.enum(['live', 'outbound_call']),
});

const KickReasonBodySchema = z
  .object({
    reason: z.string().trim().max(200).optional(),
  })
  .optional();

export function registerAuthRoutes(
  app: FastifyInstance,
  deps: { authService: AuthService; guards: AuthGuards; env: ApiEnv },
): void {
  const cookieSecure = resolveCookieSecure(deps.env);

  // ==================== A. 商家端认证与会话接口 ====================

  app.post('/api/v1/auth/sms/send', async (req) => {
    const body = SendSmsBodySchema.parse(req.body);
    const res = await deps.authService.sendMerchantSms({
      mobile: body.mobile,
      scene: body.scene,
      clientIp: req.ip || '127.0.0.1',
      traceId: req.traceId,
    });
    return ApiResult.ok(res, req.traceId);
  });

  app.post('/api/v1/auth/register', async (req, reply) => {
    const body = RegisterBodySchema.parse(req.body);
    const { session, payload } = await deps.authService.registerMerchant({
      ...body,
      traceId: req.traceId,
    });
    setSessionCookie(reply, session.sid, 'merchant', cookieSecure);
    return reply.status(201).send(ApiResult.ok(payload, req.traceId));
  });

  app.post('/api/v1/auth/login/password', async (req, reply) => {
    const body = PasswordLoginBodySchema.parse(req.body);
    const { session, payload } = await deps.authService.loginMerchantByPassword({
      mobile: body.mobile,
      password: body.password,
      traceId: req.traceId,
    });
    setSessionCookie(reply, session.sid, 'merchant', cookieSecure);
    return ApiResult.ok(payload, req.traceId);
  });

  app.post('/api/v1/auth/login/sms', async (req, reply) => {
    const body = SmsLoginBodySchema.parse(req.body);
    const { session, payload } = await deps.authService.loginMerchantBySms({
      mobile: body.mobile,
      code: body.code,
      traceId: req.traceId,
    });
    setSessionCookie(reply, session.sid, 'merchant', cookieSecure);
    return ApiResult.ok(payload, req.traceId);
  });

  app.post('/api/v1/auth/password/reset', async (req) => {
    const body = ResetPasswordBodySchema.parse(req.body);
    const res = await deps.authService.resetMerchantPassword({
      mobile: body.mobile,
      code: body.code,
      newPassword: body.newPassword,
      traceId: req.traceId,
    });
    return ApiResult.ok(res, req.traceId);
  });

  app.get(
    '/api/v1/auth/me',
    { preHandler: [deps.guards.requireMerchantAuth({ loadStores: true })] },
    async (req) => {
      const payload = await deps.authService.getMerchantMe({
        user: req.authUser!,
        tenant: req.authTenant!,
        activeStores: req.authStores ?? [],
        currentStoreId: req.tenantContext?.storeId,
      });
      return ApiResult.ok(payload, req.traceId);
    },
  );

  app.post(
    '/api/v1/auth/logout',
    { preHandler: [deps.guards.requireMerchantAuth()] },
    async (req, reply) => {
      await deps.authService.logoutMerchant(req.authSession!.sid);
      clearSessionCookie(reply, cookieSecure);
      return ApiResult.ok({ loggedOut: true }, req.traceId);
    },
  );

  app.get(
    '/api/v1/stores',
    { preHandler: [deps.guards.requireMerchantAuth({ loadStores: true })] },
    async (req) => {
      const list = await deps.authService.listMerchantStores({
        user: req.authUser!,
        activeStores: req.authStores ?? [],
      });
      return ApiResult.ok(list, req.traceId);
    },
  );

  // 基础经营写接口：免 KYB 放行（BR-08 / AC-10）
  app.post(
    '/api/v1/stores',
    { preHandler: [deps.guards.requireMerchantAuth({ permission: 'store.manage', isWriteAction: true })] },
    async (req, reply) => {
      const body = CreateStoreBodySchema.parse(req.body);
      const created = await deps.authService.createMerchantStore(req.tenantContext!, body);
      return reply.status(201).send(ApiResult.ok(created, req.traceId));
    },
  );

  // 强监管能力（直播与 AI 外呼）按需实名守卫基座（BR-08 / AC-10）
  app.post(
    '/api/v1/reach/access-check',
    { preHandler: [deps.guards.requireMerchantAuth({ requireKyb: true })] },
    async (req) => {
      const body = ReachAccessCheckBodySchema.parse(req.body);
      return ApiResult.ok({ allowed: true, capability: body.capability }, req.traceId);
    },
  );

  // ==================== B. 管理端认证与强踢接口 ====================

  app.post('/api/v1/admin/auth/login', async (req, reply) => {
    const body = PasswordLoginBodySchema.parse(req.body);
    const { session, payload } = await deps.authService.loginAdminByPassword({
      mobile: body.mobile,
      password: body.password,
      traceId: req.traceId,
    });
    setSessionCookie(reply, session.sid, 'admin', cookieSecure);
    return ApiResult.ok(payload, req.traceId);
  });

  app.get(
    '/api/v1/admin/auth/me',
    { preHandler: [deps.guards.requireAdminAuth()] },
    async (req) => {
      const payload = deps.authService.getAdminMe(req.authUser!);
      return ApiResult.ok(payload, req.traceId);
    },
  );

  app.post(
    '/api/v1/admin/auth/logout',
    { preHandler: [deps.guards.requireAdminAuth()] },
    async (req, reply) => {
      await deps.authService.logoutAdmin(req.authSession!.sid);
      clearSessionCookie(reply, cookieSecure);
      return ApiResult.ok({ loggedOut: true }, req.traceId);
    },
  );

  app.post(
    '/api/v1/admin/users/:userId/kick',
    { preHandler: [deps.guards.requireAdminAuth({ permission: 'admin.tenants.manage' })] },
    async (req) => {
      const params = req.params as { userId: string };
      const targetUserId = UserIdSchema.parse(params.userId);
      const body = KickReasonBodySchema.parse(req.body);
      const res = await deps.authService.kickUserSessions(req.tenantContext!, targetUserId, body?.reason);
      return ApiResult.ok(res, req.traceId);
    },
  );

  app.post(
    '/api/v1/admin/tenants/:tenantId/kick',
    { preHandler: [deps.guards.requireAdminAuth({ permission: 'admin.tenants.manage' })] },
    async (req) => {
      const params = req.params as { tenantId: string };
      const targetTenantId = TenantIdSchema.parse(params.tenantId);
      const body = KickReasonBodySchema.parse(req.body);
      const res = await deps.authService.kickTenantSessions(req.tenantContext!, targetTenantId, body?.reason);
      return ApiResult.ok(res, req.traceId);
    },
  );
}
