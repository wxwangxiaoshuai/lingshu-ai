import { describe, expect, it } from 'vitest';
import {
  isValidCreditCode,
  isValidIdCard,
  normalizeCreditCodeInput,
  nextIdempotencyKey,
  remainingAttemptsForDisplay,
  resolveKybScreen,
} from './kyb-flow';

function guideCopy(input: Parameters<typeof resolveKybScreen>[0]) {
  const screen = resolveKybScreen(input);
  if (screen.kind !== 'guide') throw new Error(screen.kind);
  return screen.copyId;
}

const base = {
  isOwner: true,
  eligible: true,
  kybStatus: 'UNSUBMITTED' as const,
  remainingFreeAttempts: 2,
};

describe('resolveKybScreen', () => {
  it('未提交进入自动核验，无档案时剩余次数按 2 展示', () => {
    expect(resolveKybScreen(base).kind).toBe('auto');
    expect(remainingAttemptsForDisplay(null)).toBe(2);
    expect(remainingAttemptsForDisplay({ remainingFreeAttempts: 1 })).toBe(1);
  });

  it('已撤回即使还有次数也进入人工复审', () => {
    expect(resolveKybScreen({ ...base, kybStatus: 'WITHDRAWN', remainingFreeAttempts: 2 }).kind).toBe('manual');
  });

  it('驳回或已解除按剩余次数分流', () => {
    expect(resolveKybScreen({ ...base, kybStatus: 'REJECTED', remainingFreeAttempts: 1 }).kind).toBe('auto');
    expect(resolveKybScreen({ ...base, kybStatus: 'REVOKED', remainingFreeAttempts: 0 }).kind).toBe('manual');
  });

  it('非主理人只读，未准入优先于只读', () => {
    expect(resolveKybScreen({ ...base, isOwner: false, kybStatus: 'APPROVED' }).kind).toBe('readonly');
    expect(resolveKybScreen({ ...base, isOwner: false, eligible: false, reasonCode: 'TENANT_FROZEN' })).toEqual({
      kind: 'guide',
      copyId: 'COPY-06',
    });
  });

  it('三种准入原因对应引导文案', () => {
    expect(guideCopy({ ...base, eligible: false })).toBe('COPY-01');
    expect(guideCopy({ ...base, eligible: false, reasonCode: 'TENANT_FROZEN_READONLY' })).toBe('COPY-05');
    expect(guideCopy({ ...base, eligible: false, reasonCode: 'PLAN_ACTIVATION_REQUIRED' })).toBe('COPY-01');
  });

  it('审核中与已认证各自落点', () => {
    expect(resolveKybScreen({ ...base, kybStatus: 'MANUAL_REVIEW_PENDING' }).kind).toBe('pending');
    expect(resolveKybScreen({ ...base, kybStatus: 'APPROVED' }).kind).toBe('approved');
  });
});

describe('证件本地校验', () => {
  it('信用代码去空格转大写，8 到 32 位含下划线', () => {
    expect(normalizeCreditCodeInput(' ab_12 ')).toBe('AB_12');
    expect(isValidCreditCode('ab12_cd89')).toBe(true);
    expect(isValidCreditCode('ABC')).toBe(false);
    expect(isValidCreditCode('中文信用代码')).toBe(false);
  });

  it('已消耗的幂等键在恢复草稿时换新，未消耗的继续沿用', () => {
    expect(nextIdempotencyKey('key-open', false)).toBe('key-open');
    expect(nextIdempotencyKey('key-used', true)).not.toBe('key-used');
  });

  it('身份证沿用 18 位大陆号码规则', () => {
    expect(isValidIdCard('110101199001011234')).toBe(true);
    expect(isValidIdCard('11010119900101123x')).toBe(true);
    expect(isValidIdCard('11010119900101123')).toBe(false);
  });
});
