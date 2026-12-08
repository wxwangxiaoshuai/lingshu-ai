import { describe, expect, it } from 'vitest';
import {
  ComplianceCheckRequestSchema,
  CreateTenantWordEntryRequestSchema,
  UpdateTenantWordEntryRequestSchema,
} from '@lingshu/shared';
import {
  dateOnlyToAsiaShanghaiEndOfDayIso,
  getAsiaShanghaiDateOnly,
  isoToAsiaShanghaiDateOnly,
  timeToAsiaShanghaiTodayIso,
} from './datetime-helpers';

describe('compliance datetime-helpers', () => {
  it('将东八区日期序列化为当日 23:59:59+08:00 对应的 UTC Z 字符串并通过 Zod 校验', () => {
    const iso = dateOnlyToAsiaShanghaiEndOfDayIso('2026-12-31');
    expect(iso).toBe('2026-12-31T15:59:59.000Z');
    expect(
      CreateTenantWordEntryRequestSchema.safeParse({
        layer: 'TENANT_WHITELIST',
        word: '美白淡斑',
        qualificationNote: '国妆特字 G20260001',
        expiresAt: iso,
      }).success,
    ).toBe(true);
    expect(UpdateTenantWordEntryRequestSchema.safeParse({ expiresAt: iso }).success).toBe(true);
  });

  it('将 UTC ISO 正确还原为东八区日期（覆盖跨 UTC 日界线场景）', () => {
    expect(isoToAsiaShanghaiDateOnly('2026-12-31T15:59:59.000Z')).toBe('2026-12-31');
    // UTC 16:30 对应东八区次日 00:30
    expect(isoToAsiaShanghaiDateOnly('2026-12-31T16:30:00.000Z')).toBe('2027-01-01');
    expect(isoToAsiaShanghaiDateOnly(null)).toBeNull();
  });

  it('试跑计划触达时间按东八区当日计算并输出 UTC Z 字符串通过 Zod 校验', () => {
    // UTC 2026-12-08 18:00 对应东八区 2026-12-09 02:00
    const fixedNow = new Date('2026-12-08T18:00:00.000Z');
    expect(getAsiaShanghaiDateOnly(fixedNow)).toBe('2026-12-09');

    const scheduledAt = timeToAsiaShanghaiTodayIso('22', '30', fixedNow);
    expect(scheduledAt).toBe('2026-12-09T14:30:00.000Z');
    expect(
      ComplianceCheckRequestSchema.safeParse({
        text: '测试触达时段文案',
        scheduledAt,
      }).success,
    ).toBe(true);
  });
});
