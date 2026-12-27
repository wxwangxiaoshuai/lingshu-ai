import { describe, expect, it } from 'vitest';
import {
  auditActionLabel,
  buildAuditSummary,
  defaultAuditTimeRange,
  diffAuditSnapshots,
  redactAuditSnapshot,
} from './index.js';

describe('审计日志纯函数', () => {
  it('密码通知与未知动作使用约定文案', () => {
    expect(auditActionLabel('PENDING').primary).toBe('密码通知待发送');
    expect(auditActionLabel('SENT').primary).toBe('密码通知已发送');
    expect(auditActionLabel('FAILED').primary).toBe('密码通知失败');
    expect(auditActionLabel('custom.unknown')).toEqual({ primary: '其他操作', secondary: 'custom.unknown' });
  });

  it('脱敏去掉口令令牌并遮盖手机号', () => {
    const redacted = redactAuditSnapshot({
      password: 'Secret#1',
      token: 'invite-token',
      mobile: '13800138000',
      nested: { phone: '13900139000', note: '联系 13700137000', phoneMasked: '138****8000' },
      deviceName: '前台电脑',
    });
    expect(redacted).toEqual({
      nested: { note: '联系 137****7000', phoneMasked: '138****8000' },
      deviceName: '前台电脑',
    });
    expect(JSON.stringify(redacted)).not.toContain('Secret#1');
    expect(JSON.stringify(redacted)).not.toContain('13800138000');
    expect(JSON.stringify(redacted)).not.toContain('13700137000');
  });

  it('字段对比只输出变化项', () => {
    expect(diffAuditSnapshots({ isFrozen: false, reason: '旧' }, { isFrozen: true, reason: '旧' })).toEqual([
      { label: '冻结状态', before: 'false', after: 'true' },
    ]);
  });

  it('默认时间窗覆盖东八区近 7 个自然日', () => {
    const range = defaultAuditTimeRange(new Date('2026-12-27T04:00:00.000Z'));
    expect(range.from.toISOString()).toBe('2026-12-20T16:00:00.000Z');
    expect(range.to.toISOString()).toBe('2026-12-27T15:59:59.999Z');
  });

  it('摘要带上原因', () => {
    expect(
      buildAuditSummary({
        action: 'tenant.freeze',
        actorName: '平台管理员',
        tenantName: '江南茶铺',
        targetName: '江南茶铺',
        after: { reason: '投诉核查' },
      }),
    ).toContain('投诉核查');
  });
});
