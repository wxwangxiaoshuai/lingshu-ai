import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { ApiResult, FileIdSchema, KybEntityTypeSchema } from '@lingshu/shared';
import type { AuthGuards } from '../../plugins/auth-guard.js';
import type { KybService } from './kyb.service.js';

const IdCardSchema = z
  .string()
  .trim()
  .regex(/^[1-9]\d{16}[0-9Xx]$/, '请输入有效的 18 位中国大陆身份证号');

const FaceSessionBodySchema = z.object({
  legalPersonName: z.string().trim().min(2, '请输入法人姓名').max(30),
  legalPersonIdNo: IdCardSchema,
  redirectUrl: z.string().trim().url('回跳地址格式无效').optional(),
});

const FaceSessionParamsSchema = z.object({
  faceSessionId: z.string().trim().min(4, '缺少人脸核身会话 ID').max(128),
});

const KybSubmitSchema = z.object({
  entityType: KybEntityTypeSchema.optional(),
  companyName: z.string().trim().min(2, '请输入完整企业名称').max(100),
  creditCode: z.string().trim().min(8, '请输入有效统一社会信用代码').max(32),
  legalPersonName: z.string().trim().min(2, '请输入法人姓名').max(30),
  legalPersonIdNo: IdCardSchema,
  licenseFileId: FileIdSchema,
  faceSessionId: z.string().trim().min(4, '缺少人脸核身会话 ID').max(128),
  idempotencyKey: z.string().trim().min(4, '缺少幂等键').max(128),
});

const ManualReviewSchema = z.object({
  entityType: KybEntityTypeSchema.optional(),
  companyName: z.string().trim().min(2, '请输入完整企业名称').max(100),
  creditCode: z.string().trim().min(8, '请输入有效统一社会信用代码').max(32),
  legalPersonName: z.string().trim().min(2, '请输入法人姓名').max(30),
  licenseFileId: FileIdSchema,
  supplementFileIds: z.array(FileIdSchema).max(5, '补充材料最多上传 5 个文件').optional(),
  appealNote: z.string().trim().min(10, '申诉说明不少于 10 个字').max(500, '申诉说明不超过 500 字'),
  idempotencyKey: z.string().trim().min(4, '缺少幂等键').max(128),
});

const WithdrawSchema = z.object({
  idempotencyKey: z.string().trim().min(4, '缺少幂等键').max(128),
  reason: z.string().trim().max(200).optional(),
});

const SelfRevokeSchema = z.object({
  confirmImpact: z.literal(true, { errorMap: () => ({ message: '请先确认解除认证后的停用影响' }) }),
  smsCode: z.string().trim().regex(/^\d{6}$/, '请输入 6 位数字验证码'),
  reason: z.string().trim().min(5, '解除原因不少于 5 个字').max(200, '解除原因不超过 200 字'),
  idempotencyKey: z.string().trim().min(4, '缺少幂等键').max(128),
});

/** 商家端 KYB 企业实名认证路由（挂入 prefix: /api/v1/merchant） */
export function registerMerchantKybRoutes(
  app: FastifyInstance,
  deps: { kybService: KybService; guards: AuthGuards },
): void {
  app.get(
    '/kyb/status',
    { preHandler: [deps.guards.requireMerchantAuth()] },
    async (req) => {
      const ctx = req.tenantContext!;
      const tenant = req.authTenant!;
      const data = await deps.kybService.getMerchantStatus(ctx, {
        status: tenant.status,
        isFrozen: tenant.isFrozen,
      });
      return ApiResult.ok(data, req.traceId);
    },
  );

  app.post(
    '/kyb/face-session',
    { preHandler: [deps.guards.requireMerchantAuth({ permission: 'kyb.submit', isWriteAction: true })] },
    async (req) => {
      const ctx = req.tenantContext!;
      const body = FaceSessionBodySchema.parse(req.body);
      const data = await deps.kybService.initFaceSession(ctx, body);
      return ApiResult.ok(data, req.traceId);
    },
  );

  app.get(
    '/kyb/face-session/:faceSessionId',
    { preHandler: [deps.guards.requireMerchantAuth({ permission: 'kyb.submit' })] },
    async (req) => {
      const ctx = req.tenantContext!;
      const { faceSessionId } = FaceSessionParamsSchema.parse(req.params);
      const data = await deps.kybService.pollFaceSession(ctx, faceSessionId);
      return ApiResult.ok(data, req.traceId);
    },
  );

  app.post(
    '/kyb/submit',
    { preHandler: [deps.guards.requireMerchantAuth({ permission: 'kyb.submit', isWriteAction: true })] },
    async (req) => {
      const ctx = req.tenantContext!;
      const body = KybSubmitSchema.parse(req.body);
      const data = await deps.kybService.submitAutoVerification(ctx, body);
      return ApiResult.ok(data, req.traceId);
    },
  );

  app.post(
    '/kyb/manual-review',
    { preHandler: [deps.guards.requireMerchantAuth({ permission: 'kyb.submit', isWriteAction: true })] },
    async (req) => {
      const ctx = req.tenantContext!;
      const body = ManualReviewSchema.parse(req.body);
      const data = await deps.kybService.submitManualReview(ctx, body);
      return ApiResult.ok(data, req.traceId);
    },
  );

  app.post(
    '/kyb/withdraw',
    { preHandler: [deps.guards.requireMerchantAuth({ permission: 'kyb.submit', isWriteAction: true })] },
    async (req) => {
      const ctx = req.tenantContext!;
      const body = WithdrawSchema.parse(req.body);
      const data = await deps.kybService.withdrawManualReview(ctx, body);
      return ApiResult.ok(data, req.traceId);
    },
  );

  app.post(
    '/kyb/revoke/sms-code',
    { preHandler: [deps.guards.requireMerchantAuth({ permission: 'kyb.submit', isWriteAction: true })] },
    async (req) => {
      const ctx = req.tenantContext!;
      const actorMobile = req.authUser!.mobile;
      const data = await deps.kybService.sendMerchantRevokeSmsCode(ctx, {
        actorMobile,
        clientIp: req.ip || '127.0.0.1',
      });
      return ApiResult.ok(data, req.traceId);
    },
  );

  app.post(
    '/kyb/revoke',
    { preHandler: [deps.guards.requireMerchantAuth({ permission: 'kyb.submit', isWriteAction: true })] },
    async (req) => {
      const ctx = req.tenantContext!;
      const actorMobile = req.authUser!.mobile;
      const body = SelfRevokeSchema.parse(req.body);
      const data = await deps.kybService.merchantSelfRevoke(ctx, {
        actorMobile,
        ...body,
      });
      return ApiResult.ok(data, req.traceId);
    },
  );

  // 实名准入门禁校验接口（依赖 auth-guard 的正交 requireKyb）
  app.get(
    '/kyb/verification-check',
    { preHandler: [deps.guards.requireMerchantAuth({ requireKyb: true })] },
    async (req) => ApiResult.ok({ verified: true }, req.traceId),
  );
}
