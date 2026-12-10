import { describe, expect, it } from 'vitest';
import { loadEnv } from '../../config/env.js';
import {
  assertCanSubmitAuto,
  assertCanSubmitManualReview,
  assertSelfRevokeRateLimit,
  hashLegalPersonId,
  maskLegalPersonId,
  normalizeCreditCode,
  resolveKybEligibility,
  resolveSafeHuiyanRedirectUrl,
} from './domain/kyb.domain.js';

describe('993 KYB 纯领域规则与启动期 Fail-Fast 单元测试', () => {
  it('normalizeCreditCode / maskLegalPersonId / hashLegalPersonId 应正确脱敏且不泄露明文', () => {
    expect(normalizeCreditCode(' 91110105ma0012345x ')).toBe('91110105MA0012345X');
    const masked = maskLegalPersonId('110101199001011234');
    expect(masked).toBe('1101**********1234');
    expect(masked).not.toContain('19900101');
    const h1 = hashLegalPersonId('110101199001011234', 'salt-1');
    const h2 = hashLegalPersonId('110101199001011234', 'salt-2');
    expect(h1).toHaveLength(64);
    expect(h1).not.toBe(h2);
  });

  it('resolveSafeHuiyanRedirectUrl 应校验白名单域名并阻止开放重定向', () => {
    const ok = resolveSafeHuiyanRedirectUrl({
      requested: 'https://merchant.lingshu.ai/kyb/done',
      defaultUrl: 'https://merchant.lingshu.ai/settings/kyb',
      corsAllowedOrigins: 'https://admin.lingshu.ai',
      isProduction: true,
    });
    expect(ok).toBe('https://merchant.lingshu.ai/kyb/done');

    expect(() =>
      resolveSafeHuiyanRedirectUrl({
        requested: 'https://evil.example.com/phish',
        defaultUrl: 'https://merchant.lingshu.ai/settings/kyb',
        corsAllowedOrigins: 'https://admin.lingshu.ai',
        isProduction: true,
      }),
    ).toThrow('请求参数校验失败');

    expect(() =>
      resolveSafeHuiyanRedirectUrl({
        requested: 'http://merchant.lingshu.ai/kyb/done',
        defaultUrl: 'https://merchant.lingshu.ai/settings/kyb',
        isProduction: true,
      }),
    ).toThrow('请求参数校验失败');

    expect(
      resolveSafeHuiyanRedirectUrl({
        requested: 'http://merchant.localhost:5173/settings/kyb/face-callback',
        defaultUrl: 'https://merchant.lingshu.ai/settings/kyb',
        isProduction: false,
      }),
    ).toBe('http://merchant.localhost:5173/settings/kyb/face-callback');
  });

  it('resolveKybEligibility 应输出温和前置引导且不含内部风控术语', () => {
    const unpaid = resolveKybEligibility({ tenantStatus: 'INACTIVE', isFrozen: false, hasPaidOrder: false });
    expect(unpaid.eligible).toBe(false);
    expect(unpaid.reasonCode).toBe('PLAN_ACTIVATION_REQUIRED');
    expect(unpaid.action).toBe('UPGRADE_PLAN');
    expect(unpaid.guideMessage).not.toMatch(/未付费|花钱|防刷|羊毛/);

    const readonly = resolveKybEligibility({ tenantStatus: 'FROZEN_READONLY', isFrozen: false, hasPaidOrder: true });
    expect(readonly.eligible).toBe(false);
    expect(readonly.reasonCode).toBe('TENANT_FROZEN_READONLY');
    expect(readonly.action).toBe('UPGRADE_PLAN');

    const frozen = resolveKybEligibility({ tenantStatus: 'ACTIVE', isFrozen: true, hasPaidOrder: true });
    expect(frozen.eligible).toBe(false);
    expect(frozen.reasonCode).toBe('TENANT_FROZEN');

    expect(resolveKybEligibility({ tenantStatus: 'ACTIVE', isFrozen: false, hasPaidOrder: true }).eligible).toBe(true);
  });

  it('状态机守卫与 30 天自助解除频控应严格生效', () => {
    expect(() => assertCanSubmitAuto({ status: 'APPROVED', remainingFreeAttempts: 2 })).toThrow();
    expect(() => assertCanSubmitAuto({ status: 'REJECTED', remainingFreeAttempts: 0 })).toThrow();
    expect(() => assertCanSubmitManualReview({ status: 'REJECTED', remainingFreeAttempts: 1 })).toThrow();
    expect(() => assertCanSubmitManualReview({ status: 'REJECTED', remainingFreeAttempts: 0 })).not.toThrow();

    const now = new Date('2026-12-03T00:00:00Z');
    expect(() => assertSelfRevokeRateLimit(new Date('2026-11-20T00:00:00Z'), now)).toThrow(/30 天内仅支持自助解除认证 1 次/);
    expect(() => assertSelfRevokeRateLimit(new Date('2026-10-01T00:00:00Z'), now)).not.toThrow();
  });

  it('AC-07：TENCENT_COS_MODE / KYB_ENTERPRISE_MODE / KYB_FACE_MODE 设为 prod 且缺配时应启动期 Fail-Fast', () => {
    expect(() => loadEnv({ TENCENT_COS_MODE: 'prod' })).toThrow(/TENCENT_COS_SECRET_ID/);
    expect(() => loadEnv({ KYB_ENTERPRISE_MODE: 'prod' })).toThrow(/ALIYUN_KYB_APPCODE/);
    expect(() => loadEnv({ KYB_FACE_MODE: 'prod' })).toThrow(/TENCENT_HUIYAN_SECRET_ID/);
    expect(() =>
      loadEnv({
        KYB_FACE_MODE: 'prod',
        TENCENT_HUIYAN_SECRET_ID: 'sid',
        TENCENT_HUIYAN_SECRET_KEY: 'skey',
        TENCENT_HUIYAN_RULE_ID: '1',
        TENCENT_HUIYAN_REDIRECT_URL: 'http://insecure.example.com/cb',
      }),
    ).toThrow(/TENCENT_HUIYAN_REDIRECT_URL/);
  });
});
