import { AppError, MERCHANT_CONTEXT_HEADER } from '@lingshu/shared';
import { merchantContext } from '../../infra/session/merchant-context.js';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import {
  ApiResult,
  PublicAuthSmsSceneSchema,
  TenantIndustrySchema,
  TenantSubIndustrySchema,
} from '@lingshu/shared';
import { resolveCookieSecure, type ApiEnv } from '../../config/env.js';
import { SESSION_COOKIE_NAME, clearSessionCookie, setSessionCookie, type AuthGuards } from '../../plugins/auth-guard.js';
import type { AuthService } from './auth.service.js';

const MobileSchema = z
  .string()
  .trim()
  .regex(/^1[3-9]\d{9}$/, '请输入正确的 11 位手机号');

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

/** 免登录短信发送仅允许公开认证场景，严禁接受 kyb_revoke 等高敏业务场景 */
const SendSmsBodySchema = z.object({
  mobile: MobileSchema,
  scene: PublicAuthSmsSceneSchema,
});

const RegisterBodySchema = z.object({
  mobile: MobileSchema,
  code: SmsCodeSchema,
  password: PasswordSchema,
  companyName: z.string().trim().min(2, '请输入 2~50 字企业或品牌名称').max(50, '企业或品牌名称不超过 50 字'),
  displayName: z.string().trim().min(2, '请输入 2~20 字主理人姓名').max(20, '主理人姓名不超过 20 字'),
  industry: TenantIndustrySchema,
  subIndustry: TenantSubIndustrySchema.nullable().optional(),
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

/** 商家端认证与会话接口（挂入 prefix: /api/v1/merchant） */
export function registerMerchantAuthRoutes(
  app: FastifyInstance,
  deps: { authService: AuthService; guards: AuthGuards; env: ApiEnv },
): void {
  const cookieSecure = resolveCookieSecure(deps.env);

  app.post('/auth/sms/send', async (req) => {
    const body = SendSmsBodySchema.parse(req.body);
    const res = await deps.authService.sendMerchantSms({
      mobile: body.mobile,
      scene: body.scene,
      clientIp: req.ip || '127.0.0.1',
      traceId: req.traceId,
    });
    return ApiResult.ok(res, req.traceId);
  });

  app.post('/auth/register', async (req, reply) => {
    const body = RegisterBodySchema.parse(req.body);
    const { session, payload } = await deps.authService.registerMerchant({
      ...body,
      traceId: req.traceId,
    });
    reply.header(MERCHANT_CONTEXT_HEADER, merchantContext(session.sid));
    setSessionCookie(reply, session.sid, 'merchant', cookieSecure);
    return reply.status(201).send(ApiResult.ok(payload, req.traceId));
  });

  app.post('/auth/login/password', async (req, reply) => {
    const body = PasswordLoginBodySchema.parse(req.body);
    const { session, payload } = await deps.authService.loginMerchantByPassword({
      mobile: body.mobile,
      password: body.password,
      traceId: req.traceId,
      clientIp: req.ip,
    });
    reply.header(MERCHANT_CONTEXT_HEADER, merchantContext(session.sid));
    setSessionCookie(reply, session.sid, 'merchant', cookieSecure);
    return ApiResult.ok(payload, req.traceId);
  });

  app.post('/auth/login/sms', async (req, reply) => {
    const body = SmsLoginBodySchema.parse(req.body);
    const { session, payload } = await deps.authService.loginMerchantBySms({
      mobile: body.mobile,
      code: body.code,
      traceId: req.traceId,
      clientIp: req.ip,
    });
    reply.header(MERCHANT_CONTEXT_HEADER, merchantContext(session.sid));
    setSessionCookie(reply, session.sid, 'merchant', cookieSecure);
    return ApiResult.ok(payload, req.traceId);
  });

  app.post('/auth/password/reset', async (req) => {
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
    '/auth/me',
    { preHandler: [deps.guards.requireMerchantAuth({ loadStores: true })] },
    async (req, reply) => {
      reply.header(MERCHANT_CONTEXT_HEADER, merchantContext(req.authSession!.sid));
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
    '/auth/logout',
    async (req, reply) => {
      // 门店冻结和企业归档不能阻止退出。仅撤销当前 Cookie 对应的商家会话，不续期。
      const sid = req.cookies[SESSION_COOKIE_NAME];
      const expected = req.headers[MERCHANT_CONTEXT_HEADER];
      if (!sid || (expected !== undefined && expected !== merchantContext(sid))) {
        throw AppError.sessionExpired('原登录已失效');
      }
      await deps.authService.logoutMerchant(sid);
      if (!req.headers[MERCHANT_CONTEXT_HEADER]) clearSessionCookie(reply, cookieSecure);
      return ApiResult.ok({ loggedOut: true }, req.traceId);
    },
  );
}
