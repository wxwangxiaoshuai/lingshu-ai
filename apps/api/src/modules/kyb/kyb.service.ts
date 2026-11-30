import { AppError, IdFactory, type KybId, type Logger, type TenantContext, type TenantId } from '@lingshu/shared';

/** 阿里云企业四要素 + 腾讯慧眼核身统一 Port 接口（方便随时替换供应商） */
export interface KybProviderPort {
  verifyEnterpriseFourFactors(input: {
    companyName: string;
    creditCode: string;
    legalPersonName: string;
  }): Promise<{ passed: boolean; reason?: string }>;
  verifyHuiyanFace(input: { legalPersonName: string; sessionToken: string }): Promise<{ passed: boolean; reason?: string }>;
}

export interface KybRecord {
  readonly id: KybId;
  readonly tenantId: TenantId;
  readonly companyName: string;
  readonly creditCode: string;
  readonly legalPersonName: string;
  status: 'PENDING' | 'APPROVED' | 'REJECTED';
  remainingFreeAttempts: number;
  rejectReason?: string;
  verifiedAt?: string;
}

/** 本地开发与测试 Mock 适配器：统一信用代码以 FAIL 开头时模拟核验驳回 */
export function createMockKybProvider(): KybProviderPort {
  return {
    async verifyEnterpriseFourFactors(input) {
      if (input.creditCode.startsWith('FAIL')) {
        return { passed: false, reason: '企业名称与统一社会信用代码不匹配' };
      }
      return { passed: true };
    },
    async verifyHuiyanFace(input) {
      if (input.sessionToken === 'FAIL_FACE') {
        return { passed: false, reason: '法人人脸核身未通过，请重新核验' };
      }
      return { passed: true };
    },
  };
}

/**
 * 9.9 元企业实名认证（KYB）用例服务：
 * - 强制校验 2 次免费核验试错上限，防羊毛党刷三方接口；
 * - 核验通过后回调 onApproved 立返 5,000 点新手体验积分。
 */
export function createKybService(deps: {
  provider: KybProviderPort;
  logger: Logger;
  onApproved?: (tenantId: TenantId) => Promise<void>;
}) {
  const records = new Map<string, KybRecord>();

  return {
    async getStatus(tenantId: TenantId): Promise<KybRecord | null> {
      return records.get(tenantId) ?? null;
    },

    async submitVerification(
      ctx: TenantContext,
      input: { companyName: string; creditCode: string; legalPersonName: string; huiyanToken: string },
    ): Promise<KybRecord> {
      const existing = records.get(ctx.tenantId);
      if (existing?.status === 'APPROVED') {
        throw AppError.conflict('当前租户已完成企业实名认证，无需重复提交', 'KYB_ALREADY_VERIFIED');
      }
      if (existing && existing.remainingFreeAttempts <= 0) {
        throw AppError.of({
          code: 'KYB_ATTEMPTS_EXCEEDED',
          httpStatus: 403,
          message: '免费核验次数（2 次）已用尽，请联系客服或使用积分复审',
        });
      }

      const record: KybRecord = existing ?? {
        id: IdFactory.kyb(),
        tenantId: ctx.tenantId,
        companyName: input.companyName,
        creditCode: input.creditCode,
        legalPersonName: input.legalPersonName,
        status: 'PENDING',
        remainingFreeAttempts: 2,
      };

      const fourFactor = await deps.provider.verifyEnterpriseFourFactors(input);
      if (!fourFactor.passed) {
        record.remainingFreeAttempts -= 1;
        record.status = 'REJECTED';
        record.rejectReason = fourFactor.reason;
        records.set(ctx.tenantId, record);
        deps.logger.warn({ traceId: ctx.traceId, tenantId: ctx.tenantId, reason: fourFactor.reason }, 'KYB 四要素核验未通过');
        return record;
      }

      const face = await deps.provider.verifyHuiyanFace({
        legalPersonName: input.legalPersonName,
        sessionToken: input.huiyanToken,
      });
      if (!face.passed) {
        record.remainingFreeAttempts -= 1;
        record.status = 'REJECTED';
        record.rejectReason = face.reason;
        records.set(ctx.tenantId, record);
        deps.logger.warn({ traceId: ctx.traceId, tenantId: ctx.tenantId, reason: face.reason }, 'KYB 腾讯慧眼核身未通过');
        return record;
      }

      record.status = 'APPROVED';
      record.rejectReason = undefined;
      record.verifiedAt = new Date().toISOString();
      records.set(ctx.tenantId, record);
      await deps.onApproved?.(ctx.tenantId);
      deps.logger.info({ traceId: ctx.traceId, tenantId: ctx.tenantId, kybId: record.id }, 'KYB 实名认证通过并已发放 5000 体验积分');
      return record;
    },
  };
}
