import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { ApiResult } from '@lingshu/shared';
import type { DistributedLockPort } from '@lingshu/redis';
import type { AuthGuards } from '../../plugins/auth-guard.js';
import type { createKybService } from './kyb.service.js';

const KybSubmitSchema = z.object({
  companyName: z.string().trim().min(2, '请输入完整企业名称'),
  creditCode: z.string().trim().min(8, '请输入有效统一社会信用代码'),
  legalPersonName: z.string().trim().min(2, '请输入法人姓名'),
  huiyanToken: z.string().trim().min(1, '缺少慧眼核身令牌'),
});

/** 商家端 KYB 企业实名认证路由（挂入 prefix: /api/v1/merchant） */
export function registerMerchantKybRoutes(
  app: FastifyInstance,
  deps: {
    kybService: ReturnType<typeof createKybService>;
    lock: DistributedLockPort;
    guards: AuthGuards;
  },
): void {
  app.post(
    '/kyb/submit',
    { preHandler: [deps.guards.requireMerchantAuth({ permission: 'kyb.submit', isWriteAction: true })] },
    async (req) => {
      const ctx = req.tenantContext!;
      const body = KybSubmitSchema.parse(req.body);
      const record = await deps.lock.withLock(
        {
          target: { scope: 'tenant', tenantId: ctx.tenantId, resource: 'kyb:submit' },
          ttlMs: 15_000,
          conflictMessage: '实名认证正在核验中，请勿重复提交',
          traceId: ctx.traceId,
        },
        () => deps.kybService.submitVerification(ctx, body),
      );
      return ApiResult.ok(record, req.traceId);
    },
  );

  app.get(
    '/kyb/status',
    { preHandler: [deps.guards.requireMerchantAuth()] },
    async (req) => {
      const ctx = req.tenantContext!;
      const record = await deps.kybService.getStatus(ctx.tenantId);
      return ApiResult.ok(record, req.traceId);
    },
  );

  // 实名准入门禁校验接口（替代原 /reach/access-check）
  app.get(
    '/kyb/verification-check',
    { preHandler: [deps.guards.requireMerchantAuth({ requireKyb: true })] },
    async (req) => {
      return ApiResult.ok({ verified: true }, req.traceId);
    },
  );
}
