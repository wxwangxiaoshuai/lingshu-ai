import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { ApiResult } from '@lingshu/shared';
import type { InviteService } from './invite.service.js';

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

const SubmitPublicJoinRequestBodySchema = z.object({
  mobile: MobileSchema,
  code: SmsCodeSchema,
  displayName: z.string().trim().min(2, '姓名需为 2~20 字').max(20, '姓名需为 2~20 字'),
  password: PasswordSchema,
});

/** 公开受邀加入路由（挂入 prefix: /api/v1/public） */
export function registerPublicInviteRoutes(
  app: FastifyInstance,
  deps: { inviteService: InviteService },
): void {
  app.get('/invites/:token', async (req) => {
    const params = req.params as { token: string };
    const res = await deps.inviteService.getPublicInvite(params.token);
    return ApiResult.ok(res, req.traceId);
  });

  app.post('/invites/:token/join-requests', async (req, reply) => {
    const params = req.params as { token: string };
    const body = SubmitPublicJoinRequestBodySchema.parse(req.body);
    const res = await deps.inviteService.submitPublicJoinRequest({
      token: params.token,
      mobile: body.mobile,
      code: body.code,
      displayName: body.displayName,
      password: body.password,
      traceId: req.traceId,
    });
    return reply.status(201).send(ApiResult.ok(res, req.traceId));
  });
}
